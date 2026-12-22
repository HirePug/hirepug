import { canManage } from '#/lib/schemas.ts'
import { getAuth } from '#/server/auth.ts'
import { findMembership } from '#/server/db/organizations.ts'

/**
 * For downloads, which are not server functions: the owner or admin who asks,
 * or the response that refuses anyone else.
 */
export async function requireManager(request: Request) {
  const session = await getAuth().api.getSession({ headers: request.headers })
  if (!session) return new Response('Sign in first', { status: 401 })
  const membership = await findMembership(
    session.user.id,
    session.session.activeOrganizationId ?? undefined,
  )
  if (!membership || !canManage(membership.role)) {
    return new Response('Only owners and admins can do this.', { status: 403 })
  }
  return { userId: session.user.id, orgId: membership.orgId }
}
