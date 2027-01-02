import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import {
  defaultEventTemplates,
  eventTemplateChanged,
} from '#/lib/interviews.ts'
import { initialStages } from '#/lib/jobs.ts'
import { getDb } from '#/server/db/client.ts'
import { deleteOrganization } from '#/server/db/deletion.ts'
import * as eventTemplates from '#/server/db/event-templates.ts'
import * as jobs from '#/server/db/jobs.ts'
import { forRole } from '#/server/db/managed-list.ts'
import {
  findOrganization,
  updateDefaultStages,
} from '#/server/db/organizations.ts'
import { eventTemplate, organization, user } from '#/server/db/schema.ts'
import { createQueueTables } from '../../../test/queue.ts'
import { asOwner, joinAsOwner } from '../../../test/viewer.ts'

let orgA: string
let orgB: string
let ada: string

const { listEventTemplates, saveEventTemplateDetails } = eventTemplates
const noLonger =
  'This event template is no longer in the list. Choose another one.'
const empty = { location: '', instructions: '', includeCandidate: true }
const debrief = {
  durationMinutes: 15,
  locationType: 'address' as const,
  location: 'Kitchen',
  instructions: 'Bring your notes.',
  includeCandidate: false,
}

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
  (await listEventTemplates(orgId)).find((row) => row.name === name)!
const stagesNow = async (orgId = orgA) =>
  (await findOrganization(orgId))!.defaultStages

/** Gives a default stage an event template, or none, like the settings do. */
async function choose(stageName: string, id?: string, isUndo = false) {
  const original = await stagesNow()
  const next = original.map((stage) =>
    stage.name === stageName ? { ...stage, eventTemplateId: id } : stage,
  )
  await updateDefaultStages(orgA, next, original, isUndo)
}

const create = () =>
  jobs.createJob(asOwner(orgA, ada), { ...newJob, title: 'Cook' })
const stageOf = async (jobId: string, name = 'Interview') =>
  (await jobs.listStages(asOwner(orgA), jobId)).find(
    (stage) => stage.name === name,
  )!

it('starts with three, once, and does not bring them back', async () => {
  const [first, again] = await Promise.all([
    listEventTemplates(orgA),
    listEventTemplates(orgA),
  ])
  expect(first).toEqual(again)
  expect(first.map(({ name, details }) => ({ name, ...details }))).toEqual(
    defaultEventTemplates.map((row) => ({ ...row, ...empty })),
  )
  expect(forRole('member', first)[0]).toMatchObject({ inUse: null })
  for (const { id } of first) await eventTemplates.deleteEventTemplate(orgA, id)
  expect(await listEventTemplates(orgA)).toEqual([])
  expect(await listEventTemplates(orgB)).toHaveLength(3)
})

it('adds, changes, and brings back with its details and place', async () => {
  const { id: phone } = await named('Phone screen')
  const id = await eventTemplates.addEventTemplate(orgA, { name: 'Debrief' })
  const { details } = await named('Debrief')
  expect(details).toEqual({
    durationMinutes: 60,
    locationType: 'video',
    ...empty,
  })
  await expect(
    eventTemplates.addEventTemplate(orgA, { name: 'debrief' }),
  ).rejects.toThrow('There is already an event template called "Debrief".')
  await saveEventTemplateDetails(orgA, id, debrief, details)
  expect((await named('Debrief')).details).toEqual(debrief)
  await expect(
    saveEventTemplateDetails(orgA, id, details, details),
  ).rejects.toThrow(eventTemplateChanged)

  await eventTemplates.deleteEventTemplate(orgA, id)
  await eventTemplates.addEventTemplate(orgA, {
    name: 'Debrief',
    index: 1,
    details: debrief,
  })
  await eventTemplates.setEventTemplateArchived(orgA, phone, true)
  expect(
    (await listEventTemplates(orgA)).map(({ name, archived }) => [
      name,
      archived,
    ]),
  ).toEqual([
    ['Debrief', false],
    ['Video interview', false],
    ['On-site interview', false],
    ['Phone screen', true],
  ])
  expect((await named('Debrief')).details).toEqual(debrief)
})

describe('on a stage', () => {
  it('counts default stages and those of all jobs, and then stays', async () => {
    const { id } = await named('Phone screen')
    await choose('Applied', id)
    await choose('Hired', id)
    const jobId = await create()
    expect((await stageOf(jobId, 'Applied')).eventTemplate).toEqual({
      id,
      name: 'Phone screen',
      archived: false,
    })
    expect((await stageOf(jobId)).eventTemplate).toBeNull()
    expect((await named('Phone screen')).inUse).toBe(4)
    await jobs.duplicateJob(asOwner(orgA, ada), jobId)
    expect((await named('Phone screen')).inUse).toBe(6)

    await choose('Applied')
    await choose('Hired')
    expect((await named('Phone screen')).inUse).toBe(4)
    await expect(eventTemplates.deleteEventTemplate(orgA, id)).rejects.toThrow(
      '"Phone screen" is in use now, so it cannot be deleted. You can archive it instead.',
    )
  })

  it('an archived one works, but only Undo can choose it', async () => {
    const viewer = asOwner(orgA, ada)
    const { id } = await named('Phone screen')
    const stage = await stageOf(await create())
    await jobs.saveStageEventTemplate(viewer, stage.id, id, null)
    await eventTemplates.setEventTemplateArchived(orgA, id, true)
    expect((await stageOf(await create())).eventTemplate).toBeNull()
    await jobs.saveStageEventTemplate(viewer, stage.id, null, id)
    await expect(
      jobs.saveStageEventTemplate(viewer, stage.id, id, null),
    ).rejects.toThrow(noLonger)
    await expect(choose('Interview', id)).rejects.toThrow(noLonger)
    await jobs.saveStageEventTemplate(viewer, stage.id, id, null, true)
    await choose('Interview', id, true)
    expect((await stageOf(await create())).eventTemplate?.archived).toBe(true)
    // A teammate was faster.
    await expect(
      jobs.saveStageEventTemplate(viewer, stage.id, null, null),
    ).rejects.toThrow('Someone else changed this stage')
  })

  it('is either chosen or deleted at the same moment, never both', async () => {
    const jobId = await create()
    const stage = await stageOf(jobId)
    for (let round = 0; round < 10; round++) {
      const id = await eventTemplates.addEventTemplate(orgA, {
        name: `Round ${round}`,
      })
      const { eventTemplate: before } = await stageOf(jobId)
      await Promise.allSettled([
        jobs.saveStageEventTemplate(
          asOwner(orgA, ada),
          stage.id,
          id,
          before?.id ?? null,
        ),
        eventTemplates.deleteEventTemplate(orgA, id),
      ])
      const chosen = (await stageOf(jobId)).eventTemplate?.id === id
      const exists = (await listEventTemplates(orgA)).some(
        (row) => row.id === id,
      )
      expect(chosen).toBe(exists)
    }
  })
})

it('another organization cannot read, change or use them', async () => {
  const mine = await named('Phone screen')
  const before = await listEventTemplates(orgA)
  const theirs = await jobs.createJob(asOwner(orgB, ada), {
    ...newJob,
    title: 'Cook',
  })
  const [stage] = await jobs.listStages(asOwner(orgB, ada), theirs)
  const withMine = initialStages.map((row) => ({
    ...row,
    eventTemplateId: mine.id,
  }))
  for (const attempt of [
    () => eventTemplates.renameEventTemplate(orgB, mine.id, 'Stolen'),
    () => saveEventTemplateDetails(orgB, mine.id, debrief, mine.details),
    () => eventTemplates.setEventTemplateArchived(orgB, mine.id, true),
    () => eventTemplates.deleteEventTemplate(orgB, mine.id),
    () => eventTemplates.reorderEventTemplates(orgB, [mine.id]),
    () => updateDefaultStages(orgB, withMine, initialStages),
    () => updateDefaultStages(orgB, withMine, initialStages, true),
    ...[false, true].map(
      (isUndo) => () =>
        jobs.saveStageEventTemplate(
          asOwner(orgB, ada),
          stage!.id,
          mine.id,
          null,
          isUndo,
        ),
    ),
    () =>
      jobs.saveStageEventTemplate(asOwner(orgA, ada), stage!.id, mine.id, null),
  ]) {
    await expect(attempt()).rejects.toThrow()
  }
  expect(await listEventTemplates(orgA)).toEqual(before)
  expect((await listEventTemplates(orgB)).map(({ id }) => id)).not.toContain(
    mine.id,
  )
})

it('deleting a company leaves none', async () => {
  await choose('Interview', (await named('Phone screen')).id)
  await create()
  await listEventTemplates(orgB)
  await createQueueTables()
  await deleteOrganization(orgA, 'org-a')
  const left = (orgId: string) =>
    getDb().$count(eventTemplate, eq(eventTemplate.organizationId, orgId))
  expect(await left(orgA)).toBe(0)
  expect(await left(orgB)).toBe(3)
})
