import { and, eq, isNull, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core'
import { fromDrizzle } from 'pg-boss'
import type { JobWithMetadata, PgBoss } from 'pg-boss'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { emailMessage, invitation } from '#/server/db/schema.ts'
import { getEmailDriver } from '#/server/drivers/email/index.ts'
import type { EmailMessage } from '#/server/drivers/email/index.ts'
import { logError } from '#/server/log-error.ts'
import { getBoss } from '#/server/runtime.ts'

const QUEUE = 'email'

export async function createEmailQueue(boss: PgBoss): Promise<void> {
  await boss.createQueue(QUEUE, {
    retryLimit: 5,
    // Waits 30 seconds, then doubles: about 15 minutes in total.
    retryDelay: 30,
    retryBackoff: true,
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
    messageId = await getEmailDriver().send(message, jobId)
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
        error: String(reason).slice(0, 500),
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
 * fails. These are not recorded, because they contain secret links.
 */
export async function sendEmail(message: EmailMessage): Promise<void> {
  await getBoss().send(QUEUE, message)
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
    delete from pgboss.job where name = ${QUEUE} and data->>'recordId' in (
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

/**
 * Records and queues an email. Both are part of the transaction, so nothing is
 * sent if it fails.
 */
export async function queueEmail(
  tx: Tx,
  record: Pick<
    typeof emailMessage.$inferInsert,
    | 'organizationId'
    | 'applicationId'
    | 'interviewId'
    | 'noteId'
    | 'sentBy'
    | 'sendAs'
    | 'toCandidate'
    | 'body'
  >,
  message: EmailMessage,
): Promise<void> {
  const { to, subject, messageId } = message
  const [row] = await tx
    .insert(emailMessage)
    .values({ ...record, to, subject, messageId })
    .returning({ id: emailMessage.id })
  const data: EmailMessage = { ...message, recordId: row!.id }
  await getBoss().send(QUEUE, data, { db: fromDrizzle(tx, sql) })
}
