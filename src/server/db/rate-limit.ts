import { createHmac } from 'node:crypto'
import { and, eq, lt, notLike, or, sql } from 'drizzle-orm'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { applicationAttempt } from '#/server/db/schema.ts'
import { getEnv } from '#/server/env.ts'

// `application_attempt.ip` holds four kinds of keys: the bare IP address of an
// application, two for "Email me this link", and one for a used solution of the
// spam check. No IP address starts with one of these.
const LINK_FROM = 'link-from:'
const LINK_TO = 'link-to:'
const SOLUTION = 'solution:'

const MAX_PER_IP = 5
const MAX_PER_EMAIL = 3

/** Deletes what no longer counts: after an hour for `LINK_TO`, and after ten
 * minutes for the others. So no challenge may be valid for longer than that:
 * its solution could be used again. */
const forgetOld = (tx: Tx) =>
  tx
    .delete(applicationAttempt)
    .where(
      and(
        lt(applicationAttempt.createdAt, sql`now() - interval '10 minutes'`),
        or(
          notLike(applicationAttempt.ip, `${LINK_TO}%`),
          lt(applicationAttempt.createdAt, sql`now() - interval '1 hour'`),
        ),
      ),
    )

async function isUsedUp(tx: Tx, key: string, max: number) {
  // One at a time per key, so simultaneous requests cannot slip through.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`)
  const attempts = await tx.$count(
    applicationAttempt,
    eq(applicationAttempt.ip, key),
  )
  return attempts >= max
}

/**
 * Counts an application from this IP address. False when there were already
 * five in the last ten minutes.
 */
export function allowApplication(ip: string): Promise<boolean> {
  return getDb().transaction(async (tx) => {
    await forgetOld(tx)
    if (await isUsedUp(tx, ip, MAX_PER_IP)) return false
    await tx.insert(applicationAttempt).values({ ip })
    return true
  })
}

/**
 * Counts a link to a job that someone at this IP address wants emailed. Returns
 * which of the two had too many: five in ten minutes, or three in an hour. Of
 * the email address it keeps only a keyed hash.
 */
export function refuseJobLink(
  ip: string,
  email: string,
): Promise<'ip' | 'email' | undefined> {
  const from = LINK_FROM + ip
  const to =
    LINK_TO +
    createHmac('sha256', getEnv().AUTH_SECRET)
      .update(`job-link:${email.trim().toLowerCase()}`)
      .digest('hex')
  return getDb().transaction(async (tx) => {
    await forgetOld(tx)
    if (await isUsedUp(tx, from, MAX_PER_IP)) return 'ip'
    if (await isUsedUp(tx, to, MAX_PER_EMAIL)) return 'email'
    await tx.insert(applicationAttempt).values([{ ip: from }, { ip: to }])
    return undefined
  })
}

/**
 * Remembers that the solution of a challenge was used, by the challenge's
 * signature. False when it already was.
 */
export function claimSolution(signature: string): Promise<boolean> {
  const key = SOLUTION + signature
  return getDb().transaction(async (tx) => {
    await forgetOld(tx)
    if (await isUsedUp(tx, key, 1)) return false
    await tx.insert(applicationAttempt).values({ ip: key })
    return true
  })
}
