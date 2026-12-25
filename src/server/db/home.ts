import { eq, sql } from 'drizzle-orm'
import { getDb } from '#/server/db/client.ts'
import { listDepartments } from '#/server/db/departments.ts'
import {
  application,
  invitation,
  job,
  member,
  organization,
  stage,
} from '#/server/db/schema.ts'

/**
 * What Home and the Jobs list say about all of an organization's jobs: how
 * many there are, the departments to filter by, and who is waiting for a first
 * look (active applications in the first stage of open jobs).
 */
export async function getJobsOverview(orgId: string) {
  const jobRows = getDb()
    .select({
      title: job.title,
      status: job.status,
      waiting:
        sql<number>`count(*) filter (where ${application.status} = 'active' and ${stage.kind} = 'applied')`.mapWith(
          Number,
        ),
    })
    .from(job)
    .leftJoin(application, eq(application.jobId, job.id))
    .leftJoin(stage, eq(stage.id, application.stageId))
    .where(eq(job.organizationId, orgId))
    .groupBy(job.id)
  const [rows, departments] = await Promise.all([
    jobRows,
    listDepartments(orgId),
  ])
  const open = rows.filter((row) => row.status === 'open')
  const waiting = open
    .filter((row) => row.waiting > 0)
    .sort((a, b) => b.waiting - a.waiting || a.title.localeCompare(b.title))
  return {
    jobs: rows.length,
    openJobs: open.length,
    departments: departments
      .filter((row) => row.inUse > 0)
      .map((row) => row.name),
    waiting: waiting.reduce((sum, row) => sum + row.waiting, 0),
    jobsWaiting: waiting.length,
    mostWaiting: waiting[0]
      ? { title: waiting[0].title, count: waiting[0].waiting }
      : null,
  }
}

/**
 * The first steps for a new organization, as Home's checklist shows them. A
 * careers link counts as shared once someone has applied.
 */
export async function getOnboarding(orgId: string) {
  const count = (table: typeof job | typeof application | typeof member) =>
    sql<number>`(select count(*) from ${table} where ${table.organizationId} = ${orgId})`.mapWith(
      Number,
    )
  const [row] = await getDb()
    .select({
      logoKey: organization.logoKey,
      slug: organization.slug,
      jobs: count(job),
      applications: count(application),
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
