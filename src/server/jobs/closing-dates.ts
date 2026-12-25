import type { PgBoss } from 'pg-boss'
import { closeExpiredJobs } from '#/server/db/jobs.ts'

const QUEUE = 'closing-dates'

export async function registerClosingDates(boss: PgBoss): Promise<void> {
  await boss.createQueue(QUEUE)
  await boss.work(QUEUE, closeExpiredJobs)
  await boss.schedule(QUEUE, '* * * * *')
}
