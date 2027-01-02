import { randomUUID } from 'node:crypto'
import { createFileRoute } from '@tanstack/react-router'
import { isOver } from '#/lib/two-factor-policy.ts'
import { getAuth } from '#/server/auth.ts'
import { handleBillingWebhook } from '#/server/billing/webhook.ts'
import { findMembership } from '#/server/db/organizations.ts'
import {
  organizationMetadata,
  signCreemBody,
} from '#/server/drivers/billing/creem.ts'
import { getEnv } from '#/server/env.ts'

// The fake driver's checkout, for tests: paying always works, and the payment
// reaches the real webhook code as Creem's checkout event.
export const Route = createFileRoute('/api/billing/fake-checkout')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const env = getEnv()
        if (!env.BILLING_ENABLED || env.BILLING_DRIVER !== 'fake') {
          return new Response('Not found', { status: 404 })
        }
        const session = await getAuth().api.getSession({
          headers: request.headers,
        })
        const membership =
          session &&
          (await findMembership(
            session.user.id,
            session.session.activeOrganizationId ?? undefined,
          ))
        if (membership?.role !== 'owner' || isOver(membership.twoFactorDue)) {
          return new Response('Only owners can do this.', { status: 403 })
        }
        const product = new URL(request.url).searchParams.get('product') ?? ''
        const organizationId = membership.orgId
        const body = JSON.stringify({
          id: `evt_fake_${randomUUID()}`,
          eventType: 'checkout.completed',
          created_at: Date.now(),
          object: {
            object: 'checkout',
            metadata: organizationMetadata(organizationId),
            subscription: {
              id: `sub_fake_${randomUUID()}`,
              product,
              customer: `cust_fake_${organizationId}`,
              status: 'active',
              created_at: new Date().toISOString(),
              current_period_end_date: new Date(
                Date.now() + 30 * 86_400_000,
              ).toISOString(),
              metadata: organizationMetadata(organizationId),
            },
          },
        })
        const response = await handleBillingWebhook(
          body,
          new Headers({
            'creem-signature': signCreemBody(body, env.CREEM_WEBHOOK_SECRET!),
          }),
        )
        if (!response.ok) return response
        return Response.redirect(
          `${env.APP_URL}/settings/billing?checkout=done`,
          303,
        )
      },
    },
  },
})
