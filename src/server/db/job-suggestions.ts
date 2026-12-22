import { and, asc, eq, ne } from 'drizzle-orm'
import { getDb } from '#/server/db/client.ts'
import { job } from '#/server/db/schema.ts'

/** The departments and locations an organization's jobs already use. */
export async function listJobSuggestions(orgId: string) {
  const distinct = (column: typeof job.department | typeof job.location) =>
    getDb()
      .selectDistinct({ value: column })
      .from(job)
      .where(and(eq(job.organizationId, orgId), ne(column, '')))
      .orderBy(asc(column))
      .limit(200)
  const [departments, locations] = await Promise.all([
    distinct(job.department),
    distinct(job.location),
  ])
  return {
    departments: departments.map((row) => row.value),
    locations: locations.map((row) => row.value),
  }
}
