import { and, asc, count, eq, ne, not, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { z } from 'zod'
import type { Address } from '#/lib/address.ts'
import { isArchived } from '#/lib/application.ts'
import type { EventTemplateDetails } from '#/lib/interviews.ts'
import { canManage } from '#/lib/schemas.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { organization } from '#/server/db/schema.ts'
import type { eventTemplateUse } from '#/server/db/event-templates.ts'
import type { defaultScorecard } from '#/server/db/scorecards.ts'
import type {
  applicationTable,
  candidateTag,
  department,
  eventTemplate,
  job,
  location,
  rejectionReason,
  scorecard,
  source,
  tag,
} from '#/server/db/schema.ts'

/** Makes other changes to the lists of a company wait. */
export async function lockOrganization(tx: Tx, orgId: string) {
  await tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, orgId))
    .for('no key update')
}

/**
 * A list for a member of the team with this role in the company. How many
 * applications or people have an item includes those of jobs whose candidates a
 * member cannot see, so it is null for them.
 */
export const forRole = <T extends { inUse: number }>(
  role: string,
  items: T[],
) =>
  items.map((item) => ({
    ...item,
    inUse: canManage(role) ? item.inUse : null,
  }))

/**
 * Data access for a list that a company manages in the settings, and that its
 * applications, jobs or candidates have. As everywhere, `orgId` never comes from client
 * input.
 */
export function managedList({
  table,
  usedIn,
  usedBy,
  isShown,
  noun,
  nameSchema,
  system,
  lock = lockOrganization,
}: {
  table:
    | typeof rejectionReason
    | typeof source
    | typeof department
    | typeof location
    | typeof tag
    | typeof scorecard
    | typeof eventTemplate
  /** What has the items. */
  usedIn:
    | typeof applicationTable
    | typeof job
    | typeof candidateTag
    | typeof defaultScorecard
    | typeof eventTemplateUse
  /** Its column that points to an item. */
  usedBy:
    | typeof applicationTable.rejectedReasonId
    | typeof applicationTable.sourceId
    | typeof job.departmentId
    | typeof job.locationId
    | typeof candidateTag.tagId
    | typeof defaultScorecard.scorecardId
    | typeof eventTemplateUse.eventTemplateId
  /** For what can be in Recently deleted: whether a row of `usedIn` is not. */
  isShown?: SQL
  /** Such as "reason". */
  noun: string
  nameSchema: z.ZodType<string>
  /** Which items are HirePug's own. The team can only rename those. */
  system?: SQL<boolean>
  /**
   * Makes other changes to the list wait. For a list with default items, the
   * first call for an organization adds them.
   */
  lock?: (tx: Tx, orgId: string) => Promise<void>
}) {
  const isItem = (orgId: string, id: string) =>
    and(eq(table.id, id), eq(table.organizationId, orgId))
  /** Everything but renaming is only for the items that are not HirePug's. */
  const isOwn = system && not(system)
  const changed = () =>
    new Error(
      'Someone else changed this list, so this was not saved. The list now shows theirs.',
    )
  const gone = () => new Error(`This ${noun} does not exist any more.`)

  /**
   * All items, in order, the archived ones after the others and by name.
   * HirePug's own come last.
   */
  function list(orgId: string) {
    return getDb()
      .select({
        id: table.id,
        name: table.name,
        archived: table.archived,
        system: system ?? sql<boolean>`false`,
        inUse: count(usedBy),
      })
      .from(table)
      .leftJoin(
        usedIn,
        and(
          sql`${usedBy} = ${table.id} and ${usedIn.organizationId} = ${orgId}`,
          isShown,
        ),
      )
      .where(eq(table.organizationId, orgId))
      .groupBy(table.id)
      .orderBy(
        ...(system ? [asc(system)] : []),
        asc(table.archived),
        asc(table.position),
        asc(sql`lower(${table.name})`),
      )
  }

  /**
   * The item to give to an application or a job. Archiving and deleting it wait.
   * Undo can bring back an archived one.
   */
  async function lockForUse(tx: Tx, orgId: string, id: string, isUndo = false) {
    const [item] = await tx
      .select({ id: table.id, name: table.name })
      .from(table)
      .where(
        and(
          isItem(orgId, id),
          isOwn,
          isUndo ? undefined : eq(table.archived, false),
        ),
      )
      .for('share')
    if (!item) {
      throw new Error(
        `This ${noun} is no longer in the list. Choose another one.`,
      )
    }
    return item
  }

  /** The name without spaces around it, unless it is not valid or taken. */
  async function checkName(tx: Tx, orgId: string, input: string, id?: string) {
    const parsed = nameSchema.safeParse(input)
    if (!parsed.success) throw new Error(parsed.error.issues[0]!.message)
    const [taken] = await tx
      .select({ name: table.name, archived: table.archived })
      .from(table)
      .where(
        and(
          eq(table.organizationId, orgId),
          eq(sql`lower(${table.name})`, sql`lower(${parsed.data})`),
          id ? ne(table.id, id) : undefined,
        ),
      )
    if (taken) {
      throw new Error(
        taken.archived
          ? isArchived(noun, taken.name)
          : `There is already ${/^[aeiou]/.test(noun) ? 'an' : 'a'} ${noun} called "${taken.name}".`,
      )
    }
    return parsed.data
  }

  async function activeIds(tx: Tx, orgId: string) {
    const rows = await tx
      .select({ id: table.id })
      .from(table)
      .where(
        and(eq(table.organizationId, orgId), isOwn, eq(table.archived, false)),
      )
      .orderBy(asc(table.position), asc(sql`lower(${table.name})`))
    return rows.map((row) => row.id)
  }

  async function savePositions(tx: Tx, ids: string[]) {
    for (const [position, id] of ids.entries()) {
      await tx.update(table).set({ position }).where(eq(table.id, id))
    }
  }

  /** Puts an active item at a place in the list, or at the end. */
  async function place(tx: Tx, orgId: string, id: string, index = Infinity) {
    const ids = (await activeIds(tx, orgId)).filter((other) => other !== id)
    ids.splice(index, 0, id)
    await savePositions(tx, ids)
  }

  type NewItem = {
    name: string
    index?: number
    archived?: boolean
    /** Only for a location. */
    address?: Address
    /** Only for a scorecard. */
    traits?: string[]
    /** Only for an event template. */
    details?: EventTemplateDetails
  }

  /** Adds an item at the end. Undoing a deletion says where it was instead. */
  const add = (orgId: string, input: NewItem) =>
    getDb().transaction(async (tx) => {
      await lock(tx, orgId)
      return (await insert(tx, orgId, input)).id
    })

  /** The same as a part of `tx`, which has made other changes wait. */
  async function insert(tx: Tx, orgId: string, input: NewItem) {
    const [row] = await tx
      .insert(table)
      .values({
        organizationId: orgId,
        name: await checkName(tx, orgId, input.name),
        position: 0,
        archived: input.archived,
        ...input.address,
        ...(input.traits && { traits: input.traits }),
        ...input.details,
      })
      .returning({ id: table.id, name: table.name })
    if (!input.archived) await place(tx, orgId, row!.id, input.index)
    return row!
  }

  function rename(orgId: string, id: string, input: string) {
    return getDb().transaction(async (tx) => {
      await lock(tx, orgId)
      const name = await checkName(tx, orgId, input, id)
      const rows = await tx
        .update(table)
        .set({ name })
        .where(isItem(orgId, id))
        .returning({ id: table.id })
      if (rows.length === 0) throw gone()
    })
  }

  /** Puts the active items in the order of `ids`, which must list them all. */
  function reorder(orgId: string, ids: string[]) {
    return getDb().transaction(async (tx) => {
      await lock(tx, orgId)
      const known = new Set(await activeIds(tx, orgId))
      if (
        ids.length !== known.size ||
        new Set(ids).size !== ids.length ||
        !ids.every((id) => known.has(id))
      ) {
        throw changed()
      }
      await savePositions(tx, ids)
    })
  }

  /** Archives an item, or restores it to the end or a place in the list. */
  function setArchived(
    orgId: string,
    id: string,
    archived: boolean,
    index?: number,
  ) {
    return getDb().transaction(async (tx) => {
      await lock(tx, orgId)
      const rows = await tx
        .update(table)
        .set({ archived, position: 0 })
        .where(and(isItem(orgId, id), isOwn, ne(table.archived, archived)))
        .returning({ id: table.id })
      if (rows.length === 0) throw changed()
      if (!archived) await place(tx, orgId, id, index)
    })
  }

  /** Deletes an item that nothing has. */
  function remove(orgId: string, id: string) {
    return getDb().transaction(async (tx) => {
      await lock(tx, orgId)
      const [item] = await tx
        .select({ name: table.name, archived: table.archived })
        .from(table)
        .where(and(isItem(orgId, id), isOwn))
        // Waits for anything with this item that is being saved.
        .for('update')
      if (!item) throw gone()
      const isUsed = sql`${usedBy} = ${id}`
      if (await tx.$count(usedIn, isUsed)) {
        const refusal = (await tx.$count(usedIn, and(isUsed, isShown)))
          ? `"${item.name}" is in use now, so it cannot be deleted.`
          : `Only candidates in Recently deleted have “${item.name}”, so it cannot be deleted yet.`
        throw new Error(
          refusal + (item.archived ? '' : ' You can archive it instead.'),
        )
      }
      await tx.delete(table).where(isItem(orgId, id))
    })
  }

  return { list, lockForUse, add, insert, rename, reorder, setArchived, remove }
}
