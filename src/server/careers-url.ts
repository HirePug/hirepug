import { getEnv } from '#/server/env.ts'

/**
 * The public address of a company's careers page, or of one of its jobs. Every
 * public link, canonical URL, sitemap and email uses this.
 */
export function careersUrl(...path: string[]): string {
  const { APP_URL, CAREERS_URL } = getEnv()
  return [CAREERS_URL ?? `${APP_URL}/jobs`, ...path].join('/')
}

/**
 * The widget's script. The version makes browsers fetch a new file for new
 * snippets.
 */
export const embedScriptUrl = () => `${getEnv().APP_URL}/embed.js?v=1`

/** Whether a request came in on the separate careers hostname. */
export function isCareersHost(url: URL): boolean {
  const { CAREERS_URL } = getEnv()
  // Only the host: behind a proxy, the app itself sees http.
  return CAREERS_URL !== undefined && url.host === new URL(CAREERS_URL).host
}
