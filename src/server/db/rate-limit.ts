import { eq, lt, sql } from 'drizzle-orm'
import { getDb } from '#/server/db/client.ts'
import { applicationAttempt } from '#/server/db/schema.ts'

const MAX_ATTEMPTS = 5

/**
 * Counts an application from this IP address. False when there were already
 * five in the last ten minutes. Older addresses are deleted, not kept.
 */
export function allowApplication(ip: string): Promise<boolean> {
  return getDb().transaction(async (tx) => {
    // One at a time per address, so simultaneous requests cannot slip through.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${ip}))`)
    await tx
      .delete(applicationAttempt)
      .where(
        lt(applicationAttempt.createdAt, sql`now() - interval '10 minutes'`),
      )
    const attempts = await tx.$count(
      applicationAttempt,
      eq(applicationAttempt.ip, ip),
    )
    if (attempts >= MAX_ATTEMPTS) return false
    await tx.insert(applicationAttempt).values({ ip })
    return true
  })
}
