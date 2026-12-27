import { eq, inArray } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import type { ApplicationSort } from '#/lib/application-sort.ts'
import { receiveApplication } from '#/server/applications.ts'
import * as applications from '#/server/db/applications.ts'
import type { NewApplication } from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import { saveNotificationSetting } from '#/server/db/emails.ts'
import * as jobs from '#/server/db/jobs.ts'
import { allowApplication } from '#/server/db/rate-limit.ts'
import {
  activity,
  application,
  applicationAnswer,
  applicationAttempt,
  candidate,
  file,
  member,
  organization,
  source,
  user,
} from '#/server/db/schema.ts'
import { listSources } from '#/server/db/sources.ts'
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

const everything = { q: '', stage: '', status: '', page: 1 } as const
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
    })
    await applications.createApplication(orgA.id, await createJob(orgA.id), {
      ...input,
      fullName: 'Someone else',
      phone: '222',
      linkedinUrl: 'https://linkedin.com/in/ada',
    })
    expect(await getDb().select().from(candidate)).toMatchObject([
      {
        fullName: 'Ada',
        phone: '111',
        linkedinUrl: 'https://linkedin.com/in/ada',
      },
    ])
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
  ).rejects.toThrow('does not exist')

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
    await saveNotificationSetting(orgA.id, userA, 'off')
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
