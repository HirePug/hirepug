import { isDeepStrictEqual } from 'node:util'
import { and, eq, sql } from 'drizzle-orm'
import { QueryBuilder } from 'drizzle-orm/pg-core'
import { defaultScorecards, scorecardNameSchema } from '#/lib/application.ts'
import { noTraits, scorecardChanged, traitsSchema } from '#/lib/jobs.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { managedList } from '#/server/db/managed-list.ts'
import { organization, scorecard } from '#/server/db/schema.ts'

// Data access for the scorecards a team can choose from for a stage. As
// everywhere, `orgId` never comes from client input.

/** The default stages that have a scorecard, one row each. */
export const defaultScorecard = new QueryBuilder({ casing: 'snake_case' })
  .select({
    organizationId: organization.id,
    scorecardId: sql<string>`(default_stage->>'scorecardId')::uuid`.as(
      'scorecard_id',
    ),
  })
  .from(organization)
  .innerJoin(
    sql`jsonb_array_elements(${organization.defaultStages}) as default_stage`,
    sql`default_stage ? 'scorecardId'`,
  )
  .as('default_scorecard')

/** The traits without spaces around them, unless one is not valid. */
export function checkTraits(input: string[]) {
  const parsed = traitsSchema.safeParse(input)
  if (!parsed.success) throw new Error(parsed.error.issues[0]!.message)
  return parsed.data
}

/** Makes other changes to the list wait. The first call for an organization adds
 * the default scorecards. */
async function lockScorecards(tx: Tx, orgId: string) {
  const [org] = await tx
    .select({ added: organization.scorecardsAdded })
    .from(organization)
    .where(eq(organization.id, orgId))
    .for('no key update')
  if (!org || org.added) return
  await tx.insert(scorecard).values(
    defaultScorecards.map((values, position) => ({
      ...values,
      organizationId: orgId,
      position,
    })),
  )
  await tx
    .update(organization)
    .set({ scorecardsAdded: true })
    .where(eq(organization.id, orgId))
}

const scorecards = managedList({
  table: scorecard,
  usedIn: defaultScorecard,
  usedBy: defaultScorecard.scorecardId,
  noun: 'scorecard',
  nameSchema: scorecardNameSchema,
  lock: lockScorecards,
})

export const {
  rename: renameScorecard,
  reorder: reorderScorecards,
  setArchived: setScorecardArchived,
  remove: deleteScorecard,
} = scorecards

/** All scorecards, in order, the archived ones last, with their traits. */
export async function listScorecards(orgId: string) {
  const [org] = await getDb()
    .select({ added: organization.scorecardsAdded })
    .from(organization)
    .where(eq(organization.id, orgId))
  if (!org?.added) await getDb().transaction((tx) => lockScorecards(tx, orgId))
  const [items, rows] = await Promise.all([
    scorecards.list(orgId),
    getDb()
      .select({ id: scorecard.id, traits: scorecard.traits })
      .from(scorecard)
      .where(eq(scorecard.organizationId, orgId)),
  ])
  const traits = new Map(rows.map((row) => [row.id, row.traits]))
  // Missing for one that was added or deleted between the two queries.
  return items.map((item) => ({ ...item, traits: traits.get(item.id) ?? [] }))
}

/** Adds one at the end. Undoing a deletion says its place and traits too. */
export const addScorecard = (
  orgId: string,
  input: Omit<Parameters<typeof scorecards.add>[1], 'address'>,
) =>
  scorecards.add(orgId, {
    ...input,
    traits: input.traits && checkTraits(input.traits),
  })

/** `original` is what the change was made to. */
export const saveTraits = (
  orgId: string,
  id: string,
  input: string[],
  original: string[],
) =>
  getDb().transaction(async (tx) => {
    const isIt = and(eq(scorecard.id, id), eq(scorecard.organizationId, orgId))
    const [found] = await tx
      .select({ traits: scorecard.traits })
      .from(scorecard)
      .where(isIt)
      .for('no key update')
    if (!found) throw new Error('This scorecard does not exist any more.')
    if (!isDeepStrictEqual(found.traits, original)) {
      throw new Error(scorecardChanged)
    }
    const traits = checkTraits(input)
    if (traits.length === 0) throw new Error(noTraits)
    await tx.update(scorecard).set({ traits }).where(isIt)
  })
