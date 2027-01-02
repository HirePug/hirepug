import { and, eq, ne, sql } from 'drizzle-orm'
import { whenText } from '#/lib/interviews.ts'
import type { RsvpAnswer } from '#/lib/interviews.ts'
import { isNotOver } from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { emailTeam } from '#/server/db/emails.ts'
import { holdApplication } from '#/server/db/inbound.ts'
import { listJobTeam } from '#/server/db/job-access.ts'
import { addNotifications, whoWants } from '#/server/db/notifications.ts'
import {
  activity,
  application,
  candidate,
  interview,
  job,
  organization,
} from '#/server/db/schema.ts'

// What a candidate answers to the invitation to an interview. They are not signed
// in: the id of the interview comes from a link that only they have, see
// server/rsvp-link.ts. What is returned here is for the server, not for them.

/** For queries with `interview`: whether its links still work. */
const isOpen = (interviewId: string) =>
  and(
    eq(interview.id, interviewId),
    eq(interview.status, 'scheduled'),
    isNotOver,
  )

/** An interview as it is now. Undefined when its links do not work any more, also
 * while the candidate is in Recently deleted. */
export async function findInvitation(
  interviewId: string,
  db: Tx | ReturnType<typeof getDb> = getDb(),
) {
  const [row] = await db
    .select({
      applicationId: interview.applicationId,
      startsAt: interview.startsAt,
      timeZone: interview.timeZone,
      durationMinutes: interview.durationMinutes,
      answer: interview.candidateRsvp,
      candidate: candidate.fullName,
      jobId: job.id,
      jobTitle: job.title,
      organization,
    })
    .from(interview)
    .innerJoin(application, eq(application.id, interview.applicationId))
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .innerJoin(job, eq(job.id, application.jobId))
    .innerJoin(organization, eq(organization.id, interview.organizationId))
    .where(isOpen(interviewId))
  return row
}

/**
 * Saves an answer for the time that the candidate saw, and tells whoever added
 * the interview. Saves nothing when it has another time by now, or has this answer
 * already. Returns the interview as it is then, or undefined when its links do not
 * work any more.
 */
export const saveRsvp = (
  interviewId: string,
  answer: RsvpAnswer,
  startsAt: Date,
) =>
  getDb().transaction(async (tx) => {
    const before = await findInvitation(interviewId, tx)
    if (!before) return undefined
    const { applicationId, candidate: name, jobId, jobTitle } = before
    const { id: organizationId } = before.organization
    // In the same order as `saveInterview`. A deletion now waits, or was first.
    if (!(await holdApplication(tx, eq(application.id, applicationId))))
      return undefined
    const [saved] = await tx
      .update(interview)
      .set({ candidateRsvp: answer, candidateRsvpAt: new Date() })
      .where(
        and(
          isOpen(interviewId),
          eq(interview.startsAt, startsAt),
          ne(interview.candidateRsvp, answer),
        ),
      )
      .returning({
        timeZone: interview.timeZone,
        createdBy: interview.createdBy,
      })
    if (saved) {
      const type = `interview_${answer}` as const
      await tx.insert(activity).values({
        organizationId,
        applicationId,
        type,
        data: { startsAt: startsAt.toISOString() },
        // Not when `tx` began: another answer may have been saved since then.
        createdAt: sql`clock_timestamp()`,
      })
      // Nobody, when they have left or cannot see the application any more.
      const organizer = (await listJobTeam(organizationId, jobId, tx)).filter(
        ({ id }) => id === saved.createdBy,
      )
      await emailTeam(
        tx,
        organizationId,
        applicationId,
        await whoWants(tx, organizationId, organizer, 'rsvpEmails'),
        {
          subject: `${name} ${answer} the interview for ${jobTitle}`,
          body: `When: ${whenText(startsAt, saved.timeZone)}`,
        },
      )
      await addNotifications(tx, organizer, {
        organizationId,
        applicationId,
        type,
      })
    }
    return findInvitation(interviewId, tx)
  })
