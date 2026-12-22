import type { PgBoss } from 'pg-boss'
import { sendDailyEmails } from '#/server/db/emails.ts'

const QUEUE = 'daily-emails'

export async function registerDailyEmails(boss: PgBoss): Promise<void> {
  await boss.createQueue(QUEUE)
  await boss.work(QUEUE, sendDailyEmails)
  await boss.schedule(QUEUE, '0 7 * * *')
}
