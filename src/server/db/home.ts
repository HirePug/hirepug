import { eq, sql } from 'drizzle-orm'
import { getDb } from '#/server/db/client.ts'
import { application, job, stage } from '#/server/db/schema.ts'

/**
 * What Home and the Jobs list say about all of an organization's jobs: how
 * many there are, the departments to filter by, and who is waiting for a first
 * look (active applications in the first stage of open jobs).
 */
export async function getJobsOverview(orgId: string) {
  const rows = await getDb()
    .select({
      title: job.title,
      status: job.status,
      department: job.department,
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
  const open = rows.filter((row) => row.status === 'open')
  const waiting = open
    .filter((row) => row.waiting > 0)
    .sort((a, b) => b.waiting - a.waiting || a.title.localeCompare(b.title))
  return {
    jobs: rows.length,
    openJobs: open.length,
    departments: [
      ...new Set(rows.map((row) => row.department).filter(Boolean)),
    ].sort(),
    waiting: waiting.reduce((sum, row) => sum + row.waiting, 0),
    jobsWaiting: waiting.length,
    mostWaiting: waiting[0]
      ? { title: waiting[0].title, count: waiting[0].waiting }
      : null,
  }
}
