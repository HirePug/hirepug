import { eq, ne } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import {
  defaultScorecards,
  reviewDraftSchema,
  reviewSchema,
} from '#/lib/application.ts'
import { initialStages, noTraits, scorecardChanged } from '#/lib/jobs.ts'
import { getDb } from '#/server/db/client.ts'
import { deleteOrganization } from '#/server/db/deletion.ts'
import * as jobs from '#/server/db/jobs.ts'
import { forRole } from '#/server/db/managed-list.ts'
import {
  findOrganization,
  updateDefaultStages,
} from '#/server/db/organizations.ts'
import {
  organization,
  scorecard,
  stage as stageTable,
  user,
} from '#/server/db/schema.ts'
import * as scorecards from '#/server/db/scorecards.ts'
import { createQueueTables } from '../../../test/queue.ts'
import { asOwner, joinAsOwner } from '../../../test/viewer.ts'

let orgA: string
let orgB: string
let ada: string

const { listScorecards } = scorecards
const noLonger = 'This scorecard is no longer in the list. Choose another one.'

async function createOrg(slug: string) {
  const [row] = await getDb()
    .insert(organization)
    .values({ name: slug, slug })
    .returning()
  return row!.id
}

beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  const [person] = await getDb()
    .insert(user)
    .values({ name: 'Ada', email: 'ada@x.com' })
    .returning()
  ada = person!.id
  orgA = await createOrg('org-a')
  orgB = await createOrg('org-b')
  await joinAsOwner(ada, orgA, orgB)
})

const named = async (name: string, orgId = orgA) =>
  (await listScorecards(orgId)).find((row) => row.name === name)!
const stagesNow = async (orgId = orgA) =>
  (await findOrganization(orgId))!.defaultStages

/** Gives a default stage a scorecard, or none, like the settings do. */
async function choose(stageName: string, scorecardId?: string, isUndo = false) {
  const original = await stagesNow()
  const next = original.map((stage) =>
    stage.name === stageName ? { ...stage, scorecardId } : stage,
  )
  await updateDefaultStages(orgA, next, original, isUndo)
}

const create = (title = 'Cook') =>
  jobs.createJob(asOwner(orgA, ada), { ...newJob, title })
const stageOf = async (jobId: string, name = 'Interview') =>
  (await jobs.listStages(asOwner(orgA), jobId)).find(
    (stage) => stage.name === name,
  )!

it('starts with three, once, and does not bring them back', async () => {
  const [first, again] = await Promise.all([
    listScorecards(orgA),
    listScorecards(orgA),
  ])
  expect(first).toEqual(again)
  expect(first.map(({ name, traits }) => ({ name, traits }))).toEqual(
    defaultScorecards,
  )
  for (const { id } of first) await scorecards.deleteScorecard(orgA, id)
  expect(await listScorecards(orgA)).toEqual([])
  expect(await listScorecards(orgB)).toHaveLength(3)
})

it('members do not get how often one is in use', async () => {
  const items = await listScorecards(orgA)
  expect(forRole('member', items).map(({ inUse }) => inUse)).toEqual([
    null,
    null,
    null,
  ])
  expect(forRole('admin', items)[0]).toMatchObject({ inUse: 0 })
})

it('adds, changes, and brings back with its traits and place', async () => {
  await listScorecards(orgA)
  const id = await scorecards.addScorecard(orgA, { name: 'Trial day' })
  expect(await named('Trial day')).toMatchObject({ traits: [], inUse: 0 })
  await scorecards.saveTraits(orgA, id, [' Speed ', 'Care'], [])
  expect((await named('Trial day')).traits).toEqual(['Speed', 'Care'])
  await expect(
    scorecards.saveTraits(orgA, id, [], ['Speed', 'Care']),
  ).rejects.toThrow(noTraits)

  const { id: skills, traits } = await named('Skills interview')
  await scorecards.deleteScorecard(orgA, skills)
  await scorecards.addScorecard(orgA, {
    name: 'Skills interview',
    index: 1,
    archived: false,
    traits,
  })
  expect((await listScorecards(orgA)).map(({ name }) => name)).toEqual([
    'Screening interview',
    'Skills interview',
    'Values interview',
    'Trial day',
  ])
  expect((await named('Skills interview')).traits).toEqual(traits)
})

it('refuses traits that are not valid', async () => {
  const { id, traits } = await named('Skills interview')
  const stage = await stageOf(await create())
  for (const [wrong, message] of [
    [Array.from({ length: 11 }, (_, n) => `${n}`), 'at most 10 traits'],
    [['Speed', ' '], 'Enter a trait.'],
    [['x'.repeat(61)], 'Use at most 60 characters.'],
    [['Speed', 'speed'], 'already on the scorecard'],
  ] as const) {
    for (const attempt of [
      () => scorecards.saveTraits(orgA, id, [...wrong], traits),
      () =>
        jobs.saveStageScorecard(asOwner(orgA, ada), stage.id, [...wrong], []),
    ]) {
      await expect(attempt()).rejects.toThrow(message)
    }
    expect(() =>
      scorecards.addScorecard(orgA, { name: 'New', traits: [...wrong] }),
    ).toThrow(message)
  }
  expect((await named('Skills interview')).traits).toEqual(traits)
})

it('refuses stars and notes that are not valid', () => {
  const works = { trait: 'Speed', stars: 5, note: 'x'.repeat(500) }
  const rating = (ratings: unknown) => ({ verdict: 3, takeaways: '', ratings })
  for (const schema of [reviewSchema, reviewDraftSchema]) {
    expect(schema.parse(rating([works])).ratings).toEqual([works])
    // One that says nothing is left out.
    expect(
      schema.parse(rating([{ ...works, stars: null, note: ' ' }])).ratings,
    ).toEqual([])
    for (const wrong of [
      { ...works, stars: 0 },
      { ...works, stars: 6 },
      { ...works, stars: 2.5 },
      { ...works, note: 'x'.repeat(501) },
      { ...works, trait: ' ' },
      { ...works, trait: 'x'.repeat(61) },
    ]) {
      expect(schema.safeParse(rating([wrong])).success).toBe(false)
    }
    expect(schema.safeParse(rating([works, works])).success).toBe(false)
    expect(schema.safeParse(rating(undefined)).success).toBe(false)
  }
})

it('refuses traits that someone else changed meanwhile', async () => {
  const { id, traits } = await named('Skills interview')
  await scorecards.saveTraits(orgA, id, ['Speed'], traits)
  await expect(
    scorecards.saveTraits(orgA, id, ['Care'], traits),
  ).rejects.toThrow(scorecardChanged)
  expect((await named('Skills interview')).traits).toEqual(['Speed'])

  const viewer = asOwner(orgA, ada)
  const stage = await stageOf(await create())
  await jobs.saveStageScorecard(viewer, stage.id, ['Speed'], [])
  await expect(
    jobs.saveStageScorecard(viewer, stage.id, ['Care'], []),
  ).rejects.toThrow(scorecardChanged)
  await jobs.saveStageScorecard(viewer, stage.id, ['Care'], ['Speed'])
  await jobs.saveStageScorecard(viewer, stage.id, [], ['Care'])
})

it('another organization cannot read, change or use them', async () => {
  const mine = await named('Skills interview')
  const { id: stageId } = await stageOf(await create())
  const before = await listScorecards(orgA)
  for (const attempt of [
    () => scorecards.renameScorecard(orgB, mine.id, 'Stolen'),
    () => scorecards.saveTraits(orgB, mine.id, ['Stolen'], mine.traits),
    () => scorecards.setScorecardArchived(orgB, mine.id, true),
    () => scorecards.deleteScorecard(orgB, mine.id),
    () => scorecards.reorderScorecards(orgB, [mine.id]),
    () => jobs.saveStageScorecard(asOwner(orgB, ada), stageId, ['x'], []),
    () =>
      updateDefaultStages(
        orgB,
        initialStages.map((stage) => ({ ...stage, scorecardId: mine.id })),
        initialStages,
      ),
    () =>
      updateDefaultStages(
        orgB,
        initialStages.map((stage) => ({ ...stage, scorecardId: mine.id })),
        initialStages,
        true,
      ),
  ]) {
    await expect(attempt()).rejects.toThrow()
  }
  expect(await listScorecards(orgA)).toEqual(before)
  expect(await getDb().$count(stageTable, ne(stageTable.scorecard, []))).toBe(0)
  expect(await stagesNow(orgB)).toEqual(initialStages)
  expect((await listScorecards(orgB)).map(({ id }) => id)).not.toContain(
    mine.id,
  )
})

describe('on a default stage', () => {
  it('one cannot be deleted, and an archived one still works', async () => {
    const { id, traits } = await named('Skills interview')
    await choose('Interview', id)
    await choose('Screening', id)
    expect((await named('Skills interview')).inUse).toBe(2)
    await expect(scorecards.deleteScorecard(orgA, id)).rejects.toThrow(
      '"Skills interview" is in use now, so it cannot be deleted.',
    )
    await scorecards.setScorecardArchived(orgA, id, true)
    expect((await stageOf(await create())).scorecard).toEqual(traits)

    // It can stay while the list changes, and come back with Undo only.
    await choose('Screening')
    await choose('Interview')
    await expect(choose('Interview', id)).rejects.toThrow(noLonger)
    await choose('Interview', id, true)
    await choose('Interview')
    await scorecards.deleteScorecard(orgA, id)
    for (const isUndo of [false, true]) {
      await expect(choose('Interview', id, isUndo)).rejects.toThrow(noLonger)
    }
  })

  it('is copied into new jobs, which then go their own way', async () => {
    const { id, traits } = await named('Skills interview')
    await choose('Interview', id)
    const first = await create()
    const second = await create('Baker')
    expect((await stageOf(first)).scorecard).toEqual(traits)
    expect((await stageOf(first, 'Screening')).scorecard).toEqual([])

    await scorecards.saveTraits(orgA, id, ['Speed'], traits)
    const { id: stageId } = await stageOf(first)
    await jobs.saveStageScorecard(
      asOwner(orgA, ada),
      stageId,
      ['Knives', 'Pans'],
      traits,
    )
    expect((await stageOf(first)).scorecard).toEqual(['Knives', 'Pans'])
    expect((await stageOf(second)).scorecard).toEqual(traits)
    expect((await named('Skills interview')).traits).toEqual(['Speed'])
    expect((await stageOf(await create())).scorecard).toEqual(['Speed'])

    const copy = await jobs.duplicateJob(asOwner(orgA, ada), first)
    expect((await stageOf(copy)).scorecard).toEqual(['Knives', 'Pans'])
    expect((await stageOf(copy, 'Screening')).scorecard).toEqual([])
  })

  it('is either chosen or deleted at the same moment, never both', async () => {
    for (let round = 0; round < 10; round++) {
      const id = await scorecards.addScorecard(orgA, {
        name: `Round ${round}`,
        traits: ['Speed'],
      })
      await Promise.allSettled([
        choose('Interview', id),
        scorecards.deleteScorecard(orgA, id),
      ])
      const chosen = (await stagesNow()).some((s) => s.scorecardId === id)
      const exists = (await listScorecards(orgA)).some((row) => row.id === id)
      expect(chosen).toBe(exists)
      await choose('Interview')
    }
  })
})

it('deleting a company leaves none', async () => {
  await choose('Interview', (await named('Skills interview')).id)
  await listScorecards(orgB)
  await createQueueTables()
  await deleteOrganization(orgA, 'org-a')
  expect(
    await getDb()
      .select()
      .from(scorecard)
      .where(eq(scorecard.organizationId, orgA)),
  ).toEqual([])
  expect(await listScorecards(orgB)).toHaveLength(3)
})
