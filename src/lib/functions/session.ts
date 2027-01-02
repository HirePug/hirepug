import { queryOptions } from '@tanstack/react-query'
import { redirect } from '@tanstack/react-router'
import { createIsomorphicFn, createServerFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { z } from 'zod'
import {
  forPage,
  requireMemberEvenIfReadOnly,
  requireUser,
  sendPageOwner,
} from '#/lib/middleware.ts'
import {
  isOutdatedError,
  refuseBlockedPage,
  refuseOtherOrganization,
  refuseOtherPerson,
  sessionOrganization,
} from '#/lib/page-organization.ts'
import { canManage, isUuid } from '#/lib/schemas.ts'
import { isOver } from '#/lib/two-factor-policy.ts'
import {
  canCreateOrganization,
  endOtherSessions,
  endSession,
  getAuth,
  hasPassword,
  isWaitingForCode,
  listSessions,
} from '#/server/auth.ts'
import { usualCareersUrl } from '#/server/careers-url.ts'
import { getBilling } from '#/server/db/billing.ts'
import {
  findInvitation,
  findMembership,
  listTwoFactorRequirements,
  listUserOrganizations,
  switchOrganization,
} from '#/server/db/organizations.ts'
import { findPageOrganization } from '#/server/db/job-access.ts'
import { getEnv } from '#/server/env.ts'

/** The signed-in user and their current organization. Null when signed out. */
export const getViewer = createServerFn()
  .middleware([sendPageOwner])
  .handler(async () => {
    const session = await getAuth().api.getSession({
      headers: getRequestHeaders(),
    })
    if (!session) return null
    refuseOtherPerson(session.user.id)

    const [membership, organizations] = await Promise.all([
      findMembership(session.user.id, sessionOrganization(session.session)),
      listUserOrganizations(session.user.id),
    ])
    if (membership) {
      refuseOtherOrganization(membership.orgId)
      refuseBlockedPage(membership)
    }
    const billing =
      membership && !isOver(membership.twoFactorDue)
        ? await getBilling(membership.orgId)
        : null
    return {
      user: {
        id: session.user.id,
        name: session.user.name,
        email: session.user.email,
      },
      organizations,
      organization: membership
        ? {
            id: membership.orgId,
            name: membership.name,
            logoUrl: logoUrl(membership.orgId, membership.logoKey),
            canManage: canManage(membership.role),
            isOwner: membership.role === 'owner',
            // Once it `isOver`, they can only open /set-up-two-factor.
            twoFactorDue: membership.twoFactorDue,
          }
        : null,
      // Null when billing is off, as for every self-hosted instance.
      billing: billing && {
        trialDaysLeft: billing.trialDaysLeft,
        readOnly: billing.readOnly,
      },
    }
  })

/** Makes the organization that an address is about the current one, if it is one
 * of theirs and they can open the page there. Only for opening an address, which
 * the server does: nothing that an open page asks for ever switches. */
export const switchForAddress = createIsomorphicFn().server(
  async ({ organization, ...ids }: Record<string, string>) => {
    try {
      const isAhead = getRequestHeaders()
        .get('Sec-Purpose')
        ?.includes('prefetch')
      // Most pages are of no organization in particular.
      if (!isAhead && !organization && Object.keys(ids).length === 0) return
      const found = await getAuth().api.getSession({
        headers: getRequestHeaders(),
      })
      if (!found) return
      const { user, session } = found
      // The browser loads the address before anyone opens it, and another tab can
      // switch meanwhile. It drops an answer that is no success, and asks again
      // when they do open it. Only a redirect is answered without a page, and with
      // this status nothing follows it.
      if (isAhead && (await listUserOrganizations(user.id)).length > 1) {
        throw redirect({ to: '/dashboard', statusCode: 503 })
      }
      const wanted = organization
        ? (await listUserOrganizations(user.id)).find(
            ({ id }) => id === organization,
          )?.id
        : await findPageOrganization(user.id, ids)
      if (!wanted) return
      const current = await findMembership(
        user.id,
        session.activeOrganizationId ?? undefined,
      )
      if (current?.orgId !== wanted) {
        await switchOrganization(user.id, session.id, wanted)
      }
      sessionOrganization({ activeOrganizationId: wanted })
    } catch (error) {
      // No server function, so nothing else hides the error.
      throw forPage(error)
    }
  },
)

/** The key changes with every upload, so browsers can cache logos for good. */
export function logoUrl(orgId: string, logoKey: string | null) {
  return logoKey ? `/api/logo/${orgId}?v=${encodeURIComponent(logoKey)}` : null
}

export const viewerQuery = queryOptions({
  queryKey: ['viewer'],
  queryFn: () => getViewer(),
  staleTime: 60_000,
})

let lastCheck = Promise.resolve()

/** Fails when the tab was opened for another person or organization, or they still
 * have to set up two-factor sign-in for this one. Only in the browser, each time a
 * page opens. */
export const checkPage = () =>
  (lastCheck = getViewer().then(
    () => {},
    (error: unknown) => {
      // Without a connection, pages in memory still open.
      if (isOutdatedError(error)) throw error
    },
  ))

/** The answer for the page that is open, which can show before it is there. */
export const pageCheck = () => lastCheck

export const getSessions = createServerFn()
  .middleware([requireMemberEvenIfReadOnly])
  .handler(({ context }) => listSessions(context.user.id, context.sessionId))

export const sessionsQuery = queryOptions({
  queryKey: ['sessions'],
  queryFn: () => getSessions(),
})

export const signOutSession = createServerFn({ method: 'POST' })
  .middleware([requireMemberEvenIfReadOnly])
  .validator(z.object({ id: z.uuid() }))
  .handler(({ data, context }) => endSession(context.user.id, data.id))

export const signOutOtherSessions = createServerFn({ method: 'POST' })
  .middleware([requireMemberEvenIfReadOnly])
  .handler(({ context }) =>
    endOtherSessions(context.user.id, context.sessionId),
  )

/** Of the person, so also for who may not open the current organization. */
export const getTwoFactor = createServerFn()
  .middleware([requireUser])
  .handler(async ({ context: { user } }) => ({
    enabled: Boolean(user.twoFactorEnabled),
    hasPassword: await hasPassword(user.id),
    requiredBy: await listTwoFactorRequirements(user.id),
  }))

export const twoFactorQuery = queryOptions({
  queryKey: ['two-factor'],
  queryFn: () => getTwoFactor(),
})

/** What the page for a code needs, before anyone is signed in. */
export const getCodePage = createServerFn().handler(async () => ({
  waiting: await isWaitingForCode(getRequestHeaders()),
  isCloud: getEnv().BILLING_ENABLED,
}))

export const getAuthConfig = createServerFn().handler(async () => ({
  google: Boolean(getEnv().GOOGLE_CLIENT_ID),
  microsoft: Boolean(getEnv().MICROSOFT_CLIENT_ID),
  canCreateOrganization: await canCreateOrganization(),
  careersBase: usualCareersUrl(),
  // HirePug Cloud's terms do not cover self-hosted instances.
  mustAgreeToTerms: getEnv().BILLING_ENABLED,
}))

export const getInvitation = createServerFn()
  .validator(z.object({ id: z.string() }))
  .handler(async ({ data }) => {
    if (!isUuid(data.id)) return null
    return (await findInvitation(data.id)) ?? null
  })
