import { and, asc, desc, eq, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { canManage } from '#/lib/schemas.ts'
import { isRealJob } from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import { listDepartments } from '#/server/db/departments.ts'
import { hasRight, seesJob } from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import {
  application,
  invitation,
  job,
  jobMember,
  member,
  organization,
  stage,
} from '#/server/db/schema.ts'

/**
 * What Home and the Jobs list say about the jobs that the viewer can see: how
 * many there are, the departments to filter by, and who is waiting for a first
 * look (active applications in the first stage of open jobs). Of jobs whose
 * candidates they cannot see, it says nothing about people.
 */
export async function getJobsOverview(viewer: Viewer) {
  const jobRows = getDb()
    .select({
      id: job.id,
      isSample: job.isSample,
      title: job.title,
      status: job.status,
      departmentId: job.departmentId,
      seesPeople: sql<boolean>`${hasRight(viewer, 'seeCandidates', job.id)}`,
      plansInterviews: sql<boolean>`${hasRight(viewer, 'workWithCandidates', job.id)}`,
      waiting:
        sql<number>`count(*) filter (where ${application.status} = 'active' and ${stage.kind} = 'applied')`.mapWith(
          Number,
        ),
    })
    .from(job)
    .leftJoin(application, eq(application.jobId, job.id))
    .leftJoin(stage, eq(stage.id, application.stageId))
    .where(and(eq(job.organizationId, viewer.orgId), seesJob(viewer, job.id)))
    .groupBy(job.id)
  const [rows, departments] = await Promise.all([
    jobRows,
    listDepartments(viewer.orgId),
  ])
  const open = rows.filter((row) => row.status === 'open')
  const seen = open.filter((row) => row.seesPeople)
  const waiting = seen
    .filter((row) => row.waiting > 0)
    .sort((a, b) => b.waiting - a.waiting || a.title.localeCompare(b.title))
  return {
    /** Without the sample job, which is never open. */
    jobs: rows.filter((row) => !row.isSample).length,
    sampleJobId: rows.find((row) => row.isSample)?.id,
    openJobs: open.length,
    /** Whether they see the candidates of at least one open job. */
    seesPeople: seen.length > 0,
    /** Whether they may plan interviews on at least one job, open or not. Owners
     * and admins may before there is one. */
    plansInterviews:
      canManage(viewer.role) || rows.some((row) => row.plansInterviews),
    departments: departments
      .filter(({ id }) => rows.some((row) => row.departmentId === id))
      .map((row) => row.name),
    waiting: waiting.reduce((sum, row) => sum + row.waiting, 0),
    jobsWaiting: waiting.length,
    mostWaiting: waiting[0]
      ? { title: waiting[0].title, count: waiting[0].waiting }
      : null,
  }
}

/** The open jobs that the viewer is on. Not all that owners and admins see. */
export const listYourJobs = (viewer: Viewer) =>
  getDb()
    .select({ id: job.id, title: job.title })
    .from(job)
    .innerJoin(jobMember, eq(jobMember.jobId, job.id))
    .where(
      and(
        eq(job.organizationId, viewer.orgId),
        eq(jobMember.userId, viewer.userId),
        eq(job.status, 'open'),
      ),
    )
    .orderBy(asc(sql`lower(${job.title})`), desc(job.createdAt))

/**
 * The first steps for a new organization, as Home's checklist shows them. A
 * careers link counts as shared once someone has applied. The sample job does
 * not count.
 */
export async function getOnboarding(orgId: string) {
  const count = (
    table: typeof job | typeof application | typeof member,
    condition?: SQL,
  ) =>
    sql<number>`(select count(*) from ${table} where ${and(eq(table.organizationId, orgId), condition)})`.mapWith(
      Number,
    )
  const [row] = await getDb()
    .select({
      logoKey: organization.logoKey,
      slug: organization.slug,
      jobs: count(job, eq(job.isSample, false)),
      applications: count(application, isRealJob(orgId, application.jobId)),
      members: count(member),
      invitations:
        sql<number>`(select count(*) from ${invitation} where ${invitation.organizationId} = ${orgId} and ${invitation.status} = 'pending')`.mapWith(
          Number,
        ),
    })
    .from(organization)
    .where(eq(organization.id, orgId))
  return {
    slug: row!.slug,
    logo: row!.logoKey !== null,
    job: row!.jobs > 0,
    shared: row!.applications > 0,
    teammate: row!.members > 1 || row!.invitations > 0,
  }
}
