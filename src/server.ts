import handler, { createServerEntry } from '@tanstack/react-start/server-entry'
import { isUuid, slugSchema } from '#/lib/schemas.ts'
import {
  domainCompany,
  isCareersHost,
  isOwnHostname,
  requestHostname,
} from '#/server/careers-url.ts'
import {
  findCareersHostname,
  findDomainCompany,
} from '#/server/db/custom-domains.ts'
import { getEnv } from '#/server/env.ts'
import { failedCareersPage } from '#/server/file-page.ts'
import { logError } from '#/server/log-error.ts'

/** What pages may load, apart from scripts. */
const pagePolicy = [
  "default-src 'self'",
  // Components set sizes and colours with inline styles.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  // The players of videos on careers pages.
  "frame-src 'self' https://www.youtube-nocookie.com https://player.vimeo.com",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
]

/** Whether a page is for someone who is signed in. The router also ignores
 * case, and opens /%64ashboard as /dashboard. */
const isSignedInPage = (pathname: string) =>
  /^\/(dashboard|settings|create-organization|invite)(\/|$)/i.test(
    pathname.replace(/%[2-7][\da-f]/gi, (letter) => decodeURIComponent(letter)),
  )

/** Health checks and the reverse proxy ask for these on internal names. */
const internalPaths = ['/api/health', '/api/internal/domain-check']

/** Where the careers page of this company moved to, if it did. */
async function findNewHostname(orgSlug: string) {
  // On the careers hostname, this can also be the start of another path.
  if (!slugSchema.safeParse(orgSlug).success) return
  try {
    return await findCareersHostname(orgSlug)
  } catch (error) {
    logError('[domains] could not look up the domain of a company:', error)
  }
}

const notFound = () => new Response('Not found', { status: 404 })

export default createServerEntry({
  async fetch(request, opts) {
    const { WORKER_MODE, CAREERS_URL, CUSTOM_DOMAINS_ENABLED } = getEnv()
    const url = new URL(request.url)
    // A worker-only process still answers health checks, but nothing else.
    if (WORKER_MODE === 'only' && url.pathname !== '/api/health') {
      return notFound()
    }
    const hostname = requestHostname(request)
    // The page that asks is open already, and shows the answer itself.
    const isFromPage = request.headers.has('x-tsr-serverFn')
    let company: Awaited<ReturnType<typeof findDomainCompany>>
    let failed: Response | undefined
    if (CUSTOM_DOMAINS_ENABLED && !isOwnHostname(hostname)) {
      const isInternal = internalPaths.includes(url.pathname)
      try {
        company = await findDomainCompany(hostname)
      } catch (error) {
        logError('[domains] could not look up a hostname:', error)
        if (!isInternal) {
          failed = isFromPage
            ? new Response(
                'This page could not be loaded. Please try again in a moment.',
                { status: 503 },
              )
            : failedCareersPage()
        }
      }
      if (!company && !isInternal && !failed) {
        return isFromPage
          ? new Response('This page is no longer available at this address.', {
              status: 404,
            })
          : notFound()
      }
    }
    const hasOnlyCareers =
      company !== undefined || failed !== undefined || isCareersHost(url)
    // From the company's slug on, where its careers page is not on its own domain.
    const path = isCareersHost(url)
      ? url.pathname
      : url.pathname.startsWith('/jobs/') && url.pathname.slice('/jobs'.length)
    if (path && !company && !failed) {
      const [, orgSlug, ...rest] = path.split('/')
      // Previews use the job's id. They need a session, so they stay here.
      if (orgSlug && !isUuid(rest[0] ?? '')) {
        const newHostname = await findNewHostname(orgSlug)
        if (newHostname) {
          return new Response(null, {
            status: 301,
            headers: {
              Location: `https://${newHostname}/${rest.join('/')}${url.search}`,
              // The company can lose the domain, and then this is wrong.
              'Cache-Control': 'no-store',
            },
          })
        }
        if (CAREERS_URL && !hasOnlyCareers) {
          return Response.redirect(CAREERS_URL + path + url.search, 301)
        }
      }
    }
    const response =
      failed ??
      (await domainCompany.run(company, () => handler.fetch(request, opts)))
    const headers = new Headers(response.headers)
    headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
    headers.set('X-Content-Type-Options', 'nosniff')
    const isPublic = /^\/(jobs|embed)\//.test(url.pathname) || hasOnlyCareers
    const policy: string[] = []
    if (headers.get('Content-Type')?.startsWith('text/html')) {
      // Pages allow their own scripts, see the root route.
      policy.push(headers.get('Content-Security-Policy') ?? "script-src 'none'")
      policy.push(...pagePolicy)
      // Otherwise Back shows them after signing out, from the browser's cache.
      // Previews of jobs say it themselves, see jobs/$orgSlug/$jobSlug.tsx.
      if (isSignedInPage(url.pathname) && !hasOnlyCareers) {
        headers.set('Cache-Control', 'private, no-store')
      } else {
        // Sign in, careers pages and the widget. Otherwise Back shows a copy from
        // the browser's disk, also one from before an update, or of a job that is
        // closed by now. With `no-store`, Back would lose what was typed.
        headers.set('Vary', '*')
      }
    }
    // Where these lead depends on who is signed in. Kept ones send Back in
    // circles between the dashboard and Sign in.
    if (
      response.status >= 300 &&
      response.status < 400 &&
      !headers.has('Cache-Control') &&
      !isPublic
    ) {
      headers.set('Cache-Control', 'private, no-store')
    }
    // Other websites may show the widget, but nothing else.
    if (url.pathname.startsWith('/embed/') && !hasOnlyCareers) {
      policy.push('frame-ancestors *')
    } else if (/^\/api\/(files|export)\//.test(url.pathname)) {
      // The application page shows resumes in a frame, and `ExportLink`
      // downloads in one.
      policy.push("frame-ancestors 'self'")
      headers.set('X-Frame-Options', 'SAMEORIGIN')
    } else {
      policy.push("frame-ancestors 'none'")
      headers.set('X-Frame-Options', 'DENY')
    }
    headers.set('Content-Security-Policy', policy.join('; '))
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  },
})
