import { createFileRoute } from '@tanstack/react-router'
import { handleInboundWebhook } from '#/server/jobs/inbound.ts'
import { receiveWebhook } from '#/server/webhook-body.ts'

export const Route = createFileRoute('/api/webhooks/resend')({
  server: {
    handlers: {
      // The signature covers the exact bytes, so the body is read as text.
      POST: ({ request }) =>
        receiveWebhook('/api/webhooks/resend', request, handleInboundWebhook),
    },
  },
})
