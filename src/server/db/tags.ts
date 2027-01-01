import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import type { Column } from 'drizzle-orm'
import { tagNameSchema } from '#/lib/application.ts'
import { roleRefused } from '#/lib/jobs.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { hasRightOnPerson } from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import { lockOrganization, managedList } from '#/server/db/managed-list.ts'
import { candidate, candidateTag, tag } from '#/server/db/schema.ts'

// Data access for the tags of candidates. As everywhere, `orgId` never comes
// from client input.

const tags = managedList({
  table: tag,
  usedIn: candidateTag,
  usedBy: candidateTag.tagId,
  isShown: sql`${candidateTag.candidateId} in (select ${candidate.id} from ${candidate})`,
  noun: 'tag',
  nameSchema: tagNameSchema,
})

export const {
  add: addTag,
  rename: renameTag,
  reorder: reorderTags,
  setArchived: setTagArchived,
  remove: deleteTag,
} = tags

/** All tags, in order, the archived ones after the others. `isShown` is whether
 * someone whom the viewer can see has it. */
export async function listTags(viewer: Viewer) {
  const [items, shown] = await Promise.all([
    tags.list(viewer.orgId),
    getDb()
      .selectDistinct({ id: candidateTag.tagId })
      .from(candidateTag)
      .innerJoin(candidate, eq(candidate.id, candidateTag.candidateId))
      .where(
        and(
          eq(candidateTag.organizationId, viewer.orgId),
          hasRightOnPerson(viewer, 'seeCandidates'),
        ),
      ),
  ])
  const ids = new Set(shown.map(({ id }) => id))
  return items.map((item) => ({ ...item, isShown: ids.has(item.id) }))
}

/** The tags of a person in the order of the list, for a column with their id.
 * Twice `sql`, or Drizzle leaves out the tables in a query on one table. */
export const tagsOf = (candidateId: Column) =>
  sql<{ id: string; name: string }[]>`${sql`(
    select coalesce(
      json_agg(json_build_object('id', ${tag.id}, 'name', ${tag.name}) order by ${tag.archived}, ${tag.position}, lower(${tag.name})),
      '[]'
    )
    from ${candidateTag} inner join ${tag} on ${tag.id} = ${candidateTag.tagId}
    where ${candidateTag.candidateId} = ${candidateId}
  )`}`

/** Fails unless the viewer may work with all of these people, on at least one
 * job of each, or because they are in the talent pool. They then stay until `tx`
 * ends. */
export async function holdCandidates(
  tx: Tx,
  viewer: Viewer,
  ids: string[],
  lock: 'key share' | 'no key update' = 'key share',
) {
  const people = await tx
    .select({
      canWork: sql<boolean>`${hasRightOnPerson(viewer, 'workWithCandidates')}`,
    })
    .from(candidate)
    .where(
      and(
        eq(candidate.organizationId, viewer.orgId),
        inArray(candidate.id, ids),
        hasRightOnPerson(viewer, 'seeCandidates'),
      ),
    )
    // Always in the same order, so two changes cannot block each other.
    .orderBy(asc(candidate.id))
    .for(lock)
  if (people.length !== new Set(ids).size) {
    throw new Error('This candidate does not exist.')
  }
  if (!people.every(({ canWork }) => canWork)) throw new Error(roleRefused)
}

/** The active tag with this name, or a new one at the end of the list. */
async function findOrAdd(tx: Tx, orgId: string, name: string) {
  const [found] = await tx
    .select({ id: tag.id, name: tag.name })
    .from(tag)
    .where(
      and(
        eq(tag.organizationId, orgId),
        eq(sql`lower(${tag.name})`, sql`lower(${name.trim()})`),
        eq(tag.archived, false),
      ),
    )
  return found ?? tags.insert(tx, orgId, { name })
}

/** Gives people a tag from the list, or one with a name, which is added if it is
 * new. Returns the tag, and how many did not have it yet. */
export const tagCandidates = (
  viewer: Viewer,
  candidateIds: string[],
  choice: { id: string } | { name: string },
) =>
  getDb().transaction(async (tx) => {
    // First, in the same order as the time limit for candidates and deleting a
    // company. Teammates who tag the same people at once wait for each other.
    await lockOrganization(tx, viewer.orgId)
    await holdCandidates(tx, viewer, candidateIds)
    const chosen =
      'name' in choice
        ? await findOrAdd(tx, viewer.orgId, choice.name)
        : await tags.lockForUse(tx, viewer.orgId, choice.id)
    const added = await tx
      .insert(candidateTag)
      .values(
        candidateIds.map((candidateId) => ({
          organizationId: viewer.orgId,
          candidateId,
          tagId: chosen.id,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: candidateTag.candidateId })
    return { ...chosen, added: added.length }
  })

export const untagCandidate = (
  viewer: Viewer,
  candidateId: string,
  tagId: string,
) =>
  getDb().transaction(async (tx) => {
    await holdCandidates(tx, viewer, [candidateId])
    await tx
      .delete(candidateTag)
      .where(
        and(
          eq(candidateTag.organizationId, viewer.orgId),
          eq(candidateTag.candidateId, candidateId),
          eq(candidateTag.tagId, tagId),
        ),
      )
  })
