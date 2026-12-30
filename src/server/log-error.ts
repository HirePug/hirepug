import { isAPIError } from 'better-auth/api'
import { DrizzleQueryError } from 'drizzle-orm/errors'

/**
 * Logs an error. Of a failed query, only what the database said: the query's
 * values can be names and addresses of candidates.
 */
export function logError(context: string, error: unknown): void {
  console.error(
    context,
    error instanceof DrizzleQueryError
      ? (error.cause?.message ?? 'a query failed')
      : error,
  )
}

/** What the browser gets of an error: no SQL, and no text of Better Auth about a
 * failure of its own, which is mostly the database too. */
export function forBrowser(error: unknown): unknown {
  if (error instanceof DrizzleQueryError) logError('[db]', error)
  // Better Auth has logged its own.
  else if (!isAPIError(error) || error.statusCode !== 500) {
    return error
  }
  return new Error('Something went wrong. Please try again.')
}
