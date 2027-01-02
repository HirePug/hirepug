import { PgBoss } from 'pg-boss'
import { getEnv } from '#/server/env.ts'
import { registerClosingDates } from '#/server/jobs/closing-dates.ts'
import { registerCustomDomains } from '#/server/jobs/custom-domains.ts'
import { createEmailQueue, registerEmailWorker } from '#/server/jobs/email.ts'
import { registerDailyEmails } from '#/server/jobs/daily-emails.ts'
import { createFileQueue, registerFileWorker } from '#/server/jobs/files.ts'
import { registerHeartbeat } from '#/server/jobs/heartbeat.ts'
import {
  createInboundQueue,
  registerInboundWorker,
} from '#/server/jobs/inbound.ts'
import { registerRetention } from '#/server/jobs/retention.ts'
import { registerScheduledEmails } from '#/server/jobs/scheduled-emails.ts'
import {
  createWebhookQueue,
  registerWebhookWorker,
} from '#/server/jobs/webhooks.ts'
import { runtime } from '#/server/runtime.ts'

export async function startBoss(): Promise<void> {
  const { CUSTOM_DOMAINS_ENABLED, DATABASE_URL, WORKER_MODE } = getEnv()
  const worker = WORKER_MODE !== 'off'

  const boss = new PgBoss({
    connectionString: DATABASE_URL,
    // All webhook workers look for a job at the same moment, and would keep ten
    // connections open. Each query is short, so they can wait for each other.
    max: 5,
    supervise: worker,
    schedule: worker,
    // How often finished jobs are deleted, once they are old enough for it. They
    // can name candidates.
    maintenanceIntervalSeconds: 60 * 60,
  })
  boss.on('error', (error) => console.error('[worker]', error.message))

  // In development, Nitro runs startup again after an edit without closing the
  // previous run, which would leave a worker with outdated code taking jobs.
  const previous = runtime.boss
  runtime.boss = boss
  await previous?.stop()
  await boss.start()
  await createEmailQueue(boss)
  await createFileQueue(boss)
  await createInboundQueue(boss)
  await createWebhookQueue(boss)

  if (worker) {
    await registerHeartbeat(boss)
    await registerEmailWorker(boss)
    await registerScheduledEmails(boss)
    await registerDailyEmails(boss)
    await registerFileWorker(boss)
    await registerInboundWorker(boss)
    await registerWebhookWorker(boss)
    await registerRetention(boss)
    await registerClosingDates(boss)
    if (CUSTOM_DOMAINS_ENABLED) await registerCustomDomains(boss)
    runtime.workerRunning = true
  }
  console.log(`[worker] mode: ${WORKER_MODE}`)
}

export async function stopBoss(): Promise<void> {
  runtime.workerRunning = false
  await runtime.boss?.stop({ timeout: 8000 })
}
