import { createHmac } from 'node:crypto'
import { and, eq, lt, notLike, or, sql } from 'drizzle-orm'
import { getBilling } from '#/server/db/billing.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { applicationAttempt } from '#/server/db/schema.ts'
import { getEnv } from '#/server/env.ts'

// `application_attempt.ip` holds ten kinds of keys: the bare IP address of an
// application, two for "Email me this link", one for a used solution of the spam
// check, one for the emails that visitors of a company cause, one for
// the answers of candidates to an invitation, two for what someone
// who is signed in adds to page sections, one for the test events of a company,
// and one for hostnames that are no careers domain.
// No IP address starts with one of these.
const LINK_FROM = 'link-from:'
const LINK_TO = 'link-to:'
const SOLUTION = 'solution:'
const VISITOR_EMAIL = 'visitor-email:'
const PHOTO_UPLOAD = 'photo-upload:'
const VIDEO_SAVE = 'video-save:'
const TEST_EVENT = 'test-event:'
const RSVP = 'rsvp:'
const REFUSED_DOMAIN = 'refused-domain:'

const MAX_PER_IP = 5
const MAX_PER_EMAIL = 3
const MAX_PHOTO_UPLOADS = 50
const MAX_VIDEO_SAVES = 20
const MAX_TEST_EVENTS = 10
const MAX_RSVPS = 10
const MAX_REFUSED_DOMAINS = 100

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
          notLike(applicationAttempt.ip, `${LINK_TO}%`),
          lt(applicationAttempt.createdAt, sql`now() - interval '1 hour'`),
        ),
        or(
          notLike(applicationAttempt.ip, `${VISITOR_EMAIL}%`),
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

/** Counts one for this key, unless the transaction fails. False when there were
 * already `max`. Until the transaction ends, others for the key wait here. */
async function allowIn(tx: Tx, key: string, max: number): Promise<boolean> {
  await forgetOld(tx)
  if (await isUsedUp(tx, key, max)) return false
  await tx.insert(applicationAttempt).values({ ip: key })
  return true
}

const allow = (key: string, max: number) =>
  getDb().transaction((tx) => allowIn(tx, key, max))

/**
 * Counts an application from this IP address. False when there were already
 * five in the last ten minutes.
 */
export const allowApplication = (ip: string) => allow(ip, MAX_PER_IP)

/** Counts an answer to an invitation from this IP address. False when there were
 * already ten in the last ten minutes. */
export const allowRsvp = (ip: string) => allow(RSVP + ip, MAX_RSVPS)

/** Counts a hostname that is no careers domain, asked about from this IP address.
 * False when there were already a hundred in the last ten minutes. */
export const allowRefusedDomain = (ip: string) =>
  allow(REFUSED_DOMAIN + ip, MAX_REFUSED_DOMAINS)

/** Counts a photo that someone uploads for a page section. False when there were
 * already fifty in the last ten minutes. */
export const allowPhotoUpload = (userId: string) =>
  allow(PHOTO_UPLOAD + userId, MAX_PHOTO_UPLOADS)

/** Counts a video that someone saves and that has to be fetched. False when there
 * were already twenty in the last ten minutes. */
export const allowVideoSave = (userId: string) =>
  allow(VIDEO_SAVE + userId, MAX_VIDEO_SAVES)

/** Counts a test event that is about to be queued for a webhook of this company.
 * False when there were already ten in the last ten minutes. */
export const allowTestEvent = (tx: Tx, orgId: string) =>
  allowIn(tx, TEST_EVENT + orgId, MAX_TEST_EVENTS)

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
  return allowIn(tx, VISITOR_EMAIL + orgId, billing.visitorEmailLimit)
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
export const claimSolution = (signature: string) =>
  allow(SOLUTION + signature, 1)
