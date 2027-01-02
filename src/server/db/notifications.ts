import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { NotificationSettings } from '#/lib/email-templates.ts'
import { MAX_UNREAD, placeOf } from '#/lib/notifications.ts'
import type { Place, WhatToRead } from '#/lib/notifications.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { seesApplication, seesNote } from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import {
  application,
  candidate,
  emailMessage,
  job,
  member,
  note,
  notification,
  organization,
  user,
} from '#/server/db/schema.ts'
import { canManage } from '#/lib/schemas.ts'

// What each person on the team is told about in HirePug. Who gets one is decided
// where it happens, and their settings can only take someone out. What they may
// still see of it is looked up each time.

const AT_ONCE = 50

/** Those of these people who have not turned something off in this company. */
export async function whoWants<T extends { id: string }>(
  tx: Tx,
  orgId: string,
  people: T[],
  setting: Exclude<keyof NotificationSettings, 'applicationEmails'>,
) {
  const rows = await tx
    .select({ id: member.userId })
    .from(member)
    .where(
      and(
        eq(member.organizationId, orgId),
        inArray(
          member.userId,
          people.map(({ id }) => id),
        ),
        member[setting],
      ),
    )
  return people.filter((person) => rows.some(({ id }) => id === person.id))
}

const settingOf = {
  application: 'applicationsInApp',
  answer: 'answersInApp',
  mention: 'mentionsInApp',
  interview_accepted: 'rsvpsInApp',
  interview_declined: 'rsvpsInApp',
} as const

/** Only for who wants them. Nobody gets a second one about the same note. This
 * must be the last step of a transaction: until it ends, others for the company
 * wait here. */
export async function addNotifications(
  tx: Tx,
  people: { id: string }[],
  what: Omit<typeof notification.$inferInsert, 'userId' | 'createdAt'>,
) {
  const wanted = await whoWants(
    tx,
    what.organizationId,
    people,
    settingOf[what.type],
  )
  if (wanted.length === 0) return
  // Waits for a deletion of the company or the application before others wait for
  // this one. The other way round, the three could block each other. The company
  // comes first, as in `holdApplication`.
  await tx
    .select({ id: application.id })
    .from(organization)
    .innerJoin(application, eq(application.organizationId, organization.id))
    .where(eq(application.id, what.applicationId))
    .for('key share')
  // One at a time, and with the time of now instead of when the transaction
  // began, so that one that is saved later is always newer in a list.
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`notifications:${what.organizationId}`}))`,
  )
  await tx
    .insert(notification)
    .values(
      wanted.map(({ id }) => ({
        ...what,
        userId: id,
        createdAt: sql`clock_timestamp()`,
      })),
    )
    .onConflictDoNothing({ target: [notification.noteId, notification.userId] })
}

/** The viewer's own, about what they can see now. */
const isShown = (viewer: Viewer) =>
  and(
    eq(notification.organizationId, viewer.orgId),
    eq(notification.userId, viewer.userId),
    seesApplication(viewer, notification.applicationId),
    canManage(viewer.role)
      ? undefined
      : or(
          inArray(notification.type, [
            'application',
            'interview_accepted',
            'interview_declined',
          ]),
          and(
            eq(notification.type, 'answer'),
            seesApplication(
              viewer,
              notification.applicationId,
              'workWithCandidates',
            ),
          ),
          and(
            eq(notification.type, 'mention'),
            inArray(
              notification.noteId,
              getDb()
                .select({ id: note.id })
                .from(note)
                .innerJoin(application, eq(application.id, note.applicationId))
                .where(seesNote(viewer, application.jobId)),
            ),
          ),
        ),
  )

/** Those that are newer (>) or older (<) than a place in the list. */
const isAt = (side: '<' | '<=' | '>' | '>=', { createdAt, id }: Place) =>
  sql`(${notification.createdAt}, ${notification.id}) ${sql.raw(side)} (${createdAt}::timestamptz, ${id}::uuid)`

/** The latest ones, those that come after a place in the list, or all from the
 * latest down to a place. */
export async function listNotifications(
  viewer: Viewer,
  { after, downTo }: { after?: Place; downTo?: Place } = {},
) {
  const query = getDb()
    .select({
      id: notification.id,
      type: notification.type,
      createdAt: notification.createdAt,
      isUnread: sql<boolean>`${notification.readAt} is null`,
      applicationId: notification.applicationId,
      candidateId: candidate.id,
      candidate: candidate.fullName,
      job: job.title,
      /** Who wrote the note. Null when their account is gone. */
      author: user.name,
      /** Whether an answer came from the candidate's own address. */
      isFromCandidate: sql<boolean>`coalesce(lower(${emailMessage.fromAddress}) = lower(${candidate.email}), false)`,
    })
    .from(notification)
    .innerJoin(application, eq(application.id, notification.applicationId))
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .innerJoin(job, eq(job.id, application.jobId))
    .leftJoin(note, eq(note.id, notification.noteId))
    .leftJoin(user, eq(user.id, note.authorId))
    .leftJoin(emailMessage, eq(emailMessage.id, notification.emailMessageId))
    .where(
      and(
        isShown(viewer),
        after && isAt('<', after),
        downTo && isAt('>=', downTo),
      ),
    )
    .orderBy(desc(notification.createdAt), desc(notification.id))
  if (downTo) {
    const items = await query
    if (items.length > 0) {
      const older = await count(viewer, 1, isAt('<', downTo))
      return { items, hasMore: older > 0 }
    }
    // All of it is gone.
    return listNotifications(viewer)
  }
  const rows = await query.limit(AT_ONCE + 1)
  return { items: rows.slice(0, AT_ONCE), hasMore: rows.length > AT_ONCE }
}

function count(viewer: Viewer, limit: number, which?: SQL) {
  const db = getDb()
  return db.$count(
    db
      .select({ id: notification.id })
      .from(notification)
      .where(and(isShown(viewer), which))
      .limit(limit)
      .as('counted'),
  )
}

/** Counts the unread ones up to the newest in the viewer's list, and those that
 * came later. Null is for an empty list. Without a list, nothing is newer.
 * Neither goes further than what is shown as a number. */
export async function countUnread(viewer: Viewer, newest?: Place | null) {
  const unread = (which?: SQL) =>
    count(viewer, MAX_UNREAD + 1, and(isNull(notification.readAt), which))
  if (newest === null) return { older: 0, newer: await unread() }
  if (!newest) return { older: await unread(), newer: 0 }
  const [older, newer] = await Promise.all([
    unread(isAt('<=', newest)),
    unread(isAt('>', newest)),
  ])
  return { older, newer }
}

/** The newest unread one about an application, for a page that shows what it is
 * about. Ask before reading the rest of that page: one that comes in between must
 * stay unread. */
export async function findNewestUnread(viewer: Viewer, applicationId: string) {
  const [newest] = await getDb()
    .select({ id: notification.id, createdAt: notification.createdAt })
    .from(notification)
    .where(
      and(
        isShown(viewer),
        isNull(notification.readAt),
        eq(notification.applicationId, applicationId),
      ),
    )
    .orderBy(desc(notification.createdAt), desc(notification.id))
    .limit(1)
  return newest && placeOf(newest)
}

/** Marks what the viewer can see as read, up to a place in the list: all of it, or
 * what is about one application. Returns whether there was anything. */
export async function markRead(
  viewer: Viewer,
  { upTo, applicationId }: WhatToRead,
) {
  const rows = await getDb()
    .update(notification)
    .set({ readAt: new Date() })
    .where(
      and(
        isShown(viewer),
        isNull(notification.readAt),
        isAt('<=', upTo),
        applicationId
          ? eq(notification.applicationId, applicationId)
          : undefined,
      ),
    )
    .returning({ id: notification.id })
  return rows.length > 0
}
