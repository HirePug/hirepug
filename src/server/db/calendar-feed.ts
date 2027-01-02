import { createHash, randomBytes } from 'node:crypto'
import { and, asc, eq, gte, inArray, or, sql } from 'drizzle-orm'
import { isLink } from '#/lib/interviews.ts'
import type { FeedEvent } from '#/server/calendar.ts'
import { getDb } from '#/server/db/client.ts'
import { applicationUrl } from '#/server/db/emails.ts'
import { memberSeesCandidates } from '#/server/db/job-access.ts'
import { memberMayOpen } from '#/server/db/organizations.ts'
import {
  application,
  calendarFeed,
  candidate,
  interview,
  interviewInterviewer,
  job,
  member,
  organization,
  user,
} from '#/server/db/schema.ts'
import { getEnv } from '#/server/env.ts'

// The link that shows someone's interviews in their own calendar. Calendars do
// not sign in: whoever has the link can read them.

const hash = (token: string) => createHash('sha256').update(token).digest('hex')

/** A new link, with what the database keeps of it. */
function newLink() {
  const token = randomBytes(16).toString('hex')
  const createdAt = new Date()
  return {
    link: { url: `${getEnv().APP_URL}/api/calendar/${token}.ics`, createdAt },
    row: { tokenHash: hash(token), createdAt },
  }
}

/** Whether someone has a link, and since when. The link itself is not stored. */
export async function findCalendarLink(userId: string) {
  const [row] = await getDb()
    .select({ createdAt: calendarFeed.createdAt })
    .from(calendarFeed)
    .where(eq(calendarFeed.userId, userId))
  return row ?? null
}

/** Fails when there is a link already, which may be in use. */
export async function createCalendarLink(userId: string) {
  const { link, row } = newLink()
  const created = await getDb()
    .insert(calendarFeed)
    .values({ userId, ...row })
    .onConflictDoNothing({ target: calendarFeed.userId })
    .returning({ userId: calendarFeed.userId })
  if (created.length === 0) {
    throw new Error(
      'You already have a calendar link. Reset it to get a new one.',
    )
  }
  return link
}

/** The old link stops working. */
export async function resetCalendarLink(userId: string) {
  const { link, row } = newLink()
  await getDb()
    .insert(calendarFeed)
    .values({ userId, ...row })
    .onConflictDoUpdate({ target: calendarFeed.userId, set: row })
  return link
}

/** The interviews of the person whose link has this token, in all the
 * organizations that they may open. Undefined when no link has it. */
export async function listFeedEvents(
  token: string,
): Promise<FeedEvent[] | undefined> {
  const [feed] = await getDb()
    .select({ userId: calendarFeed.userId })
    .from(calendarFeed)
    .where(eq(calendarFeed.tokenHash, hash(token)))
  if (!feed) return undefined
  const rows = await getDb()
    .select({
      uid: interview.id,
      changedAt: interview.updatedAt,
      startsAt: interview.startsAt,
      durationMinutes: interview.durationMinutes,
      locationOrLink: interview.locationOrLink,
      applicationId: application.id,
      candidate: candidate.fullName,
      job: job.title,
    })
    .from(interviewInterviewer)
    .innerJoin(interview, eq(interview.id, interviewInterviewer.interviewId))
    .innerJoin(application, eq(application.id, interview.applicationId))
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .innerJoin(job, eq(job.id, application.jobId))
    // Only organizations they are in now.
    .innerJoin(
      member,
      and(
        eq(member.organizationId, job.organizationId),
        eq(member.userId, interviewInterviewer.userId),
      ),
    )
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(interviewInterviewer.userId, feed.userId),
        memberMayOpen(),
        memberSeesCandidates(job.id),
        or(
          eq(interview.status, 'completed'),
          and(
            eq(interview.status, 'scheduled'),
            // Not for people who were rejected or withdrew.
            inArray(application.status, ['active', 'hired']),
          ),
        ),
        // Keeps the file small.
        gte(interview.startsAt, sql`now() - interval '90 days'`),
      ),
    )
    .orderBy(asc(interview.startsAt), asc(interview.id))
  return rows.map(({ applicationId, locationOrLink, ...row }) => ({
    ...row,
    // As in the invitation that interviewers get by email.
    summary: `Interview: ${row.candidate}, ${row.job}`,
    description: applicationUrl(applicationId),
    // Other text can be a candidate's phone number or home address.
    location: isLink(locationOrLink) ? locationOrLink : '',
  }))
}
