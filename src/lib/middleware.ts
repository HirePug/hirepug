import { createMiddleware } from '@tanstack/react-start'
import {
  getRequestHeaders,
  setResponseStatus,
} from '@tanstack/react-start/server'
import { canManage } from '#/lib/schemas.ts'
import { getAuth } from '#/server/auth.ts'
import { findMembership } from '#/server/db/organizations.ts'

// Every server function that touches private data uses one of these. Route
// guards only decide what the browser shows.

export const requireUser = createMiddleware({ type: 'function' }).server(
  async ({ next }) => {
    const session = await getAuth().api.getSession({
      headers: getRequestHeaders(),
    })
    if (!session) {
      setResponseStatus(401)
      throw new Error('Sign in to continue.')
    }
    return next({
      context: {
        user: session.user,
        preferredOrgId: session.session.activeOrganizationId ?? undefined,
      },
    })
  },
)

export const requireMember = createMiddleware({ type: 'function' })
  .middleware([requireUser])
  .server(async ({ next, context }) => {
    const membership = await findMembership(
      context.user.id,
      context.preferredOrgId,
    )
    if (!membership) {
      setResponseStatus(403)
      throw new Error('You are not a member of an organization.')
    }
    return next({ context: { membership, orgId: membership.orgId } })
  })

export const requireAdmin = createMiddleware({ type: 'function' })
  .middleware([requireMember])
  .server(async ({ next, context }) => {
    if (!canManage(context.membership.role)) {
      setResponseStatus(403)
      throw new Error('Only owners and admins can do this.')
    }
    return next()
  })

export const requireOwner = createMiddleware({ type: 'function' })
  .middleware([requireMember])
  .server(async ({ next, context }) => {
    if (context.membership.role !== 'owner') {
      setResponseStatus(403)
      throw new Error('Only owners can do this.')
    }
    return next()
  })
