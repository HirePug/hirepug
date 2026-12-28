import { createFileRoute } from '@tanstack/react-router'
import { handleInboundWebhook } from '#/server/jobs/inbound.ts'

export const Route = createFileRoute('/api/webhooks/resend')({
  server: {
    handlers: {
      // The signature covers the exact bytes, so the body is read as text.
      POST: async ({ request }) =>
        handleInboundWebhook(await request.text(), request.headers),
    },
  },
})
