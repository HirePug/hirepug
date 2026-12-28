import { otherPersonMessage, outdatedMessage } from '#/lib/page-organization.ts'
import { canManage } from '#/lib/schemas.ts'
import { getAuth } from '#/server/auth.ts'
import { findMembership } from '#/server/db/organizations.ts'

/**
 * For downloads, which are not server functions: the owner or admin who asks,
 * or the response that refuses anyone else, and a page that was opened for
 * another person or organization.
 */
export async function requireManager(request: Request) {
  const session = await getAuth().api.getSession({ headers: request.headers })
  if (!session) return new Response('Sign in first', { status: 401 })
  // A link has no headers, so the address says who its page was opened for. That
  // is only compared with who is signed in, and their current organization.
  const page = new URL(request.url).searchParams
  const person = page.get('person')
  if (person !== null && person !== session.user.id) {
    return new Response(otherPersonMessage, { status: 409 })
  }
  const membership = await findMembership(
    session.user.id,
    session.session.activeOrganizationId ?? undefined,
  )
  const organization = page.get('organization')
  if (
    membership &&
    organization !== null &&
    organization !== membership.orgId
  ) {
    return new Response(outdatedMessage, { status: 409 })
  }
  if (!membership || !canManage(membership.role)) {
    return new Response('Only owners and admins can do this.', { status: 403 })
  }
  return membership
}
