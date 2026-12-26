import { and, count, eq } from 'drizzle-orm'
import { TRIAL_PLAN, plans } from '#/server/billing/plans.ts'
import type { Interval, Plan } from '#/server/billing/plans.ts'
import { planOfProduct } from '#/server/billing/products.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import {
  billingEvent,
  deletedOrganization,
  job,
  organization,
  subscription,
} from '#/server/db/schema.ts'
import type {
  BillingEvent,
  SubscriptionState,
} from '#/server/drivers/billing/index.ts'
import { getEnv } from '#/server/env.ts'

// Everything here runs only with BILLING_ENABLED. Self-hosters never reach it.

type SubscriptionRow = typeof subscription.$inferSelect

const DAY = 86_400_000

/** What a subscription allows, at one moment. */
export function billingState(row: SubscriptionRow, now = new Date()) {
  const trialing = row.status === 'trialing'
  const trialOver = trialing && row.trialEndsAt <= now
  // A canceled plan stays usable until the end of what was paid for.
  const ended =
    row.status === 'canceled' &&
    (!row.currentPeriodEnd || row.currentPeriodEnd <= now)
  const plan: Plan = trialing ? TRIAL_PLAN : row.plan
  return {
    plan,
    interval: row.interval,
    status: row.status,
    /** Data can be seen, exported and deleted, nothing else. */
    readOnly: trialOver || ended,
    trialDaysLeft: trialing
      ? Math.max(
          0,
          Math.ceil((row.trialEndsAt.getTime() - now.getTime()) / DAY),
        )
      : null,
    currentPeriodEnd: row.currentPeriodEnd,
    openJobLimit: plans[plan].openJobs,
    canHideBranding: !trialing && plans[plan].canHideBranding,
    hasSubscription:
      Boolean(row.providerSubscriptionId) && row.status !== 'canceled',
    customerId: row.providerCustomerId,
    subscriptionId: row.providerSubscriptionId,
  }
}
export type BillingState = ReturnType<typeof billingState>

/** The organization's subscription row. The first look starts its trial. */
async function findSubscription(orgId: string) {
  const db = getDb()
  const [row] = await db
    .select()
    .from(subscription)
    .where(eq(subscription.organizationId, orgId))
  if (row) return row
  await db
    .insert(subscription)
    .values({
      organizationId: orgId,
      plan: TRIAL_PLAN,
      trialEndsAt: new Date(Date.now() + getEnv().TRIAL_DAYS * DAY),
    })
    .onConflictDoNothing()
  const [created] = await db
    .select()
    .from(subscription)
    .where(eq(subscription.organizationId, orgId))
  return created!
}

/** Null when billing is off: no plan, no limits, nothing read-only. */
export async function getBilling(orgId: string) {
  if (!getEnv().BILLING_ENABLED) return null
  return billingState(await findSubscription(orgId))
}

export async function isReadOnly(orgId: string) {
  return (await getBilling(orgId))?.readOnly ?? false
}

export async function countOpenJobs(
  orgId: string,
  tx: Tx | ReturnType<typeof getDb> = getDb(),
) {
  const [row] = await tx
    .select({ n: count() })
    .from(job)
    .where(and(eq(job.organizationId, orgId), eq(job.status, 'open')))
  return row!.n
}

function changes(state: SubscriptionState, at: Date) {
  const found = planOfProduct(state.productId)
  return {
    ...(found && { plan: found.plan, interval: found.interval }),
    status: state.status,
    currentPeriodEnd: state.currentPeriodEnd,
    provider: getEnv().BILLING_DRIVER,
    providerSubscriptionId: state.subscriptionId,
    ...(state.customerId && { providerCustomerId: state.customerId }),
    lastEventAt: at,
  }
}

/** After HirePug itself changed the plan with the provider. */
export async function saveSubscriptionState(
  orgId: string,
  state: SubscriptionState,
) {
  await getDb()
    .update(subscription)
    .set(changes(state, new Date()))
    .where(eq(subscription.organizationId, orgId))
}

/** So that a repeated delivery changes nothing. False if it was there. */
export async function markHandled(
  event: BillingEvent,
  tx: Tx | ReturnType<typeof getDb> = getDb(),
) {
  const added = await tx
    .insert(billingEvent)
    .values({ id: event.id })
    .onConflictDoNothing()
    .returning({ id: billingEvent.id })
  return added.length > 0
}

/** Whether an event is about one of our plans, for a deleted organization. */
async function isPlanOfDeleted(tx: Tx, state: SubscriptionState) {
  if (!state.organizationId || !planOfProduct(state.productId)) return false
  const [found] = await tx
    .select()
    .from(deletedOrganization)
    .where(eq(deletedOrganization.id, state.organizationId))
  return Boolean(found)
}

/**
 * Applies a webhook event once. Returns what happened, for the log and tests.
 * After `deleted`, the caller has to cancel the subscription and then call
 * `markHandled`: until then the event does not count as handled.
 */
export function applyBillingEvent(event: BillingEvent) {
  return getDb().transaction(async (tx) => {
    if (!(await markHandled(event, tx))) return 'duplicate' as const

    const { state } = event
    // The checkout's metadata names the organization. Later events may only
    // carry the subscription's id.
    const [row] = state.organizationId
      ? await tx
          .select()
          .from(subscription)
          .where(eq(subscription.organizationId, state.organizationId))
          .for('update')
      : await tx
          .select()
          .from(subscription)
          .where(eq(subscription.providerSubscriptionId, state.subscriptionId))
          .for('update')
    if (!row) {
      // An organization that was deleted, or one HirePug never saw.
      const [org] = state.organizationId
        ? await tx
            .select({ id: organization.id })
            .from(organization)
            .where(eq(organization.id, state.organizationId))
        : []
      if (!org) {
        if (!(await isPlanOfDeleted(tx, state))) return 'unknown' as const
        await tx.delete(billingEvent).where(eq(billingEvent.id, event.id))
        return 'deleted' as const
      }
      await tx.insert(subscription).values({
        organizationId: org.id,
        plan: TRIAL_PLAN,
        trialEndsAt: new Date(),
        ...changes(state, event.at),
      })
      return 'applied' as const
    }
    if (row.lastEventAt && event.at < row.lastEventAt) return 'stale' as const
    await tx
      .update(subscription)
      .set(changes(state, event.at))
      .where(eq(subscription.id, row.id))
    return 'applied' as const
  })
}

/** Whether moving to a plan leaves room for the jobs that are open now. */
export async function jobsToCloseFor(orgId: string, plan: Plan) {
  const limit = plans[plan].openJobs
  if (limit === null) return 0
  return Math.max(0, (await countOpenJobs(orgId)) - limit)
}

export async function setHideBranding(orgId: string, hide: boolean) {
  await getDb()
    .update(organization)
    .set({ hideBranding: hide })
    .where(eq(organization.id, orgId))
}

export type { Interval, Plan }
