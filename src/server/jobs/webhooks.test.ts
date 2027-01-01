import { execFileSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import type * as Dns from 'node:dns/promises'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, globalAgent } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { eq } from 'drizzle-orm'
import { PgBoss } from 'pg-boss'
import type { Job } from 'pg-boss'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { notPublic, webhookEvents } from '#/lib/webhooks.ts'
import type { WebhookEvent } from '#/lib/webhooks.ts'
import { keysOf } from '#/lib/jobs.ts'
import * as applications from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import { deleteCandidate, deletePermanently } from '#/server/db/deletion.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import { createSampleJob } from '#/server/db/sample-job.ts'
import {
  application,
  applicationAttempt,
  job,
  organization,
  user,
  webhookEndpoint,
} from '#/server/db/schema.ts'
import * as webhooks from '#/server/db/webhooks.ts'
import { getEnv } from '#/server/env.ts'
import { createEmailQueue } from '#/server/jobs/email.ts'
import {
  createWebhookQueue,
  deliver,
  isPublic,
  registerWebhookWorker,
} from '#/server/jobs/webhooks.ts'
import { runtime } from '#/server/runtime.ts'
import { asOwner, joinAsOwner } from '../../../test/viewer.ts'

// A name that only these tests know, for an address on an internal network.
vi.mock('node:dns/promises', async (original) => {
  const dns = await original<typeof Dns>()
  return {
    ...dns,
    lookup: (host: string, options: { all: true }) =>
      host === 'internal.test'
        ? Promise.resolve([
            { address: '93.184.215.14', family: 4 },
            { address: '10.1.2.3', family: 4 },
          ])
        : dns.lookup(host, options),
  }
})

const QUEUE = 'webhook'
type Delivery = Parameters<typeof deliver>[0]
type Received = { path: string; header: string; body: string }

let received: Received[]
/** What the receiver answers, by path. 0 is never. */
let answers: Record<string, number>
let base: string
let boss: PgBoss

const receiver = async () => {
  const folder = mkdtempSync(join(tmpdir(), 'hirepug-webhooks-'))
  const [key, cert] = [join(folder, 'key.pem'), join(folder, 'cert.pem')]
  execFileSync(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2'],
      ...['-keyout', key, '-out', cert, '-subj', '/CN=localhost'],
      ...['-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'],
    ],
    { stdio: 'ignore' },
  )
  const files = { key: readFileSync(key), cert: readFileSync(cert) }
  globalAgent.options.ca = files.cert
  const server = createServer(files, (request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      const path = request.url!
      received.push({
        path,
        header: String(request.headers['hirepug-signature']),
        body,
      })
      const status = answers[path] ?? 200
      if (status) response.writeHead(status, { location: '/target' }).end()
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  base = `https://localhost:${(server.address() as AddressInfo).port}`
  return server
}
let server: Awaited<ReturnType<typeof receiver>>

/** The sample code of the docs. */
let isFromHirePug: (body: string, header: string, secret: string) => boolean

beforeAll(async () => {
  server = await receiver()
  boss = new PgBoss(process.env.DATABASE_URL!)
  await boss.start()
  await createEmailQueue(boss)
  await createWebhookQueue(boss)
  runtime.boss = boss
  const sample = readFileSync('docs/webhooks.md', 'utf8').match(
    /```js\n([\s\S]+?)```/,
  )![1]!
  const file = join(mkdtempSync(join(tmpdir(), 'hirepug-docs-')), 'sample.mjs')
  writeFileSync(file, sample)
  ;({ isFromHirePug } = await import(pathToFileURL(file).href))
})
afterAll(async () => {
  await boss.stop()
  server.closeAllConnections()
  server.close()
  delete globalAgent.options.ca
})

let owner: Viewer
let other: Viewer
let jobId: string
let stages: { id: string; name: string; kind: string }[]

async function createCompany(name: string) {
  const [org] = await getDb()
    .insert(organization)
    .values({ name, slug: name.toLowerCase() })
    .returning()
  const [person] = await getDb()
    .insert(user)
    .values({ name: `${name} owner`, email: `${name}@x.com` })
    .returning()
  await joinAsOwner(person!.id, org!.id)
  return asOwner(org!.id, person!.id)
}

beforeEach(async () => {
  received = []
  answers = {}
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await boss.deleteAllJobs(QUEUE)
  await getDb().delete(applicationAttempt)
  await getDb().delete(organization)
  await getDb().delete(user)
  owner = await createCompany('Acme')
  other = await createCompany('Other')
  jobId = await jobs.createJob(owner, { ...newJob, title: 'Cook' })
  stages = await jobs.listStages(owner, jobId)
})
afterEach(() => {
  getEnv().BILLING_ENABLED = false
  vi.restoreAllMocks()
})

const add = (path: string, events = keysOf(webhookEvents), viewer = owner) =>
  webhooks.addWebhook(viewer.orgId, viewer.userId, {
    url: `${base}${path}`,
    events,
  })
const idOf = async (path: string) =>
  (await webhooks.listWebhooks(owner.orgId)).find(
    ({ url }) => url === `${base}${path}`,
  )!.id

const person = (name: string) => ({
  fullName: name,
  email: `${name.toLowerCase()}@example.com`,
  phone: '+49 30 1234',
  linkedinUrl: null,
  coverLetter: 'My letter',
  consentGivenAt: new Date(),
  resume: null,
  answers: [],
})
/** Applies on the careers page. */
const apply = async (name: string, to = jobId, viewer = owner) =>
  (
    await applications.createApplication(viewer.orgId, to, {
      ...person(name),
      source: 'careers_page',
    })
  ).id
const change = (
  ids: string[],
  what: applications.ApplicationChange,
  viewer = owner,
) => applications.changeApplications(viewer, ids, what)
const stageOf = (kind: string) => stages.find((row) => row.kind === kind)!.id

/** Makes one attempt for everything that waits. Returns what failed. */
async function sendAll() {
  const waiting: Job<Delivery>[] = await boss.fetch(QUEUE, {
    batchSize: 100,
    ignoreStartAfter: true,
  })
  const failed: Job<Delivery>[] = []
  for (const found of waiting) {
    try {
      await deliver(found.data)
      await boss.complete(QUEUE, found.id)
    } catch (error) {
      await boss.fail(QUEUE, found.id, { message: (error as Error).message })
      failed.push(found)
    }
  }
  return failed
}
const waiting = async () =>
  (await boss.findJobs(QUEUE)).filter(({ state }) =>
    ['created', 'retry'].includes(state),
  ).length
/** What the receiver got since the last time. */
const taken = () =>
  received.splice(0).map(({ path, body }) => ({ path, ...JSON.parse(body) }))
const types = () =>
  taken()
    .map(({ type }) => type as WebhookEvent | 'ping')
    .sort()

it('sends each event once, signed, with the fields of the docs', async () => {
  const { secret } = await add('/all')
  expect(secret).toMatch(/^whsec_.{32}$/)
  const before = Date.now()
  const ada = await apply('Ada')
  expect(await sendAll()).toEqual([])
  const [first] = received
  const event = JSON.parse(first!.body)
  const found = (await applications.findApplication(owner, ada))!
  const applied = stages.find(({ kind }) => kind === 'applied')!
  expect(event).toEqual({
    id: expect.stringMatching(/^[0-9a-f-]{36}$/),
    type: 'application.created',
    createdAt: expect.any(String),
    data: {
      application: {
        id: ada,
        url: `${getEnv().APP_URL}/dashboard/applications/${ada}`,
      },
      candidate: {
        id: found.candidate.id,
        name: 'Ada',
        email: 'ada@example.com',
      },
      job: { id: jobId, title: 'Cook' },
      stage: { id: applied.id, name: applied.name },
    },
  })
  expect(Date.parse(event.createdAt)).toBeGreaterThanOrEqual(before)

  const { body, header } = first!
  expect(isFromHirePug(body, header, secret)).toBe(true)
  expect(isFromHirePug(body, header, `${secret}x`)).toBe(false)
  expect(isFromHirePug(`${body} `, header, secret)).toBe(false)
  expect(isFromHirePug(body, '', secret)).toBe(false)
  const old = Math.floor(Date.now() / 1000) - 301
  const hash = createHmac('sha256', secret).update(`${old}.${body}`)
  expect(isFromHirePug(body, `t=${old},v1=${hash.digest('hex')}`, secret)).toBe(
    false,
  )

  received = []
  // Nothing is sent twice.
  expect(await sendAll()).toEqual([])
  expect(received).toEqual([])
})

it('tells of adding, moving, hiring and rejecting, and of nothing else', async () => {
  await add('/all')
  const step = async () => {
    expect(await sendAll()).toEqual([])
    return types()
  }
  const { id } = await applications.createApplication(owner.orgId, jobId, {
    ...person('Ada'),
    source: {},
    addedBy: owner,
  })
  expect(await step()).toEqual(['application.created'])
  const waiter = await jobs.createJob(owner, { ...newJob, title: 'Waiter' })
  const { candidate } = (await applications.findApplication(owner, id))!
  await applications.addToJob(owner, {
    jobId: waiter,
    candidateId: candidate.id,
  })
  expect(await step()).toEqual(['application.created'])

  const middle = stages.find(({ kind }) => kind === 'in_progress')!.id
  await change([id], { action: 'move', stageId: middle })
  await sendAll()
  expect(taken()).toMatchObject([
    { type: 'application.stage_changed', data: { stage: { id: middle } } },
  ])
  // They are in it already.
  await change([id], { action: 'move', stageId: middle })
  expect(await step()).toEqual([])
  await change([id], { action: 'move', stageId: stageOf('hired') })
  expect(await step()).toEqual([
    'application.hired',
    'application.stage_changed',
  ])
  await change([id], { action: 'reject' })
  expect(await step()).toEqual(['application.rejected'])
  await change([id], { action: 'change_reason' })
  await change([id], { action: 'restore' })
  await change([id], { action: 'withdraw' })
  await change([id], { action: 'restore' })
  expect(await step()).toEqual([])

  // A change that fails.
  await expect(
    change([id, crypto.randomUUID()], { action: 'reject' }),
  ).rejects.toThrow('does not exist')
  await expect(apply('Ada')).rejects.toThrow('already applied')
  expect(await step()).toEqual([])
})

it('tells of each person in a bulk move, its undo and a deleted stage', async () => {
  await add('/all')
  const ids = [await apply('Ada'), await apply('Bob'), await apply('Cem')]
  await sendAll()
  received = []
  const [middle, next] = stages.filter(({ kind }) => kind === 'in_progress')
  const applicationsOf = (events: ReturnType<typeof taken>) =>
    events.map(({ data }) => data.application.id).sort()
  for (const stageId of [middle!.id, stageOf('applied'), middle!.id]) {
    await change(ids, {
      action: 'move',
      stageId,
      isUndo: stageId !== middle!.id,
    })
    expect(await sendAll()).toEqual([])
    const events = taken()
    expect(new Set(events.map(({ type }) => type))).toEqual(
      new Set(['application.stage_changed']),
    )
    expect(new Set(events.map(({ id }) => id)).size).toBe(3)
    expect(applicationsOf(events)).toEqual([...ids].sort())
  }
  const [ada, bob, cem] = ids
  await change([bob!], { action: 'reject' })
  await change([cem!], { action: 'withdraw' })
  await sendAll()
  received = []
  await jobs.deleteStage(owner, jobId, middle!.id, next!.id)
  await sendAll()
  const events = taken()
  expect(applicationsOf(events)).toEqual([ada])
  expect(events[0].data.stage).toEqual({ id: next!.id, name: next!.name })
})

it('the sample job sends nothing', async () => {
  await add('/all')
  await createSampleJob(owner.orgId, owner.userId)
  const [sample] = await getDb()
    .select({ id: application.id, jobId: job.id })
    .from(application)
    .innerJoin(job, eq(job.id, application.jobId))
    .where(eq(job.isSample, true))
  const target = (await jobs.listStages(owner, sample!.jobId)).find(
    ({ kind }) => kind === 'hired',
  )!
  expect(
    await change([sample!.id], { action: 'move', stageId: target.id }),
  ).toMatchObject({ changed: 1 })
  await change([sample!.id], { action: 'reject' })
  expect(await waiting()).toBe(0)
})

it('a webhook gets only what it chose, and only from its own company', async () => {
  await add('/all')
  await add('/rejected', ['application.rejected'])
  await add('/other', undefined, other)
  const ada = await apply('Ada')
  await change([ada], { action: 'reject' })
  await sendAll()
  const events = taken()
  const got = events.map(({ path, type }) => `${path} ${type}`)
  expect(got.sort()).toEqual([
    '/all application.created',
    '/all application.rejected',
    '/rejected application.rejected',
  ])
  // It is the same event for both.
  const ids = events
    .filter(({ type }) => type === 'application.rejected')
    .map(({ id }) => id)
  expect(new Set(ids).size).toBe(1)
})

it.each([
  ['off', (id: string) => webhooks.setWebhookActive(owner.orgId, id, false)],
  ['deleted', (id: string) => webhooks.deleteWebhook(owner.orgId, id)],
])('one that is %s gets nothing, also not what waited', async (_, stop) => {
  await add('/stopped')
  await add('/stays', ['application.created'])
  await apply('Ada')
  expect(await waiting()).toBe(2)
  // A worker has this one already.
  const id = await idOf('/stopped')
  await stop(id)
  expect(await waiting()).toBe(1)
  await deliver({ webhookId: id, body: '{}' })
  await apply('Bob')
  await sendAll()
  expect(taken().map(({ path }) => path)).toEqual(['/stays', '/stays'])
  if (_ === 'off') {
    await webhooks.setWebhookActive(owner.orgId, id, true)
    await sendAll()
    expect(taken()).toEqual([])
    await apply('Cem')
    await sendAll()
    expect(taken()).toHaveLength(2)
  }
})

it('switching one off waits for a change that is queueing something for it', async () => {
  await add('/stopped')
  const id = await idOf('/stopped')
  const { queueEvents } = await import('#/server/jobs/webhooks.ts')
  const ada = await apply('Ada')
  let off: Promise<void> | undefined
  await getDb().transaction(async (tx) => {
    await queueEvents(tx, owner.orgId, [ada], ['application.rejected'])
    off = webhooks.setWebhookActive(owner.orgId, id, false)
    // Until it stands in the way.
    await expect
      .poll(async () => {
        const { rows } = await getDb().execute(
          `select 1 from pg_stat_activity where wait_event_type = 'Lock'
           and query like 'update "webhook_endpoint"%'`,
        )
        return rows.length
      })
      .toBe(1)
  })
  await off
  expect(await waiting()).toBe(0)
})

it.each([
  ['moved to Recently deleted', false],
  ['deleted for good', true],
])('sends nothing about someone who was %s', async (_, forGood) => {
  await add('/all')
  const ada = await apply('Ada')
  const { candidate } = (await applications.findApplication(owner, ada))!
  await apply('Bob')
  const queued = await boss.findJobs<Delivery>(QUEUE)
  const { orgId, userId } = owner
  await deleteCandidate(orgId, userId, candidate.id)
  if (forGood) await deletePermanently(orgId, userId, candidate.id)
  expect(await waiting()).toBe(1)
  // As when a failed attempt is queued again at that moment.
  const { data } = queued.find((one) => one.data.candidateId === candidate.id)!
  const survivor = await boss.send(QUEUE, data)
  await webhooks.testWebhook(orgId, await idOf('/all'))

  expect(await sendAll()).toEqual([])
  expect(received.map(({ body }) => body).join()).not.toContain('Ada')
  expect(types()).toEqual(['application.created', 'ping'])
  expect(await waiting()).toBe(0)
  const [dropped] = await boss.findJobs(QUEUE, { id: survivor! })
  expect(dropped).toMatchObject({ state: 'completed', retryCount: 0 })
  expect(console.error).not.toHaveBeenCalled()
})

describe('an attempt that fails', () => {
  it('is tried again with the same event, at the address of that moment', async () => {
    answers = { '/broken': 500, '/moved': 302, '/slow': 0 }
    await add('/broken')
    await add('/moved')
    await add('/slow')
    // Ten seconds, which these tests do not wait for.
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
      timeout(ms === 10_000 ? 300 : 0),
    )
    await apply('Ada')
    expect(await sendAll()).toHaveLength(3)
    const first = received.splice(0)
    // Not /target, where /moved points to.
    expect(first.map(({ path }) => path).sort()).toEqual([
      '/broken',
      '/moved',
      '/slow',
    ])
    expect(await waiting()).toBe(3)
    expect(
      vi
        .mocked(console.error)
        .mock.calls.map(([text]) => text)
        .sort(),
    ).toEqual([
      '[webhook] could not deliver (302)',
      '[webhook] could not deliver (500)',
      '[webhook] could not deliver (no answer in time)',
    ])

    await webhooks.updateWebhook(owner.orgId, await idOf('/broken'), {
      url: `${base}/mended`,
    })
    answers = {}
    expect(await sendAll()).toEqual([])
    const second = received.splice(0)
    expect(second.map(({ path }) => path).sort()).toEqual([
      '/mended',
      '/moved',
      '/slow',
    ])
    expect(new Set(second.map(({ body }) => body))).toEqual(
      new Set(first.map(({ body }) => body)),
    )
  })

  it('logs and stores nothing about the address', async () => {
    await webhooks.addWebhook(owner.orgId, owner.userId, {
      url: 'https://secret-name.invalid/token',
      events: ['application.created'],
    })
    await apply('Ada')
    expect(await sendAll()).toHaveLength(1)
    expect(vi.mocked(console.error).mock.calls).toEqual([
      ['[webhook] could not deliver (ENOTFOUND)'],
    ])
    const [failed] = await boss.findJobs(QUEUE)
    expect(JSON.stringify(failed!.output)).not.toContain('secret-name')
  })

  it('needs a certificate that is valid for the address', async () => {
    const trusted = globalAgent.options.ca
    delete globalAgent.options.ca
    await add('/all')
    await apply('Ada')
    expect(await sendAll()).toHaveLength(1)
    globalAgent.options.ca = trusted
    expect(received).toEqual([])
  })

  it('has its last try about 24 hours after the first', async () => {
    const { retryLimit, retryDelay, retryBackoff, retryDelayMax } =
      (await boss.getQueue(QUEUE))!
    expect(retryBackoff).toBe(true)
    // What pg-boss waits, at the least and at the most.
    const hours = [1, 2].map((luck) => {
      let seconds = 0
      for (let n = 0; n < retryLimit!; n++)
        seconds += Math.min(retryDelayMax!, retryDelay! * 2 ** n * luck)
      return seconds / 3600
    })
    expect(hours[0]).toBeGreaterThan(22)
    expect(hours[1]).toBeLessThan(27)
  })
})

it('the worker sends what is queued, and its queue forgets it within the day', async () => {
  await registerWebhookWorker(boss)
  await add('/all')
  await apply('Ada')
  await expect.poll(types, { timeout: 10_000 }).toEqual(['application.created'])
  await boss.offWork(QUEUE)
  const { deleteAfterSeconds } = (await boss.getQueue(QUEUE))!
  expect(deleteAfterSeconds).toBe(60 * 60)
}, 15_000)

it('nine companies with slow receivers do not hold up a tenth', async () => {
  const queueFor = async (company: string, count: number) => {
    const viewer = await createCompany(company)
    await add(`/${company}`, undefined, viewer)
    const [{ id } = { id: '' }] = await webhooks.listWebhooks(viewer.orgId)
    for (let n = 0; n < count; n++) await webhooks.testWebhook(viewer.orgId, id)
  }
  const slow = Array.from({ length: 9 }, (_, n) => `Slow${n}`)
  for (const company of slow) {
    answers[`/${company}`] = 0
    await queueFor(company, 4)
  }
  await registerWebhookWorker(boss)
  onTestFinished(async () => {
    const stopped = boss.offWork(QUEUE)
    server.closeAllConnections()
    await stopped
  })
  const paths = () => received.map(({ path }) => path).sort()
  const twoEach = slow.flatMap((company) => [`/${company}`, `/${company}`])
  await expect.poll(paths, { timeout: 5000 }).toEqual(twoEach)
  await queueFor('Quick', 1)
  // Before the first of the others is given up, after ten seconds.
  await expect.poll(paths, { timeout: 4000 }).toEqual(['/Quick', ...twoEach])
  expect(console.error).not.toHaveBeenCalled()
}, 20_000)

it('a test event goes to one webhook, and only while it is on', async () => {
  const { secret } = await add('/one', ['application.hired'])
  await add('/two')
  const id = await idOf('/one')
  await webhooks.testWebhook(owner.orgId, id)
  await sendAll()
  const [{ body, header } = { body: '', header: '' }] = received
  expect(isFromHirePug(body, header, secret)).toBe(true)
  expect(taken()).toEqual([
    {
      path: '/one',
      id: expect.any(String),
      type: 'ping',
      createdAt: expect.any(String),
      data: {},
    },
  ])
  await webhooks.setWebhookActive(owner.orgId, id, false)
  await expect(webhooks.testWebhook(owner.orgId, id)).rejects.toThrow(
    'Switch this webhook on first.',
  )
})

it('a company can send 10 test events in ten minutes, also at the same moment', async () => {
  const tooMany =
    'Too many test events in a short time. Try again in a few minutes.'
  const send = (id: string) => webhooks.testWebhook(owner.orgId, id)
  await add('/one')
  await add('/two')
  const [one, two] = [await idOf('/one'), await idOf('/two')]
  // These are refused for another reason, and do not count.
  await webhooks.setWebhookActive(owner.orgId, two, false)
  await expect(send(two)).rejects.toThrow('Switch this webhook on first.')
  await expect(send(crypto.randomUUID())).rejects.toThrow('does not exist')
  await webhooks.setWebhookActive(owner.orgId, two, true)

  const tries = await Promise.allSettled(
    Array.from({ length: 12 }, (_, n) => send(n % 2 ? one : two)),
  )
  const refused = tries.filter((result) => result.status === 'rejected')
  expect(refused.map(({ reason }) => reason.message)).toEqual([
    tooMany,
    tooMany,
  ])
  expect(await sendAll()).toEqual([])
  expect(types()).toEqual(Array(10).fill('ping'))

  // A new webhook does not start the count again.
  await webhooks.deleteWebhook(owner.orgId, one)
  await add('/three')
  const three = await idOf('/three')
  await expect(send(three)).rejects.toThrow(tooMany)
  expect(await waiting()).toBe(0)
  // Only test events are limited, and only for this company.
  await add('/other', undefined, other)
  const [theirs] = await webhooks.listWebhooks(other.orgId)
  await webhooks.testWebhook(other.orgId, theirs!.id)
  await apply('Ada')
  expect(await waiting()).toBe(3)

  await getDb()
    .update(applicationAttempt)
    .set({ createdAt: new Date(Date.now() - 11 * 60_000) })
  await send(three)
  expect(await waiting()).toBe(4)
})

describe('with billing on', () => {
  it('sends nothing to an address that is not public', async () => {
    const port = new URL(base).port
    for (const url of [
      `${base}/name`,
      `https://127.0.0.1:${port}/ip`,
      'https://10.0.0.1/ip',
      // One of its two addresses is not public.
      'https://internal.test/',
    ]) {
      const events = keysOf(webhookEvents)
      getEnv().BILLING_ENABLED = true
      await expect(
        webhooks.addWebhook(owner.orgId, owner.userId, { url, events }),
      ).rejects.toThrow(notPublic)
      getEnv().BILLING_ENABLED = false
      await webhooks.addWebhook(owner.orgId, owner.userId, { url, events })
    }
    await apply('Ada')
    getEnv().BILLING_ENABLED = true
    expect(await sendAll()).toHaveLength(4)
    expect(received).toEqual([])
    expect(vi.mocked(console.error).mock.calls).toEqual(
      Array(4).fill(['[webhook] could not deliver (not public)']),
    )
    const id = await idOf('/name')
    await expect(
      webhooks.updateWebhook(owner.orgId, id, { url: `${base}/new` }),
    ).rejects.toThrow(notPublic)

    getEnv().BILLING_ENABLED = false
    await getDb()
      .delete(webhookEndpoint)
      .where(eq(webhookEndpoint.url, 'https://10.0.0.1/ip'))
    await getDb()
      .delete(webhookEndpoint)
      .where(eq(webhookEndpoint.url, 'https://internal.test/'))
    expect(await sendAll()).toEqual([])
    expect(
      taken()
        .map(({ path }) => path)
        .sort(),
    ).toEqual(['/ip', '/name'])
  })

  it.each([
    '0.0.0.0',
    '10.255.255.255',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:8.8.8.8',
    '64:ff9b::a00:1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'ff02::1',
    '2001::1',
    '2001:db8::1',
    '2002:7f00:1::1',
  ])('%s is not public', (address) => {
    expect(isPublic(address, address.includes(':') ? 6 : 4)).toBe(false)
  })

  it.each([
    '1.1.1.1',
    '100.128.0.1',
    '172.32.0.1',
    '192.167.255.255',
    '223.255.255.255',
    '2001:4860:4860::8888',
    '2606:4700:4700::1111',
  ])('%s is public', (address) => {
    expect(isPublic(address, address.includes(':') ? 6 : 4)).toBe(true)
  })
})
