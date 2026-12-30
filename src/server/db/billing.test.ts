import { readFileSync } from 'node:fs'
import { eq } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { receiveApplication } from '#/server/applications.ts'
import { handleBillingWebhook } from '#/server/billing/webhook.ts'
import {
  applyBillingEvent,
  billingState,
  countOpenJobs,
  findEmailsLeft,
  getBilling,
  isReadOnly,
  jobsToCloseFor,
  listReplacedPlans,
  saveSubscriptionState,
} from '#/server/db/billing.ts'
import { getDb } from '#/server/db/client.ts'
import * as jobs from '#/server/db/jobs.ts'
import { refuseJobLink } from '#/server/db/rate-limit.ts'
import {
  application,
  billingEvent,
  job,
  organization,
  replacedSubscription,
  subscription,
  user,
} from '#/server/db/schema.ts'
import {
  organizationMetadata,
  signCreemBody,
} from '#/server/drivers/billing/creem.ts'
import {
  WebhookSignatureError,
  getBillingDriver,
} from '#/server/drivers/billing/index.ts'
import { getEnv } from '#/server/env.ts'
import { asOwner, joinAsOwner } from '../../../test/viewer.ts'

const queueEmail = vi.hoisted(() =>
  vi.fn(async (_: unknown, __: unknown, ___: { to: string }) => {}),
)
vi.mock('#/server/jobs/email.ts', () => ({ queueEmail }))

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
  )
    .replaceAll('{{org}}', orgId)
    .replaceAll(
      '{{signature}}',
      organizationMetadata(orgId).organizationSignature,
    )
}

const signed = (body: string, secret = SECRET) =>
  new Headers({ 'creem-signature': signCreemBody(body, secret) })

async function deliver(name: string) {
  const body = fixture(name)
  const event = getBillingDriver().parseWebhook(body, signed(body))
  return event && (await applyBillingEvent(event)).result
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

it('the plan decides how many emails to candidates a day has', async () => {
  Object.assign(env, { EMAIL_DAILY_CAP_TRIAL: 2, EMAIL_DAILY_CAP_PAID: 5 })
  onTestFinished(() => {
    Object.assign(env, { EMAIL_DAILY_CAP_TRIAL: 50, EMAIL_DAILY_CAP_PAID: 500 })
  })
  await getBilling(orgId)
  const trial = await row()
  const later = new Date(Date.now() + 86_400_000)
  const limit = (values: Partial<typeof trial>) =>
    billingState({ ...trial, ...values }).dailyEmailLimit
  expect(limit({})).toBe(2)
  for (const status of ['active', 'past_due', 'canceled'] as const) {
    const state = { status, currentPeriodEnd: later, hasRun: true }
    for (const plan of ['starter', 'growth', 'scale'] as const) {
      expect(limit({ ...state, plan })).toBe(5)
    }
    expect(limit({ ...state, plan: 'unlimited' })).toBeNull()
  }
})

it('visitors cause no emails on trial, and 2,000 a day on every plan', async () => {
  await getBilling(orgId)
  const trial = await row()
  const limit = (values: Partial<typeof trial>) =>
    billingState({ ...trial, ...values }).visitorEmailLimit
  expect(limit({})).toBe(0)
  const currentPeriodEnd = new Date(Date.now() + 86_400_000)
  for (const status of ['active', 'past_due', 'canceled'] as const) {
    for (const plan of ['starter', 'growth', 'scale', 'unlimited'] as const) {
      expect(limit({ status, plan, currentPeriodEnd, hasRun: true })).toBe(2000)
    }
  }
})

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

describe.each(['starter', 'unlimited'] as const)(
  'a company on %s whose first payment has not arrived',
  (plan) => {
    const inAMonth = new Date(Date.now() + 30 * 86_400_000)
    const sentAt = Date.now()
    /** What Creem says about its subscription, `minutes` after the first time. */
    const hear = async (
      status: 'active' | 'past_due' | 'canceled',
      minutes = 0,
    ) =>
      (
        await applyBillingEvent({
          id: crypto.randomUUID(),
          at: new Date(sentAt + minutes * 60_000),
          createdAt: new Date(sentAt),
          state: {
            organizationId: orgId,
            subscriptionId: 'sub_1',
            customerId: 'cust_1',
            productId: `prod_${plan}_monthly`,
            status,
            currentPeriodEnd: inAMonth,
          },
        })
      ).result
    const endTrial = () =>
      getDb()
        .update(subscription)
        .set({ trialEndsAt: new Date(Date.now() - 1000) })
        .where(eq(subscription.organizationId, orgId))
    const wholePlan = {
      plan,
      readOnly: false,
      trialDaysLeft: null,
      openJobLimit: plan === 'starter' ? 3 : null,
      dailyEmailLimit: plan === 'starter' ? 500 : null,
      visitorEmailLimit: 2000,
      canHideBranding: plan === 'unlimited',
    }

    beforeEach(async () => {
      await getBilling(orgId)
      queueEmail.mockClear()
    })

    it.each(['past_due', 'canceled'] as const)(
      'has what the trial gives while it is %s, and is read-only after it',
      async (status) => {
        const { trialEndsAt } = await row()
        expect(await hear(status)).toBe('applied')
        expect((await row()).trialEndsAt).toEqual(trialEndsAt)
        expect(await getBilling(orgId)).toMatchObject({
          plan,
          status,
          readOnly: false,
          trialDaysLeft: 14,
          openJobLimit: 3,
          dailyEmailLimit: 50,
          visitorEmailLimit: 0,
          canHideBranding: false,
        })
        expect(await findEmailsLeft(orgId)).toEqual({ left: 50, limit: 50 })
        await endTrial()
        expect(await getBilling(orgId)).toMatchObject({
          readOnly: true,
          trialDaysLeft: 0,
        })
      },
    )

    it.each(['past_due', 'canceled'] as const)(
      'causes no emails to visitors while it is %s',
      async (status) => {
        await hear(status)
        await publishJobs(1, 3)
        const [post] = await getDb().select().from(job)
        const [org] = await getDb().select().from(organization)
        await receiveApplication(org!, post!, {
          fullName: 'Ada',
          email: 'ada@example.com',
          phone: null,
          linkedinUrl: null,
          coverLetter: null,
          source: 'careers_page',
          consentGivenAt: new Date(),
          resume: null,
          answers: [],
        })
        expect(await getDb().$count(application)).toBe(1)
        expect(queueEmail.mock.calls.map(([, , { to }]) => to)).toEqual([
          'owner@x.com',
        ])
        expect(await refuseJobLink('1.1.1.1', 'ada@example.com', orgId)).toBe(
          'company',
        )
      },
    )

    it.each([
      ['sent later', 1, 'applied'],
      ['sent earlier, but late', -1, 'stale'],
    ] as const)(
      'has the whole plan once "active" arrives, %s',
      async (_, minutes, result) => {
        await hear('past_due')
        await endTrial()
        expect(await isReadOnly(orgId)).toBe(true)
        expect(await hear('active', minutes)).toBe(result)
        expect(await getBilling(orgId)).toMatchObject(wholePlan)
      },
    )

    it('keeps the plan when a later payment fails, and until the end of the period when canceled', async () => {
      await hear('active')
      await endTrial()
      await hear('past_due', 1)
      expect(await getBilling(orgId)).toMatchObject(wholePlan)
      await hear('canceled', 2)
      expect(await getBilling(orgId)).toMatchObject(wholePlan)
      expect(
        billingState(await row(), new Date(inAMonth.getTime() + 1)).readOnly,
      ).toBe(true)
    })
  },
)

describe('billingState', () => {
  const base = {
    ...({} as typeof subscription.$inferSelect),
    plan: 'growth' as const,
    interval: 'monthly' as const,
    trialEndsAt: new Date('2026-01-01'),
    providerSubscriptionId: 'sub_1',
    hasRun: true,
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
    ).rejects.toThrow(
      'You can have 3 open jobs at the moment. Close one, or get room for more in Settings, Billing.',
    )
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
    orgId = crypto.randomUUID()
    const body = fixture('checkout-completed')
    const event = getBillingDriver().parseWebhook(body, signed(body))!
    expect((await applyBillingEvent(event)).result).toBe('unknown')
    expect(await getDb().select().from(subscription)).toMatchObject([
      { status: 'trialing' },
    ])
  })
})

describe('more than one paid plan', () => {
  let asked: string[]
  let answer: () => unknown

  const status = (value: string) => () => Response.json({ status: value })
  const refused = () => new Response('Creem says no', { status: 400 })
  const cancelOf = (id: string) =>
    `POST https://test-api.creem.io/v1/subscriptions/${id}/cancel {"mode":"immediate"}`

  beforeEach(async () => {
    Object.assign(env, {
      BILLING_DRIVER: 'creem',
      CREEM_API_KEY: 'creem_test_key',
    })
    asked = []
    answer = status('canceled')
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      asked.push(`${init.method} ${url} ${init.body ?? ''}`.trim())
      return answer()
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await getBilling(orgId)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  /** Subscriptions in the order in which they were paid for. */
  const paidAt = { sub_a: 1, sub_b: 2, sub_c: 3 }
  const productOf = {
    sub_a: 'prod_starter_monthly',
    sub_b: 'prod_growth_annual',
    sub_c: 'prod_scale_monthly',
  }

  /** Sends an event about a subscription to the webhook. */
  function send(
    id: keyof typeof paidAt,
    type = 'subscription.active',
    {
      eventId = 'evt_' + crypto.randomUUID(),
      at = Date.now(),
      state = 'active',
      product = productOf[id],
      organizationId = orgId,
      named = true,
      forged = {},
    } = {},
  ) {
    const metadata = named
      ? { ...organizationMetadata(organizationId), ...forged }
      : {}
    const about = {
      id,
      product,
      customer: { id: 'cust_1', email: 'owner@example.com', name: 'Owner' },
      status: state,
      created_at: new Date(Date.UTC(2026, 11, paidAt[id])).toISOString(),
      current_period_end_date: '2027-12-12T11:58:38.000Z',
      metadata,
    }
    const body = JSON.stringify({
      id: eventId,
      eventType: type,
      created_at: at,
      object:
        type === 'checkout.completed'
          ? { metadata, subscription: about }
          : about,
    })
    return handleBillingWebhook(body, signed(body))
  }

  const expectPlan = async (plan: string, id: string, state = 'active') =>
    expect(await row()).toMatchObject({
      plan,
      providerSubscriptionId: id,
      status: state,
    })

  it.each([
    ['in order', ['sub_a', 'sub_b']],
    ['the newer one first', ['sub_b', 'sub_a']],
  ] as const)('keeps the one paid for last: %s', async (_, ids) => {
    for (const id of ids) expect((await send(id)).status).toBe(200)
    await expectPlan('growth', 'sub_b')
    expect(asked).toEqual([cancelOf('sub_a')])
    expect(await listReplacedPlans(orgId)).toEqual([
      { plan: 'starter', interval: 'monthly', canceledAt: expect.any(Date) },
    ])
  })

  it('keeps the last of three, in any order', async () => {
    for (const id of ['sub_b', 'sub_c', 'sub_a'] as const) await send(id)
    await expectPlan('scale', 'sub_c')
    expect(asked).toEqual([cancelOf('sub_b'), cancelOf('sub_a')])
  })

  it('does not take the messages about one payment for two plans', async () => {
    for (const type of [
      'checkout.completed',
      'subscription.active',
      'subscription.paid',
    ]) {
      await send('sub_a', type)
    }
    expect(asked).toEqual([])
    expect(await listReplacedPlans(orgId)).toEqual([])
  })

  it.each(['paused', 'expired', 'canceled'])(
    'ends a %s plan when a new one is paid for, without a message',
    async (state) => {
      await send('sub_a')
      await send('sub_a', `subscription.${state}`, { state })
      // It had ended before, so Creem refuses, and then says so.
      answer = () => (asked.length === 1 ? refused() : status('canceled')())
      expect((await send('sub_b')).status).toBe(200)
      expect(asked).toEqual([
        cancelOf('sub_a'),
        'GET https://test-api.creem.io/v1/subscriptions?subscription_id=sub_a',
      ])
      await expectPlan('growth', 'sub_b')
      expect(await listReplacedPlans(orgId)).toEqual([])
    },
  )

  it.each(['with', 'without'])(
    'ignores later messages about an older plan, %s a company id',
    async (which) => {
      await send('sub_a')
      await send('sub_b')
      const before = await row()
      const named = which === 'with'
      for (const [type, state] of [
        ['subscription.paid', 'active'],
        ['subscription.canceled', 'canceled'],
      ] as const) {
        const response = await send('sub_a', type, { state, named })
        expect(await response.text()).toBe('replaced')
      }
      expect(await row()).toEqual(before)
      expect(asked).toHaveLength(1)
    },
  )

  it.each(['paused', 'expired', 'canceled'])(
    'ends a newer plan that is already %s, and keeps the running one',
    async (state) => {
      await send('sub_a')
      await send('sub_b', `subscription.${state}`, { state })
      await expectPlan('starter', 'sub_a')
      expect(asked).toEqual([cancelOf('sub_b')])
      expect(await listReplacedPlans(orgId)).toEqual([])
    },
  )

  it('keeps a canceled plan until a newer one is paid for', async () => {
    await send('sub_a')
    await send('sub_a', 'subscription.canceled', { state: 'canceled' })
    const before = await row()
    await send('sub_b', 'subscription.expired', { state: 'expired' })
    expect(await row()).toEqual(before)
    expect(asked).toEqual([cancelOf('sub_b')])
    expect(await isReadOnly(orgId)).toBe(false)
  })

  it.each(['incomplete', 'processing', 'past_due', 'unpaid'])(
    'waits for the payment of a newer plan that is %s',
    async (state) => {
      await send('sub_a')
      await send('sub_b', 'subscription.update', { state })
      await expectPlan('starter', 'sub_a')
      expect(asked).toEqual([])
      await send('sub_b', 'subscription.paid')
      await expectPlan('growth', 'sub_b')
      expect(asked).toEqual([cancelOf('sub_a')])
    },
  )

  // A is created before B. "run" is active, "due" a failed payment, "end"
  // canceled or paused. "late" was sent before all others.
  describe.each([
    { due: 'past_due', end: 'canceled' },
    { due: 'unpaid', end: 'paused' },
  ])('in every order, with $due and $end', (states) => {
    it.each([
      // Both paid for: the one created last stays.
      ['A run, B run', 'B run', ['A'], ['starter']],
      ['B run, A run', 'B run', ['A'], ['starter']],
      // One paid for: it stays, whatever is heard first.
      ['A run, B due', 'A run', [], []],
      ['B due, A run', 'A run', [], []],
      ['A run, B end', 'A run', ['B'], []],
      ['B end, A run', 'A run', ['B'], []],
      ['A due, B run', 'B run', ['A'], []],
      ['B run, A due', 'B run', ['A'], []],
      ['A end, B run', 'B run', ['A'], []],
      ['B run, A end', 'B run', ['A'], []],
      // None known to be paid for: the first holds the place, none is ended.
      ['A due, B due', 'A due', [], []],
      ['B due, A due', 'B due', [], []],
      ['A due, B end', 'A due', [], []],
      ['B end, A due', 'B end', [], []],
      ['A end, B due', 'A end', [], []],
      ['B due, A end', 'B due', [], []],
      ['A end, B end', 'A end', [], []],
      ['B end, A end', 'B end', [], []],
      // The payment follows.
      ['A run, B due, B run', 'B run', ['A'], ['starter']],
      ['B due, A run, B run', 'B run', ['A'], ['starter']],
      ['B due, B run, A run', 'B run', ['A'], ['starter']],
      ['B due, A run, B end', 'A run', ['B'], []],
      ['A due, B due, B run', 'B run', ['A'], []],
      ['A due, B due, A run, B run', 'B run', ['A'], ['starter']],
      ['B end, A due, A run', 'A run', ['B'], []],
      ['A due, B end, A run', 'A run', [], []],
      // The plan stops before the other one is heard of.
      ['A run, A due, B run', 'B run', ['A'], ['starter']],
      ['A run, A end, B run', 'B run', ['A'], []],
      ['A run, A end, B due', 'A end', [], []],
      ['A run, A end, B end', 'A end', ['B'], []],
      ['A run, B run, B end', 'B end', ['A'], ['starter']],
      ['B run, A run, B end', 'B end', ['A'], ['starter']],
      ['B run, B end, A run', 'B end', ['A'], ['starter']],
      ['B run, B due, A run', 'B due', ['A'], ['starter']],
      // The proof of a payment comes after the end.
      ['B end, B run late, A run', 'B end', ['A'], ['starter']],
      ['B end, A run, B run late', 'A run', ['B'], []],
      ['A run, B end, B run late', 'A run', ['B'], []],
    ])('%s: %s', async (messages, stays, ended, told) => {
      const ids = { A: 'sub_a', B: 'sub_b' } as const
      const stateOf = (word: string) =>
        word === 'due' ? states.due : word === 'end' ? states.end : 'active'
      for (const [i, message] of messages.split(', ').entries()) {
        const [who, what, late] = message.split(' ')
        const state = stateOf(what!)
        await send(who === 'A' ? ids.A : ids.B, `subscription.${state}`, {
          state,
          at: late ? 1 : 1000 + i,
        })
      }
      const [who, what] = stays.split(' ')
      await expectPlan(
        who === 'A' ? 'starter' : 'growth',
        who === 'A' ? ids.A : ids.B,
        what === 'due' ? 'past_due' : what === 'end' ? 'canceled' : 'active',
      )
      expect(asked).toEqual(
        ended.map((name) => cancelOf(name === 'A' ? ids.A : ids.B)),
      )
      const plans = await listReplacedPlans(orgId)
      expect(plans.map((replaced) => replaced.plan)).toEqual(told)
    })
  })

  describe('when Creem answers a plan change', () => {
    /** As choosePlan does it. */
    const changePlan = async (state: string) => {
      answer = () =>
        Response.json({
          id: 'sub_b',
          product: 'prod_unlimited_monthly',
          customer: { id: 'cust_1', email: 'owner@example.com', name: 'Owner' },
          status: state,
          current_period_end_date: '2028-01-01T00:00:00.000Z',
        })
      const changed = await getBillingDriver().changePlan(
        'sub_b',
        'prod_unlimited_monthly',
      )
      await saveSubscriptionState(orgId, changed)
    }
    const upgrade = expect.stringContaining('/v1/subscriptions/sub_b/upgrade')

    it.each([
      ['active', 'active'],
      ['trialing', 'active'],
      ['scheduled_cancel', 'active'],
      ['past_due', 'past_due'],
      ['unpaid', 'past_due'],
      ['paused', 'canceled'],
    ])('saves the plan with status %s as %s', async (state, saved) => {
      await send('sub_b')
      await changePlan(state)
      await expectPlan('unlimited', 'sub_b', saved)
    })

    it('saves nothing with an unknown status, until a message with a known one', async () => {
      await send('sub_b')
      const before = await row()
      await expect(changePlan('mystery')).rejects.toThrow(
        'The payment provider has not confirmed the change yet. Your plan changes here once it does.',
      )
      expect(await row()).toEqual(before)
      expect(vi.mocked(console.warn).mock.calls).toEqual([
        ['[billing] ignored the plan change of sub_b with status mystery'],
      ])

      await send('sub_b', 'subscription.update', {
        product: 'prod_unlimited_monthly',
      })
      await expectPlan('unlimited', 'sub_b')
    })

    it('does not take a plan with an unknown status for one that ran', async () => {
      await send('sub_b', 'subscription.past_due', { state: 'past_due' })
      await expect(changePlan('mystery')).rejects.toThrow()
      await send('sub_a')
      await expectPlan('starter', 'sub_a')
      expect(asked).toEqual([upgrade])
    })
  })

  it.each(['canceled', 'expired'])(
    'ends a plan with the message %s, whatever its status says',
    async (type) => {
      await send('sub_a')
      await send('sub_a', `subscription.${type}`, { state: 'mystery' })
      await expectPlan('starter', 'sub_a', 'canceled')
    },
  )

  it.each([
    ['no signature', { organizationSignature: undefined }],
    ['a made-up signature', { organizationSignature: 'a'.repeat(64) }],
    [
      "another company's signature",
      {
        get organizationSignature() {
          return organizationMetadata(crypto.randomUUID()).organizationSignature
        },
      },
    ],
  ])('does not believe a company id with %s', async (_, forged) => {
    await send('sub_a')
    const before = await row()
    for (const type of ['checkout.completed', 'subscription.active']) {
      const response = await send('sub_b', type, { forged })
      expect(response.status).toBe(200)
      expect(await response.text()).toBe('unknown')
    }
    expect(await row()).toEqual(before)
    expect(asked).toEqual([])
    // A subscription that HirePug knows is still found by its own id.
    await send('sub_a', 'subscription.past_due', { state: 'past_due', forged })
    expect((await row()).status).toBe('past_due')
  })

  it('signs the company id in the checkouts it makes', async () => {
    answer = () => Response.json({ checkout_url: 'https://example.com' })
    await getBillingDriver().createCheckout({
      organizationId: orgId,
      productId: 'prod_starter_monthly',
      email: 'owner@example.com',
      successUrl: 'https://example.com',
    })
    expect(asked[0]).toContain(
      `"metadata":${JSON.stringify(organizationMetadata(orgId))}`,
    )
  })

  it('leaves subscriptions to other products alone', async () => {
    const other = { product: 'prod_other' }
    await send('sub_b', undefined, other)
    expect((await row()).status).toBe('trialing')
    await send('sub_a')
    await send('sub_b', undefined, other)
    await expectPlan('starter', 'sub_a')
    expect(asked).toEqual([])
  })

  it("never touches another company's plan", async () => {
    const [other] = await getDb()
      .insert(organization)
      .values({ name: 'Other', slug: 'other' })
      .returning()
    await send('sub_a', undefined, { organizationId: other!.id })
    await send('sub_b')
    await send('sub_c')
    expect(asked).toEqual([cancelOf('sub_b')])
    expect(await listReplacedPlans(other!.id)).toEqual([])
  })

  it('does not put the older plan back when a change was under way', async () => {
    await send('sub_a')
    await send('sub_b')
    await saveSubscriptionState(orgId, {
      subscriptionId: 'sub_a',
      productId: 'prod_unlimited_monthly',
      status: 'active',
      currentPeriodEnd: null,
    })
    await expectPlan('growth', 'sub_b')
  })

  it.each([
    ['no connection', () => Promise.reject(new TypeError('fetch failed'))],
    [
      'a timeout',
      () => Promise.reject(new DOMException('Timed out', 'TimeoutError')),
    ],
    ['an HTTP error', refused],
    ['another status', status('scheduled_cancel')],
  ])('tries again with the next delivery after %s', async (_, failure) => {
    await send('sub_a')
    answer = failure
    const event = { eventId: 'evt_b' }
    expect((await send('sub_b', undefined, event)).status).toBe(503)
    await expectPlan('growth', 'sub_b')
    expect(await listReplacedPlans(orgId)).toEqual([
      { plan: 'starter', interval: 'monthly', canceledAt: null },
    ])
    const logged = vi.mocked(console.error).mock.calls.flat().join(' ')
    expect(logged).toContain('could not cancel sub_a')
    expect(logged).not.toMatch(/acme|owner|@|of a deleted organization/i)

    answer = status('canceled')
    asked = []
    expect((await send('sub_b', undefined, event)).status).toBe(200)
    expect((await send('sub_b', undefined, event)).status).toBe(200)
    expect(asked).toEqual([cancelOf('sub_a')])
    expect((await listReplacedPlans(orgId))[0]!.canceledAt).not.toBeNull()
  })

  it('tries again with any later message about either plan', async () => {
    await send('sub_a')
    answer = refused
    await send('sub_b')
    // Also one that is too old to change the plan.
    expect((await send('sub_b', undefined, { at: 1 })).status).toBe(503)
    answer = status('canceled')
    expect(
      (await send('sub_a', 'subscription.paid', { named: false })).status,
    ).toBe(200)
    expect((await listReplacedPlans(orgId))[0]!.canceledAt).not.toBeNull()
  })

  it('stops telling owners 30 days after the cancellation', async () => {
    await send('sub_a')
    await send('sub_b')
    const canceledDaysAgo = (days: number) =>
      getDb()
        .update(replacedSubscription)
        .set({ canceledAt: new Date(Date.now() - days * 86_400_000) })
    await canceledDaysAgo(29)
    expect(await listReplacedPlans(orgId)).toHaveLength(1)
    await canceledDaysAgo(31)
    expect(await listReplacedPlans(orgId)).toEqual([])
  })
})
