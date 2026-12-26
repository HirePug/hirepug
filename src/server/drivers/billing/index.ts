import { creemDriver } from '#/server/drivers/billing/creem.ts'
import { fakeDriver } from '#/server/drivers/billing/fake.ts'
import { getEnv } from '#/server/env.ts'

export { WebhookSignatureError } from '#/server/drivers/billing/creem.ts'

/** A subscription as the payment provider describes it. */
export type SubscriptionState = {
  /** From a checkout that HirePug made. Missing on some events. */
  organizationId?: string
  subscriptionId: string
  customerId?: string
  productId: string
  status: 'active' | 'past_due' | 'canceled'
  currentPeriodEnd: Date | null
}

/** A webhook event that changes a subscription. */
export type BillingEvent = {
  id: string
  at: Date
  /** When the subscription was created, not the event. */
  createdAt: Date
  state: SubscriptionState
}

export type BillingDriver = {
  /** The address of the provider's checkout page. */
  createCheckout: (input: {
    organizationId: string
    productId: string
    email: string
    successUrl: string
  }) => Promise<string>
  /** Moves a paid subscription to another product, up or down, at once. */
  changePlan: (
    subscriptionId: string,
    productId: string,
  ) => Promise<SubscriptionState>
  /**
   * Ends a subscription at once, without a refund. Throws unless the provider
   * confirms that it has ended, now or before.
   */
  cancelSubscription: (subscriptionId: string) => Promise<void>
  /** Where the customer manages their card, invoices and cancellation. */
  getPortalUrl: (customerId: string) => Promise<string>
  /**
   * Checks the signature and reads the event. Undefined for events HirePug
   * does not need. Throws WebhookSignatureError for a wrong signature.
   */
  parseWebhook: (body: string, headers: Headers) => BillingEvent | undefined
}

const drivers = { creem: creemDriver, fake: fakeDriver }

export const getBillingDriver = (): BillingDriver =>
  drivers[getEnv().BILLING_DRIVER]
