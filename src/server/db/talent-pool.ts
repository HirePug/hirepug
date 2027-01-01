import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { PAGE_SIZE } from '#/lib/application.ts'
import { roleRefused } from '#/lib/jobs.ts'
import {
  hasApplication,
  hasTag,
  matchesText,
  savePerson,
} from '#/server/db/applications.ts'
import type { Person } from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import {
  hasRightOnCandidate,
  isInPool,
  seesPool,
} from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import { candidate, candidateTable, user } from '#/server/db/schema.ts'
import { holdCandidates, tagsOf } from '#/server/db/tags.ts'

// The people a company wants to remember, whether they applied or not. Everyone
// who works with candidates on some job sees them all: see db/job-access.ts. As
// everywhere, `orgId` never comes from client input.

async function canSeePool(viewer: Viewer) {
  const { rows } = await getDb().execute<{ sees: boolean }>(
    sql`select ${seesPool(viewer)} as sees`,
  )
  return rows[0]!.sees
}

/** The people in the pool that match, the newest first. Null for who does not
 * see the pool. */
export async function listTalentPool(
  viewer: Viewer,
  {
    q = '',
    tag,
    size = PAGE_SIZE,
  }: { q?: string; tag?: string; size?: number } = {},
) {
  if (!(await canSeePool(viewer))) return null
  const db = getDb()
  const matches = and(
    eq(candidate.organizationId, viewer.orgId),
    isInPool(viewer),
    q ? matchesText(q) : undefined,
    tag ? hasTag(viewer.orgId, candidate.id, [tag]) : undefined,
  )
  const [total, rows] = await Promise.all([
    db.$count(candidate, matches),
    db
      .select({
        id: candidate.id,
        candidateId: candidate.id,
        fullName: candidate.fullName,
        email: candidate.email,
        location: candidate.location,
        tags: tagsOf(candidate.id),
        addedAt: sql`${candidate.pooledAt}`.mapWith(candidate.createdAt),
        /** Null when that account was deleted. */
        addedBy: user.name,
      })
      .from(candidate)
      .leftJoin(user, eq(user.id, candidate.pooledBy))
      .where(matches)
      .orderBy(desc(candidate.pooledAt), asc(candidate.id))
      .limit(size),
  ])
  return { rows, total }
}

/** Adds people whom the viewer works with on some job, or nobody when that is
 * not so for one of them. Returns how many were not in the pool yet. */
export const addToPool = (viewer: Viewer, candidateIds: string[]) =>
  getDb().transaction(async (tx) => {
    await holdCandidates(tx, viewer, candidateIds, 'no key update')
    const added = await tx
      .update(candidateTable)
      .set({ pooledAt: sql`now()`, pooledBy: viewer.userId })
      .where(
        and(
          eq(candidateTable.organizationId, viewer.orgId),
          inArray(candidateTable.id, candidateIds),
          isNull(candidateTable.pooledAt),
        ),
      )
      .returning({ id: candidateTable.id })
    return added.length
  })

/** Adds someone by hand, who may be a candidate already. For `keptDetails`, see
 * `savePerson`. */
export async function addPersonToPool(viewer: Viewer, input: Person) {
  if (!(await canSeePool(viewer))) throw new Error(roleRefused)
  return getDb().transaction(async (tx) => {
    const person = await savePerson(tx, viewer.orgId, input, viewer)
    const added = await tx
      .update(candidateTable)
      .set({ pooledAt: sql`now()`, pooledBy: viewer.userId })
      .where(
        and(eq(candidateTable.id, person.id), isNull(candidateTable.pooledAt)),
      )
      .returning({ id: candidateTable.id })
    // Also undoes the changes to their details.
    if (added.length === 0) {
      throw new Error('This person is already in the talent pool.')
    }
    return person
  })
}

/** Takes someone out of the pool. Returns whether the viewer can still see them,
 * because of a job. */
export const removeFromPool = (viewer: Viewer, candidateId: string) =>
  getDb().transaction(async (tx) => {
    await holdCandidates(tx, viewer, [candidateId], 'no key update')
    const [person] = await tx
      .select({
        seesPool: sql<boolean>`${seesPool(viewer)}`,
        hasApplication: hasApplication(viewer.orgId),
        isVisible: sql<boolean>`${hasRightOnCandidate(viewer, 'seeCandidates', candidate.id)}`,
      })
      .from(candidate)
      .where(
        and(
          eq(candidate.id, candidateId),
          eq(candidate.organizationId, viewer.orgId),
        ),
      )
    if (!person?.seesPool) throw new Error(roleRefused)
    // Nobody would find them any more.
    if (!person.hasApplication) {
      throw new Error(
        'They have no application, so they cannot be removed from the talent pool. Owners and admins can delete them.',
      )
    }
    await tx
      .update(candidateTable)
      .set({ pooledAt: null, pooledBy: null })
      .where(eq(candidateTable.id, candidateId))
    return { isVisible: person.isVisible }
  })
