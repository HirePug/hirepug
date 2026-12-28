import { sql } from 'drizzle-orm'
import { getDb } from '#/server/db/client.ts'
import { findJobByAddress } from '#/server/db/jobs.ts'
import { jobViewDaily } from '#/server/db/schema.ts'

/** Adds one view to a job's count of the day, if the job is open. */
export async function addJobView(
  orgSlug: string,
  jobSlug: string,
  now = new Date(),
) {
  const found = await findJobByAddress(orgSlug, jobSlug)
  if (found?.job.status !== 'open') return
  await getDb()
    .insert(jobViewDaily)
    .values({
      organizationId: found.organization.id,
      jobId: found.job.id,
      day: now.toISOString().slice(0, 10),
      count: 1,
    })
    .onConflictDoUpdate({
      target: [jobViewDaily.jobId, jobViewDaily.day],
      set: { count: sql`${jobViewDaily.count} + 1` },
    })
}
