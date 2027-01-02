import {
  createCsrfMiddleware,
  createMiddleware,
  createStart,
} from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { isForCareersPages } from '#/lib/functions/careers.ts'
import { forPage } from '#/lib/middleware.ts'
import { domainCompany } from '#/server/careers-url.ts'
import { forBrowser } from '#/server/log-error.ts'

/** Other errors of a change reach the browser as they are. */
const hideInternalErrors = createMiddleware({ type: 'function' }).server(
  async ({ next }) => {
    try {
      return await next()
    } catch (error) {
      throw getRequest().method === 'POST' ? forBrowser(error) : forPage(error)
    }
  },
)

// Start adds this by itself only when there is no src/start.ts.
const refuseOtherSites = createCsrfMiddleware({
  filter: ({ handlerType }) => handlerType === 'serverFn',
})

/** A company's own domain answers only what its careers pages ask for. Here and not
 * in server.ts, because Start also reads /%5FserverFn as its path. */
const onlyCareersOnDomains = createMiddleware().server(
  ({ next, handlerType, pathname }) =>
    domainCompany.getStore() &&
    handlerType === 'serverFn' &&
    !isForCareersPages(pathname)
      ? new Response('Not found', { status: 404 })
      : next(),
)

export const startInstance = createStart(() => ({
  requestMiddleware: [onlyCareersOnDomains, refuseOtherSites],
  functionMiddleware: [hideInternalErrors],
  serverFns: {
    // Otherwise the browser keeps the answers, and Back shows those of another
    // person or organization. Not with a header on the answer: after that,
    // Chrome does not restore the page from memory, and typed text is lost.
    fetch: (url, init) => fetch(url, { ...init, cache: 'no-store' }),
  },
}))
