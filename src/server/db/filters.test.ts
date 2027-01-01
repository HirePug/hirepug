import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { NO_SOURCE } from '#/lib/application.ts'
import type { ApplicationConditions } from '#/lib/application.ts'
import type { JobRole } from '#/lib/jobs.ts'
import * as applications from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import {
  countExportedCandidates,
  exportApplications,
  exportCandidates,
} from '#/server/db/exports.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import { findMembership } from '#/server/db/organizations.ts'
import { listReasons } from '#/server/db/rejection-reasons.ts'
import { saveDraft, saveReview, skipReview } from '#/server/db/reviews.ts'
import {
  applicationTable as application,
  interview,
  jobMember,
  member,
  organization,
  user,
} from '#/server/db/schema.ts'
import { listSources } from '#/server/db/sources.ts'
import { tagCandidates } from '#/server/db/tags.ts'

// What each filter finds in the lists, and that the files and the tabs have the
// same. Ada owns the company, Cem and Dan can review as a cook, and nobody but
// Ada sees the baker.
let orgId: string
let ada: Viewer
let cem: Viewer
let dan: Viewer
let cook: string
let baker: string
/** The applications and the people, by name. */
let ids: Record<string, string>
let people: Record<string, string>

async function join(name: string, role: string, org = orgId) {
  const [person] = await getDb()
    .insert(user)
    .values({ name, email: `${name}@x.com` })
    .returning()
  await getDb()
    .insert(member)
    .values({ userId: person!.id, organizationId: org, role })
  return (await findMembership(person!.id))!
}

async function apply(
  name: string,
  jobId: string,
  source: applications.NewApplication['source'] = 'careers_page',
) {
  const { id } = await applications.createApplication(orgId, jobId, {
    fullName: name,
    email: `${name}@example.com`,
    phone: null,
    linkedinUrl: null,
    coverLetter: null,
    source,
    consentGivenAt: null,
    resume: null,
    answers: [],
  })
  ids[name] = id
  people[name] = (await applications.findApplication(ada, id))!.candidate.id
}

const putOn = ({ userId }: Viewer, jobId: string, role: JobRole) =>
  getDb()
    .insert(jobMember)
    .values({ organizationId: orgId, jobId, userId, role })

const change = (
  name: string,
  what: Parameters<typeof applications.changeApplications>[2],
) => applications.changeApplications(ada, [ids[name]!], what)

const stageOf = async (jobId: string, name: string) =>
  (await jobs.listStages(ada, jobId)).find((stage) => stage.name === name)!.id

const list = (viewer: Viewer, conditions: ApplicationConditions) =>
  applications.listApplications(viewer, { ...conditions, page: 1 })

const readNames = async (parts: AsyncGenerator<string>) => {
  let text = ''
  for await (const part of parts) text += part
  return text
    .trim()
    .split('\r\n')
    .slice(1)
    .map((line) => line.split(',')[0])
    .sort()
}

/** Who matches, in the list and in both files. */
async function find(viewer: Viewer, conditions: ApplicationConditions) {
  const names = (await list(viewer, conditions)).rows
    .map((row) => row.fullName)
    .sort()
  expect(await readNames(exportApplications(viewer, conditions))).toEqual(names)
  expect(await readNames(exportCandidates(viewer, conditions))).toEqual(names)
  expect(await countExportedCandidates(viewer, conditions)).toBe(names.length)
  return names
}

beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  const [org] = await getDb()
    .insert(organization)
    .values({ name: 'Acme', slug: 'acme' })
    .returning()
  orgId = org!.id
  ada = await join('Ada', 'owner')
  cem = await join('Cem', 'member')
  dan = await join('Dan', 'member')
  cook = await jobs.createJob(ada, { ...newJob, title: 'Cook' })
  baker = await jobs.createJob(ada, { ...newJob, title: 'Baker' })
  await putOn(cem, cook, 'can_review')
  await putOn(dan, cook, 'can_review')
  ids = {}
  people = {}
  await apply('Ann', cook)
  await apply('Ben', cook, {})
  await apply('Cas', baker, 'embed')
})

const names = (viewer = ada) => ({
  by: (conditions: ApplicationConditions) => find(viewer, conditions),
})

it('finds people by job, stage and status', async () => {
  await change('Ben', {
    action: 'move',
    stageId: await stageOf(cook, 'Interview'),
  })
  await change('Cas', { action: 'withdraw' })
  const { by } = names()
  expect(await by({ job: [cook] })).toEqual(['Ann', 'Ben'])
  expect(await by({ job: [cook, baker] })).toEqual(['Ann', 'Ben', 'Cas'])
  expect(await by({ stage: ['Interview'] })).toEqual(['Ben'])
  expect(await by({ stage: ['Interview', 'Applied'] })).toHaveLength(3)
  expect(await by({ status: ['withdrawn'] })).toEqual(['Cas'])
  expect(await by({ status: ['withdrawn', 'active'] })).toHaveLength(3)
  // All filters have to match, and the search.
  expect(await by({ job: [cook], stage: ['Applied'] })).toEqual(['Ann'])
  expect(await by({ job: [cook], status: ['withdrawn'] })).toEqual([])
  expect(await by({ job: [cook], q: 'ben' })).toEqual(['Ben'])
})

it('finds people by tag, source, origin and rejection reason', async () => {
  const dutch = await tagCandidates(ada, [people.Ann!], { name: 'Dutch' })
  const greek = await tagCandidates(ada, [people.Ben!], { name: 'Greek' })
  const [first, second] = await listReasons(orgId)
  await change('Ann', { action: 'reject', reasonId: first!.id })
  await change('Cas', { action: 'reject', reasonId: second!.id })
  const sources = await listSources(orgId)
  const site = sources.find(({ name }) => name === 'Careers page')!.id
  const { by } = names()

  expect(await by({ tag: [dutch.id] })).toEqual(['Ann'])
  expect(await by({ tag: [dutch.id, greek.id] })).toEqual(['Ann', 'Ben'])
  expect(await by({ source: [site] })).toEqual(['Ann'])
  expect(await by({ source: [NO_SOURCE] })).toEqual(['Ben'])
  expect(await by({ source: [site, NO_SOURCE] })).toEqual(['Ann', 'Ben'])
  expect(await by({ origin: ['applied'] })).toEqual(['Ann', 'Cas'])
  expect(await by({ origin: ['sourced'] })).toEqual(['Ben'])
  expect(await by({ reason: [first!.id] })).toEqual(['Ann'])
  expect(await by({ reason: [first!.id, second!.id] })).toEqual(['Ann', 'Cas'])
  expect(await by({ reason: [second!.id], tag: [dutch.id] })).toEqual([])
  for (const key of ['job', 'tag', 'source', 'reason'])
    expect(await by({ [key]: [crypto.randomUUID()] })).toEqual([])

  // Back in the pipeline, they are not rejected for anything.
  await change('Ann', { action: 'restore' })
  expect(await by({ reason: [first!.id] })).toEqual([])
})

it('finds people by the days they applied on, as the viewer sees them', async () => {
  const at = (name: string, appliedAt: string) =>
    getDb()
      .update(application)
      .set({ appliedAt: new Date(appliedAt) })
      .where(eq(application.id, ids[name]!))
  const { by } = names()
  const from = '2026-12-02'
  const to = '2026-12-03'
  for (const [timeZone, start, end] of [
    ['UTC', '2026-12-02T00:00Z', '2026-12-04T00:00Z'],
    ['Asia/Tokyo', '2026-12-01T15:00Z', '2026-12-03T15:00Z'],
    ['America/New_York', '2026-12-02T05:00Z', '2026-12-04T05:00Z'],
  ] as const) {
    const before = (time: string) =>
      new Date(Date.parse(time) - 1).toISOString()
    await at('Ann', before(start))
    await at('Ben', start)
    await at('Cas', before(end))
    expect(await by({ from, to, timeZone })).toEqual(['Ben', 'Cas'])
    expect(await by({ from, timeZone })).toEqual(['Ben', 'Cas'])
    expect(await by({ to: '2026-12-01', timeZone })).toEqual(['Ann'])
    expect(await by({ from: to, to: from, timeZone })).toEqual([])
    await at('Cas', end)
    expect(await by({ from, to, timeZone })).toEqual(['Ben'])
    expect(await by({ to, timeZone })).toEqual(['Ann', 'Ben'])
  }
})

it('finds people by their interviews', async () => {
  const MINUTE = 60_000
  const add = (
    name: string,
    start: number,
    status?: 'completed' | 'canceled',
  ) =>
    getDb()
      .insert(interview)
      .values({
        organizationId: orgId,
        applicationId: ids[name]!,
        startsAt: new Date(Date.now() + start * MINUTE),
        durationMinutes: 30,
        timeZone: 'UTC',
        status,
      })
  await apply('Dee', cook)
  await apply('Eva', cook)
  // Going on, just over, and canceled.
  await add('Ann', -29)
  await add('Ben', -31)
  await add('Cas', 60, 'canceled')
  await add('Dee', -600, 'completed')
  await add('Dee', 600)
  const { by } = names()
  expect(await by({ interview: ['upcoming'] })).toEqual(['Ann', 'Dee'])
  expect(await by({ interview: ['past'] })).toEqual(['Ben', 'Dee'])
  expect(await by({ interview: ['none'] })).toEqual(['Cas', 'Eva'])
  expect(await by({ interview: ['none', 'past'] })).toEqual([
    'Ben',
    'Cas',
    'Dee',
    'Eva',
  ])
  // The team is done with it before its end.
  await add('Eva', -10, 'completed')
  expect(await by({ interview: ['past'] })).toEqual(['Ben', 'Dee', 'Eva'])
  expect(await by({ interview: ['upcoming'] })).toEqual(['Ann', 'Dee'])
})

describe('reviews', () => {
  const yes = { verdict: 4 as const, takeaways: '', ratings: [] }
  const submit = async (viewer: Viewer, name: string, stage = 'Applied') =>
    saveReview(viewer, ids[name]!, await stageOf(cook, stage), yes)

  it('finds a verdict only once the viewer may read the review', async () => {
    await submit(dan, 'Ann')
    await submit(dan, 'Ben')
    expect(await find(dan, { review: ['4'] })).toEqual(['Ann', 'Ben'])
    expect(await find(dan, { review: ['1', '2', '3'] })).toEqual([])
    for (const viewer of [ada, cem]) {
      expect(await find(viewer, { review: ['4'] })).toEqual([])
      // A draft opens nothing.
      await saveDraft(viewer, ids.Ann!, await stageOf(cook, 'Applied'), yes)
      expect(await find(viewer, { review: ['4'] })).toEqual([])
      await skipReview(viewer, ids.Ann!, await stageOf(cook, 'Applied'))
      expect(await find(viewer, { review: ['4'] })).toEqual(['Ann'])
      await saveReview(viewer, ids.Ben!, await stageOf(cook, 'Applied'), {
        ...yes,
        verdict: 1,
      })
      expect(await find(viewer, { review: ['4'] })).toEqual(['Ann', 'Ben'])
      expect(await find(viewer, { review: ['1'] })).toContain('Ben')
    }
    // Their review for one stage does not open those for another.
    await change('Ben', {
      action: 'move',
      stageId: await stageOf(cook, 'Offer'),
    })
    await saveReview(dan, ids.Ben!, await stageOf(cook, 'Offer'), {
      ...yes,
      verdict: 3,
    })
    expect(await find(cem, { review: ['3'] })).toEqual([])
    // Also not once its author is gone, until the stage is.
    await getDb().delete(user).where(eq(user.id, dan.userId))
    expect(await find(cem, { review: ['3'] })).toEqual([])
    expect(await find(cem, { review: ['4'] })).toEqual(['Ann', 'Ben'])
  })

  it('finds who waits for a review of the viewer', async () => {
    const waiting = (viewer: Viewer) => find(viewer, { review: ['waiting'] })
    expect(await waiting(ada)).toEqual(['Ann', 'Ben', 'Cas'])
    expect(await waiting(cem)).toEqual(['Ann', 'Ben'])
    await saveDraft(cem, ids.Ann!, await stageOf(cook, 'Applied'), yes)
    expect(await waiting(cem)).toEqual(['Ann', 'Ben'])
    await submit(cem, 'Ann')
    expect(await waiting(cem)).toEqual(['Ben'])
    expect(await waiting(dan)).toEqual(['Ann', 'Ben'])
    await submit(dan, 'Ben')
    await skipReview(cem, ids.Ben!, await stageOf(cook, 'Applied'))
    expect(await waiting(cem)).toEqual([])
    expect(await find(cem, { review: ['waiting', '4'] })).toEqual([
      'Ann',
      'Ben',
    ])

    await change('Ann', {
      action: 'move',
      stageId: await stageOf(cook, 'Interview'),
    })
    expect(await waiting(cem)).toEqual(['Ann'])
    await change('Ann', { action: 'withdraw' })
    expect(await waiting(cem)).toEqual([])
    await change('Ann', { action: 'restore' })
    expect(await waiting(cem)).toEqual(['Ann'])
    await change('Ann', {
      action: 'move',
      stageId: await stageOf(cook, 'Hired'),
    })
    expect(await waiting(cem)).toEqual([])
  })
})

it('never finds people on jobs that the viewer is not on', async () => {
  const dutch = await tagCandidates(ada, [people.Cas!], { name: 'Dutch' })
  const embed = (await listSources(orgId)).find(
    ({ name }) => name === 'Widget',
  )!.id
  expect(await find(ada, { source: [embed] })).toEqual(['Cas'])
  for (const conditions of [
    { job: [baker] },
    { jobId: baker },
    { tag: [dutch.id] },
    // Only Cas applied through the widget.
    { source: [embed] },
    { interview: ['none' as const], q: 'cas' },
    { review: ['waiting' as const], q: 'cas' },
  ])
    expect(await find(cem, conditions)).toEqual([])

  const [other] = await getDb()
    .insert(organization)
    .values({ name: 'Other', slug: 'other' })
    .returning()
  const eve = await join('Eve', 'owner', other!.id)
  expect(await find(eve, { job: [cook] })).toEqual([])
  expect(await find(eve, { tag: [dutch.id] })).toEqual([])
  expect(await find(eve, { interview: ['none'] })).toEqual([])
})

it('counts in the tabs of a job what the filters leave', async () => {
  await apply('Dee', cook)
  await change('Dee', { action: 'withdraw' })
  await change('Ann', {
    action: 'move',
    stageId: await stageOf(cook, 'Interview'),
  })
  const tabsOf = async (conditions: ApplicationConditions) =>
    (
      await applications.listApplications(ada, {
        ...conditions,
        jobId: cook,
        tab: 'active',
        page: 1,
        withIds: true,
      })
    ).tabCounts
  const interviews = await stageOf(cook, 'Interview')
  const applied = await stageOf(cook, 'Applied')
  expect(await tabsOf({})).toEqual({
    active: 2,
    withdrawn: 1,
    [interviews]: 1,
    [applied]: 1,
  })
  const conditions: ApplicationConditions = { origin: ['applied'] }
  const counts = (await tabsOf(conditions))!
  expect(counts).toEqual({ active: 1, withdrawn: 1, [interviews]: 1 })
  for (const tab of ['active', 'withdrawn', 'rejected', interviews, applied])
    expect(await find(ada, { ...conditions, jobId: cook, tab })).toHaveLength(
      counts[tab] ?? 0,
    )
})
