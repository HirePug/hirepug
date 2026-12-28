import { createFileRoute } from '@tanstack/react-router'
import { handleBillingWebhook } from '#/server/billing/webhook.ts'
import { receiveWebhook } from '#/server/webhook-body.ts'

export const Route = createFileRoute('/api/webhooks/creem')({
  server: {
    handlers: {
      // The signature covers the exact bytes, so the body is read as text.
      POST: ({ request }) =>
        receiveWebhook('/api/webhooks/creem', request, handleBillingWebhook),
    },
  },
})
