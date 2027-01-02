import { setTimeout } from 'node:timers/promises'
import { arrival, verdicts } from '#/lib/application.ts'
import {
  findApplication,
  findCandidate,
  findFileForUser,
  listEmailsToReview,
} from '#/server/db/applications.ts'
import { listInterviews } from '#/server/db/feedback.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import { findReviews, recordDownload } from '#/server/db/reviews.ts'
import { getStorageDriver } from '#/server/drivers/storage/index.ts'
import { logError } from '#/server/log-error.ts'
import { zip } from '#/server/zip.ts'

/** A file in the JSON, with its path in the zip. */
type ListedFile = { name: string; file: string | null }

/** Everything about a candidate: their files and a JSON file, as a zip that is
 * made while it is read. It has all reviews. The timeline says so for those that
 * were hidden from the viewer. */
export async function exportCandidate(viewer: Viewer, candidateId: string) {
  const person = await findCandidate(viewer, candidateId)
  if (!person) return undefined

  const files: {
    folder: string
    id: string
    storageKey: string
    listed: ListedFile
  }[] = []
  /** Adds a file to a folder. It gets its path when it is read. */
  async function addFile(folder: string, id: string | null, name: string) {
    const listed: ListedFile = { name, file: null }
    const file = id && (await findFileForUser(viewer.userId, id))
    if (file) files.push({ folder, id, storageKey: file.storageKey, listed })
    return listed
  }
  /** An email with its files, without what says nothing about it. */
  async function exportEmail({
    id: _,
    isUnread: __,
    status,
    attachments,
    ...message
  }: Omit<
    Awaited<ReturnType<typeof listEmailsToReview>>[number],
    'candidate'
  >) {
    const list = []
    for (const { name, fileId } of attachments)
      list.push(await addFile('attachments', fileId, name))
    return {
      ...message,
      status: message.direction === 'in' ? undefined : status,
      attachments: list,
    }
  }
  const applications = []
  const hidden = []
  for (const { id, stage } of person.applications) {
    const found = await findApplication(viewer, id, [], 'all')
    if (!found) continue
    const { resume } = found
    const emails = []
    for (const {
      applicationId: _,
      draft: __,
      scheduledFor,
      isAutomatic,
      unsentReason,
      ...message
    } of found.emails)
      emails.push({
        ...(await exportEmail(message)),
        scheduledFor: scheduledFor ?? undefined,
        automatic: isAutomatic || undefined,
        unsentReason: unsentReason ?? undefined,
      })
    const reviews = (await findReviews(viewer, id)).filter(
      ({ status }) => status === 'submitted',
    )
    for (const { isHidden, stageId } of reviews) {
      if (isHidden && stageId) hidden.push({ applicationId: id, stageId })
    }
    applications.push({
      job: found.job.title,
      stage,
      status: found.status,
      rejectedReason: found.rejectedReason,
      source: found.source,
      appliedAt: found.appliedAt,
      consentGivenAt: found.consentGivenAt,
      resume: resume && (await addFile('resumes', resume.id, resume.name)),
      coverLetter: found.coverLetter,
      answers: found.answers.map(({ question, value }) => ({
        question,
        value,
      })),
      notes: found.notes.map(({ author, body, isPrivate, createdAt }) => ({
        author,
        body,
        private: isPrivate,
        createdAt,
      })),
      reviews: reviews.map(
        ({
          stageName,
          author,
          verdict,
          ratings,
          takeaways,
          submittedAt,
          isEdited,
        }) => ({
          stage: stageName,
          author,
          verdict: verdict && verdicts[verdict],
          ratings,
          takeaways,
          submittedAt,
          edited: isEdited,
        }),
      ),
      interviews: (await listInterviews(viewer, id)).map(
        ({ id: _, invited: __, interviewers, ...interview }) => ({
          ...interview,
          interviewers: interviewers.map(({ name }) => name),
        }),
      ),
      emails,
      timeline: found.timeline.map(({ actor, type, data, createdAt }) => ({
        actor,
        type,
        ...data,
        ...(type === 'applied' && arrival(data)),
        from: data.from?.name,
        to: data.to?.name,
        createdAt,
      })),
    })
  }
  const emailsWithoutApplication = []
  for (const { candidate: _, ...message } of await listEmailsToReview(
    viewer,
    candidateId,
  ))
    emailsWithoutApplication.push(await exportEmail(message))
  const data = {
    exportedAt: new Date(),
    candidate: {
      fullName: person.fullName,
      email: person.email,
      phone: person.phone,
      pronouns: person.pronouns,
      birthDate: person.birthDate,
      location: person.location,
      address: person.address,
      linkedinUrl: person.linkedinUrl,
      githubUrl: person.githubUrl,
      xUrl: person.xUrl,
      websiteUrl: person.websiteUrl,
      tags: person.tags.map(({ name }) => name),
      addedAt: person.createdAt,
      agreedToBeKeptAt: person.retentionConsentAt,
      talentPool: person.pool && {
        addedAt: person.pool.addedAt,
        addedBy: person.pool.addedBy,
      },
    },
    applications,
    emailsWithoutApplication,
  }
  async function* readFiles() {
    for (const { folder, id, storageKey, listed } of files) {
      const content = await getStorageDriver().get(storageKey)
      if (!content) {
        // The organization can be deleted once the download has started.
        if (!(await findFileForUser(viewer.userId, id)))
          throw new Error('A file was deleted during the download.')
        continue
      }
      const number =
        files.filter((row) => row.folder === folder && row.listed.file).length +
        1
      // Candidates choose the names, which must stay inside the folder.
      listed.file = `${folder}/${number} ${listed.name.replace(/[\\/:*?"<>|\p{Cc}]/gu, '_')}`
      yield { name: listed.file, content }
    }
    // Last, because only now it is known which files the storage has lost.
    yield {
      name: 'candidate.json',
      content: Buffer.from(JSON.stringify(data, null, 2)),
    }
  }
  // Last, so that nothing is recorded when something above fails.
  await recordDownload(viewer, hidden)
  const parts = zip(readFiles())
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { done, value } = await parts
          .next()
          .catch(async (error: unknown) => {
            logError('[export]', error)
            // Lets the part before it leave. Otherwise Bun sometimes keeps the
            // connection open, and the browser waits a minute to say it failed.
            await setTimeout(100)
            // Not the error itself: the web server prints this one as it is.
            throw new Error('The export failed.')
          })
        if (done) controller.close()
        else controller.enqueue(value)
      },
    },
    // Nothing before it is asked for.
    { highWaterMark: 0 },
  )
}
