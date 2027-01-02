import { createHmac, randomUUID } from 'node:crypto'
import type { LookupAddress } from 'node:dns'
import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { BlockList } from 'node:net'
import { and, eq, exists, inArray, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { fromDrizzle } from 'pg-boss'
import type { Job, PgBoss } from 'pg-boss'
import type { WebhookEvent } from '#/lib/webhooks.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { applicationUrl } from '#/server/db/emails.ts'
import {
  application,
  candidate,
  job,
  stage,
  webhookEndpoint,
} from '#/server/db/schema.ts'
import { getEnv } from '#/server/env.ts'
import { getBoss } from '#/server/runtime.ts'

const QUEUE = 'webhook'
const TIMEOUT = 10_000

/** One event for one webhook. Its address and secret are read when it is sent. */
type Delivery = {
  webhookId: string
  /** Whose data the body has. A test event has none. */
  candidateId?: string
  /** What the event is about. A test event has none. */
  applicationId?: string
  /** The text itself, so that every attempt sends exactly the same. */
  body: string
}

export async function createWebhookQueue(boss: PgBoss): Promise<void> {
  await boss.createQueue(QUEUE, {
    // Waits a minute or two, then doubles up to four and a half hours. The last
    // attempt is 22 to 27 hours after the first.
    retryLimit: 12,
    retryDelay: 60,
    retryBackoff: true,
    retryDelayMax: 4.5 * 60 * 60,
    expireInSeconds: 60,
    // The body names a candidate. See also `maintenanceIntervalSeconds`.
    deleteAfterSeconds: 60 * 60,
  })
}

export async function registerWebhookWorker(boss: PgBoss): Promise<void> {
  await boss.work(
    QUEUE,
    {
      batchSize: 1,
      burstWhenBatchFull: true,
      // Slow receivers of up to nine companies do not hold up those of the others.
      localConcurrency: 20,
      localGroupConcurrency: 2,
    },
    async (jobs: Job<Delivery>[]) => {
      for (const { data } of jobs) await deliver(data)
    },
  )
}

const notPublicRanges = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  // Multicast and everything after it.
  ['224.0.0.0', 3],
] as const) {
  notPublicRanges.addSubnet(network, prefix, 'ipv4')
}
for (const [network, prefix] of [
  // Teredo and other special uses, documentation, and 6to4, which can lead to
  // any IPv4 address.
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const) {
  notPublicRanges.addSubnet(network, prefix, 'ipv6')
}
/** The only IPv6 addresses of the public internet so far. */
const globalRange = new BlockList()
globalRange.addSubnet('2000::', 3, 'ipv6')

export const isPublic = (address: string, family: number) =>
  family === 6
    ? globalRange.check(address, 'ipv6') &&
      !notPublicRanges.check(address, 'ipv6')
    : !notPublicRanges.check(address, 'ipv4')

/** The IP addresses of a web address. */
export function findAddresses(url: string) {
  // IPv6 addresses stand in brackets in a URL.
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '')
  return lookup(host, { all: true })
}

/** With billing on, companies that do not know each other share one server, and
 * nobody may reach its internal network. */
export const isAllowed = (addresses: LookupAddress[]) =>
  !getEnv().BILLING_ENABLED ||
  addresses.every(({ address, family }) => isPublic(address, family))

/** Sends a request and returns the status of the answer. Does not follow
 * redirects, and reads nothing else of the answer. */
async function post(url: string, body: string, signature: string) {
  const signal = AbortSignal.timeout(TIMEOUT)
  const addresses = await findAddresses(url)
  if (!isAllowed(addresses))
    throw Object.assign(new Error(), { code: 'not public' })
  return new Promise<number>((resolve, reject) => {
    request(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'User-Agent': 'HirePug',
          'HirePug-Signature': signature,
        },
        signal,
        // Only what was checked. A second lookup could have another answer.
        lookup: (_, { all }, callback) => {
          const [first] = addresses
          if (all) callback(null, addresses)
          else callback(null, first!.address, first!.family)
        },
      },
      (response) => {
        // Also closes the connection, so that the next one is checked again.
        response.destroy()
        resolve(response.statusCode ?? 0)
      },
    )
      .on('error', reject)
      .end(body)
  })
}

/** Makes one attempt. Throws when it has to be tried again. */
export async function deliver({
  webhookId,
  applicationId,
  body,
}: Delivery): Promise<void> {
  const [webhook] = await getDb()
    .select({ url: webhookEndpoint.url, secret: webhookEndpoint.secret })
    .from(webhookEndpoint)
    .where(
      and(
        eq(webhookEndpoint.id, webhookId),
        eq(webhookEndpoint.active, true),
        // `forgetCandidates` misses a job that is queued again at that moment.
        applicationId
          ? exists(
              getDb()
                .select({ id: application.id })
                .from(application)
                .where(eq(application.id, applicationId)),
            )
          : undefined,
      ),
    )
  // The webhook is off, or it or the application was deleted.
  if (!webhook) return
  const time = Math.floor(Date.now() / 1000)
  const hash = createHmac('sha256', webhook.secret)
    .update(`${time}.${body}`)
    .digest('hex')
  const result = await post(webhook.url, body, `t=${time},v1=${hash}`).catch(
    // The code only: messages name the address, which can be a secret itself.
    ({ code }: NodeJS.ErrnoException) =>
      code === 'ABORT_ERR' ? 'no answer in time' : (code ?? 'unknown error'),
  )
  if (typeof result === 'number' && result >= 200 && result < 300) return
  console.error(`[webhook] could not deliver (${result})`)
  // pg-boss keeps this text with the job.
  throw new Error(String(result))
}

const newEvent = (type: WebhookEvent | 'ping', data: object) =>
  JSON.stringify({
    id: randomUUID(),
    type,
    createdAt: new Date().toISOString(),
    data,
  })

const queueDeliveries = (tx: Tx, orgId: string, deliveries: Delivery[]) =>
  getBoss().insert(
    QUEUE,
    deliveries.map((data) => ({ data, group: { id: orgId } })),
    { db: fromDrizzle(tx, sql) },
  )

/**
 * Queues events about applications for the webhooks that chose them, with the
 * values of this moment. Part of the transaction of the change, so call it after
 * the change. The sample job sends nothing.
 */
export async function queueEvents(
  tx: Tx,
  orgId: string,
  applicationIds: string[],
  types: WebhookEvent[],
): Promise<void> {
  if (applicationIds.length === 0) return
  const webhooks = await tx
    .select({ id: webhookEndpoint.id, events: webhookEndpoint.events })
    .from(webhookEndpoint)
    .where(
      and(
        eq(webhookEndpoint.organizationId, orgId),
        eq(webhookEndpoint.active, true),
      ),
    )
    // Switching one off waits for this, and then finds what was queued here.
    .for('share')
  if (webhooks.length === 0) return
  const rows = await tx
    .select({
      applicationId: application.id,
      candidate: {
        id: candidate.id,
        name: candidate.fullName,
        email: candidate.email,
      },
      job: { id: job.id, title: job.title },
      stage: { id: stage.id, name: stage.name },
    })
    .from(application)
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .innerJoin(job, and(eq(job.id, application.jobId), eq(job.isSample, false)))
    .innerJoin(stage, eq(stage.id, application.stageId))
    .where(
      and(
        eq(application.organizationId, orgId),
        inArray(application.id, applicationIds),
      ),
    )
  const deliveries = rows.flatMap(({ applicationId, ...about }) =>
    types.flatMap((type) => {
      const body = newEvent(type, {
        application: { id: applicationId, url: applicationUrl(applicationId) },
        ...about,
      })
      return webhooks
        .filter(({ events }) => events.includes(type))
        .map(({ id }) => ({
          webhookId: id,
          candidateId: about.candidate.id,
          applicationId,
          body,
        }))
    }),
  )
  if (deliveries.length > 0) await queueDeliveries(tx, orgId, deliveries)
}

/** Queues a test event for one webhook. */
export const queuePing = (tx: Tx, orgId: string, webhookId: string) =>
  queueDeliveries(tx, orgId, [{ webhookId, body: newEvent('ping', {}) }])

/** Deletes all deliveries about candidates, the finished ones too. */
export async function forgetCandidates(tx: Tx, ids: string[]): Promise<void> {
  await tx.execute(sql`
    delete from pgboss.job
    where name = ${QUEUE} and ${inArray(sql`data->>'candidateId'`, ids)}`)
}

/** Deletes all deliveries to webhooks. Call this before deleting those. */
export async function forgetWebhooks(
  tx: Tx,
  webhooks: SQL | undefined,
): Promise<void> {
  await tx.execute(sql`
    delete from pgboss.job
    where name = ${QUEUE} and data->>'webhookId' in (
      select ${webhookEndpoint.id}::text from ${webhookEndpoint}
      where ${webhooks}
    )`)
}
