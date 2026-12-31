import { and, asc, count, eq, gt, isNull, or, sql } from 'drizzle-orm'
import { overLimitText } from '#/lib/email-limit.ts'
import { TRIAL_PLAN, plans } from '#/server/billing/plans.ts'
import type { Interval, Plan } from '#/server/billing/plans.ts'
import { planOfProduct } from '#/server/billing/products.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import {
  billingEvent,
  deletedOrganization,
  emailCount,
  job,
  organization,
  replacedSubscription,
  subscription,
} from '#/server/db/schema.ts'
import { getBillingDriver } from '#/server/drivers/billing/index.ts'
import type {
  BillingEvent,
  SubscriptionState,
} from '#/server/drivers/billing/index.ts'
import { getEnv } from '#/server/env.ts'
import { logError } from '#/server/log-error.ts'

// Everything here runs only with BILLING_ENABLED. Self-hosters never reach it.

type SubscriptionRow = typeof subscription.$inferSelect

const DAY = 86_400_000
const VISITOR_EMAILS_PER_DAY = 2000

/** What a subscription allows, at one moment. */
export function billingState(row: SubscriptionRow, now = new Date()) {
  // Until a first payment arrives, a chosen plan gives no more than the trial.
  const onTrial = !row.hasRun && row.status !== 'active'
  // A canceled plan stays usable until the end of what was paid for.
  const ended =
    row.status === 'canceled' &&
    (!row.currentPeriodEnd || row.currentPeriodEnd <= now)
  const plan: Plan = onTrial ? TRIAL_PLAN : row.plan
  return {
    /** The plan that was chosen, which may not be paid for yet. */
    plan: row.plan,
    interval: row.interval,
    status: row.status,
    /** Data can be seen, exported and deleted, nothing else. */
    readOnly: onTrial ? row.trialEndsAt <= now : ended,
    /** Null once a plan was paid for. */
    trialDaysLeft: onTrial
      ? Math.max(
          0,
          Math.ceil((row.trialEndsAt.getTime() - now.getTime()) / DAY),
        )
      : null,
    currentPeriodEnd: row.currentPeriodEnd,
    openJobLimit: plans[plan].openJobs,
    /** Emails to candidates per UTC day. Null: no limit. */
    dailyEmailLimit: onTrial
      ? getEnv().EMAIL_DAILY_CAP_TRIAL
      : plan === 'unlimited'
        ? null
        : getEnv().EMAIL_DAILY_CAP_PAID,
    /** Emails that visitors make HirePug send, in any 24 hours. None on trial:
     * anyone can start one, and write what those emails say. */
    visitorEmailLimit: onTrial ? 0 : VISITOR_EMAILS_PER_DAY,
    canHideBranding: !onTrial && plans[plan].canHideBranding,
    hasSubscription:
      Boolean(row.providerSubscriptionId) && row.status !== 'canceled',
    customerId: row.providerCustomerId,
    subscriptionId: row.providerSubscriptionId,
  }
}
export type BillingState = ReturnType<typeof billingState>

/** The organization's subscription row. The first look starts its trial. */
async function findSubscription(
  orgId: string,
  db: Tx | ReturnType<typeof getDb>,
) {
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
export async function getBilling(
  orgId: string,
  db: Tx | ReturnType<typeof getDb> = getDb(),
) {
  if (!getEnv().BILLING_ENABLED) return null
  return billingState(await findSubscription(orgId, db))
}

export async function isReadOnly(orgId: string) {
  return (await getBilling(orgId))?.readOnly ?? false
}

/** The day that the limit on emails is about, in UTC wherever this runs. */
export const limitDay = (at = new Date()) => at.toISOString().slice(0, 10)

/** How many emails to candidates are left today. Null: there is no limit. */
export async function findEmailsLeft(orgId: string) {
  const limit = (await getBilling(orgId))?.dailyEmailLimit ?? null
  if (limit === null) return null
  const [row] = await getDb()
    .select({ count: emailCount.count })
    .from(emailCount)
    .where(
      and(eq(emailCount.organizationId, orgId), eq(emailCount.day, limitDay())),
    )
  return { left: Math.max(0, limit - (row?.count ?? 0)), limit }
}

/**
 * Counts emails to candidates that are about to be queued, or scheduled for
 * `at`, and returns how many of them may go. Fails when they are more than the
 * plan allows that day, so the transaction must not go on after that. With
 * `partly` it counts as many as there is room for instead. Until the transaction
 * ends, others of the organization wait here.
 */
export async function countEmails(
  tx: Tx,
  orgId: string,
  added: number,
  {
    neverRefuse = false,
    partly = false,
    at,
  }: { neverRefuse?: boolean; partly?: boolean; at?: Date } = {},
): Promise<number> {
  const day = limitDay(at)
  const billing = await getBilling(orgId, tx)
  if (!billing || added === 0) return added
  const [row] = await tx
    .insert(emailCount)
    .values({ organizationId: orgId, day, count: added })
    .onConflictDoUpdate({
      target: [emailCount.organizationId, emailCount.day],
      set: { count: sql`${emailCount.count} + ${added}` },
    })
    .returning({ count: emailCount.count })
  const limit = billing.dailyEmailLimit
  if (neverRefuse || limit === null || row!.count <= limit) return added
  const left = limit - (row!.count - added)
  if (partly) {
    // A cancellation can have gone above the limit.
    const allowed = Math.max(0, left)
    await tx
      .update(emailCount)
      .set({ count: row!.count - added + allowed })
      .where(and(eq(emailCount.organizationId, orgId), eq(emailCount.day, day)))
    return allowed
  }
  const later =
    day === limitDay()
      ? undefined
      : new Date(day).toLocaleDateString('en-GB', {
          dateStyle: 'medium',
          timeZone: 'UTC',
        })
  throw new Error(overLimitText(added, left, limit, later))
}

/** Gives back the places of scheduled emails that do not go at these times. Call
 * it before `countEmails`. */
export async function uncountEmails(tx: Tx, orgId: string, times: Date[]) {
  if (!getEnv().BILLING_ENABLED || times.length === 0) return
  // Two changes that each touch several days could block each other.
  await tx
    .select({ id: subscription.id })
    .from(subscription)
    .where(eq(subscription.organizationId, orgId))
    .for('no key update')
  for (const at of times) {
    await tx
      .update(emailCount)
      .set({ count: sql`greatest(${emailCount.count} - 1, 0)` })
      .where(
        and(
          eq(emailCount.organizationId, orgId),
          eq(emailCount.day, limitDay(at)),
        ),
      )
  }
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
    ...(state.status === 'active' && { hasRun: true }),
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
    .where(
      and(
        eq(subscription.organizationId, orgId),
        // Another plan may have been paid for in the meantime.
        eq(subscription.providerSubscriptionId, state.subscriptionId),
      ),
    )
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

/** The organization of a subscription, for events that do not name it. */
async function organizationOf(tx: Tx, subscriptionId: string) {
  const [current] = await tx
    .select({ id: subscription.organizationId })
    .from(subscription)
    .where(eq(subscription.providerSubscriptionId, subscriptionId))
  if (current) return current.id
  const [replaced] = await tx
    .select({ id: replacedSubscription.organizationId })
    .from(replacedSubscription)
    .where(eq(replacedSubscription.id, subscriptionId))
  return replaced?.id
}

/** The replaced subscriptions that the provider has not confirmed as ended. */
export async function findUnconfirmed(
  orgId: string,
  tx: Tx | ReturnType<typeof getDb> = getDb(),
) {
  const rows = await tx
    .select({ id: replacedSubscription.id })
    .from(replacedSubscription)
    .where(
      and(
        eq(replacedSubscription.organizationId, orgId),
        isNull(replacedSubscription.canceledAt),
      ),
    )
  return rows.map((row) => row.id)
}

/**
 * Ends subscriptions with the provider, all at the same time, so together they
 * take no longer than one. False when it did not confirm every one of them.
 */
export async function cancelSubscriptions(ids: string[], about = '') {
  const ended = await Promise.all(
    ids.map(async (id) => {
      try {
        await getBillingDriver().cancelSubscription(id)
      } catch (error) {
        logError(`[billing] could not cancel ${id}${about}:`, error)
        return false
      }
      await getDb()
        .update(replacedSubscription)
        .set({ canceledAt: new Date() })
        .where(
          and(
            eq(replacedSubscription.id, id),
            isNull(replacedSubscription.canceledAt),
          ),
        )
      console.log(`[billing] canceled ${id}${about}`)
      return true
    }),
  )
  return ended.every(Boolean)
}

/** Replaced plans to tell the owners about: for 30 days after they ended. */
export function listReplacedPlans(orgId: string) {
  return getDb()
    .select({
      plan: replacedSubscription.plan,
      interval: replacedSubscription.interval,
      canceledAt: replacedSubscription.canceledAt,
    })
    .from(replacedSubscription)
    .where(
      and(
        eq(replacedSubscription.organizationId, orgId),
        replacedSubscription.wasRunning,
        or(
          isNull(replacedSubscription.canceledAt),
          gt(replacedSubscription.canceledAt, new Date(Date.now() - 30 * DAY)),
        ),
      ),
    )
    .orderBy(asc(replacedSubscription.createdAt))
}

/**
 * Changes the organization's plan to what an event says, if it is about it.
 * Of the subscriptions that ever ran, the one created last is the plan. Until
 * one did, the first that HirePug hears of holds the place, and none is ended.
 */
async function applyState(
  tx: Tx,
  organizationId: string | undefined,
  { state, at, createdAt }: BillingEvent,
) {
  if (!organizationId) return 'unknown'
  // Before the subscription, in the same order as deleteOrganization.
  const [org] = await tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .for('key share')
  // An organization that was deleted, or one HirePug never saw.
  if (!org) return (await isPlanOfDeleted(tx, state)) ? 'deleted' : 'unknown'
  const [row] = await tx
    .select()
    .from(subscription)
    .where(eq(subscription.organizationId, organizationId))
    .for('update')
  const product = planOfProduct(state.productId)
  const runs = state.status === 'active'
  const values = { ...changes(state, at), providerCreatedAt: createdAt }
  if (!row) {
    if (!product) return 'ignored'
    await tx.insert(subscription).values({
      organizationId,
      plan: TRIAL_PLAN,
      trialEndsAt: new Date(),
      ...values,
    })
    return 'applied'
  }

  const currentId = row.providerSubscriptionId
  if (currentId === state.subscriptionId) {
    if (row.lastEventAt && at < row.lastEventAt) {
      // Too late for the plan, but it still proves that it was paid for.
      if (runs) {
        await tx
          .update(subscription)
          .set({ hasRun: true })
          .where(eq(subscription.id, row.id))
      }
      return 'stale'
    }
  } else {
    const [replaced] = await tx
      .select()
      .from(replacedSubscription)
      .where(eq(replacedSubscription.id, state.subscriptionId))
    if (replaced) return 'replaced'
    if (!product) return 'ignored'
    if (currentId) {
      const newer = !row.providerCreatedAt || createdAt > row.providerCreatedAt
      // Not known to be paid for. A payment sends another event.
      const isUnpaid = newer && state.status === 'past_due'
      // shortcut: this forgets it, so an older "active" that arrives after its
      // end counts as new. Remember ignored ones if that ever happens.
      if (!runs && (!row.hasRun || isUnpaid)) return 'ignored'
      // A paused plan can be resumed, and a canceled one works until its end.
      // So only one that runs may take its place.
      if (row.hasRun && (!newer || !runs)) {
        await tx.insert(replacedSubscription).values({
          id: state.subscriptionId,
          organizationId,
          ...product,
          wasRunning: runs,
        })
        return 'replaced'
      }
      // One created after this may still be paid for, and is then the plan
      // again. So it is not ended, as when this one had been heard of first.
      if (newer || row.status !== 'past_due') {
        await tx.insert(replacedSubscription).values({
          id: currentId,
          organizationId,
          plan: row.plan,
          interval: row.interval,
          wasRunning: row.hasRun && row.status !== 'canceled',
        })
      }
    }
  }
  await tx.update(subscription).set(values).where(eq(subscription.id, row.id))
  return 'applied'
}

/**
 * Applies a webhook event once. Returns what happened, for the log and tests,
 * and the subscriptions the caller has to cancel before it calls `markHandled`:
 * until then the event does not count as handled.
 */
export function applyBillingEvent(event: BillingEvent) {
  return getDb().transaction(async (tx) => {
    if (!(await markHandled(event, tx))) {
      return { result: 'duplicate' as const, toCancel: [] }
    }
    const { state } = event
    // The checkout's metadata names the organization. Later events may only
    // carry the subscription's id.
    const organizationId =
      state.organizationId ?? (await organizationOf(tx, state.subscriptionId))
    const result = await applyState(tx, organizationId, event)
    let toCancel: string[] = []
    if (result === 'deleted') toCancel = [state.subscriptionId]
    else if (organizationId)
      toCancel = await findUnconfirmed(organizationId, tx)
    if (toCancel.length > 0) {
      await tx.delete(billingEvent).where(eq(billingEvent.id, event.id))
    }
    return { result, toCancel }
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
