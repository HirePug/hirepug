import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import type {
  BillingDriver,
  BillingEvent,
  SubscriptionState,
} from '#/server/drivers/billing/index.ts'
import { getEnv } from '#/server/env.ts'

// See https://docs.creem.io/api-reference and https://docs.creem.io/code/webhooks

export class WebhookSignatureError extends Error {}

// Creem's test keys start like this and only work with its test API.
const baseUrl = (apiKey: string) =>
  apiKey.startsWith('creem_test_')
    ? 'https://test-api.creem.io'
    : 'https://api.creem.io'

/** Sends a POST, or a GET when there is no body. */
async function call(
  path: string,
  body?: unknown,
  signal = AbortSignal.timeout(30_000),
): Promise<unknown> {
  const apiKey = getEnv().CREEM_API_KEY!
  const response = await fetch(baseUrl(apiKey) + path, {
    method: body === undefined ? 'GET' : 'POST',
    signal,
    headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    // The owner sees this. Creem's own text goes to the log only.
    console.error(
      `Creem ${path}: HTTP ${response.status}`,
      await response.text(),
    )
    throw new Error('The payment provider did not answer. Try again later.')
  }
  return response.json()
}

const idOf = z.union([z.string(), z.object({ id: z.string() })])
const id = (value: z.infer<typeof idOf>) =>
  typeof value === 'string' ? value : value.id

const hmac = (text: string, secret: string) =>
  createHmac('sha256', secret).update(text).digest('hex')

function isSame(given: string, expected: string) {
  const [a, b] = [Buffer.from(given), Buffer.from(expected)]
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Names the organization in a checkout. Signed, because anyone can add
 * metadata of their own to Creem's public payment links.
 */
export const organizationMetadata = (organizationId: string) => ({
  organizationId,
  organizationSignature: hmac(
    `organization:${organizationId}`,
    getEnv().AUTH_SECRET,
  ),
})

/** Undefined unless HirePug itself made the checkout. */
const metadata = z
  .object({ organizationId: z.uuid(), organizationSignature: z.string() })
  .transform(({ organizationId, organizationSignature }) =>
    isSame(
      organizationSignature,
      organizationMetadata(organizationId).organizationSignature,
    )
      ? { organizationId }
      : undefined,
  )
  .optional()
  .catch(undefined)

const subscriptionSchema = z.object({
  id: z.string(),
  product: idOf,
  customer: idOf,
  status: z.string(),
  current_period_end_date: z.string().nullish(),
  metadata,
})

// Creem's events have this date too. It decides which subscription is newer.
const eventSubscriptionSchema = subscriptionSchema.extend({
  created_at: z.string().pipe(z.coerce.date()),
})

/**
 * Creem's statuses, as far as HirePug cares. The rest, such as `incomplete`, do
 * not say whether it was paid for.
 */
const statuses = new Map<string, SubscriptionState['status']>([
  ['active', 'active'],
  ['trialing', 'active'],
  // Paid until the period ends.
  ['scheduled_cancel', 'active'],
  ['past_due', 'past_due'],
  ['unpaid', 'past_due'],
  ['canceled', 'canceled'],
  ['expired', 'canceled'],
  ['paused', 'canceled'],
])

function stateOf(
  subscription: z.infer<typeof subscriptionSchema>,
  status: SubscriptionState['status'],
  organizationId?: string,
): SubscriptionState {
  return {
    organizationId: subscription.metadata?.organizationId ?? organizationId,
    subscriptionId: subscription.id,
    customerId: id(subscription.customer),
    productId: id(subscription.product),
    status,
    currentPeriodEnd: subscription.current_period_end_date
      ? new Date(subscription.current_period_end_date)
      : null,
  }
}

const eventSchema = z.object({
  id: z.string(),
  eventType: z.string(),
  created_at: z.number(),
  object: z.unknown(),
})

const checkoutSchema = z.object({
  metadata,
  subscription: eventSubscriptionSchema.nullish(),
})

/** The events that change a subscription. Refunds, disputes and the rest
 * reach HirePug as the subscription events that follow them. */
const subscriptionEvents = [
  'subscription.active',
  'subscription.paid',
  'subscription.update',
  'subscription.past_due',
  'subscription.unpaid',
  'subscription.scheduled_cancel',
  'subscription.canceled',
  'subscription.expired',
  'subscription.paused',
]

export const signCreemBody = hmac

function verify(body: string, signature: string | null) {
  const expected = signCreemBody(body, getEnv().CREEM_WEBHOOK_SECRET!)
  if (!isSame(signature ?? '', expected)) {
    throw new WebhookSignatureError('Wrong signature.')
  }
}

export function parseCreemWebhook(
  body: string,
  headers: Headers,
): BillingEvent | undefined {
  verify(body, headers.get('creem-signature'))
  const event = eventSchema.parse(JSON.parse(body))
  let subscription: z.infer<typeof eventSubscriptionSchema>
  let organizationId: string | undefined
  if (event.eventType === 'checkout.completed') {
    const checkout = checkoutSchema.parse(event.object)
    if (!checkout.subscription) return undefined
    subscription = checkout.subscription
    organizationId = checkout.metadata?.organizationId
  } else if (subscriptionEvents.includes(event.eventType)) {
    subscription = eventSubscriptionSchema.parse(event.object)
  } else {
    return undefined
  }
  const status = ['subscription.canceled', 'subscription.expired'].includes(
    event.eventType,
  )
    ? 'canceled'
    : statuses.get(subscription.status)
  if (!status) {
    console.warn(
      `[billing] ignored event ${event.id} with status ${subscription.status}`,
    )
    return undefined
  }
  return {
    id: event.id,
    at: new Date(event.created_at),
    createdAt: subscription.created_at,
    state: stateOf(subscription, status, organizationId),
  }
}

export const creemDriver: BillingDriver = {
  async createCheckout({ organizationId, productId, email, successUrl }) {
    const result = z.object({ checkout_url: z.string() }).parse(
      await call('/v1/checkouts', {
        product_id: productId,
        success_url: successUrl,
        customer: { email },
        // Comes back on the subscription's events, see stateOf.
        metadata: organizationMetadata(organizationId),
      }),
    )
    return result.checkout_url
  },

  async changePlan(subscriptionId, productId) {
    const result = subscriptionSchema.parse(
      await call(
        `/v1/subscriptions/${encodeURIComponent(subscriptionId)}/upgrade`,
        {
          product_id: productId,
          update_behavior: 'proration-charge-immediately',
        },
      ),
    )
    const status = statuses.get(result.status)
    if (!status) {
      console.warn(
        `[billing] ignored the plan change of ${result.id} with status ${result.status}`,
      )
      throw new Error(
        'The payment provider has not confirmed the change yet. Your plan changes here once it does.',
      )
    }
    return stateOf(result, status)
  },

  async cancelSubscription(subscriptionId) {
    // One time limit for both requests: the owner is waiting.
    const signal = AbortSignal.timeout(30_000)
    const confirmEnded = async (path: string, body?: unknown) => {
      const { status } = z
        .object({ status: z.string() })
        .parse(await call(path, body, signal))
      // Not `expired` or `paused`: Creem can still charge those.
      if (status !== 'canceled') {
        throw new Error(`The subscription is ${status}, not canceled.`)
      }
    }
    const encoded = encodeURIComponent(subscriptionId)
    try {
      // Without a mode, a setting of the Creem store decides.
      await confirmEnded(`/v1/subscriptions/${encoded}/cancel`, {
        mode: 'immediate',
      })
    } catch {
      // It may have ended before, or the answer got lost.
      await confirmEnded(`/v1/subscriptions?subscription_id=${encoded}`)
    }
  },

  async getPortalUrl(customerId) {
    const result = z
      .object({ customer_portal_link: z.string() })
      .parse(await call('/v1/customers/billing', { customer_id: customerId }))
    return result.customer_portal_link
  },

  parseWebhook: parseCreemWebhook,
}
