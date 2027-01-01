import type { Job, PgBoss } from 'pg-boss'
import { giveUpDueEmail, sendDueEmail } from '#/server/db/emails.ts'
import { GIVEN_UP_QUEUE, SCHEDULED_QUEUE } from '#/server/jobs/email.ts'
import { logError } from '#/server/log-error.ts'

/** Does something with the email of each job in a queue. */
const register = (
  boss: PgBoss,
  queue: string,
  work: (emailId: string) => Promise<void>,
  failed: string,
) =>
  boss.work(
    queue,
    // One by one, without the usual two seconds in between.
    { batchSize: 1, burstWhenBatchFull: true },
    async (jobs: Job<{ recordId: string }>[]) => {
      for (const { data } of jobs) {
        try {
          await work(data.recordId)
        } catch (error) {
          logError(`[email] ${failed}`, error)
          // Not the error itself: the queue keeps it, and that of a failed query
          // has the whole email in it.
          throw new Error(failed)
        }
      }
    },
  )

export async function registerScheduledEmails(boss: PgBoss): Promise<void> {
  await register(
    boss,
    SCHEDULED_QUEUE,
    sendDueEmail,
    'Could not send a scheduled email.',
  )
  await register(
    boss,
    GIVEN_UP_QUEUE,
    giveUpDueEmail,
    'Could not give up a scheduled email.',
  )
}
