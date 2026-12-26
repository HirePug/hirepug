import { PgBoss } from 'pg-boss'

/** Creates the tables of the job queue, which deleting people also empties. */
export async function createQueueTables() {
  const boss = new PgBoss(process.env.DATABASE_URL!)
  await boss.start()
  await boss.stop()
}
