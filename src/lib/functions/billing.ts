import { queryOptions } from '@tanstack/react-query'
import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { setResponseStatus } from '@tanstack/react-start/server'
import { z } from 'zod'
import { requireAdmin, requireOwnerEvenIfReadOnly } from '#/lib/middleware.ts'
import { intervals, planIds, plans, priceOf } from '#/server/billing/plans.ts'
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
    return {
      plan: billing.plan,
      interval: billing.interval,
      status: billing.status,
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
 * address, or null when the plan already changed. Changes nothing when a plan
 * runs that the page did not show yet, and returns that plan as `found`.
 */
export const choosePlan = createServerFn({ method: 'POST' })
  .middleware([requireOwnerEvenIfReadOnly])
  .validator(
    z.object({
      plan: z.enum(planIds),
      interval: z.enum(intervals),
      /** Whether the page showed a running plan when the owner chose. */
      hasSubscription: z.boolean(),
    }),
  )
  .handler(async ({ data, context }) => {
    const billing = await billingOr404(context.orgId)
    const product = productId(data.plan, data.interval)
    const driver = getBillingDriver()

    if (billing.hasSubscription && billing.subscriptionId) {
      // The owner asked for a checkout, not to change what was just paid for.
      if (!data.hasSubscription) {
        const { name } = plans[billing.plan]
        return { url: null, found: { name, status: billing.status } }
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
      throw new Error('Your plan always shows "Powered by HirePug".')
    }
    await setHideBranding(context.orgId, data.hide)
  })
