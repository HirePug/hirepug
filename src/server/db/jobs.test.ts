import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { automaticEmailChanged, senderRefused } from '#/lib/email-templates.ts'
import type { AutomaticEmail } from '#/lib/email-templates.ts'
import { defaultFormSettings } from '#/lib/jobs.ts'
import type { JobInput, JobRole } from '#/lib/jobs.ts'
import { getDb } from '#/server/db/client.ts'
import { changeApplications } from '#/server/db/applications.ts'
import { listTeamSenders } from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import {
  activity,
  applicationTable as application,
  candidateTable as candidate,
  emailMessage,
  emailTemplate,
  job,
  jobMember,
  member,
  organization,
  stage as stageTable,
  user,
} from '#/server/db/schema.ts'
import { asOwner, joinAsOwner } from '../../../test/viewer.ts'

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
    origin: 'sourced',
  })
}

const names = async (jobId: string) =>
  (await jobs.listStages(asOwner(orgA), jobId)).map((stage) => stage.name)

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
  await joinAsOwner(userId, orgA, orgB)
})

it('another organization cannot read or change a job', async () => {
  const jobId = await jobs.createJob(asOwner(orgA, userId), input)
  await jobs.saveQuestion(asOwner(orgA), jobId, undefined, {
    label: 'Why?',
    type: 'short_text',
    options: [],
    required: true,
  })
  const ownJob = await jobs.createJob(asOwner(orgB, userId), input)
  const stages = await jobs.listStages(asOwner(orgA), jobId)
  const [question] = await jobs.listQuestions(asOwner(orgA), jobId)
  const snapshot = async () => [
    await jobs.findJob(asOwner(orgA), jobId),
    await jobs.listStages(asOwner(orgA), jobId),
    await jobs.listQuestions(asOwner(orgA), jobId),
  ]
  const before = await snapshot()

  expect(await jobs.findJob(asOwner(orgB), jobId)).toBeUndefined()
  expect(await jobs.listStages(asOwner(orgB), jobId)).toEqual([])
  expect(await jobs.listQuestions(asOwner(orgB), jobId)).toEqual([])
  expect(
    await jobs.listJobs(asOwner(orgB), { status: 'draft', q: '' }),
  ).toMatchObject([{ id: ownJob }])

  const missing = 'does not exist'
  const notSaved = 'The list has changed meanwhile'
  const ids = stages.map((stage) => stage.id)
  const middle = ids[1]!
  const attempts: [() => Promise<unknown>, string][] = [
    [
      () =>
        jobs.updateJob(asOwner(orgB), jobId, { ...input, title: 'x' }, input),
      missing,
    ],
    [
      () =>
        jobs.updateFormSettings(asOwner(orgB), jobId, {
          formFields: { phone: 'hidden' },
        }),
      missing,
    ],
    [() => jobs.duplicateJob(asOwner(orgB, userId), jobId), missing],
    [() => jobs.changeJobStatus(asOwner(orgB), jobId, 'publish'), missing],
    [() => jobs.addStage(asOwner(orgB), jobId, 'x'), missing],
    [() => jobs.renameStage(asOwner(orgB), middle, 'x'), missing],
    [() => jobs.deleteStage(asOwner(orgB, userId), jobId, middle), missing],
    // Through a job of their own.
    [() => jobs.deleteStage(asOwner(orgB, userId), ownJob, middle), missing],
    [() => jobs.reorder(asOwner(orgB), jobId, 'stages', ids), missing],
    [() => jobs.reorder(asOwner(orgB), ownJob, 'stages', ids), notSaved],
    [
      () =>
        jobs.saveQuestion(asOwner(orgB), jobId, undefined, { ...question! }),
      missing,
    ],
    [
      () =>
        jobs.saveQuestion(asOwner(orgB), ownJob, question!.id, {
          ...question!,
        }),
      missing,
    ],
  ]
  for (const [attempt, message] of attempts) {
    await expect(attempt(), attempt.toString()).rejects.toThrow(message)
  }
  await jobs.deleteQuestion(asOwner(orgB), jobId, question!.id)
  await jobs.deleteQuestion(asOwner(orgB), ownJob, question!.id)
  expect(await snapshot()).toEqual(before)
})

describe('updateJob', () => {
  it('refuses to overwrite details that someone else saved first', async () => {
    const jobId = await jobs.createJob(asOwner(orgA, userId), input)
    const theirs = { ...input, description: '<p>Rewritten</p>' }
    await jobs.updateJob(asOwner(orgA), jobId, theirs, input)
    await expect(
      jobs.updateJob(asOwner(orgA), jobId, { ...input, title: 'Chef' }, input),
    ).rejects.toThrow('Someone else changed')
    expect((await jobs.findJob(asOwner(orgA), jobId))?.description).toBe(
      theirs.description,
    )
  })

  it('is not disturbed by a new status or form setting', async () => {
    const jobId = await jobs.createJob(asOwner(orgA, userId), input)
    await jobs.changeJobStatus(asOwner(orgA), jobId, 'publish')
    await jobs.updateFormSettings(asOwner(orgA), jobId, {
      formFields: { phone: 'required' },
    })
    await jobs.updateJob(
      asOwner(orgA),
      jobId,
      { ...input, title: 'New' },
      input,
    )
    expect((await jobs.findJob(asOwner(orgA), jobId))?.title).toBe('New')
  })

  it('keeps a description on published jobs', async () => {
    const empty = { ...input, description: '' }
    const jobId = await jobs.createJob(asOwner(orgA, userId), input)
    await jobs.changeJobStatus(asOwner(orgA), jobId, 'publish')
    await expect(
      jobs.updateJob(asOwner(orgA), jobId, empty, input),
    ).rejects.toThrow('needs a description')
    await jobs.changeJobStatus(asOwner(orgA), jobId, 'close')
    await jobs.updateJob(asOwner(orgA), jobId, empty, input)
  })
})

it('an unlisted job is open, but left out of the public lists', async () => {
  const unlisted: JobInput = { ...input, visibility: 'unlisted' }
  const listed = await jobs.createJob(asOwner(orgA, userId), input)
  const hidden = await jobs.createJob(asOwner(orgA, userId), unlisted)
  await jobs.changeJobStatus(asOwner(orgA), listed, 'publish')
  await jobs.changeJobStatus(asOwner(orgA), hidden, 'publish')
  const slugs = async () =>
    (await jobs.listOpenJobs(orgA)).map((row) => row.slug).sort()

  expect(await slugs()).toEqual(['engineer'])
  expect((await jobs.listFeedJobs(orgA)).map(({ slug }) => slug)).toEqual([
    'engineer',
  ])
  expect(await jobs.listFeedJobs(orgB)).toEqual([])
  expect(await jobs.findOpenJob(hidden)).toBeDefined()
  expect(
    await jobs.listJobs(asOwner(orgA), { status: 'open', q: '' }),
  ).toHaveLength(2)

  // Neither closing nor listing it changes its address.
  await jobs.changeJobStatus(asOwner(orgA), hidden, 'close')
  expect(await jobs.findOpenJob(hidden)).toBeUndefined()
  await jobs.changeJobStatus(asOwner(orgA), hidden, 'reopen')
  expect(await jobs.findJob(asOwner(orgA), hidden)).toMatchObject({
    slug: 'engineer-2',
    visibility: 'unlisted',
  })
  await jobs.updateJob(asOwner(orgA), hidden, input, unlisted)
  expect(await slugs()).toEqual(['engineer', 'engineer-2'])

  // The form was opened while the job was still unlisted.
  await expect(
    jobs.updateJob(
      asOwner(orgA),
      hidden,
      { ...unlisted, title: 'Late' },
      unlisted,
    ),
  ).rejects.toThrow('Someone else changed')
})

describe('listJobs', () => {
  it('filters by status and title, and counts applicants', async () => {
    const jobId = await jobs.createJob(asOwner(orgA, userId), input)
    await jobs.createJob(asOwner(orgA, userId), {
      ...input,
      title: '100% remote_job',
    })
    const [applied] = await jobs.listStages(asOwner(orgA), jobId)
    await apply(orgA, jobId, applied!.id)
    await apply(orgA, jobId, applied!.id)

    const find = async (title: string) =>
      (await jobs.listJobs(asOwner(orgA), { status: 'draft', q: title })).map(
        (row) => [row.title, row.people?.applicants],
      )
    expect(await find('ENGIN')).toEqual([['Engineer', 2]])
    expect(await find('0%')).toEqual([['100% remote_job', 0]])
    expect(await find('_')).toEqual([['100% remote_job', 0]])
    expect(
      await jobs.listJobs(asOwner(orgA), { status: 'open', q: '' }),
    ).toEqual([])
  })
})

describe('changeJobStatus', () => {
  it('gives every published job its own address and keeps it', async () => {
    const ids = await Promise.all(
      [1, 2, 3].map(() => jobs.createJob(asOwner(orgA, userId), input)),
    )
    await Promise.all(
      ids.map((id) => jobs.changeJobStatus(asOwner(orgA), id, 'publish')),
    )
    const slugs = async () =>
      (await Promise.all(ids.map((id) => jobs.findJob(asOwner(orgA), id)))).map(
        (row) => row?.slug,
      )
    expect((await slugs()).sort()).toEqual([
      'engineer',
      'engineer-2',
      'engineer-3',
    ])

    const first = (await jobs.findJob(asOwner(orgA), ids[0]!))!
    await jobs.updateJob(
      asOwner(orgA),
      first.id,
      { ...input, title: 'New title' },
      input,
    )
    await jobs.changeJobStatus(asOwner(orgA), first.id, 'close')
    await jobs.changeJobStatus(asOwner(orgA), first.id, 'reopen')
    expect(await jobs.findJob(asOwner(orgA), first.id)).toMatchObject({
      status: 'open',
      slug: first.slug,
      publishedAt: first.publishedAt,
    })

    const other = await jobs.createJob(asOwner(orgB, userId), input)
    await jobs.changeJobStatus(asOwner(orgB), other, 'publish')
    expect((await jobs.findJob(asOwner(orgB), other))?.slug).toBe('engineer')
  })

  it('refuses to publish without a description', async () => {
    const jobId = await jobs.createJob(asOwner(orgA, userId), {
      ...input,
      description: '',
    })
    await expect(
      jobs.changeJobStatus(asOwner(orgA), jobId, 'publish'),
    ).rejects.toThrow('Write a description')
  })

  it('refuses actions that do not fit the status', async () => {
    const jobId = await jobs.createJob(asOwner(orgA, userId), input)
    await expect(
      jobs.changeJobStatus(asOwner(orgA), jobId, 'close'),
    ).rejects.toThrow('Someone else changed')
  })

  it('reopening an archived draft does not publish it', async () => {
    const jobId = await jobs.createJob(asOwner(orgA, userId), input)
    await jobs.changeJobStatus(asOwner(orgA), jobId, 'archive')
    await jobs.changeJobStatus(asOwner(orgA), jobId, 'reopen')
    expect((await jobs.findJob(asOwner(orgA), jobId))?.status).toBe('draft')
  })
})

it('duplicates a job with its stages and questions as a new draft', async () => {
  const jobId = await jobs.createJob(asOwner(orgA, userId), {
    ...input,
    visibility: 'unlisted',
    experienceLevel: 'senior',
  })
  await jobs.addStage(asOwner(orgA), jobId, 'Test task')
  await jobs.saveQuestion(asOwner(orgA), jobId, undefined, {
    label: 'Pick',
    type: 'single_select',
    options: ['a', 'b'],
    required: true,
  })
  const [template] = await getDb()
    .insert(emailTemplate)
    .values({
      organizationId: orgA,
      kind: 'custom',
      name: 'Own',
      subject: 'x',
      body: 'x',
    })
    .returning()
  const confirmationTemplateId = template!.id
  await jobs.updateFormSettings(asOwner(orgA), jobId, {
    confirmationTemplateId,
  })
  await jobs.updateFormSettings(asOwner(orgA), jobId, {
    formFields: { birthDate: 'required', phone: 'hidden' },
  })
  await jobs.changeJobStatus(asOwner(orgA), jobId, 'publish')

  const copyId = await jobs.duplicateJob(asOwner(orgA, userId), jobId)
  expect(await jobs.findJob(asOwner(orgA), copyId)).toMatchObject({
    title: 'Engineer (copy)',
    description: input.description,
    status: 'draft',
    visibility: 'unlisted',
    experienceLevel: 'senior',
    confirmationTemplateId,
    formFields: {
      ...defaultFormSettings,
      birthDate: 'required',
      phone: 'hidden',
    },
    slug: null,
    publishedAt: null,
  })
  expect(await names(copyId)).toEqual(await names(jobId))
  expect(await jobs.listQuestions(asOwner(orgA), copyId)).toMatchObject([
    { label: 'Pick', options: ['a', 'b'], required: true },
  ])
  expect((await jobs.findJob(asOwner(orgA), jobId))?.status).toBe('open')
})

it('keeps all form settings that change at the same time', async () => {
  const jobId = await jobs.createJob(asOwner(orgA, userId), input)
  const settings = async () =>
    (await jobs.findJob(asOwner(orgA), jobId))!.formFields
  expect(await settings()).toEqual(defaultFormSettings)
  const changed = {
    address: 'required',
    xUrl: 'optional',
    resume: 'hidden',
  } as const
  await Promise.all(
    Object.entries(changed).map(([field, setting]) =>
      jobs.updateFormSettings(asOwner(orgA), jobId, {
        formFields: { [field]: setting },
      }),
    ),
  )
  expect(await settings()).toEqual({ ...defaultFormSettings, ...changed })
})

describe('the closing date', () => {
  const later: JobInput = {
    ...input,
    closingDate: '2099-01-31',
    closingTime: '23:59',
    closingTimeZone: 'Asia/Kolkata',
  }
  const none = { closesAt: null, closesAtTimeZone: null }
  const past = new Date('2020-01-01T10:00Z')
  const passed: JobInput = {
    ...input,
    closingDate: '2020-01-01',
    closingTime: '10:00',
    closingTimeZone: 'UTC',
  }
  const find = async (jobId: string, orgId = orgA) =>
    (await jobs.findJob(asOwner(orgId), jobId))!

  /** Sets a closing date in the past, as if time went by. */
  const expire = (jobId: string) =>
    getDb()
      .update(job)
      .set({ closesAt: past, closesAtTimeZone: 'UTC' })
      .where(eq(job.id, jobId))

  async function create(
    actions: Parameters<typeof jobs.changeJobStatus>[2][],
    expired = true,
    orgId = orgA,
  ) {
    const jobId = await jobs.createJob(asOwner(orgId, userId), input)
    for (const action of actions) {
      await jobs.changeJobStatus(asOwner(orgId), jobId, action)
    }
    if (expired) await expire(jobId)
    return jobId
  }

  it('is saved, changed and removed, and must be in the future', async () => {
    expect(await find(await create([], false))).toMatchObject(none)
    const jobId = await jobs.createJob(asOwner(orgA, userId), later)
    expect(await find(jobId)).toMatchObject({
      closesAt: new Date('2099-01-31T18:29Z'),
      closesAtTimeZone: 'Asia/Kolkata',
    })
    const future = 'Choose a time in the future.'
    await expect(jobs.createJob(asOwner(orgA, userId), passed)).rejects.toThrow(
      future,
    )
    await expect(
      jobs.updateJob(asOwner(orgA), jobId, passed, later),
    ).rejects.toThrow(future)
    // Someone who opened the job before it had a date.
    await expect(
      jobs.updateJob(asOwner(orgA), jobId, { ...input, title: 'Late' }, input),
    ).rejects.toThrow('Someone else changed')
    await jobs.updateJob(
      asOwner(orgA),
      jobId,
      { ...later, title: 'New' },
      later,
    )
    await jobs.updateJob(asOwner(orgA), jobId, input, {
      ...later,
      title: 'New',
    })
    expect(await find(jobId)).toMatchObject(none)
  })

  it('may stay in the past while other details change', async () => {
    const jobId = await create(['publish', 'close'])
    await jobs.updateJob(
      asOwner(orgA),
      jobId,
      { ...passed, title: 'New' },
      passed,
    )
    expect(await find(jobId)).toMatchObject({ title: 'New', closesAt: past })
    await expect(
      jobs.updateJob(
        asOwner(orgA),
        jobId,
        { ...passed, closingTime: '11:00' },
        { ...passed, title: 'New' },
      ),
    ).rejects.toThrow('Choose a time in the future.')
  })

  it('closes open jobs of every organization once it has passed', async () => {
    const due = [
      await create(['publish']),
      await create(['publish'], true, orgB),
    ]
    const others = [
      await create(['publish'], false),
      await create([]),
      await create(['publish', 'close']),
      await create(['publish', 'archive']),
    ]
    const future = await create(['publish'], false)
    await jobs.updateJob(asOwner(orgA), future, later, input)
    const before = await Promise.all([...others, future].map((id) => find(id)))

    await jobs.closeExpiredJobs()
    expect(await find(due[0]!)).toMatchObject({
      status: 'closed',
      closesAt: past,
    })
    expect((await find(due[1]!, orgB)).status).toBe('closed')
    // What the public page and the application form look up.
    expect(await jobs.findOpenJob(due[0]!)).toBeUndefined()
    const rows = () => getDb().select().from(job).orderBy(job.id)
    const after = await rows()
    await jobs.closeExpiredJobs()
    expect(await rows()).toEqual(after)
    expect(
      await Promise.all([...others, future].map((id) => find(id))),
    ).toEqual(before)
  })

  it('leaves a job open whose date moves while the job is being closed', async () => {
    const jobId = await create(['publish'])
    let closing: Promise<void> | undefined
    await getDb().transaction(async (tx) => {
      await tx.update(job).set(none).where(eq(job.id, jobId))
      closing = jobs.closeExpiredJobs()
      // Long enough for it to reach the row, which is locked here.
      await new Promise((resolve) => setTimeout(resolve, 200))
    })
    await closing
    expect((await find(jobId)).status).toBe('open')
  })

  it('leaves the applications alone, and the team can go on', async () => {
    const jobId = await create(['publish'])
    const [applied, screening] = await jobs.listStages(asOwner(orgA), jobId)
    await apply(orgA, jobId, applied!.id)
    const read = () => getDb().select().from(application)
    const before = await read()
    await jobs.closeExpiredJobs()
    expect(await read()).toEqual(before)
    expect(await getDb().select().from(emailMessage)).toEqual([])
    await changeApplications(asOwner(orgA, userId), [before[0]!.id], {
      action: 'move',
      stageId: screening!.id,
    })
    expect((await read())[0]?.stageId).toBe(screening!.id)
  })

  it('is removed by reopening after it, and kept before it', async () => {
    for (const action of ['close', 'archive'] as const) {
      const jobId = await create(['publish', action])
      expect(await jobs.changeJobStatus(asOwner(orgA), jobId, 'reopen')).toBe(
        true,
      )
      await jobs.closeExpiredJobs()
      expect(await find(jobId)).toMatchObject({ status: 'open', ...none })
    }
    const jobId = await jobs.createJob(asOwner(orgA, userId), later)
    await jobs.changeJobStatus(asOwner(orgA), jobId, 'publish')
    await jobs.changeJobStatus(asOwner(orgA), jobId, 'close')
    expect(await jobs.changeJobStatus(asOwner(orgA), jobId, 'reopen')).toBe(
      false,
    )
    expect((await find(jobId)).closesAt).not.toBeNull()
  })

  it('stops a draft from being published once it has passed', async () => {
    const jobId = await create([])
    await expect(
      jobs.changeJobStatus(asOwner(orgA), jobId, 'publish'),
    ).rejects.toThrow(
      'The closing date has passed. Change or remove it before you publish this job.',
    )
    await jobs.changeJobStatus(asOwner(orgA), jobId, 'archive')
    await jobs.changeJobStatus(asOwner(orgA), jobId, 'reopen')
    expect(await find(jobId)).toMatchObject({ status: 'draft', closesAt: past })
  })

  it('is not copied to a duplicate', async () => {
    const copyId = await jobs.duplicateJob(
      asOwner(orgA, userId),
      await create([]),
    )
    expect(await find(copyId)).toMatchObject(none)
  })
})

describe('stages', () => {
  it('are added before Hired and can be reordered between the ends', async () => {
    const jobId = await jobs.createJob(asOwner(orgA, userId), input)
    const added = await jobs.addStage(asOwner(orgA), jobId, 'Test task')
    expect(await names(jobId)).toEqual([
      'Applied',
      'Screening',
      'Interview',
      'Offer',
      'Test task',
      'Hired',
    ])
    expect((await jobs.listStages(asOwner(orgA), jobId))[4]?.id).toBe(added)
    const ids = (await jobs.listStages(asOwner(orgA), jobId)).map(
      (stage) => stage.id,
    )
    const [first, second, ...rest] = ids as [string, string, ...string[]]
    await expect(
      jobs.reorder(asOwner(orgA), jobId, 'stages', [second, first, ...rest]),
    ).rejects.toThrow('Applied must stay first')
    await expect(
      jobs.reorder(asOwner(orgA), jobId, 'stages', [first, first, ...rest]),
    ).rejects.toThrow(
      'The list has changed meanwhile, so its order was not saved.',
    )
    expect((await names(jobId)).slice(0, 2)).toEqual(['Applied', 'Screening'])
    await jobs.reorder(asOwner(orgA), jobId, 'stages', [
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
    const jobId = await jobs.createJob(asOwner(orgA, userId), input)
    const otherJob = await jobs.createJob(asOwner(orgA, userId), input)
    const stages = await jobs.listStages(asOwner(orgA), jobId)
    const [applied, screening, interview] = stages.map((stage) => stage.id)
    const foreign = (await jobs.listStages(asOwner(orgA), otherJob))[1]!.id
    await apply(orgA, jobId, screening!)

    const remove = (stageId: string, moveTo?: string) =>
      jobs.deleteStage(asOwner(orgA, userId), jobId, stageId, moveTo)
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
    expect(
      await getDb()
        .select({ name: stageTable.name, position: stageTable.position })
        .from(stageTable)
        .where(eq(stageTable.jobId, jobId))
        .orderBy(stageTable.position),
    ).toEqual([
      { name: 'Applied', position: 0 },
      { name: 'Interview', position: 1 },
      { name: 'Offer', position: 2 },
      { name: 'Hired', position: 3 },
    ])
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

describe('the automatic email of a stage', () => {
  const email: AutomaticEmail = {
    subject: 'Hi [first name]',
    body: 'About [job title]',
    sendAs: null,
    delayMinutes: 30,
    active: true,
  }
  let jobId: string
  let stageId: string
  let viewer: Viewer

  const join = async (name: string, role?: JobRole, orgId = orgA) => {
    const [person] = await getDb()
      .insert(user)
      .values({ name, email: `${name}@x.com` })
      .returning()
    await getDb()
      .insert(member)
      .values({ userId: person!.id, organizationId: orgId, role: 'member' })
    if (role) {
      await getDb()
        .insert(jobMember)
        .values({ organizationId: orgId, jobId, userId: person!.id, role })
    }
    return { orgId, userId: person!.id, role: 'member' }
  }
  const save = (
    next: AutomaticEmail | null,
    original: AutomaticEmail | null = null,
    by = viewer,
    id = stageId,
    undoKey?: string,
  ) => jobs.saveAutomaticEmail(by, id, next, original, undoKey)
  const saved = (id = jobId) => jobs.listAutomaticEmails(viewer, id)

  beforeEach(async () => {
    viewer = asOwner(orgA, userId)
    jobId = await jobs.createJob(viewer, input)
    stageId = (await jobs.listStages(viewer, jobId))[2]!.id
  })

  it('is added, changed and removed, but not over a change by someone else', async () => {
    const paused = { ...email, active: false }
    await save(email)
    expect(await saved()).toEqual([{ stageId, ...email, sender: null }])
    // The answer was lost, and they press Save again.
    await save(email)
    await save(paused, email)
    for (const next of [{ ...email, subject: 'Mine' }, null])
      await expect(save(next, email)).rejects.toThrow(automaticEmailChanged)
    expect(await saved()).toEqual([{ stageId, ...paused, sender: null }])
    await save(null, paused)
    expect(await saved()).toEqual([])
  })

  it('can be sent by who can write to the candidates of the job', async () => {
    let last: AutomaticEmail | null = null
    for (const role of ['full_access', 'can_hire'] as const) {
      const { userId: sendAs } = await join(role, role)
      const next = { ...email, sendAs }
      await save(next, last)
      last = next
      expect(await saved()).toEqual([{ stageId, ...next, sender: role }])
    }
    const before = await saved()
    const others = [
      await join('nobody'),
      await join('reviewer', 'can_review'),
      await join('writer', 'can_create'),
      await join('spy', undefined, orgB),
      { userId: crypto.randomUUID() },
    ]
    for (const { userId: sendAs } of others)
      await expect(save({ ...email, sendAs })).rejects.toThrow(senderRefused)
    expect(await saved()).toEqual(before)
  })

  describe('from someone who can no longer send', () => {
    let gone: AutomaticEmail & { sendAs: string }
    const undo = (
      before: AutomaticEmail | null,
      after: AutomaticEmail | null,
      key?: string,
      id = stageId,
    ) => save(before, after, viewer, id, key)

    beforeEach(async () => {
      const { userId: sendAs } = await join('Grace', 'can_hire')
      gone = { ...email, sendAs, delayMinutes: 1440, active: false }
      await save(gone)
    })
    const ends = {
      'lost the role': () =>
        getDb()
          .update(jobMember)
          .set({ role: 'can_review' })
          .where(eq(jobMember.userId, gone.sendAs)),
      'left the company': () =>
        getDb().delete(member).where(eq(member.userId, gone.sendAs)),
      'has no account any more': () =>
        getDb().delete(user).where(eq(user.id, gone.sendAs)),
    }

    it.each(Object.entries(ends))(
      'comes back as it was with an Undo, when they %s',
      async (how, end) => {
        const sender = how === 'has no account any more' ? null : 'Grace'
        const back = [{ stageId, ...gone, sender }]
        for (const next of [null, email, { ...email, active: false }]) {
          const key = await save(next, gone)
          // The first time after the change, and then before it.
          await end()
          await undo(gone, next, key)
          expect(await saved()).toEqual(back)
          // The answer was lost, and they press Undo again.
          await undo(gone, next, key)
          expect(await saved()).toEqual(back)
        }
      },
    )

    it('is refused in any other way', async () => {
      await ends['lost the role']()
      const { userId: spy } = await join('spy', undefined, orgB)
      const other = (await jobs.listStages(viewer, jobId))[1]!.id
      // From the form.
      await expect(save({ ...gone, subject: 'New' }, gone)).rejects.toThrow(
        senderRefused,
      )
      const key = await save(null, gone)
      const attempts: Parameters<typeof undo>[] = [
        [gone, null],
        [gone, null, 'x'.repeat(64)],
        [{ ...gone, sendAs: spy }, null, key],
        [{ ...gone, subject: 'New' }, null, key],
        [gone, email, key],
        [gone, null, key, other],
      ]
      for (const attempt of attempts)
        await expect(undo(...attempt)).rejects.toThrow(senderRefused)
      await save(email)
      await expect(undo(gone, null, key)).rejects.toThrow(automaticEmailChanged)
      expect(await saved()).toEqual([{ stageId, ...email, sender: null }])
    })
  })

  it('is only for who may change the stages', async () => {
    await save(email)
    const before = await saved()
    const refused = [
      await join('hires', 'can_hire'),
      await join('reviews', 'can_review'),
      await join('creates', 'can_create'),
      await join('nobody'),
      asOwner(orgB, userId),
    ]
    for (const by of refused) {
      for (const next of [{ ...email, active: false }, null])
        await expect(save(next, email, by)).rejects.toThrow()
      expect(await jobs.listAutomaticEmails(by, jobId)).toEqual([])
      expect(await listTeamSenders(by, jobId)).toEqual([])
    }
    expect(await saved()).toEqual(before)
    const lead = await join('full', 'full_access')
    expect(await jobs.listAutomaticEmails(lead, jobId)).toEqual(before)
    await save(null, email, lead)
    expect(await saved()).toEqual([])
  })

  it('is refused for Applied, and when something is wrong with it', async () => {
    const [applied] = await jobs.listStages(viewer, jobId)
    await expect(save(email, null, viewer, applied!.id)).rejects.toThrow(
      'The Applied stage cannot have an automatic email.',
    )
    for (const [changes, message] of [
      [{ subject: ' ' }, 'Enter a subject.'],
      [{ body: '' }, 'Write a message.'],
      [{ body: 'Hi [nme]' }, "HirePug can't fill in [nme]."],
      // The type says so too, but not to who calls the server directly.
      [JSON.parse('{ "delayMinutes": 20 }'), 'Choose a time from the list.'],
    ] as const)
      await expect(save({ ...email, ...changes })).rejects.toThrow(message)
    expect(await saved()).toEqual([])
  })

  it('is copied with the job, also paused, and goes with its stage', async () => {
    await save({ ...email, active: false })
    const copyId = await jobs.duplicateJob(viewer, jobId)
    const stages = await jobs.listStages(viewer, copyId)
    expect(await saved(copyId)).toEqual([
      { stageId: stages[2]!.id, ...email, active: false, sender: null },
    ])
    expect(await names(copyId)).toEqual(await names(jobId))
    await jobs.deleteStage(viewer, jobId, stageId)
    expect(await saved()).toEqual([])
    expect(await saved(copyId)).toHaveLength(1)
  })
})

it('deleting an organization removes its jobs', async () => {
  const jobId = await jobs.createJob(asOwner(orgA, userId), input)
  const [applied] = await jobs.listStages(asOwner(orgA), jobId)
  await apply(orgA, jobId, applied!.id)
  await getDb().delete(organization).where(eq(organization.id, orgA))
  expect(await getDb().select().from(job)).toEqual([])
})

it('returns the id of a question it adds or saves', async () => {
  const jobId = await jobs.createJob(asOwner(orgA, userId), input)
  const question = {
    label: 'When?',
    type: 'short_text' as const,
    options: [],
    required: false,
  }
  const id = await jobs.saveQuestion(asOwner(orgA), jobId, undefined, question)
  expect(await jobs.listQuestions(asOwner(orgA), jobId)).toMatchObject([{ id }])
  expect(
    await jobs.saveQuestion(asOwner(orgA), jobId, id, {
      ...question,
      label: 'Now?',
    }),
  ).toBe(id)
})

it('keeps the order of questions when the list has changed meanwhile', async () => {
  const jobId = await jobs.createJob(asOwner(orgA, userId), input)
  const ids: string[] = []
  for (const label of ['First?', 'Second?', 'Third?']) {
    ids.push(
      await jobs.saveQuestion(asOwner(orgA), jobId, undefined, {
        label,
        type: 'short_text',
        options: [],
        required: false,
      }),
    )
  }
  await jobs.deleteQuestion(asOwner(orgA), jobId, ids[2]!)
  await expect(
    jobs.reorder(asOwner(orgA), jobId, 'questions', [...ids].reverse()),
  ).rejects.toThrow(
    'The list has changed meanwhile, so its order was not saved.',
  )
  expect(await jobs.listQuestions(asOwner(orgA), jobId)).toMatchObject([
    { id: ids[0] },
    { id: ids[1] },
  ])
})
