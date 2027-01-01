import { randomBytes } from 'node:crypto'
import { and, asc, eq } from 'drizzle-orm'
import {
  MAX_WEBHOOKS,
  notPublic,
  tooManyWebhooks,
  webhookSchema,
} from '#/lib/webhooks.ts'
import type { WebhookInput } from '#/lib/webhooks.ts'
import { getDb } from '#/server/db/client.ts'
import { lockOrganization } from '#/server/db/managed-list.ts'
import { allowTestEvent } from '#/server/db/rate-limit.ts'
import { webhookEndpoint } from '#/server/db/schema.ts'
import { getEnv } from '#/server/env.ts'
import {
  findAddresses,
  forgetWebhooks,
  isAllowed,
  queuePing,
} from '#/server/jobs/webhooks.ts'

// Data access for the addresses that a company sends events to. As everywhere,
// `orgId` never comes from client input.

const isWebhook = (orgId: string, id: string) =>
  and(eq(webhookEndpoint.id, id), eq(webhookEndpoint.organizationId, orgId))

const gone = () => new Error('This webhook does not exist any more.')

/** All but their secrets, the oldest first. */
export const listWebhooks = (orgId: string) =>
  getDb()
    .select({
      id: webhookEndpoint.id,
      url: webhookEndpoint.url,
      events: webhookEndpoint.events,
      active: webhookEndpoint.active,
    })
    .from(webhookEndpoint)
    .where(eq(webhookEndpoint.organizationId, orgId))
    .orderBy(asc(webhookEndpoint.createdAt), asc(webhookEndpoint.id))

/** What someone entered, without spaces around it. Fails when it is not valid, or
 * when HirePug would refuse to send to the address as it is now. */
async function check<T extends Partial<WebhookInput>>(input: T) {
  const parsed = webhookSchema.partial().safeParse(input)
  if (!parsed.success) throw new Error(parsed.error.issues[0]!.message)
  const { url } = parsed.data
  if (url && getEnv().BILLING_ENABLED) {
    // A name that is not known yet is fine: each attempt checks it again.
    const addresses = await findAddresses(url).catch(() => [])
    if (!isAllowed(addresses)) throw new Error(notPublic)
  }
  return { ...input, ...parsed.data }
}

/** Returns the secret, which nothing returns after this. */
export async function addWebhook(
  orgId: string,
  userId: string,
  input: WebhookInput,
) {
  const values = await check(input)
  const secret = `whsec_${randomBytes(24).toString('base64url')}`
  return getDb().transaction(async (tx) => {
    await lockOrganization(tx, orgId)
    const count = await tx.$count(
      webhookEndpoint,
      eq(webhookEndpoint.organizationId, orgId),
    )
    if (count >= MAX_WEBHOOKS) throw new Error(tooManyWebhooks)
    await tx
      .insert(webhookEndpoint)
      .values({ ...values, secret, organizationId: orgId, createdBy: userId })
    return { secret }
  })
}

/** Changes only what is given. */
export async function updateWebhook(
  orgId: string,
  id: string,
  input: Partial<WebhookInput>,
) {
  const changed = await getDb()
    .update(webhookEndpoint)
    .set(await check(input))
    .where(isWebhook(orgId, id))
    .returning({ id: webhookEndpoint.id })
  if (changed.length === 0) throw gone()
}

/** Switching one off also drops what still waits. */
export function setWebhookActive(orgId: string, id: string, active: boolean) {
  return getDb().transaction(async (tx) => {
    const changed = await tx
      .update(webhookEndpoint)
      .set({ active })
      .where(isWebhook(orgId, id))
      .returning({ id: webhookEndpoint.id })
    if (changed.length === 0) throw gone()
    if (!active) await forgetWebhooks(tx, isWebhook(orgId, id))
  })
}

/** Does nothing when a teammate was faster. */
export function deleteWebhook(orgId: string, id: string) {
  return getDb().transaction(async (tx) => {
    // Waits for changes that are queueing something for it.
    await tx
      .select({ id: webhookEndpoint.id })
      .from(webhookEndpoint)
      .where(isWebhook(orgId, id))
      .for('update')
    await forgetWebhooks(tx, isWebhook(orgId, id))
    await tx.delete(webhookEndpoint).where(isWebhook(orgId, id))
  })
}

/** Counts only what is queued. */
export function testWebhook(orgId: string, id: string) {
  return getDb().transaction(async (tx) => {
    const [webhook] = await tx
      .select({ active: webhookEndpoint.active })
      .from(webhookEndpoint)
      .where(isWebhook(orgId, id))
      // Switching it off waits for this, see `queueEvents`.
      .for('share')
    if (!webhook) throw gone()
    if (!webhook.active) throw new Error('Switch this webhook on first.')
    if (!(await allowTestEvent(tx, orgId)))
      throw new Error(
        'Too many test events in a short time. Try again in a few minutes.',
      )
    await queuePing(tx, orgId, id)
  })
}
