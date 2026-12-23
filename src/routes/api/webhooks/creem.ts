import { createFileRoute } from '@tanstack/react-router'
import { handleBillingWebhook } from '#/server/billing/webhook.ts'

export const Route = createFileRoute('/api/webhooks/creem')({
  server: {
    handlers: {
      // The signature covers the exact bytes, so the body is read as text.
      POST: async ({ request }) =>
        handleBillingWebhook(await request.text(), request.headers),
    },
  },
})
