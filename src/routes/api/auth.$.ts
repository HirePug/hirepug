import { createFileRoute } from '@tanstack/react-router'
import {
  isForOtherOrganization,
  outdatedMessage,
} from '#/lib/page-organization.ts'
import { getAuth } from '#/server/auth.ts'
import { requestIp } from '#/server/client-ip.ts'
import { findMembership } from '#/server/db/organizations.ts'
import { getEnv } from '#/server/env.ts'

// These make another organization the current one, so they work on every page.
const switching = ['set-active', 'create', 'accept-invitation'].map(
  (name) => `/api/auth/organization/${name}`,
)

/** Whether a page wants to change an organization that is no longer current. */
async function isOutdated({ headers }: Request, pathname: string) {
  if (
    !pathname.startsWith('/api/auth/organization/') ||
    switching.includes(pathname)
  ) {
    return false
  }
  const session = await getAuth().api.getSession({ headers })
  // Better Auth refuses those who are signed out or in no organization.
  const membership =
    session &&
    (await findMembership(
      session.user.id,
      session.session.activeOrganizationId ?? undefined,
    ))
  return membership ? isForOtherOrganization(headers, membership.orgId) : false
}

async function handle({ request }: { request: Request }) {
  // Better Auth would redirect to an error page instead.
  const { pathname } = new URL(request.url)
  if (pathname === '/api/auth/callback/google' && !getEnv().GOOGLE_CLIENT_ID) {
    return new Response('Not found', { status: 404 })
  }
  if (await isOutdated(request, pathname)) {
    return Response.json({ message: outdatedMessage }, { status: 409 })
  }
  // Better Auth limits attempts per address, and ignores lists of them.
  request.headers.set('X-Forwarded-For', requestIp())
  return getAuth().handler(request)
}

export const Route = createFileRoute('/api/auth/$')({
  server: { handlers: { GET: handle, POST: handle } },
})
