import { setResponseStatus } from '@tanstack/react-start/server'
import { createApplication } from '#/server/db/applications.ts'
import type { NewApplication } from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import { careersUrl } from '#/server/db/custom-domains.ts'
import {
  emailCandidates,
  emailTeam,
  findConfirmation,
} from '#/server/db/emails.ts'
import { listApplicationRecipients } from '#/server/db/job-access.ts'
import { addNotifications } from '#/server/db/notifications.ts'
import { allowVisitorEmail } from '#/server/db/rate-limit.ts'
import type { job, organization } from '#/server/db/schema.ts'
import { getEmailDriver } from '#/server/drivers/email/index.ts'
import { getStorageDriver } from '#/server/drivers/storage/index.ts'
import { renderEmail } from '#/server/email-layout.ts'
import { logError } from '#/server/log-error.ts'
import { checkResume } from '#/server/resume-type.ts'

type Organization = Pick<
  typeof organization.$inferSelect,
  'id' | 'name' | 'slug'
>
type Job = Pick<typeof job.$inferSelect, 'id' | 'title' | 'slug'>

type Upload = {
  name: string
  content: Buffer
  type: { extension: string; mimeType: string }
}
type Input = Omit<NewApplication, 'resume'> & { resume: Upload | null }

/** Reads an uploaded resume. Fails if the content is not a document. */
export async function readResume(file: File | null): Promise<Upload | null> {
  if (!file) return null
  const content = Buffer.from(await file.arrayBuffer())
  const type = checkResume(file, content)
  if (!type) {
    setResponseStatus(400)
    throw new Error(
      'This resume is not a valid PDF, DOC or DOCX file. Choose another file.',
    )
  }
  return { name: file.name, content, type }
}

/** Saves an application with its resume. Returns what `createApplication` does. */
export async function saveApplication(
  orgId: string,
  jobId: string,
  { resume, ...input }: Input,
) {
  const storage = getStorageDriver()
  const storageKey = `${orgId}/resumes/${crypto.randomUUID()}.${resume?.type.extension}`
  if (resume) await storage.put(storageKey, resume.content)
  try {
    return await createApplication(orgId, jobId, {
      ...input,
      resume: resume && {
        storageKey,
        originalName: resume.name.slice(-200),
        mimeType: resume.type.mimeType,
        sizeBytes: resume.content.byteLength,
      },
    })
  } catch (error) {
    if (resume) {
      await storage
        .delete(storageKey)
        .catch(() => console.error(`[storage] could not delete ${storageKey}`))
    }
    throw error
  }
}

/** Saves what a visitor sent, then tells them and the team. */
export async function receiveApplication(
  org: Organization,
  appliedTo: Job,
  input: Input,
): Promise<void> {
  const { id } = await saveApplication(org.id, appliedTo.id, input)
  try {
    await notify(org, appliedTo, { ...input, id })
  } catch (error) {
    // The application is saved. Failing now would make the candidate retry.
    logError('[application] could not tell the team:', error)
  }
}

async function notify(
  org: Organization,
  appliedTo: Job,
  application: { id: string; fullName: string },
) {
  const { title } = appliedTo
  const recipients = await listApplicationRecipients(org.id, appliedTo.id)
  const jobsUrl = await careersUrl(org.slug)
  await getDb().transaction(async (tx) => {
    if (await allowVisitorEmail(tx, org.id)) {
      // This goes to whatever address the visitor entered. Of their own words it
      // contains only their name, without links: see `firstName` and
      // `safeFullName`.
      await emailCandidates(
        tx,
        org.id,
        [application.id],
        (await findConfirmation(tx, org.id, appliedTo.id)) ??
          'application_received',
        {
          // Nobody on the team wrote it, and it has a limit of its own.
          dailyLimit: 'does not count',
          action: {
            label: 'View the job',
            url: `${jobsUrl}/${appliedTo.slug ?? appliedTo.id}`,
          },
          footer:
            'If you did not apply for this job, you can ignore this email.',
        },
      )
    }
    await emailTeam(
      tx,
      org.id,
      application.id,
      recipients.filter(({ emails }) => emails === 'immediate'),
      {
        subject: `New application for ${title}`,
        body: `${application.fullName} applied for ${title}.`,
      },
    )
    await addNotifications(tx, recipients, {
      organizationId: org.id,
      applicationId: application.id,
      type: 'application',
    })
  })
}

/**
 * Emails someone the link to a job, for applying later. Returns whether that
 * worked. Not through the queue, which would keep the address for a week.
 */
export async function sendJobLink(
  org: Organization,
  { id, title, slug }: Job,
  to: string,
): Promise<boolean> {
  // This goes to whatever address the visitor entered, so it contains nothing
  // else that they sent.
  const what = `${title} at ${org.name}`
  const message = {
    to,
    subject: `Your link to apply: ${what}`.replace(/\s+/g, ' '),
    ...renderEmail({
      body: `Here is the link to ${what}. You can apply whenever you are ready, as long as the job is open.`,
      action: {
        label: 'View the job',
        url: `${await careersUrl(org.slug)}/${slug ?? id}`,
      },
      footer:
        'You receive this because someone entered your address on the page of this job. If that was not you, you can ignore this email.',
    }),
  }
  try {
    await getEmailDriver().send(message, crypto.randomUUID())
    return true
  } catch (error) {
    // The code only: mail servers put addresses in the message.
    const { code } = error as NodeJS.ErrnoException
    console.error(`[email] could not send (${code ?? 'unknown error'})`)
    return false
  }
}
