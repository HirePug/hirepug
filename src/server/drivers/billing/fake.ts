import { parseCreemWebhook } from '#/server/drivers/billing/creem.ts'
import type { BillingDriver } from '#/server/drivers/billing/index.ts'
import { getEnv } from '#/server/env.ts'

/**
 * Charges nobody. The checkout is a page of HirePug's own,
 * /api/billing/fake-checkout, which sends Creem's checkout event to the real
 * webhook code. env.ts allows this driver only on localhost.
 */
export const fakeDriver: BillingDriver = {
  async createCheckout({ productId }) {
    return `${getEnv().APP_URL}/api/billing/fake-checkout?product=${encodeURIComponent(productId)}`
  },

  async changePlan(subscriptionId, productId) {
    return {
      subscriptionId,
      productId,
      status: 'active',
      currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
    }
  },

  async cancelSubscription() {},

  async getPortalUrl() {
    return `${getEnv().APP_URL}/settings/billing?portal=fake`
  },

  parseWebhook: parseCreemWebhook,
}
