import { isNotFound, isRedirect } from '@tanstack/react-router'
import { createMiddleware, createServerOnlyFn } from '@tanstack/react-start'
import {
  getRequest,
  getRequestHeaders,
  setResponseStatus,
} from '@tanstack/react-start/server'
import {
  isOutdatedError,
  pageOwnerHeaders,
  refuseBlocked,
  refuseOtherOrganization,
  refuseOtherPerson,
  sessionOrganization,
} from '#/lib/page-organization.ts'
import { isRefusal } from '#/lib/jobs.ts'
import { canManage } from '#/lib/schemas.ts'
import { getAuth } from '#/server/auth.ts'
import { isReadOnly } from '#/server/db/billing.ts'
import { findMembership } from '#/server/db/organizations.ts'
import { forBrowser, hiddenError, logError } from '#/server/log-error.ts'

// Every server function that touches private data uses one of these. Route
// guards only decide what the browser shows.

/** Tells the server who and which organization the page was opened for. */
export const sendPageOwner = createMiddleware({
  type: 'function',
}).client(({ next }) => next({ headers: pageOwnerHeaders() }))

const signInFirst = 'Sign in to continue.'
const notMember = 'You are not a member of an organization.'
const adminsOnly = 'Only owners and admins can do this.'
const ownersOnly = 'Only owners can do this.'

/** Whether nobody may answer the page any more: the session ended, or it is now of
 * someone else or for another organization. */
export const isPageOver = (error: unknown) =>
  isOutdatedError(error) ||
  (error instanceof Error && [signInFirst, notMember].includes(error.message))

/** Whether HirePug refuses a page on purpose. Any other error is a failure. */
export const isPageRefused = (error: unknown) =>
  isPageOver(error) ||
  (error instanceof Error && [adminsOnly, ownersOnly].includes(error.message))

/** What the browser gets of an error while a page opens, or loads more. Its source
 * holds that error, so only what HirePug worded itself stays: any other text can
 * be one of the database, with its address. */
export const forPage = createServerOnlyFn((error: unknown): unknown => {
  if (
    isRedirect(error) ||
    isNotFound(error) ||
    isPageRefused(error) ||
    (error instanceof Error && isRefusal(error.message))
  ) {
    return error
  }
  const shown = forBrowser(error)
  // Not hidden, so not logged either.
  if (shown === error) logError('[page]', error)
  return hiddenError()
})

/** Who is signed in. Refuses a page that was opened for someone else. */
const user = (session: 'extend' | 'only read') =>
  createMiddleware({ type: 'function' })
    .middleware([sendPageOwner])
    .server(async ({ next }) => {
      const found = await getAuth().api.getSession({
        headers: getRequestHeaders(),
        query: { disableRefresh: session === 'only read' },
      })
      if (!found) {
        setResponseStatus(401)
        throw new Error(signInFirst)
      }
      refuseOtherPerson(found.user.id)
      return next({
        context: {
          user: found.user,
          sessionId: found.session.id,
          preferredOrgId: sessionOrganization(found.session),
        },
      })
    })

export const requireUser = user('extend')

/**
 * The member's organization. Refuses a page that was opened for another one, and
 * who still has to set up two-factor sign-in for it.
 * With HirePug Cloud, a lapsed plan makes it read-only: changes (POST) are
 * refused, except where `whenReadOnly` allows them, such as deleting data or
 * choosing a plan.
 */
const member = (whenReadOnly: 'refuse' | 'allow', base = requireUser) =>
  createMiddleware({ type: 'function' })
    .middleware([base])
    .server(async ({ next, context }) => {
      const membership = await findMembership(
        context.user.id,
        context.preferredOrgId,
      )
      if (!membership) {
        setResponseStatus(403)
        throw new Error(notMember)
      }
      refuseOtherOrganization(membership.orgId)
      refuseBlocked(membership)
      if (
        whenReadOnly === 'refuse' &&
        getRequest().method === 'POST' &&
        (await isReadOnly(membership.orgId))
      ) {
        setResponseStatus(402)
        throw new Error(
          'This account is read-only until an owner chooses a plan.',
        )
      }
      return next({ context: { membership, orgId: membership.orgId } })
    })

export const requireMember = member('refuse')
/** Also for read-only organizations. */
export const requireMemberEvenIfReadOnly = member('allow')
/** For what an open tab asks by itself. It does not count as using the session, or
 * a forgotten tab would stay signed in for ever. */
export const requireMemberInBackground = member('allow', user('only read'))

const admin = (base: typeof requireMember) =>
  createMiddleware({ type: 'function' })
    .middleware([base])
    .server(async ({ next, context }) => {
      if (!canManage(context.membership.role)) {
        setResponseStatus(403)
        throw new Error(adminsOnly)
      }
      return next()
    })

export const requireAdmin = admin(requireMember)
export const requireAdminEvenIfReadOnly = admin(requireMemberEvenIfReadOnly)

const owner = (base: typeof requireMember) =>
  createMiddleware({ type: 'function' })
    .middleware([base])
    .server(async ({ next, context }) => {
      if (context.membership.role !== 'owner') {
        setResponseStatus(403)
        throw new Error(ownersOnly)
      }
      return next()
    })

export const requireOwner = owner(requireMember)
export const requireOwnerEvenIfReadOnly = owner(requireMemberEvenIfReadOnly)
