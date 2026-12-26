import { setResponseStatus } from '@tanstack/react-start/server'
import { careersUrl } from '#/server/careers-url.ts'
import { createApplication } from '#/server/db/applications.ts'
import type { NewApplication } from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import { emailCandidates, emailTeam } from '#/server/db/emails.ts'
import { listJobTeam } from '#/server/db/job-access.ts'
import type { job, organization } from '#/server/db/schema.ts'
import { getStorageDriver } from '#/server/drivers/storage/index.ts'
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

/** Saves an application with its resume. Returns its id. */
export async function saveApplication(
  orgId: string,
  jobId: string,
  { resume, ...input }: Input,
): Promise<string> {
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
  const id = await saveApplication(org.id, appliedTo.id, input)
  try {
    await notify(org, appliedTo, { ...input, id })
  } catch (error) {
    // The application is saved. Failing now would make the candidate retry.
    logError('[email] could not queue application emails:', error)
  }
}

async function notify(
  org: Organization,
  appliedTo: Job,
  application: { id: string; fullName: string },
) {
  const { title } = appliedTo
  const team = await listJobTeam(org.id, appliedTo.id)
  await getDb().transaction(async (tx) => {
    // This goes to whatever address the visitor entered. Of their own words it
    // contains only the first name, see `firstName`.
    await emailCandidates(
      tx,
      org.id,
      [application.id],
      'application_received',
      {
        action: {
          label: 'View the job',
          url: careersUrl(org.slug, appliedTo.slug ?? appliedTo.id),
        },
        footer: 'If you did not apply for this job, you can ignore this email.',
      },
    )
    await emailTeam(
      tx,
      org.id,
      application.id,
      team.filter((person) => person.applicationEmails === 'immediate'),
      {
        subject: `New application for ${title}`,
        body: `${application.fullName} applied for ${title}.`,
      },
    )
  })
}
