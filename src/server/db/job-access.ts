import { and, asc, eq, exists, inArray, or } from 'drizzle-orm'
import type { Column, SQLWrapper } from 'drizzle-orm'
import { canManage, roles } from '#/lib/schemas.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import {
  application,
  jobMember,
  member,
  organization,
  user,
} from '#/server/db/schema.ts'

// Who can see which jobs. Owners and admins see them all, members only those
// they are on. Everything about jobs and applications goes through here. The
// conditions come on top of the one on the organization's id.

/** Who is asking, from their verified membership: see `findMembership`. */
export type Viewer = { orgId: string; userId: string; role: string }

/** Whether the viewer can see a job, for a column with its id. */
export const seesJob = (viewer: Viewer, jobId: SQLWrapper) =>
  canManage(viewer.role)
    ? undefined
    : inArray(
        jobId,
        getDb()
          .select({ id: jobMember.jobId })
          .from(jobMember)
          .where(
            and(
              eq(jobMember.organizationId, viewer.orgId),
              eq(jobMember.userId, viewer.userId),
            ),
          ),
      )

/** The same for a column with the id of an application. */
export const seesApplication = (viewer: Viewer, applicationId: Column) =>
  canManage(viewer.role)
    ? undefined
    : inArray(
        applicationId,
        getDb()
          .select({ id: application.id })
          .from(application)
          .where(seesJob(viewer, application.jobId)),
      )

/** The same for a column with the id of a candidate: one visible application
 * is enough. */
export const seesCandidate = (viewer: Viewer, candidateId: Column) =>
  canManage(viewer.role)
    ? undefined
    : inArray(
        candidateId,
        getDb()
          .select({ id: application.candidateId })
          .from(application)
          .where(seesJob(viewer, application.jobId)),
      )

/** Fails unless the viewer can see this application. Returns its job's id. */
export async function checkApplication(
  tx: Tx,
  viewer: Viewer,
  applicationId: string,
) {
  const [row] = await tx
    .select({ jobId: application.jobId })
    .from(application)
    .where(
      and(
        eq(application.id, applicationId),
        eq(application.organizationId, viewer.orgId),
        seesJob(viewer, application.jobId),
      ),
    )
  if (!row) throw new Error('This application does not exist.')
  return row.jobId
}

/** For queries with `member`: whether that person can see a job. */
export const memberSeesJob = (jobId: Column | string) =>
  or(
    inArray(member.role, roles.filter(canManage)),
    exists(
      getDb()
        .select({ id: jobMember.id })
        .from(jobMember)
        .where(
          and(
            eq(jobMember.organizationId, member.organizationId),
            eq(jobMember.userId, member.userId),
            eq(jobMember.jobId, jobId),
          ),
        ),
    ),
  )

/** Everyone who can see a job of this organization. */
export const listJobTeam = (
  orgId: string,
  jobId: string,
  db: Tx | ReturnType<typeof getDb> = getDb(),
) =>
  db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      applicationEmails: member.applicationEmails,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, orgId), memberSeesJob(jobId)))
    .orderBy(asc(member.createdAt))

/**
 * Takes someone off the team and off its jobs. The owner who has been there
 * longest becomes the lead of the jobs they led.
 */
export function removeMember(orgId: string, userId: string) {
  return getDb().transaction(async (tx) => {
    // One at a time, or two owners who leave together could each get the
    // other's jobs.
    await tx
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, orgId))
      .for('no key update')
    const isLeaving = (table: typeof member | typeof jobMember) =>
      and(eq(table.organizationId, orgId), eq(table.userId, userId))
    await tx.delete(member).where(isLeaving(member))
    const left = await tx
      .delete(jobMember)
      .where(isLeaving(jobMember))
      .returning({ jobId: jobMember.jobId, role: jobMember.role })
    const led = left.filter((row) => row.role === 'lead')
    if (led.length === 0) return
    const [owner] = await tx
      .select({ userId: member.userId })
      .from(member)
      .where(and(eq(member.organizationId, orgId), eq(member.role, 'owner')))
      .orderBy(asc(member.createdAt), asc(member.id))
      .limit(1)
    if (!owner) throw new Error('A company needs an owner.')
    await tx
      .insert(jobMember)
      .values(
        led.map(({ jobId }) => ({
          organizationId: orgId,
          jobId,
          userId: owner.userId,
          role: 'lead' as const,
        })),
      )
      .onConflictDoUpdate({
        target: [jobMember.jobId, jobMember.userId],
        set: { role: 'lead', updatedAt: new Date() },
      })
  })
}
