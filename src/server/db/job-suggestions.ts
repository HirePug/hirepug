import { and, asc, eq, ne } from 'drizzle-orm'
import { getDb } from '#/server/db/client.ts'
import { job } from '#/server/db/schema.ts'

/** The locations an organization's jobs already use. */
export async function listJobSuggestions(orgId: string) {
  const locations = await getDb()
    .selectDistinct({ value: job.location })
    .from(job)
    .where(and(eq(job.organizationId, orgId), ne(job.location, '')))
    .orderBy(asc(job.location))
    .limit(200)
  return { locations: locations.map((row) => row.value) }
}
