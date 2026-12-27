import type { Job, PgBoss } from 'pg-boss'
import { ownAddresses, storeReceivedEmail } from '#/server/db/inbound.ts'
import {
  WebhookSignatureError,
  getInboundDriver,
} from '#/server/drivers/inbound/index.ts'
import { getEnv } from '#/server/env.ts'
import { logError } from '#/server/log-error.ts'
import { getBoss } from '#/server/runtime.ts'

const QUEUE = 'receive-email'

export async function createInboundQueue(boss: PgBoss): Promise<void> {
  await boss.createQueue(QUEUE, {
    // Waits a minute, then doubles: about 17 hours in total.
    retryLimit: 10,
    retryDelay: 60,
    retryBackoff: true,
  })
}

export async function registerInboundWorker(boss: PgBoss): Promise<void> {
  if (!getEnv().INBOUND_DOMAIN) return
  await boss.work(
    QUEUE,
    // One by one, without the usual two seconds in between.
    { batchSize: 1, burstWhenBatchFull: true },
    async (jobs: Job<{ emailId: string }>[]) => {
      for (const { id, data } of jobs) {
        await receiveEmail(data.emailId)
        // The queue keeps finished jobs for a week, also when the candidate is
        // deleted, and this id still leads to the email at the provider.
        await boss.deleteJob(QUEUE, id)
      }
    },
  )
}

/** Gets an email from the provider and stores it. */
export async function receiveEmail(emailId: string): Promise<void> {
  try {
    await storeReceivedEmail(await getInboundDriver().fetchEmail(emailId))
  } catch (error) {
    logError('[inbound] could not receive an email:', error)
    // Not the error itself: the queue keeps it, and that of a failed query has
    // the whole email in it.
    throw new Error('Could not receive an email.')
  }
}

/** Handles one delivery from the provider that receives emails. */
export async function handleInboundWebhook(body: string, headers: Headers) {
  if (!getEnv().INBOUND_DOMAIN)
    return new Response('Not found', { status: 404 })
  let event
  try {
    event = getInboundDriver().parseWebhook(body, headers)
  } catch (error) {
    if (error instanceof WebhookSignatureError) {
      return new Response('Wrong signature', { status: 401 })
    }
    // A body that is not an event the provider documents.
    return new Response('Unreadable event', { status: 400 })
  }
  // 200 for what HirePug ignores, so the provider does not send it again. The
  // same account can receive emails for other domains.
  if (!event || ownAddresses(event.recipients).length === 0) {
    return new Response('Ignored')
  }
  try {
    await getBoss().send(QUEUE, { emailId: event.emailId })
  } catch (error) {
    logError('[inbound] could not queue an email:', error)
    return new Response('Not queued', { status: 503 })
  }
  return new Response('Queued')
}
