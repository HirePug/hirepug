import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import {
  ADDED_BY_TEAM,
  defaultSources,
  systemSources,
} from '#/lib/application.ts'
import type { SystemSource } from '#/lib/application.ts'
import { keysOf } from '#/lib/jobs.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { source } from '#/server/db/schema.ts'

// Data access for where candidates come from. As everywhere, `orgId` never
// comes from client input.

/** What people see, for queries that left join `source`. */
export const sourceName = sql<string>`coalesce(${source.name}, ${ADDED_BY_TEAM})`

/**
 * Adds the sources that a company starts with. System sources always stay, so
 * a company that has one was here before.
 */
async function addDefaultSources(
  tx: Pick<Tx, '$count' | 'insert'>,
  orgId: string,
) {
  const added = await tx.$count(
    source,
    and(eq(source.organizationId, orgId), eq(source.system, 'careers_page')),
  )
  if (added) return
  await tx
    .insert(source)
    .values([
      ...keysOf(systemSources).map((key) => ({
        organizationId: orgId,
        name: systemSources[key],
        system: key,
      })),
      ...defaultSources.map((name) => ({ organizationId: orgId, name })),
    ])
    // Another request may be adding them at this very moment.
    .onConflictDoNothing()
}

/** All sources of a company, by name. */
export async function listSources(orgId: string) {
  await addDefaultSources(getDb(), orgId)
  return getDb()
    .select({ id: source.id, name: source.name, system: source.system })
    .from(source)
    .where(eq(source.organizationId, orgId))
    .orderBy(asc(sql`lower(${source.name})`))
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
  let isChoice: SQL | undefined
  if (typeof choice === 'string') {
    await addDefaultSources(tx, orgId)
    isChoice = eq(source.system, choice)
  } else if (choice.id) {
    isChoice = and(eq(source.id, choice.id), isNull(source.system))
  } else return undefined
  const [found] = await tx
    .select({ id: source.id, name: source.name })
    .from(source)
    .where(and(eq(source.organizationId, orgId), isChoice))
  if (!found) {
    throw new Error('This source is no longer in the list. Choose another one.')
  }
  return found
}
