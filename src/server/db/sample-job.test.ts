import { asc, eq, sql } from 'drizzle-orm'
import { PgBoss } from 'pg-boss'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { sampleRefused } from '#/lib/jobs.ts'
import { reportRange } from '#/lib/reports.ts'
import { getAuth } from '#/server/auth.ts'
import * as applications from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import { countExpiring, removeSampleData } from '#/server/db/deletion.ts'
import { sendCandidateEmail } from '#/server/db/emails.ts'
import { exportApplications, exportCandidates } from '#/server/db/exports.ts'
import * as feedback from '#/server/db/feedback.ts'
import { getJobsOverview, getOnboarding } from '#/server/db/home.ts'
import * as jobs from '#/server/db/jobs.ts'
import { getReport } from '#/server/db/reports.ts'
import { saveDraft, saveReview, skipReview } from '#/server/db/reviews.ts'
import {
  activity,
  applicationTable as application,
  candidate,
  emailMessage,
  job,
  jobMember,
  jobViewDaily,
  member,
  organization,
  source,
  stage,
  user,
} from '#/server/db/schema.ts'
import * as sources from '#/server/db/sources.ts'
import { createEmailQueue } from '#/server/jobs/email.ts'
import { createFileQueue } from '#/server/jobs/files.ts'
import { runtime } from '#/server/runtime.ts'
import { samePeriod } from '../../../test/deletion.ts'
import { asOwner } from '../../../test/viewer.ts'

let boss: PgBoss
beforeAll(async () => {
  boss = new PgBoss(process.env.DATABASE_URL!)
  await boss.start()
  await createEmailQueue(boss)
  await createFileQueue(boss)
  runtime.boss = boss
})
afterAll(() => boss.stop())

/** Signs up through the auth API, as the pages do. */
async function createCompany(slug: string) {
  const { headers, response } = await getAuth().api.signUpEmail({
    body: {
      name: `${slug} owner`,
      email: `${slug}@example.com`,
      password: 'correct horse',
    },
    returnHeaders: true,
  })
  const cookie = headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
  const { id } = await getAuth().api.createOrganization({
    body: { name: slug, slug },
    headers: new Headers({ cookie }),
  })
  return { orgId: id, viewer: asOwner(id, response.user.id) }
}

const samplePeople = (orgId: string) =>
  getDb()
    .select({
      id: application.id,
      candidateId: candidate.id,
      name: candidate.fullName,
      email: candidate.email,
      isSample: candidate.isSample,
      stage: stage.name,
      origin: application.origin,
      source: source.name,
      status: application.status,
      appliedAt: application.appliedAt,
      coverLetter: application.coverLetter,
    })
    .from(application)
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .innerJoin(job, eq(job.id, application.jobId))
    .innerJoin(stage, eq(stage.id, application.stageId))
    .innerJoin(source, eq(source.id, application.sourceId))
    .where(sql`${job.organizationId} = ${orgId} and ${job.isSample}`)
    .orderBy(asc(candidate.fullName))

let orgId: string
let viewer: ReturnType<typeof asOwner>
let sampleId: string
let people: Awaited<ReturnType<typeof samplePeople>>

beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  await boss.deleteAllJobs('email')
  ;({ orgId, viewer } = await createCompany('acme'))
  sampleId = (await getJobsOverview(viewer)).sampleJobId!
  people = await samplePeople(orgId)
})

async function realJob() {
  const id = await jobs.createJob(viewer, {
    ...newJob,
    title: 'Cook',
    description: '<p>Work</p>',
  })
  await jobs.changeJobStatus(viewer, id, 'publish')
  return id
}

const apply = (jobId: string, email: string, fullName = 'Ada Real') =>
  applications.createApplication(orgId, jobId, {
    fullName,
    email,
    phone: null,
    linkedinUrl: null,
    coverLetter: null,
    source: {},
    consentGivenAt: null,
    addedBy: viewer,
    resume: null,
    answers: [],
  })

const everything = { q: '' } as const
async function exported(filter: { jobId?: string } = {}) {
  const files = []
  for (const make of [exportApplications, exportCandidates]) {
    let text = ''
    for await (const part of make(viewer, { ...everything, ...filter })) {
      text += part
    }
    files.push(text.trim().split('\r\n').slice(1))
  }
  return files
}

/** Every row of every table that contains a text. */
async function rowsWith(text: string) {
  const { rows: tables } = await getDb().execute<{ name: string }>(sql`
    select format('%I.%I', table_schema, table_name) as name
    from information_schema.tables
    where table_schema in ('public', 'pgboss') and table_type = 'BASE TABLE'`)
  const found: string[] = []
  for (const { name } of tables) {
    const { rows } = await getDb().execute<{ row: string }>(sql`
      select t::text as row from ${sql.raw(name)} t
      where t::text ilike ${`%${text}%`}`)
    found.push(...rows.map(({ row }) => `${name}: ${row}`))
  }
  return found
}

const recipients = async () =>
  (await getDb().select({ to: emailMessage.to }).from(emailMessage)).map(
    (row) => row.to,
  )

const interview = {
  date: '2099-01-05',
  time: '14:00',
  timeZone: 'Asia/Kolkata',
  durationMinutes: 45,
  locationType: 'video' as const,
  locationOrLink: '',
  instructions: '',
  includeCandidate: true,
  notes: '',
  sendEmail: true,
}
const text = { subject: 'Hi', body: 'Hello [first name]' }

it('a new organization has a sample job with four people', async () => {
  const rows = await getDb().select().from(job)
  expect(rows).toMatchObject([
    { id: sampleId, status: 'draft', isSample: true, createdBy: viewer.userId },
  ])
  expect(rows[0]!.title).toBe('Sample job: Office Manager')
  expect(
    await getDb()
      .select({ userId: jobMember.userId, role: jobMember.role })
      .from(jobMember),
  ).toEqual([{ userId: viewer.userId, role: 'lead' }])
  expect(
    people.map((row) => [row.name, row.stage, row.origin, row.source]),
  ).toEqual([
    ['Amara Okafor', 'Applied', 'applied', 'Careers page'],
    ['Kenji Tanaka', 'Offer', 'sourced', 'Referral'],
    ['Liam Weber', 'Applied', 'applied', 'Widget'],
    ['Sofia Rossi', 'Interview', 'sourced', 'LinkedIn'],
  ])
  for (const person of people) {
    expect(person).toMatchObject({ isSample: true, status: 'active' })
    expect(person.email).toMatch(/@example\.com$/)
    expect(person.coverLetter !== null).toBe(person.origin === 'applied')
    const timeline = await getDb()
      .select()
      .from(activity)
      .where(eq(activity.applicationId, person.id))
      .orderBy(asc(activity.createdAt))
    const [first, ...moves] = timeline
    expect(first).toMatchObject({
      type: 'applied',
      createdAt: person.appliedAt,
      data: { origin: person.origin, source: person.source },
    })
    expect(moves.every((row) => row.type === 'moved')).toBe(true)
    // Each move starts where the one before ended, up to their stage now.
    const path = moves.map(({ data }) => [data.from?.name, data.to?.name])
    expect(path.map(([from]) => from)).toEqual(
      ['Applied', ...path.map(([, to]) => to)].slice(0, -1),
    )
    expect(path.at(-1)?.[1] ?? 'Applied').toBe(person.stage)
    const now = Date.now()
    for (const { createdAt } of timeline) {
      expect(createdAt.getTime()).toBeLessThan(now)
      expect(createdAt.getTime()).toBeGreaterThan(now - 14 * 86_400_000)
    }
  }
  expect(await recipients()).toEqual([])
})

it('an organization is created without the sample when that fails', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  // Fails halfway, when the third person needs a source that is not there.
  const list = await sources.listSources(orgId)
  const spy = vi
    .spyOn(sources, 'listSources')
    .mockResolvedValue(list.filter(({ name }) => name !== 'LinkedIn'))
  const other = await createCompany('other')
  spy.mockRestore()
  expect(logged).toHaveBeenCalledWith(
    expect.stringContaining('[sample]'),
    expect.anything(),
  )
  logged.mockRestore()
  expect(
    await getDb().$count(member, eq(member.organizationId, other.orgId)),
  ).toBe(1)
  for (const table of [job, candidate, application, activity, stage]) {
    expect(
      await getDb().$count(table, eq(table.organizationId, other.orgId)),
    ).toBe(0)
  }
})

it('is in no figure of the reports, and a real job is', async () => {
  const [amara, kenji] = people
  const { stages } = (await applications.findApplication(viewer, kenji!.id))!
  await applications.changeApplications(viewer, [kenji!.id], {
    action: 'move',
    stageId: stages.at(-1)!.id,
  })
  await applications.changeApplications(viewer, [amara!.id], {
    action: 'reject',
  })
  // As if it was open once, and someone was answered.
  await getDb()
    .insert(jobViewDaily)
    .values({
      organizationId: orgId,
      jobId: sampleId,
      day: new Date().toISOString().slice(0, 10),
      count: 5,
    })
  await getDb().insert(emailMessage).values({
    organizationId: orgId,
    applicationId: amara!.id,
    sentBy: viewer.userId,
    toCandidate: true,
    to: amara!.email,
    subject: 'Hi',
    body: 'x',
    status: 'sent',
  })
  await getDb().update(application).set({ origin: 'applied' })
  const range = reportRange({ period: '30d', from: '', to: '' })
  for (const jobId of [undefined, sampleId]) {
    const report = await getReport(viewer, range, jobId)
    expect(report.numbers).toEqual({
      openJobs: 0,
      applications: 0,
      hires: 0,
      daysToHire: null,
      rejections: 0,
      daysToReply: null,
    })
    expect(report.jobViews).toEqual([])
    expect(report.sources).toEqual([])
    expect(report.origins).toEqual({ applied: 0, sourced: 0 })
    expect(report.stageDays).toEqual([])
    expect(report.stages.every((row) => !row.reached && !row.now)).toBe(true)
    expect(report.overTime.every((row) => !row.applications)).toBe(true)
  }
  expect(await getReport(viewer, range, sampleId)).toEqual(
    await getReport(viewer, range, crypto.randomUUID()),
  )

  await apply(await realJob(), 'ada@example.com')
  expect((await getReport(viewer, range)).numbers).toMatchObject({
    openJobs: 1,
    applications: 1,
    hires: 0,
    rejections: 0,
  })
})

it('is not in the CSV files', async () => {
  const counts = async (jobId?: string) =>
    (
      await applications.listApplications(viewer, {
        ...everything,
        jobId,
        page: 1,
      })
    ).exported
  expect(await exported()).toEqual([[], []])
  expect(await exported({ jobId: sampleId })).toEqual([[], []])
  expect(await counts()).toEqual(0)

  await apply(await realJob(), 'ada@example.com')
  for (const rows of await exported()) {
    expect(rows).toEqual([expect.stringMatching(/^Ada Real,ada@example\.com,/)])
  }
  expect(await exported({ jobId: sampleId })).toEqual([[], []])
  expect(await counts()).toEqual(1)
  expect(await counts(sampleId)).toEqual(0)
})

it('never emails a sample candidate, but does email the interviewers', async () => {
  const { id, candidateId } = people[0]!
  const owner = 'acme@example.com'
  for (const email of [people[0]!.email, 'someone@example.com']) {
    await applications.updateCandidate(viewer, candidateId, {
      fullName: 'Amara Okafor',
      email,
      phone: null,
      location: null,
      linkedinUrl: null,
      websiteUrl: null,
    })
    await expect(sendCandidateEmail(viewer, id, text)).rejects.toThrow(
      'Sample candidates never get emails.',
    )
    const save = (interviewId?: string) =>
      feedback.saveInterview(viewer, id, interviewId, {
        ...interview,
        interviewerIds: [viewer.userId],
      })
    await save()
    const planned = (await feedback.listInterviews(viewer, id)).find(
      ({ status }) => status === 'scheduled',
    )
    await save(planned!.id)
    await feedback.closeInterview(viewer, id, planned!.id, 'canceled')
    // Planned, changed and canceled.
    expect(await recipients()).toEqual([owner, owner, owner])

    expect(
      await applications.changeApplications(viewer, [id], {
        action: 'reject',
        email: text,
      }),
    ).toEqual({ changed: 1 })
    expect(await recipients()).toEqual([owner, owner, owner])
    await applications.changeApplications(viewer, [id], { action: 'restore' })
    await getDb().delete(emailMessage)
  }
})

it('cannot be published, and nobody can be added to it', async () => {
  const publish = () => jobs.changeJobStatus(viewer, sampleId, 'publish')
  await expect(publish()).rejects.toThrow(sampleRefused)
  await expect(apply(sampleId, 'ada@example.com')).rejects.toThrow(
    sampleRefused,
  )
  await expect(apply(sampleId, people[0]!.email)).rejects.toThrow(sampleRefused)
  // Archiving a draft and bringing it back does not open it either.
  await jobs.changeJobStatus(viewer, sampleId, 'archive')
  await jobs.changeJobStatus(viewer, sampleId, 'reopen')
  expect(await jobs.findJob(viewer, sampleId)).toMatchObject({
    status: 'draft',
    slug: null,
    publishedAt: null,
  })
  expect(await samplePeople(orgId)).toEqual(people)
  expect(await getDb().$count(candidate)).toBe(4)
})

it('a copy is a normal job', async () => {
  const copyId = await jobs.duplicateJob(viewer, sampleId)
  expect(await jobs.findJob(viewer, copyId)).toMatchObject({
    isSample: false,
    status: 'draft',
  })
  expect(await getDb().$count(application, eq(application.jobId, copyId))).toBe(
    0,
  )
  await jobs.changeJobStatus(viewer, copyId, 'publish')
  expect(await jobs.findJob(viewer, copyId)).toMatchObject({ status: 'open' })
})

it('removing it leaves nothing of it, and all of the rest', async () => {
  const other = await createCompany('other')
  const [mate] = await getDb()
    .insert(user)
    .values({ name: 'Bob Mate', email: 'bob@example.com' })
    .returning()
  await getDb()
    .insert(member)
    .values({ organizationId: orgId, userId: mate!.id, role: 'admin' })
  const cook = await realJob()
  await apply(cook, 'ada@example.com')

  const [amara, kenji, liam, sofia] = people
  const { stages } = (await applications.findApplication(viewer, amara!.id))!
  await applications.changeApplications(viewer, [amara!.id, kenji!.id], {
    action: 'move',
    stageId: stages[1]!.id,
  })
  await applications.changeApplications(viewer, [liam!.id], {
    action: 'reject',
    details: 'No',
  })
  await feedback.addNote(viewer, sofia!.id, 'Look at this, @Bob Mate')
  const theirs = { orgId, userId: mate!.id, role: 'admin' }
  const review = { verdict: 3 as const, takeaways: '', ratings: [] }
  await saveReview(theirs, sofia!.id, stages[2]!.id, review)
  await skipReview(viewer, sofia!.id, stages[2]!.id)
  await saveDraft(viewer, sofia!.id, stages[1]!.id, review)
  await feedback.saveInterview(viewer, sofia!.id, undefined, {
    ...interview,
    interviewerIds: [viewer.userId, mate!.id],
  })
  expect(await recipients()).toHaveLength(3)
  const adaBefore = await rowsWith('ada@example.com')
  const otherBefore = await samplePeople(other.orgId)
  expect(otherBefore).toHaveLength(4)

  await removeSampleData(orgId)
  for (const id of [
    sampleId,
    ...people.flatMap((row) => [row.id, row.candidateId]),
  ]) {
    expect(await rowsWith(id)).toEqual([])
  }
  expect(await recipients()).toEqual([])
  expect(await boss.findJobs('email')).toEqual([])
  expect(await rowsWith('ada@example.com')).toEqual(adaBefore)
  expect(await jobs.findJob(viewer, cook)).toMatchObject({ status: 'open' })
  expect(await samplePeople(other.orgId)).toEqual(otherBefore)
  expect((await getJobsOverview(viewer)).sampleJobId).toBeUndefined()

  await removeSampleData(orgId)
  expect(await jobs.findJob(viewer, cook)).toBeDefined()
})

it('keeps a sample candidate who is in a real job', async () => {
  const [amara] = people
  const { id } = await apply(await realJob(), amara!.email, 'Amara Okafor')
  await feedback.addNote(viewer, amara!.id, 'On the sample')
  await expect(sendCandidateEmail(viewer, amara!.id, text)).rejects.toThrow()

  const check = async () => {
    for (const rows of await exported()) {
      expect(rows).toEqual([expect.stringMatching(/^Amara Okafor,/)])
    }
    // Of the two applications, only the real one.
    expect((await exported())[1]![0]).toMatch(/,1,[^,]*$/)
    const range = reportRange({ period: '30d', from: '', to: '' })
    const { numbers } = await getReport(viewer, range)
    expect(numbers.applications).toBe(1)
  }
  await check()
  await removeSampleData(orgId)
  await check()
  expect(await getDb().select().from(application)).toMatchObject([
    { id, candidateId: amara!.candidateId },
  ])
  expect(await rowsWith(sampleId)).toEqual([])
  await sendCandidateEmail(viewer, id, text)
  expect(await recipients()).toEqual([amara!.email])
})

it('the time limit counts it for sample candidates only', async () => {
  const [amara, , liam] = people
  const { id } = await apply(await realJob(), amara!.email, 'Amara Okafor')
  await applications.changeApplications(viewer, [id, liam!.id], {
    action: 'reject',
  })
  // As if all of it was long ago.
  await getDb()
    .update(application)
    .set({ appliedAt: sql`now() - interval '400 days'` })
  await getDb()
    .update(activity)
    .set({ createdAt: sql`now() - interval '400 days'` })
  // Amara, still active in the sample job, and Liam, rejected in it.
  expect(await countExpiring(orgId, samePeriod(30), 0)).toBe(2)
  // Nor does a rejection there make Amara's data stay longer.
  await applications.changeApplications(viewer, [amara!.id, liam!.id], {
    action: 'withdraw',
  })
  expect(await countExpiring(orgId, samePeriod(30), 0)).toBe(2)
})

it('does not count as a first step or as a job', async () => {
  expect(await getOnboarding(orgId)).toMatchObject({
    job: false,
    shared: false,
  })
  expect(await getJobsOverview(viewer)).toMatchObject({
    jobs: 0,
    openJobs: 0,
    waiting: 0,
    sampleJobId: sampleId,
  })
  await apply(await realJob(), 'ada@example.com')
  expect(await getOnboarding(orgId)).toMatchObject({ job: true, shared: true })
  expect(await getJobsOverview(viewer)).toMatchObject({ jobs: 1, waiting: 1 })
})

it('is shown to nobody who is not on it', async () => {
  const outsider = { ...viewer, userId: crypto.randomUUID(), role: 'member' }
  expect((await getJobsOverview(outsider)).sampleJobId).toBeUndefined()
})
