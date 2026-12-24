import { and, asc, count, eq, ne, sql } from 'drizzle-orm'
import { defaultRejectionReasons, reasonNameSchema } from '#/lib/application.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import {
  application,
  organization,
  rejectionReason,
} from '#/server/db/schema.ts'

// Data access for the reasons a team can choose from when it rejects someone.
// As everywhere, `orgId` never comes from client input.

/**
 * The reason and the details of a rejection as one text, for queries that join
 * `rejectionReason`. The same as `rejectionText`, which is for the timeline.
 */
export const rejectedReason = sql<
  string | null
>`nullif(concat_ws(': ', ${rejectionReason.name}, ${application.rejectedDetails}), '')`

export const rejectionText = (name?: string, details?: string) =>
  [name, details].filter(Boolean).join(': ')

const isReason = (orgId: string, reasonId: string) =>
  and(
    eq(rejectionReason.id, reasonId),
    eq(rejectionReason.organizationId, orgId),
  )

/**
 * Makes other changes to the list wait. The first call for an organization
 * adds the default reasons.
 */
async function lockReasons(tx: Tx, orgId: string) {
  const [org] = await tx
    .select({ added: organization.rejectionReasonsAdded })
    .from(organization)
    .where(eq(organization.id, orgId))
    .for('no key update')
  if (!org || org.added) return
  await tx.insert(rejectionReason).values(
    defaultRejectionReasons.map((name, position) => ({
      organizationId: orgId,
      name,
      position,
    })),
  )
  await tx
    .update(organization)
    .set({ rejectionReasonsAdded: true })
    .where(eq(organization.id, orgId))
}

/** All reasons, in order, the archived ones last and by name. */
export async function listReasons(orgId: string) {
  const [org] = await getDb()
    .select({ added: organization.rejectionReasonsAdded })
    .from(organization)
    .where(eq(organization.id, orgId))
  if (!org?.added) await getDb().transaction((tx) => lockReasons(tx, orgId))
  return getDb()
    .select({
      id: rejectionReason.id,
      name: rejectionReason.name,
      archived: rejectionReason.archived,
      inUse: count(application.id),
    })
    .from(rejectionReason)
    .leftJoin(
      application,
      and(
        eq(application.rejectedReasonId, rejectionReason.id),
        eq(application.organizationId, orgId),
      ),
    )
    .where(eq(rejectionReason.organizationId, orgId))
    .groupBy(rejectionReason.id)
    .orderBy(
      asc(rejectionReason.archived),
      asc(rejectionReason.position),
      asc(sql`lower(${rejectionReason.name})`),
    )
}

/** The reason to reject someone with. Archiving and deleting it wait. */
export async function lockReasonForUse(
  tx: Tx,
  orgId: string,
  reasonId: string,
) {
  const [reason] = await tx
    .select({ name: rejectionReason.name })
    .from(rejectionReason)
    .where(and(isReason(orgId, reasonId), eq(rejectionReason.archived, false)))
    .for('share')
  if (!reason) {
    throw new Error('This reason is no longer in the list. Choose another one.')
  }
  return reason
}

/** The name without spaces around it, unless it is not valid or taken. */
async function checkName(
  tx: Tx,
  orgId: string,
  input: string,
  reasonId?: string,
) {
  const parsed = reasonNameSchema.safeParse(input)
  if (!parsed.success) throw new Error(parsed.error.issues[0]!.message)
  const [taken] = await tx
    .select({ name: rejectionReason.name, archived: rejectionReason.archived })
    .from(rejectionReason)
    .where(
      and(
        eq(rejectionReason.organizationId, orgId),
        eq(sql`lower(${rejectionReason.name})`, sql`lower(${parsed.data})`),
        reasonId ? ne(rejectionReason.id, reasonId) : undefined,
      ),
    )
  if (taken) {
    throw new Error(
      taken.archived
        ? `There is already an archived reason called "${taken.name}". You can restore it.`
        : `There is already a reason called "${taken.name}".`,
    )
  }
  return parsed.data
}

async function activeIds(tx: Tx, orgId: string) {
  const rows = await tx
    .select({ id: rejectionReason.id })
    .from(rejectionReason)
    .where(
      and(
        eq(rejectionReason.organizationId, orgId),
        eq(rejectionReason.archived, false),
      ),
    )
    .orderBy(asc(rejectionReason.position))
  return rows.map((row) => row.id)
}

async function savePositions(tx: Tx, ids: string[]) {
  for (const [position, id] of ids.entries()) {
    await tx
      .update(rejectionReason)
      .set({ position })
      .where(eq(rejectionReason.id, id))
  }
}

/** Puts an active reason at a place in the list, or at the end. */
async function place(
  tx: Tx,
  orgId: string,
  reasonId: string,
  index = Infinity,
) {
  const ids = (await activeIds(tx, orgId)).filter((id) => id !== reasonId)
  ids.splice(index, 0, reasonId)
  await savePositions(tx, ids)
}

/** Adds a reason at the end. Undoing a deletion says where it was instead. */
export function addReason(
  orgId: string,
  input: { name: string; index?: number; archived?: boolean },
) {
  return getDb().transaction(async (tx) => {
    await lockReasons(tx, orgId)
    const [row] = await tx
      .insert(rejectionReason)
      .values({
        organizationId: orgId,
        name: await checkName(tx, orgId, input.name),
        position: 0,
        archived: input.archived,
      })
      .returning({ id: rejectionReason.id })
    if (!input.archived) await place(tx, orgId, row!.id, input.index)
    return row!.id
  })
}

const gone = () => new Error('This reason does not exist any more.')

export function renameReason(orgId: string, reasonId: string, input: string) {
  return getDb().transaction(async (tx) => {
    await lockReasons(tx, orgId)
    const name = await checkName(tx, orgId, input, reasonId)
    const rows = await tx
      .update(rejectionReason)
      .set({ name })
      .where(isReason(orgId, reasonId))
      .returning({ id: rejectionReason.id })
    if (rows.length === 0) throw gone()
  })
}

/** Puts the active reasons in the order of `ids`, which must list them all. */
export function reorderReasons(orgId: string, ids: string[]) {
  return getDb().transaction(async (tx) => {
    await lockReasons(tx, orgId)
    const known = new Set(await activeIds(tx, orgId))
    if (
      ids.length !== known.size ||
      new Set(ids).size !== ids.length ||
      !ids.every((id) => known.has(id))
    ) {
      throw new Error('Someone else changed this list. Try again.')
    }
    await savePositions(tx, ids)
  })
}

/** Archives a reason, or restores it to the end or a place in the list. */
export function setReasonArchived(
  orgId: string,
  reasonId: string,
  archived: boolean,
  index?: number,
) {
  return getDb().transaction(async (tx) => {
    await lockReasons(tx, orgId)
    const rows = await tx
      .update(rejectionReason)
      .set({ archived, position: 0 })
      .where(
        and(isReason(orgId, reasonId), ne(rejectionReason.archived, archived)),
      )
      .returning({ id: rejectionReason.id })
    if (rows.length === 0) {
      throw new Error('Someone else changed this list. Try again.')
    }
    if (!archived) await place(tx, orgId, reasonId, index)
  })
}

/** Deletes a reason that no application has. */
export function deleteReason(orgId: string, reasonId: string) {
  return getDb().transaction(async (tx) => {
    await lockReasons(tx, orgId)
    const [reason] = await tx
      .select({
        name: rejectionReason.name,
        archived: rejectionReason.archived,
      })
      .from(rejectionReason)
      .where(isReason(orgId, reasonId))
      // Waits for a rejection with this reason that is being saved.
      .for('update')
    if (!reason) throw gone()
    if (
      await tx.$count(application, eq(application.rejectedReasonId, reasonId))
    ) {
      throw new Error(
        `"${reason.name}" is in use now, so it cannot be deleted.${reason.archived ? '' : ' You can archive it instead.'}`,
      )
    }
    await tx.delete(rejectionReason).where(isReason(orgId, reasonId))
  })
}
