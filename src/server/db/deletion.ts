import { and, asc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { noLongerListed } from '#/lib/application.ts'
import { photosOf } from '#/lib/page-sections.ts'
import { addAuditEntry } from '#/server/db/audit.ts'
import {
  cancelSubscriptions,
  findUnconfirmed,
  getBilling,
} from '#/server/db/billing.ts'
import { isAboutThem, isToReview } from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import { deleteUnusedFiles } from '#/server/db/files.ts'
import { findOrganization } from '#/server/db/organizations.ts'
import { listSections } from '#/server/db/page-sections.ts'
import {
  activity,
  application,
  candidate,
  deletedOrganization,
  emailAttachment,
  emailMessage,
  file,
  job,
  organization,
  subscription,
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

// Deleting candidates and organizations for good. Most tables follow by
// themselves (`on delete cascade`). Files, queued emails and webhook deliveries do
// not, so those are handled here. As everywhere, `orgId` never comes from client input.

const BATCH = 500

/**
 * Locks candidates and their applications. Waits for teammates who are changing
 * them or writing to them, so call it before looking for what to delete.
 */
async function lockCandidates(tx: Tx, condition: ReturnType<typeof and>) {
  const rows = await tx
    .select({ id: candidate.id })
    .from(candidate)
    .where(condition)
    // Always in the same order, so two deletions cannot block each other.
    .orderBy(asc(candidate.id))
    .limit(BATCH)
    .for('update')
  const ids = rows.map((row) => row.id)
  await tx
    .select({ id: application.id })
    .from(application)
    .where(inArray(application.candidateId, ids))
    .orderBy(asc(application.id))
    .for('update')
  return ids
}

/** Deletes candidates that `lockCandidates` returned. */
async function deleteLocked(tx: Tx, orgId: string, ids: string[]) {
  const isTheirs = inArray(application.candidateId, ids)
  const isEmailOfTheirs = or(
    inArray(
      emailMessage.applicationId,
      tx.select({ id: application.id }).from(application).where(isTheirs),
    ),
    inArray(emailMessage.candidateId, ids),
  )
  await forgetEmails(tx, isEmailOfTheirs)
  await forgetSentDailyEmails(tx, orgId)
  await forgetCandidates(tx, ids)
  // Before the candidates, whose rows lead to the files.
  const resumes = await tx
    .select({ id: application.resumeFileId })
    .from(application)
    .where(isTheirs)
  const fileIds = await findEmailFiles(tx, isEmailOfTheirs)
  await tx.delete(candidate).where(inArray(candidate.id, ids))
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

export function deleteCandidate(
  orgId: string,
  actorId: string,
  candidateId: string,
) {
  return getDb().transaction(async (tx) => {
    const found = await lockCandidates(
      tx,
      and(eq(candidate.id, candidateId), eq(candidate.organizationId, orgId)),
    )
    if (found.length === 0) throw new Error('This candidate does not exist.')
    await deleteLocked(tx, orgId, [candidateId])
    await addAuditEntry(tx, orgId, actorId, 'candidate_deleted')
  })
}

/** Deletes the sample job and its candidates, with all that the team added to
 * them. Does nothing when they are gone already. Not in the audit log: these are
 * nobody's personal data. */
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
      and(eq(candidate.organizationId, orgId), eq(candidate.isSample, true)),
    )
    await deleteLocked(tx, orgId, ids)
    // What is left is of people who are in a real job by now.
    await forgetEmails(
      tx,
      inArray(
        emailMessage.applicationId,
        tx
          .select({ id: application.id })
          .from(application)
          .where(eq(application.jobId, sample.id)),
      ),
    )
    const sections = await listSections(orgId, sample.id, tx)
    await tx.delete(job).where(eq(job.id, sample.id))
    await deleteUnusedFiles(tx, sections.flatMap(photosOf))
  })
}

/** When the last of a candidate's applications was closed. */
const closedAt = (orgId: string) => sql`(
  select max(greatest(${application.appliedAt}, (
    select max(${activity.createdAt}) from ${activity}
    where ${activity.applicationId} = ${application.id} and (
      ${activity.type} in ('rejected', 'withdrawn')
      or ${activity.data}->'to'->>'kind' = 'hired'
    )
  )))
  from ${application}
  where ${application.candidateId} = ${candidate.id} and ${isAboutThem(orgId)}
)`

/**
 * Candidates without active applications, the last of which was closed at least
 * `days` ago, or will have been in `ahead` days. Being added to the talent pool
 * after that starts the days again.
 */
const isExpired = (orgId: string, days: number, ahead = 0) =>
  and(
    eq(candidate.organizationId, orgId),
    sql`not exists (
      select from ${application}
      where ${application.candidateId} = ${candidate.id}
        and ${application.status} = 'active' and ${isAboutThem(orgId)}
    )`,
    // Leaves out a moment that is empty.
    sql`greatest(${closedAt(orgId)}, ${candidate.pooledAt}) <= now() - make_interval(days => ${days - ahead})`,
  )

/** How many candidates a limit would delete within the next `ahead` days. */
export const countExpiring = (orgId: string, days: number, ahead: number) =>
  getDb().$count(candidate, isExpired(orgId, days, ahead))

export function setRetention(
  orgId: string,
  actorId: string,
  days: number | null,
) {
  return getDb().transaction(async (tx) => {
    const [before] = await tx
      .select({ days: organization.candidateRetentionDays })
      .from(organization)
      .where(eq(organization.id, orgId))
      .for('no key update')
    if (!before || before.days === days) return
    await tx
      .update(organization)
      .set({ candidateRetentionDays: days })
      .where(eq(organization.id, orgId))
    await addAuditEntry(tx, orgId, actorId, 'retention_changed', {
      from: before.days,
      to: days,
    })
  })
}

/** Runs every night, for all organizations with a time limit. */
export async function deleteExpiredCandidates(): Promise<void> {
  const organizations = await getDb()
    .select({ id: organization.id })
    .from(organization)
    .where(isNotNull(organization.candidateRetentionDays))
  for (const { id } of organizations) {
    try {
      while ((await deleteExpiredBatch(id)) === BATCH);
    } catch (error) {
      // The others still get their turn. This one is caught up tomorrow.
      logError('[retention] could not delete candidates:', error)
    }
  }
}

const deleteExpiredBatch = (orgId: string) =>
  getDb().transaction(async (tx) => {
    const [setting] = await tx
      .select({ days: organization.candidateRetentionDays })
      .from(organization)
      .where(eq(organization.id, orgId))
      // Someone who turns the limit off now waits until this is done.
      .for('share')
    if (!setting?.days) return 0
    const expired = isExpired(orgId, setting.days)
    const locked = await lockCandidates(tx, expired)
    // Look again: a teammate may have undone a rejection just now.
    const rows = await tx
      .select({ id: candidate.id })
      .from(candidate)
      .where(and(expired, inArray(candidate.id, locked)))
    if (rows.length === 0) return 0
    await deleteLocked(
      tx,
      orgId,
      rows.map((row) => row.id),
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
