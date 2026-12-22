import type { PgBoss } from 'pg-boss'
import { deleteExpiredCandidates } from '#/server/db/deletion.ts'

const QUEUE = 'retention'

export async function registerRetention(boss: PgBoss): Promise<void> {
  await boss.createQueue(QUEUE)
  await boss.work(QUEUE, deleteExpiredCandidates)
  await boss.schedule(QUEUE, '0 3 * * *')
}
