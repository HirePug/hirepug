import { createFileRoute } from '@tanstack/react-router'
import { requestIp } from '#/server/client-ip.ts'
import { findDomainCompany } from '#/server/db/custom-domains.ts'
import { allowRefusedDomain } from '#/server/db/rate-limit.ts'
import { getEnv } from '#/server/env.ts'

/** Whether a reverse proxy may get a certificate for a hostname, see
 * docs/custom-domains.md. Says nothing that opening the hostname does not. */
export const Route = createFileRoute('/api/internal/domain-check')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const domain = new URL(request.url).searchParams.get('domain') ?? ''
        // Before the limit, so that made-up names cannot stop a real one.
        if (await findDomainCompany(domain)) return new Response('OK')
        if (
          getEnv().CUSTOM_DOMAINS_ENABLED &&
          !(await allowRefusedDomain(requestIp()))
        ) {
          return new Response('Too many requests', { status: 429 })
        }
        return new Response('Not found', { status: 404 })
      },
    },
  },
})
