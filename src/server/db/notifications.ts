import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { MAX_UNREAD } from '#/lib/notifications.ts'
import type { After } from '#/lib/notifications.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { seesApplication, seesNote } from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import {
  application,
  candidate,
  emailMessage,
  job,
  note,
  notification,
  user,
} from '#/server/db/schema.ts'
import { canManage } from '#/lib/schemas.ts'

// What each person on the team is told about in HirePug. Who gets one is decided
// where it happens. What they may still see of it is looked up each time.

const AT_ONCE = 50

/** Nobody gets a second one about the same note. */
export async function addNotifications(
  tx: Tx,
  people: { id: string }[],
  what: Omit<typeof notification.$inferInsert, 'userId'>,
) {
  if (people.length === 0) return
  await tx
    .insert(notification)
    .values(people.map(({ id }) => ({ ...what, userId: id })))
    .onConflictDoNothing({ target: [notification.noteId, notification.userId] })
}

/** The viewer's own, about what they can see now. */
const isShown = (viewer: Viewer) =>
  and(
    eq(notification.organizationId, viewer.orgId),
    eq(notification.userId, viewer.userId),
    canManage(viewer.role)
      ? undefined
      : and(
          seesApplication(viewer, notification.applicationId),
          or(
            eq(notification.type, 'application'),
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
                  .innerJoin(
                    application,
                    eq(application.id, note.applicationId),
                  )
                  .where(seesNote(viewer, application.jobId)),
              ),
            ),
          ),
        ),
  )

/** The latest ones, or those that come after one in the list. */
export async function listNotifications(viewer: Viewer, after?: After) {
  const rows = await getDb()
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
        after &&
          sql`(${notification.createdAt}, ${notification.id}) < (${after.createdAt.toISOString()}::timestamptz, ${after.id}::uuid)`,
      ),
    )
    .orderBy(desc(notification.createdAt), desc(notification.id))
    .limit(AT_ONCE + 1)
  return { items: rows.slice(0, AT_ONCE), hasMore: rows.length > AT_ONCE }
}

/** Counts no further than what is shown as a number. */
export function countUnread(viewer: Viewer) {
  const db = getDb()
  return db.$count(
    db
      .select({ id: notification.id })
      .from(notification)
      .where(and(isShown(viewer), isNull(notification.readAt)))
      .limit(MAX_UNREAD + 1)
      .as('unread'),
  )
}

/** Marks what the viewer can see as read: all of it, or what is about one
 * application. Returns whether there was anything. */
export async function markRead(viewer: Viewer, applicationId?: string) {
  const rows = await getDb()
    .update(notification)
    .set({ readAt: new Date() })
    .where(
      and(
        isShown(viewer),
        isNull(notification.readAt),
        applicationId
          ? eq(notification.applicationId, applicationId)
          : undefined,
      ),
    )
    .returning({ id: notification.id })
  return rows.length > 0
}
