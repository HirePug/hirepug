import { createIsomorphicFn, createServerOnlyFn } from '@tanstack/react-start'
import { getRequest, setResponseStatus } from '@tanstack/react-start/server'
import {
  blockedMessage,
  isBlockedError,
  isOver,
} from '#/lib/two-factor-policy.ts'

// All tabs share the session and its current organization. So every tab says
// which person and organization it was opened for, and the server refuses it
// while someone else is signed in, or that organization is not the current one.
// The server only compares these ids: who is signed in comes from the session.
// Requests without the headers, such as opening a page, are for whoever that is.

const PERSON = 'X-Page-Person'
const ORGANIZATION = 'X-Page-Organization'

export const outdatedMessage =
  'This page was opened for another organization, so nothing was changed. Switch back to it, or reload this page.'

/** For loading something, which would change nothing anyway. */
export const otherPersonMessage =
  'Someone else is signed in on this browser now. Reload this page.'

export const otherPersonMessageFor = (method: string) =>
  method === 'POST'
    ? 'Someone else is signed in on this browser now, so nothing was changed. Reload this page.'
    : otherPersonMessage

export const isOtherPersonError = (error: unknown): error is Error =>
  error instanceof Error && error.message === otherPersonMessage

/** For a download that another website may have started. */
export const notFromHirePugMessage =
  'Nothing was downloaded. Start this download from its page in HirePug.'

/** Comes with a file that `ExportLink` asked for. Nothing else tells the page that
 * its download has started. */
export const startedCookie = (id: string) => `download-${id}=started`

/** For the answer to a download. The page takes the cookie away. */
export function sayStarted(headers: Headers, request: Request) {
  const id = new URL(request.url).searchParams.get('download')
  if (id && /^[a-z\d]{1,20}$/.test(id))
    headers.append(
      'Set-Cookie',
      `${startedCookie(id)}; Path=/; Max-Age=600; SameSite=Strict`,
    )
}

/** Of something that was loaded, not of a change. */
export const isOutdatedError = (error: unknown): error is Error =>
  isOtherPersonError(error) ||
  isBlockedError(error) ||
  (error instanceof Error && error.message === outdatedMessage)

/** Why a list is not there: `failed`, unless the tab is out of date. Nothing when
 * there is no error. */
export const whyNotLoaded = (error: Error | null, failed: string) =>
  error ? (isOutdatedError(error) ? error.message : failed) : undefined

let headers: Record<string, string> | undefined

/** Only in the browser, and only once: signing in or switching loads a new
 * page. */
export const setPageOwner = createIsomorphicFn().client(
  (
    viewer:
      | { user: { id: string }; organization: { id: string } | null }
      | null
      | undefined,
  ) => {
    if (!viewer?.organization) return
    headers ??= {
      [PERSON]: viewer.user.id,
      [ORGANIZATION]: viewer.organization.id,
    }
  },
)

export const pageOwnerHeaders = () => headers ?? {}

const chosen = new WeakMap<Request, string | undefined>()

/** The session's organization, the same one until the request has its answer. The
 * server loads a page in many parts, and another tab can switch meanwhile. */
export const sessionOrganization = createServerOnlyFn(
  (session: { activeOrganizationId?: string | null }) => {
    const request = getRequest()
    if (!chosen.has(request)) {
      chosen.set(request, session.activeOrganizationId ?? undefined)
    }
    return chosen.get(request)
  },
)

const isForOther = (name: string) => (sent: Headers, id: string) => {
  const page = sent.get(name)
  return page !== null && page !== id
}

/** The id is of who is signed in. */
export const isForOtherPerson = isForOther(PERSON)
/** The id is of the member's current organization. */
export const isForOtherOrganization = isForOther(ORGANIZATION)

/** Comes before `refuseOtherOrganization`: the message of that one would not
 * help someone else. */
export const refuseOtherPerson = createServerOnlyFn((userId: string) => {
  const request = getRequest()
  if (!isForOtherPerson(request.headers, userId)) return
  setResponseStatus(409)
  throw new Error(otherPersonMessageFor(request.method))
})

export const refuseOtherOrganization = createServerOnlyFn((orgId: string) => {
  if (!isForOtherOrganization(getRequest().headers, orgId)) return
  setResponseStatus(409)
  throw new Error(outdatedMessage)
})

type Membership = { name: string; twoFactorDue: Date | null }

/** For everything of an organization: see lib/two-factor-policy.ts. */
export const refuseBlocked = createServerOnlyFn(
  ({ name, twoFactorDue }: Membership) => {
    if (!isOver(twoFactorDue)) return
    setResponseStatus(403)
    throw new Error(blockedMessage(name, getRequest().method))
  },
)

/** The same, only for a page of the organization that is open already. */
export const refuseBlockedPage = createServerOnlyFn(
  (membership: Membership) => {
    if (getRequest().headers.has(ORGANIZATION)) refuseBlocked(membership)
  },
)
