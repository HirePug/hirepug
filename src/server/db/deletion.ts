import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { DrizzleQueryError } from 'drizzle-orm/errors'
import { DatabaseError } from 'pg'
import {
  KEPT_DAYS,
  PAGE_SIZE,
  emailTakenText,
  noLongerDeleted,
  noLongerListed,
} from '#/lib/application.ts'
import { photosOf } from '#/lib/page-sections.ts'
import type { RetentionPeriods } from '#/lib/schemas.ts'
import { addAuditEntry } from '#/server/db/audit.ts'
import {
  cancelSubscriptions,
  findUnconfirmed,
  getBilling,
} from '#/server/db/billing.ts'
import { isAboutThem, isToReview } from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { cancelScheduledEmails } from '#/server/db/emails.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import { deleteUnusedFiles } from '#/server/db/files.ts'
import { findOrganization } from '#/server/db/organizations.ts'
import { listSections } from '#/server/db/page-sections.ts'
import {
  activity,
  application,
  applicationTable,
  auditLog,
  candidate,
  candidateTable,
  deletedOrganization,
  emailAttachment,
  emailMessage,
  file,
  job,
  organization,
  subscription,
  user,
  webhookEndpoint,
} from '#/server/db/schema.ts'
import { getEnv } from '#/server/env.ts'
import { deleteFiles } from '#/server/jobs/files.ts'
import {
  forgetEmails,
  forgetInvitations,
  forgetSentDailyEmails,
} from '#/server/jobs/email.ts'
import { forgetCandidates, forgetWebhooks } from '#/server/jobs/webhooks.ts'
import { logError } from '#/server/log-error.ts'

// Deleting candidates and organizations. A candidate goes to Recently deleted
// first, where `candidate` and `application` do not have them any more, and is
// deleted for good after 30 days. Most tables follow by themselves then (`on delete
// cascade`). Files, queued emails and webhook deliveries do not, so those are handled
// here. As everywhere, `orgId` never comes from client input.

const BATCH = 500

const keptFor = sql`make_interval(days => ${KEPT_DAYS})`
/** For queries with `candidateTable`: whether someone was in Recently deleted for
 * long enough. */
const isOver = sql`${candidateTable.deletedAt} <= now() - ${keptFor}`

/**
 * Locks candidates and their applications. Waits for teammates who are changing
 * them or writing to them, so call it before looking for what to delete. The
 * condition is about `table`.
 */
async function lockCandidates(
  tx: Tx,
  table: typeof candidate | typeof candidateTable,
  condition: SQL | undefined,
) {
  const rows = await tx
    .select({ id: table.id })
    .from(table)
    .where(condition)
    // Always in the same order, so two deletions cannot block each other.
    .orderBy(asc(table.id))
    .limit(BATCH)
    .for('update')
  const ids = rows.map((row) => row.id)
  await tx
    .select({ id: applicationTable.id })
    .from(applicationTable)
    .where(inArray(applicationTable.candidateId, ids))
    .orderBy(asc(applicationTable.id))
    .for('update')
  return ids
}

/** Moves candidates that `lockCandidates` returned to Recently deleted. What still
 * waits to be sent about them does not go, except emails that are on their way. */
async function moveLocked(
  tx: Tx,
  orgId: string,
  ids: string[],
  deletedBy: string | null,
) {
  const deletedAt = sql`now()`
  await tx
    .update(candidateTable)
    .set({ deletedAt, deletedBy })
    .where(inArray(candidateTable.id, ids))
  const applications = await tx
    .update(applicationTable)
    .set({ deletedAt })
    .where(inArray(applicationTable.candidateId, ids))
    .returning({ id: applicationTable.id })
  await cancelScheduledEmails(
    tx,
    orgId,
    applications.map(({ id }) => id),
    'deleted',
  )
  await forgetCandidates(tx, ids)
}

/** Deletes candidates that `lockCandidates` returned for good. */
async function deleteLocked(tx: Tx, orgId: string, ids: string[]) {
  const isTheirs = inArray(applicationTable.candidateId, ids)
  const isEmailOfTheirs = or(
    inArray(
      emailMessage.applicationId,
      tx
        .select({ id: applicationTable.id })
        .from(applicationTable)
        .where(isTheirs),
    ),
    inArray(emailMessage.candidateId, ids),
  )
  await forgetEmails(tx, isEmailOfTheirs)
  await forgetSentDailyEmails(tx, orgId)
  await forgetCandidates(tx, ids)
  // Before the candidates, whose rows lead to the files.
  const resumes = await tx
    .select({ id: applicationTable.resumeFileId })
    .from(applicationTable)
    .where(isTheirs)
  const fileIds = await findEmailFiles(tx, isEmailOfTheirs)
  await tx.delete(candidateTable).where(inArray(candidateTable.id, ids))
  await deleteUnusedFiles(tx, [
    ...resumes.flatMap(({ id }) => id ?? []),
    ...fileIds,
  ])
}

/** The ids of the files of emails. Others can have the same ones. */
async function findEmailFiles(tx: Tx, isTheEmail: SQL | undefined) {
  const rows = await tx
    .select({ id: emailAttachment.fileId })
    .from(emailAttachment)
    .innerJoin(
      emailMessage,
      eq(emailMessage.id, emailAttachment.emailMessageId),
    )
    .where(isTheEmail)
  return rows.flatMap(({ id }) => id ?? [])
}

/** Deletes an email under "Needs review" with its files. Fails when a teammate
 * was faster. */
export const discardEmail = (viewer: Viewer, emailId: string) =>
  getDb().transaction(async (tx) => {
    const isTheEmail = and(eq(emailMessage.id, emailId), isToReview(viewer))
    const fileIds = await findEmailFiles(tx, isTheEmail)
    const deleted = await tx
      .delete(emailMessage)
      .where(isTheEmail)
      .returning({ id: emailMessage.id })
    if (deleted.length === 0) throw new Error(noLongerListed)
    // In the same order as with a candidate, or the two could deadlock.
    await deleteUnusedFiles(tx, fileIds)
  })

/** Moves a candidate to Recently deleted. */
export function deleteCandidate(
  orgId: string,
  actorId: string,
  candidateId: string,
) {
  return getDb().transaction(async (tx) => {
    const found = await lockCandidates(
      tx,
      candidate,
      and(eq(candidate.id, candidateId), eq(candidate.organizationId, orgId)),
    )
    if (found.length === 0) throw new Error('This candidate does not exist.')
    await moveLocked(tx, orgId, [candidateId], actorId)
    await addAuditEntry(tx, orgId, actorId, 'candidate_deleted')
  })
}

const isInTrash = (orgId: string) =>
  and(
    eq(candidateTable.organizationId, orgId),
    isNotNull(candidateTable.deletedAt),
  )

/** One page of Recently deleted, the latest first. */
export function listDeletedCandidates(orgId: string, page: number) {
  return getDb().transaction(
    async (tx) => {
      const total = await tx.$count(candidateTable, isInTrash(orgId))
      // The last page can disappear while someone is looking at it.
      const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
      const current = Math.min(page, pages)
      const rows = await tx
        .select({
          id: candidateTable.id,
          fullName: candidateTable.fullName,
          email: candidateTable.email,
          // Twice `sql`, as in `tagsOf`.
          jobs: sql<string[]>`${sql`array(
            select ${job.title} from ${applicationTable}
            inner join ${job} on ${job.id} = ${applicationTable.jobId}
            where ${applicationTable.candidateId} = ${candidateTable.id}
            order by ${applicationTable.appliedAt} desc, ${applicationTable.id}
          )`}`,
          deletedAt: sql`${candidateTable.deletedAt}`.mapWith(
            candidateTable.createdAt,
          ),
          /** Null for the time limit, and when that account was deleted. */
          deletedBy: user.name,
          isAutomatic: sql<boolean>`${isNull(candidateTable.deletedBy)}`,
          /** Until the 30 days are over, rounded up. */
          daysLeft:
            sql`greatest(0, ceil(extract(epoch from ${candidateTable.deletedAt} + ${keptFor} - now()) / 86400))`.mapWith(
              Number,
            ),
        })
        .from(candidateTable)
        .leftJoin(user, eq(user.id, candidateTable.deletedBy))
        .where(isInTrash(orgId))
        .orderBy(desc(candidateTable.deletedAt), asc(candidateTable.id))
        .limit(PAGE_SIZE)
        .offset((current - 1) * PAGE_SIZE)
      return { rows, total, page: current, pages }
    },
    // Both queries then see the same moment.
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
}

/** Locks someone in Recently deleted. Fails when a teammate was faster. */
async function lockDeleted(tx: Tx, orgId: string, candidateId: string) {
  const found = await lockCandidates(
    tx,
    candidateTable,
    and(eq(candidateTable.id, candidateId), isInTrash(orgId)),
  )
  if (found.length === 0) throw new Error(noLongerDeleted)
}

/** Whether a query failed because a candidate has the same email address. */
const isDuplicate = (error: unknown) =>
  error instanceof DrizzleQueryError &&
  error.cause instanceof DatabaseError &&
  error.cause.constraint === 'candidate_organization_id_email_index'

/** Brings someone back with all that they had, except emails that were to go out
 * at a later time. */
export function restoreCandidate(
  orgId: string,
  actorId: string,
  candidateId: string,
) {
  return getDb().transaction(async (tx) => {
    await lockDeleted(tx, orgId, candidateId)
    const isPerson = eq(candidateTable.id, candidateId)
    const [person] = await tx
      .select({
        name: candidateTable.fullName,
        emailTaken: sql<boolean>`${inArray(
          sql`lower(${candidateTable.email})`,
          tx
            .select({ email: sql`lower(${candidate.email})` })
            .from(candidate)
            .where(eq(candidate.organizationId, orgId)),
        )}`,
      })
      .from(candidateTable)
      .where(isPerson)
    const refusal = new Error(emailTakenText(person!.name))
    if (person!.emailTaken) throw refusal
    await tx
      .update(candidateTable)
      .set({ deletedAt: null, deletedBy: null, restoredAt: sql`now()` })
      .where(isPerson)
      .catch((error: unknown) => {
        // Someone else got the address after the check above.
        throw isDuplicate(error) ? refusal : error
      })
    await tx
      .update(applicationTable)
      .set({ deletedAt: null })
      .where(eq(applicationTable.candidateId, candidateId))
    await addAuditEntry(tx, orgId, actorId, 'candidate_restored')
  })
}

/** Deletes someone in Recently deleted for good. */
export function deletePermanently(
  orgId: string,
  actorId: string,
  candidateId: string,
) {
  return getDb().transaction(async (tx) => {
    await lockDeleted(tx, orgId, candidateId)
    await deleteLocked(tx, orgId, [candidateId])
    await addAuditEntry(tx, orgId, actorId, 'candidate_purged')
  })
}

/** Deletes the sample job and its candidates for good, with all that the team added
 * to them, also those in Recently deleted. Does nothing when they are gone already.
 * Not in the audit log: these are nobody's personal data. */
export function removeSampleData(orgId: string) {
  return getDb().transaction(async (tx) => {
    const [sample] = await tx
      .select({ id: job.id })
      .from(job)
      .where(and(eq(job.organizationId, orgId), eq(job.isSample, true)))
      .for('update')
    if (!sample) return
    const ids = await lockCandidates(
      tx,
      candidateTable,
      and(
        eq(candidateTable.organizationId, orgId),
        eq(candidateTable.isSample, true),
      ),
    )
    await deleteLocked(tx, orgId, ids)
    // What is left is of people who are in a real job by now.
    await forgetEmails(
      tx,
      inArray(
        emailMessage.applicationId,
        tx
          .select({ id: applicationTable.id })
          .from(applicationTable)
          .where(eq(applicationTable.jobId, sample.id)),
      ),
    )
    const sections = await listSections(orgId, sample.id, tx)
    await tx.delete(job).where(eq(job.id, sample.id))
    await deleteUnusedFiles(tx, sections.flatMap(photosOf))
  })
}

/** When an email was received or sent. One that was sent changes only then. */
const emailedAt = sql`case when ${emailMessage.direction} = 'in'
  then ${emailMessage.createdAt} else ${emailMessage.updatedAt} end`

/** The last contact with a candidate. The second part has their emails under "Needs
 * review". `greatest` leaves out a moment that is empty. */
const lastContactAt = (orgId: string) => sql`greatest(
  (
    select max(greatest(
      ${application.appliedAt},
      (
        select max(${activity.createdAt}) from ${activity}
        where ${activity.applicationId} = ${application.id} and (
          ${activity.type} in ('rejected', 'withdrawn')
          or ${activity.data}->'to'->>'kind' = 'hired'
        )
      ),
      (
        select max(${emailedAt}) from ${emailMessage}
        where ${emailMessage.applicationId} = ${application.id} and (
          ${emailMessage.direction} = 'in'
          or ${emailMessage.toCandidate} and ${emailMessage.status} = 'sent'
        )
      )
    ))
    from ${application}
    where ${application.candidateId} = ${candidate.id} and ${isAboutThem(orgId)}
  ),
  (
    select max(${emailMessage.createdAt}) from ${emailMessage}
    where ${emailMessage.candidateId} = ${candidate.id}
  ),
  ${candidate.pooledAt},
  ${candidate.restoredAt}
)`

/** Candidates without active applications, whose period has passed since the last
 * contact, or will have in `ahead` days. */
const isExpired = (
  orgId: string,
  { withConsent, withoutConsent }: RetentionPeriods,
  ahead = 0,
) =>
  and(
    eq(candidate.organizationId, orgId),
    sql`not exists (
      select from ${application}
      where ${application.candidateId} = ${candidate.id}
        and ${application.status} = 'active' and ${isAboutThem(orgId)}
    )`,
    sql`${lastContactAt(orgId)} <= now() - make_interval(days =>
      case when ${candidate.retentionConsentAt} is null
        then ${withoutConsent - ahead}::int else ${withConsent - ahead}::int end)`,
  )

/** How many candidates the periods would delete within the next `ahead` days. */
export const countExpiring = (
  orgId: string,
  periods: RetentionPeriods,
  ahead: number,
) => getDb().$count(candidate, isExpired(orgId, periods, ahead))

/** The periods of an organization. Null without any. */
export const periodsOf = ({
  retentionDaysWithConsent: withConsent,
  retentionDaysWithoutConsent: withoutConsent,
}: Pick<
  typeof organization.$inferSelect,
  'retentionDaysWithConsent' | 'retentionDaysWithoutConsent'
>): RetentionPeriods | null =>
  withConsent && withoutConsent ? { withConsent, withoutConsent } : null

/** Reads them, and makes a change or the nightly job wait for the other. */
async function lockPeriods(
  tx: Tx,
  orgId: string,
  strength: 'no key update' | 'share',
) {
  const [found] = await tx
    .select({
      retentionDaysWithConsent: organization.retentionDaysWithConsent,
      retentionDaysWithoutConsent: organization.retentionDaysWithoutConsent,
    })
    .from(organization)
    .where(eq(organization.id, orgId))
    .for(strength)
  return found && periodsOf(found)
}

const isSame = (one: RetentionPeriods | null, other: RetentionPeriods | null) =>
  one?.withConsent === other?.withConsent &&
  one?.withoutConsent === other?.withoutConsent

/** The periods, and whether this person is who saved them. */
export async function findRetention(
  orgId: string,
  userId: string,
  db: Tx | ReturnType<typeof getDb> = getDb(),
) {
  const last = db
    .select({ actorId: auditLog.actorId })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.organizationId, orgId),
        eq(auditLog.type, 'retention_changed'),
      ),
    )
    .orderBy(desc(auditLog.createdAt))
    .limit(1)
    .as('last')
  // In one query, so that the two belong together.
  const [found] = await db
    .select({
      retentionDaysWithConsent: organization.retentionDaysWithConsent,
      retentionDaysWithoutConsent: organization.retentionDaysWithoutConsent,
      actorId: last.actorId,
    })
    .from(organization)
    .leftJoin(last, sql`true`)
    .where(eq(organization.id, orgId))
  return {
    periods: found ? periodsOf(found) : null,
    mine: found?.actorId === userId,
  }
}

/** Saves the periods, unless a teammate changed them since this person saw them.
 * Returns what is saved afterwards, as `findRetention` does. */
export function setRetention(
  orgId: string,
  actorId: string,
  periods: RetentionPeriods | null,
  /** What was saved when this person chose. */
  seen: RetentionPeriods | null,
) {
  return getDb().transaction(async (tx) => {
    const before = (await lockPeriods(tx, orgId, 'no key update')) ?? null
    if (isSame(before, periods) || !isSame(before, seen))
      return findRetention(orgId, actorId, tx)
    await tx
      .update(organization)
      .set({
        retentionDaysWithConsent: periods?.withConsent ?? null,
        retentionDaysWithoutConsent: periods?.withoutConsent ?? null,
      })
      .where(eq(organization.id, orgId))
    await addAuditEntry(tx, orgId, actorId, 'retention_changed', {
      from: before,
      to: periods,
    })
    return { periods, mine: true }
  })
}

/** Runs every night. Deletes who has been in Recently deleted for 30 days, and
 * moves those there whose period has passed. */
export async function deleteExpiredCandidates(): Promise<void> {
  const withDeleted = await getDb()
    .selectDistinct({ id: candidateTable.organizationId })
    .from(candidateTable)
    .where(isOver)
  await inEach(withDeleted, purgeBatch)
  const withLimit = await getDb()
    .select({ id: organization.id })
    .from(organization)
    .where(isNotNull(organization.retentionDaysWithoutConsent))
  await inEach(withLimit, deleteExpiredBatch)
}

async function inEach(
  organizations: { id: string }[],
  /** Returns how many candidates it dealt with. */
  runBatch: (orgId: string) => Promise<number>,
) {
  for (const { id } of organizations) {
    try {
      while ((await runBatch(id)) === BATCH);
    } catch (error) {
      // The others still get their turn. This one is caught up tomorrow.
      logError('[retention] could not delete candidates:', error)
    }
  }
}

const purgeBatch = (orgId: string) =>
  getDb().transaction(async (tx) => {
    const ids = await lockCandidates(
      tx,
      candidateTable,
      and(eq(candidateTable.organizationId, orgId), isOver),
    )
    if (ids.length === 0) return 0
    await deleteLocked(tx, orgId, ids)
    await addAuditEntry(tx, orgId, null, 'candidates_purged', {
      count: ids.length,
    })
    return ids.length
  })

const deleteExpiredBatch = (orgId: string) =>
  getDb().transaction(async (tx) => {
    const periods = await lockPeriods(tx, orgId, 'share')
    if (!periods) return 0
    const expired = isExpired(orgId, periods)
    const locked = await lockCandidates(tx, candidate, expired)
    // Look again: a teammate may have undone a rejection just now.
    const rows = await tx
      .select({ id: candidate.id })
      .from(candidate)
      .where(and(expired, inArray(candidate.id, locked)))
    if (rows.length === 0) return 0
    await moveLocked(
      tx,
      orgId,
      rows.map((row) => row.id),
      null,
    )
    await addAuditEntry(tx, orgId, null, 'candidates_expired', {
      count: rows.length,
    })
    return rows.length
  })

function checkName(org: { name: string } | undefined, typed: string) {
  if (org?.name.toLowerCase() !== typed.trim().toLowerCase()) {
    throw new Error('This is not the name of your organization.')
  }
}

const planNotCanceled = () =>
  new Error(
    "We couldn't confirm that your plan is canceled, so nothing was deleted. Try again in a few minutes.",
  )

/**
 * Ends the organization's subscription, if any, and the older ones that may
 * still run. Returns the id of the first.
 */
async function cancelPlans(orgId: string) {
  const billing = await getBilling(orgId)
  if (!billing) return null
  // Also when HirePug has it as canceled: it may be paused or expired.
  const current = billing.subscriptionId
  const ids = await findUnconfirmed(orgId)
  if (current) ids.push(current)
  if (!(await cancelSubscriptions(ids))) throw planNotCanceled()
  return current
}

/** Deletes an organization with all its data and files, and ends its plan. */
export async function deleteOrganization(orgId: string, name: string) {
  checkName(await findOrganization(orgId), name)
  // Before the transaction, which would block the whole team and its
  // applicants while the payment provider answers.
  const canceledId = await cancelPlans(orgId)
  await getDb().transaction(async (tx) => {
    const [org] = await tx
      .select({ name: organization.name, logoKey: organization.logoKey })
      .from(organization)
      .where(eq(organization.id, orgId))
      // Nobody can add anything from here on.
      .for('update')
    checkName(org, name)
    if (getEnv().BILLING_ENABLED) {
      const [plan] = await tx
        .select({ id: subscription.providerSubscriptionId })
        .from(subscription)
        .where(eq(subscription.organizationId, orgId))
        .for('update')
      // Someone paid for another one in the meantime.
      if (
        (plan?.id ?? null) !== canceledId ||
        (await findUnconfirmed(orgId, tx)).length > 0
      ) {
        throw planNotCanceled()
      }
      // A checkout may still be open, see billing/webhook.ts.
      await tx.insert(deletedOrganization).values({ id: orgId })
    }
    const files = await tx
      .select({ key: file.storageKey })
      .from(file)
      .where(eq(file.organizationId, orgId))
    await forgetEmails(tx, eq(emailMessage.organizationId, orgId))
    await forgetInvitations(tx, orgId)
    await forgetWebhooks(tx, eq(webhookEndpoint.organizationId, orgId))
    await tx.delete(organization).where(eq(organization.id, orgId))
    await deleteFiles(tx, [
      ...files.map((row) => row.key),
      ...(org?.logoKey ? [org.logoKey] : []),
    ])
  })
}
