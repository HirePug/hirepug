import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  not,
  notExists,
  notInArray,
  or,
  sql,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { Column, SQLWrapper } from 'drizzle-orm'
import { keysOf, roleRefused, rolesWith } from '#/lib/jobs.ts'
import type { JobRight, JobRole } from '#/lib/jobs.ts'
import { canManage, isUuid, roles } from '#/lib/schemas.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { isMember, listPendingInvitations } from '#/server/db/organizations.ts'
import {
  application,
  candidate,
  emailTemplate,
  interview,
  interviewInterviewer,
  job,
  jobMember,
  member,
  note,
  organization,
  review,
  reviewSkip,
  user,
} from '#/server/db/schema.ts'

// Who can see and do what on which jobs. Owners and admins can do everything on
// all of them. Members see only those they are on, and their role on a job
// decides the rest: see `rolesWith`. Everything about jobs and applications goes
// through here. The conditions come on top of the one on the organization's id.
// One exception: people in the talent pool are seen by everyone who works with
// candidates on some job. They see the person, never applications for other jobs.

/** Who is asking, from their verified membership: see `findMembership`. */
export type Viewer = { orgId: string; userId: string; role: string }

/** Whether the viewer has a right on a job, for a column with its id. */
export const hasRight = (
  viewer: Viewer,
  right: JobRight | undefined,
  jobId: SQLWrapper,
) =>
  canManage(viewer.role)
    ? sql`true`
    : inArray(
        jobId,
        getDb()
          .select({ id: jobMember.jobId })
          .from(jobMember)
          .where(
            and(
              eq(jobMember.organizationId, viewer.orgId),
              eq(jobMember.userId, viewer.userId),
              right && inArray(jobMember.role, rolesWith[right]),
            ),
          ),
      )

/** Whether the viewer can see the job itself. Not who applied, or how many:
 * that needs the right `seeCandidates`. */
export const seesJob = (viewer: Viewer, jobId: SQLWrapper) =>
  hasRight(viewer, undefined, jobId)

/** Whether they can see an application, for a column with its id, or have another
 * right on its job. */
export const seesApplication = (
  viewer: Viewer,
  applicationId: Column,
  right: JobRight = 'seeCandidates',
) =>
  canManage(viewer.role)
    ? undefined
    : inArray(
        applicationId,
        getDb()
          .select({ id: application.id })
          .from(application)
          .where(hasRight(viewer, right, application.jobId)),
      )

/** For queries with `note`: whether someone who can see its application, which
 * is for this job, can see the note too. */
export const seesNote = (viewer: Viewer, jobId: string | Column) =>
  canManage(viewer.role)
    ? undefined
    : or(
        eq(note.isPrivate, false),
        eq(note.authorId, viewer.userId),
        hasRight(viewer, 'seePrivateNotes', sql`${jobId}::uuid`),
      )

/** Whether the viewer has submitted their own review for a stage, or chose to read
 * those of others without one. For columns with the application and the stage. */
export const hasReviewed = (
  viewer: Viewer,
  applicationId: Column,
  stageId: Column,
) => {
  const own = alias(review, 'own_review')
  return or(
    exists(
      getDb()
        .select({ id: own.id })
        .from(own)
        .where(
          and(
            eq(own.applicationId, applicationId),
            eq(own.stageId, stageId),
            eq(own.authorId, viewer.userId),
            eq(own.status, 'submitted'),
          ),
        ),
    ),
    exists(
      getDb()
        .select({ id: reviewSkip.id })
        .from(reviewSkip)
        .where(
          and(
            eq(reviewSkip.applicationId, applicationId),
            eq(reviewSkip.stageId, stageId),
            eq(reviewSkip.userId, viewer.userId),
          ),
        ),
    ),
  )!
}

/** For queries with `review`: whether someone who can see its application may
 * read it already. Never null, also when the author is gone. */
export const seesReview = (viewer: Viewer) =>
  sql<boolean>`coalesce(${or(
    eq(review.authorId, viewer.userId),
    // Nobody can review a deleted stage any more, so everyone reads those.
    isNull(review.stageId),
    hasReviewed(viewer, review.applicationId, review.stageId),
  )}, false)`

/** Whether they have a right on at least one job that a candidate applied for,
 * for a column with the candidate's id. */
export const hasRightOnCandidate = (
  viewer: Viewer,
  right: 'seeCandidates' | 'workWithCandidates',
  candidateId: Column,
) =>
  canManage(viewer.role)
    ? sql`true`
    : inArray(
        candidateId,
        getDb()
          .select({ id: application.candidateId })
          .from(application)
          .where(hasRight(viewer, right, application.jobId)),
      )

/** Whether someone works with candidates on at least one job of a company,
 * whatever its status. */
const worksOnSomeJob = (orgId: Column | string, userId: Column | string) =>
  exists(
    getDb()
      .select({ id: jobMember.id })
      .from(jobMember)
      .where(
        and(
          eq(jobMember.organizationId, orgId),
          eq(jobMember.userId, userId),
          inArray(jobMember.role, rolesWith.workWithCandidates),
        ),
      ),
  )

/** Whether the viewer sees the talent pool. */
export const seesPool = (viewer: Viewer) =>
  canManage(viewer.role)
    ? sql`true`
    : worksOnSomeJob(viewer.orgId, viewer.userId)

/** For queries with `candidate`: whether they are in the pool, for a viewer who
 * sees that. */
export const isInPool = (viewer: Viewer) =>
  and(isNotNull(candidate.pooledAt), seesPool(viewer))

/** For queries with `candidate`: whether the viewer can see the person, or give
 * them tags, because of a job or of the pool. */
export const hasRightOnPerson = (
  viewer: Viewer,
  right: 'seeCandidates' | 'workWithCandidates',
) => or(hasRightOnCandidate(viewer, right, candidate.id), isInPool(viewer))

/** Whether they may change a candidate's details, which all jobs share, for a
 * column with the candidate's id: only with the right to work with candidates on
 * every job that the person applied for, also those the viewer cannot see. */
export const canEditDetails = (viewer: Viewer, candidateId: Column) =>
  canManage(viewer.role)
    ? sql`true`
    : notExists(
        getDb()
          .select({ id: application.id })
          .from(application)
          .where(
            and(
              eq(application.candidateId, candidateId),
              not(hasRight(viewer, 'workWithCandidates', application.jobId)),
            ),
          ),
      )

/** What the viewer may do on a job. Fails for one that they cannot see. */
export async function getRights(
  viewer: Viewer,
  jobId: string,
  db: Tx | ReturnType<typeof getDb> = getDb(),
): Promise<Record<JobRight, boolean>> {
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
  const has = (right: JobRight) =>
    canManage(viewer.role) ||
    (row.role !== null && rolesWith[right].includes(row.role))
  return {
    editPost: has('editPost'),
    manageJob: has('manageJob'),
    chooseLead: has('chooseLead'),
    seeCandidates: has('seeCandidates'),
    workWithCandidates: has('workWithCandidates'),
    seePrivateNotes: has('seePrivateNotes'),
  }
}

/** Fails unless the viewer, who can see the job, also has a right on it. */
export async function checkRight(
  tx: Tx,
  viewer: Viewer,
  right: JobRight,
  jobId: string,
) {
  if (canManage(viewer.role)) return
  if (!(await getRights(viewer, jobId, tx))[right]) throw new Error(roleRefused)
}

/** Fails unless the viewer can see this application, and has the right to work
 * with it if that is needed. Returns its job's id. */
export async function checkApplication(
  tx: Tx,
  viewer: Viewer,
  applicationId: string,
  right: 'seeCandidates' | 'workWithCandidates',
) {
  const [row] = await tx
    .select({ jobId: application.jobId })
    .from(application)
    .where(
      and(
        eq(application.id, applicationId),
        eq(application.organizationId, viewer.orgId),
        hasRight(viewer, 'seeCandidates', application.jobId),
      ),
    )
  if (!row) throw new Error('This application does not exist.')
  await checkRight(tx, viewer, right, row.jobId)
  return row.jobId
}

/** For queries with `member`: whether that person is on a job's hiring team,
 * with a role that has the right if there is one. */
const memberIsOnJob = (jobId: Column | string, right?: JobRight) =>
  exists(
    getDb()
      .select({ id: jobMember.id })
      .from(jobMember)
      .where(
        and(
          eq(jobMember.organizationId, member.organizationId),
          eq(jobMember.userId, member.userId),
          eq(jobMember.jobId, jobId),
          right && inArray(jobMember.role, rolesWith[right]),
        ),
      ),
  )

/** For queries with `member`: whether that person is an owner or admin. */
export const memberManages = inArray(member.role, roles.filter(canManage))

/** The same for whether they have a right on a job, also as an owner or admin. */
const memberHasRight = (jobId: Column | string, right: JobRight) =>
  or(memberManages, memberIsOnJob(jobId, right))

/** The same for whether they can see its candidates. */
export const memberSeesCandidates = (jobId: Column | string) =>
  memberHasRight(jobId, 'seeCandidates')

/** The same for whether they can work with them, and read their emails. */
export const memberWorksWithCandidates = (jobId: Column | string) =>
  memberHasRight(jobId, 'workWithCandidates')

/** The same for whether they hear about its new applications. */
export const memberHearsOfApplications = (jobId: Column | string) =>
  and(memberIsOnJob(jobId), memberSeesCandidates(jobId))

/** The pages of one thing, by the name of its id in the address: its table, and
 * whether a `member` of its organization can open the page. */
const pages = {
  applicationId: () => ({
    table: application,
    opens: memberSeesCandidates(application.jobId),
  }),
  candidateId: () => ({
    table: candidate,
    opens: or(
      memberManages,
      and(
        isNotNull(candidate.pooledAt),
        worksOnSomeJob(member.organizationId, member.userId),
      ),
      exists(
        getDb()
          .select({ id: application.id })
          .from(application)
          .where(
            and(
              eq(application.candidateId, candidate.id),
              memberSeesCandidates(application.jobId),
            ),
          ),
      ),
    ),
  }),
  jobId: () => ({
    table: job,
    opens: or(memberManages, memberIsOnJob(job.id)),
  }),
  templateId: () => ({ table: emailTemplate, opens: memberManages }),
}

/** In which of their organizations someone can open the page with these ids in
 * its address. Undefined when there is none, whatever the reason. */
export async function findPageOrganization(
  userId: string,
  ids: Partial<Record<string, string>>,
) {
  for (const name of keysOf(pages)) {
    const id = ids[name]
    if (!id || !isUuid(id)) continue
    const { table, opens } = pages[name]()
    const [row] = await getDb()
      .select({ orgId: member.organizationId })
      .from(member)
      .innerJoin(table, eq(table.organizationId, member.organizationId))
      .where(and(eq(table.id, id), eq(member.userId, userId), opens))
    return row?.orgId
  }
  return undefined
}

/** Everyone who can see the candidates of a job of this organization, whether
 * they are on its hiring team, and whether they see all private notes. */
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
      onTeam: sql<boolean>`${memberIsOnJob(jobId)}`,
      seesPrivateNotes: sql<boolean>`${memberHasRight(jobId, 'seePrivateNotes')}`,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, orgId), memberSeesCandidates(jobId)))
    .orderBy(asc(member.createdAt))

/** Who hears about a new application for a job, and whether they want an email at
 * once. */
export const listApplicationRecipients = (orgId: string, jobId: string) =>
  getDb()
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      emails: member.applicationEmails,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(eq(member.organizationId, orgId), memberHearsOfApplications(jobId)),
    )

/** Whose name the viewer's emails to the candidates of a job can carry: their own
 * first, then everyone on its hiring team who can work with candidates. Nobody
 * for a viewer who cannot do that. */
export const listSenders = (
  viewer: Viewer,
  jobId: string,
  db: Tx | ReturnType<typeof getDb> = getDb(),
) =>
  db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      signature: user.emailSignature,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, viewer.orgId),
        hasRight(viewer, 'workWithCandidates', sql`${jobId}::uuid`),
        or(
          eq(member.userId, viewer.userId),
          memberIsOnJob(jobId, 'workWithCandidates'),
        ),
      ),
    )
    .orderBy(
      desc(eq(member.userId, viewer.userId)),
      asc(user.name),
      asc(user.email),
    )

/** Whose name the automatic emails of a job can carry, besides that of whoever
 * moves the candidate: everyone on its hiring team who can work with candidates.
 * Nobody for a viewer who cannot change its stages. */
export const listTeamSenders = (
  viewer: Viewer,
  jobId: string,
  db: Tx | ReturnType<typeof getDb> = getDb(),
) =>
  db
    .select({ id: user.id, name: user.name, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, viewer.orgId),
        hasRight(viewer, 'manageJob', sql`${jobId}::uuid`),
        memberIsOnJob(jobId, 'workWithCandidates'),
      ),
    )
    .orderBy(asc(user.name), asc(user.email))

/** Who hears about an answer from a candidate: the lead of the job, and who wrote
 * to them or gave their name to that, if they can read it now. Not who attached
 * it to the application. */
export const listAnswerRecipients = (
  tx: Tx,
  orgId: string,
  jobId: string,
  writerIds: string[],
  attachedBy?: string,
) =>
  tx
    .select({ id: user.id, name: user.name, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, orgId),
        memberWorksWithCandidates(jobId),
        or(
          // Only the lead has this right by their role on the job.
          memberIsOnJob(jobId, 'chooseLead'),
          inArray(member.userId, writerIds),
        ),
        attachedBy ? ne(member.userId, attachedBy) : undefined,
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

/** The hiring team with what is needed to change it. */
export async function getHiringTeam(viewer: Viewer, jobId: string) {
  const db = getDb()
  const { manageJob: canChange, chooseLead: canChooseLead } = await getRights(
    viewer,
    jobId,
  )
  const [team, planned, others, invitations] = await Promise.all([
    listHiringTeam(viewer, jobId),
    canChange
      ? db
          .select({ userId: interviewInterviewer.userId, interviews: count() })
          .from(interviewInterviewer)
          .innerJoin(
            interview,
            eq(interview.id, interviewInterviewer.interviewId),
          )
          .innerJoin(application, eq(application.id, interview.applicationId))
          .where(
            and(
              eq(application.organizationId, viewer.orgId),
              eq(application.jobId, jobId),
              eq(interview.status, 'scheduled'),
              gt(interview.startsAt, new Date()),
            ),
          )
          .groupBy(interviewInterviewer.userId)
      : [],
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
    canManage(viewer.role)
      ? listPendingInvitations(viewer.orgId, viewer.role, jobId)
      : [],
  ])
  return {
    canChange,
    canChooseLead,
    team: team.map((person) => ({
      ...person,
      /** Null for who cannot change the team. */
      plannedInterviews: canChange
        ? (planned.find((row) => row.userId === person.id)?.interviews ?? 0)
        : null,
    })),
    /** Who can be added. */
    others,
    /** Who has yet to join. Only for owners and admins. */
    invitations,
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
  change: (tx: Tx, rights: Record<JobRight, boolean>) => Promise<void>,
) {
  return getDb().transaction(async (tx) => {
    await lockTeams(tx, viewer.orgId)
    const rights = await getRights(viewer, jobId, tx)
    if (!rights.manageJob) {
      throw new Error(
        'Only the job lead, people with full access, owners and admins can change the hiring team.',
      )
    }
    await change(tx, rights)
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

/** Whether a job exists in this company. It then stays until `db`, if that is
 * a transaction, ends. */
export async function jobExists(
  orgId: string,
  jobId: string,
  db: Tx | ReturnType<typeof getDb> = getDb(),
) {
  const rows = await db
    .select({ id: job.id })
    .from(job)
    .where(and(eq(job.id, jobId), eq(job.organizationId, orgId)))
    .for('key share')
  return rows.length > 0
}

/** Puts someone who accepted an invitation on its job, if that still exists. */
export const joinInvitedJob = (
  orgId: string,
  userId: string,
  jobId: string,
  role: Exclude<JobRole, 'lead'>,
) =>
  getDb().transaction(async (tx) => {
    await lockTeams(tx, orgId)
    // Someone may have removed them again just now.
    if (!(await holdMember(tx, orgId, userId))) return
    if (!(await jobExists(orgId, jobId, tx))) return
    await tx
      .insert(jobMember)
      .values({ organizationId: orgId, jobId, userId, role })
      .onConflictDoNothing({ target: [jobMember.jobId, jobMember.userId] })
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
  changeTeam(viewer, jobId, async (tx, { chooseLead }) => {
    if (role === 'lead') {
      if (!chooseLead) {
        throw new Error(
          'Only the job lead, owners and admins can choose a new lead.',
        )
      }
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
