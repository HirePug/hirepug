import { createIsomorphicFn, createServerOnlyFn } from '@tanstack/react-start'
import { getRequest, setResponseStatus } from '@tanstack/react-start/server'
import { z } from 'zod'

// All tabs share the session and its current organization. So every tab says
// which organization it was opened for, and the server refuses it while that is
// not the current one. Requests without the header, such as opening a page, are
// for the current one.

const HEADER = 'X-Page-Organization'

export const outdatedMessage =
  'This page was opened for another organization, so nothing was changed. Switch back to it, or reload this page.'

const otherPersonMessage =
  'Someone else is signed in on this browser now. Reload this page.'

export const isOtherPersonError = (error: unknown): error is Error =>
  error instanceof Error && error.message === otherPersonMessage

export const isOutdatedError = (error: unknown) =>
  isOtherPersonError(error) ||
  (error instanceof Error && error.message === outdatedMessage)

let pageOrganization: string | undefined

/** Only in the browser, and only once: switching loads a new page. */
export const setPageOrganization = createIsomorphicFn().client(
  (orgId: string | undefined) => {
    pageOrganization ??= orgId
  },
)

export const pageOrganizationHeaders = (): Record<string, string> =>
  pageOrganization ? { [HEADER]: pageOrganization } : {}

/** `orgId` is the member's current one. The header is only compared with it. */
export function isForOtherOrganization(headers: Headers, orgId: string) {
  const page = headers.get(HEADER)
  return page !== null && page !== orgId
}

export const refuseOtherOrganization = createServerOnlyFn((orgId: string) => {
  if (!isForOtherOrganization(getRequest().headers, orgId)) return
  setResponseStatus(409)
  throw new Error(outdatedMessage)
})

/** Sent by a page that belongs to one person: who it was opened for. */
export const pagePersonSchema = z.object({ personId: z.uuid() })

/** `userId` is who is signed in. The other id is only compared with it. */
export const refuseOtherPerson = createServerOnlyFn(
  (userId: string, personId: string) => {
    if (personId === userId) return
    setResponseStatus(409)
    throw new Error(
      getRequest().method === 'POST'
        ? 'Someone else is signed in on this browser now, so nothing was changed. Reload this page.'
        : otherPersonMessage,
    )
  },
)
