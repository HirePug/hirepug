import { arrival, ratings } from '#/lib/application.ts'
import type { Rating } from '#/lib/application.ts'
import {
  findApplication,
  findCandidate,
  findFileForUser,
} from '#/server/db/applications.ts'
import { listInterviews } from '#/server/db/feedback.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import { getStorageDriver } from '#/server/drivers/storage/index.ts'
import { zip } from '#/server/zip.ts'

/** Everything about a candidate: a JSON file and their resumes, as a zip. */
export async function exportCandidate(viewer: Viewer, candidateId: string) {
  const person = await findCandidate(viewer, candidateId)
  if (!person) return undefined
  const { fullName, email, phone, location, linkedinUrl, websiteUrl } = person

  const resumes: { name: string; content: Uint8Array }[] = []
  const applications = []
  for (const { id, stage } of person.applications) {
    const found = await findApplication(viewer, id)
    if (!found) continue
    const { resume } = found
    // Stays null if the storage has lost the file.
    let resumeFile: string | null = null
    if (resume) {
      const file = await findFileForUser(viewer.userId, resume.id)
      const content = file && (await getStorageDriver().get(file.storageKey))
      if (content) {
        // Candidates choose the names, which must stay inside the folder.
        const name = resume.name.replace(/[\\/:*?"<>|\p{Cc}]/gu, '_')
        resumeFile = `resumes/${resumes.length + 1} ${name}`
        resumes.push({ name: resumeFile, content })
      }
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
      evaluations: found.evaluations.map(({ author, rating, comment }) => ({
        author,
        rating: ratings[rating as Rating],
        comment,
      })),
      interviews: (await listInterviews(viewer, id)).map(
        ({ id: _, invited: __, interviewers, ...interview }) => ({
          ...interview,
          interviewers: interviewers.map(({ name }) => name),
        }),
      ),
      emails: found.emails.map(
        ({ id: _, applicationId: __, isUnread: ___, status, ...message }) => ({
          ...message,
          // Left out for a received email, which has none.
          status: message.direction === 'out' ? status : undefined,
        }),
      ),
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
  const data = {
    exportedAt: new Date(),
    candidate: {
      fullName,
      email,
      phone,
      location,
      linkedinUrl,
      websiteUrl,
      addedAt: person.createdAt,
    },
    applications,
  }
  return zip([
    {
      name: 'candidate.json',
      content: Buffer.from(JSON.stringify(data, null, 2)),
    },
    ...resumes,
  ])
}
