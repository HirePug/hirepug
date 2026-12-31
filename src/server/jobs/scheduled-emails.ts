import type { JobWithMetadata, PgBoss } from 'pg-boss'
import { giveUpDueEmail, sendDueEmail } from '#/server/db/emails.ts'
import { SCHEDULED_QUEUE } from '#/server/jobs/email.ts'
import { logError } from '#/server/log-error.ts'

export async function registerScheduledEmails(boss: PgBoss): Promise<void> {
  await boss.work(
    SCHEDULED_QUEUE,
    // One by one, without the usual two seconds in between.
    { includeMetadata: true, batchSize: 1, burstWhenBatchFull: true },
    async (jobs: JobWithMetadata<{ recordId: string }>[]) => {
      for (const { data, retryCount, retryLimit } of jobs) {
        try {
          await sendDueEmail(data.recordId)
        } catch (error) {
          logError('[email] could not send a scheduled email:', error)
          if (retryCount >= retryLimit)
            await giveUpDueEmail(data.recordId).catch((reason: unknown) =>
              logError('[email] could not save that:', reason),
            )
          // Not the error itself: the queue keeps it, and that of a failed query
          // has the whole email in it.
          throw new Error('Could not send a scheduled email.')
        }
      }
    },
  )
}
