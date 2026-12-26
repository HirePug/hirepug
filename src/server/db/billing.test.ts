import { readFileSync } from 'node:fs'
import { eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { handleBillingWebhook } from '#/server/billing/webhook.ts'
import {
  applyBillingEvent,
  billingState,
  countOpenJobs,
  getBilling,
  isReadOnly,
  jobsToCloseFor,
} from '#/server/db/billing.ts'
import { getDb } from '#/server/db/client.ts'
import * as jobs from '#/server/db/jobs.ts'
import {
  billingEvent,
  job,
  organization,
  subscription,
  user,
} from '#/server/db/schema.ts'
import { signCreemBody } from '#/server/drivers/billing/creem.ts'
import {
  WebhookSignatureError,
  getBillingDriver,
} from '#/server/drivers/billing/index.ts'
import { getEnv } from '#/server/env.ts'
import { asOwner, joinAsOwner } from '../../../test/viewer.ts'

const SECRET = 'whsec_test'
const env = getEnv()
const products = {
  CREEM_PRODUCT_STARTER_MONTHLY: 'prod_starter_monthly',
  CREEM_PRODUCT_STARTER_ANNUAL: 'prod_starter_annual',
  CREEM_PRODUCT_GROWTH_MONTHLY: 'prod_growth_monthly',
  CREEM_PRODUCT_GROWTH_ANNUAL: 'prod_growth_annual',
  CREEM_PRODUCT_SCALE_MONTHLY: 'prod_scale_monthly',
  CREEM_PRODUCT_SCALE_ANNUAL: 'prod_scale_annual',
  CREEM_PRODUCT_UNLIMITED_MONTHLY: 'prod_unlimited_monthly',
  CREEM_PRODUCT_UNLIMITED_ANNUAL: 'prod_unlimited_annual',
}

let orgId: string
let userId: string

function turnBillingOn() {
  Object.assign(env, products, {
    BILLING_ENABLED: true,
    BILLING_DRIVER: 'fake',
    CREEM_WEBHOOK_SECRET: SECRET,
    TRIAL_DAYS: 14,
  })
}

afterAll(() => {
  env.BILLING_ENABLED = false
})

beforeEach(async () => {
  turnBillingOn()
  await getDb().delete(billingEvent)
  await getDb().delete(organization)
  await getDb().delete(user)
  const [person] = await getDb()
    .insert(user)
    .values({ name: 'Owner', email: 'owner@x.com' })
    .returning()
  userId = person!.id
  const [org] = await getDb()
    .insert(organization)
    .values({ name: 'Acme', slug: 'acme' })
    .returning()
  orgId = org!.id
  await joinAsOwner(userId, orgId)
})

/** A recorded Creem event, for this test's organization. */
function fixture(name: string) {
  return readFileSync(
    new URL(`../drivers/billing/fixtures/${name}.json`, import.meta.url),
    'utf8',
  ).replaceAll('{{org}}', orgId)
}

const signed = (body: string, secret = SECRET) =>
  new Headers({ 'creem-signature': signCreemBody(body, secret) })

async function deliver(name: string) {
  const body = fixture(name)
  const event = getBillingDriver().parseWebhook(body, signed(body))
  return event && applyBillingEvent(event)
}

const row = async () =>
  (
    await getDb()
      .select()
      .from(subscription)
      .where(eq(subscription.organizationId, orgId))
  )[0]!

async function publishJobs(n: number, limit: number | null) {
  for (let i = 0; i < n; i++) {
    const id = await jobs.createJob(asOwner(orgId, userId), {
      ...newJob,
      title: `Job ${i}`,
      description: '<p>Work</p>',
    })
    await jobs.changeJobStatus(asOwner(orgId), id, 'publish', limit)
  }
}

describe('with billing off', () => {
  it('has no plan, no limits and nothing read-only', async () => {
    env.BILLING_ENABLED = false
    expect(await getBilling(orgId)).toBeNull()
    expect(await isReadOnly(orgId)).toBe(false)
    await publishJobs(20, null)
    expect(await getDb().select().from(subscription)).toEqual([])
  })

  it('answers webhooks with 404', async () => {
    env.BILLING_ENABLED = false
    const body = fixture('checkout-completed')
    const response = await handleBillingWebhook(body, signed(body))
    expect(response.status).toBe(404)
  })
})

describe('the trial', () => {
  it('starts on first look, with the Starter limit and the branding', async () => {
    const billing = (await getBilling(orgId))!
    expect(billing).toMatchObject({
      status: 'trialing',
      plan: 'starter',
      trialDaysLeft: 14,
      readOnly: false,
      openJobLimit: 3,
      canHideBranding: false,
      hasSubscription: false,
    })
  })

  it('makes the organization read-only when it ends', async () => {
    await getBilling(orgId)
    await getDb()
      .update(subscription)
      .set({ trialEndsAt: new Date(Date.now() - 1000) })
      .where(eq(subscription.organizationId, orgId))
    expect(await isReadOnly(orgId)).toBe(true)
  })
})

describe('billingState', () => {
  const base = {
    ...({} as typeof subscription.$inferSelect),
    plan: 'growth' as const,
    interval: 'monthly' as const,
    trialEndsAt: new Date('2026-01-01'),
    providerSubscriptionId: 'sub_1',
  }
  const now = new Date('2026-06-01')

  it('keeps a canceled plan until its period ends', () => {
    const until = (end: string) =>
      billingState(
        { ...base, status: 'canceled', currentPeriodEnd: new Date(end) },
        now,
      ).readOnly
    expect(until('2026-06-15')).toBe(false)
    expect(until('2026-05-15')).toBe(true)
  })

  it('keeps full access while a payment is past due', () => {
    const state = billingState(
      { ...base, status: 'past_due', currentPeriodEnd: null },
      now,
    )
    expect(state).toMatchObject({ readOnly: false, canHideBranding: true })
  })

  it('has no open-job limit on Unlimited', () => {
    const state = billingState(
      { ...base, plan: 'unlimited', status: 'active', currentPeriodEnd: null },
      now,
    )
    expect(state.openJobLimit).toBeNull()
  })
})

describe('the open-job limit', () => {
  it('blocks publishing and reopening past the limit', async () => {
    await publishJobs(3, 3)
    await expect(publishJobs(1, 3)).rejects.toThrow(jobs.OpenJobLimitError)

    const [first] = await getDb().select().from(job).limit(1)
    await jobs.changeJobStatus(asOwner(orgId), first!.id, 'close', 3)
    await publishJobs(1, 3)
    await expect(
      jobs.changeJobStatus(asOwner(orgId), first!.id, 'reopen', 3),
    ).rejects.toThrow(/allows 3 open jobs/)
  })

  it('gives back the place of a job that closed by itself', async () => {
    await publishJobs(3, 3)
    const [first] = await getDb().select().from(job).limit(1)
    const closesAt = new Date(Date.now() - 1000)
    await getDb()
      .update(job)
      .set({ closesAt, closesAtTimeZone: 'UTC' })
      .where(eq(job.id, first!.id))
    await jobs.closeExpiredJobs()
    expect(await countOpenJobs(orgId)).toBe(2)
    await publishJobs(1, 3)
    // A refused reopening leaves the date alone.
    await expect(
      jobs.changeJobStatus(asOwner(orgId), first!.id, 'reopen', 3),
    ).rejects.toThrow(jobs.OpenJobLimitError)
    expect(await jobs.findJob(asOwner(orgId), first!.id)).toMatchObject({
      status: 'closed',
      closesAt,
    })
  })

  it('counts unlisted jobs too', async () => {
    await publishJobs(2, 3)
    const publishUnlisted = async () => {
      const id = await jobs.createJob(asOwner(orgId, userId), {
        ...newJob,
        title: 'Unlisted',
        description: '<p>Work</p>',
        visibility: 'unlisted',
      })
      await jobs.changeJobStatus(asOwner(orgId), id, 'publish', 3)
    }
    await publishUnlisted()
    expect(await countOpenJobs(orgId)).toBe(3)
    await expect(publishUnlisted()).rejects.toThrow(jobs.OpenJobLimitError)
    await expect(publishJobs(1, 3)).rejects.toThrow(jobs.OpenJobLimitError)
  })

  it('says how many jobs to close before a smaller plan', async () => {
    await publishJobs(8, null)
    expect(await jobsToCloseFor(orgId, 'starter')).toBe(5)
    expect(await jobsToCloseFor(orgId, 'growth')).toBe(0)
    expect(await jobsToCloseFor(orgId, 'unlimited')).toBe(0)
  })
})

describe('webhooks', () => {
  beforeEach(async () => {
    await getBilling(orgId)
  })

  it('refuses a wrong or missing signature', () => {
    const body = fixture('checkout-completed')
    const parse = (headers: Headers) =>
      getBillingDriver().parseWebhook(body, headers)
    expect(() => parse(signed(body, 'other'))).toThrow(WebhookSignatureError)
    expect(() => parse(new Headers())).toThrow(WebhookSignatureError)
    expect(() => parse(signed(body.replace('growth', 'unlimited')))).toThrow(
      WebhookSignatureError,
    )
  })

  it('answers a wrong signature with 401 and changes nothing', async () => {
    const body = fixture('checkout-completed')
    const response = await handleBillingWebhook(body, signed(body, 'other'))
    expect(response.status).toBe(401)
    expect((await row()).status).toBe('trialing')
  })

  it('starts the paid plan when the checkout completes', async () => {
    expect(await deliver('checkout-completed')).toBe('applied')
    expect(await row()).toMatchObject({
      plan: 'growth',
      interval: 'annual',
      status: 'active',
      providerCustomerId: 'cust_1OcIK1GEuVvXZwD19tjq2z',
      providerSubscriptionId: 'sub_6pC2lNB6joCRQIZ1aMrTpi',
      currentPeriodEnd: new Date('2027-12-12T11:58:38.000Z'),
    })
    expect(await getBilling(orgId)).toMatchObject({
      trialDaysLeft: null,
      openJobLimit: 10,
      canHideBranding: true,
    })
  })

  it('follows renewals, plan changes, failed payments and cancellation', async () => {
    await deliver('checkout-completed')

    expect(await deliver('subscription-paid')).toBe('applied')
    expect((await row()).currentPeriodEnd).toEqual(
      new Date('2028-12-12T11:58:38.000Z'),
    )

    expect(await deliver('subscription-update')).toBe('applied')
    expect(await row()).toMatchObject({ plan: 'scale', interval: 'monthly' })

    expect(await deliver('subscription-past-due')).toBe('applied')
    expect(await row()).toMatchObject({ status: 'past_due' })
    expect(await isReadOnly(orgId)).toBe(false)

    expect(await deliver('subscription-canceled')).toBe('applied')
    expect(await row()).toMatchObject({ status: 'canceled', plan: 'scale' })
  })

  it('handles a repeated delivery once', async () => {
    await deliver('checkout-completed')
    await deliver('subscription-update')
    expect(await deliver('subscription-update')).toBe('duplicate')
    expect(await deliver('checkout-completed')).toBe('duplicate')
    expect((await row()).plan).toBe('scale')
  })

  it('ignores an older event that arrives late', async () => {
    await deliver('checkout-completed')
    await deliver('subscription-update')
    // Sent before the plan change, delivered after it.
    expect(await deliver('subscription-paid')).toBe('stale')
    expect((await row()).plan).toBe('scale')
  })

  it('ignores events that do not change a subscription', async () => {
    expect(await deliver('refund-created')).toBeUndefined()
    const body = fixture('refund-created')
    expect((await handleBillingWebhook(body, signed(body))).status).toBe(200)
  })

  it('skips events for an organization it does not know', async () => {
    const body = fixture('checkout-completed').replaceAll(
      orgId,
      crypto.randomUUID(),
    )
    const event = getBillingDriver().parseWebhook(body, signed(body))!
    expect(await applyBillingEvent(event)).toBe('unknown')
    expect((await row()).status).toBe('trialing')
  })
})
