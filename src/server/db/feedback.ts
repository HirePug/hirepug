import { isDeepStrictEqual } from 'node:util'
import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  inArray,
  lt,
  ne,
  not,
  notInArray,
  or,
  sql,
} from 'drizzle-orm'
import type { Column } from 'drizzle-orm'
import { noteChanged } from '#/lib/application.ts'
import type { ActivityData } from '#/lib/application.ts'
import { findMentions } from '#/lib/email-templates.ts'
import {
  addDays,
  candidateInvited,
  fromZonedTime,
  interviewChanged,
  placeInEmail,
  toZonedTime,
  whenText,
} from '#/lib/interviews.ts'
import type { InterviewVersion } from '#/lib/interviews.ts'
import { startOfDay } from '#/lib/schedule.ts'
import type { EventPlace, EventView } from '#/lib/schedule.ts'
import { renderCalendar } from '#/server/calendar.ts'
import { isNotOver } from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import {
  NotPreviewed,
  applicationUrl,
  emailCandidates,
  emailTeam,
} from '#/server/db/emails.ts'
import { holdApplication } from '#/server/db/inbound.ts'
import {
  checkApplication,
  hasRight,
  listJobTeam,
  seesApplication,
} from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import { addNotifications, whoWants } from '#/server/db/notifications.ts'
import {
  activity,
  application,
  candidate,
  emailMessage,
  interview,
  interviewInterviewer,
  job,
  note,
  organization,
  user,
} from '#/server/db/schema.ts'
import { rsvpActions } from '#/server/rsvp-link.ts'

// Data access for what the team adds to an application: notes and interviews, with
// reviews in db/reviews.ts. As everywhere, the viewer comes from the caller's
// verified membership.

export const record = (
  tx: Tx,
  viewer: Viewer,
  applicationId: string,
  type: (typeof activity.$inferInsert)['type'],
  data: ActivityData = {},
) =>
  tx.insert(activity).values({
    organizationId: viewer.orgId,
    actorId: viewer.userId,
    applicationId,
    type,
    data,
  })

export function addNote(
  viewer: Viewer,
  applicationId: string,
  body: string,
  isPrivate = false,
) {
  return getDb().transaction(async (tx) => {
    await checkApplication(tx, viewer, applicationId, 'seeCandidates')
    const [added] = await tx
      .insert(note)
      .values({
        organizationId: viewer.orgId,
        authorId: viewer.userId,
        applicationId,
        body,
        isPrivate,
      })
      .returning()
    // Or the timeline would tell everyone that there is a private one.
    if (!isPrivate) await record(tx, viewer, applicationId, 'note_added')
    await tellMentioned(tx, viewer, added!)
  })
}

type Note = typeof note.$inferSelect

/** Tells teammates who can see a note, that it mentions by name or in a group, as
 * far as they want to hear of it. Not those who could read the same mention
 * before, or were told about it, also when they had turned that off then. When
 * the note became private, stops the emails that still wait for people who can
 * no longer read it. */
async function tellMentioned(
  tx: Tx,
  viewer: Viewer,
  saved: Note,
  before: Pick<Note, 'body' | 'isPrivate'> = { body: '', isPrivate: false },
) {
  const { applicationId, body, emailedIds } = saved
  const becamePrivate = saved.isPrivate && !before.isPrivate
  // An email about an even older text can still be waiting.
  if (!becamePrivate && !body.includes('@') && !before.body.includes('@'))
    return
  const [about] = await tx
    .select({ candidate: candidate.fullName, jobId: application.jobId })
    .from(application)
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .where(eq(application.id, applicationId))
  const team = await listJobTeam(viewer.orgId, about!.jobId, tx)
  if (becamePrivate) {
    const readers = team.filter((person) => person.seesPrivateNotes)
    await tx
      .update(emailMessage)
      .set({ status: 'replaced' })
      .where(
        and(
          eq(emailMessage.noteId, saved.id),
          eq(emailMessage.status, 'queued'),
          notInArray(
            emailMessage.to,
            readers.map((person) => person.email),
          ),
        ),
      )
  }
  // Read again each time: an email that was being sent when it was stopped still
  // counts as sent.
  const latest = await tx
    .selectDistinctOn([emailMessage.to], {
      to: emailMessage.to,
      status: emailMessage.status,
    })
    .from(emailMessage)
    .where(eq(emailMessage.noteId, saved.id))
    .orderBy(emailMessage.to, desc(emailMessage.createdAt))
  const wasStopped = ({ email }: { email: string }) =>
    latest.some((row) => row.to === email && row.status === 'replaced')
  // Names are looked up in the whole team, or "@Ada" could become another Ada.
  const readersMentioned = (version: Pick<Note, 'body' | 'isPrivate'>) =>
    findMentions(version.body, team).filter(
      (person) => !version.isPrivate || person.seesPrivateNotes,
    )
  const known = readersMentioned(before)
  const isNew = (person: (typeof team)[number]) =>
    !(known.includes(person) || emailedIds.includes(person.id))
  const people = readersMentioned(saved).filter(
    (person) =>
      person.id !== viewer.userId &&
      // Also who can read it by now because of a new role.
      (wasStopped(person) || isNew(person)),
  )
  await tx
    .update(note)
    .set({
      emailedIds: findMentions(body, team)
        .filter(
          (person) => people.includes(person) || emailedIds.includes(person.id),
        )
        .map((person) => person.id),
    })
    .where(eq(note.id, saved.id))
  if (people.length === 0) return
  const author = team.find((person) => person.id === viewer.userId)?.name
  const byEmail = await whoWants(tx, viewer.orgId, people, 'mentionEmails')
  // Or a later edit would send it once they turn these on again.
  await tx
    .update(emailMessage)
    .set({ status: 'canceled' })
    .where(
      and(
        eq(emailMessage.noteId, saved.id),
        eq(emailMessage.status, 'replaced'),
        inArray(
          emailMessage.to,
          people.flatMap((person) =>
            byEmail.includes(person) ? [] : person.email,
          ),
        ),
      ),
    )
  await emailTeam(tx, viewer.orgId, applicationId, byEmail, {
    subject: `${author} mentioned you in a note about ${about!.candidate}`,
    body,
    sentBy: viewer.userId,
    noteId: saved.id,
  })
  // An email that was stopped goes out again. In HirePug nothing was stopped.
  await addNotifications(tx, people.filter(isNew), {
    organizationId: viewer.orgId,
    applicationId,
    type: 'mention',
    noteId: saved.id,
  })
}

const isOwnNote = (viewer: Viewer, noteId: string) =>
  and(
    eq(note.id, noteId),
    eq(note.organizationId, viewer.orgId),
    eq(note.authorId, viewer.userId),
    seesApplication(viewer, note.applicationId),
  )

export function updateNote(
  viewer: Viewer,
  noteId: string,
  body: string,
  /** Stays as it is when left out. */
  isPrivate?: boolean,
  /** The note as the form last showed it. Refused when it has changed since. */
  startedFrom?: Pick<Note, 'body' | 'isPrivate'>,
) {
  return getDb().transaction(async (tx) => {
    // Before the note, as when the company is deleted. Or the two could deadlock.
    await tx
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, viewer.orgId))
      .for('key share')
    const [before] = await tx
      .select({ body: note.body, isPrivate: note.isPrivate })
      .from(note)
      .where(isOwnNote(viewer, noteId))
      .for('update')
    if (!before) throw new Error('You can only edit your own notes.')
    const isStored = (version: { body: string; isPrivate?: boolean }) =>
      version.body === before.body && version.isPrivate === before.isPrivate
    // Not when it was saved already, and only the answer got lost.
    if (startedFrom && !isStored(startedFrom) && !isStored({ body, isPrivate }))
      throw new Error(noteChanged)
    const [saved] = await tx
      .update(note)
      .set({ body, isPrivate })
      .where(eq(note.id, noteId))
      .returning()
    await tellMentioned(tx, viewer, saved!, before)
  })
}

export async function deleteNote(viewer: Viewer, noteId: string) {
  const rows = await getDb()
    .delete(note)
    .where(isOwnNote(viewer, noteId))
    .returning({ id: note.id })
  if (rows.length === 0) throw new Error('You can only delete your own notes.')
}

/** The emails to the candidate about an interview: its id, or a column. */
const invitesCandidate = (interviewId: string | Column) =>
  and(
    eq(emailMessage.interviewId, interviewId),
    eq(emailMessage.toCandidate, true),
  )

export function listInterviews(viewer: Viewer, applicationId: string) {
  return getDb()
    .select({
      id: interview.id,
      startsAt: interview.startsAt,
      durationMinutes: interview.durationMinutes,
      timeZone: interview.timeZone,
      locationType: interview.locationType,
      locationOrLink: interview.locationOrLink,
      instructions: interview.instructions,
      includeCandidate: interview.includeCandidate,
      notes: interview.notes,
      status: interview.status,
      candidateRsvp: interview.candidateRsvp,
      candidateRsvpAt: interview.candidateRsvpAt,
      /** Whether anyone was. */
      invited: sql<boolean>`${interview.invitesSent} > 0`,
      candidateInvited: sql<boolean>`exists (select 1 from ${emailMessage} where ${invitesCandidate(interview.id)})`,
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
        eq(interview.organizationId, viewer.orgId),
        eq(interview.applicationId, applicationId),
        seesApplication(viewer, interview.applicationId),
      ),
    )
    .groupBy(interview.id)
    .orderBy(desc(interview.startsAt), asc(interview.id))
}

/** For queries with `application`. */
const isUpcoming = and(
  eq(interview.status, 'scheduled'),
  // Not for people who were rejected or withdrew.
  inArray(application.status, ['active', 'hired']),
  // So the meeting link stays at hand.
  isNotOver,
)

/** The interviews that a user still has to hold. */
export function listUpcomingInterviews(viewer: Viewer) {
  return getDb()
    .select({
      id: interview.id,
      applicationId: interview.applicationId,
      startsAt: interview.startsAt,
      durationMinutes: interview.durationMinutes,
      locationType: interview.locationType,
      locationOrLink: interview.locationOrLink,
      candidateId: candidate.id,
      candidate: candidate.fullName,
      job: job.title,
      canChange: sql<boolean>`${hasRight(viewer, 'workWithCandidates', job.id)}`,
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
        eq(interview.organizationId, viewer.orgId),
        eq(interviewInterviewer.userId, viewer.userId),
        hasRight(viewer, 'seeCandidates', job.id),
        isUpcoming,
      ),
    )
    .orderBy(asc(interview.startsAt), asc(interview.id))
}

/** How many interviews come at a time. */
export const EVENTS_STEP = 50

/** What the page "Events" shows: the first interviews, or those after a place in
 * the list. */
export async function listEvents(
  viewer: Viewer,
  { when, who, after }: EventView & { after?: EventPlace },
) {
  const isPast = when === 'past'
  const order = isPast ? desc : asc
  const rows = await getDb()
    .select({
      id: interview.id,
      applicationId: interview.applicationId,
      startsAt: interview.startsAt,
      durationMinutes: interview.durationMinutes,
      locationType: interview.locationType,
      locationOrLink: interview.locationOrLink,
      status: interview.status,
      includeCandidate: interview.includeCandidate,
      candidateRsvp: interview.candidateRsvp,
      candidateInvited: sql<boolean>`exists (select 1 from ${emailMessage} where ${invitesCandidate(interview.id)})`,
      interviewers: sql<string[]>`(
        select coalesce(json_agg(${user.name} order by ${user.name}), '[]')
        from ${interviewInterviewer}
        join ${user} on ${user.id} = ${interviewInterviewer.userId}
        where ${interviewInterviewer.interviewId} = ${interview.id}
      )`,
      candidateId: candidate.id,
      candidate: candidate.fullName,
      job: job.title,
    })
    .from(interview)
    .innerJoin(application, eq(application.id, interview.applicationId))
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .innerJoin(job, eq(job.id, application.jobId))
    .where(
      and(
        eq(interview.organizationId, viewer.orgId),
        hasRight(viewer, 'seeCandidates', job.id),
        who === 'mine'
          ? exists(
              getDb()
                .select({ id: interviewInterviewer.id })
                .from(interviewInterviewer)
                .where(
                  and(
                    eq(interviewInterviewer.interviewId, interview.id),
                    eq(interviewInterviewer.userId, viewer.userId),
                  ),
                ),
            )
          : undefined,
        isPast
          ? or(
              eq(interview.status, 'completed'),
              and(eq(interview.status, 'scheduled'), not(isNotOver)),
            )
          : isUpcoming,
        after &&
          sql`(${interview.startsAt}, ${interview.id}) ${sql.raw(isPast ? '<' : '>')} (${after.startsAt.toISOString()}::timestamptz, ${after.id}::uuid)`,
      ),
    )
    .orderBy(order(interview.startsAt), order(interview.id))
    .limit(EVENTS_STEP + 1)
  return {
    items: rows.slice(0, EVENTS_STEP),
    hasMore: rows.length > EVENTS_STEP,
  }
}

/**
 * What the team of an application's job has in a week, for whoever plans an
 * interview with them: everything in the company that takes some of their time.
 * Of a job that the viewer cannot see, only when it is, and who of this team is
 * there.
 */
export function listWeek(
  viewer: Viewer,
  {
    applicationId,
    interviewId,
    monday,
    timeZone,
  }: {
    applicationId: string
    /** The one that is being changed, which is left out. */
    interviewId?: string
    /** The first day, in this time zone. */
    monday: string
    timeZone: string
  },
) {
  return getDb().transaction(async (tx) => {
    const jobId = await checkApplication(
      tx,
      viewer,
      applicationId,
      'workWithCandidates',
    )
    const team = (await listJobTeam(viewer.orgId, jobId, tx)).map(
      ({ id }) => id,
    )
    const rows = await tx
      .select({
        startsAt: interview.startsAt,
        durationMinutes: interview.durationMinutes,
        interviewers: sql<{ id: string; name: string }[]>`(
          select json_agg(json_build_object('id', ${user.id}, 'name', ${user.name}) order by ${user.name})
          from ${interviewInterviewer}
          join ${user} on ${user.id} = ${interviewInterviewer.userId}
          where ${interviewInterviewer.interviewId} = ${interview.id}
        )`,
        isVisible: sql<boolean>`${hasRight(viewer, 'seeCandidates', job.id)}`,
        candidate: candidate.fullName,
        job: job.title,
      })
      .from(interview)
      .innerJoin(application, eq(application.id, interview.applicationId))
      .innerJoin(candidate, eq(candidate.id, application.candidateId))
      .innerJoin(job, eq(job.id, application.jobId))
      .where(
        and(
          eq(interview.organizationId, viewer.orgId),
          inArray(interview.status, ['scheduled', 'completed']),
          // Not for people who were rejected or withdrew.
          inArray(application.status, ['active', 'hired']),
          interviewId ? ne(interview.id, interviewId) : undefined,
          exists(
            tx
              .select({ id: interviewInterviewer.id })
              .from(interviewInterviewer)
              .where(
                and(
                  eq(interviewInterviewer.interviewId, interview.id),
                  inArray(interviewInterviewer.userId, team),
                ),
              ),
          ),
          lt(interview.startsAt, startOfDay(addDays(monday, 7), timeZone)),
          gt(
            sql`${interview.startsAt} + ${interview.durationMinutes} * interval '1 minute'`,
            startOfDay(monday, timeZone).toISOString(),
          ),
        ),
      )
      .orderBy(asc(interview.startsAt), asc(interview.id))
    return rows.map(
      ({ isVisible, candidate: name, job: title, interviewers, ...when }) =>
        isVisible
          ? { ...when, interviewers, about: { candidate: name, job: title } }
          : {
              ...when,
              interviewers: interviewers.filter(({ id }) => team.includes(id)),
            },
    )
  })
}

const notScheduled = 'This interview is no longer scheduled.'

const comparable = (version: InterviewVersion) => [
  fromZonedTime(version.date, version.time, version.timeZone).getTime(),
  version.timeZone,
  version.durationMinutes,
  version.locationType,
  version.locationOrLink,
  version.instructions,
  version.includeCandidate,
  version.notes,
  ...[...version.interviewerIds].sort(),
]

const staysAt = (startsAt: Date) => eq(interview.startsAt, startsAt)

/** Updates an interview, or adds one when there is no id. Nothing is saved when the
 * candidate would get another email than the one that was `previewed`: this then
 * returns that email. */
export function saveInterview(
  viewer: Viewer,
  applicationId: string,
  interviewId: string | undefined,
  {
    interviewerIds,
    sendEmail,
    previewed,
    date,
    time,
    ...input
  }: InterviewVersion & {
    /** Invites everyone who takes part, or tells them what changed. */
    sendEmail: boolean
    /** As in `emailCandidates`. */
    previewed?: string
  },
  /** The interview as the form last showed it, and what the form sent before, of
   * which the answer can be lost. Refused when it is something else by now. */
  known?: InterviewVersion[],
) {
  const save = async (tx: Tx) => {
    const jobId = await checkApplication(
      tx,
      viewer,
      applicationId,
      'workWithCandidates',
    )
    // In the same order as `emailCandidates`. A deletion now waits, or was first.
    if (!(await holdApplication(tx, eq(application.id, applicationId)))) {
      throw new Error('This application does not exist.')
    }
    const team = (await listJobTeam(viewer.orgId, jobId, tx)).filter(({ id }) =>
      interviewerIds.includes(id),
    )
    if (team.length === 0 || team.length !== new Set(interviewerIds).size) {
      throw new Error('Choose interviewers from your team.')
    }

    const startsAt = fromZonedTime(date, time, input.timeZone)
    const values = { ...input, startsAt }
    if (interviewId && known) {
      const [row] = await tx
        .select()
        .from(interview)
        .where(isScheduled(viewer, applicationId, interviewId))
      if (!row) throw new Error(notScheduled)
      const people = await tx
        .select({ userId: interviewInterviewer.userId })
        .from(interviewInterviewer)
        .where(eq(interviewInterviewer.interviewId, interviewId))
      const stored = comparable({
        ...row,
        ...toZonedTime(row.startsAt, row.timeZone),
        interviewerIds: people.map(({ userId }) => userId),
      })
      const next = { ...input, date, time, interviewerIds }
      // Not when it was saved already, and only the answer got lost.
      if (
        ![...known, next].some((version) =>
          isDeepStrictEqual(comparable(version), stored),
        )
      )
        throw new Error(interviewChanged)
    }
    if (
      interviewId &&
      !input.includeCandidate &&
      (await wasCandidateInvited(tx, interviewId))
    )
      throw new Error(candidateInvited)
    const [saved] = interviewId
      ? await tx
          .update(interview)
          .set({
            ...values,
            // The candidate answered for the time that it had.
            candidateRsvp: sql`case when ${staysAt(startsAt)} then ${interview.candidateRsvp} else 'pending' end`,
            candidateRsvpAt: sql`case when ${staysAt(startsAt)} then ${interview.candidateRsvpAt} end`,
          })
          .where(isScheduled(viewer, applicationId, interviewId))
          .returning({ id: interview.id })
      : await tx
          .insert(interview)
          .values({
            ...values,
            applicationId,
            organizationId: viewer.orgId,
            createdBy: viewer.userId,
          })
          .returning({ id: interview.id })
    if (!saved) throw new Error(notScheduled)

    const before = await tx
      .delete(interviewInterviewer)
      .where(eq(interviewInterviewer.interviewId, saved.id))
      .returning({ userId: interviewInterviewer.userId })
    await tx.insert(interviewInterviewer).values(
      team.map(({ id }) => ({
        userId: id,
        interviewId: saved.id,
        organizationId: viewer.orgId,
      })),
    )
    await record(
      tx,
      viewer,
      applicationId,
      interviewId ? 'interview_changed' : 'interview_scheduled',
      { startsAt: startsAt.toISOString() },
    )
    if (sendEmail) {
      const previousIds = before.map((row) => row.userId)
      await emailInterview(
        tx,
        viewer.userId,
        saved.id,
        'REQUEST',
        previousIds,
        previewed,
      )
    }
    return undefined
  }
  return getDb()
    .transaction(save)
    .catch((error: unknown) => {
      if (error instanceof NotPreviewed) return error.email
      throw error
    })
}

const wasCandidateInvited = async (tx: Tx, interviewId: string) =>
  (await tx.$count(emailMessage, invitesCandidate(interviewId))) > 0

/**
 * Sends a calendar invitation to the candidate, unless it is only for the team,
 * and the interviewers, or takes it back. Interviewers who are no longer part of
 * it get a cancellation.
 */
async function emailInterview(
  tx: Tx,
  senderId: string,
  interviewId: string,
  method: 'REQUEST' | 'CANCEL',
  /** The interviewers before this change. */
  previousIds: string[] = [],
  previewed?: string,
) {
  const [sent] = await tx
    .update(interview)
    .set({ invitesSent: sql`${interview.invitesSent} + 1` })
    .where(eq(interview.id, interviewId))
    .returning()
  const { organizationId: orgId, applicationId, startsAt, timeZone } = sent!
  const { durationMinutes, locationType, locationOrLink, notes } = sent!
  const { includeCandidate, instructions, invitesSent } = sent!
  // Everyone who took part before has an invitation already.
  const changed = invitesSent > 1
  const [about] = await tx
    .select({
      candidate: candidate.fullName,
      job: job.title,
      jobId: job.id,
      company: organization.name,
    })
    .from(application)
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .innerJoin(job, eq(job.id, application.jobId))
    .innerJoin(organization, eq(organization.id, application.organizationId))
    .where(eq(application.id, applicationId))
  const { candidate: name, job: title, company } = about!
  const candidateKnows = await wasCandidateInvited(tx, interviewId)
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
  const chosen = await tx
    .select({ userId: interviewInterviewer.userId })
    .from(interviewInterviewer)
    .where(eq(interviewInterviewer.interviewId, interviewId))
  // People who cannot see its candidates any more get nothing about them.
  const team = await listJobTeam(orgId, about!.jobId, tx)
  const interviewers = team.filter(({ id }) =>
    chosen.some((row) => row.userId === id),
  )

  const place = placeInEmail(locationType, locationOrLink)
  const details = [
    `When: ${whenText(startsAt, timeZone)}`,
    `Length: ${durationMinutes} minutes`,
    place && `Where: ${place}`,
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

  // Nobody needs them for an interview that does not take place.
  const instructionsFor = (as: 'REQUEST' | 'CANCEL') =>
    as === 'REQUEST' ? instructions : ''
  const paragraphs = (...texts: string[]) => texts.filter(Boolean).join('\n\n')

  if (method === 'REQUEST' ? includeCandidate : candidateKnows) {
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
        prefix: method === 'REQUEST' && candidateKnows ? 'Changed: ' : '',
        details: paragraphs(details, instructionsFor(method)),
        action: method === 'REQUEST' ? rsvpActions(interviewId) : undefined,
        interviewId,
        previewed,
        // Or the candidate would turn up.
        dailyLimit:
          method === 'CANCEL' ? 'counts, but is never refused' : undefined,
        // Without the notes, which are for the team.
        attach: attach(
          method,
          `Interview: ${title} at ${company}`,
          instructionsFor(method),
        ),
      },
    )
  }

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
        body: paragraphs(details, instructionsFor(as), notes),
        sentBy: senderId,
        interviewId,
      },
      attach(
        as,
        `Interview: ${name}, ${title}`,
        paragraphs(applicationUrl(applicationId), instructionsFor(as), notes),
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
  const removed = team.filter(
    (person) => knows(person) && !interviewers.includes(person),
  )
  await tellTeam(removed, 'CANCEL')
}

const isScheduled = (
  viewer: Viewer,
  applicationId: string,
  interviewId: string,
) =>
  and(
    eq(interview.id, interviewId),
    eq(interview.applicationId, applicationId),
    eq(interview.organizationId, viewer.orgId),
    seesApplication(viewer, interview.applicationId),
    eq(interview.status, 'scheduled'),
  )

export function closeInterview(
  viewer: Viewer,
  applicationId: string,
  interviewId: string,
  status: 'completed' | 'canceled',
) {
  return getDb().transaction(async (tx) => {
    await checkApplication(tx, viewer, applicationId, 'workWithCandidates')
    // As in `saveInterview`.
    if (!(await holdApplication(tx, eq(application.id, applicationId)))) {
      throw new Error('This application does not exist.')
    }
    const [row] = await tx
      .update(interview)
      .set({ status })
      .where(isScheduled(viewer, applicationId, interviewId))
      .returning({
        startsAt: interview.startsAt,
        invitesSent: interview.invitesSent,
      })
    if (!row) throw new Error(notScheduled)
    await record(tx, viewer, applicationId, `interview_${status}`, {
      startsAt: row.startsAt.toISOString(),
    })
    if (status === 'canceled' && row.invitesSent > 0) {
      await emailInterview(tx, viewer.userId, interviewId, 'CANCEL')
    }
  })
}
