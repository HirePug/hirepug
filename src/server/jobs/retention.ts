import type { PgBoss } from 'pg-boss'
import { deleteExpiredCandidates } from '#/server/db/deletion.ts'
import { deleteLeftoverFiles } from '#/server/db/files.ts'

const QUEUE = 'retention'

export async function registerRetention(boss: PgBoss): Promise<void> {
  await boss.createQueue(QUEUE)
  await boss.work(QUEUE, async () => {
    await deleteExpiredCandidates()
    await deleteLeftoverFiles()
  })
  await boss.schedule(QUEUE, '0 3 * * *')
}
