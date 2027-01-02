import {
  notFromHirePugMessage,
  otherPersonMessage,
  outdatedMessage,
} from '#/lib/page-organization.ts'
import { canManage } from '#/lib/schemas.ts'
import { blockedMessage, isOver } from '#/lib/two-factor-policy.ts'
import { getAuth } from '#/server/auth.ts'
import { findMembership } from '#/server/db/organizations.ts'
import { getEnv } from '#/server/env.ts'

/** Whether a page of HirePug itself asked, and not a link somewhere else. */
function isFromHirePug({ headers }: Request) {
  const site = headers.get('Sec-Fetch-Site')
  if (site !== null) return site === 'same-origin'
  // Browsers leave it out over plain http, and Safari also for a click on an
  // `ExportLink` before the page's scripts have run. Not compared with the
  // request's own address: behind a proxy, that starts with http.
  const page = URL.parse(headers.get('Referer') ?? '')
  return page?.origin === new URL(getEnv().APP_URL).origin
}

/**
 * For downloads, which are not server functions: the owner or admin who asks,
 * or the response that refuses anyone else, a page that was opened for another
 * person or organization, who still has to set up two-factor sign-in, and a link
 * on another website. A download is recorded
 * as their own act, so they must have started it here.
 */
export async function requireManager(request: Request) {
  // A link has no headers, so the address says who its page was opened for. That
  // is only compared with who is signed in, and their current organization.
  const page = new URL(request.url).searchParams
  const person = page.get('person')
  // Every link of HirePug names the person. Another website does not know them,
  // but can have Sign in open an address, which then comes from HirePug.
  if (!isFromHirePug(request) || person === null) {
    return new Response(notFromHirePugMessage, { status: 403 })
  }
  const session = await getAuth().api.getSession({ headers: request.headers })
  if (!session) return new Response('Sign in first', { status: 401 })
  if (person !== session.user.id) {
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
  if (isOver(membership.twoFactorDue)) {
    return new Response(blockedMessage(membership.name, request.method), {
      status: 403,
    })
  }
  return membership
}
