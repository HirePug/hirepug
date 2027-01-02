import handler, { createServerEntry } from '@tanstack/react-start/server-entry'
import { isUuid } from '#/lib/schemas.ts'
import { isCareersHost } from '#/server/careers-url.ts'
import { getEnv } from '#/server/env.ts'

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

export default createServerEntry({
  async fetch(request, opts) {
    const { WORKER_MODE, CAREERS_URL } = getEnv()
    const url = new URL(request.url)
    // A worker-only process still answers health checks, but nothing else.
    if (WORKER_MODE === 'only' && url.pathname !== '/api/health') {
      return new Response('Not found', { status: 404 })
    }
    if (CAREERS_URL && !isCareersHost(url)) {
      const [, jobs, orgSlug, jobSlug] = url.pathname.split('/')
      // Previews use the job's id. They need a session, so they stay here.
      if (jobs === 'jobs' && orgSlug && !isUuid(jobSlug ?? '')) {
        const path = url.pathname.slice('/jobs'.length)
        return Response.redirect(CAREERS_URL + path + url.search, 301)
      }
    }
    const response = await handler.fetch(request, opts)
    const headers = new Headers(response.headers)
    headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
    headers.set('X-Content-Type-Options', 'nosniff')
    const isPublic =
      /^\/(jobs|embed)\//.test(url.pathname) || isCareersHost(url)
    const policy: string[] = []
    if (headers.get('Content-Type')?.startsWith('text/html')) {
      // Pages allow their own scripts, see the root route.
      policy.push(headers.get('Content-Security-Policy') ?? "script-src 'none'")
      policy.push(...pagePolicy)
      // Otherwise Back shows them after signing out, from the browser's cache.
      // Previews of jobs say it themselves, see jobs/$orgSlug/$jobSlug.tsx.
      if (isSignedInPage(url.pathname) && !isCareersHost(url)) {
        headers.set('Cache-Control', 'private, no-store')
      } else if (!isPublic) {
        // Sign in and the pages around it. Otherwise Back shows a copy from the
        // browser's disk, also one from before an update. With `no-store`, Back
        // from Google would lose what was typed.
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
    if (url.pathname.startsWith('/embed/') && !isCareersHost(url)) {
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
