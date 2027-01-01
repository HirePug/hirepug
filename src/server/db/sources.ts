import { and, eq, isNull, sql } from 'drizzle-orm'
import {
  ADDED_BY_TEAM,
  defaultSources,
  sourceNameSchema,
  systemSources,
} from '#/lib/application.ts'
import type { SystemSource } from '#/lib/application.ts'
import { keysOf } from '#/lib/jobs.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { managedList } from '#/server/db/managed-list.ts'
import { applicationTable, organization, source } from '#/server/db/schema.ts'

// Data access for where candidates come from. As everywhere, `orgId` never
// comes from client input.

/** What people see, for queries that left join `source`. */
export const sourceName = sql<string>`coalesce(${source.name}, ${ADDED_BY_TEAM})`

/** System sources always stay, so a company that has one was here before. */
const hasDefaults = (tx: Pick<Tx, '$count'>, orgId: string) =>
  tx.$count(
    source,
    and(eq(source.organizationId, orgId), eq(source.system, 'careers_page')),
  )

/**
 * Makes other changes to the list wait. The first call for an organization
 * adds the sources that a company starts with.
 */
async function lockSources(tx: Tx, orgId: string) {
  await tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, orgId))
    .for('no key update')
  if (await hasDefaults(tx, orgId)) return
  await tx.insert(source).values([
    ...keysOf(systemSources).map((system, position) => ({
      organizationId: orgId,
      name: systemSources[system],
      position,
      system,
    })),
    ...defaultSources.map((name, position) => ({
      organizationId: orgId,
      name,
      position,
    })),
  ])
}

const sources = managedList({
  table: source,
  usedIn: applicationTable,
  usedBy: applicationTable.sourceId,
  isShown: isNull(applicationTable.deletedAt),
  noun: 'source',
  nameSchema: sourceNameSchema,
  system: sql<boolean>`(${source.system} is not null)`,
  lock: lockSources,
})

export const {
  add: addSource,
  rename: renameSource,
  reorder: reorderSources,
  setArchived: setSourceArchived,
  remove: deleteSource,
} = sources

/** All sources, in order: active, archived and by name, then the system's. */
export async function listSources(orgId: string) {
  if (!(await hasDefaults(getDb(), orgId))) {
    await getDb().transaction((tx) => lockSources(tx, orgId))
  }
  return sources.list(orgId)
}

/**
 * The source for a new application: that of the page someone applied on, or
 * the one the team chose, which cannot be a system source.
 */
export async function findSourceForUse(
  tx: Tx,
  orgId: string,
  choice: SystemSource | { id?: string },
) {
  if (typeof choice !== 'string') {
    return choice.id ? sources.lockForUse(tx, orgId, choice.id) : undefined
  }
  if (!(await hasDefaults(tx, orgId))) await lockSources(tx, orgId)
  const [found] = await tx
    .select({ id: source.id, name: source.name })
    .from(source)
    .where(and(eq(source.organizationId, orgId), eq(source.system, choice)))
  return found!
}
