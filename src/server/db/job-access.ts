import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gt,
  inArray,
  notInArray,
  or,
} from 'drizzle-orm'
import type { Column, SQLWrapper } from 'drizzle-orm'
import type { JobRole } from '#/lib/jobs.ts'
import { canManage, roles } from '#/lib/schemas.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { isMember } from '#/server/db/organizations.ts'
import {
  application,
  interview,
  interviewInterviewer,
  job,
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

/** For queries with `member`: whether that person is on a job's hiring team. */
export const memberIsOnJob = (jobId: Column | string) =>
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
  )

/** The same for whether they can see it. */
export const memberSeesJob = (jobId: Column | string) =>
  or(inArray(member.role, roles.filter(canManage)), memberIsOnJob(jobId))

/** Everyone who can see a job of this organization. */
export const listJobTeam = (
  orgId: string,
  jobId: string,
  db: Tx | ReturnType<typeof getDb> = getDb(),
) =>
  db
    .select({ id: user.id, name: user.name, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, orgId), memberSeesJob(jobId)))
    .orderBy(asc(member.createdAt))

/** Who gets an email at once about a new application for a job. */
export const listApplicationRecipients = (orgId: string, jobId: string) =>
  getDb()
    .select({ name: user.name, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, orgId),
        eq(member.applicationEmails, 'immediate'),
        memberIsOnJob(jobId),
      ),
    )

/** Everyone on a job, the lead first. */
export const listHiringTeam = (viewer: Viewer, jobId: string) =>
  getDb()
    .select({
      id: user.id,
      name: user.name,
      role: jobMember.role,
      companyRole: member.role,
    })
    .from(jobMember)
    .innerJoin(
      member,
      and(
        eq(member.organizationId, jobMember.organizationId),
        eq(member.userId, jobMember.userId),
      ),
    )
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(jobMember.organizationId, viewer.orgId),
        eq(jobMember.jobId, jobId),
        seesJob(viewer, jobMember.jobId),
      ),
    )
    .orderBy(
      desc(eq(jobMember.role, 'lead')),
      asc(jobMember.createdAt),
      asc(jobMember.id),
    )

/** Whether the viewer may change a job's hiring team. Fails for jobs that they
 * cannot see. */
async function canChangeTeam(
  db: Tx | ReturnType<typeof getDb>,
  viewer: Viewer,
  jobId: string,
) {
  const [row] = await db
    .select({ role: jobMember.role })
    .from(job)
    .leftJoin(
      jobMember,
      and(eq(jobMember.jobId, job.id), eq(jobMember.userId, viewer.userId)),
    )
    .where(
      and(
        eq(job.id, jobId),
        eq(job.organizationId, viewer.orgId),
        seesJob(viewer, job.id),
      ),
    )
  if (!row) throw new Error('This job does not exist.')
  return (
    canManage(viewer.role) || row.role === 'lead' || row.role === 'full_access'
  )
}

/** The hiring team with what is needed to change it. */
export async function getHiringTeam(viewer: Viewer, jobId: string) {
  const db = getDb()
  const canChange = await canChangeTeam(db, viewer, jobId)
  const [team, planned, others] = await Promise.all([
    listHiringTeam(viewer, jobId),
    db
      .select({ userId: interviewInterviewer.userId, interviews: count() })
      .from(interviewInterviewer)
      .innerJoin(interview, eq(interview.id, interviewInterviewer.interviewId))
      .innerJoin(application, eq(application.id, interview.applicationId))
      .where(
        and(
          eq(application.organizationId, viewer.orgId),
          eq(application.jobId, jobId),
          eq(interview.status, 'scheduled'),
          gt(interview.startsAt, new Date()),
        ),
      )
      .groupBy(interviewInterviewer.userId),
    canChange
      ? db
          .select({ id: user.id, name: user.name, email: user.email })
          .from(member)
          .innerJoin(user, eq(user.id, member.userId))
          .where(
            and(
              eq(member.organizationId, viewer.orgId),
              notInArray(
                member.userId,
                db
                  .select({ id: jobMember.userId })
                  .from(jobMember)
                  .where(eq(jobMember.jobId, jobId)),
              ),
            ),
          )
          .orderBy(asc(user.name), asc(user.email))
      : [],
  ])
  return {
    canChange,
    team: team.map((person) => ({
      ...person,
      plannedInterviews:
        planned.find((row) => row.userId === person.id)?.interviews ?? 0,
    })),
    /** Who can be added. */
    others,
  }
}

/** Whether someone is in the company. They then stay in it until `tx` ends. */
export async function holdMember(tx: Tx, orgId: string, userId: string) {
  const rows = await tx
    .select({ id: member.id })
    .from(member)
    .where(isMember(orgId, userId))
    .for('key share')
  return rows.length > 0
}

/** Makes changes to who is on the jobs of a company wait for each other. */
const lockTeams = (tx: Tx, orgId: string) =>
  tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, orgId))
    .for('no key update')

function changeTeam(
  viewer: Viewer,
  jobId: string,
  change: (tx: Tx) => Promise<void>,
) {
  return getDb().transaction(async (tx) => {
    await lockTeams(tx, viewer.orgId)
    if (!(await canChangeTeam(tx, viewer, jobId))) {
      throw new Error(
        'Only the job lead, people with full access, owners and admins can change the hiring team.',
      )
    }
    await change(tx)
  })
}

export const addToTeam = (
  viewer: Viewer,
  jobId: string,
  userId: string,
  role: Exclude<JobRole, 'lead'>,
) =>
  changeTeam(viewer, jobId, async (tx) => {
    if (!(await holdMember(tx, viewer.orgId, userId))) {
      throw new Error('Choose someone from your team.')
    }
    const added = await tx
      .insert(jobMember)
      .values({ organizationId: viewer.orgId, jobId, userId, role })
      .onConflictDoNothing({ target: [jobMember.jobId, jobMember.userId] })
      .returning({ id: jobMember.id })
    if (added.length === 0) {
      throw new Error('This person is already on the hiring team.')
    }
  })

const isOnJob = (jobId: string, userId: string) =>
  and(eq(jobMember.jobId, jobId), eq(jobMember.userId, userId))

/** Fails unless someone is on the job without leading it. */
async function checkNotLead(tx: Tx, jobId: string, userId: string) {
  const [row] = await tx
    .select({ role: jobMember.role })
    .from(jobMember)
    .where(isOnJob(jobId, userId))
  if (!row) throw new Error('This person is not on the hiring team any more.')
  if (row.role === 'lead') {
    throw new Error('Every job needs a lead. Choose another lead first.')
  }
}

/** A new lead takes over from the one until then, who gets full access. */
export const changeTeamRole = (
  viewer: Viewer,
  jobId: string,
  userId: string,
  role: JobRole,
) =>
  changeTeam(viewer, jobId, async (tx) => {
    if (role === 'lead') {
      await tx
        .update(jobMember)
        .set({ role: 'full_access' })
        .where(and(eq(jobMember.jobId, jobId), eq(jobMember.role, 'lead')))
    }
    await checkNotLead(tx, jobId, userId)
    await tx.update(jobMember).set({ role }).where(isOnJob(jobId, userId))
  })

export const removeFromTeam = (viewer: Viewer, jobId: string, userId: string) =>
  changeTeam(viewer, jobId, async (tx) => {
    await checkNotLead(tx, jobId, userId)
    await tx.delete(jobMember).where(isOnJob(jobId, userId))
  })

/**
 * Takes someone off the team and off its jobs. The owner who has been there
 * longest becomes the lead of the jobs they led.
 */
export function removeMember(orgId: string, userId: string) {
  return getDb().transaction(async (tx) => {
    // Or two owners who leave together could each get the other's jobs.
    await lockTeams(tx, orgId)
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
