import {
  createCsrfMiddleware,
  createMiddleware,
  createStart,
} from '@tanstack/react-start'
import { DrizzleQueryError } from 'drizzle-orm/errors'
import { logError } from '#/server/log-error.ts'

/** Server errors reach the browser as they are. Keep SQL out of them. */
const hideDatabaseErrors = createMiddleware({ type: 'function' }).server(
  async ({ next }) => {
    try {
      return await next()
    } catch (error) {
      if (!(error instanceof DrizzleQueryError)) throw error
      logError('[db]', error)
      throw new Error('Something went wrong. Please try again.')
    }
  },
)

// Start adds this by itself only when there is no src/start.ts.
const refuseOtherSites = createCsrfMiddleware({
  filter: ({ handlerType }) => handlerType === 'serverFn',
})

export const startInstance = createStart(() => ({
  requestMiddleware: [refuseOtherSites],
  functionMiddleware: [hideDatabaseErrors],
}))
