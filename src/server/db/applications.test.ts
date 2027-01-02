import { and, eq, inArray } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import type { ApplicationSort } from '#/lib/application-sort.ts'
import { addRefused, roleRefused, sampleRefused } from '#/lib/jobs.ts'
import type { JobRole } from '#/lib/jobs.ts'
import { receiveApplication, sendJobLink } from '#/server/applications.ts'
import * as applications from '#/server/db/applications.ts'
import type { NewApplication } from '#/server/db/applications.ts'
import { findEmailsLeft, getBilling } from '#/server/db/billing.ts'
import { getDb } from '#/server/db/client.ts'
import { saveNotificationSettings } from '#/server/db/emails.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import { allowApplication, refuseJobLink } from '#/server/db/rate-limit.ts'
import { createSampleJob } from '#/server/db/sample-job.ts'
import {
  activity,
  applicationTable as application,
  applicationAnswer,
  applicationAttempt,
  candidateTable as candidate,
  customDomain,
  emailCount,
  emailMessage,
  file,
  job as jobTable,
  jobMember,
  member,
  note,
  notification,
  organization,
  source,
  subscription,
  user,
} from '#/server/db/schema.ts'
import { listSources } from '#/server/db/sources.ts'
import { addPersonToPool } from '#/server/db/talent-pool.ts'
import type { EmailMessage } from '#/server/drivers/email/index.ts'
import { getEnv } from '#/server/env.ts'
import { asOwner } from '../../../test/viewer.ts'

const storage = vi.hoisted(() => ({
  put: vi.fn(async () => {}),
  delete: vi.fn(async () => {}),
}))
vi.mock('#/server/drivers/storage/index.ts', () => ({
  getStorageDriver: () => storage,
}))
const queueEmail = vi.hoisted(() =>
  vi.fn(
    async (_: unknown, __: unknown, ___: { to: string; text: string }) => {},
  ),
)
vi.mock('#/server/jobs/email.ts', () => ({ queueEmail }))
const driver = vi.hoisted(() => ({
  send: vi.fn(async (_: EmailMessage, __: string) => undefined),
}))
vi.mock('#/server/drivers/email/index.ts', () => ({
  getEmailDriver: () => driver,
}))

let userA: string
let userB: string
let orgA: typeof organization.$inferSelect
let orgB: typeof organization.$inferSelect
let jobId: string

const input: NewApplication = {
  fullName: 'Ada',
  email: 'ada@example.com',
  phone: null,
  linkedinUrl: null,
  coverLetter: null,
  source: 'careers_page',
  consentGivenAt: new Date(),
  resume: null,
  answers: [],
}
const resume = {
  storageKey: 'key',
  originalName: 'cv.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 1,
}

async function createTeam(name: string) {
  const [person] = await getDb()
    .insert(user)
    .values({ name, email: `${name}@x.com` })
    .returning()
  const [org] = await getDb()
    .insert(organization)
    .values({ name, slug: name })
    .returning()
  await getDb()
    .insert(member)
    .values({ userId: person!.id, organizationId: org!.id })
  return [person!.id, org!] as const
}

const everything = { q: '', page: 1 } as const
const list = (
  orgId: string,
  filter: Partial<Parameters<typeof applications.listApplications>[1]> = {},
) =>
  applications.listApplications(asOwner(orgId), {
    ...everything,
    ...filter,
    jobId,
  })

const createJob = (orgId: string) =>
  jobs.createJob(asOwner(orgId, orgId === orgA.id ? userA : userB), {
    ...newJob,
    title: 'Engineer',
  })

beforeEach(async () => {
  vi.clearAllMocks()
  await getDb().delete(organization)
  await getDb().delete(user)
  await getDb().delete(applicationAttempt)
  ;[userA, orgA] = await createTeam('a')
  ;[userB, orgB] = await createTeam('b')
  jobId = await createJob(orgA.id)
})

describe('createApplication', () => {
  it('stores the answers and the start of the timeline', async () => {
    await jobs.saveQuestion(asOwner(orgA.id), jobId, undefined, {
      label: 'Why?',
      type: 'short_text',
      options: [],
      required: true,
    })
    const [question] = await jobs.listQuestions(asOwner(orgA.id), jobId)
    const { id } = await applications.createApplication(orgA.id, jobId, {
      ...input,
      resume,
      answers: [{ questionId: question!.id, value: 'Because' }],
    })
    expect((await list(orgA.id)).rows).toMatchObject([
      { id, fullName: 'Ada', email: 'ada@example.com', stage: 'Applied' },
    ])
    expect(await getDb().select().from(applicationAnswer)).toMatchObject([
      { applicationId: id, value: 'Because' },
    ])
    expect(await getDb().select().from(activity)).toMatchObject([
      { applicationId: id, actorId: null, type: 'applied' },
    ])
  })

  it('refuses a second application to a job, whatever the case of the email', async () => {
    await applications.createApplication(orgA.id, jobId, input)
    const again = { ...input, email: 'ADA@example.com', phone: '1', resume }
    await expect(
      applications.createApplication(orgA.id, jobId, again),
    ).rejects.toThrow('already applied')
    // Nothing of the second attempt is left.
    expect(await getDb().select().from(file)).toEqual([])
    expect(await getDb().select().from(candidate)).toMatchObject([
      { phone: null },
    ])
  })

  it('accepts only one of several simultaneous applications', async () => {
    const results = await Promise.allSettled(
      [1, 2, 3].map(() =>
        applications.createApplication(orgA.id, jobId, input),
      ),
    )
    expect(results.map((result) => result.status).sort()).toEqual([
      'fulfilled',
      'rejected',
      'rejected',
    ])
  })

  it('completes a returning candidate without replacing anything', async () => {
    await applications.createApplication(orgA.id, jobId, {
      ...input,
      phone: '111',
      birthDate: '1990-03-04',
      address: 'Main Street 1',
    })
    await applications.createApplication(orgA.id, await createJob(orgA.id), {
      ...input,
      fullName: 'Someone else',
      phone: '222',
      pronouns: 'she/her',
      birthDate: '1991-01-01',
      address: 'Elsewhere 2',
      githubUrl: 'https://github.com/ada',
      xUrl: 'https://x.com/ada',
      websiteUrl: 'https://ada.example.com',
      linkedinUrl: 'https://linkedin.com/in/ada',
    })
    expect(await getDb().select().from(candidate)).toMatchObject([
      {
        fullName: 'Ada',
        phone: '111',
        pronouns: 'she/her',
        birthDate: '1990-03-04',
        address: 'Main Street 1',
        linkedinUrl: 'https://linkedin.com/in/ada',
        githubUrl: 'https://github.com/ada',
        xUrl: 'https://x.com/ada',
        websiteUrl: 'https://ada.example.com',
      },
    ])
  })
})

describe('addToJob', () => {
  let ada: Viewer
  let mia: Viewer
  /** The other job. */
  let waiter: string
  const already = 'This candidate already has an application for this job.'

  beforeEach(async () => {
    ada = asOwner(orgA.id, userA)
    waiter = await createJob(orgA.id)
    const [person] = await getDb()
      .insert(user)
      .values({ name: 'mia', email: 'mia@x.com' })
      .returning()
    mia = { orgId: orgA.id, userId: person!.id, role: 'member' }
    await getDb()
      .insert(member)
      .values({ userId: mia.userId, organizationId: orgA.id, role: 'member' })
  })

  /** Gives Mia this role on a job, and no other. */
  async function setRole(on: string, role?: JobRole) {
    await getDb()
      .delete(jobMember)
      .where(and(eq(jobMember.jobId, on), eq(jobMember.userId, mia.userId)))
    if (role) {
      await getDb().insert(jobMember).values({
        organizationId: orgA.id,
        jobId: on,
        userId: mia.userId,
        role,
      })
    }
  }

  /** Someone who applies for a job. Returns ids. */
  async function apply(to = jobId, more: Partial<NewApplication> = {}) {
    const { id } = await applications.createApplication(orgA.id, to, {
      ...input,
      ...more,
    })
    const found = await applications.findApplication(ada, id)
    return {
      applicationId: id,
      candidateId: found!.candidate.id,
      resumeId: found!.resume?.id,
    }
  }
  const find = async (viewer: Viewer, id: string) =>
    (await applications.findApplication(viewer, id))!
  const count = () => getDb().$count(application)

  it('starts anew in the first stage, with only the resume', async () => {
    await jobs.saveQuestion(ada, jobId, undefined, {
      label: 'Why?',
      type: 'short_text',
      options: [],
      required: true,
    })
    const [question] = await jobs.listQuestions(ada, jobId)
    const { resumeId, ...from } = await apply(jobId, {
      resume,
      coverLetter: 'Dear team',
      answers: [{ questionId: question!.id, value: 'Because' }],
    })
    await getDb()
      .insert(note)
      .values({ ...from, organizationId: orgA.id, body: 'x' })
    await applications.changeApplications(ada, [from.applicationId], {
      action: 'withdraw',
    })
    // Being on the hiring team is what brings notifications.
    await setRole(waiter, 'can_hire')
    const before = await find(ada, from.applicationId)
    queueEmail.mockClear()

    const { id } = await applications.addToJob(ada, { ...from, jobId: waiter })
    const added = await find(ada, id)
    expect(added).toMatchObject({
      status: 'active',
      source: 'Added by the team',
      coverLetter: null,
      consentGivenAt: null,
      job: { id: waiter },
      candidate: { id: from.candidateId },
      resume: { id: resumeId, name: 'cv.pdf' },
      answers: [],
      notes: [],
      emails: [],
      timeline: [
        {
          type: 'applied',
          actor: 'a',
          data: { origin: 'sourced', source: 'Added by the team' },
        },
      ],
    })
    expect(added.timeline).toHaveLength(1)
    expect(added.stageId).toBe(added.stages[0]!.id)
    expect(Date.now() - added.appliedAt.getTime()).toBeLessThan(60_000)
    const [stored] = await getDb()
      .select({ origin: application.origin })
      .from(application)
      .where(eq(application.id, id))
    expect(stored).toEqual({ origin: 'sourced' })
    expect(await getDb().$count(file)).toBe(1)

    // The first one is as it was, and only says that there is another.
    expect(await find(ada, from.applicationId)).toEqual({
      ...before,
      others: [{ id, jobId: waiter, jobTitle: 'Engineer' }],
    })
    expect(queueEmail).not.toHaveBeenCalled()
    expect(await getDb().$count(emailMessage)).toBe(0)
    expect(await getDb().$count(notification)).toBe(0)
  })

  it('refuses a job that the person is in, also at the same moment', async () => {
    const from = await apply()
    await expect(
      applications.addToJob(ada, { ...from, jobId }),
    ).rejects.toThrow(already)
    const results = await Promise.allSettled(
      [1, 2, 3].map(() =>
        applications.addToJob(ada, { ...from, jobId: waiter }),
      ),
    )
    expect(
      results.map((result) =>
        result.status === 'rejected' ? result.reason.message : 'added',
      ),
    ).toEqual(expect.arrayContaining(['added', already, already]))
    expect(await count()).toBe(2)
    expect(await getDb().$count(activity)).toBe(2)
  })

  it('needs "Can hire" on the job, and to see the person', async () => {
    const from = await apply()
    const add = (more: object = {}) =>
      applications.addToJob(mia, { ...from, jobId: waiter, ...more })
    const canAdd = async () => (await find(mia, from.applicationId)).canAddToJob

    await setRole(jobId, 'can_review')
    expect(await canAdd()).toBe(false)
    const addNew = () =>
      applications.createApplication(orgA.id, waiter, {
        ...input,
        email: 'grace@example.com',
        addedBy: mia,
      })
    await expect(add()).rejects.toThrow(addRefused)
    await expect(addNew()).rejects.toThrow(addRefused)
    for (const role of ['can_review', 'can_create'] as const) {
      await setRole(waiter, role)
      await expect(add(), role).rejects.toThrow(roleRefused)
      await expect(addNew(), role).rejects.toThrow(roleRefused)
      expect(await canAdd(), role).toBe(false)
    }

    await setRole(waiter, 'can_hire')
    expect(await canAdd()).toBe(true)
    // Someone of a job that she is not on, or sees nobody of.
    for (const role of [undefined, 'can_create'] as const) {
      await setRole(jobId, role)
      await expect(add(), role).rejects.toThrow('candidate does not exist')
      await expect(add({ applicationId: undefined }), role).rejects.toThrow(
        'candidate does not exist',
      )
    }
    // Someone she sees, with the application of someone she does not.
    await setRole(jobId, 'can_review')
    const hidden = await apply(await createJob(orgA.id), {
      email: 'grace@example.com',
      resume,
    })
    await expect(add({ applicationId: hidden.applicationId })).rejects.toThrow(
      'application does not exist',
    )
    expect(await count()).toBe(2)

    await add()
    expect(await count()).toBe(3)
  })

  it('stays within the company, and out of the sample job', async () => {
    const from = await apply()
    const theirs = await createJob(orgB.id)
    await expect(
      applications.addToJob(ada, { ...from, jobId: theirs }),
    ).rejects.toThrow(addRefused)
    await expect(
      applications.createApplication(orgA.id, theirs, {
        ...input,
        addedBy: ada,
      }),
    ).rejects.toThrow(addRefused)
    await expect(
      applications.addToJob(asOwner(orgB.id, userB), {
        ...from,
        jobId: theirs,
      }),
    ).rejects.toThrow('This candidate does not exist.')

    await createSampleJob(orgA.id, userA)
    const [sample] = await getDb()
      .select({
        jobId: jobTable.id,
        applicationId: application.id,
        candidateId: application.candidateId,
      })
      .from(jobTable)
      .innerJoin(application, eq(application.jobId, jobTable.id))
      .where(eq(jobTable.isSample, true))
    const before = await count()
    await expect(
      applications.addToJob(ada, { ...from, jobId: sample!.jobId }),
    ).rejects.toThrow(sampleRefused)
    await expect(
      applications.addToJob(ada, { ...sample!, jobId: waiter }),
    ).rejects.toThrow(sampleRefused)
    expect(await count()).toBe(before)
    expect((await find(ada, sample!.applicationId)).canAddToJob).toBe(false)
    expect((await find(ada, from.applicationId)).canAddToJob).toBe(true)
  })

  it('takes the newest resume that the viewer can see from the page of a person', async () => {
    const { candidateId, resumeId } = await apply(jobId, { resume })
    const newer = await apply(await createJob(orgA.id), { resume })
    // The newest of all has none.
    await apply(await createJob(orgA.id))
    const resumeAfter = async (viewer: Viewer, to: string) => {
      const added = { candidateId, jobId: to }
      const { id } = await applications.addToJob(viewer, added)
      return (await find(ada, id)).resume?.id
    }
    expect(await resumeAfter(ada, await createJob(orgA.id))).toBe(
      newer.resumeId,
    )
    await setRole(jobId, 'can_review')
    await setRole(waiter, 'can_hire')
    expect(await resumeAfter(mia, waiter)).toBe(resumeId)
  })

  it('adds someone of the talent pool, without a resume', async () => {
    const { id: candidateId } = await addPersonToPool(ada, {
      fullName: 'Nora',
      email: 'nora@example.com',
      phone: null,
      location: null,
      linkedinUrl: null,
      websiteUrl: null,
    })
    await setRole(waiter, 'can_hire')
    expect(await applications.findCandidate(mia, candidateId)).toMatchObject({
      canAddToJob: true,
      applications: [],
    })
    const { id } = await applications.addToJob(mia, {
      candidateId,
      jobId: waiter,
    })
    expect(await find(mia, id)).toMatchObject({
      candidate: { fullName: 'Nora' },
      resume: null,
      others: [],
    })
  })

  it('names other applications only to who can see them', async () => {
    const from = await apply()
    const { id } = await applications.addToJob(ada, { ...from, jobId: waiter })
    await setRole(waiter, 'can_hire')
    for (const role of [undefined, 'can_create'] as const) {
      await setRole(jobId, role)
      expect(await find(mia, id), role).toMatchObject({ others: [] })
    }
    await setRole(jobId, 'can_review')
    expect((await find(mia, id)).others).toEqual([
      { id: from.applicationId, jobId, jobTitle: 'Engineer' },
    ])
  })

  it('keeps the resume for who sees only the new job', async () => {
    const { resumeId, ...from } = await apply(jobId, { resume })
    await setRole(waiter, 'can_review')
    expect(
      await applications.findFileForUser(mia.userId, resumeId!),
    ).toBeUndefined()
    await applications.addToJob(ada, { ...from, jobId: waiter })
    await getDb()
      .update(jobTable)
      .set({ status: 'archived' })
      .where(eq(jobTable.id, jobId))
    expect(
      await applications.findFileForUser(mia.userId, resumeId!),
    ).toMatchObject({ storageKey: 'key' })
  })
})

it('another organization cannot read or add applications and files', async () => {
  await applications.createApplication(orgA.id, jobId, { ...input, resume })
  const [row] = (await list(orgA.id)).rows
  const fileId = row!.resumeFileId!

  expect((await list(orgB.id)).rows).toEqual([])
  expect(await applications.findFileForUser(userB, fileId)).toBeUndefined()
  expect(await applications.findFileForUser(userA, fileId)).toMatchObject({
    storageKey: 'key',
  })
  await expect(
    applications.createApplication(orgB.id, jobId, input),
  ).rejects.toThrow('This job does not exist.')

  // The same person at another company is another candidate.
  await applications.createApplication(orgB.id, await createJob(orgB.id), input)
  expect(await getDb().select().from(candidate)).toHaveLength(2)
  expect(await getDb().select().from(application)).toHaveLength(2)
})

describe('receiveApplication', () => {
  const job = () => ({ id: jobId, title: 'Engineer', slug: 'engineer' })
  const upload = {
    name: 'cv.pdf',
    content: Buffer.from('%PDF-'),
    type: { extension: 'pdf', mimeType: 'application/pdf' },
  }

  it('emails the candidate and everyone on the team', async () => {
    await receiveApplication(orgA, job(), {
      ...input,
      fullName: 'Buy at evil.example',
      resume: upload,
    })
    const messages = queueEmail.mock.calls.map(([, , message]) => message)
    expect(messages.map((message) => message.to).sort()).toEqual([
      'a@x.com',
      'ada@example.com',
    ])
    const toCandidate = messages.find((m) => m.to === 'ada@example.com')!
    expect(toCandidate.text).toContain('http://localhost:3000/jobs/a/engineer')
    expect(toCandidate.text).toContain('Hi Buy,')
    // Strangers must not be able to send their own text to someone.
    expect(toCandidate.text).not.toContain('evil')
  })

  it('leaves out teammates who want a daily email or none', async () => {
    await saveNotificationSettings(orgA.id, userA, { applicationEmails: 'off' })
    await receiveApplication(orgA, job(), { ...input, resume: null })
    expect(queueEmail.mock.calls.map(([, , message]) => message.to)).toEqual([
      'ada@example.com',
    ])
  })

  it('deletes the resume again when the application is refused', async () => {
    await applications.createApplication(orgA.id, jobId, input)
    await expect(
      receiveApplication(orgA, job(), { ...input, resume: upload }),
    ).rejects.toThrow('already applied')
    expect(storage.delete.mock.calls).toEqual([
      [(storage.put.mock.calls[0] as unknown[])[0]],
    ])
    expect(queueEmail).not.toHaveBeenCalled()
  })

  it('keeps the application when emails cannot be queued', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    queueEmail.mockRejectedValueOnce(new Error('queue is down'))
    await receiveApplication(orgA, job(), { ...input, resume: null })
    expect(await getDb().select().from(application)).toHaveLength(1)
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })
})

it('allows five applications per address in ten minutes', async () => {
  const results = await Promise.all(
    Array.from({ length: 7 }, () => allowApplication('1.1.1.1')),
  )
  expect(results.filter(Boolean)).toHaveLength(5)
  expect(await allowApplication('2.2.2.2')).toBe(true)

  await getDb()
    .update(applicationAttempt)
    .set({ createdAt: new Date(Date.now() - 11 * 60_000) })
  expect(await allowApplication('1.1.1.1')).toBe(true)
  expect(await getDb().select().from(applicationAttempt)).toHaveLength(1)
})

describe('refuseJobLink', () => {
  const kept = async () =>
    (await getDb().select().from(applicationAttempt)).map((row) => row.ip)
  const age = (minutes: number) =>
    getDb()
      .update(applicationAttempt)
      .set({ createdAt: new Date(Date.now() - minutes * 60_000) })

  it('allows three emails per address in an hour, from anywhere', async () => {
    const results = await Promise.all(
      ['a@x.com', 'A@x.com', ' a@X.com ', 'a@x.com', 'a@x.com'].map(
        (email, n) => refuseJobLink(`1.1.1.${n}`, email, orgA.id),
      ),
    )
    expect(results.filter((result) => result === undefined)).toHaveLength(3)
    expect(results.filter((result) => result === 'email')).toHaveLength(2)
    expect(await refuseJobLink('1.1.1.9', 'b@x.com', orgA.id)).toBeUndefined()

    // An application keeps these counts, but not the IP addresses.
    await age(59)
    expect(await allowApplication('2.2.2.2')).toBe(true)
    expect((await kept()).join()).not.toContain('1.1.1.')
    expect(await refuseJobLink('1.1.1.9', 'a@x.com', orgA.id)).toBe('email')
    await age(61)
    expect(await refuseJobLink('1.1.1.9', 'a@x.com', orgA.id)).toBeUndefined()
    expect(await kept()).toHaveLength(2)
  })

  it('allows five per IP address in ten minutes, apart from applications', async () => {
    const ask = () =>
      refuseJobLink('1.1.1.1', `${crypto.randomUUID()}@example.com`, orgA.id)
    const results = await Promise.all(Array.from({ length: 7 }, ask))
    expect(results.filter((result) => result === undefined)).toHaveLength(5)
    expect(results.filter((result) => result === 'ip')).toHaveLength(2)

    for (let n = 1; n <= 5; n++) {
      expect(await allowApplication('1.1.1.1')).toBe(true)
    }
    expect(await allowApplication('1.1.1.1')).toBe(false)
    await age(11)
    expect(await ask()).toBeUndefined()

    for (let n = 1; n <= 5; n++) await allowApplication('3.3.3.3')
    expect(await refuseJobLink('3.3.3.3', 'c@x.com', orgA.id)).toBeUndefined()
  })

  it('does not count what it refuses', async () => {
    for (let n = 1; n <= 3; n++)
      await refuseJobLink('1.1.1.1', 'a@x.com', orgA.id)
    for (let n = 1; n <= 3; n++)
      await refuseJobLink('1.1.1.1', 'a@x.com', orgA.id)
    expect(await refuseJobLink('1.1.1.1', 'b@x.com', orgA.id)).toBeUndefined()
  })

  it('keeps a hash of the address that depends on AUTH_SECRET', async () => {
    const env = getEnv()
    const secret = env.AUTH_SECRET
    await refuseJobLink('1.1.1.1', 'a@x.com', orgA.id)
    try {
      env.AUTH_SECRET = 'another-secret-another-secret-another'
      await refuseJobLink('1.1.1.1', 'a@x.com', orgA.id)
    } finally {
      env.AUTH_SECRET = secret
    }
    const hashes = (await kept()).filter((key) => key.startsWith('link-to:'))
    expect(new Set(hashes).size).toBe(2)
    for (const hash of hashes) expect(hash).toMatch(/^link-to:[0-9a-f]{64}$/)
  })
})

describe('the limit on emails that visitors cause', () => {
  const env = getEnv()
  const limit = 2000
  beforeEach(() => {
    env.BILLING_ENABLED = true
  })
  afterEach(() => {
    env.BILLING_ENABLED = false
  })

  /** Starts the trial, then chooses a plan. */
  const choose = async (
    plan: 'starter' | 'unlimited' = 'starter',
    org = orgA,
  ) => {
    await getBilling(org.id)
    await getDb()
      .update(subscription)
      .set({ status: 'active', plan })
      .where(eq(subscription.organizationId, org.id))
  }
  const isOf = (org: typeof orgA) =>
    eq(applicationAttempt.ip, `visitor-email:${org.id}`)
  const counted = (org = orgA) => getDb().$count(applicationAttempt, isOf(org))
  /** As if this many were sent, some hours ago. */
  const addSent = (count: number, hours = 0) =>
    getDb()
      .insert(applicationAttempt)
      .values(
        Array.from({ length: count }, () => ({
          ip: `visitor-email:${orgA.id}`,
          createdAt: new Date(Date.now() - hours * 3_600_000),
        })),
      )
  const apply = async (name: string, org = orgA, id = jobId) => {
    await receiveApplication(
      org,
      { id, title: 'Engineer', slug: 'engineer' },
      {
        ...input,
        fullName: name,
        email: `${name}@example.com`,
        resume: {
          name: 'cv.pdf',
          content: Buffer.from('%PDF-'),
          type: { extension: 'pdf', mimeType: 'application/pdf' },
        },
      },
    )
  }
  let visitors = 0
  const askLink = (org = orgA) =>
    refuseJobLink(`2.2.2.${++visitors}`, `${visitors}@example.com`, org.id)
  const emailed = () =>
    queueEmail.mock.calls.map(([, , message]) => message.to).sort()

  it('is 0 on trial: the application is saved and only the team is emailed', async () => {
    await apply('ada')
    expect((await list(orgA.id)).rows).toMatchObject([{ fullName: 'ada' }])
    expect(await getDb().select().from(file)).toHaveLength(1)
    expect(emailed()).toEqual(['a@x.com'])
    expect(await getDb().select().from(activity)).toMatchObject([
      { type: 'applied' },
    ])
    expect(await askLink()).toBe('company')
    expect(await getDb().select().from(applicationAttempt)).toEqual([])

    // A plan counts at once.
    await choose()
    await apply('bob')
    expect(emailed()).toEqual(['a@x.com', 'a@x.com', 'bob@example.com'])
    expect(await askLink()).toBeUndefined()
    expect(await counted()).toBe(2)
  })

  it.each(['starter', 'unlimited'] as const)(
    'is 2,000 on %s, for both kinds together',
    async (plan) => {
      await choose(plan)
      await addSent(limit - 2)
      await apply('ada')
      expect(emailed()).toEqual(['a@x.com', 'ada@example.com'])
      expect(await askLink()).toBeUndefined()

      queueEmail.mockClear()
      await apply('bob')
      expect(emailed()).toEqual(['a@x.com'])
      expect(await askLink()).toBe('company')
      expect((await list(orgA.id)).rows).toHaveLength(2)
      expect(await counted()).toBe(limit)
    },
  )

  it('does not use up the limits of a visitor that it refuses', async () => {
    await choose()
    await addSent(limit)
    for (let n = 1; n <= 6; n++) {
      expect(await refuseJobLink('1.1.1.1', 'a@x.com', orgA.id)).toBe('company')
    }
  })

  it('counts only what is sent', async () => {
    await choose()
    await apply('ada')
    await expect(apply('ada')).rejects.toThrow('already applied')
    for (let n = 1; n <= 4; n++) {
      await refuseJobLink('1.1.1.1', 'a@x.com', orgA.id)
    }
    expect(await counted()).toBe(4)

    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    queueEmail.mockRejectedValueOnce(new Error('queue is down'))
    await apply('bob')
    log.mockRestore()
    expect(await counted()).toBe(4)
  })

  it('looks back 24 hours, also after other visitors came', async () => {
    await choose()
    await addSent(limit - 1, 23)
    await addSent(1, 25)
    expect(await allowApplication('1.1.1.1')).toBe(true)
    expect(await counted()).toBe(limit - 1)
    expect(await askLink()).toBeUndefined()
    expect(await askLink()).toBe('company')
  })

  it('gives the last email to one of several at once, and saves everyone', async () => {
    await choose()
    await addSent(limit - 1)
    // Opens the connections first, or the requests come one after the other.
    await Promise.all(Array.from({ length: 8 }, () => counted()))
    const asked = await Promise.all(Array.from({ length: 5 }, () => askLink()))
    expect(asked.filter((refused) => !refused)).toHaveLength(1)
    await getDb().delete(applicationAttempt)
    await addSent(limit - 1)
    const [link] = await Promise.all([
      askLink(),
      ...['ada', 'bob', 'cy', 'di'].map((name) => apply(name)),
    ])
    const toCandidates = emailed().filter((to) => to !== 'a@x.com')
    expect(toCandidates.length + (link === undefined ? 1 : 0)).toBe(1)
    expect((await list(orgA.id)).rows).toHaveLength(4)
    expect(emailed().filter((to) => to === 'a@x.com')).toHaveLength(4)
    expect(await counted()).toBe(limit)
  })

  it('is apart for each company', async () => {
    await choose()
    await choose('starter', orgB)
    await addSent(limit)
    await apply('ada', orgB, await createJob(orgB.id))
    expect(emailed()).toEqual(['ada@example.com', 'b@x.com'])
    expect(await askLink(orgB)).toBeUndefined()
    expect(await askLink()).toBe('company')
    expect(await counted(orgB)).toBe(2)
  })

  it('is apart from the emails that the team writes', async () => {
    await choose()
    const before = await findEmailsLeft(orgA.id)
    await apply('ada')
    await askLink()
    expect(await findEmailsLeft(orgA.id)).toEqual(before)
    await getDb()
      .insert(emailCount)
      .values({
        organizationId: orgA.id,
        day: new Date().toISOString().slice(0, 10),
        count: 5000,
      })
    expect(await askLink()).toBeUndefined()
  })

  it('does not exist with billing off', async () => {
    env.BILLING_ENABLED = false
    await addSent(limit)
    await apply('ada')
    expect(emailed()).toEqual(['a@x.com', 'ada@example.com'])
    expect(await askLink()).toBeUndefined()
    expect(await counted()).toBe(limit)
  })
})

describe('sendJobLink', () => {
  const job = { id: 'job-id', title: 'Cook <b>\r\nBcc: x', slug: 'cook' }

  it('sends one email with nothing but the job, the company and the link', async () => {
    expect(await sendJobLink(orgA, job, 'ada@example.com')).toBe(true)
    expect(driver.send).toHaveBeenCalledTimes(1)
    const [message] = driver.send.mock.calls[0]!
    expect(message).toEqual({
      to: 'ada@example.com',
      subject: 'Your link to apply: Cook <b> Bcc: x at a',
      text: `Here is the link to Cook <b>\r\nBcc: x at a. You can apply whenever you are ready, as long as the job is open.

View the job: http://localhost:3000/jobs/a/cook

You receive this because someone entered your address on the page of this job. If that was not you, you can ignore this email.`,
      html: expect.stringContaining('Cook &lt;b&gt;') as unknown,
    })
    expect(message.html).not.toContain('<b>')
    expect(queueEmail).not.toHaveBeenCalled()
  })

  it('links to the careers hostname', async () => {
    getEnv().CAREERS_URL = 'https://jobs.example.com'
    try {
      await sendJobLink(orgA, { ...job, slug: null }, 'ada@example.com')
    } finally {
      getEnv().CAREERS_URL = undefined
    }
    expect(driver.send.mock.calls[0]![0].text).toContain(
      'View the job: https://jobs.example.com/a/job-id\n',
    )
  })

  it('links to the verified domain of the company, and so does the confirmation', async () => {
    getEnv().CUSTOM_DOMAINS_ENABLED = true
    try {
      await getDb().insert(customDomain).values({
        organizationId: orgA.id,
        hostname: 'jobs.a.com',
        code: 'a',
        status: 'verified',
      })
      await sendJobLink(orgA, job, 'ada@example.com')
      await receiveApplication(
        orgA,
        { id: jobId, title: 'Cook', slug: 'cook' },
        { ...input, resume: null },
      )
    } finally {
      getEnv().CUSTOM_DOMAINS_ENABLED = false
    }
    const confirmation = queueEmail.mock.calls
      .map(([, , message]) => message)
      .find(({ to }) => to === input.email)
    for (const message of [driver.send.mock.calls[0]![0], confirmation]) {
      expect(message?.text).toContain('View the job: https://jobs.a.com/cook\n')
    }
  })

  it('logs only the code when the mail server fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    driver.send.mockRejectedValueOnce(
      Object.assign(new Error('550 ada@example.com'), { code: 'EENVELOPE' }),
    )
    expect(await sendJobLink(orgA, job, 'ada@example.com')).toBe(false)
    expect(log.mock.calls).toEqual([['[email] could not send (EENVELOPE)']])
    log.mockRestore()
  })
})

describe('listApplications', () => {
  it('sorts by a column, and shows as many rows as asked for', async () => {
    const add = (fullName: string, from: NewApplication['source']) =>
      applications
        .createApplication(orgA.id, jobId, {
          ...input,
          fullName,
          email: `${fullName}@example.com`,
          source: from,
        })
        .then(({ id }) => id)
    const event = (await listSources(orgA.id)).find(
      (row) => row.name === 'Event',
    )!
    await getDb()
      .update(source)
      .set({ name: 'event' })
      .where(eq(source.id, event.id))
    const bob = await add('bob', event)
    await add('Ada', 'embed')
    await add('Cy', {})
    const [, later] = await jobs.listStages(asOwner(orgA.id), jobId)
    await getDb()
      .update(application)
      .set({ stageId: later!.id })
      .where(eq(application.id, bob))
    const names = async (
      by: ApplicationSort['by'],
      dir: ApplicationSort['dir'],
    ) =>
      (await list(orgA.id, { sort: { by, dir } })).rows.map(
        (row) => row.fullName,
      )

    expect(await names('name', 'asc')).toEqual(['Ada', 'bob', 'Cy'])
    expect(await names('name', 'desc')).toEqual(['Cy', 'bob', 'Ada'])
    // Added by the team, event, Widget.
    expect(await names('source', 'asc')).toEqual(['Cy', 'bob', 'Ada'])
    expect(await names('source', 'desc')).toEqual(['Ada', 'bob', 'Cy'])
    await add('Dee', {})
    await add('Eve', {})
    const sort = { by: 'source', dir: 'asc' } as const
    const paged = []
    for (const page of [1, 2, 3]) {
      paged.push(...(await list(orgA.id, { sort, size: 2, page })).rows)
    }
    const { ids } = await list(orgA.id, { sort, withIds: true })
    expect(paged.map((row) => row.id)).toEqual(ids)
    expect(new Set(ids).size).toBe(5)
    await getDb()
      .delete(candidate)
      .where(inArray(candidate.fullName, ['Dee', 'Eve']))
    expect((await names('stage', 'desc'))[0]).toBe('bob')
    // The same time of applying: the order of the ids.
    expect(await names('applied', 'desc')).toHaveLength(3)

    const shown = await list(orgA.id, {
      size: 2,
      sort: { by: 'name', dir: 'asc' },
    })
    expect(shown).toMatchObject({ total: 3, page: 1, pages: 2 })
    expect(shown.rows.map((row) => row.fullName)).toEqual(['Ada', 'bob'])
  })

  it('gives the ids of all matches, in the order of the pages', async () => {
    const add = (orgId: string, job: string, fullName: string) =>
      applications
        .createApplication(orgId, job, {
          ...input,
          fullName,
          email: `${fullName}@example.com`,
        })
        .then(({ id }) => id)
    const ann = await add(orgA.id, jobId, 'Ann')
    const bea = await add(orgA.id, jobId, 'Bea')
    const cas = await add(orgA.id, jobId, 'Cas')
    // Someone in another job, and someone of another organization.
    await add(orgA.id, await createJob(orgA.id), 'Ann')
    await add(orgB.id, await createJob(orgB.id), 'Ann')

    const second = await list(orgA.id, { withIds: true, size: 2, page: 2 })
    expect(second.ids).toEqual([cas, bea, ann])
    expect(second.rows.map((row) => row.id)).toEqual([ann])
    expect(second.total).toBe(3)
    expect((await list(orgA.id, { withIds: true, q: 'bea' })).ids).toEqual([
      bea,
    ])
    expect((await list(orgB.id, { withIds: true })).ids).toEqual([])
    expect((await list(orgA.id)).ids).toBeUndefined()
  })

  it('counts a person who applied to two jobs once', async () => {
    await applications.createApplication(orgA.id, jobId, input)
    await applications.createApplication(
      orgA.id,
      await createJob(orgA.id),
      input,
    )
    const all = await applications.listApplications(
      asOwner(orgA.id),
      everything,
    )
    expect(all).toMatchObject({ total: 2, people: 1 })
  })
})

describe('the timeline of an application', () => {
  it('has entries and notes of one moment in the order of their ids', async () => {
    const { id } = await applications.createApplication(orgA.id, jobId, input)
    const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
    const rows = [3, 1, 4, 2].map((n) => ({
      id: uuid(n),
      organizationId: orgA.id,
      applicationId: id,
      // The one with the last id is the newest.
      createdAt: new Date(Date.UTC(2020, 0, n === 4 ? 2 : 1)),
    }))
    await getDb()
      .insert(activity)
      .values(rows.map((row) => ({ ...row, type: 'note_added' as const })))
    await getDb()
      .insert(note)
      .values(rows.map((row) => ({ ...row, body: 'x' })))
    const found = (await applications.findApplication(
      asOwner(orgA.id, userA),
      id,
    ))!
    const expected = [4, 1, 2, 3].map(uuid)
    // The first entry is the application itself.
    expect(found.timeline.slice(1).map((row) => row.id)).toEqual(expected)
    expect(found.notes.map((row) => row.id)).toEqual(expected)
  })
})

describe('the emails that a page loads', () => {
  const viewer = () => asOwner(orgA.id, userA)
  /** Adds emails from the candidate, the first one first. */
  const receive = (applicationId: string, subjects: string[], at: Date) =>
    getDb()
      .insert(emailMessage)
      .values(
        subjects.map((subject) => ({
          organizationId: orgA.id,
          applicationId,
          direction: 'in' as const,
          status: 'sent' as const,
          to: '',
          subject,
          body: 'x',
          createdAt: at,
        })),
      )
  const numbers = (count: number, name: string) =>
    Array.from({ length: count }, (_, index) => `${name} ${index}`)
  const day = (n: number) => new Date(Date.UTC(2026, 0, n))
  const ids = (rows: { id: string }[]) => rows.map(({ id }) => id)

  it('are the newest 20, then those before them, each once', async () => {
    const { id } = await applications.createApplication(orgA.id, jobId, input)
    // Many have the same time.
    await receive(id, numbers(30, 'old'), day(1))
    await receive(id, numbers(30, 'new'), day(2))
    const all = (await applications.findApplication(viewer(), id, [], 'all'))!
    expect(all.emails).toHaveLength(60)
    const first = (await applications.findApplication(viewer(), id))!
    expect(ids(first.emails)).toEqual(ids(all.emails).slice(0, 20))
    expect(first.mailbox).toEqual({
      total: 60,
      unread: 60,
      limitReachedAt: null,
    })
    const loaded = [...first.emails]
    for (const count of [40, 60, 60]) {
      loaded.push(
        ...(await applications.listOlderEmails(
          viewer(),
          id,
          loaded.at(-1)!.id,
        )),
      )
      expect(ids(loaded)).toEqual(ids(all.emails).slice(0, count))
    }
  })

  it('stay when a page loads them again, and newer ones join them', async () => {
    const { id } = await applications.createApplication(orgA.id, jobId, input)
    await receive(id, numbers(50, 'old'), day(1))
    const all = (await applications.findApplication(viewer(), id, [], 'all'))!
    await receive(id, numbers(3, 'new'), day(2))
    for (const count of [5, 20, 40]) {
      const again = (await applications.findApplication(viewer(), id, [
        all.emails[count - 1]!.id,
      ]))!
      expect(again.emails).toHaveLength(Math.max(20, count + 3))
      expect(ids(again.emails).slice(3)).toEqual(
        ids(all.emails).slice(0, Math.max(17, count)),
      )
    }
  })

  it('are all that are scheduled, and those do not use up the 20', async () => {
    const { id } = await applications.createApplication(orgA.id, jobId, input)
    await receive(id, numbers(25, 'in'), day(3))
    const scheduled = await getDb()
      .insert(emailMessage)
      .values(
        [2, 1].map((hours) => ({
          organizationId: orgA.id,
          applicationId: id,
          toCandidate: true,
          status: 'scheduled' as const,
          to: 'ada@example.com',
          subject: `in ${hours} hours`,
          body: 'x',
          scheduledFor: new Date(Date.now() + hours * 3_600_000),
          createdAt: day(1),
        })),
      )
      .returning()
    const first = (await applications.findApplication(viewer(), id))!
    expect(first.emails).toHaveLength(22)
    expect(ids(first.emails).slice(0, 2)).toEqual(ids(scheduled))
    expect(first.mailbox.total).toBe(27)
    const older = await applications.listOlderEmails(
      viewer(),
      id,
      first.emails.at(-1)!.id,
    )
    expect(older).toHaveLength(5)
    // Canceled, it is older than all others. It stays, without a gap.
    await getDb()
      .update(emailMessage)
      .set({ status: 'canceled' })
      .where(eq(emailMessage.id, scheduled[0]!.id))
    const again = (await applications.findApplication(viewer(), id, [
      ...ids(scheduled),
      first.emails.at(-1)!.id,
    ]))!
    expect(again.emails).toHaveLength(27)
    expect(again.emails.at(-1)!.id).toBe(scheduled[0]!.id)
  })

  it('are 20 of each application on the page of a candidate', async () => {
    const { id } = await applications.createApplication(orgA.id, jobId, input)
    const other = await applications.createApplication(
      orgA.id,
      await createJob(orgA.id),
      input,
    )
    await receive(id, numbers(60, 'a'), day(1))
    await receive(other.id, numbers(30, 'b'), day(2))
    const { candidate: person } = (await applications.findApplication(
      viewer(),
      id,
    ))!
    const count = async (known?: string[]) => {
      const { emails, mailboxes } = await applications.listCandidateEmails(
        viewer(),
        person.id,
        known,
      )
      return [id, other.id].map((key) => [
        emails.filter((row) => row.applicationId === key).length,
        mailboxes[key]!.total,
      ])
    }
    expect(await count()).toEqual([
      [20, 60],
      [20, 30],
    ])
    const older = await applications.listOlderEmails(
      viewer(),
      id,
      (await applications.findApplication(viewer(), id))!.emails.at(-1)!.id,
    )
    expect(await count([older.at(-1)!.id])).toEqual([
      [40, 60],
      [20, 30],
    ])
  })
})
