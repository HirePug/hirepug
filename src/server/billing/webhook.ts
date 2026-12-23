import { applyBillingEvent } from '#/server/db/billing.ts'
import {
  WebhookSignatureError,
  getBillingDriver,
} from '#/server/drivers/billing/index.ts'
import { getEnv } from '#/server/env.ts'

/** Handles one delivery from the payment provider. */
export async function handleBillingWebhook(body: string, headers: Headers) {
  if (!getEnv().BILLING_ENABLED)
    return new Response('Not found', { status: 404 })
  let event
  try {
    event = getBillingDriver().parseWebhook(body, headers)
  } catch (error) {
    if (error instanceof WebhookSignatureError) {
      return new Response('Wrong signature', { status: 401 })
    }
    // A body that is not an event the provider documents.
    return new Response('Unreadable event', { status: 400 })
  }
  // 200 for events HirePug ignores, so the provider does not retry them.
  if (!event) return new Response('Ignored')
  const result = await applyBillingEvent(event)
  if (result === 'unknown') {
    console.warn(`[billing] event ${event.id} is for no known organization`)
  }
  return new Response(result)
}
