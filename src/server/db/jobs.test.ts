import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import type { JobInput } from '#/lib/jobs.ts'
import { getDb } from '#/server/db/client.ts'
import { listJobSuggestions } from '#/server/db/job-suggestions.ts'
import * as jobs from '#/server/db/jobs.ts'
import {
  activity,
  application,
  candidate,
  job,
  organization,
  user,
} from '#/server/db/schema.ts'

let userId: string
let orgA: string
let orgB: string

const input: JobInput = {
  ...newJob,
  title: 'Engineer',
  description: '<p>Build things</p>',
}

async function createOrg(slug: string) {
  const [row] = await getDb()
    .insert(organization)
    .values({ name: slug, slug })
    .returning()
  return row!.id
}

async function apply(orgId: string, jobId: string, stageId: string) {
  const [person] = await getDb()
    .insert(candidate)
    .values({
      organizationId: orgId,
      fullName: 'Ada',
      email: `${crypto.randomUUID()}@x.com`,
    })
    .returning()
  await getDb().insert(application).values({
    organizationId: orgId,
    jobId,
    stageId,
    candidateId: person!.id,
    source: 'manual',
  })
}

const names = async (jobId: string) =>
  (await jobs.listStages(orgA, jobId)).map((stage) => stage.name)

beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  const [person] = await getDb()
    .insert(user)
    .values({ name: 'Owner', email: 'owner@x.com' })
    .returning()
  userId = person!.id
  orgA = await createOrg('org-a')
  orgB = await createOrg('org-b')
})

it('another organization cannot read or change a job', async () => {
  const jobId = await jobs.createJob(orgA, userId, input)
  await jobs.saveQuestion(orgA, jobId, undefined, {
    label: 'Why?',
    type: 'short_text',
    options: [],
    required: true,
  })
  const ownJob = await jobs.createJob(orgB, userId, input)
  const stages = await jobs.listStages(orgA, jobId)
  const [question] = await jobs.listQuestions(orgA, jobId)
  const snapshot = async () => [
    await jobs.findJob(orgA, jobId),
    await jobs.listStages(orgA, jobId),
    await jobs.listQuestions(orgA, jobId),
  ]
  const before = await snapshot()

  expect(await jobs.findJob(orgB, jobId)).toBeUndefined()
  expect(await jobs.listStages(orgB, jobId)).toEqual([])
  expect(await jobs.listQuestions(orgB, jobId)).toEqual([])
  expect(await jobs.listJobs(orgB, { status: 'draft', q: '' })).toMatchObject([
    { id: ownJob },
  ])

  const missing = 'does not exist'
  const ids = stages.map((stage) => stage.id)
  const middle = ids[1]!
  const attempts: [() => Promise<unknown>, string][] = [
    [
      () => jobs.updateJob(orgB, jobId, { ...input, title: 'x' }, input),
      missing,
    ],
    [
      () => jobs.updateFormSettings(orgB, jobId, { phoneField: 'hidden' }),
      missing,
    ],
    [() => jobs.duplicateJob(orgB, userId, jobId), missing],
    [() => jobs.changeJobStatus(orgB, jobId, 'publish'), missing],
    [() => jobs.addStage(orgB, jobId, 'x'), missing],
    [() => jobs.renameStage(orgB, middle, 'x'), missing],
    [() => jobs.deleteStage(orgB, userId, jobId, middle), missing],
    // Through a job of their own.
    [() => jobs.deleteStage(orgB, userId, ownJob, middle), missing],
    [() => jobs.reorder(orgB, jobId, 'stages', ids), missing],
    [() => jobs.reorder(orgB, ownJob, 'stages', ids), 'Reload'],
    [
      () => jobs.saveQuestion(orgB, jobId, undefined, { ...question! }),
      missing,
    ],
    [
      () => jobs.saveQuestion(orgB, ownJob, question!.id, { ...question! }),
      missing,
    ],
  ]
  for (const [attempt, message] of attempts) {
    await expect(attempt(), attempt.toString()).rejects.toThrow(message)
  }
  await jobs.deleteQuestion(orgB, jobId, question!.id)
  await jobs.deleteQuestion(orgB, ownJob, question!.id)
  expect(await snapshot()).toEqual(before)
})

describe('updateJob', () => {
  it('refuses to overwrite details that someone else saved first', async () => {
    const jobId = await jobs.createJob(orgA, userId, input)
    const theirs = { ...input, description: '<p>Rewritten</p>' }
    await jobs.updateJob(orgA, jobId, theirs, input)
    await expect(
      jobs.updateJob(orgA, jobId, { ...input, department: 'Sales' }, input),
    ).rejects.toThrow('Someone else changed')
    expect((await jobs.findJob(orgA, jobId))?.description).toBe(
      theirs.description,
    )
  })

  it('is not disturbed by a new status or form setting', async () => {
    const jobId = await jobs.createJob(orgA, userId, input)
    await jobs.changeJobStatus(orgA, jobId, 'publish')
    await jobs.updateFormSettings(orgA, jobId, { phoneField: 'required' })
    await jobs.updateJob(orgA, jobId, { ...input, title: 'New' }, input)
    expect((await jobs.findJob(orgA, jobId))?.title).toBe('New')
  })

  it('keeps a description on published jobs', async () => {
    const empty = { ...input, description: '' }
    const jobId = await jobs.createJob(orgA, userId, input)
    await jobs.changeJobStatus(orgA, jobId, 'publish')
    await expect(jobs.updateJob(orgA, jobId, empty, input)).rejects.toThrow(
      'needs a description',
    )
    await jobs.changeJobStatus(orgA, jobId, 'close')
    await jobs.updateJob(orgA, jobId, empty, input)
  })
})

it('an unlisted job is open, but left out of the public lists', async () => {
  const unlisted: JobInput = { ...input, visibility: 'unlisted' }
  const listed = await jobs.createJob(orgA, userId, input)
  const hidden = await jobs.createJob(orgA, userId, unlisted)
  await jobs.changeJobStatus(orgA, listed, 'publish')
  await jobs.changeJobStatus(orgA, hidden, 'publish')
  const slugs = async () =>
    (await jobs.listOpenJobs(orgA)).map((row) => row.slug).sort()

  expect(await slugs()).toEqual(['engineer'])
  expect(await jobs.findOpenJob(hidden)).toBeDefined()
  expect(await jobs.listJobs(orgA, { status: 'open', q: '' })).toHaveLength(2)

  // Neither closing nor listing it changes its address.
  await jobs.changeJobStatus(orgA, hidden, 'close')
  expect(await jobs.findOpenJob(hidden)).toBeUndefined()
  await jobs.changeJobStatus(orgA, hidden, 'reopen')
  expect(await jobs.findJob(orgA, hidden)).toMatchObject({
    slug: 'engineer-2',
    visibility: 'unlisted',
  })
  await jobs.updateJob(orgA, hidden, input, unlisted)
  expect(await slugs()).toEqual(['engineer', 'engineer-2'])

  // The form was opened while the job was still unlisted.
  await expect(
    jobs.updateJob(orgA, hidden, { ...unlisted, title: 'Late' }, unlisted),
  ).rejects.toThrow('Someone else changed')
})

describe('listJobs', () => {
  it('filters by status and title, and counts applicants', async () => {
    const jobId = await jobs.createJob(orgA, userId, input)
    await jobs.createJob(orgA, userId, { ...input, title: '100% remote_job' })
    const [applied] = await jobs.listStages(orgA, jobId)
    await apply(orgA, jobId, applied!.id)
    await apply(orgA, jobId, applied!.id)

    const find = async (title: string) =>
      (await jobs.listJobs(orgA, { status: 'draft', q: title })).map((row) => [
        row.title,
        row.applicants,
      ])
    expect(await find('ENGIN')).toEqual([['Engineer', 2]])
    expect(await find('0%')).toEqual([['100% remote_job', 0]])
    expect(await find('_')).toEqual([['100% remote_job', 0]])
    expect(await jobs.listJobs(orgA, { status: 'open', q: '' })).toEqual([])
  })
})

describe('changeJobStatus', () => {
  it('gives every published job its own address and keeps it', async () => {
    const ids = await Promise.all(
      [1, 2, 3].map(() => jobs.createJob(orgA, userId, input)),
    )
    await Promise.all(
      ids.map((id) => jobs.changeJobStatus(orgA, id, 'publish')),
    )
    const slugs = async () =>
      (await Promise.all(ids.map((id) => jobs.findJob(orgA, id)))).map(
        (row) => row?.slug,
      )
    expect((await slugs()).sort()).toEqual([
      'engineer',
      'engineer-2',
      'engineer-3',
    ])

    const first = (await jobs.findJob(orgA, ids[0]!))!
    await jobs.updateJob(
      orgA,
      first.id,
      { ...input, title: 'New title' },
      input,
    )
    await jobs.changeJobStatus(orgA, first.id, 'close')
    await jobs.changeJobStatus(orgA, first.id, 'reopen')
    expect(await jobs.findJob(orgA, first.id)).toMatchObject({
      status: 'open',
      slug: first.slug,
      publishedAt: first.publishedAt,
    })

    const other = await jobs.createJob(orgB, userId, input)
    await jobs.changeJobStatus(orgB, other, 'publish')
    expect((await jobs.findJob(orgB, other))?.slug).toBe('engineer')
  })

  it('refuses to publish without a description', async () => {
    const jobId = await jobs.createJob(orgA, userId, {
      ...input,
      description: '',
    })
    await expect(jobs.changeJobStatus(orgA, jobId, 'publish')).rejects.toThrow(
      'Write a description',
    )
  })

  it('refuses actions that do not fit the status', async () => {
    const jobId = await jobs.createJob(orgA, userId, input)
    await expect(jobs.changeJobStatus(orgA, jobId, 'close')).rejects.toThrow(
      'Someone else changed',
    )
  })

  it('reopening an archived draft does not publish it', async () => {
    const jobId = await jobs.createJob(orgA, userId, input)
    await jobs.changeJobStatus(orgA, jobId, 'archive')
    await jobs.changeJobStatus(orgA, jobId, 'reopen')
    expect((await jobs.findJob(orgA, jobId))?.status).toBe('draft')
  })
})

it('duplicates a job with its stages and questions as a new draft', async () => {
  const jobId = await jobs.createJob(orgA, userId, {
    ...input,
    visibility: 'unlisted',
  })
  await jobs.addStage(orgA, jobId, 'Test task')
  await jobs.saveQuestion(orgA, jobId, undefined, {
    label: 'Pick',
    type: 'single_select',
    options: ['a', 'b'],
    required: true,
  })
  await jobs.changeJobStatus(orgA, jobId, 'publish')

  const copyId = await jobs.duplicateJob(orgA, userId, jobId)
  expect(await jobs.findJob(orgA, copyId)).toMatchObject({
    title: 'Engineer (copy)',
    description: input.description,
    status: 'draft',
    visibility: 'unlisted',
    slug: null,
    publishedAt: null,
  })
  expect(await names(copyId)).toEqual(await names(jobId))
  expect(await jobs.listQuestions(orgA, copyId)).toMatchObject([
    { label: 'Pick', options: ['a', 'b'], required: true },
  ])
  expect((await jobs.findJob(orgA, jobId))?.status).toBe('open')
})

describe('stages', () => {
  it('are added before Hired and can be reordered between the ends', async () => {
    const jobId = await jobs.createJob(orgA, userId, input)
    const added = await jobs.addStage(orgA, jobId, 'Test task')
    expect(await names(jobId)).toEqual([
      'Applied',
      'Screening',
      'Interview',
      'Offer',
      'Test task',
      'Hired',
    ])
    expect((await jobs.listStages(orgA, jobId))[4]?.id).toBe(added)
    const ids = (await jobs.listStages(orgA, jobId)).map((stage) => stage.id)
    const [first, second, ...rest] = ids as [string, string, ...string[]]
    await expect(
      jobs.reorder(orgA, jobId, 'stages', [second, first, ...rest]),
    ).rejects.toThrow('Applied must stay first')
    await expect(
      jobs.reorder(orgA, jobId, 'stages', [first, first, ...rest]),
    ).rejects.toThrow('Reload')
    await jobs.reorder(orgA, jobId, 'stages', [
      first,
      rest[0]!,
      second,
      ...rest.slice(1),
    ])
    expect((await names(jobId)).slice(0, 3)).toEqual([
      'Applied',
      'Interview',
      'Screening',
    ])
  })

  it('move their applications when deleted', async () => {
    const jobId = await jobs.createJob(orgA, userId, input)
    const otherJob = await jobs.createJob(orgA, userId, input)
    const stages = await jobs.listStages(orgA, jobId)
    const [applied, screening, interview] = stages.map((stage) => stage.id)
    const foreign = (await jobs.listStages(orgA, otherJob))[1]!.id
    await apply(orgA, jobId, screening!)

    const remove = (stageId: string, moveTo?: string) =>
      jobs.deleteStage(orgA, userId, jobId, stageId, moveTo)
    await expect(remove(applied!)).rejects.toThrow('cannot be deleted')
    await expect(remove(stages.at(-1)!.id)).rejects.toThrow('cannot be deleted')
    await expect(remove(screening!)).rejects.toThrow('Choose where')
    await expect(remove(screening!, screening)).rejects.toThrow('another stage')
    await expect(remove(screening!, foreign)).rejects.toThrow('another stage')

    await remove(screening!, interview)
    const [moved] = await getDb()
      .select({ stageId: application.stageId })
      .from(application)
      .where(eq(application.jobId, jobId))
    expect(moved?.stageId).toBe(interview)
    expect(await names(jobId)).not.toContain('Screening')
    // The timeline keeps the name of the deleted stage.
    expect(await getDb().select().from(activity)).toMatchObject([
      {
        type: 'moved',
        actorId: userId,
        data: { from: { name: 'Screening' }, to: { name: 'Interview' } },
      },
    ])
  })
})

it('deleting an organization removes its jobs', async () => {
  const jobId = await jobs.createJob(orgA, userId, input)
  const [applied] = await jobs.listStages(orgA, jobId)
  await apply(orgA, jobId, applied!.id)
  await getDb().delete(organization).where(eq(organization.id, orgA))
  expect(await getDb().select().from(job)).toEqual([])
})

it('suggests the departments and locations already in use, per organization', async () => {
  await jobs.createJob(orgA, userId, {
    ...input,
    department: 'Design',
    location: 'Lisbon',
  })
  await jobs.createJob(orgA, userId, { ...input, department: 'Design' })
  await jobs.createJob(orgB, userId, { ...input, department: 'Secret' })
  expect(await listJobSuggestions(orgA)).toEqual({
    departments: ['Design'],
    locations: ['Lisbon'],
  })
})

it('returns the id of a question it adds or saves', async () => {
  const jobId = await jobs.createJob(orgA, userId, input)
  const question = {
    label: 'When?',
    type: 'short_text' as const,
    options: [],
    required: false,
  }
  const id = await jobs.saveQuestion(orgA, jobId, undefined, question)
  expect(await jobs.listQuestions(orgA, jobId)).toMatchObject([{ id }])
  expect(
    await jobs.saveQuestion(orgA, jobId, id, { ...question, label: 'Now?' }),
  ).toBe(id)
})
