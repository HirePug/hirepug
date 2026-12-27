import { outdatedMessage } from '#/lib/page-organization.ts'
import { canManage } from '#/lib/schemas.ts'
import { getAuth } from '#/server/auth.ts'
import { findMembership } from '#/server/db/organizations.ts'

/**
 * For downloads, which are not server functions: the owner or admin who asks,
 * or the response that refuses anyone else, and a page that was opened for
 * another organization.
 */
export async function requireManager(request: Request) {
  const session = await getAuth().api.getSession({ headers: request.headers })
  if (!session) return new Response('Sign in first', { status: 401 })
  const membership = await findMembership(
    session.user.id,
    session.session.activeOrganizationId ?? undefined,
  )
  // A link has no headers, so its page's organization is in the address. It is
  // only compared with the current one.
  const page = new URL(request.url).searchParams.get('organization')
  if (membership && page !== null && page !== membership.orgId) {
    return new Response(outdatedMessage, { status: 409 })
  }
  if (!membership || !canManage(membership.role)) {
    return new Response('Only owners and admins can do this.', { status: 403 })
  }
  return membership
}
