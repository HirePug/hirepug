import { createFileRoute } from '@tanstack/react-router'
import {
  isForOtherOrganization,
  isForOtherPerson,
  otherPersonMessageFor,
  outdatedMessage,
} from '#/lib/page-organization.ts'
import { getAuth } from '#/server/auth.ts'
import { requestIp } from '#/server/client-ip.ts'
import { findMembership } from '#/server/db/organizations.ts'
import { getEnv } from '#/server/env.ts'

// These make another organization the current one, so they work on every page of
// the person who is signed in.
const switching = ['set-active', 'create', 'accept-invitation'].map(
  (name) => `/api/auth/organization/${name}`,
)

/** Why a page may not change an organization or two-factor sign-in: someone else
 * is signed in by now, or it is no longer the current organization. Not for
 * signing out, which works on every page. */
async function refusal({ headers, method }: Request, pathname: string) {
  const twoFactor = pathname.startsWith('/api/auth/two-factor/')
  if (!twoFactor && !pathname.startsWith('/api/auth/organization/')) return
  const session = await getAuth().api.getSession({ headers })
  // Better Auth refuses those who are signed out or in no organization.
  if (!session) return
  if (isForOtherPerson(headers, session.user.id)) {
    return otherPersonMessageFor(method)
  }
  // That one is of the person, in all their organizations.
  if (twoFactor || switching.includes(pathname)) return
  const membership = await findMembership(
    session.user.id,
    session.session.activeOrganizationId ?? undefined,
  )
  if (membership && isForOtherOrganization(headers, membership.orgId)) {
    return outdatedMessage
  }
}

async function handle({ request }: { request: Request }) {
  // Better Auth would redirect to an error page instead.
  const { pathname } = new URL(request.url)
  const env = getEnv()
  if (
    (pathname === '/api/auth/callback/google' && !env.GOOGLE_CLIENT_ID) ||
    (pathname === '/api/auth/callback/microsoft' && !env.MICROSOFT_CLIENT_ID)
  ) {
    return new Response('Not found', { status: 404 })
  }
  const message = await refusal(request, pathname)
  if (message) return Response.json({ message }, { status: 409 })
  // Better Auth limits attempts per address, and ignores lists of them.
  request.headers.set('X-Forwarded-For', requestIp())
  return getAuth().handler(request)
}

export const Route = createFileRoute('/api/auth/$')({
  server: { handlers: { GET: handle, POST: handle } },
})
