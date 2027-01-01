import { inspect } from 'node:util'
import { isAPIError } from 'better-auth/api'
import { DrizzleQueryError } from 'drizzle-orm/errors'

/** The text of a DrizzleQueryError, which ends with the query's values. */
const queryText = /Failed query: [\s\S]*/

/**
 * What may be logged of an error, or of a text made from one. Of a failed query,
 * also as a cause, only what the database said: the query's values can be names
 * and addresses of candidates, or secrets such as the token of a session.
 */
export function withoutQuery(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(queryText, 'a query failed')
  }
  let isQuery = false
  const seen = new Set<Error>()
  let error = value
  while (error instanceof Error && !seen.has(error)) {
    seen.add(error)
    if (error instanceof DrizzleQueryError || queryText.test(error.message)) {
      isQuery = true
    } else if (isQuery) {
      return error.message || 'a query failed'
    }
    error = error.cause
  }
  // It can also be in a list, in an object or in a cause that is a text.
  return isQuery || queryText.test(inspect(value, { depth: null }))
    ? 'a query failed'
    : value
}

/** Logs an error, without the values of a failed query. */
export function logError(context: string, ...details: unknown[]): void {
  console.error(context, ...details.map(withoutQuery))
}

/** What the browser gets of an error: no SQL, and no text of Better Auth about a
 * failure of its own, which is mostly the database too. */
export function forBrowser(error: unknown): unknown {
  if (error instanceof DrizzleQueryError) logError('[db]', error)
  // Better Auth has logged its own.
  else if (!isAPIError(error) || error.statusCode !== 500) {
    return error
  }
  return hiddenError()
}

/** In place of an error that only the log may have. */
export const hiddenError = () =>
  new Error('Something went wrong. Please try again.')
