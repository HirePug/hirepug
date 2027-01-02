import { isDeepStrictEqual } from 'node:util'
import { and, eq, sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import {
  detailsRefused,
  jobRoles,
  keysOf,
  newTeamMemberSchema,
  roleRefused,
  rolesWith,
} from '#/lib/jobs.ts'
import { senderRefused } from '#/lib/email-templates.ts'
import type { JobAction, JobRight, JobRole, QuestionInput } from '#/lib/jobs.ts'
import { receiveApplication } from '#/server/applications.ts'
import * as applications from '#/server/db/applications.ts'
import type { ApplicationChange } from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import { addDepartment } from '#/server/db/departments.ts'
import * as emails from '#/server/db/emails.ts'
import { listEventTemplates } from '#/server/db/event-templates.ts'
import * as feedback from '#/server/db/feedback.ts'
import { getJobsOverview, listYourJobs } from '#/server/db/home.ts'
import {
  addToTeam,
  changeTeamRole,
  findPageOrganization,
  getHiringTeam,
  getRights,
  listHiringTeam,
  listJobTeam,
  listSenders,
  removeFromTeam,
  removeMember,
} from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import { findMembership } from '#/server/db/organizations.ts'
import { addReason } from '#/server/db/rejection-reasons.ts'
import { getReport } from '#/server/db/reports.ts'
import {
  listReviews,
  saveDraft,
  saveReview,
  skipReview,
} from '#/server/db/reviews.ts'
import {
  activity,
  applicationTable as application,
  applicationAnswer,
  candidateTable as candidate,
  emailAttachment,
  emailMessage,
  emailTemplateFile,
  file,
  interview,
  interviewInterviewer,
  job,
  jobMember,
  jobViewDaily,
  jobQuestion,
  member,
  note,
  organization,
  review,
  reviewSkip,
  stage,
  stageAutomation,
  user,
} from '#/server/db/schema.ts'
import { addPersonToPool, addToPool } from '#/server/db/talent-pool.ts'

const queueEmail = vi.hoisted(() =>
  vi.fn(
    async (_: unknown, __: unknown, ___: { to: string; text: string }) => {},
  ),
)
const scheduleEmail = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('#/server/jobs/email.ts', () => ({ queueEmail, scheduleEmail }))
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

const setRole = (jobId: string, { userId }: Viewer, role: JobRole) =>
  changeTeamRole(ada, jobId, userId, role)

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
  applications
    .createApplication(orgId, jobId, {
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
    .then(({ id }) => id)

/** The stage that an application is in. */
const stageOf = async (id: string) =>
  (await applications.findApplication(ada, id))!.stageId
const opinion = {
  verdict: 4 as const,
  takeaways: 'Secret',
  ratings: [{ trait: 'Secret', stars: 2, note: 'Secret' }],
}
const everything = { q: '', page: 1 } as const
const meeting = {
  date: '2099-01-02',
  time: '10:00',
  timeZone: 'UTC',
  durationMinutes: 45,
  locationType: 'video' as const,
  locationOrLink: '',
  instructions: '',
  includeCandidate: true,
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
  await saveReview(dan, inB, await stageOf(inB), opinion)
  await feedback.saveInterview(dan, inB, undefined, {
    ...meeting,
    interviewerIds: [dan.userId],
  })
  await emails.sendCandidateEmail(dan, inB, { subject: 'x', body: 'x' })
  queueEmail.mockClear()
  scheduleEmail.mockClear()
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
    reviews: await listReviews(viewer, applicationId),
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
  reviews: [],
}

/** Every row that a change could touch. */
const snapshot = () =>
  Promise.all([
    getDb().select().from(stageAutomation),
    ...[
      job,
      stage,
      jobQuestion,
      jobMember,
      candidate,
      application,
      applicationAnswer,
      activity,
      note,
      review,
      reviewSkip,
      interview,
      interviewInterviewer,
      emailMessage,
    ].map((table) => getDb().select().from(table).orderBy(table.id)),
  ])

const changes: ((stageId: string) => ApplicationChange)[] = [
  (stageId) => ({ action: 'move', stageId }),
  () => ({ action: 'reject', email: { subject: 'No', body: 'No' } }),
  () => ({ action: 'withdraw' }),
  () => ({ action: 'restore' }),
  () => ({ action: 'change_reason' }),
]

it('an address leads to its company only for who can open the page there', async () => {
  // Their first company. Eve is only in this one.
  const other = await createOrg('other')
  for (const { userId } of [ada, bea, cem, dan]) {
    await getDb()
      .insert(member)
      .values({
        userId,
        organizationId: other,
        role: 'owner',
        createdAt: new Date(0),
      })
  }
  const eve = await join('Eve', 'owner', other)
  await putOn(jobB, cem, 'can_create')
  const templateId = (await emails.listTemplates(orgId))[0]!.id
  // Has no application, so only owners and admins see them.
  const [alone] = await getDb()
    .insert(candidate)
    .values({ organizationId: orgId, fullName: 'Al', email: 'al@x.com' })
    .returning()
  // In the talent pool: one who applied for a job that Cem and most others are
  // not on, and one who never applied.
  const pooled = (await applications.findApplication(ada, inB))!.candidate.id
  const { id: never } = await addPersonToPool(ada, {
    fullName: 'Nell',
    email: 'nell@x.com',
    phone: null,
    location: null,
    linkedinUrl: null,
    websiteUrl: null,
  })
  await addToPool(ada, [pooled])

  for (const viewer of [ada, bea, cem, dan, eve]) {
    const { userId } = viewer
    const leadsTo = (ids: Record<string, string>) =>
      findPageOrganization(userId, ids)
    const orgOf = (found: unknown) => (found ? orgId : undefined)
    // Eve is no `Viewer` of this company.
    const see = <T>(find: Promise<T>) => (viewer === eve ? undefined : find)
    for (const jobId of [jobA, jobB]) {
      expect(await leadsTo({ jobId })).toBe(
        orgOf(await see(jobs.findJob(viewer, jobId))),
      )
    }
    for (const applicationId of [inA, inB]) {
      const found = await see(
        applications.findApplication(viewer, applicationId),
      )
      expect(await leadsTo({ applicationId })).toBe(orgOf(found))
      const candidateId = (await applications.findApplication(
        ada,
        applicationId,
      ))!.candidate.id
      expect(await leadsTo({ candidateId })).toBe(
        orgOf(await see(applications.findCandidate(viewer, candidateId))),
      )
    }
    const manages = [ada, bea].includes(viewer) ? orgId : undefined
    expect(await leadsTo({ templateId })).toBe(manages)
    expect(await leadsTo({ candidateId: alone!.id })).toBe(manages)
    expect(await leadsTo({ candidateId: never })).toBe(
      orgOf(await see(applications.findCandidate(viewer, never))),
    )
  }
  // Not only equal, but also as it should be.
  const cems = (ids: Record<string, string>) =>
    findPageOrganization(cem.userId, ids)
  expect(await cems({ applicationId: inA })).toBe(orgId)
  expect(await cems({ applicationId: inB })).toBeUndefined()
  expect(await cems({ jobId: jobB })).toBe(orgId)

  // The pool is for who can hire on some job, which Cem cannot yet.
  for (const [role, opens] of [
    ['can_review', undefined],
    ['can_hire', orgId],
  ] as const) {
    await setRole(jobA, cem, role)
    for (const candidateId of [pooled, never]) {
      expect(await cems({ candidateId }), role).toBe(opens)
      expect(
        Boolean(await applications.findCandidate(cem, candidateId)),
        role,
      ).toBe(opens !== undefined)
    }
    expect(await cems({ candidateId: alone!.id })).toBeUndefined()
  }

  for (const id of [crypto.randomUUID(), 'new', '']) {
    expect(await findPageOrganization(ada.userId, { jobId: id })).toBe(
      undefined,
    )
  }
  expect(await findPageOrganization(ada.userId, {})).toBeUndefined()
})

it('only people who can work with candidates get the files of emails', async () => {
  const [email] = await getDb()
    .insert(emailMessage)
    .values({
      organizationId: orgId,
      applicationId: inB,
      to: '',
      subject: 'Answer',
      body: 'x',
      direction: 'in',
    })
    .returning()
  const [stored] = await getDb()
    .insert(file)
    .values({
      organizationId: orgId,
      storageKey: 'key',
      originalName: 'offer.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1,
    })
    .returning()
  const row = { organizationId: orgId, emailMessageId: email!.id }
  await getDb()
    .insert(emailAttachment)
    .values([
      { ...row, name: 'photo.png', position: 1 },
      { ...row, name: 'offer.pdf', position: 0, fileId: stored!.id },
    ])
  const names = async (viewer: Viewer) => {
    const found = await applications.findApplication(viewer, inB)
    return found?.emails[0]?.attachments.map(({ name }) => name)
  }
  const gets = async ({ userId }: Viewer, id: string) =>
    (await applications.findFileForUser(userId, id)) !== undefined

  const other = await createOrg('other')
  const spy = await join('Spy', 'owner', other)
  for (const viewer of [cem, spy]) {
    expect(await gets(viewer, stored!.id)).toBe(false)
    expect(await names(viewer)).toBeUndefined()
  }
  await putOn(jobB, cem, 'full_access')
  // Whether they get the file of the email, and the resume.
  for (const [role, attachment, resume] of [
    ['full_access', true, true],
    ['can_hire', true, true],
    ['can_review', false, true],
    ['can_create', false, false],
  ] as const) {
    if (role !== 'full_access') await setRole(jobB, cem, role)
    expect(await gets(cem, stored!.id), role).toBe(attachment)
    expect(await gets(cem, resumeB), role).toBe(resume)
    expect(await names(cem), role).toEqual(
      attachment ? ['offer.pdf', 'photo.png'] : undefined,
    )
  }
  for (const viewer of [ada, bea, dan]) {
    expect(await gets(viewer, stored!.id)).toBe(true)
    expect(await names(viewer)).toEqual(['offer.pdf', 'photo.png'])
  }
})

it('everyone in the company gets the files of a template, and nobody else', async () => {
  const [stored] = await getDb()
    .insert(file)
    .values({
      organizationId: orgId,
      storageKey: 'key',
      originalName: 'offer.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1,
    })
    .returning()
  const gets = async ({ userId }: Viewer) =>
    (await applications.findFileForUser(userId, stored!.id)) !== undefined
  // Someone uploaded it, and has sent or saved nothing yet.
  expect(await gets(ada)).toBe(false)
  const [template] = await emails.listTemplates(orgId)
  await getDb().insert(emailTemplateFile).values({
    organizationId: orgId,
    templateId: template!.id,
    fileId: stored!.id,
    position: 0,
  })
  const spy = await join('Spy', 'owner', await createOrg('other'))
  for (const viewer of [ada, bea, cem, dan])
    expect(await gets(viewer)).toBe(true)
  expect(await gets(spy)).toBe(false)
})

it('only people who can work with candidates read the emails', async () => {
  const email = { organizationId: orgId, applicationId: inB, body: 'x' }
  await getDb()
    .insert(emailMessage)
    .values([
      { ...email, to: 'Bob@example.com', subject: 'Sent', toCandidate: true },
      { ...email, to: '', subject: 'Answer', direction: 'in', status: 'sent' },
      { ...email, to: 'Dan@x.com', subject: 'For the team' },
    ])
  const subjects = async (viewer: Viewer) =>
    (await applications.findApplication(viewer, inB))?.emails
      .map((row) => row.subject)
      .sort()
  expect(await subjects(cem)).toBeUndefined()
  await putOn(jobB, cem, 'full_access')
  for (const [role, seen] of [
    ['full_access', ['Answer', 'Sent']],
    ['can_hire', ['Answer', 'Sent']],
    ['can_review', []],
    ['can_create', undefined],
  ] as const) {
    if (role !== 'full_access') await setRole(jobB, cem, role)
    expect(await subjects(cem), role).toEqual(seen)
  }
  for (const viewer of [ada, bea, dan]) {
    expect(await subjects(viewer)).toEqual(['Answer', 'Sent'])
  }
})

it('an email carries the name of who can hire on the job, or the own one', async () => {
  const text = { subject: 'x', body: 'x' }
  const eve = await join('Eve', 'member', await createOrg('other'))
  const gone = await join('Gone', 'member')
  const hires = await join('Hires', 'member')
  const full = await join('Full', 'member')
  const creates = await join('Creates', 'member')
  await putOn(jobB, gone, 'can_hire')
  await putOn(jobB, hires, 'can_hire')
  await putOn(jobB, full, 'full_access')
  await putOn(jobB, creates, 'can_create')
  await removeMember(orgId, gone.userId)
  const reviews = await join('Reviews', 'member')
  await putOn(jobB, reviews, 'can_review')
  const everyone = [
    ada,
    bea,
    cem,
    dan,
    eve,
    gone,
    hires,
    full,
    creates,
    reviews,
  ]
  const ids = [...everyone.map(({ userId }) => userId), crypto.randomUUID()]

  const accepted = {
    Ada: ['Ada', 'Dan', 'Full', 'Hires'],
    Bea: ['Bea', 'Dan', 'Full', 'Hires'],
    Dan: ['Dan', 'Full', 'Hires'],
    Hires: ['Hires', 'Dan', 'Full'],
  }
  for (const [viewer, names] of [
    [ada, accepted.Ada],
    [bea, accepted.Bea],
    [dan, accepted.Dan],
    [hires, accepted.Hires],
  ] as const) {
    const senders = await listSenders(viewer, jobB)
    expect(senders.map(({ name }) => name)).toEqual(names)
    for (const id of ids) {
      const before = await snapshot()
      queueEmail.mockClear()
      const sending = emails.sendCandidateEmail(viewer, inB, text, id)
      if (senders.some((sender) => sender.id === id)) {
        await sending
        expect(queueEmail).toHaveBeenCalledTimes(1)
        continue
      }
      await expect(sending).rejects.toThrow(senderRefused)
      expect(await snapshot()).toEqual(before)
      expect(queueEmail).not.toHaveBeenCalled()
    }
  }
  // No names, addresses or signatures for who may not write.
  for (const viewer of [cem, eve, reviews, creates]) {
    expect(await listSenders(viewer, jobB)).toEqual([])
  }
})

describe('a scheduled email', () => {
  const text = { subject: 'x', body: 'x' }
  const add = async (
    values: Partial<typeof emailMessage.$inferInsert> = {},
  ) => {
    const [row] = await getDb()
      .insert(emailMessage)
      .values({
        organizationId: orgId,
        applicationId: inB,
        toCandidate: true,
        sentBy: dan.userId,
        to: 'Bob@example.com',
        subject: 'Later',
        body: 'x',
        status: 'scheduled',
        scheduledFor: new Date(Date.now() + 86_400_000),
        draft: { ...text, from: dan.userId },
        ...values,
      })
      .returning()
    return row!
  }
  const attempts = (
    viewer: Viewer,
    applicationId: string,
    { id, createdAt }: { id: string; createdAt: Date },
    sendAs?: string,
  ) => [
    () =>
      emails.editScheduledEmail(
        viewer,
        applicationId,
        id,
        createdAt,
        text,
        new Date(Date.now() + 3_600_000),
        sendAs,
      ),
    () => emails.sendScheduledNow(viewer, applicationId, id),
    () => emails.cancelScheduledEmail(viewer, applicationId, id),
  ]
  async function expectRefused(
    tries: (() => Promise<unknown>)[],
    message: string,
  ) {
    const before = await snapshot()
    for (const attempt of tries)
      await expect(attempt()).rejects.toThrow(message)
    expect(await snapshot()).toEqual(before)
    expect(queueEmail).not.toHaveBeenCalled()
    expect(scheduleEmail).not.toHaveBeenCalled()
  }

  it('is changed by everyone who can write to the candidate', async () => {
    const hires = await join('Hires', 'member')
    await putOn(jobB, hires, 'can_hire')
    for (const viewer of [ada, bea, dan, hires]) {
      for (const index of [0, 1, 2]) {
        await getDb().delete(emailMessage)
        await attempts(viewer, inB, await add())[index]!()
      }
    }
    expect(scheduleEmail).toHaveBeenCalledTimes(4)
    expect(queueEmail).toHaveBeenCalledTimes(4)
  })

  it('is left alone by all others', async () => {
    const email = await add()
    const unknown = 'This application does not exist.'
    const spy = await join('Spy', 'owner', await createOrg('other'))
    for (const viewer of [cem, spy])
      await expectRefused(attempts(viewer, inB, email), unknown)
    await putOn(jobB, cem, 'can_review')
    await expectRefused(attempts(cem, inB, email), roleRefused)
  })

  it('is found only in its own application', async () => {
    const email = await add()
    const none = 'This email is not scheduled.'
    await expectRefused(attempts(ada, inA, email), none)
    await expectRefused(
      attempts(ada, inB, { ...email, id: crypto.randomUUID() }),
      none,
    )
  })

  it('is not any other email', async () => {
    const others = [
      await add({ status: 'queued', scheduledFor: null, draft: null }),
      await add({
        status: 'sent',
        scheduledFor: null,
        draft: null,
        direction: 'in',
        toCandidate: false,
      }),
    ]
    for (const email of others)
      await expectRefused(
        attempts(ada, inB, email),
        'This email is not scheduled.',
      )
  })

  it('carries only a name that an email sent at once can carry', async () => {
    await expectRefused(
      attempts(dan, inB, await add(), cem.userId).slice(0, 1),
      senderRefused,
    )
  })
})

describe('a new answer', () => {
  const email = () => ({
    organizationId: orgId,
    applicationId: inB,
    to: '',
    subject: 'Answer',
    body: 'x',
    direction: 'in' as const,
    status: 'sent' as const,
  })
  const answer = async () => {
    const [row] = await getDb().insert(emailMessage).values(email()).returning()
    return row!.id
  }
  /** Where someone sees that Bob answered. */
  async function marks(viewer: Viewer) {
    const list = await applications.listApplications(viewer, everything)
    const bob = (await applications.findApplication(ada, inB))!.candidate.id
    const person = await applications.findCandidate(viewer, bob)
    return {
      board: (await applications.listPipeline(viewer, jobB)).some(
        (row) => row.hasNewEmail,
      ),
      table: list.rows.some((row) => row.id === inB && row.hasNewEmail),
      candidate: person?.applications.some((row) => row.hasNewEmail) ?? false,
      emails: (
        await applications.listCandidateEmails(viewer, bob)
      ).emails.filter((row) => row.isUnread).length,
      application:
        (await applications.findApplication(viewer, inB))?.emails.filter(
          (row) => row.isUnread,
        ).length ?? 0,
    }
  }
  const none = {
    board: false,
    table: false,
    candidate: false,
    emails: 0,
    application: 0,
  }
  const one = {
    board: true,
    table: true,
    candidate: true,
    emails: 1,
    application: 1,
  }

  it('is marked for who can read it, until one of them has', async () => {
    expect(await marks(ada)).toEqual(none)
    const id = await answer()
    await putOn(jobB, cem, 'can_review')
    for (const viewer of [ada, bea, dan]) {
      expect(await marks(viewer)).toEqual(one)
    }
    expect(await marks(cem)).toEqual(none)
    await setRole(jobB, cem, 'can_hire')
    expect(await marks(cem)).toEqual(one)
    const later = await answer()
    await applications.markEmailsRead(cem, inB, [id])
    // Not the one that came in between.
    expect(await marks(ada)).toEqual(one)
    await applications.markEmailsRead(cem, inB, [later])
    for (const viewer of [ada, bea, cem, dan]) {
      expect(await marks(viewer)).toEqual(none)
    }
  })

  it('counts only on the jobs whose emails someone reads', async () => {
    const bobInA = await apply(jobA, 'Bob')
    await setRole(jobA, cem, 'can_hire')
    await answer()
    await getDb()
      .insert(emailMessage)
      .values({ ...email(), applicationId: bobInA })
    const bob = (await applications.findApplication(ada, inB))!.candidate.id
    const seen = async (viewer: Viewer) =>
      (await applications.listCandidateEmails(viewer, bob)).emails.map(
        (row) => row.applicationId,
      )
    const marked = async (viewer: Viewer) =>
      (await applications.findCandidate(viewer, bob))!.applications
        .filter((row) => row.hasNewEmail)
        .map((row) => row.id)
    for (const role of [undefined, 'can_review'] as const) {
      if (role) await putOn(jobB, cem, role)
      expect(await seen(cem)).toEqual([bobInA])
      expect(await marked(cem)).toEqual([bobInA])
    }
    expect((await seen(ada)).sort()).toEqual([bobInA, inB].sort())
    const other = { ...ada, orgId: await createOrg('other') }
    expect(await seen(other)).toEqual([])
  })

  it('has its number, the limit and older ones only for who reads it', async () => {
    const oldest = await answer()
    await getDb()
      .insert(emailMessage)
      .values(Array.from({ length: 50 }, email))
    const found = (await applications.findApplication(ada, inB))!
    expect(found.mailbox).toEqual({
      total: 51,
      unread: 51,
      limitReachedAt: expect.any(Date),
    })
    const from = found.emails.at(-1)!.id
    expect(await applications.listOlderEmails(ada, inB, from)).toHaveLength(20)

    const older = (viewer: Viewer) =>
      applications.listOlderEmails(viewer, inB, from)
    const empty = { total: 0, unread: 0, limitReachedAt: null }
    const spy = await join('Spy', 'owner', await createOrg('other'))
    for (const viewer of [cem, spy]) {
      await expect(older(viewer)).rejects.toThrow('does not exist')
      expect(
        await applications.findApplication(viewer, inB, [oldest]),
      ).toBeUndefined()
      expect(
        await applications.listCandidateEmails(viewer, found.candidate.id, [
          oldest,
        ]),
      ).toEqual({ emails: [], mailboxes: {} })
    }
    await putOn(jobB, cem, 'can_review')
    await expect(older(cem)).rejects.toThrow(roleRefused)
    expect(
      await applications.findApplication(cem, inB, [oldest]),
    ).toMatchObject({ emails: [], mailbox: empty })
    expect(
      await applications.listCandidateEmails(cem, found.candidate.id),
    ).toEqual({ emails: [], mailboxes: {} })
    // Nor through an application whose emails they read.
    await setRole(jobA, cem, 'can_hire')
    expect(await applications.listOlderEmails(cem, inA, from)).toEqual([])
  })

  it('is marked as read only by who can read it', async () => {
    const id = await answer()
    const [elsewhere] = await getDb()
      .insert(emailMessage)
      .values({ ...email(), applicationId: inA })
      .returning()
    const other = { ...ada, orgId: await createOrg('other') }
    const unknown = 'This application does not exist.'
    await expect(applications.markEmailsRead(other, inB, [id])).rejects.toThrow(
      unknown,
    )
    await expect(applications.markEmailsRead(cem, inB, [id])).rejects.toThrow(
      unknown,
    )
    await putOn(jobB, cem, 'can_review')
    await expect(applications.markEmailsRead(cem, inB, [id])).rejects.toThrow(
      roleRefused,
    )
    // Nor through an application that they may read.
    await applications.markEmailsRead(dan, inB, [elsewhere!.id])
    expect(await marks(ada)).toEqual(one)
    const [row] = await getDb()
      .select({ readAt: emailMessage.readAt })
      .from(emailMessage)
      .where(eq(emailMessage.id, elsewhere!.id))
    expect(row!.readAt).toBeNull()
  })
})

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
        },
        interviews: [{ status: 'scheduled' }],
        // Of owners and admins too, until they submit their own.
        reviews: [
          viewer === dan
            ? { own: opinion, hidden: 0 }
            : { own: undefined, hidden: 1, others: [] },
        ],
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
          formFields: { resume: 'hidden', phone: 'hidden' },
        }),
      () => jobs.changeJobStatus(cem, jobB, 'publish'),
      () => jobs.changeJobStatus(cem, jobB, 'archive'),
      () => jobs.duplicateJob(cem, jobB),
      () => jobs.addStage(cem, jobB, 'x'),
      () => jobs.renameStage(cem, screening, 'x'),
      () => jobs.saveStageScorecard(cem, screening, ['x'], []),
      () => jobs.saveStageEventTemplate(cem, screening, null, null),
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
      () => saveReview(cem, inB, stageIds[0]!, opinion),
      () => saveDraft(cem, inB, stageIds[0]!, opinion),
      () => skipReview(cem, inB, stageIds[0]!),
      () => feedback.saveInterview(cem, inB, undefined, plan),
      () => feedback.saveInterview(cem, inB, interviewId, plan),
      () => feedback.closeInterview(cem, inB, interviewId, 'completed'),
      () => feedback.closeInterview(cem, inB, interviewId, 'canceled'),
    ]
    for (const attempt of attempts) {
      await expect(attempt(), attempt.toString()).rejects.toThrow(
        /does not exist|no longer add|only (edit|delete) your own|no longer scheduled/,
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
      seesPeople: true,
      plansInterviews: false,
      departments: [],
      waiting: 1,
      jobsWaiting: 1,
      mostWaiting: { title: 'A', count: 1 },
    })
    const today = new Date().toISOString().slice(0, 10)
    await getDb()
      .insert(jobViewDaily)
      .values([
        { organizationId: orgId, jobId: jobA, day: today, count: 4 },
        { organizationId: orgId, jobId: jobB, day: today, count: 9 },
      ])
    const own = await getReport(cem, range)
    expect(own.jobViews).toEqual([{ title: 'A', views: 4, applied: 1 }])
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
      expect(await getReport(viewer, range)).toMatchObject({
        numbers: { openJobs: 2, applications: 2 },
        jobViews: [{ title: 'B' }, { title: 'A' }],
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
    // As `queueEmail` does, which is replaced here.
    await getDb().insert(emailMessage).values({
      organizationId: orgId,
      applicationId: inB,
      interviewId: planned.id,
      toCandidate: true,
      to: 'Bob@example.com',
      subject: 'Your interview',
      body: '',
    })
    await getDb().delete(jobMember).where(eq(jobMember.userId, cem.userId))
    queueEmail.mockClear()
    await feedback.closeInterview(ada, inB, planned.id, 'canceled')
    expect(emailed()).toEqual(['Bob@example.com', 'Dan@x.com'])
  })
})

describe('group mentions', () => {
  // Dan, the lead, and Cem are on job B. Eve is on job A only.
  beforeEach(async () => {
    await putOn(jobB, cem, 'can_review')
    await putOn(jobA, await join('Eve', 'member'), 'full_access')
    const other = await createOrg('other')
    await join('Zed', 'owner', other)
    await putOn(jobB, await join('Spy', 'member', other), 'full_access')
  })
  const emailedBy = async (change: Promise<void>) => {
    queueEmail.mockClear()
    await change
    return emailed()
  }
  const add = (viewer: Viewer, body: string) =>
    emailedBy(feedback.addNote(viewer, inB, body))
  /** Dan writes a note and changes it. Returns who is emailed about that. */
  const edit = async (before: string, after: string) => {
    await add(dan, before)
    const [row] = await getDb()
      .select({ id: note.id })
      .from(note)
      .where(eq(note.body, before))
    return emailedBy(feedback.updateNote(dan, row!.id, after))
  }

  it('reach the hiring team, or also all owners and admins', async () => {
    expect(await add(dan, 'Hi @team')).toEqual(['Cem@x.com'])
    expect(await add(ada, 'Hi @team')).toEqual(['Cem@x.com', 'Dan@x.com'])
    expect(await add(dan, 'Hi @everyone')).toEqual([
      'Ada@x.com',
      'Bea@x.com',
      'Cem@x.com',
    ])
    expect(await add(dan, '@team @everyone @Cem')).toEqual([
      'Ada@x.com',
      'Bea@x.com',
      'Cem@x.com',
    ])
  })

  it('follow the hiring team', async () => {
    await addToTeam(dan, jobB, bea.userId, 'can_review')
    expect(await add(dan, 'Hi @team')).toEqual(['Bea@x.com', 'Cem@x.com'])
    await removeFromTeam(dan, jobB, bea.userId)
    expect(await add(dan, 'Hi @team')).toEqual(['Cem@x.com'])
  })

  it('leave out members who cannot see candidates', async () => {
    await setRole(jobB, cem, 'can_create')
    await putOn(jobB, bea, 'can_create')
    expect(await add(dan, 'Hi @team')).toEqual(['Bea@x.com'])
    expect(await add(dan, 'Hi @everyone')).toEqual(['Ada@x.com', 'Bea@x.com'])
  })

  it('email only who is new after an edit', async () => {
    expect(await edit('One @team', 'One @everyone')).toEqual([
      'Ada@x.com',
      'Bea@x.com',
    ])
    expect(await edit('Two @team', 'Other words @team')).toEqual([])
    await putOn(jobB, bea, 'can_review')
    expect(await edit('Three @Cem', 'Three @Cem @team')).toEqual(['Bea@x.com'])
  })
})

describe('private notes', () => {
  // On job B: Dan leads, Cem writes and Eve has another role. Fay leads job A.
  let eve: Viewer
  let fay: Viewer
  beforeEach(async () => {
    eve = await join('Eve', 'member')
    fay = await join('Fay', 'member')
    await putOn(jobB, cem, 'can_review')
    await putOn(jobB, eve, 'full_access')
    await putOn(jobB, fay, 'full_access')
    await putOn(jobA, fay, 'can_review')
    await setRole(jobA, fay, 'lead')
  })
  const write = async (body: string, isPrivate = true) => {
    await feedback.addNote(cem, inB, body, isPrivate)
    const [row] = await getDb()
      .select({ id: note.id })
      .from(note)
      .where(eq(note.body, body))
    return row!.id
  }
  const readers = async (noteId: string) => {
    const names: string[] = []
    for (const [name, viewer] of Object.entries({
      ada,
      bea,
      cem,
      dan,
      eve,
      fay,
    })) {
      const found = (await applications.findApplication(viewer, inB))!
      if (found.notes.some((row) => row.id === noteId)) names.push(name)
    }
    return names
  }
  const everyone = ['ada', 'bea', 'cem', 'dan', 'eve', 'fay']
  const emailedBy = async (change: Promise<unknown>) => {
    queueEmail.mockClear()
    await change
    return emailed()
  }

  it('are only for the author, the lead, owners and admins', async () => {
    const hidden = await write('Asks too much')
    const shared = await write('Nice person', false)
    for (const role of ['full_access', 'can_hire', 'can_review'] as const) {
      await setRole(jobB, eve, role)
      expect(await readers(hidden), role).toEqual(['ada', 'bea', 'cem', 'dan'])
      expect(await readers(shared), role).toEqual(everyone)
      const answer = JSON.stringify(
        await applications.findApplication(eve, inB),
      )
      expect(answer).toContain('Nice person')
      for (const secret of ['Asks too much', hidden]) {
        expect(answer).not.toContain(secret)
      }
    }
    const other = await join('Zed', 'owner', await createOrg('other'))
    expect(await applications.findApplication(other, inB)).toBeUndefined()

    // An author who may no longer see the application.
    await setRole(jobB, cem, 'can_create')
    expect(await applications.findApplication(cem, inB)).toBeUndefined()
  })

  it('do not show who wrote them when nothing else does', async () => {
    await write('Asks too much')
    expect(
      JSON.stringify(await applications.findApplication(eve, inB)),
    ).not.toContain(cem.userId)
  })

  it('follow the lead of the job', async () => {
    const hidden = await write('Asks too much')
    await feedback.addNote(dan, inB, 'From Dan', true)
    await setRole(jobB, eve, 'lead')
    expect(await readers(hidden)).toEqual(['ada', 'bea', 'cem', 'eve'])
    const seenByDan = (await applications.findApplication(dan, inB))!.notes
    expect(seenByDan.map((row) => row.body).sort()).toEqual([
      'From Dan',
      'Secret',
    ])
  })

  it('cannot be reached by making yourself the lead', async () => {
    await write('Asks too much')
    await expect(changeTeamRole(eve, jobB, eve.userId, 'lead')).rejects.toThrow(
      'can choose a new lead',
    )
    expect(
      JSON.stringify(await applications.findApplication(eve, inB)),
    ).not.toContain('Asks too much')
  })

  it('are changed and deleted by their author only', async () => {
    const hidden = await write('Asks too much')
    const before = await snapshot()
    for (const viewer of [ada, bea, dan, eve]) {
      await expect(
        feedback.updateNote(viewer, hidden, 'x', false),
      ).rejects.toThrow('You can only edit your own notes.')
      await expect(feedback.deleteNote(viewer, hidden)).rejects.toThrow(
        'You can only delete your own notes.',
      )
    }
    expect(await snapshot()).toEqual(before)
  })

  it('can become shared, and shared ones private', async () => {
    const id = await write('Nice person', false)
    await feedback.updateNote(cem, id, 'Nice person', true)
    expect(await readers(id)).toEqual(['ada', 'bea', 'cem', 'dan'])
    // Only the text changes.
    await feedback.updateNote(cem, id, 'Very nice person')
    expect(await readers(id)).toEqual(['ada', 'bea', 'cem', 'dan'])
    await feedback.updateNote(cem, id, 'Very nice person', false)
    expect(await readers(id)).toEqual(everyone)
  })

  it('leave no trace in the activity', async () => {
    const added = async () =>
      (await applications.findApplication(ada, inB))!.timeline.filter(
        (row) => row.type === 'note_added',
      ).length
    const before = await added()
    const id = await write('Asks too much')
    expect(await added()).toBe(before)
    await feedback.updateNote(cem, id, 'Asks too much', false)
    expect(await added()).toBe(before)
    await write('Nice person', false)
    expect(await added()).toBe(before + 1)
  })

  it('email only who can see them, and the others once shared', async () => {
    const body = 'Hi @Eve, @Dan and @Ada'
    queueEmail.mockClear()
    const id = await write(body)
    expect(emailed()).toEqual(['Ada@x.com', 'Dan@x.com'])
    const save = (text: string, isPrivate: boolean) =>
      emailedBy(feedback.updateNote(cem, id, text, isPrivate))
    expect(await save(body, false)).toEqual(['Eve@x.com'])
    // Nobody hears of the same mention twice.
    expect(await save(body, true)).toEqual([])
    expect(await save(`${body}!`, true)).toEqual([])
    expect(await save(body, false)).toEqual([])
    // It is a new one after it was gone.
    await save('Hi', false)
    expect(await save('Hi @Eve', false)).toEqual(['Eve@x.com'])
  })

  it('email nobody about a new mention of who cannot see them', async () => {
    const id = await write('Hi')
    const save = (text: string, isPrivate: boolean) =>
      emailedBy(feedback.updateNote(cem, id, text, isPrivate))
    expect(await save('Hi @Eve', true)).toEqual([])
    expect(await save('Hi @Eve @everyone', true)).toEqual([
      'Ada@x.com',
      'Bea@x.com',
      'Dan@x.com',
    ])
    expect(await save('Hi @Eve @everyone', false)).toEqual([
      'Eve@x.com',
      'Fay@x.com',
    ])
  })

  it('do not email a former lead again once shared', async () => {
    const id = await write('Hi @Dan')
    await setRole(jobB, eve, 'lead')
    expect(
      await emailedBy(feedback.updateNote(cem, id, 'Hi @Dan', false)),
    ).toEqual([])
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
    applicationEmails: 'immediate' | 'daily' | 'off',
  ) => emails.saveNotificationSettings(orgId, userId, { applicationEmails })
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

  it.each(keysOf(jobRoles))(
    'go to a member with the role %s if that shows them the candidates',
    async (role) => {
      await putOn(jobB, cem, 'can_hire')
      await setRole(jobB, cem, role)
      const gets = role !== 'can_create'
      expect((await receive(jobB, 'B', 'Eve')).includes('Cem@x.com')).toBe(gets)
      await choose(cem, 'daily')
      await apply(jobB, 'Gus')
      expect(Object.keys(await daily())).toEqual(gets ? ['Cem@x.com'] : [])
      // Early, because of the new setting.
      await apply(jobB, 'Hal')
      queueEmail.mockClear()
      await choose(cem, 'immediate')
      expect(emailed()).toEqual(gets ? ['Cem@x.com'] : [])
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
      await emails.saveNotificationSettings(other, spy.userId, {
        applicationEmails: 'immediate',
      })
      expect(await receive(jobB, 'B', organizationId)).toEqual(
        ['Dan@x.com', `${organizationId}@example.com`].sort(),
      )
      await emails.saveNotificationSettings(other, spy.userId, {
        applicationEmails: 'daily',
      })
      await apply(jobB, `Gus ${organizationId}`)
      expect(await daily()).toEqual({})
    }
  })
})

type Action = {
  name: string
  /** What it needs. */
  right: JobRight
  /** What someone who cannot see the candidates hears, as with an unknown id. */
  unseen: string
  run: (viewer: Viewer) => Promise<unknown>
}

const noApplication = 'This application does not exist.'

/** Everything that someone can do on job B, in an order in which it all works.
 * Finds what it needs as Ada, who sees everything. */
async function actionsOnB(viewer: Viewer): Promise<Action[]> {
  const reasonId = await addReason(orgId, { name: 'Salary' })
  const input = { ...newJob, title: 'B', description: '<p>Hi</p>' }
  const { departmentId } = (await jobs.findJob(ada, jobB))!
  const stageIds = async () =>
    (await jobs.listStages(ada, jobB)).map((row) => row.id)
  const questionIds = async () =>
    (await jobs.listQuestions(ada, jobB)).map((row) => row.id)
  const [, screening] = await stageIds()
  const { candidate: bob, notes } = (await applications.findApplication(
    ada,
    inB,
  ))!
  const noteId = notes.find((row) => row.authorId === viewer.userId)!.id
  const templateId = (await emails.listTemplates(orgId)).find(
    ({ kind }) => kind === 'custom',
  )!.id
  const plan = { ...meeting, interviewerIds: [ada.userId] }
  const planned = async () =>
    (await feedback.listInterviews(ada, inB)).find(
      (row) => row.status === 'scheduled',
    )!.id
  const change = (what: ApplicationChange) => (by: Viewer) =>
    applications.changeApplications(by, [inB], what)
  const status = (action: JobAction) => (by: Viewer) =>
    jobs.changeJobStatus(by, jobB, action)
  const text = { subject: 'Hi', body: 'Hi' }
  const automatic = {
    ...text,
    sendAs: null,
    delayMinutes: 30 as const,
    active: true,
  }

  const list: [JobRight, string, Action['run'], string?][] = [
    [
      'editPost',
      'details',
      (by) =>
        jobs.updateJob(
          by,
          jobB,
          { ...input, departmentId, title: 'B2' },
          { ...input, departmentId },
        ),
    ],
    [
      'editPost',
      'form settings',
      (by) =>
        jobs.updateFormSettings(by, jobB, {
          formFields: { phone: 'required' },
        }),
    ],
    [
      'editPost',
      'confirmation email',
      (by) =>
        jobs.updateFormSettings(by, jobB, {
          confirmationTemplateId: templateId,
        }),
    ],
    [
      'editPost',
      'add question',
      (by) => jobs.saveQuestion(by, jobB, undefined, question),
    ],
    [
      'editPost',
      'change question',
      async (by) =>
        jobs.saveQuestion(by, jobB, (await questionIds())[0], {
          ...question,
          label: 'How?',
        }),
    ],
    [
      'editPost',
      'reorder questions',
      async (by) =>
        jobs.reorder(by, jobB, 'questions', (await questionIds()).reverse()),
    ],
    [
      'editPost',
      'delete question',
      async (by) =>
        jobs.deleteQuestion(by, jobB, (await questionIds()).at(-1)!),
    ],
    ['editPost', 'duplicate', (by) => jobs.duplicateJob(by, jobB)],
    ['manageJob', 'add stage', (by) => jobs.addStage(by, jobB, 'Extra')],
    [
      'manageJob',
      'rename stage',
      (by) => jobs.renameStage(by, screening!, 'Call'),
    ],
    [
      'manageJob',
      'change scorecard',
      (by) => jobs.saveStageScorecard(by, screening!, ['Motivation'], []),
    ],
    [
      'manageJob',
      'change event template',
      async (by) => {
        const [first] = await listEventTemplates(by.orgId)
        await jobs.saveStageEventTemplate(by, screening!, first!.id, null)
      },
    ],
    [
      'manageJob',
      'add automatic email',
      (by) => jobs.saveAutomaticEmail(by, screening!, automatic, null),
    ],
    [
      'manageJob',
      'pause automatic email',
      (by) =>
        jobs.saveAutomaticEmail(
          by,
          screening!,
          { ...automatic, active: false },
          automatic,
        ),
    ],
    [
      'manageJob',
      'remove automatic email',
      (by) =>
        jobs.saveAutomaticEmail(by, screening!, null, {
          ...automatic,
          active: false,
        }),
    ],
    [
      'manageJob',
      'reorder stages',
      async (by) => {
        const [first, second, third, ...rest] = await stageIds()
        const ids = [first!, third!, second!, ...rest]
        await jobs.reorder(by, jobB, 'stages', ids)
      },
    ],
    [
      'manageJob',
      'delete stage',
      async (by) => jobs.deleteStage(by, jobB, (await stageIds())[1]!),
    ],
    [
      'workWithCandidates',
      'add candidate',
      (by) => apply(jobB, 'New', by),
      // They see the job, so its id is no secret.
      roleRefused,
    ],
    [
      'workWithCandidates',
      'move',
      async (by) =>
        change({ action: 'move', stageId: (await stageIds()).at(-2)! })(by),
    ],
    [
      'workWithCandidates',
      'reject with an email',
      change({ action: 'reject', email: text }),
    ],
    [
      'workWithCandidates',
      'change reason',
      change({ action: 'change_reason', reasonId }),
    ],
    ['workWithCandidates', 'restore', change({ action: 'restore' })],
    ['workWithCandidates', 'withdraw', change({ action: 'withdraw' })],
    [
      'workWithCandidates',
      'edit candidate',
      (by) =>
        applications.updateCandidate(by, bob.id, {
          ...details,
          fullName: 'Bobby',
          email: bob.email,
        }),
      'This candidate does not exist.',
    ],
    [
      'workWithCandidates',
      'email',
      (by) => emails.sendCandidateEmail(by, inB, text),
    ],
    [
      'workWithCandidates',
      'plan interview',
      (by) => feedback.saveInterview(by, inB, undefined, plan),
    ],
    [
      'workWithCandidates',
      'change interview',
      async (by) => feedback.saveInterview(by, inB, await planned(), plan),
    ],
    [
      'workWithCandidates',
      'complete interview',
      async (by) =>
        feedback.closeInterview(by, inB, await planned(), 'completed'),
    ],
    [
      'workWithCandidates',
      'cancel interview',
      async (by) =>
        feedback.closeInterview(by, inB, await planned(), 'canceled'),
    ],
    ['seeCandidates', 'add note', (by) => feedback.addNote(by, inB, '@Dan')],
    [
      'seeCandidates',
      'change note',
      (by) => feedback.updateNote(by, noteId, 'Hello @Dan'),
      'You can only edit your own notes.',
    ],
    [
      'seeCandidates',
      'delete note',
      (by) => feedback.deleteNote(by, noteId),
      'You can only delete your own notes.',
    ],
    [
      'seeCandidates',
      'review',
      async (by) => saveReview(by, inB, await stageOf(inB), opinion),
    ],
    [
      'seeCandidates',
      'draft a review',
      async (by) => saveDraft(by, inB, (await stageIds())[1]!, opinion),
    ],
    ['editPost', 'publish', status('publish')],
    ['manageJob', 'close', status('close')],
    ['manageJob', 'reopen', status('reopen')],
    ['manageJob', 'archive', status('archive')],
  ]
  return list.map(([right, name, run, unseen = noApplication]) => ({
    right,
    name,
    run,
    unseen,
  }))
}

/** Puts someone on job B with a role, or on none, after they wrote a note. */
async function prepare(viewer: Viewer, role?: JobRole) {
  await addToTeam(ada, jobB, viewer.userId, 'full_access')
  await feedback.addNote(viewer, inB, 'Mine')
  if (role) await setRole(jobB, viewer, role)
  else await removeFromTeam(ada, jobB, viewer.userId)
}

/** Queued emails are not in the database here. */
async function expectChange(before: unknown, name: string) {
  const after = await snapshot()
  expect(
    queueEmail.mock.calls.length > 0 || !isDeepStrictEqual(after, before),
    name,
  ).toBe(true)
}

describe('what a role allows on a job', () => {
  it.each<[JobRole, JobRight[]]>([
    [
      'lead',
      [
        'editPost',
        'manageJob',
        'chooseLead',
        'seeCandidates',
        'workWithCandidates',
        'seePrivateNotes',
      ],
    ],
    [
      'full_access',
      ['editPost', 'manageJob', 'seeCandidates', 'workWithCandidates'],
    ],
    ['can_hire', ['seeCandidates', 'workWithCandidates']],
    ['can_review', ['seeCandidates']],
    ['can_create', ['editPost']],
  ])('%s: %j', async (role, rights) => {
    await prepare(cem, role)
    for (const { name, right, unseen, run } of await actionsOnB(cem)) {
      const before = await snapshot()
      queueEmail.mockClear()
      if (rights.includes(right)) {
        await run(cem)
        await expectChange(before, name)
        continue
      }
      const hidden =
        !rights.includes('seeCandidates') &&
        (right === 'seeCandidates' || right === 'workWithCandidates')
      await expect(run(cem), name).rejects.toThrow(
        hidden ? unseen : roleRefused,
      )
      expect(await snapshot(), name).toEqual(before)
      expect(queueEmail, name).not.toHaveBeenCalled()
    }
    expect(await getRights(cem, jobB)).toEqual(
      Object.fromEntries(
        keysOf(rolesWith).map((right) => [right, rights.includes(right)]),
      ),
    )
  })

  it.each(
    ([undefined, 'can_create', 'can_review'] as const).flatMap((role) => [
      [role, 'owner'] as const,
      [role, 'admin'] as const,
    ]),
  )('with the role %s, an %s does everything', async (role, companyRole) => {
    const viewer = companyRole === 'owner' ? ada : bea
    await prepare(viewer, role)
    for (const { name, run } of await actionsOnB(viewer)) {
      const before = await snapshot()
      queueEmail.mockClear()
      await run(viewer)
      await expectChange(before, name)
    }
    expect(await getHiringTeam(viewer, jobB)).toMatchObject({ canChange: true })
  })

  it('can_create reads the job, but nothing about its candidates', async () => {
    await publish(jobA)
    await publish(jobB)
    await prepare(cem, 'can_create')
    await feedback.saveInterview(ada, inA, undefined, {
      ...meeting,
      interviewerIds: [cem.userId],
    })
    const planned = async () =>
      (await feedback.listUpcomingInterviews(cem)).map((row) => row.job)
    expect(await planned()).toEqual(['A'])

    const seen = await read(cem, jobB, inB)
    expect(seen).toEqual({
      ...nothing,
      job: expect.objectContaining({ title: 'B' }),
      stages: expect.arrayContaining([
        expect.objectContaining({ name: 'Applied', applicants: null }),
      ]),
      questions: [expect.objectContaining({ label: 'Why?' })],
    })
    expect(seen.stages.every((row) => row.applicants === null)).toBe(true)
    expect(
      await applications.findFileForUser(cem.userId, resumeB),
    ).toBeUndefined()
    const bob = (await applications.findApplication(ada, inB))!.candidate
    expect(await applications.findCandidate(cem, bob.id)).toBeUndefined()
    expect(await applications.listJobStages(cem)).toMatchObject([
      { title: 'A', canMove: false },
    ])
    expect(await getHiringTeam(cem, jobB)).toMatchObject({
      canChange: false,
      team: [
        { name: 'Dan', plannedInterviews: null },
        { name: 'Cem', plannedInterviews: null },
      ],
    })

    const filter = { status: 'open', q: '' } as const
    expect(await jobs.listJobs(cem, filter)).toMatchObject([
      { title: 'B', people: null },
      { title: 'A', people: { applied: 1, applicants: 1 } },
    ])
    const overview = { jobs: 2, openJobs: 2, departments: ['Secret'] }
    expect(await getJobsOverview(cem)).toEqual({
      ...overview,
      seesPeople: true,
      plansInterviews: false,
      waiting: 1,
      jobsWaiting: 1,
      mostWaiting: { title: 'A', count: 1 },
    })
    expect((await getReport(cem, range)).numbers).toMatchObject({
      openJobs: 1,
      applications: 1,
    })
    expect(await getReport(cem, range, jobB)).toEqual(
      await getReport(cem, range, crypto.randomUUID()),
    )

    await setRole(jobA, cem, 'can_create')
    expect(await planned()).toEqual([])
    expect(await getJobsOverview(cem)).toEqual({
      ...overview,
      seesPeople: false,
      plansInterviews: false,
      waiting: 0,
      jobsWaiting: 0,
      mostWaiting: null,
    })
    expect((await listYourJobs(cem)).map((row) => row.title)).toEqual([
      'A',
      'B',
    ])
    // What Cem wrote stays for the others.
    expect((await read(ada, jobB, inB)).application!.notes).toHaveLength(2)
  })

  it('counts for its own job only', async () => {
    await setRole(jobA, cem, 'can_hire')
    await putOn(jobB, cem, 'can_review')
    const before = await snapshot()
    for (const what of [
      { action: 'reject', email: { subject: 'No', body: 'No' } },
      { action: 'withdraw' },
    ] as const) {
      await expect(
        applications.changeApplications(cem, [inA, inB], what),
      ).rejects.toThrow(roleRefused)
    }
    expect(await snapshot()).toEqual(before)
    expect(queueEmail).not.toHaveBeenCalled()
    expect(
      await applications.changeApplications(cem, [inA], { action: 'withdraw' }),
    ).toEqual({ changed: 1 })
    expect(await applications.listJobStages(cem)).toMatchObject([
      { title: 'A', canMove: true },
      { title: 'B', canMove: false },
    ])
    expect(await applications.findApplication(cem, inA)).toMatchObject({
      canWork: true,
    })
    expect(await applications.findApplication(cem, inB)).toMatchObject({
      canWork: false,
    })
  })

  it('lets them edit a candidate if it does so on all of their jobs', async () => {
    await putOn(jobB, cem, 'can_review')
    await apply(jobA, 'Bob')
    const { id, email } = (await applications.findApplication(ada, inB))!
      .candidate
    const edit = (address = email, by = cem) =>
      applications.updateCandidate(by, id, {
        ...details,
        fullName: 'Bobby',
        email: address,
      })
    const found = () => applications.findCandidate(cem, id)
    const refused = async (message: string) => {
      const before = await snapshot()
      await expect(edit()).rejects.toThrow(message)
      // Does not tell that this is someone else's address.
      await expect(edit('Ann@example.com')).rejects.toThrow(message)
      expect(await snapshot()).toEqual(before)
    }

    expect(await found()).toMatchObject({
      canWork: false,
      canEdit: false,
      applications: { length: 2 },
    })
    await refused(roleRefused)

    await setRole(jobA, cem, 'can_hire')
    // Also if job B is one that they do not see, or is over for this person.
    for (const role of ['can_review', 'can_create', undefined] as const) {
      if (role) await setRole(jobB, cem, role)
      else await removeFromTeam(ada, jobB, cem.userId)
      expect(await found()).toMatchObject({ canWork: true, canEdit: false })
      await refused(detailsRefused)
    }
    await applications.changeApplications(ada, [inB], { action: 'reject' })
    await refused(detailsRefused)
    for (const status of ['closed', 'archived'] as const) {
      await getDb().update(job).set({ status }).where(eq(job.id, jobB))
      await refused(detailsRefused)
    }
    const [inJobA] = (await found())!.applications
    expect(await applications.findApplication(cem, inJobA!.id)).toMatchObject({
      canWork: true,
      canEditDetails: false,
    })

    for (const role of ['can_hire', 'full_access', 'lead'] as const) {
      if (role === 'can_hire') await putOn(jobB, cem, role)
      else await setRole(jobB, cem, role)
      expect(await found()).toMatchObject({ canEdit: true })
      await edit()
    }
    expect(await found()).toMatchObject({ fullName: 'Bobby', phone: '1' })
    expect(await applications.findApplication(cem, inB)).toMatchObject({
      canEditDetails: true,
    })
    await expect(edit('Ann@example.com')).rejects.toThrow('Another candidate')
    // Neither of them is on job A.
    await edit(email, ada)
    await edit(email, bea)
  })

  it('stops an edit that waits while the person applies elsewhere', async () => {
    await setRole(jobA, cem, 'can_hire')
    const { id, email } = (await applications.findApplication(ada, inA))!
      .candidate
    const [first] = await jobs.listStages(ada, jobB)
    let editing: Promise<unknown> | undefined
    await getDb().transaction(async (tx) => {
      // What `createApplication` does, slowly.
      await tx.update(candidate).set({ phone: '7' }).where(eq(candidate.id, id))
      editing = applications
        .updateCandidate(cem, id, { ...details, fullName: 'Anna', email })
        .catch((error: unknown) => error)
      await vi.waitFor(async () => {
        const { rows } = await getDb().execute(
          sql`select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
        )
        expect(rows).toHaveLength(1)
      })
      await tx.insert(application).values({
        organizationId: orgId,
        jobId: jobB,
        candidateId: id,
        stageId: first!.id,
        origin: 'applied',
      })
    })
    expect(await editing).toEqual(new Error(detailsRefused))
    expect(await applications.findCandidate(ada, id)).toMatchObject({
      fullName: 'Ann',
      phone: '7',
    })
  })

  describe('for someone who adds a known address to their own job', () => {
    const typed = {
      fullName: 'Changed',
      phone: '2',
      pronouns: 'she/her',
      birthDate: '1990-03-04',
      location: 'Rome',
      address: 'Via Roma 1\nRome',
      linkedinUrl: 'https://linkedin.com/in/changed',
      githubUrl: 'https://github.com/changed',
      xUrl: 'https://x.com/changed',
      websiteUrl: 'https://changed.example.com',
    }
    const stored = {
      fullName: 'Bob',
      phone: '1',
      pronouns: 'he/him',
      birthDate: '1985-12-31',
      location: 'Paris',
      address: '1 Rue de Paris',
      linkedinUrl: 'https://linkedin.com/in/bob',
      githubUrl: 'https://github.com/bob',
      xUrl: 'https://x.com/bob',
      websiteUrl: 'https://bob.example.com',
    }
    const add = async (by: Viewer, input: Partial<typeof typed>, email = '') =>
      applications.createApplication(
        orgId,
        await jobs.createJob(by, { ...newJob, title: 'Own' }),
        {
          ...{ phone: null, linkedinUrl: null, fullName: 'Bob' },
          ...input,
          email: email || 'Bob@example.com',
          coverLetter: null,
          source: {},
          consentGivenAt: null,
          addedBy: by,
          resume: null,
          answers: [],
        },
      )
    const bob = async () =>
      (await applications.findApplication(ada, inB))!.candidate
    const store = (values: Partial<typeof candidate.$inferInsert>) =>
      getDb()
        .update(candidate)
        .set(values)
        .where(eq(candidate.email, 'Bob@example.com'))

    it.each([undefined, 'can_review', 'can_create'] as const)(
      'keeps the stored details with the role %s on the other',
      async (role) => {
        if (role) await putOn(jobB, cem, role)
        await store(stored)
        const { id, keptDetails } = await add(cem, typed, 'BOB@EXAMPLE.COM')
        expect(keptDetails).toBe(true)
        expect(await bob()).toMatchObject({
          ...stored,
          email: 'Bob@example.com',
        })
        const added = await applications.findApplication(cem, id)
        expect(added).toMatchObject({ canWork: true, canEditDetails: false })
        await expect(
          applications.updateCandidate(cem, added!.candidate.id, {
            ...typed,
            email: 'Bob@example.com',
          }),
        ).rejects.toThrow(detailsRefused)
        expect(await bob()).toMatchObject(stored)
      },
    )

    it('fills in what was empty, and says when something was kept', async () => {
      const { fullName, ...rest } = typed
      expect((await add(cem, rest)).keptDetails).toBe(false)
      expect(await bob()).toMatchObject({ ...rest, fullName: 'Bob' })
      expect((await add(cem, rest)).keptDetails).toBe(false)
      expect((await add(cem, {})).keptDetails).toBe(false)
      for (const [key, value] of Object.entries({ ...stored, fullName })) {
        expect((await add(cem, { [key]: value })).keptDetails, key).toBe(true)
      }
      expect(await bob()).toMatchObject({ ...rest, fullName: 'Bob' })
      expect((await add(cem, typed, 'new@example.com')).keptDetails).toBe(false)
    })

    it('replaces them with the right on every other job', async () => {
      await store(stored)
      await putOn(jobB, cem, 'can_hire')
      expect((await add(cem, typed)).keptDetails).toBe(false)
      expect(await bob()).toMatchObject(typed)
      // Bea, an admin, is on none of the jobs.
      expect((await add(bea, stored)).keptDetails).toBe(false)
      expect(await bob()).toMatchObject(stored)
    })
  })

  it('decides who is mentioned and invited', async () => {
    await putOn(jobB, cem, 'can_hire')
    const plan = { ...meeting, interviewerIds: [cem.userId, dan.userId] }
    await feedback.saveInterview(ada, inB, undefined, plan)
    expect(emailed()).toContain('Cem@x.com')
    const planned = (await feedback.listInterviews(ada, inB)).find(
      (row) => row.interviewers.length === 2,
    )!

    await setRole(jobB, cem, 'can_create')
    queueEmail.mockClear()
    expect(
      (await listJobTeam(orgId, jobB)).map((person) => person.name),
    ).toEqual(['Ada', 'Bea', 'Dan'])
    await feedback.addNote(ada, inB, 'Hi @Cem')
    expect(emailed()).toEqual([])
    await expect(
      feedback.saveInterview(ada, inB, undefined, plan),
    ).rejects.toThrow('Choose interviewers from your team.')
    await feedback.saveInterview(ada, inB, planned.id, {
      ...plan,
      interviewerIds: [dan.userId],
    })
    await feedback.closeInterview(ada, inB, planned.id, 'canceled')
    expect(emailed()).not.toContain('Cem@x.com')
  })

  it('changes with the next request, in both directions', async () => {
    const withdraw = () =>
      applications.changeApplications(cem, [inA], { action: 'withdraw' })
    await expect(withdraw()).rejects.toThrow(roleRefused)
    await setRole(jobA, cem, 'can_hire')
    expect(await withdraw()).toEqual({ changed: 1 })
    await setRole(jobA, cem, 'can_create')
    await expect(withdraw()).rejects.toThrow(noApplication)
    await jobs.addStage(ada, jobA, 'Extra')
    await expect(jobs.addStage(cem, jobA, 'Extra')).rejects.toThrow(roleRefused)
    await setRole(jobA, cem, 'full_access')
    await jobs.addStage(cem, jobA, 'Extra')
  })
})

it('making an admin a member hides the jobs they are not on', async () => {
  const setCompanyRole = (role: string) =>
    getDb().update(member).set({ role }).where(eq(member.userId, bea.userId))
  const now = async () => (await findMembership(bea.userId))!
  await putOn(jobA, bea, 'full_access')
  await setCompanyRole('member')
  expect(await jobs.findJob(await now(), jobB)).toBeUndefined()
  expect(await jobs.findJob(await now(), jobA)).toBeDefined()
  await setCompanyRole('admin')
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
    await setRole(jobA, cem, 'can_create')
    const copy = await jobs.duplicateJob(cem, jobA)
    expect(await teamOf(copy)).toEqual({ Cem: 'lead' })
    expect(await teamOf(jobA)).toEqual({ Ada: 'lead', Cem: 'can_create' })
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
  const onlyLead = 'Only the job lead, owners and admins can choose a new lead.'
  const needsLead = 'Every job needs a lead. Choose another lead first.'
  it('is changed by owners, admins, the lead and people with full access', async () => {
    const eve = await join('Eve', 'member')
    await putOn(jobB, cem, 'full_access')
    // Ada and Bea are not on this job.
    for (const viewer of [ada, bea, dan, cem]) {
      expect(await getHiringTeam(viewer, jobB)).toMatchObject({
        canChange: true,
      })
      await addToTeam(viewer, jobB, eve.userId, 'can_review')
      for (const role of [
        'full_access',
        'can_hire',
        'can_create',
        'can_review',
      ] as const) {
        await changeTeamRole(viewer, jobB, eve.userId, role)
        expect(await teamOf(jobB)).toMatchObject({ Eve: role })
      }
      await removeFromTeam(viewer, jobB, eve.userId)
      expect(await teamOf(jobB)).toEqual({ Dan: 'lead', Cem: 'full_access' })
    }
    // Also their own place on it.
    await changeTeamRole(cem, jobB, cem.userId, 'can_hire')
    expect(await teamOf(jobB)).toEqual({ Dan: 'lead', Cem: 'can_hire' })
    await setRole(jobB, cem, 'full_access')
    await removeFromTeam(cem, jobB, cem.userId)
    expect(await teamOf(jobB)).toEqual({ Dan: 'lead' })
  })

  it('gets no new lead from someone with full access', async () => {
    await putOn(jobB, cem, 'full_access')
    await putOn(jobB, bea, 'can_hire')
    expect(await getHiringTeam(cem, jobB)).toMatchObject({
      canChange: true,
      canChooseLead: false,
    })
    const before = await snapshot()
    // Themselves, someone else and who leads it already.
    for (const { userId } of [cem, bea, dan]) {
      await expect(changeTeamRole(cem, jobB, userId, 'lead')).rejects.toThrow(
        onlyLead,
      )
    }
    expect(await snapshot()).toEqual(before)
  })

  it.each([undefined, 'full_access', 'can_review'] as const)(
    'gets a new lead from owners and admins with the role %s',
    async (role) => {
      await putOn(jobB, cem, 'can_hire')
      for (const viewer of [ada, bea]) {
        if (role) await putOn(jobB, viewer, role)
        expect(await getHiringTeam(viewer, jobB)).toMatchObject({
          canChooseLead: true,
        })
        const others = await teamOf(jobB)
        await changeTeamRole(viewer, jobB, cem.userId, 'lead')
        expect(await teamOf(jobB)).toEqual({
          ...others,
          Cem: 'lead',
          Dan: 'full_access',
        })
        await changeTeamRole(viewer, jobB, dan.userId, 'lead')
      }
    },
  )

  it('gets a new lead from its lead, who cannot take it back', async () => {
    await putOn(jobB, cem, 'can_hire')
    expect(await getHiringTeam(dan, jobB)).toMatchObject({
      canChooseLead: true,
    })
    await changeTeamRole(dan, jobB, cem.userId, 'lead')
    await expect(changeTeamRole(dan, jobB, dan.userId, 'lead')).rejects.toThrow(
      onlyLead,
    )
    expect(await teamOf(jobB)).toEqual({ Cem: 'lead', Dan: 'full_access' })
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
        canChooseLead: false,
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
      await setRole(jobA, cem, 'can_create')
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
        await addToTeam(ada, jobA, eve.userId, 'can_create')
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
