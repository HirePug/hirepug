import { createIsomorphicFn, createServerOnlyFn } from '@tanstack/react-start'
import { getRequest, setResponseStatus } from '@tanstack/react-start/server'

// All tabs share the session and its current organization. So every tab says
// which organization it was opened for, and the server refuses it while that is
// not the current one. Requests without the header, such as opening a page, are
// for the current one.

const HEADER = 'X-Page-Organization'

export const outdatedMessage =
  'This page was opened for another organization, so nothing was changed. Switch back to it, or reload this page.'

export const isOutdatedError = (error: unknown) =>
  error instanceof Error && error.message === outdatedMessage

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
