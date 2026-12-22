import type { PgBoss } from 'pg-boss'

const QUEUE = 'heartbeat'

export async function registerHeartbeat(boss: PgBoss): Promise<void> {
  await boss.createQueue(QUEUE)
  await boss.work(QUEUE, async () => {
    console.log('[worker] heartbeat')
  })
  await boss.schedule(QUEUE, '*/5 * * * *')
  await boss.send(QUEUE)
}
