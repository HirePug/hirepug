import { eq } from 'drizzle-orm'
import type { PgBoss } from 'pg-boss'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { noteChanged, saveNoteSchema } from '#/lib/application.ts'
import { interviewChanged, toZonedTime } from '#/lib/interviews.ts'
import * as applications from '#/server/db/applications.ts'
import {
  createCalendarLink,
  listFeedEvents,
} from '#/server/db/calendar-feed.ts'
import { getDb } from '#/server/db/client.ts'
import { exportApplications } from '#/server/db/exports.ts'
import * as feedback from '#/server/db/feedback.ts'
import { addToTeam } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import {
  activity,
  application,
  emailMessage,
  interview,
  interviewInterviewer,
  jobMember,
  member,
  note,
  organization,
  user,
} from '#/server/db/schema.ts'
import { seedLarge } from '#/server/db/seed.ts'
import { runtime } from '#/server/runtime.ts'
import { asOwner } from '../../../test/viewer.ts'

// What the team does with applications after they arrive.

let ada: string
let bob: string
let spy: string
let orgA: string
let orgB: string
let jobId: string
let stages: Awaited<ReturnType<typeof jobs.listStages>>

const everything = { q: '', page: 1 } as const

async function createUser(name: string, orgId: string) {
  const [row] = await getDb()
    .insert(user)
    .values({ name, email: `${name}@x.com` })
    .returning()
  await getDb()
    .insert(member)
    .values({ userId: row!.id, organizationId: orgId, role: 'owner' })
  return row!.id
}

async function createOrg(slug: string) {
  const [row] = await getDb()
    .insert(organization)
    .values({ name: slug, slug })
    .returning()
  return row!.id
}

const apply = (name: string, job = jobId, actorId?: string) =>
  applications
    .createApplication(orgA, job, {
      fullName: name,
      email: `${name.toLowerCase().replaceAll(' ', '.')}@example.com`,
      phone: null,
      linkedinUrl: null,
      coverLetter: null,
      source: actorId ? {} : 'careers_page',
      consentGivenAt: actorId ? null : new Date(),
      addedBy: actorId ? asOwner(orgA, actorId) : undefined,
      resume: null,
      answers: [],
    })
    .then(({ id }) => id)

const find = async (id: string) =>
  (await applications.findApplication(asOwner(orgA), id))!
const change = (ids: string[], what: applications.ApplicationChange) =>
  applications.changeApplications(asOwner(orgA, ada), ids, what)
const stage = (name: string) => stages.find((row) => row.name === name)!.id

const meeting = {
  date: '2099-01-02',
  time: '10:00',
  timeZone: 'Asia/Kolkata',
  durationMinutes: 45,
  locationType: 'video' as const,
  locationOrLink: '',
  instructions: '',
  includeCandidate: true,
  notes: '',
  sendEmail: false,
}

beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  orgA = await createOrg('a')
  orgB = await createOrg('b')
  ada = await createUser('Ada', orgA)
  bob = await createUser('Bob', orgA)
  spy = await createUser('Spy', orgB)
  jobId = await jobs.createJob(asOwner(orgA, ada), {
    ...newJob,
    title: 'Engineer',
  })
  stages = await jobs.listStages(asOwner(orgA), jobId)
})

describe('changeApplications', () => {
  it('moves, hires and records who did it', async () => {
    const id = await apply('Grace')
    await change([id], { action: 'move', stageId: stage('Offer') })
    expect(await find(id)).toMatchObject({
      status: 'active',
      stageId: stage('Offer'),
    })
    await change([id], { action: 'move', stageId: stage('Hired') })
    expect((await find(id)).status).toBe('hired')
    // Moving there again changes nothing.
    expect(
      await change([id], { action: 'move', stageId: stage('Hired') }),
    ).toEqual({ changed: 0 })
    await change([id], { action: 'move', stageId: stage('Interview') })
    const { status, timeline } = await find(id)
    expect(status).toBe('active')
    expect(
      timeline.map(({ type, actor, data }) => [type, actor, data.to?.name]),
    ).toEqual([
      ['moved', 'Ada', 'Interview'],
      ['moved', 'Ada', 'Hired'],
      ['moved', 'Ada', 'Offer'],
      ['applied', null, undefined],
    ])
  })

  it('rejects and restores, back to hired when they were', async () => {
    const id = await apply('Grace')
    await change([id], { action: 'move', stageId: stage('Hired') })
    await change([id], { action: 'reject', details: 'changed her mind' })
    expect(await find(id)).toMatchObject({
      status: 'rejected',
      rejectedReason: 'changed her mind',
    })
    // Not twice, and not while rejected.
    expect(await change([id], { action: 'withdraw' })).toEqual({
      changed: 0,
    })
    expect(
      await change([id], { action: 'move', stageId: stage('Applied') }),
    ).toEqual({ changed: 0 })
    await change([id], { action: 'restore' })
    expect(await find(id)).toMatchObject({
      status: 'hired',
      rejectedReason: null,
    })
  })

  it('changes several at once and skips those it does not apply to', async () => {
    const ids = [await apply('A'), await apply('B'), await apply('C')]
    await change([ids[0]!], { action: 'withdraw' })
    expect(await change(ids, { action: 'reject' })).toEqual({ changed: 2 })
    expect((await find(ids[0]!)).status).toBe('withdrawn')
    expect((await applications.listPipeline(asOwner(orgA), jobId)).length).toBe(
      0,
    )
  })

  it('makes simultaneous changes wait for each other', async () => {
    const id = await apply('Grace')
    // Several rounds, because not every pair really overlaps.
    for (const names of [
      ['Screening', 'Interview'],
      ['Offer', 'Applied'],
      ['Screening', 'Interview'],
    ]) {
      await Promise.all(
        names.map((name) =>
          change([id], { action: 'move', stageId: stage(name) }),
        ),
      )
    }
    const moves = (await find(id)).timeline.filter(
      (entry) => entry.type === 'moved',
    )
    expect(moves).toHaveLength(6)
  })

  it('refuses a stage of another job', async () => {
    const id = await apply('Grace')
    const other = await jobs.createJob(asOwner(orgA, ada), newJob)
    const [foreign] = await jobs.listStages(asOwner(orgA), other)
    await expect(
      change([id], { action: 'move', stageId: foreign!.id }),
    ).rejects.toThrow('stage does not exist')
  })
})

it('filters applications by name, email, stage, status and job', async () => {
  const grace = await apply('Grace Hopper')
  await apply('Alan_Turing')
  const other = await jobs.createJob(asOwner(orgA, ada), {
    ...newJob,
    title: 'Cook',
  })
  await apply('Grace Hopper', other)
  await change([grace], { action: 'move', stageId: stage('Offer') })
  await change([grace], { action: 'reject' })

  const names = async (
    filter: Partial<Parameters<typeof applications.listApplications>[1]>,
  ) =>
    (
      await applications.listApplications(asOwner(orgA), {
        ...everything,
        ...filter,
      })
    ).rows.map((row) => `${row.fullName}, ${row.jobTitle}`)
  expect(await names({})).toHaveLength(3)
  expect(await names({ q: 'HOPPER' })).toHaveLength(2)
  expect(await names({ q: 'turing@example' })).toEqual([
    'Alan_Turing, Engineer',
  ])
  // Not a placeholder for any character.
  expect(await names({ q: 'e_H' })).toEqual([])
  expect(await names({ status: ['rejected'] })).toEqual([
    'Grace Hopper, Engineer',
  ])
  expect(await names({ stage: ['Offer'] })).toEqual(['Grace Hopper, Engineer'])
  expect(await names({ jobId: other })).toEqual(['Grace Hopper, Cook'])
})

it('puts everyone of a job in the right tabs, and counts them', async () => {
  const people = {
    'Ann Active': 'Applied',
    'Ina Interview': 'Interview',
    'Han Hired': 'Hired',
    'Rob Rejected': 'Interview',
    'Will Withdrew': 'Offer',
  }
  const ids: Record<string, string> = {}
  for (const [name, stageName] of Object.entries(people)) {
    ids[name] = await apply(name)
    if (stageName === 'Applied') continue
    await change([ids[name]], { action: 'move', stageId: stage(stageName) })
  }
  await change([ids['Rob Rejected']!], { action: 'reject' })
  await change([ids['Will Withdrew']!], { action: 'withdraw' })
  const other = await jobs.createJob(asOwner(orgA, ada), {
    ...newJob,
    title: 'Cook',
  })
  await apply('Ann Elsewhere', other)

  const tabs = {
    active: ['Ina Interview', 'Ann Active'],
    [stage('Applied')]: ['Ann Active'],
    [stage('Screening')]: [],
    [stage('Interview')]: ['Ina Interview'],
    [stage('Offer')]: [],
    [stage('Hired')]: ['Han Hired'],
    rejected: ['Rob Rejected'],
    withdrawn: ['Will Withdrew'],
  }
  const list = (tab: string, q = '', orgId = orgA) =>
    applications.listApplications(asOwner(orgId), {
      ...everything,
      q,
      jobId,
      tab,
      size: 1,
      withIds: true,
    })
  for (const [tab, names] of Object.entries(tabs)) {
    const { ids: found, total, tabCounts } = await list(tab)
    expect(found).toEqual(names.map((name) => ids[name]))
    expect(total).toBe(names.length)
    expect(tabCounts?.[tab] ?? 0).toBe(names.length)
    let csv = ''
    for await (const part of exportApplications(asOwner(orgA), {
      ...everything,
      jobId,
      tab,
    })) {
      csv += part
    }
    expect(Object.keys(ids).filter((name) => csv.includes(name))).toEqual(
      Object.keys(ids).filter((name) => names.includes(name)),
    )
  }
  // The search counts in every tab.
  const searched = await list('active', 'rob')
  expect(searched).toMatchObject({ total: 0, tabCounts: { rejected: 1 } })
  expect(Object.keys(searched.tabCounts!)).toEqual(['rejected'])
  expect(await list('active', '', orgB)).toMatchObject({
    total: 0,
    tabCounts: {},
  })
  // The export only needs the totals.
  const counted = await applications.listApplications(asOwner(orgA), {
    ...everything,
    jobId,
    tab: 'rejected',
    size: 1,
  })
  expect(counted).toMatchObject({ total: 1, people: 1, tabCounts: undefined })
})

it('records who added a candidate, and refuses the same person twice', async () => {
  const id = await apply('Grace', jobId, ada)
  expect((await find(id)).timeline).toMatchObject([
    {
      type: 'applied',
      actor: 'Ada',
      data: { origin: 'sourced', source: 'Added by the team' },
    },
  ])
  await expect(apply('Grace', jobId, ada)).rejects.toThrow(
    'This candidate has already applied',
  )
})

it('keeps what the team enters about a returning candidate', async () => {
  const add = async (input: object) =>
    applications
      .createApplication(
        orgA,
        await jobs.createJob(asOwner(orgA, ada), newJob),
        {
          fullName: 'Marie',
          email: 'marie@example.com',
          phone: '111',
          linkedinUrl: null,
          coverLetter: null,
          source: {},
          consentGivenAt: null,
          resume: null,
          answers: [],
          ...input,
        },
      )
      .then(({ id }) => id)
  await add({})
  const id = await add({
    addedBy: asOwner(orgA, ada),
    fullName: 'Marie Curie',
    phone: null,
    location: 'Paris',
  })
  expect((await find(id)).candidate).toMatchObject({
    fullName: 'Marie Curie',
    phone: '111',
    location: 'Paris',
  })
})

it('keeps email addresses of candidates apart', async () => {
  const { candidate } = await find(await apply('Grace'))
  await apply('Alan')
  const details = {
    fullName: 'Grace H',
    email: 'GRACE@example.com',
    phone: '1',
    location: 'NYC',
    linkedinUrl: null,
    websiteUrl: null,
  }
  await applications.updateCandidate(asOwner(orgA), candidate.id, details)
  expect(
    await applications.findCandidate(asOwner(orgA), candidate.id),
  ).toMatchObject({
    ...details,
    applications: [{ jobTitle: 'Engineer' }],
  })
  await expect(
    applications.updateCandidate(asOwner(orgA), candidate.id, {
      ...details,
      email: 'Alan@example.com',
    }),
  ).rejects.toThrow('Another candidate')
})

it('people change only their own notes', async () => {
  const id = await apply('Grace')
  await feedback.addNote(asOwner(orgA, ada), id, 'Hello')
  const noteId = (await find(id)).notes[0]!.id
  await expect(
    feedback.updateNote(asOwner(orgA, bob), noteId, 'x'),
  ).rejects.toThrow('your own')
  await expect(feedback.deleteNote(asOwner(orgA, bob), noteId)).rejects.toThrow(
    'your own',
  )
  await feedback.updateNote(asOwner(orgA, ada), noteId, 'Hello again')
  expect((await find(id)).notes).toMatchObject([
    { author: 'Ada', body: 'Hello again' },
  ])
  await feedback.deleteNote(asOwner(orgA, ada), noteId)
  expect((await find(id)).notes).toEqual([])
})

describe('a note that was changed in another tab', () => {
  const old = { body: 'Hi @Bob', isPrivate: false }
  let id: string
  let noteId: string
  const stored = async () => ({
    notes: await getDb().select().from(note),
    emails: await getDb().select().from(emailMessage),
  })
  const save = (
    body: string,
    isPrivate: boolean,
    startedFrom: typeof old,
    viewer = asOwner(orgA, ada),
  ) => feedback.updateNote(viewer, noteId, body, isPrivate, startedFrom)

  beforeEach(async () => {
    runtime.boss = { send: vi.fn() } as unknown as PgBoss
    // Bob cannot read private notes.
    await getDb()
      .update(member)
      .set({ role: 'member' })
      .where(eq(member.userId, bob))
    await addToTeam(asOwner(orgA, ada), jobId, bob, 'full_access')
    id = await apply('Grace')
    await feedback.addNote(asOwner(orgA, ada), id, old.body)
    noteId = (await find(id)).notes[0]!.id
  })

  it.each([
    ['text', { ...old, body: 'Older' }],
    ['"Private note"', { ...old, isPrivate: true }],
  ])('is not saved from an older %s', async (_, startedFrom) => {
    const before = await stored()
    expect(before.emails).toMatchObject([{ to: 'Bob@x.com', status: 'queued' }])
    // Private would stop the email to Bob, and Spy would get a new one.
    await getDb()
      .insert(member)
      .values({ userId: spy, organizationId: orgA, role: 'owner' })
    for (const isPrivate of [true, false]) {
      await expect(save('Hi @Spy', isPrivate, startedFrom)).rejects.toThrow(
        noteChanged,
      )
    }
    expect(await stored()).toEqual(before)
  })

  it('is saved again when it is the same, without a second email', async () => {
    const { emails } = await stored()
    await save(old.body, false, { body: 'Older', isPrivate: true })
    expect(await stored()).toMatchObject({ notes: [old], emails })
  })

  it('is saved from what is stored', async () => {
    await save('Newer', true, old)
    await save('Newest', false, { body: 'Newer', isPrivate: true })
    expect((await stored()).notes).toMatchObject([
      { body: 'Newest', isPrivate: false },
    ])
  })

  it('says nothing about that to who may not change it', async () => {
    const older = { ...old, body: 'Older' }
    for (const viewer of [asOwner(orgA, bob), asOwner(orgB, ada)]) {
      await expect(save('x', false, older, viewer)).rejects.toThrow(
        'You can only edit your own notes.',
      )
    }
    // The author, once taken off the job.
    await getDb().delete(jobMember).where(eq(jobMember.userId, ada))
    await expect(
      save('x', false, older, { ...asOwner(orgA, ada), role: 'member' }),
    ).rejects.toThrow('You can only edit your own notes.')
  })

  it('cannot be changed without saying what the form started from', () => {
    const added = { applicationId: id, body: 'x', isPrivate: false }
    const accepts = (input: object) => saveNoteSchema.safeParse(input).success
    expect(accepts(added)).toBe(true)
    expect(accepts({ ...added, note: { id: noteId, ...old } })).toBe(true)
    expect(accepts({ ...added, noteId })).toBe(false)
    expect(accepts({ ...added, note: { id: noteId } })).toBe(false)
    expect(accepts({ ...added, note: { id: noteId, body: old.body } })).toBe(
      false,
    )
  })
})

it('interviews are listed for their interviewers until they end', async () => {
  const id = await apply('Grace')
  const save = (input: object, interviewId?: string) =>
    feedback.saveInterview(asOwner(orgA, ada), id, interviewId, {
      ...meeting,
      interviewerIds: [bob],
      ...input,
    })
  const upcoming = async (userId: string) =>
    (await feedback.listUpcomingInterviews(asOwner(orgA, userId))).map((row) =>
      row.startsAt.toISOString(),
    )

  await expect(save({ interviewerIds: [bob, spy] })).rejects.toThrow(
    'your team',
  )
  await expect(save({ interviewerIds: [] })).rejects.toThrow('your team')
  await save({ date: '2020-01-02' })
  await save({})
  expect(await upcoming(bob)).toEqual(['2099-01-02T04:30:00.000Z'])
  expect(await upcoming(ada)).toEqual([])

  // Not while the candidate is rejected.
  await change([id], { action: 'reject' })
  expect(await upcoming(bob)).toEqual([])
  await change([id], { action: 'restore' })
  expect(await upcoming(bob)).toHaveLength(1)

  const [latest] = await feedback.listInterviews(asOwner(orgA), id)
  await save({ interviewerIds: [ada, bob], time: '11:00' }, latest!.id)
  expect(await upcoming(ada)).toEqual(['2099-01-02T05:30:00.000Z'])
  expect((await feedback.listInterviews(asOwner(orgA), id))[0]).toMatchObject({
    interviewers: [{ name: 'Ada' }, { name: 'Bob' }],
  })

  await feedback.closeInterview(asOwner(orgA, ada), id, latest!.id, 'canceled')
  expect(await upcoming(bob)).toEqual([])
  await expect(save({}, latest!.id)).rejects.toThrow('no longer scheduled')
  expect((await find(id)).timeline.map((entry) => entry.type)).toEqual([
    'interview_canceled',
    'interview_changed',
    'restored',
    'rejected',
    'interview_scheduled',
    'interview_scheduled',
    'applied',
  ])
  // One that started a moment ago is still going on.
  await getDb()
    .update(interview)
    .set({
      status: 'scheduled',
      startsAt: new Date(Date.now() - 44 * 60_000),
    })
    .where(eq(interview.id, latest!.id))
  expect(await upcoming(bob)).toHaveLength(1)
})

it('interviews that start at the same time keep one order', async () => {
  const id = await apply('Grace')
  const plan = async (day: number, count: number) => {
    const rows = await getDb()
      .insert(interview)
      .values(
        Array.from({ length: count }, () => ({
          organizationId: orgA,
          applicationId: id,
          startsAt: new Date(Date.UTC(2099, 0, day)),
          durationMinutes: 45,
          timeZone: 'UTC',
        })),
      )
      .returning({ id: interview.id })
    const ids = rows.map((row) => row.id)
    await getDb()
      .insert(interviewInterviewer)
      .values(
        ids.map((interviewId) => ({
          organizationId: orgA,
          interviewId,
          userId: ada,
        })),
      )
    return ids.sort()
  }
  const later = await plan(3, 1)
  const together = await plan(2, 12)
  const sooner = await plan(1, 1)
  const { url } = await createCalendarLink(ada)
  const token = url.split('/').at(-1)!.replace('.ics', '')

  const check = async () => {
    const upcoming = await feedback.listUpcomingInterviews(asOwner(orgA, ada))
    const ofGrace = await feedback.listInterviews(asOwner(orgA, ada), id)
    const feed = await listFeedEvents(token)
    const soonestFirst = [...sooner, ...together, ...later]
    expect.soft(upcoming.map((row) => row.id)).toEqual(soonestFirst)
    expect
      .soft(ofGrace.map((row) => row.id))
      .toEqual([...later, ...together, ...sooner])
    expect.soft(feed!.map((row) => row.uid)).toEqual(soonestFirst)
  }
  await check()
  // Postgres stores a changed row in another place.
  await getDb()
    .update(interview)
    .set({ notes: 'Changed' })
    .where(eq(interview.id, together[0]!))
  await check()
})

describe('an interview that changed since it was opened', () => {
  let id: string
  const stored = async () => {
    const [row] = await feedback.listInterviews(asOwner(orgA), id)
    const { interviewers, ...rest } = row!
    return {
      ...rest,
      ...toZonedTime(rest.startsAt, rest.timeZone),
      interviewerIds: interviewers.map((person) => person.id),
    }
  }
  const emails = () => getDb().select().from(emailMessage)
  const save = async (
    input: Partial<typeof meeting & { interviewerIds: string[] }>,
    startedFrom: Partial<Awaited<ReturnType<typeof stored>>> = {},
    attempts: (typeof startedFrom)[] = [],
  ) =>
    feedback.saveInterview(
      asOwner(orgA, ada),
      id,
      (await stored()).id,
      { ...meeting, interviewerIds: [ada], sendEmail: true, ...input },
      await Promise.all(
        [startedFrom, ...attempts].map(async (version) => ({
          ...(await stored()),
          ...version,
        })),
      ),
    )

  beforeEach(async () => {
    id = await apply('Grace')
    await feedback.saveInterview(asOwner(orgA, ada), id, undefined, {
      ...meeting,
      interviewerIds: [ada],
    })
  })

  it('is refused, and nothing is stored or sent', async () => {
    const before = [await stored(), await emails(), await find(id)]
    for (const older of [
      { date: '2099-01-03' },
      { time: '10:01' },
      { timeZone: 'Asia/Calcutta' },
      { durationMinutes: 15 },
      { interviewerIds: [bob] },
      { interviewerIds: [ada, bob] },
      { locationOrLink: 'Elsewhere' },
      { notes: 'Older' },
    ]) {
      await expect(save({ durationMinutes: 90 }, older)).rejects.toThrow(
        interviewChanged,
      )
    }
    expect([await stored(), await emails(), await find(id)]).toEqual(before)
  })

  it('is saved again when it is the same', async () => {
    await save({}, { notes: 'Older', interviewerIds: [bob] })
    expect(await stored()).toMatchObject({ interviewerIds: [ada] })
  })

  it('is saved when it is what the form sent before, and not otherwise', async () => {
    const older = { notes: 'Older' }
    // A teammate has changed it since.
    await expect(
      save({ notes: 'New' }, older, [
        { notes: 'Typed' },
        { durationMinutes: 15 },
        { locationType: 'phone' },
        { instructions: 'Older' },
        { includeCandidate: false },
      ]),
    ).rejects.toThrow(interviewChanged)
    expect(await stored()).toMatchObject({ notes: meeting.notes })
    expect(await emails()).toHaveLength(0)
    // One of the earlier attempts was stored, and its answer lost.
    await save({ notes: 'New' }, older, [{ notes: 'Typed' }, {}, older])
    expect(await stored()).toMatchObject({ notes: 'New' })
  })

  it('is saved from what is stored, in any order of its interviewers', async () => {
    const interviewerIds = [bob, ada]
    await save({ interviewerIds })
    await save({ interviewerIds, notes: 'New' }, { interviewerIds })
    await save({ notes: 'Newer' }, { interviewerIds: [ada, bob] })
    expect(await stored()).toMatchObject({
      notes: 'Newer',
      interviewerIds: [ada],
    })
  })

  it('says so when it is no longer scheduled', async () => {
    const { id: interviewId } = await stored()
    await feedback.closeInterview(
      asOwner(orgA, ada),
      id,
      interviewId,
      'completed',
    )
    await expect(save({}, { notes: 'Older' })).rejects.toThrow(
      'no longer scheduled',
    )
  })
})

it('puts the next interview of each application on its card', async () => {
  const id = await apply('Grace', jobId, ada)
  await apply('Alan')
  const other = await jobs.createJob(asOwner(orgA, ada), {
    ...newJob,
    title: 'Cook',
  })
  const elsewhere = await apply('Grace', other)
  const minutes = (count: number) => new Date(Date.now() + count * 60_000)
  const plan = async (
    values: Partial<typeof interview.$inferInsert> & { startsAt: Date },
  ) => {
    const [row] = await getDb()
      .insert(interview)
      .values({
        organizationId: orgA,
        applicationId: id,
        durationMinutes: 45,
        timeZone: 'UTC',
        ...values,
      })
      .returning({ id: interview.id })
    return row!.id
  }
  const card = async (name: string, job = jobId) => {
    const cards = await applications.listPipeline(asOwner(orgA), job)
    expect(cards).toHaveLength(job === jobId ? 2 : 1)
    return cards.find((row) => row.fullName === name)
  }

  await plan({ startsAt: minutes(60), status: 'canceled' })
  await plan({ startsAt: minutes(70), status: 'completed' })
  await plan({ startsAt: minutes(-46) })
  await plan({ applicationId: elsewhere, startsAt: minutes(80) })
  expect(await card('Grace')).toMatchObject({
    origin: 'sourced',
    interview: null,
  })
  expect(await card('Alan')).toMatchObject({
    origin: 'applied',
    interview: null,
  })

  const later = minutes(200)
  const sooner = minutes(100)
  const now = minutes(-44)
  await plan({ startsAt: later })
  await plan({ startsAt: sooner, locationOrLink: 'Office' })
  expect((await card('Grace'))!.interview).toEqual({
    startsAt: sooner,
    locationType: 'video',
    locationOrLink: 'Office',
    candidateRsvp: 'pending',
  })
  const running = await plan({ startsAt: now })
  expect((await card('Grace'))!.interview!.startsAt).toEqual(now)
  await feedback.closeInterview(asOwner(orgA, ada), id, running, 'completed')
  expect((await card('Grace'))!.interview!.startsAt).toEqual(sooner)
  expect((await card('Alan'))!.interview).toBeNull()
  expect((await card('Grace', other))!.interview!.startsAt).not.toEqual(sooner)
})

it('lists the stages of each job in pipeline order', async () => {
  const [found] = await applications.listJobStages(asOwner(orgA))
  expect(found!.stages).toEqual(
    stages.map(({ id, name, kind }) => ({ id, name, kind })),
  )
})

it('another organization cannot read or change any of it', async () => {
  const id = await apply('Grace')
  const { candidate, stageId } = await find(id)
  await feedback.addNote(asOwner(orgA, ada), id, 'Secret')
  const input = { ...meeting, interviewerIds: [ada] }
  await feedback.saveInterview(asOwner(orgA, ada), id, undefined, input)
  const noteId = (await find(id)).notes[0]!.id
  const interviewId = (await feedback.listInterviews(asOwner(orgA), id))[0]!.id
  const snapshot = async () => [
    await find(id),
    await feedback.listInterviews(asOwner(orgA), id),
    await applications.listPipeline(asOwner(orgA), jobId),
  ]
  const before = await snapshot()
  // There is something on the card that the other organization could see.
  expect(before[2]).toMatchObject([
    { origin: 'applied', interview: { locationOrLink: '' } },
  ])

  expect(await applications.findApplication(asOwner(orgB), id)).toBeUndefined()
  expect(
    await applications.findCandidate(asOwner(orgB), candidate.id),
  ).toBeUndefined()
  expect(await applications.listPipeline(asOwner(orgB), jobId)).toEqual([])
  expect(await applications.listJobStages(asOwner(orgB))).toEqual([])
  expect(
    (
      await applications.listApplications(asOwner(orgB), {
        ...everything,
        jobId,
      })
    ).total,
  ).toBe(0)
  expect(await feedback.listInterviews(asOwner(orgB), id)).toEqual([])
  expect(await feedback.listUpcomingInterviews(asOwner(orgB, ada))).toEqual([])

  const spyInput = { ...meeting, interviewerIds: [spy] }
  const attempts: (() => Promise<unknown>)[] = [
    ...(
      [
        { action: 'move', stageId },
        { action: 'reject' },
        { action: 'withdraw' },
        { action: 'restore' },
        { action: 'change_reason' },
      ] as const
    ).map(
      (what) => () =>
        applications.changeApplications(asOwner(orgB, spy), [id], what),
    ),
    () =>
      applications.updateCandidate(asOwner(orgB), candidate.id, {
        ...candidate,
        fullName: 'x',
      }),
    () => feedback.addNote(asOwner(orgB, spy), id, 'x'),
    () => feedback.updateNote(asOwner(orgB, ada), noteId, 'x'),
    () => feedback.deleteNote(asOwner(orgB, ada), noteId),
    () => feedback.saveInterview(asOwner(orgB, spy), id, undefined, spyInput),
    () => feedback.saveInterview(asOwner(orgB, spy), id, interviewId, spyInput),
    () =>
      feedback.closeInterview(asOwner(orgB, spy), id, interviewId, 'canceled'),
  ]
  for (const attempt of attempts) {
    await expect(attempt(), attempt.toString()).rejects.toThrow()
  }
  expect(await snapshot()).toEqual(before)
})

it('deleting an organization removes everything about its candidates', async () => {
  const id = await apply('Grace')
  await feedback.addNote(asOwner(orgA, ada), id, 'x')
  await feedback.saveInterview(asOwner(orgA, ada), id, undefined, {
    ...meeting,
    interviewerIds: [ada],
  })
  await getDb().delete(organization).where(eq(organization.id, orgA))
  for (const table of [application, activity, note, interview]) {
    expect(await getDb().select().from(table)).toEqual([])
  }
})

it('searches 5,000 applications in under 300 ms', async () => {
  const demo = await seedLarge()
  const start = performance.now()
  const found = await applications.listApplications(asOwner(demo), {
    ...everything,
    q: 'candidate-49',
    page: 99,
  })
  expect(performance.now() - start).toBeLessThan(300)
  // 49, 490 to 499 and 4900 to 4999, with the last page instead of the 99th.
  expect(found).toMatchObject({ total: 111, page: 3, pages: 3 })
  expect(found.rows).toHaveLength(11)
}, 30_000)
