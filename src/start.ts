import {
  createCsrfMiddleware,
  createMiddleware,
  createStart,
} from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { forPage } from '#/lib/middleware.ts'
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

export const startInstance = createStart(() => ({
  requestMiddleware: [refuseOtherSites],
  functionMiddleware: [hideInternalErrors],
  serverFns: {
    // Otherwise the browser keeps the answers, and Back shows those of another
    // person or organization. Not with a header on the answer: after that,
    // Chrome does not restore the page from memory, and typed text is lost.
    fetch: (url, init) => fetch(url, { ...init, cache: 'no-store' }),
  },
}))
