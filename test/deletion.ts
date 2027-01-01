import { sql } from 'drizzle-orm'
import { getDb } from '#/server/db/client.ts'
import {
  deleteCandidate,
  deleteExpiredCandidates,
  deletePermanently,
} from '#/server/db/deletion.ts'

/** Deletes a candidate, and then also from Recently deleted. */
export async function deleteForGood(
  ...who: Parameters<typeof deleteCandidate>
) {
  await deleteCandidate(...who)
  await deletePermanently(...who)
}

/** The nightly run, for who was deleted so many days ago by then. */
export async function daysPass(days: number) {
  await getDb().execute(
    sql`update candidate set deleted_at = deleted_at - make_interval(days => ${days})`,
  )
  await deleteExpiredCandidates()
}

/** The same period with and without consent. */
export const samePeriod = (days: number) => ({
  withConsent: days,
  withoutConsent: days,
})
