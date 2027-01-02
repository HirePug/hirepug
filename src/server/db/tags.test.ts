import { eq } from 'drizzle-orm'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { roleRefused } from '#/lib/jobs.ts'
import type { JobRole } from '#/lib/jobs.ts'
import { exportCandidate } from '#/server/candidate-export.ts'
import type { ApplicationConditions } from '#/lib/application.ts'
import * as applications from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import {
  deleteExpiredCandidates,
  deleteOrganization,
  removeSampleData,
  setRetention,
} from '#/server/db/deletion.ts'
import { exportApplications, exportCandidates } from '#/server/db/exports.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import { forRole } from '#/server/db/managed-list.ts'
import { createSampleJob } from '#/server/db/sample-job.ts'
import {
  activity,
  candidate,
  candidateTag,
  jobMember,
  member,
  organization,
  tag,
  user,
} from '#/server/db/schema.ts'
import * as tags from '#/server/db/tags.ts'
import { samePeriod, daysPass, deleteForGood } from '../../../test/deletion.ts'
import { createQueueTables } from '../../../test/queue.ts'

let orgA: string
let orgB: string
let ada: Viewer
let spy: Viewer
let cook: string
let waiter: string

const { listTags, tagCandidates, untagCandidate } = tags

async function join(orgId: string, name: string, role: string) {
  const [person] = await getDb()
    .insert(user)
    .values({ name, email: `${name}@x.com` })
    .returning()
  const userId = person!.id
  await getDb().insert(member).values({ organizationId: orgId, userId, role })
  return { orgId, userId, role }
}

async function createOrg(slug: string) {
  const [row] = await getDb()
    .insert(organization)
    .values({ name: slug, slug })
    .returning()
  return row!.id
}

const putOn = (jobId: string, { orgId, userId }: Viewer, role: JobRole) =>
  getDb()
    .insert(jobMember)
    .values({ organizationId: orgId, jobId, userId, role })

/** Returns the ids of the application and the person. */
async function apply(name: string, jobId = cook, viewer = ada) {
  const { id } = await applications.createApplication(viewer.orgId, jobId, {
    fullName: name,
    email: `${name}@example.com`,
    phone: null,
    linkedinUrl: null,
    coverLetter: null,
    source: {},
    consentGivenAt: null,
    addedBy: viewer,
    resume: null,
    answers: [],
  })
  const found = await applications.findApplication(viewer, id)
  return { id, candidateId: found!.candidate.id }
}

const filter = { q: '' } as const
const listed = async (viewer: Viewer, conditions = {}) =>
  (
    await applications.listApplications(viewer, {
      ...filter,
      page: 1,
      ...conditions,
    })
  ).rows
const find = async (name: string, viewer = ada) =>
  (await listTags(viewer)).find((row) => row.name === name)!
const namesOf = (row?: { tags: { name: string }[] }) =>
  row?.tags.map(({ name }) => name)

beforeAll(createQueueTables)
beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  orgA = await createOrg('a')
  orgB = await createOrg('b')
  ada = await join(orgA, 'ada', 'owner')
  spy = await join(orgB, 'spy', 'owner')
  cook = await jobs.createJob(ada, { ...newJob, title: 'Cook' })
  waiter = await jobs.createJob(ada, { ...newJob, title: 'Waiter' })
})

it('shows a tag wherever the person is, in the order of the list', async () => {
  const first = await apply('grace')
  const second = await apply('grace', waiter)
  await apply('alan')
  const { candidateId } = first
  expect(second.candidateId).toBe(candidateId)
  await tags.addTag(orgA, { name: 'Freelancer' })
  await tagCandidates(ada, [candidateId], { name: ' Speaks Dutch ' })
  await tagCandidates(ada, [candidateId], await find('Freelancer'))

  const expected = ['Freelancer', 'Speaks Dutch']
  const everywhere = async () => [
    ...(await listed(ada))
      .filter((row) => row.candidateId === candidateId)
      .map(namesOf),
    namesOf((await listed(ada, { jobId: waiter, tab: 'active' }))[0]),
    namesOf((await applications.listPipeline(ada, waiter))[0]),
    namesOf(await applications.findCandidate(ada, candidateId)),
    namesOf(await applications.findApplication(ada, first.id)),
    namesOf(await applications.findApplication(ada, second.id)),
  ]
  expect(await everywhere()).toEqual(Array.from({ length: 7 }, () => expected))
  expect(namesOf((await listed(ada, { q: 'alan' }))[0])).toEqual([])

  const [free, dutch] = await listTags(ada)
  await tags.reorderTags(orgA, [dutch!.id, free!.id])
  await tags.renameTag(orgA, free!.id, 'Self-employed')
  expect((await everywhere()).at(-1)).toEqual(['Speaks Dutch', 'Self-employed'])
  await untagCandidate(ada, candidateId, free!.id)
  expect(await everywhere()).toEqual(
    Array.from({ length: 7 }, () => ['Speaks Dutch']),
  )
  // The timeline is about one application, so it says nothing.
  expect(await getDb().$count(activity)).toBe(3)
})

it('counts people, and gives a tag once', async () => {
  const { candidateId } = await apply('grace')
  await apply('grace', waiter)
  const alan = await apply('alan')
  const add = (ids: string[]) => tagCandidates(ada, ids, { name: 'Dutch' })
  expect(await add([candidateId])).toMatchObject({ name: 'Dutch', added: 1 })
  expect(await add([candidateId])).toMatchObject({ added: 0 })
  expect(await find('Dutch')).toMatchObject({ inUse: 1, isShown: true })
  expect(await add([candidateId, alan.candidateId])).toMatchObject({ added: 1 })
  expect(await find('Dutch')).toMatchObject({ inUse: 2 })
})

it('has each name once, and gives the tag that has it', async () => {
  const { candidateId } = await apply('grace')
  const { id } = await tagCandidates(ada, [candidateId], { name: 'Dutch' })
  await expect(tags.addTag(orgA, { name: ' dutch ' })).rejects.toThrow(
    'There is already a tag called "Dutch".',
  )
  const alan = await apply('alan')
  expect(
    await tagCandidates(ada, [alan.candidateId], { name: ' DUTCH' }),
  ).toEqual({ id, name: 'Dutch', added: 1 })

  await tags.setTagArchived(orgA, id, true)
  const bob = await apply('bob')
  await expect(
    tagCandidates(ada, [bob.candidateId], { name: 'dutch' }),
  ).rejects.toThrow(
    'There is already an archived tag called "Dutch". An owner or admin can restore it in Settings.',
  )
  await expect(tagCandidates(ada, [bob.candidateId], { id })).rejects.toThrow(
    'no longer in the list',
  )
  await expect(
    tagCandidates(ada, [bob.candidateId], { name: 'x'.repeat(61) }),
  ).rejects.toThrow('Use at most 60 characters.')
  await expect(
    tagCandidates(ada, [bob.candidateId], { name: ' ' }),
  ).rejects.toThrow('Give the tag a name.')
  expect(await listTags(ada)).toHaveLength(1)
  // It stays on who has it, until they lose it.
  expect(await find('Dutch')).toMatchObject({ inUse: 2, isShown: true })
  await untagCandidate(ada, candidateId, id)
  await untagCandidate(ada, alan.candidateId, id)
  expect(await find('Dutch')).toMatchObject({ inUse: 0, isShown: false })
})

it('makes a new name once when teammates add it together', async () => {
  const people = await Promise.all(
    ['a', 'b', 'c', 'd', 'e'].map((name) => apply(name)),
  )
  await Promise.all(
    people.map(({ candidateId }) =>
      tagCandidates(ada, [candidateId], { name: 'Dutch' }),
    ),
  )
  expect(await listTags(ada)).toMatchObject([{ name: 'Dutch', inUse: 5 }])
})

it('gives a tag to the same people twice at once, in any order', async () => {
  const people = []
  for (let n = 0; n < 20; n++) {
    people.push((await apply(`person${n}`)).candidateId)
  }
  const id = await tags.addTag(orgA, { name: 'Dutch' })
  for (let round = 0; round < 10; round++) {
    await Promise.all([
      tagCandidates(ada, people, { id }),
      tagCandidates(ada, [...people].reverse(), { id }),
    ])
    expect(await find('Dutch')).toMatchObject({ inUse: 20 })
    await getDb().delete(candidateTag)
  }
})

it('deletes a tag only when nobody has it', async () => {
  const { candidateId } = await apply('grace')
  const { id } = await tagCandidates(ada, [candidateId], { name: 'Dutch' })
  await expect(tags.deleteTag(orgA, id)).rejects.toThrow(
    '"Dutch" is in use now, so it cannot be deleted. You can archive it instead.',
  )
  await untagCandidate(ada, candidateId, id)
  await tags.deleteTag(orgA, id)
  expect(await listTags(ada)).toEqual([])
})

describe('what a role allows', () => {
  it('only people who work with a candidate on some job change their tags', async () => {
    // Grace applied for both jobs, and Alan for one.
    const { candidateId } = await apply('grace')
    await apply('grace', waiter)
    const alan = await apply('alan')
    const { id } = await tagCandidates(ada, [candidateId], { name: 'Dutch' })
    const attempts = (viewer: Viewer, person = candidateId) => [
      () => tagCandidates(viewer, [person], { name: 'New' }),
      () => tagCandidates(viewer, [person], { id }),
      () => untagCandidate(viewer, person, id),
    ]

    const hires = await join(orgA, 'hires', 'member')
    await putOn(waiter, hires, 'can_hire')
    const reviews = await join(orgA, 'reviews', 'member')
    await putOn(waiter, reviews, 'can_review')
    const creates = await join(orgA, 'creates', 'member')
    await putOn(waiter, creates, 'can_create')
    const nobody = await join(orgA, 'nobody', 'member')

    for (const [viewer, message] of [
      [reviews, roleRefused],
      [creates, 'This candidate does not exist.'],
      [nobody, 'This candidate does not exist.'],
    ] as const) {
      for (const attempt of attempts(viewer)) {
        await expect(attempt()).rejects.toThrow(message)
      }
    }
    // One of them is not on the job of the viewer, so nobody gets it.
    await expect(
      tagCandidates(hires, [candidateId, alan.candidateId], { name: 'New' }),
    ).rejects.toThrow('This candidate does not exist.')
    // One may be seen, but not changed.
    await putOn(cook, hires, 'can_review')
    await expect(
      tagCandidates(hires, [candidateId, alan.candidateId], { name: 'New' }),
    ).rejects.toThrow(roleRefused)
    expect((await listTags(ada)).map(({ name }) => name)).toEqual(['Dutch'])
    expect(await getDb().$count(candidateTag)).toBe(1)

    for (const attempt of attempts(hires)) await attempt()
    expect(
      namesOf(await applications.findCandidate(hires, candidateId)),
    ).toEqual(['New'])

    // The buttons follow the same rule, also in the table of the other job.
    const canTag = async (viewer: Viewer) =>
      (await listed(viewer)).map((row) => [row.fullName, row.canTag])
    expect((await canTag(hires)).sort()).toEqual([
      ['alan', false],
      ['grace', true],
      ['grace', true],
    ])
    expect(await canTag(reviews)).toEqual([['grace', false]])
    expect(namesOf((await listed(reviews))[0])).toEqual(['New'])
    expect(await canTag(creates)).toEqual([])
    const cards = await applications.listPipeline(hires, cook)
    expect(
      Object.fromEntries(cards.map((card) => [card.fullName, card.canTag])),
    ).toEqual({ grace: true, alan: false })
  })

  it('a member gets the names, without what they may not see', async () => {
    const { candidateId } = await apply('grace')
    const { id } = await tagCandidates(ada, [candidateId], { name: 'Dutch' })
    await tags.setTagArchived(orgA, id, true)
    const viewer = await join(orgA, 'cem', 'member')
    await putOn(waiter, viewer, 'full_access')
    expect(forRole('member', await listTags(viewer))).toMatchObject([
      { name: 'Dutch', inUse: null, isShown: false },
    ])
  })
})

it('another company cannot read, use or change the tags', async () => {
  const { candidateId } = await apply('grace')
  const { id } = await tagCandidates(ada, [candidateId], { name: 'Dutch' })
  const job = await jobs.createJob(spy, { ...newJob, title: 'Cook' })
  const theirs = await apply('eve', job, spy)
  const own = await tagCandidates(spy, [theirs.candidateId], { name: 'Ours' })
  const before = [await listTags(ada), await listTags(spy)]
  expect(before.map((rows) => rows.map(({ name }) => name))).toEqual([
    ['Dutch'],
    ['Ours'],
  ])
  for (const attempt of [
    () => tags.renameTag(orgB, id, 'x'),
    () => tags.setTagArchived(orgB, id, true),
    () => tags.setTagArchived(orgB, id, false),
    () => tags.deleteTag(orgB, id),
    () => tags.reorderTags(orgB, [id]),
    // Their own tag, or a new one, for someone of the other company.
    () => tagCandidates(spy, [candidateId], own),
    () => tagCandidates(spy, [candidateId], { name: 'New' }),
    () => tagCandidates(spy, [theirs.candidateId, candidateId], own),
    () => untagCandidate(spy, candidateId, id),
    // The other company's tag for their own candidate.
    () => tagCandidates(spy, [theirs.candidateId], { id }),
  ]) {
    await expect(attempt(), attempt.toString()).rejects.toThrow()
  }
  expect(await listed(spy, { tag: [id] })).toEqual([])
  expect([await listTags(ada), await listTags(spy)]).toEqual(before)
  expect(await getDb().$count(candidateTag)).toBe(2)
})

describe('deleting', () => {
  it('a candidate deletes their links, and keeps the tag', async () => {
    const grace = await apply('grace')
    const alan = await apply('alan')
    await apply('bob')
    await tagCandidates(ada, [grace.candidateId, alan.candidateId], {
      name: 'Dutch',
    })
    await deleteForGood(orgA, ada.userId, grace.candidateId)
    expect(await find('Dutch')).toMatchObject({ inUse: 1 })

    // The time limit does the same.
    await applications.changeApplications(ada, [alan.id], {
      action: 'reject',
    })
    const longAgo = new Date('2020-01-01')
    await getDb().execute(
      `update application set applied_at = '2020-01-01' where id = '${alan.id}'`,
    )
    await getDb()
      .update(activity)
      .set({ createdAt: longAgo })
      .where(eq(activity.applicationId, alan.id))
    await setRetention(orgA, ada.userId, samePeriod(30), null)
    await deleteExpiredCandidates()
    await daysPass(31)
    expect(await getDb().$count(candidate)).toBe(1)
    expect(await find('Dutch')).toMatchObject({ inUse: 0, isShown: false })
    expect(await getDb().$count(candidateTag)).toBe(0)
  })

  it('a company deletes its tags, and the sample job the links', async () => {
    const job = await jobs.createJob(spy, { ...newJob, title: 'Cook' })
    const eve = await apply('eve', job, spy)
    await tagCandidates(spy, [eve.candidateId], { name: 'Ours' })
    await createSampleJob(orgA, ada.userId)
    const rows = await listed(ada)
    await tagCandidates(
      ada,
      rows.map((row) => row.candidateId),
      { name: 'Dutch' },
    )
    expect(await find('Dutch')).toMatchObject({ inUse: 4 })
    await removeSampleData(orgA)
    expect(await find('Dutch')).toMatchObject({ inUse: 0 })

    const { candidateId } = await apply('grace')
    await tagCandidates(ada, [candidateId], { name: 'Dutch' })
    await deleteOrganization(orgA, 'a')
    expect(await getDb().select({ name: tag.name }).from(tag)).toEqual([
      { name: 'Ours' },
    ])
  })
})

it('filters the list and both files, with the other filters', async () => {
  const grace = await apply('grace')
  await apply('grace', waiter)
  const alan = await apply('alan')
  await apply('bob')
  const { id } = await tagCandidates(
    ada,
    [grace.candidateId, alan.candidateId],
    { name: 'Dutch' },
  )
  await applications.changeApplications(ada, [alan.id], { action: 'withdraw' })
  const read = async (parts: AsyncGenerator<string>) => {
    let csv = ''
    for await (const part of parts) csv += part
    return csv
      .trim()
      .split('\r\n')
      .slice(1)
      .map((line) => line.split(',')[0])
      .sort()
  }
  for (const [conditions, expected] of [
    [{}, ['alan', 'grace', 'grace']],
    [{ jobId: waiter }, ['grace']],
    [{ status: ['withdrawn'] }, ['alan']],
    [{ stage: ['Applied'], jobId: cook }, ['alan', 'grace']],
    [{ stage: ['Offer'] }, []],
    [{ q: 'gra' }, ['grace', 'grace']],
    [{ q: 'bob' }, []],
  ] satisfies [ApplicationConditions, string[]][]) {
    const all = { ...filter, ...conditions, tag: [id] }
    expect((await listed(ada, all)).map((row) => row.fullName).sort()).toEqual(
      expected,
    )
    expect(await read(exportApplications(ada, all))).toEqual(expected)
    expect(await read(exportCandidates(ada, all))).toEqual([
      ...new Set(expected),
    ])
  }
  expect(await listed(ada, { tag: [crypto.randomUUID()] })).toEqual([])
})

it('puts the names in the download of a candidate', async () => {
  const { candidateId } = await apply('grace')
  await tagCandidates(ada, [candidateId], { name: 'Speaks Dutch' })
  const zip = await new Response(await exportCandidate(ada, candidateId)).text()
  // It is not compressed.
  expect(zip).toMatch(/"tags": \[\s*"Speaks Dutch"\s*\]/)
})
