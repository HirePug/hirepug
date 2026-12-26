import { and, eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { jobRoles, keysOf, newTeamMemberSchema } from '#/lib/jobs.ts'
import type { JobRole, QuestionInput } from '#/lib/jobs.ts'
import { receiveApplication } from '#/server/applications.ts'
import * as applications from '#/server/db/applications.ts'
import type { ApplicationChange } from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import { addDepartment } from '#/server/db/departments.ts'
import * as emails from '#/server/db/emails.ts'
import * as feedback from '#/server/db/feedback.ts'
import { getJobsOverview } from '#/server/db/home.ts'
import {
  addToTeam,
  changeTeamRole,
  getHiringTeam,
  listHiringTeam,
  listJobTeam,
  removeFromTeam,
  removeMember,
} from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import { findMembership } from '#/server/db/organizations.ts'
import { getReport } from '#/server/db/reports.ts'
import {
  activity,
  application,
  applicationAnswer,
  candidate,
  emailMessage,
  evaluation,
  interview,
  interviewInterviewer,
  job,
  jobMember,
  jobQuestion,
  member,
  note,
  organization,
  stage,
  user,
} from '#/server/db/schema.ts'

const queueEmail = vi.hoisted(() =>
  vi.fn(
    async (_: unknown, __: unknown, ___: { to: string; text: string }) => {},
  ),
)
vi.mock('#/server/jobs/email.ts', () => ({ queueEmail }))
const emailed = () => queueEmail.mock.calls.map(([, , { to }]) => to).sort()

// Ada owns the company, Bea is an admin and Dan leads job B. Cem, a member, is
// on job A only.
let orgId: string
let ada: Viewer
let bea: Viewer
let cem: Viewer
let dan: Viewer
let jobA: string
let jobB: string
/** An application for each job, by different people. */
let inA: string
let inB: string
let resumeB: string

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

async function createOrg(slug: string) {
  const [row] = await getDb()
    .insert(organization)
    .values({ name: slug, slug })
    .returning()
  return row!.id
}

const putOn = (jobId: string, { userId }: Viewer, role: JobRole) =>
  getDb()
    .insert(jobMember)
    .values({ organizationId: orgId, jobId, userId, role })

const teamOf = async (jobId: string) =>
  Object.fromEntries(
    (
      await getDb()
        .select({ name: user.name, role: jobMember.role })
        .from(jobMember)
        .innerJoin(user, eq(user.id, jobMember.userId))
        .where(eq(jobMember.jobId, jobId))
    ).map(({ name, role }) => [name, role]),
  )

const apply = (
  jobId: string,
  fullName: string,
  addedBy?: Viewer,
  answers: { questionId: string; value: string }[] = [],
) =>
  applications.createApplication(orgId, jobId, {
    fullName,
    email: `${fullName}@example.com`,
    phone: null,
    linkedinUrl: null,
    coverLetter: null,
    source: addedBy ? {} : 'careers_page',
    consentGivenAt: null,
    addedBy,
    resume: {
      storageKey: `${jobId} ${fullName}`,
      originalName: 'cv.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1,
    },
    answers,
  })

const everything = { q: '', stage: '', status: '', page: 1 } as const
const meeting = {
  date: '2099-01-02',
  time: '10:00',
  timeZone: 'UTC',
  durationMinutes: 45,
  locationOrLink: '',
  notes: '',
  sendEmail: true,
}
const details = {
  phone: '1',
  location: null,
  linkedinUrl: null,
  websiteUrl: null,
}
const question: QuestionInput = {
  label: 'Why?',
  type: 'short_text',
  options: [],
  required: false,
}
const range = { from: '2000-01-01', to: '2099-01-01', step: 'month' } as const

const publish = (jobId: string) => jobs.changeJobStatus(ada, jobId, 'publish')

beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  orgId = await createOrg('acme')
  ada = await join('Ada', 'owner')
  bea = await join('Bea', 'admin')
  cem = await join('Cem', 'member')
  dan = await join('Dan', 'member')
  const description = '<p>Hi</p>'
  const departmentId = await addDepartment(orgId, { name: 'Secret' })
  jobA = await jobs.createJob(ada, { ...newJob, title: 'A', description })
  jobB = await jobs.createJob(dan, {
    ...newJob,
    title: 'B',
    description,
    departmentId,
  })
  await putOn(jobA, cem, 'can_review')
  const questionId = await jobs.saveQuestion(dan, jobB, undefined, question)
  inA = await apply(jobA, 'Ann')
  inB = await apply(jobB, 'Bob', undefined, [{ questionId, value: 'Because' }])
  resumeB = (await applications.findApplication(ada, inB))!.resume!.id
  await feedback.addNote(dan, inB, 'Secret')
  await feedback.saveEvaluation(dan, inB, { rating: 4, comment: 'Secret' })
  await feedback.saveInterview(dan, inB, undefined, {
    ...meeting,
    interviewerIds: [dan.userId],
  })
  await emails.sendCandidateEmail(dan, inB, { subject: 'x', body: 'x' })
  queueEmail.mockClear()
})

/** Everything that someone can read about one job. */
async function read(viewer: Viewer, jobId: string, applicationId: string) {
  const found = await applications.findApplication(viewer, applicationId)
  return {
    job: await jobs.findJob(viewer, jobId),
    stages: await jobs.listStages(viewer, jobId),
    questions: await jobs.listQuestions(viewer, jobId),
    board: await applications.listPipeline(viewer, jobId),
    applicants: (
      await applications.listApplications(viewer, { ...everything, jobId })
    ).rows,
    application: found,
    interviews: await feedback.listInterviews(viewer, applicationId),
  }
}

const nothing = {
  job: undefined,
  stages: [],
  questions: [],
  board: [],
  applicants: [],
  application: undefined,
  interviews: [],
}

/** Every row that a change could touch. */
const snapshot = () =>
  Promise.all(
    [
      job,
      stage,
      jobQuestion,
      jobMember,
      candidate,
      application,
      applicationAnswer,
      activity,
      note,
      evaluation,
      interview,
      interviewInterviewer,
      emailMessage,
    ].map((table) => getDb().select().from(table).orderBy(table.id)),
  )

const changes: ((stageId: string) => ApplicationChange)[] = [
  (stageId) => ({ action: 'move', stageId }),
  () => ({ action: 'reject', email: { subject: 'No', body: 'No' } }),
  () => ({ action: 'withdraw' }),
  () => ({ action: 'restore' }),
  () => ({ action: 'change_reason' }),
]

describe('a member who is not on a job', () => {
  it('reads nothing of it, as with an id that does not exist', async () => {
    expect(await read(cem, jobB, inB)).toEqual(nothing)
    const unknown = crypto.randomUUID()
    expect(await read(cem, unknown, unknown)).toEqual(nothing)
    expect(
      await applications.findFileForUser(cem.userId, resumeB),
    ).toBeUndefined()

    for (const viewer of [ada, bea, dan]) {
      expect(await read(viewer, jobB, inB)).toMatchObject({
        job: { title: 'B' },
        stages: { length: 5 },
        questions: [{ label: 'Why?' }],
        board: [{ id: inB }],
        applicants: [{ id: inB }],
        application: {
          answers: [{ value: 'Because' }],
          notes: [{ body: 'Secret' }],
          evaluations: [{ rating: 4 }],
        },
        interviews: [{ status: 'scheduled' }],
      })
      expect(
        await applications.findFileForUser(viewer.userId, resumeB),
      ).toMatchObject({ originalName: 'cv.pdf' })
    }
  })

  it('changes nothing of it, also not what is their own', async () => {
    // Cem was on the job, wrote a note and planned an interview.
    await putOn(jobB, cem, 'full_access')
    await feedback.addNote(cem, inB, 'Mine')
    await feedback.saveInterview(cem, inB, undefined, {
      ...meeting,
      interviewerIds: [cem.userId],
    })
    const own = (await applications.findApplication(cem, inB))!
    const noteId = own.notes.find((row) => row.body === 'Mine')!.id
    const interviewId = (await feedback.listInterviews(cem, inB)).find((row) =>
      row.interviewers.some((person) => person.id === cem.userId),
    )!.id
    expect(await feedback.listUpcomingInterviews(cem)).toHaveLength(1)
    await getDb()
      .delete(jobMember)
      .where(and(eq(jobMember.jobId, jobB), eq(jobMember.userId, cem.userId)))
    expect(await feedback.listUpcomingInterviews(cem)).toEqual([])

    const { stages, questions } = await read(ada, jobB, inB)
    const stageIds = stages.map((row) => row.id)
    const screening = stageIds[1]!
    const questionId = questions[0]!.id
    const input = { ...newJob, title: 'B' }
    const plan = { ...meeting, interviewerIds: [ada.userId] }
    const before = await snapshot()
    queueEmail.mockClear()

    const attempts: (() => Promise<unknown>)[] = [
      () => jobs.updateJob(cem, jobB, { ...input, title: 'x' }, input),
      () =>
        jobs.updateFormSettings(cem, jobB, {
          resumeField: 'hidden',
          phoneField: 'hidden',
          linkedinField: 'hidden',
          coverLetterField: 'hidden',
        }),
      () => jobs.changeJobStatus(cem, jobB, 'publish'),
      () => jobs.changeJobStatus(cem, jobB, 'archive'),
      () => jobs.duplicateJob(cem, jobB),
      () => jobs.addStage(cem, jobB, 'x'),
      () => jobs.renameStage(cem, screening, 'x'),
      () => jobs.deleteStage(cem, jobB, screening),
      () => jobs.reorder(cem, jobB, 'stages', stageIds),
      () => jobs.saveQuestion(cem, jobB, undefined, question),
      () => jobs.saveQuestion(cem, jobB, questionId, question),
      () => jobs.reorder(cem, jobB, 'questions', [questionId]),
      () => apply(jobB, 'New', cem),
      () => apply(jobB, 'Ann', cem),
      ...changes.map(
        (change) => () =>
          applications.changeApplications(cem, [inB], change(screening)),
      ),
      () =>
        applications.updateCandidate(cem, own.candidate.id, {
          ...details,
          fullName: 'x',
          email: 'x@example.com',
        }),
      () => emails.sendCandidateEmail(cem, inB, { subject: 'Hi', body: 'Hi' }),
      () => feedback.addNote(cem, inB, '@Ada'),
      () => feedback.updateNote(cem, noteId, '@Ada'),
      () => feedback.deleteNote(cem, noteId),
      () => feedback.saveEvaluation(cem, inB, { rating: 1, comment: '' }),
      () => feedback.saveInterview(cem, inB, undefined, plan),
      () => feedback.saveInterview(cem, inB, interviewId, plan),
      () => feedback.closeInterview(cem, inB, interviewId, 'completed'),
      () => feedback.closeInterview(cem, inB, interviewId, 'canceled'),
    ]
    for (const attempt of attempts) {
      await expect(attempt(), attempt.toString()).rejects.toThrow(
        /does not exist|only (edit|delete) your own|no longer scheduled/,
      )
    }
    // Says nothing when the question is not there, as for an unknown one.
    await jobs.deleteQuestion(cem, jobB, questionId)

    expect(await snapshot()).toEqual(before)
    expect(queueEmail).not.toHaveBeenCalled()
  })

  it('cannot change it together with a job they are on', async () => {
    const before = await snapshot()
    const stageId = (await jobs.listStages(cem, jobA))[1]!.id
    for (const change of changes) {
      await expect(
        applications.changeApplications(cem, [inA, inB], change(stageId)),
      ).rejects.toThrow('This application does not exist.')
    }
    expect(await snapshot()).toEqual(before)
  })

  it('does not find its candidates', async () => {
    const list = async (viewer: Viewer, filter = {}) => {
      const { rows, total, people } = await applications.listApplications(
        viewer,
        { ...everything, ...filter },
      )
      return [rows.map((row) => row.fullName), total, people]
    }
    expect(await list(cem)).toEqual([['Ann'], 1, 1])
    expect(await list(cem, { q: 'Bob' })).toEqual([[], 0, 0])
    expect(await list(cem, { jobId: jobB })).toEqual([[], 0, 0])
    expect((await list(bea))[1]).toBe(2)
    expect(
      (await applications.listJobStages(cem)).map((row) => row.title),
    ).toEqual(['A'])

    const bob = (await applications.findApplication(ada, inB))!.candidate
    expect(await applications.findCandidate(cem, bob.id)).toBeUndefined()

    // Now Bob applies for job A too.
    await apply(jobA, 'Bob')
    expect(await applications.findCandidate(cem, bob.id)).toMatchObject({
      applications: [{ jobTitle: 'A' }],
    })
    expect(
      (await applications.findCandidate(ada, bob.id))!.applications,
    ).toHaveLength(2)
    await applications.updateCandidate(cem, bob.id, {
      ...details,
      fullName: 'Bobby',
      email: bob.email,
    })
    expect(await applications.findCandidate(ada, bob.id)).toMatchObject({
      fullName: 'Bobby',
      phone: '1',
    })
  })

  it('gets no figures of it', async () => {
    await publish(jobA)
    await publish(jobB)
    const titles = async (viewer: Viewer, department?: string) =>
      (await jobs.listJobs(viewer, { status: 'open', q: '', department })).map(
        (row) => row.title,
      )
    expect(await titles(cem)).toEqual(['A'])
    expect(await titles(cem, 'Secret')).toEqual([])
    expect(await getJobsOverview(cem)).toEqual({
      jobs: 1,
      openJobs: 1,
      departments: [],
      waiting: 1,
      jobsWaiting: 1,
      mostWaiting: { title: 'A', count: 1 },
    })
    const own = await getReport(cem, range)
    expect(own.numbers).toMatchObject({ openJobs: 1, applications: 1 })
    expect(own.stages[0]).toMatchObject({ reached: 1 })
    expect(own).toMatchObject({
      sources: [{ applications: 1 }],
      origins: { applied: 1 },
    })
    expect((await getReport(cem, range, jobA)).numbers).toEqual(own.numbers)
    expect(await getReport(cem, range, jobB)).toEqual(
      await getReport(cem, range, crypto.randomUUID()),
    )

    for (const viewer of [ada, bea]) {
      expect((await titles(viewer)).sort()).toEqual(['A', 'B'])
      expect(await getJobsOverview(viewer)).toMatchObject({
        jobs: 2,
        waiting: 2,
        departments: ['Secret'],
      })
      expect((await getReport(viewer, range)).numbers).toMatchObject({
        openJobs: 2,
        applications: 2,
      })
    }
  })

  it('is not mentioned, invited or emailed about it', async () => {
    const names = async (jobId: string) =>
      (await listJobTeam(orgId, jobId)).map((person) => person.name)
    expect(await names(jobA)).toEqual(['Ada', 'Bea', 'Cem'])
    expect(await names(jobB)).toEqual(['Ada', 'Bea', 'Dan'])

    await feedback.addNote(ada, inB, 'Hi @Cem and @Dan')
    expect(emailed()).toEqual(['Dan@x.com'])
    await expect(
      feedback.saveInterview(ada, inB, undefined, {
        ...meeting,
        interviewerIds: [ada.userId, cem.userId],
      }),
    ).rejects.toThrow('Choose interviewers from your team.')
  })

  it('gets no invitation or cancellation after leaving the job', async () => {
    await putOn(jobB, cem, 'can_hire')
    const plan = { ...meeting, interviewerIds: [cem.userId, dan.userId] }
    await feedback.saveInterview(ada, inB, undefined, plan)
    expect(emailed()).toContain('Cem@x.com')
    const planned = (await feedback.listInterviews(ada, inB)).find(
      (row) => row.interviewers.length === 2,
    )!
    await getDb().delete(jobMember).where(eq(jobMember.userId, cem.userId))
    queueEmail.mockClear()
    await feedback.closeInterview(ada, inB, planned.id, 'canceled')
    expect(emailed()).toEqual(['Bob@example.com', 'Dan@x.com'])
  })
})

describe('emails about new applications', () => {
  /** Applies as a visitor does. Returns who is emailed. */
  const receive = async (jobId: string, title: string, fullName: string) => {
    queueEmail.mockClear()
    await receiveApplication(
      { id: orgId, name: 'acme', slug: 'acme' },
      { id: jobId, title, slug: title },
      {
        fullName,
        email: `${fullName}@example.com`,
        phone: null,
        linkedinUrl: null,
        coverLetter: null,
        source: 'careers_page',
        consentGivenAt: new Date(),
        resume: null,
        answers: [],
      },
    )
    return emailed()
  }
  const choose = (
    { userId }: Viewer,
    setting: Parameters<typeof emails.saveNotificationSetting>[2],
  ) => emails.saveNotificationSetting(orgId, userId, setting)
  const daily = async () => {
    queueEmail.mockClear()
    await emails.sendDailyEmails()
    return Object.fromEntries(
      queueEmail.mock.calls.map(([, , { to, text }]) => [to, text]),
    )
  }

  it('go to the hiring team only, also not to other owners and admins', async () => {
    expect(await receive(jobB, 'B', 'Eve')).toEqual([
      'Dan@x.com',
      'Eve@example.com',
    ])
    expect(await receive(jobA, 'A', 'Fay')).toEqual([
      'Ada@x.com',
      'Cem@x.com',
      'Fay@example.com',
    ])

    await addToTeam(dan, jobB, bea.userId, 'can_review')
    expect(await receive(jobB, 'B', 'Gus')).toEqual([
      'Bea@x.com',
      'Dan@x.com',
      'Gus@example.com',
    ])
    await removeFromTeam(dan, jobB, bea.userId)
    expect(await receive(jobB, 'B', 'Hal')).toEqual([
      'Dan@x.com',
      'Hal@example.com',
    ])

    // They still see the job, and can be mentioned and invited.
    for (const viewer of [ada, bea]) {
      expect(await read(viewer, jobB, inB)).toMatchObject({
        job: { title: 'B' },
        applicants: expect.arrayContaining([
          expect.objectContaining({ id: inB }),
        ]),
      })
    }
    queueEmail.mockClear()
    await feedback.addNote(dan, inB, 'Hi @Bea')
    expect(emailed()).toEqual(['Bea@x.com'])
    queueEmail.mockClear()
    await feedback.saveInterview(dan, inB, undefined, {
      ...meeting,
      interviewerIds: [bea.userId],
    })
    expect(emailed()).toEqual(['Bea@x.com', 'Bob@example.com'])
  })

  it.each(keysOf(jobRoles).filter((role) => role !== 'lead'))(
    'go to someone with the role %s as to the lead',
    async (role) => {
      await putOn(jobB, bea, role)
      expect(await receive(jobB, 'B', 'Eve')).toEqual([
        'Bea@x.com',
        'Dan@x.com',
        'Eve@example.com',
      ])
      await choose(bea, 'daily')
      await choose(dan, 'daily')
      await apply(jobB, 'Gus')
      const sent = await daily()
      expect(Object.keys(sent).sort()).toEqual(['Bea@x.com', 'Dan@x.com'])
      expect(sent['Bea@x.com']).toBe(sent['Dan@x.com'])
    },
  )

  it('come at once only to those who chose that', async () => {
    await choose(ada, 'daily')
    await choose(cem, 'off')
    expect(await receive(jobA, 'A', 'Eve')).toEqual(['Eve@example.com'])
    await apply(jobA, 'Fay')
    expect(Object.keys(await daily())).toEqual(['Ada@x.com'])
  })

  it('list once a day only the jobs someone is on', async () => {
    for (const viewer of [ada, bea, cem]) await choose(viewer, 'daily')
    await apply(jobB, 'Gus')
    expect(await daily()).toEqual({})

    // Being on the job from now on does not bring what came before.
    await putOn(jobB, cem, 'can_review')
    await apply(jobA, 'Hal')
    const sent = await daily()
    expect(Object.keys(sent).sort()).toEqual(['Ada@x.com', 'Cem@x.com'])
    for (const text of Object.values(sent)) {
      expect(text).toContain('Hal')
      expect(text).not.toContain('Gus')
    }

    // Who is on the job when the email goes out counts.
    await apply(jobB, 'Ivy')
    await putOn(jobB, bea, 'can_review')
    await removeFromTeam(dan, jobB, cem.userId)
    expect(await daily()).toEqual({
      'Bea@x.com': expect.stringContaining('Ivy'),
    })
  })

  it('go out early only for the jobs someone is on', async () => {
    await choose(ada, 'daily')
    await choose(bea, 'daily')
    await apply(jobA, 'Hal')
    await apply(jobB, 'Gus')
    await choose(ada, 'immediate')
    await choose(bea, 'immediate')
    expect(emailed()).toEqual(['Ada@x.com'])
    const [, , { text }] = queueEmail.mock.calls[0]!
    expect(text).toContain('Hal')
    expect(text).not.toContain('Gus')
  })

  it('do not go to someone of another company', async () => {
    const other = await createOrg('other')
    const spy = await join('Spy', 'owner', other)
    await putOn(jobB, spy, 'full_access')
    for (const organizationId of [orgId, other]) {
      await getDb()
        .update(jobMember)
        .set({ organizationId })
        .where(eq(jobMember.userId, spy.userId))
      await emails.saveNotificationSetting(other, spy.userId, 'immediate')
      expect(await receive(jobB, 'B', organizationId)).toEqual(
        ['Dan@x.com', `${organizationId}@example.com`].sort(),
      )
      await emails.saveNotificationSetting(other, spy.userId, 'daily')
      await apply(jobB, `Gus ${organizationId}`)
      expect(await daily()).toEqual({})
    }
  })
})

it.each(['can_review', 'can_create', 'full_access'] as const)(
  'a member with the role %s does everything on their job',
  async (role) => {
    await getDb()
      .update(jobMember)
      .set({ role })
      .where(and(eq(jobMember.jobId, jobA), eq(jobMember.userId, cem.userId)))
    const input = { ...newJob, title: 'A', description: '<p>Hi</p>' }
    await jobs.updateJob(cem, jobA, { ...input, title: 'A2' }, input)
    await jobs.changeJobStatus(cem, jobA, 'publish')
    await jobs.addStage(cem, jobA, 'Extra')
    await jobs.saveQuestion(cem, jobA, undefined, question)
    const added = await apply(jobA, 'Added', cem)
    const [, screening] = await jobs.listStages(cem, jobA)
    const move = { action: 'move', stageId: screening!.id } as const
    expect(await applications.changeApplications(cem, [inA, added], move)).toBe(
      2,
    )
    await feedback.addNote(cem, inA, 'Hello')
    await feedback.saveEvaluation(cem, inA, { rating: 3, comment: '' })
    await feedback.saveInterview(cem, inA, undefined, {
      ...meeting,
      interviewerIds: [cem.userId],
    })
    await emails.sendCandidateEmail(cem, inA, { subject: 'Hi', body: 'Hi' })
    expect(await read(cem, jobA, inA)).toMatchObject({
      job: { title: 'A2', status: 'open' },
      stages: { length: 6 },
      application: { notes: [{ body: 'Hello' }], evaluations: [{ rating: 3 }] },
      interviews: { length: 1 },
    })
  },
)

it('owners and admins change jobs without being on them', async () => {
  await putOn(jobA, bea, 'can_review')
  for (const viewer of [ada, bea]) {
    await jobs.addStage(viewer, jobB, `By ${viewer.role}`)
    await feedback.addNote(viewer, inB, 'Hello')
    await applications.changeApplications(viewer, [inB], { action: 'reject' })
    await applications.changeApplications(viewer, [inB], { action: 'restore' })
  }
  expect((await read(ada, jobB, inB)).application!.notes).toHaveLength(3)
  expect(await teamOf(jobB)).toEqual({ Dan: 'lead' })
})

it('making an admin a member hides the jobs they are not on', async () => {
  const setRole = (role: string) =>
    getDb().update(member).set({ role }).where(eq(member.userId, bea.userId))
  const now = async () => (await findMembership(bea.userId))!
  await putOn(jobA, bea, 'full_access')
  await setRole('member')
  expect(await jobs.findJob(await now(), jobB)).toBeUndefined()
  expect(await jobs.findJob(await now(), jobA)).toBeDefined()
  await setRole('admin')
  expect(await jobs.findJob(await now(), jobB)).toBeDefined()
})

it('a place on a job gives nothing in another company', async () => {
  const other = await createOrg('other')
  const spy = await join('Spy', 'member', other)
  // Not on Acme's team, or on the job in the name of their own company.
  await putOn(jobB, spy, 'full_access')
  expect(await read(spy, jobB, inB)).toEqual(nothing)
  await getDb()
    .update(jobMember)
    .set({ organizationId: other })
    .where(eq(jobMember.userId, spy.userId))
  expect(await read(spy, jobB, inB)).toEqual(nothing)
  expect(
    await applications.findFileForUser(spy.userId, resumeB),
  ).toBeUndefined()
  expect(await getJobsOverview(spy)).toMatchObject({ jobs: 0 })
  expect((await getReport(spy, range)).numbers.applications).toBe(0)
  expect(
    (await listJobTeam(orgId, jobB)).map((person) => person.name),
  ).not.toContain('Spy')
  expect(await listJobTeam(other, jobB)).toMatchObject([{ name: 'Spy' }])
})

describe('the lead of a job', () => {
  it('is whoever creates or duplicates it, alone', async () => {
    const copy = await jobs.duplicateJob(cem, jobA)
    expect(await teamOf(copy)).toEqual({ Cem: 'lead' })
    expect(await teamOf(jobA)).toEqual({ Ada: 'lead', Cem: 'can_review' })
  })

  it('is one person, with one role', async () => {
    const violates = (index: string) =>
      expect.objectContaining({
        cause: expect.objectContaining({ constraint: index }),
      })
    await expect(putOn(jobA, cem, 'can_hire')).rejects.toEqual(
      violates('job_member_job_id_user_id_index'),
    )
    await expect(putOn(jobA, dan, 'lead')).rejects.toEqual(
      violates('job_member_lead_index'),
    )
  })

  it('becomes the longest-standing owner when they leave', async () => {
    await join('Eli', 'owner')
    await putOn(jobA, dan, 'can_hire')
    await removeMember(orgId, dan.userId)
    expect(await teamOf(jobA)).toEqual({ Ada: 'lead', Cem: 'can_review' })
    expect(await teamOf(jobB)).toEqual({ Ada: 'lead' })
    expect((await findMembership(dan.userId))?.orgId).toBeUndefined()

    // Not the one who leaves, and also when they have another role on it.
    await getDb()
      .insert(jobMember)
      .values({
        organizationId: orgId,
        jobId: jobB,
        userId: (await listJobTeam(orgId, jobB)).find(
          (person) => person.name === 'Eli',
        )!.id,
        role: 'can_review',
      })
    await removeMember(orgId, ada.userId)
    expect(await teamOf(jobA)).toEqual({ Cem: 'can_review', Eli: 'lead' })
    expect(await teamOf(jobB)).toEqual({ Eli: 'lead' })
  })

  it('stays when nobody could take over', async () => {
    await getDb()
      .update(member)
      .set({ role: 'admin' })
      .where(eq(member.userId, ada.userId))
    await expect(removeMember(orgId, dan.userId)).rejects.toThrow('an owner')
    expect(await teamOf(jobB)).toEqual({ Dan: 'lead' })
    expect(await findMembership(dan.userId)).toBeDefined()
  })
})

describe('the hiring team', () => {
  const onlySome =
    'Only the job lead, people with full access, owners and admins can change the hiring team.'
  const needsLead = 'Every job needs a lead. Choose another lead first.'
  const setRole = (jobId: string, { userId }: Viewer, role: JobRole) =>
    getDb()
      .update(jobMember)
      .set({ role })
      .where(and(eq(jobMember.jobId, jobId), eq(jobMember.userId, userId)))

  it('is changed by owners, admins, the lead and people with full access', async () => {
    const eve = await join('Eve', 'member')
    await putOn(jobB, cem, 'full_access')
    // Ada and Bea are not on this job.
    for (const viewer of [ada, bea, dan, cem]) {
      expect(await getHiringTeam(viewer, jobB)).toMatchObject({
        canChange: true,
      })
      await addToTeam(viewer, jobB, eve.userId, 'can_review')
      await changeTeamRole(viewer, jobB, eve.userId, 'can_hire')
      expect(await teamOf(jobB)).toMatchObject({ Eve: 'can_hire' })
      await changeTeamRole(viewer, jobB, eve.userId, 'lead')
      expect(await teamOf(jobB)).toEqual({
        Eve: 'lead',
        Dan: 'full_access',
        Cem: 'full_access',
      })
      await changeTeamRole(viewer, jobB, dan.userId, 'lead')
      await removeFromTeam(viewer, jobB, eve.userId)
      expect(await teamOf(jobB)).toEqual({ Dan: 'lead', Cem: 'full_access' })
    }
  })

  /** Every way to change the team of a job where Cem is and Dan is not. */
  const attempts = (viewer: Viewer, jobId: string) => [
    () => addToTeam(viewer, jobId, dan.userId, 'can_review'),
    () => changeTeamRole(viewer, jobId, viewer.userId, 'full_access'),
    () => changeTeamRole(viewer, jobId, viewer.userId, 'lead'),
    () => removeFromTeam(viewer, jobId, viewer.userId),
  ]

  it.each(['can_hire', 'can_review', 'can_create'] as const)(
    'is only read by someone with the role %s',
    async (role) => {
      await setRole(jobA, cem, role)
      const before = await snapshot()
      expect(await getHiringTeam(cem, jobA)).toMatchObject({
        canChange: false,
        team: [
          { name: 'Ada', role: 'lead', companyRole: 'owner' },
          { name: 'Cem', role, companyRole: 'member' },
        ],
        others: [],
      })
      for (const attempt of attempts(cem, jobA)) {
        await expect(attempt(), attempt.toString()).rejects.toThrow(onlySome)
      }
      expect(await snapshot()).toEqual(before)
    },
  )

  it('is hidden from a member who is not on it, and from another company', async () => {
    const spy = await join('Spy', 'owner', await createOrg('other'))
    const before = await snapshot()
    for (const viewer of [cem, spy]) {
      for (const jobId of [jobB, crypto.randomUUID()]) {
        expect(await listHiringTeam(viewer, jobId)).toEqual([])
        for (const attempt of [
          () => getHiringTeam(viewer, jobId),
          ...attempts(viewer, jobId),
        ]) {
          await expect(attempt(), attempt.toString()).rejects.toThrow(
            'This job does not exist.',
          )
        }
      }
    }
    expect(await snapshot()).toEqual(before)
  })

  it('takes only people of the company, once and not as the lead', async () => {
    const spy = await join('Spy', 'member', await createOrg('other'))
    expect((await getHiringTeam(dan, jobB)).others).toEqual(
      [ada, bea, cem].map(({ userId }, index) => {
        const name = ['Ada', 'Bea', 'Cem'][index]
        return { id: userId, name, email: `${name}@x.com` }
      }),
    )
    for (const id of [spy.userId, crypto.randomUUID()]) {
      await expect(addToTeam(ada, jobB, id, 'can_hire')).rejects.toThrow(
        'Choose someone from your team.',
      )
      await expect(changeTeamRole(ada, jobB, id, 'lead')).rejects.toThrow(
        'This person is not on the hiring team any more.',
      )
      await expect(removeFromTeam(ada, jobB, id)).rejects.toThrow(
        'This person is not on the hiring team any more.',
      )
    }
    const twice = await Promise.allSettled(
      [1, 2].map(() => addToTeam(ada, jobB, cem.userId, 'can_hire')),
    )
    expect(twice.map((result) => result.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ])
    await expect(
      addToTeam(ada, jobB, cem.userId, 'full_access'),
    ).rejects.toThrow('This person is already on the hiring team.')
    expect(await teamOf(jobB)).toEqual({ Dan: 'lead', Cem: 'can_hire' })

    const asLead = { userId: bea.userId, role: 'lead' }
    expect(newTeamMemberSchema.safeParse(asLead).success).toBe(false)
    expect(
      newTeamMemberSchema.safeParse({ userId: '', role: 'can_hire' }).error
        ?.issues,
    ).toMatchObject([{ message: 'Choose a person.' }])
  })

  it('always keeps one lead', async () => {
    await expect(removeFromTeam(ada, jobB, dan.userId)).rejects.toThrow(
      needsLead,
    )
    await expect(
      changeTeamRole(dan, jobB, dan.userId, 'can_hire'),
    ).rejects.toThrow(needsLead)
    // Fails without taking the job from its lead.
    await expect(changeTeamRole(ada, jobB, cem.userId, 'lead')).rejects.toThrow(
      'not on the hiring team any more',
    )
    expect(await teamOf(jobB)).toEqual({ Dan: 'lead' })

    await changeTeamRole(ada, jobB, dan.userId, 'lead')
    expect(await teamOf(jobB)).toEqual({ Dan: 'lead' })

    await addToTeam(ada, jobB, cem.userId, 'can_hire')
    await addToTeam(ada, jobB, bea.userId, 'can_hire')
    await Promise.all(
      [cem, bea].map(({ userId }) => changeTeamRole(ada, jobB, userId, 'lead')),
    )
    const team = await listHiringTeam(ada, jobB)
    expect(team.map((person) => person.role).sort()).toEqual([
      'full_access',
      'full_access',
      'lead',
    ])
    expect(team[0]!.role).toBe('lead')
  })

  it('decides from the next request who sees the job', async () => {
    const names = async () =>
      (await listJobTeam(orgId, jobB)).map((person) => person.name)
    await addToTeam(dan, jobB, cem.userId, 'can_review')
    expect(await read(cem, jobB, inB)).toMatchObject({
      job: { title: 'B' },
      applicants: [{ id: inB }],
    })
    expect(
      await applications.findFileForUser(cem.userId, resumeB),
    ).toBeDefined()
    expect(await names()).toContain('Cem')
    await feedback.addNote(cem, inB, 'From Cem')

    await removeFromTeam(dan, jobB, cem.userId)
    expect(await read(cem, jobB, inB)).toEqual(nothing)
    expect(
      await applications.findFileForUser(cem.userId, resumeB),
    ).toBeUndefined()
    expect(await names()).not.toContain('Cem')
    expect(
      (await applications.findApplication(dan, inB))!.notes.map(
        (row) => row.body,
      ),
    ).toContain('From Cem')
  })

  it('counts the planned interviews that are still to come', async () => {
    await putOn(jobB, cem, 'can_hire')
    const plan = (id: string, date = meeting.date, people = [cem]) =>
      feedback.saveInterview(ada, id, undefined, {
        ...meeting,
        date,
        interviewerIds: people.map((person) => person.userId),
      })
    await plan(inB)
    await plan(inB)
    await plan(inB, '2020-01-02')
    await plan(inA)
    await plan(inB, meeting.date, [dan])
    const [first] = (await feedback.listInterviews(ada, inB)).filter(
      (row) =>
        row.startsAt > new Date() &&
        row.interviewers.some((person) => person.id === cem.userId),
    )
    const planned = async () =>
      Object.fromEntries(
        (await getHiringTeam(ada, jobB)).team.map((person) => [
          person.name,
          person.plannedInterviews,
        ]),
      )
    // Dan has one from the start.
    expect(await planned()).toEqual({ Dan: 2, Cem: 2 })
    await feedback.closeInterview(ada, inB, first!.id, 'canceled')
    expect(await planned()).toEqual({ Dan: 2, Cem: 1 })
  })

  describe('while someone leaves the company', () => {
    /** Nobody from outside on a job, and one lead for each. */
    async function expectSound() {
      const members = await getDb().select().from(member)
      const jobIds = (await getDb().select().from(job)).map((row) => row.id)
      const places = await getDb().select().from(jobMember)
      for (const { userId } of places) {
        expect(members.map((row) => row.userId)).toContain(userId)
      }
      expect(
        places
          .filter((row) => row.role === 'lead')
          .map((row) => row.jobId)
          .sort(),
      ).toEqual(jobIds.sort())
    }

    it.each<[string, () => Promise<unknown>]>([
      ['added', () => addToTeam(ada, jobB, cem.userId, 'can_hire')],
      ['made the lead', () => changeTeamRole(ada, jobA, cem.userId, 'lead')],
      ['creating a job', () => jobs.createJob(cem, { ...newJob, title: 'C' })],
      ['duplicating a job', () => jobs.duplicateJob(cem, jobA)],
    ])('%s: they get no place on a job', async (_, act) => {
      // The removal has the lock and is not done yet.
      let acting: Promise<unknown> | undefined
      await getDb().transaction(async (tx) => {
        await tx
          .select()
          .from(organization)
          .where(eq(organization.id, orgId))
          .for('no key update')
        await tx.delete(member).where(eq(member.userId, cem.userId))
        await tx.delete(jobMember).where(eq(jobMember.userId, cem.userId))
        acting = expect(act()).rejects.toThrow(
          /from your team|not on the hiring team|not a member/,
        )
        // Enough to reach the lock.
        await new Promise((resolve) => setTimeout(resolve, 300))
      })
      await acting
      await expectSound()
    })

    it('in any order', async () => {
      for (let round = 0; round < 5; round++) {
        const eve = await join(`Eve${round}`, 'member')
        await addToTeam(ada, jobA, eve.userId, 'can_hire')
        await Promise.allSettled([
          jobs.createJob(eve, { ...newJob, title: 'C' }),
          jobs.duplicateJob(eve, jobA),
          changeTeamRole(ada, jobA, eve.userId, 'lead'),
          addToTeam(ada, jobB, eve.userId, 'can_hire'),
          removeMember(orgId, eve.userId),
        ])
        await expectSound()
      }
      // The lead leaves while someone else becomes it.
      await putOn(jobB, cem, 'can_hire')
      await Promise.all([
        removeMember(orgId, dan.userId),
        changeTeamRole(bea, jobB, cem.userId, 'lead'),
      ])
      await expectSound()
      expect(await teamOf(jobB)).toMatchObject({ Cem: 'lead' })
    })
  })
})
