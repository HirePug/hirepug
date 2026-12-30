import { queryOptions } from '@tanstack/react-query'
import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { setResponseStatus } from '@tanstack/react-start/server'
import { z } from 'zod'
import { requireAdmin, requireOwnerEvenIfReadOnly } from '#/lib/middleware.ts'
import {
  TRIAL_PLAN,
  intervals,
  planIds,
  plans,
  priceOf,
} from '#/server/billing/plans.ts'
import { productId } from '#/server/billing/products.ts'
import {
  countOpenJobs,
  getBilling,
  jobsToCloseFor,
  listReplacedPlans,
  saveSubscriptionState,
  setHideBranding,
} from '#/server/db/billing.ts'
import { getBillingDriver } from '#/server/drivers/billing/index.ts'
import { getEnv } from '#/server/env.ts'

// Only owners manage the plan, and they can do so while the account is
// read-only, since choosing a plan is how it stops being read-only.

/** The billing state, or 404 when billing is off. */
async function billingOr404(orgId: string) {
  const billing = await getBilling(orgId)
  if (!billing) throw notFound()
  return billing
}

export const getBillingPage = createServerFn()
  .middleware([requireOwnerEvenIfReadOnly])
  .handler(async ({ context: { orgId } }) => {
    const billing = await billingOr404(orgId)
    // Canceled before it was ever paid for: only the trial is left.
    const backOnTrial =
      billing.status === 'canceled' && billing.trialDaysLeft !== null
    return {
      plan: backOnTrial ? TRIAL_PLAN : billing.plan,
      interval: billing.interval,
      status: backOnTrial ? 'trialing' : billing.status,
      trialDaysLeft: billing.trialDaysLeft,
      readOnly: billing.readOnly,
      currentPeriodEnd: billing.currentPeriodEnd?.toISOString() ?? null,
      hasSubscription: billing.hasSubscription,
      canOpenPortal: Boolean(billing.customerId),
      openJobs: await countOpenJobs(orgId),
      openJobLimit: billing.openJobLimit,
      replacedPlans: (await listReplacedPlans(orgId)).map((row) => ({
        name: plans[row.plan].name,
        interval: row.interval,
        canceledAt: row.canceledAt?.toISOString() ?? null,
      })),
      plans: planIds.map((id) => ({
        id,
        name: plans[id].name,
        monthly: priceOf(id, 'monthly'),
        annual: priceOf(id, 'annual'),
        openJobs: plans[id].openJobs,
        canHideBranding: plans[id].canHideBranding,
      })),
    }
  })

export const billingPageQuery = queryOptions({
  queryKey: ['billing'],
  queryFn: () => getBillingPage(),
})

/**
 * Starts a checkout, or changes a paid plan right away. Returns the checkout
 * address, or null when the plan already changed. Does nothing when the running
 * plan that the page showed has ended, or when another one runs, and returns the
 * plan as `found`.
 */
export const choosePlan = createServerFn({ method: 'POST' })
  .middleware([requireOwnerEvenIfReadOnly])
  .validator(
    z.object({
      plan: z.enum(planIds),
      interval: z.enum(intervals),
      /** The running plan on the page when the owner chose, or null. */
      shown: z
        .object({ plan: z.enum(planIds), interval: z.enum(intervals) })
        .nullable(),
    }),
  )
  .handler(async ({ data, context }) => {
    const billing = await billingOr404(context.orgId)
    const product = productId(data.plan, data.interval)
    const driver = getBillingDriver()
    const { interval, status } = billing
    const found = { name: plans[billing.plan].name, interval, status }

    if (billing.hasSubscription && billing.subscriptionId) {
      // The owner did not choose to change this plan: it was just paid for, or
      // another owner just changed to it.
      if (
        data.shown?.plan !== billing.plan ||
        data.shown.interval !== billing.interval
      ) {
        return { url: null, found }
      }
      if (billing.plan === data.plan && billing.interval === data.interval) {
        return { url: null }
      }
      const toClose = await jobsToCloseFor(context.orgId, data.plan)
      if (toClose > 0) {
        setResponseStatus(409)
        throw new Error(
          `${plans[data.plan].name} allows ${plans[data.plan].openJobs} open jobs. Close ${toClose} ${toClose === 1 ? 'job' : 'jobs'} first.`,
        )
      }
      const state = await driver.changePlan(billing.subscriptionId, product)
      await saveSubscriptionState(context.orgId, state)
      return { url: null }
    }
    // The owner confirmed a change of a running plan, not a new purchase.
    if (data.shown) return { url: null, found }
    const url = await driver.createCheckout({
      organizationId: context.orgId,
      productId: product,
      email: context.user.email,
      successUrl: `${getEnv().APP_URL}/settings/billing?checkout=done`,
    })
    return { url }
  })

/** The payment provider's page for cards, invoices and cancelling. */
export const openBillingPortal = createServerFn({ method: 'POST' })
  .middleware([requireOwnerEvenIfReadOnly])
  .handler(async ({ context }) => {
    const billing = await billingOr404(context.orgId)
    if (!billing.customerId) throw new Error('There is no subscription yet.')
    return { url: await getBillingDriver().getPortalUrl(billing.customerId) }
  })

/** Hides "Powered by HirePug" on plans that allow it. */
export const saveBranding = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ hide: z.boolean() }))
  .handler(async ({ data, context }) => {
    const billing = await billingOr404(context.orgId)
    if (data.hide && !billing.canHideBranding) {
      setResponseStatus(403)
      throw new Error(
        'Only a paid Growth, Scale or Unlimited plan can hide "Powered by HirePug".',
      )
    }
    await setHideBranding(context.orgId, data.hide)
  })
