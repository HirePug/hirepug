import type { PgBoss } from 'pg-boss'
import {
  CHECK_HOUR,
  checkAllCustomDomains,
} from '#/server/db/custom-domains.ts'

const QUEUE = 'custom-domains'

export async function registerCustomDomains(boss: PgBoss): Promise<void> {
  await boss.createQueue(QUEUE)
  await boss.work(QUEUE, checkAllCustomDomains)
  await boss.schedule(QUEUE, `0 ${CHECK_HOUR} * * *`)
}
