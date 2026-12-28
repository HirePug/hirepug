import { createHmac } from 'node:crypto'
import { and, eq, like, lt, notLike, or, sql } from 'drizzle-orm'
import { getBilling } from '#/server/db/billing.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { applicationAttempt } from '#/server/db/schema.ts'
import { getEnv } from '#/server/env.ts'

// `application_attempt.ip` holds five kinds of keys: the bare IP address of an
// application, two for "Email me this link", one for a used solution of the spam
// check, and one for the emails that visitors of a company cause. No IP address
// starts with one of these.
const LINK_FROM = 'link-from:'
const LINK_TO = 'link-to:'
const SOLUTION = 'solution:'
const VISITOR_EMAIL = 'visitor-email:'

const MAX_PER_IP = 5
const MAX_PER_EMAIL = 3

/** Deletes what no longer counts: after a day for `VISITOR_EMAIL`, after an
 * hour for `LINK_TO`, and after ten minutes for the others. So no challenge may
 * be valid for longer than that: its solution could be used again. */
const forgetOld = (tx: Tx) =>
  tx
    .delete(applicationAttempt)
    .where(
      and(
        lt(applicationAttempt.createdAt, sql`now() - interval '10 minutes'`),
        or(
          and(
            notLike(applicationAttempt.ip, `${LINK_TO}%`),
            notLike(applicationAttempt.ip, `${VISITOR_EMAIL}%`),
          ),
          and(
            like(applicationAttempt.ip, `${LINK_TO}%`),
            lt(applicationAttempt.createdAt, sql`now() - interval '1 hour'`),
          ),
          lt(applicationAttempt.createdAt, sql`now() - interval '24 hours'`),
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
 * Counts an email to a visitor that is about to be sent for this company. False
 * when its plan allows no more: see `visitorEmailLimit`. Until the transaction
 * ends, others for the company wait here. Counts nothing with billing off.
 */
export async function allowVisitorEmail(
  tx: Tx,
  orgId: string,
): Promise<boolean> {
  const billing = await getBilling(orgId, tx)
  if (!billing) return true
  await forgetOld(tx)
  const key = VISITOR_EMAIL + orgId
  if (await isUsedUp(tx, key, billing.visitorEmailLimit)) return false
  await tx.insert(applicationAttempt).values({ ip: key })
  return true
}

/**
 * Counts a link to a job that someone at this IP address wants emailed. Returns
 * which had too many: the IP address with five in ten minutes, the email address
 * with three in an hour, or the company. Of the email address it keeps only a
 * keyed hash.
 */
export function refuseJobLink(
  ip: string,
  email: string,
  orgId: string,
): Promise<'ip' | 'email' | 'company' | undefined> {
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
    // Last, because it counts the email.
    if (!(await allowVisitorEmail(tx, orgId))) return 'company'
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
