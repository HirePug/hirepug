import { AsyncLocalStorage } from 'node:async_hooks'
import { getEnv } from '#/server/env.ts'

/** Where careers pages are, or with a slug, one company's page, unless it has a
 * domain of its own. Links use `careersUrl` in db/custom-domains.ts. */
export function usualCareersUrl(orgSlug?: string): string {
  const { APP_URL, CAREERS_URL } = getEnv()
  const base = CAREERS_URL ?? `${APP_URL}/jobs`
  return orgSlug ? `${base}/${orgSlug}` : base
}

/**
 * The widget's script. The version makes browsers fetch a new file for new
 * snippets.
 */
export const embedScriptUrl = () => `${getEnv().APP_URL}/embed.js?v=2`

/** Whether a request came in on the separate careers hostname. */
export function isCareersHost(url: URL): boolean {
  const { CAREERS_URL } = getEnv()
  // Only the host: behind a proxy, the app itself sees http.
  return CAREERS_URL !== undefined && url.host === new URL(CAREERS_URL).host
}

/** The company on whose own domain the current request came in, if it did. Set
 * in server.ts, which refuses a domain that is not verified. */
export const domainCompany = new AsyncLocalStorage<
  { id: string; slug: string } | undefined
>()

/** Whether the current request came in on another company's own domain. There,
 * this company does not exist. */
export function isOnOtherDomain(orgSlug: string): boolean {
  const company = domainCompany.getStore()
  return company !== undefined && company.slug !== orgSlug
}

/** The hostname that a request asks for, without a port or a dot at the end. */
export const requestHostname = (request: Request) =>
  URL.parse(`http://${request.headers.get('host') ?? ''}`)?.hostname.replace(
    /\.$/,
    '',
  ) ?? ''

/** Whether this is a hostname of HirePug itself, and of no company. */
export function isOwnHostname(hostname: string): boolean {
  const { APP_URL, CAREERS_URL } = getEnv()
  return [APP_URL, CAREERS_URL].some(
    (url) => url !== undefined && new URL(url).hostname === hostname,
  )
}
