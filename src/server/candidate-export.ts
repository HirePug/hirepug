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
import { zip } from '#/server/zip.ts'

/** Everything about a candidate: a JSON file and their files, as a zip. It has
 * all reviews. The timeline says so for those that were hidden from the viewer. */
export async function exportCandidate(viewer: Viewer, candidateId: string) {
  const person = await findCandidate(viewer, candidateId)
  if (!person) return undefined

  const files: { name: string; content: Uint8Array }[] = []
  /** Adds a file to a folder. Returns its path, or null if there is no such
   * file or the storage has lost it. */
  async function addFile(folder: string, id: string | null, name: string) {
    const file = id && (await findFileForUser(viewer.userId, id))
    const content = file && (await getStorageDriver().get(file.storageKey))
    if (!content) return null
    const number = files.filter((row) => row.name.startsWith(folder)).length + 1
    // Candidates choose the names, which must stay inside the folder.
    const path = `${folder}/${number} ${name.replace(/[\\/:*?"<>|\p{Cc}]/gu, '_')}`
    files.push({ name: path, content })
    return path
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
      list.push({ name, file: await addFile('attachments', fileId, name) })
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
    const resumeFile =
      resume && (await addFile('resumes', resume.id, resume.name))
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
      resume: resume && { name: resume.name, file: resumeFile },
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
      talentPool: person.pool && {
        addedAt: person.pool.addedAt,
        addedBy: person.pool.addedBy,
      },
    },
    applications,
    emailsWithoutApplication,
  }
  const download = zip([
    {
      name: 'candidate.json',
      content: Buffer.from(JSON.stringify(data, null, 2)),
    },
    ...files,
  ])
  // Last, so that nothing is recorded when something above fails.
  await recordDownload(viewer, hidden)
  return download
}
