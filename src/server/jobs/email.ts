import { and, eq, isNull, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core'
import { fromDrizzle } from 'pg-boss'
import type { JobWithMetadata, PgBoss } from 'pg-boss'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { loadFiles } from '#/server/db/files.ts'
import {
  emailAttachment,
  emailMessage,
  invitation,
} from '#/server/db/schema.ts'
import { getEmailDriver } from '#/server/drivers/email/index.ts'
import type { EmailMessage } from '#/server/drivers/email/index.ts'
import { logError } from '#/server/log-error.ts'
import { getBoss } from '#/server/runtime.ts'

const QUEUE = 'email'
/** Has only the id of an email that waits for its time. */
export const SCHEDULED_QUEUE = 'scheduled-email'
/** Gets a copy of each job of that queue that failed for the last time, also when
 * its worker was killed and could not say so. */
export const GIVEN_UP_QUEUE = 'scheduled-email-given-up'
const YEAR = 365 * 24 * 60 * 60

export async function createEmailQueue(boss: PgBoss): Promise<void> {
  const retries = {
    retryLimit: 5,
    // Waits 30 seconds, then doubles: about 15 minutes in total.
    retryDelay: 30,
    retryBackoff: true,
  }
  await boss.createQueue(QUEUE, retries)
  const scheduled = {
    ...retries,
    // Counted from its time, or a longer stop of the worker would lose it.
    retentionSeconds: YEAR,
    // When a worker is killed, another one tries again after this. The job only
    // changes the database, so it never needs that long.
    expireInSeconds: 60,
  }
  await boss.createQueue(GIVEN_UP_QUEUE, scheduled)
  await boss.createQueue(SCHEDULED_QUEUE)
  // Also a queue that is there already, which `createQueue` leaves as it is.
  await boss.updateQueue(SCHEDULED_QUEUE, {
    ...scheduled,
    deadLetter: GIVEN_UP_QUEUE,
  })
}

export async function registerEmailWorker(boss: PgBoss): Promise<void> {
  await boss.work(
    QUEUE,
    // One by one, without the usual two seconds in between.
    { includeMetadata: true, batchSize: 1, burstWhenBatchFull: true },
    async (jobs: JobWithMetadata<EmailMessage>[]) => {
      for (const job of jobs) {
        await deliver(job.id, job.data, job.retryCount >= job.retryLimit)
      }
    },
  )
}

/** Sends one email and keeps its record up to date. */
export async function deliver(
  jobId: string,
  message: EmailMessage,
  lastAttempt: boolean,
): Promise<void> {
  const { recordId } = message
  const update = (values: PgUpdateSetSource<typeof emailMessage>) =>
    getDb()
      .update(emailMessage)
      .set(values)
      .where(eq(emailMessage.id, recordId!))

  if (recordId) {
    const [record] = await getDb()
      .select({ status: emailMessage.status })
      .from(emailMessage)
      .where(eq(emailMessage.id, recordId))
    // Sent by an earlier attempt, replaced by a newer email, or deleted
    // together with the candidate.
    if (record?.status !== 'queued') return
  }
  let messageId: string | undefined
  try {
    const files = message.fileIds && (await loadFiles(message.fileIds))
    messageId = await getEmailDriver().send(
      files ? { ...message, files } : message,
      jobId,
    )
  } catch (error) {
    // The code only: mail servers put addresses in the message.
    const { code, message: reason } = error as NodeJS.ErrnoException
    console.error(`[email] could not send (${code ?? 'unknown error'})`)
    if (recordId) {
      await update({
        // Unless it was replaced in the meantime.
        status: lastAttempt
          ? sql`case ${emailMessage.status} when 'queued' then 'failed' else ${emailMessage.status} end`
          : undefined,
        // Empty when a mail server has several addresses, and none answers.
        error: String(reason || code).slice(0, 500),
      })
    }
    throw error
  }
  if (recordId) {
    // Failing now would send the email again.
    await update({
      // Unless the provider said in the meantime that it did not arrive.
      status: sql`case ${emailMessage.status} when 'failed' then 'failed' else 'sent' end`,
      error: null,
      messageId,
    }).catch((error: unknown) =>
      logError('[email] sent, but could not save that:', error),
    )
  }
}

/**
 * Queues an email about an account. The worker sends it and retries if that
 * fails. These are not recorded, because they contain secret links. With `tx`,
 * nothing is sent if that fails.
 */
export async function sendEmail(message: EmailMessage, tx?: Tx): Promise<void> {
  await getBoss().send(QUEUE, message, tx && { db: fromDrizzle(tx, sql) })
}

/**
 * Deletes the texts of emails from the queue, which keeps them for a week after
 * sending. Call this before deleting the records in `email_message`.
 */
export async function forgetEmails(
  tx: Tx,
  records: SQL | undefined,
): Promise<void> {
  await tx.execute(sql`
    delete from pgboss.job
    where name in (${QUEUE}, ${SCHEDULED_QUEUE}) and data->>'recordId' in (
      select ${emailMessage.id}::text from ${emailMessage} where ${records}
    )`)
}

/**
 * The same for daily emails of an organization, which name several candidates.
 * Those that are still waiting are sent first.
 */
export async function forgetSentDailyEmails(
  tx: Tx,
  orgId: string,
): Promise<void> {
  await tx.execute(sql`
    delete from pgboss.job where name = ${QUEUE}
      and state in ('completed', 'cancelled', 'failed')
      and data->>'recordId' in (
        select ${emailMessage.id}::text from ${emailMessage}
        where ${and(
          eq(emailMessage.organizationId, orgId),
          isNull(emailMessage.applicationId),
        )}
      )`)
}

/** The same for invitations to an organization, which have no record. */
export async function forgetInvitations(tx: Tx, orgId: string): Promise<void> {
  await tx.execute(sql`
    delete from pgboss.job using ${invitation}
    where name = ${QUEUE} and ${eq(invitation.organizationId, orgId)}
      and data->>'text' like '%/invite/' || ${invitation.id} || '%'`)
}

/** Whether the queue still has an attempt to send a scheduled email at its time.
 * One that was moved has a job for each time, and that for a later one does not
 * count. A retry always does: the queue moves its start. */
export async function hasAttemptLeft(
  tx: Tx,
  recordId: string,
): Promise<boolean> {
  const { rows } = await tx.execute(sql`
    select from pgboss.job where name = ${SCHEDULED_QUEUE}
      and data->>'recordId' = ${recordId}
      and (state in ('retry', 'active') or state = 'created' and start_after <= (
        select ${emailMessage.scheduledFor} from ${emailMessage}
        where ${eq(emailMessage.id, recordId)}
      ))
    limit 1`)
  return rows.length > 0
}

type EmailRecord = typeof emailMessage.$inferInsert

/** The files of an email, in their order. */
type Files = { id: string; name: string }[]

async function addFiles(
  tx: Tx,
  organizationId: string,
  emailMessageId: string,
  files: Files,
) {
  if (files.length === 0) return
  await tx.insert(emailAttachment).values(
    files.map(({ id, name }, position) => ({
      organizationId,
      emailMessageId,
      fileId: id,
      name,
      position,
    })),
  )
}

/**
 * Records and queues an email. Both are part of the transaction, so nothing is
 * sent if it fails.
 */
export async function queueEmail(
  tx: Tx,
  record: Pick<
    EmailRecord,
    | 'id'
    | 'organizationId'
    | 'applicationId'
    | 'interviewId'
    | 'noteId'
    | 'sentBy'
    | 'sendAs'
    | 'automaticStageId'
    | 'toCandidate'
    | 'body'
    | 'scheduledFor'
  >,
  message: EmailMessage,
  files: Files = [],
): Promise<void> {
  const { to, subject, messageId } = message
  const [row] = await tx
    .insert(emailMessage)
    .values({ ...record, to, subject, messageId })
    .returning({ id: emailMessage.id })
  await addFiles(tx, record.organizationId, row!.id, files)
  const data: EmailMessage = {
    ...message,
    recordId: row!.id,
    ...(files.length > 0 && { fileIds: files.map(({ id }) => id) }),
  }
  await getBoss().send(QUEUE, data, { db: fromDrizzle(tx, sql) })
}

/** Records an email that does not go. */
export async function recordUnsentEmail(
  tx: Tx,
  record: EmailRecord & Required<Pick<EmailRecord, 'unsentReason'>>,
  files: Files,
): Promise<void> {
  const [row] = await tx
    .insert(emailMessage)
    .values({ ...record, status: 'not_sent' })
    .returning({ id: emailMessage.id })
  await addFiles(tx, record.organizationId, row!.id, files)
}

/** Records an email that waits for its time. An earlier job for the same email
 * then finds that it is not due, or already gone. */
export async function scheduleEmail(
  tx: Tx,
  record: EmailRecord,
  at: Date,
  files: Files,
): Promise<void> {
  const [row] = await tx
    .insert(emailMessage)
    .values({ ...record, status: 'scheduled', scheduledFor: at })
    .returning({ id: emailMessage.id })
  await addFiles(tx, record.organizationId, row!.id, files)
  await getBoss().send(
    SCHEDULED_QUEUE,
    { recordId: row!.id },
    { startAfter: at, db: fromDrizzle(tx, sql) },
  )
}
