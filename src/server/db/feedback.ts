import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm'
import type { z } from 'zod'
import type { ActivityData, evaluationSchema } from '#/lib/application.ts'
import { findMentions } from '#/lib/email-templates.ts'
import { fromZonedTime } from '#/lib/interviews.ts'
import type { InterviewInput } from '#/lib/interviews.ts'
import { renderCalendar } from '#/server/calendar.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import {
  applicationUrl,
  emailCandidates,
  emailTeam,
} from '#/server/db/emails.ts'
import { isMember } from '#/server/db/organizations.ts'
import {
  activity,
  application,
  candidate,
  emailMessage,
  evaluation,
  interview,
  interviewInterviewer,
  job,
  member,
  note,
  organization,
  user,
} from '#/server/db/schema.ts'

// Data access for what the team adds to an application: notes, evaluations and
// interviews. As everywhere, `orgId` and `userId` come from the caller's
// verified membership.

async function checkApplication(tx: Tx, orgId: string, applicationId: string) {
  const [row] = await tx
    .select({ id: application.id })
    .from(application)
    .where(
      and(
        eq(application.id, applicationId),
        eq(application.organizationId, orgId),
      ),
    )
  if (!row) throw new Error('This application does not exist.')
}

const record = (
  tx: Tx,
  organizationId: string,
  actorId: string,
  applicationId: string,
  type: (typeof activity.$inferInsert)['type'],
  data: ActivityData = {},
) =>
  tx
    .insert(activity)
    .values({ organizationId, actorId, applicationId, type, data })

export function addNote(
  orgId: string,
  userId: string,
  applicationId: string,
  body: string,
) {
  return getDb().transaction(async (tx) => {
    await checkApplication(tx, orgId, applicationId)
    await tx
      .insert(note)
      .values({ organizationId: orgId, authorId: userId, applicationId, body })
    await record(tx, orgId, userId, applicationId, 'note_added')
    await emailMentions(tx, orgId, userId, applicationId, body, '')
  })
}

/** Emails teammates that a note mentions and its earlier version did not. */
async function emailMentions(
  tx: Tx,
  orgId: string,
  authorId: string,
  applicationId: string,
  body: string,
  before: string,
) {
  if (!body.includes('@')) return
  const team = await tx
    .select({ id: user.id, name: user.name, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.organizationId, orgId))
  const known = findMentions(before, team)
  const people = findMentions(body, team).filter(
    (person) => person.id !== authorId && !known.includes(person),
  )
  if (people.length === 0) return
  const [about] = await tx
    .select({ candidate: candidate.fullName })
    .from(application)
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .where(eq(application.id, applicationId))
  const author = team.find((person) => person.id === authorId)?.name
  await emailTeam(tx, orgId, applicationId, people, {
    subject: `${author} mentioned you in a note about ${about!.candidate}`,
    body,
    sentBy: authorId,
  })
}

const isOwnNote = (orgId: string, userId: string, noteId: string) =>
  and(
    eq(note.id, noteId),
    eq(note.organizationId, orgId),
    eq(note.authorId, userId),
  )

export function updateNote(
  orgId: string,
  userId: string,
  noteId: string,
  body: string,
) {
  return getDb().transaction(async (tx) => {
    const [before] = await tx
      .select({ applicationId: note.applicationId, body: note.body })
      .from(note)
      .where(isOwnNote(orgId, userId, noteId))
      .for('update')
    if (!before) throw new Error('You can only edit your own notes.')
    await tx.update(note).set({ body }).where(eq(note.id, noteId))
    const { applicationId } = before
    await emailMentions(tx, orgId, userId, applicationId, body, before.body)
  })
}

export async function deleteNote(
  orgId: string,
  userId: string,
  noteId: string,
) {
  const rows = await getDb()
    .delete(note)
    .where(isOwnNote(orgId, userId, noteId))
    .returning({ id: note.id })
  if (rows.length === 0) throw new Error('You can only delete your own notes.')
}

/** Saves this user's one evaluation of an application. */
export function saveEvaluation(
  orgId: string,
  userId: string,
  applicationId: string,
  input: z.output<typeof evaluationSchema>,
) {
  return getDb().transaction(async (tx) => {
    await checkApplication(tx, orgId, applicationId)
    await tx
      .insert(evaluation)
      .values({
        ...input,
        organizationId: orgId,
        authorId: userId,
        applicationId,
      })
      .onConflictDoUpdate({
        target: [evaluation.applicationId, evaluation.authorId],
        set: { ...input, updatedAt: new Date() },
      })
    await record(tx, orgId, userId, applicationId, 'evaluated')
  })
}

export function listInterviews(orgId: string, applicationId: string) {
  return getDb()
    .select({
      id: interview.id,
      startsAt: interview.startsAt,
      durationMinutes: interview.durationMinutes,
      timeZone: interview.timeZone,
      locationOrLink: interview.locationOrLink,
      notes: interview.notes,
      status: interview.status,
      invited: sql<boolean>`${interview.invitesSent} > 0`,
      interviewers: sql<{ id: string; name: string }[]>`
        coalesce(
          json_agg(json_build_object('id', ${user.id}, 'name', ${user.name}) order by ${user.name})
            filter (where ${user.id} is not null),
          '[]'
        )`,
    })
    .from(interview)
    .leftJoin(
      interviewInterviewer,
      eq(interviewInterviewer.interviewId, interview.id),
    )
    .leftJoin(user, eq(user.id, interviewInterviewer.userId))
    .where(
      and(
        eq(interview.organizationId, orgId),
        eq(interview.applicationId, applicationId),
      ),
    )
    .groupBy(interview.id)
    .orderBy(desc(interview.startsAt))
}

/** The interviews that a user still has to hold. */
export function listUpcomingInterviews(orgId: string, userId: string) {
  return getDb()
    .select({
      id: interview.id,
      applicationId: interview.applicationId,
      startsAt: interview.startsAt,
      durationMinutes: interview.durationMinutes,
      locationOrLink: interview.locationOrLink,
      candidateId: candidate.id,
      candidate: candidate.fullName,
      job: job.title,
    })
    .from(interview)
    .innerJoin(
      interviewInterviewer,
      eq(interviewInterviewer.interviewId, interview.id),
    )
    .innerJoin(application, eq(application.id, interview.applicationId))
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .innerJoin(job, eq(job.id, application.jobId))
    .where(
      and(
        eq(interview.organizationId, orgId),
        eq(interviewInterviewer.userId, userId),
        eq(interview.status, 'scheduled'),
        // Not for people who were rejected or withdrew.
        inArray(application.status, ['active', 'hired']),
        // Until it ends, so the meeting link stays at hand.
        gt(
          sql`${interview.startsAt} + make_interval(mins => ${interview.durationMinutes})`,
          sql`now()`,
        ),
      ),
    )
    .orderBy(asc(interview.startsAt))
}

/** Updates an interview, or adds one when there is no id. */
export function saveInterview(
  orgId: string,
  userId: string,
  applicationId: string,
  interviewId: string | undefined,
  {
    interviewerIds,
    sendEmail,
    date,
    time,
    ...input
  }: InterviewInput & {
    interviewerIds: string[]
    /** Invites the candidate and the interviewers, or tells them what changed. */
    sendEmail: boolean
  },
) {
  return getDb().transaction(async (tx) => {
    await checkApplication(tx, orgId, applicationId)
    const team = await tx
      .select({ userId: member.userId })
      .from(member)
      .where(
        and(
          eq(member.organizationId, orgId),
          inArray(member.userId, interviewerIds),
        ),
      )
    if (team.length === 0 || team.length !== new Set(interviewerIds).size) {
      throw new Error('Choose interviewers from your team.')
    }

    const startsAt = fromZonedTime(date, time, input.timeZone)
    const values = { ...input, startsAt }
    const [saved] = interviewId
      ? await tx
          .update(interview)
          .set(values)
          .where(isScheduled(orgId, applicationId, interviewId))
          .returning({ id: interview.id })
      : await tx
          .insert(interview)
          .values({
            ...values,
            applicationId,
            organizationId: orgId,
            createdBy: userId,
          })
          .returning({ id: interview.id })
    if (!saved) throw new Error('This interview is no longer scheduled.')

    const before = await tx
      .delete(interviewInterviewer)
      .where(eq(interviewInterviewer.interviewId, saved.id))
      .returning({ userId: interviewInterviewer.userId })
    await tx.insert(interviewInterviewer).values(
      team.map((row) => ({
        ...row,
        interviewId: saved.id,
        organizationId: orgId,
      })),
    )
    await record(
      tx,
      orgId,
      userId,
      applicationId,
      interviewId ? 'interview_changed' : 'interview_scheduled',
      { startsAt: startsAt.toISOString() },
    )
    if (sendEmail) {
      const previousIds = before.map((row) => row.userId)
      await emailInterview(tx, userId, saved.id, 'REQUEST', previousIds)
    }
  })
}

/**
 * Sends a calendar invitation to the candidate and the interviewers, or takes
 * it back. Interviewers who are no longer part of it get a cancellation.
 */
async function emailInterview(
  tx: Tx,
  senderId: string,
  interviewId: string,
  method: 'REQUEST' | 'CANCEL',
  /** The interviewers before this change. */
  previousIds: string[] = [],
) {
  const [sent] = await tx
    .update(interview)
    .set({ invitesSent: sql`${interview.invitesSent} + 1` })
    .where(eq(interview.id, interviewId))
    .returning()
  const { organizationId: orgId, applicationId, startsAt, timeZone } = sent!
  const { durationMinutes, locationOrLink, notes, invitesSent } = sent!
  // Everyone who took part before has an invitation already.
  const changed = invitesSent > 1
  const [about] = await tx
    .select({
      candidate: candidate.fullName,
      job: job.title,
      company: organization.name,
    })
    .from(application)
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .innerJoin(job, eq(job.id, application.jobId))
    .innerJoin(organization, eq(organization.id, application.organizationId))
    .where(eq(application.id, applicationId))
  const { candidate: name, job: title, company } = about!
  // One that is still waiting, perhaps after a failed attempt, must not arrive
  // after this one.
  await tx
    .update(emailMessage)
    .set({ status: 'replaced' })
    .where(
      and(
        eq(emailMessage.applicationId, applicationId),
        eq(emailMessage.interviewId, interviewId),
        eq(emailMessage.status, 'queued'),
      ),
    )
  const interviewers = await tx
    .select({ id: user.id, name: user.name, email: user.email })
    .from(interviewInterviewer)
    .innerJoin(user, eq(user.id, interviewInterviewer.userId))
    // People who left the team get nothing about candidates.
    .innerJoin(member, isMember(orgId, interviewInterviewer.userId))
    .where(eq(interviewInterviewer.interviewId, interviewId))

  const details = [
    `When: ${startsAt.toLocaleString('en-GB', {
      dateStyle: 'full',
      timeStyle: 'short',
      timeZone,
    })} (${timeZone.replaceAll('_', ' ')})`,
    `Length: ${durationMinutes} minutes`,
    locationOrLink && `Where: ${locationOrLink}`,
  ]
    .filter(Boolean)
    .join('\n')
  const attach =
    (as: 'REQUEST' | 'CANCEL', summary: string, description: string) =>
    (attendee: { name: string; email: string }) => ({
      method: as,
      content: renderCalendar({
        method: as,
        uid: interviewId,
        sequence: invitesSent - 1,
        startsAt,
        durationMinutes,
        summary,
        description,
        location: locationOrLink,
        organizerName: company,
        attendee,
      }),
    })

  await emailCandidates(
    tx,
    orgId,
    [applicationId],
    method === 'REQUEST'
      ? 'interview'
      : {
          subject: 'Canceled: interview for [job title] at [company]',
          body: 'Hi [first name],\n\nThis interview will not take place:',
        },
    {
      senderId,
      prefix: method === 'REQUEST' && changed ? 'Changed: ' : '',
      details,
      interviewId,
      // Without the notes, which are for the team.
      attach: attach(method, `Interview: ${title} at ${company}`, ''),
    },
  )

  const tellTeam = (
    people: { name: string; email: string }[],
    as: 'REQUEST' | 'CANCEL',
    prefix = as === 'CANCEL' ? 'Canceled: ' : '',
  ) =>
    emailTeam(
      tx,
      orgId,
      applicationId,
      people,
      {
        subject: `${prefix}Interview with ${name} for ${title}`,
        body: [details, notes].filter(Boolean).join('\n\n'),
        sentBy: senderId,
        interviewId,
      },
      attach(
        as,
        `Interview: ${name}, ${title}`,
        [applicationUrl(applicationId), notes].filter(Boolean).join('\n\n'),
      ),
    )
  if (method === 'CANCEL') return tellTeam(interviewers, 'CANCEL')
  const knows = (person: { id: string }) =>
    changed && previousIds.includes(person.id)
  await tellTeam(interviewers.filter(knows), 'REQUEST', 'Changed: ')
  await tellTeam(
    interviewers.filter((person) => !knows(person)),
    'REQUEST',
  )
  const removedIds = previousIds.filter(
    (id) => !interviewers.some((person) => person.id === id),
  )
  if (changed && removedIds.length > 0) {
    const removed = await tx
      .select({ name: user.name, email: user.email })
      .from(user)
      .innerJoin(member, isMember(orgId, user.id))
      .where(inArray(user.id, removedIds))
    await tellTeam(removed, 'CANCEL')
  }
}

const isScheduled = (
  orgId: string,
  applicationId: string,
  interviewId: string,
) =>
  and(
    eq(interview.id, interviewId),
    eq(interview.applicationId, applicationId),
    eq(interview.organizationId, orgId),
    eq(interview.status, 'scheduled'),
  )

export function closeInterview(
  orgId: string,
  userId: string,
  applicationId: string,
  interviewId: string,
  status: 'completed' | 'canceled',
) {
  return getDb().transaction(async (tx) => {
    const [row] = await tx
      .update(interview)
      .set({ status })
      .where(isScheduled(orgId, applicationId, interviewId))
      .returning({
        startsAt: interview.startsAt,
        invitesSent: interview.invitesSent,
      })
    if (!row) throw new Error('This interview is no longer scheduled.')
    await record(tx, orgId, userId, applicationId, `interview_${status}`, {
      startsAt: row.startsAt.toISOString(),
    })
    if (status === 'canceled' && row.invitesSent > 0) {
      await emailInterview(tx, userId, interviewId, 'CANCEL')
    }
  })
}
