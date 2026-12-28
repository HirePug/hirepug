import type { Job, PgBoss } from 'pg-boss'
import { sendDueEmail } from '#/server/db/emails.ts'
import { SCHEDULED_QUEUE } from '#/server/jobs/email.ts'

export async function registerScheduledEmails(boss: PgBoss): Promise<void> {
  await boss.work(
    SCHEDULED_QUEUE,
    // One by one, without the usual two seconds in between.
    { batchSize: 1, burstWhenBatchFull: true },
    async (jobs: Job<{ recordId: string }>[]) => {
      for (const { data } of jobs) await sendDueEmail(data.recordId)
    },
  )
}
