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
