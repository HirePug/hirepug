import type { JobWithMetadata, PgBoss } from 'pg-boss'
import {
  MAX_RESUME_BYTES,
  fileExtension,
  resumeTypes,
} from '#/lib/application.ts'
import { getDb } from '#/server/db/client.ts'
import {
  areFilesStored,
  cleanFileName,
  findReceiver,
  markNotDelivered,
  ownAddresses,
  storeReceivedEmail,
} from '#/server/db/inbound.ts'
import type { Attachment } from '#/server/db/inbound.ts'
import {
  WebhookSignatureError,
  getInboundDriver,
} from '#/server/drivers/inbound/index.ts'
import type {
  ReceivedAttachment,
  ReceivedEmail,
} from '#/server/drivers/inbound/index.ts'
import { getStorageDriver } from '#/server/drivers/storage/index.ts'
import { getEnv } from '#/server/env.ts'
import { deleteFiles } from '#/server/jobs/files.ts'
import { logError } from '#/server/log-error.ts'
import { checkResume } from '#/server/resume-type.ts'
import { getBoss } from '#/server/runtime.ts'

const QUEUE = 'receive-email'
/** Of one email. The page names the first of these limits. */
const MAX_SAVED = 20
const MAX_LISTED = 100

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
    { includeMetadata: true, batchSize: 1, burstWhenBatchFull: true },
    async (jobs: JobWithMetadata<{ emailId: string }>[]) => {
      for (const { id, data, retryCount, retryLimit } of jobs) {
        await receiveEmail(data.emailId, retryCount >= retryLimit)
        // The queue keeps finished jobs for a week, also when the candidate is
        // deleted, and this id still leads to the email at the provider.
        await boss.deleteJob(QUEUE, id)
      }
    },
  )
}

/** Deletes files that belong to no email, later if it does not work now. */
async function discard(keys: string[]) {
  for (const key of keys) {
    await getStorageDriver()
      .delete(key)
      .catch(() => getDb().transaction((tx) => deleteFiles(tx, [key])))
      .catch(() => console.error(`[storage] could not delete ${key}`))
  }
}

/** Whether to keep the files of an email that could not be stored: the database
 * can have it, when only its answer was lost. */
async function mustKeep(email: ReceivedEmail, keys: string[]) {
  if (keys.length === 0) return false
  try {
    return await areFilesStored(email, keys)
  } catch (error) {
    logError(
      `[inbound] these files stay, and may belong to no email: ${keys.join(', ')}:`,
      error,
    )
    return true
  }
}

/** Saves an attachment by the rules for resumes. Undefined if they refuse it. */
async function saveFile(
  emailId: string,
  { id, name, type, size }: ReceivedAttachment,
): Promise<Attachment['saved']> {
  if (!(fileExtension(name) in resumeTypes) || size > MAX_RESUME_BYTES) return
  const content = await getInboundDriver().fetchFile(emailId, id)
  if (!content) return
  const detected = checkResume(
    // Emails add parameters to the type, and write it in any case.
    { name, type: type.split(';')[0]!.trim().toLowerCase() },
    content,
  )
  if (!detected) return
  // Not with the company in it: the email can still go to another one.
  const storageKey = `attachments/${crypto.randomUUID()}.${detected.extension}`
  try {
    await getStorageDriver().put(storageKey, content)
  } catch (error) {
    // It may be there in part.
    await discard([storageKey])
    throw error
  }
  return {
    storageKey,
    mimeType: detected.mimeType,
    sizeBytes: content.byteLength,
  }
}

/** Gets an email from the provider and stores it with its files. The last
 * attempt leaves out the files that fail, rather than losing the text. */
async function receive(emailId: string, lastAttempt: boolean) {
  const email = await getInboundDriver().fetchEmail(emailId)
  if (!(await findReceiver(email))) return
  const attachments: Attachment[] = []
  const keys: string[] = []
  let keep = false
  try {
    for (const attachment of email.attachments.slice(0, MAX_LISTED)) {
      const name = cleanFileName(attachment.name)
      let saved: Attachment['saved']
      let notFetched = false
      if (keys.length < MAX_SAVED) {
        try {
          saved = await saveFile(emailId, { ...attachment, name })
        } catch (error) {
          if (!lastAttempt) throw error
          logError('[inbound] could not save a file:', error)
          notFetched = true
        }
      }
      if (saved) keys.push(saved.storageKey)
      attachments.push({ name, saved, notFetched })
    }
    try {
      keep = await storeReceivedEmail(email, attachments)
    } catch (error) {
      keep = await mustKeep(email, keys)
      throw error
    }
  } finally {
    if (!keep) await discard(keys)
  }
}

export async function receiveEmail(
  emailId: string,
  lastAttempt = false,
): Promise<void> {
  try {
    await receive(emailId, lastAttempt)
  } catch (error) {
    logError('[inbound] could not receive an email:', error)
    // Not the error itself: the queue keeps it, and that of a failed query has
    // the whole email in it.
    throw new Error('Could not receive an email.')
  }
}

/** Handles one event from the provider. */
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
  if (event?.type === 'undelivered') {
    try {
      await markNotDelivered(event.recordId)
    } catch (error) {
      logError('[inbound] could not mark an email as not delivered:', error)
      return new Response('Not saved', { status: 503 })
    }
    return new Response('Saved')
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
