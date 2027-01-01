import { eq, sql } from 'drizzle-orm'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { roleRefused } from '#/lib/jobs.ts'
import type { JobRole } from '#/lib/jobs.ts'
import * as applications from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import { deleteOrganization, removeSampleData } from '#/server/db/deletion.ts'
import * as feedback from '#/server/db/feedback.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import { createSampleJob } from '#/server/db/sample-job.ts'
import {
  applicationTable as application,
  candidateTable as candidate,
  job,
  jobMember,
  member,
  organization,
  user,
} from '#/server/db/schema.ts'
import { listRecentlyViewed, search } from '#/server/db/search.ts'
import { listTags, tagCandidates, untagCandidate } from '#/server/db/tags.ts'
import {
  addPersonToPool,
  addToPool,
  listTalentPool,
  removeFromPool,
} from '#/server/db/talent-pool.ts'
import { deleteForGood } from '../../../test/deletion.ts'
import { createQueueTables } from '../../../test/queue.ts'

// Ada owns the company. Mia, a member, is on job Cook with the role of each test.
let orgA: string
let orgB: string
let ada: Viewer
let mia: Viewer
let spy: Viewer
let cook: string
let waiter: string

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

const putOn = (jobId: string, role: JobRole) =>
  getDb()
    .insert(jobMember)
    .values({ organizationId: orgA, jobId, userId: mia.userId, role })

const details = (name: string) => ({
  fullName: name,
  email: `${name.toLowerCase()}@example.com`,
  phone: null,
  location: null,
  linkedinUrl: null,
  websiteUrl: null,
})

/** Returns the ids of the application and the person. */
async function apply(name: string, jobId = cook, email?: string) {
  const { id } = await applications.createApplication(orgA, jobId, {
    fullName: name,
    email: email ?? `${name.toLowerCase()}@example.com`,
    phone: null,
    linkedinUrl: null,
    coverLetter: null,
    source: {},
    consentGivenAt: null,
    resume: null,
    answers: [],
  })
  const found = await applications.findApplication(ada, id)
  return { id, candidateId: found!.candidate.id }
}

const namesFor = async (viewer: Viewer, filter = {}) =>
  (await listTalentPool(viewer, filter))?.rows.map((row) => row.fullName)
const stored = async (id: string) =>
  (await getDb().select().from(candidate).where(eq(candidate.id, id)))[0]
const people = () => getDb().$count(candidate)
const inPool = 'This person is already in the talent pool.'

beforeAll(createQueueTables)
beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  orgA = await createOrg('a')
  orgB = await createOrg('b')
  ada = await join(orgA, 'ada', 'owner')
  mia = await join(orgA, 'mia', 'member')
  spy = await join(orgB, 'spy', 'owner')
  cook = await jobs.createJob(ada, { ...newJob, title: 'Cook' })
  waiter = await jobs.createJob(ada, { ...newJob, title: 'Waiter' })
})

describe('who sees it', () => {
  it('is everyone who works with candidates on a job, whatever its status', async () => {
    const { candidateId } = await apply('Grace', waiter)
    await addToPool(ada, [candidateId])
    expect(await namesFor(ada)).toEqual(['Grace'])
    const bea = await join(orgA, 'bea', 'admin')
    expect(await namesFor(bea)).toEqual(['Grace'])

    const roles: [JobRole, boolean][] = [
      ['lead', true],
      ['full_access', true],
      ['can_hire', true],
      ['can_review', false],
      ['can_create', false],
    ]
    await getDb().update(job).set({ status: 'closed' }).where(eq(job.id, cook))
    for (const [role, sees] of roles) {
      // A job has one lead.
      await getDb().delete(jobMember).where(eq(jobMember.jobId, cook))
      await putOn(cook, role)
      expect(await namesFor(mia), role).toEqual(sees ? ['Grace'] : undefined)
      const page = await applications.findCandidate(mia, candidateId)
      expect(Boolean(page), role).toBe(sees)
    }
  })

  it('is refused to others, who are told nothing of it', async () => {
    // Mia sees Grace because of the job, and not that she is in the pool.
    await putOn(cook, 'can_review')
    const { id, candidateId } = await apply('Grace')
    const alone = await addPersonToPool(ada, details('Alone'))
    await addToPool(ada, [candidateId])
    const refusals = async () => {
      expect(await listTalentPool(mia)).toBeNull()
      await expect(addPersonToPool(mia, details('New'))).rejects.toThrow(
        roleRefused,
      )
      for (const person of [candidateId, alone.id]) {
        await expect(addToPool(mia, [person])).rejects.toThrow()
        await expect(removeFromPool(mia, person)).rejects.toThrow()
      }
      expect(await applications.findCandidate(mia, alone.id)).toBeUndefined()
      expect((await search(mia, 'Alone')).candidates.rows).toEqual([])
    }
    await refusals()
    expect(await applications.findCandidate(mia, candidateId)).toMatchObject({
      pool: null,
      canTag: false,
    })
    expect(await applications.findApplication(mia, id)).toMatchObject({
      pool: null,
      canTag: false,
    })
    const { rows } = await applications.listApplications(mia, {
      q: '',
      page: 1,
    })
    expect(rows).toHaveLength(1)
    expect(Object.keys(rows[0]!).join().toLowerCase()).not.toContain('pool')

    await getDb().delete(jobMember).where(eq(jobMember.userId, mia.userId))
    await refusals()
    expect(await people()).toBe(2)
    expect(await namesFor(ada)).toEqual(['Grace', 'Alone'])
  })

  it('is never another company', async () => {
    const { candidateId } = await apply('Grace')
    const { candidateId: other } = await apply('Henk')
    const theirs = await addPersonToPool(spy, details('Theirs'))
    await addToPool(ada, [candidateId])

    expect(await namesFor(spy)).toEqual(['Theirs'])
    expect(await applications.findCandidate(spy, candidateId)).toBeUndefined()
    expect((await search(spy, 'grace')).candidates.rows).toEqual([])
    await expect(removeFromPool(spy, candidateId)).rejects.toThrow()
    await expect(addToPool(spy, [other])).rejects.toThrow()
    await expect(addToPool(ada, [other, theirs.id])).rejects.toThrow()
    expect(await namesFor(ada)).toEqual(['Grace'])
    expect((await stored(theirs.id))?.pooledBy).toBe(spy.userId)
  })
})

describe('someone seen only through the pool', () => {
  it('is a person without anything of an application, until they are removed', async () => {
    await putOn(cook, 'can_hire')
    const { id, candidateId } = await apply('Grace', waiter)
    await feedback.addNote(ada, id, 'Secret note')
    await addToPool(ada, [candidateId])

    const page = await applications.findCandidate(mia, candidateId)
    expect(page).toMatchObject({
      fullName: 'Grace',
      applications: [],
      canWork: false,
      canTag: true,
      canEdit: false,
      pool: { addedBy: 'ada', canRemove: true },
    })
    const sent = JSON.stringify([page, await listTalentPool(mia)])
    for (const secret of ['Waiter', 'Applied', 'Secret', id, waiter]) {
      expect(sent).not.toContain(secret)
    }
    expect(await applications.findApplication(mia, id)).toBeUndefined()

    // Removing works without seeing any of their applications.
    expect(await removeFromPool(mia, candidateId)).toEqual({ isVisible: false })
    expect(await applications.findCandidate(mia, candidateId)).toBeUndefined()
    expect(await stored(candidateId)).toMatchObject({
      pooledAt: null,
      pooledBy: null,
    })
    expect(await applications.findApplication(ada, id)).toMatchObject({
      status: 'active',
      pool: null,
    })
  })

  it('can get tags, but no other details, and nobody else of that job', async () => {
    await putOn(cook, 'can_hire')
    const { candidateId } = await apply('Grace', waiter)
    const { candidateId: other } = await apply('Henk', waiter)
    await addToPool(ada, [candidateId])

    const tag = await tagCandidates(mia, [candidateId], { name: 'Dutch' })
    expect((await listTalentPool(mia, { tag: tag.id }))?.rows).toMatchObject([
      { fullName: 'Grace', tags: [{ name: 'Dutch' }] },
    ])
    expect(await listTags(mia)).toMatchObject([{ name: 'Dutch', inUse: 1 }])
    await untagCandidate(mia, candidateId, tag.id)
    expect((await listTalentPool(mia, { tag: tag.id }))?.total).toBe(0)

    await expect(
      applications.updateCandidate(mia, candidateId, details('Changed')),
    ).rejects.toThrow()
    await expect(addToPool(mia, [other])).rejects.toThrow()
    await expect(addToPool(mia, [candidateId, other])).rejects.toThrow()
    await expect(
      tagCandidates(mia, [other], { name: 'Dutch' }),
    ).rejects.toThrow()
    expect(await namesFor(ada)).toEqual(['Grace'])
    expect((await stored(candidateId))?.fullName).toBe('Grace')
  })

  it('can be edited when they never applied', async () => {
    await putOn(cook, 'can_hire')
    const { id } = await addPersonToPool(ada, details('Alone'))
    expect(await applications.findCandidate(mia, id)).toMatchObject({
      canEdit: true,
      canTag: true,
      applications: [],
      pool: { canRemove: false, hasAnyApplication: false },
    })
    await applications.updateCandidate(mia, id, details('Alona'))
    await tagCandidates(mia, [id], { name: 'Dutch' })
    expect(await namesFor(ada)).toEqual(['Alona'])

    await getDb().update(jobMember).set({ role: 'can_review' })
    expect(await applications.findCandidate(mia, id)).toBeUndefined()
    await expect(
      applications.updateCandidate(mia, id, details('Alone')),
    ).rejects.toThrow()
  })
})

describe('adding', () => {
  it('several people keeps who added those in it, and is all or nothing', async () => {
    await putOn(cook, 'can_hire')
    const ids: string[] = []
    for (const name of ['Grace', 'Henk', 'Ina']) {
      ids.push((await apply(name)).candidateId)
    }
    expect(await addToPool(ada, ids.slice(0, 2))).toBe(2)
    const before = await stored(ids[0]!)
    const { candidateId: hidden } = await apply('Jan', waiter)
    await expect(addToPool(mia, [ids[2]!, hidden])).rejects.toThrow()
    expect((await listTalentPool(ada))?.total).toBe(2)

    expect(await addToPool(mia, ids)).toBe(1)
    expect((await listTalentPool(ada))?.rows).toMatchObject([
      { fullName: 'Ina', addedBy: 'mia' },
      { addedBy: 'ada' },
      { addedBy: 'ada' },
    ])
    expect((await stored(ids[0]!))?.pooledAt).toEqual(before?.pooledAt)
  })

  it('works for every status, and leaves the application as it was', async () => {
    const { id, candidateId } = await apply('Grace')
    await applications.changeApplications(ada, [id], { action: 'reject' })
    const before = await applications.findApplication(ada, id)
    await addToPool(ada, [candidateId])
    expect(await applications.findApplication(ada, id)).toEqual({
      ...before,
      candidate: { ...before!.candidate, updatedAt: expect.any(Date) },
      pool: {
        addedAt: expect.any(Date),
        addedBy: 'ada',
        canRemove: true,
        hasAnyApplication: true,
      },
    })
  })

  it('by email makes no second person, and follows the rules for details', async () => {
    await putOn(cook, 'can_hire')
    const grace = await apply('Grace')
    const henk = await apply('Henk', waiter)
    const count = await people()

    // Mia works on all jobs of Grace, and not on that of Henk.
    expect(
      await addPersonToPool(mia, {
        ...details('Grace Hopper'),
        email: 'GRACE@Example.com',
      }),
    ).toEqual({ id: grace.candidateId, keptDetails: false })
    expect(
      await addPersonToPool(mia, {
        ...details('Someone'),
        email: 'henk@example.com',
      }),
    ).toEqual({ id: henk.candidateId, keptDetails: true })
    expect(await namesFor(ada)).toEqual(['Henk', 'Grace Hopper'])
    expect(await people()).toBe(count)

    const before = await stored(grace.candidateId)
    await expect(
      addPersonToPool(ada, { ...details('Changed'), email: before!.email }),
    ).rejects.toThrow(inPool)
    expect(await stored(grace.candidateId)).toEqual(before)
  })

  it('the same new person twice at once leaves one', async () => {
    const results = await Promise.allSettled([
      addPersonToPool(ada, details('Twin')),
      addPersonToPool(ada, details('Twin')),
    ])
    expect(results.map(({ status }) => status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ])
    expect(await namesFor(ada)).toEqual(['Twin'])
    expect(await people()).toBe(1)
  })

  it('someone who then applies keeps them in it, as one person', async () => {
    const { id } = await addPersonToPool(ada, details('Grace'))
    const before = await stored(id)
    const applied = await apply('Grace', cook, 'Grace@example.com')
    expect(applied.candidateId).toBe(id)
    expect(await people()).toBe(1)
    expect(await stored(id)).toMatchObject({
      pooledAt: before!.pooledAt,
      pooledBy: ada.userId,
    })
    // Now they can be removed too.
    expect(await removeFromPool(ada, id)).toEqual({ isVisible: true })
  })
})

it('lists the newest first, so many at a time, by name, email and tag', async () => {
  for (const name of ['Grace', 'Henk', 'Ina']) {
    await addPersonToPool(ada, details(name))
  }
  expect(await listTalentPool(ada, { size: 2 })).toMatchObject({
    total: 3,
    rows: [{ fullName: 'Ina' }, { fullName: 'Henk' }],
  })
  expect(await namesFor(ada, { q: 'HEN' })).toEqual(['Henk'])
  expect(await namesFor(ada, { q: 'grace@' })).toEqual(['Grace'])
  expect(await namesFor(ada, { q: '%' })).toEqual([])
})

it('nobody is removed who has no application', async () => {
  const { id } = await addPersonToPool(ada, details('Alone'))
  await expect(removeFromPool(ada, id)).rejects.toThrow(
    'They have no application',
  )
  expect(await namesFor(ada)).toEqual(['Alone'])
  await deleteForGood(orgA, ada.userId, id)
  expect(await people()).toBe(0)
})

it('stays when the account of who added them is gone', async () => {
  const bea = await join(orgA, 'bea', 'admin')
  const { id } = await addPersonToPool(bea, details('Grace'))
  await getDb().delete(user).where(eq(user.id, bea.userId))
  expect((await listTalentPool(ada))?.rows).toMatchObject([
    { fullName: 'Grace', addedBy: null, addedAt: expect.any(Date) },
  ])
  expect(await applications.findCandidate(ada, id)).toMatchObject({
    pool: { addedBy: null },
  })
})

it('the sample job and the company leave nothing of it', async () => {
  await createSampleJob(orgA, ada.userId)
  const samples = await getDb().select().from(candidate)
  await addToPool(
    ada,
    samples.map(({ id }) => id),
  )
  expect((await listTalentPool(ada))?.total).toBe(samples.length)
  // A real person with the email of a sample one.
  await removeFromPool(ada, samples[0]!.id)
  await addPersonToPool(ada, {
    ...details('Real Rita'),
    email: samples[0]!.email,
  })
  // Only the sample job has an application of her.
  expect(await applications.findCandidate(ada, samples[0]!.id)).toMatchObject({
    pool: { canRemove: false, hasAnyApplication: true },
  })
  await expect(removeFromPool(ada, samples[0]!.id)).rejects.toThrow()
  await removeSampleData(orgA)
  expect(await namesFor(ada)).toEqual(['Real Rita'])
  expect(await getDb().$count(application)).toBe(0)

  await addPersonToPool(spy, details('Theirs'))
  await deleteOrganization(orgA, 'a')
  expect(
    await getDb().select({ name: candidate.fullName }).from(candidate),
  ).toEqual([{ name: 'Theirs' }])
})

it('is searched by who sees it, with each person once', async () => {
  await putOn(cook, 'can_hire')
  const both = await apply('Sam Both')
  await apply('Sam Both', waiter)
  const hidden = await apply('Sam Hidden', waiter)
  await addToPool(ada, [both.candidateId, hidden.candidateId])
  const alone = await addPersonToPool(ada, details('Samuel'))

  const found = async (viewer: Viewer) =>
    (await search(viewer, 'sam')).candidates.rows.map((row) => [
      row.id,
      row.jobTitle,
    ])
  expect(new Set(await found(mia))).toEqual(
    new Set([
      [both.id, 'Cook'],
      [hidden.candidateId, null],
      [alone.id, null],
    ]),
  )
  expect(await found(ada)).toHaveLength(3)
  expect(await found(ada)).toContainEqual([hidden.id, 'Waiter'])

  const pages = [{ page: 'candidates' as const, id: hidden.candidateId }]
  expect(await listRecentlyViewed(mia, pages)).toHaveLength(1)
  await getDb()
    .update(jobMember)
    .set({ role: 'can_review' })
    .where(eq(jobMember.userId, mia.userId))
  expect(await found(mia)).toEqual([[both.id, 'Cook']])
  expect(await listRecentlyViewed(mia, pages)).toEqual([])
})

it('waits for whoever deletes the person', async () => {
  const { candidateId } = await apply('Grace')
  let adding: Promise<unknown> | undefined
  await getDb().transaction(async (tx) => {
    await tx.delete(application).where(eq(application.candidateId, candidateId))
    await tx.delete(candidate).where(eq(candidate.id, candidateId))
    adding = addToPool(ada, [candidateId]).catch((error: unknown) => error)
    await tx.execute(sql`select pg_sleep(0.3)`)
  })
  expect(await adding).toBeInstanceOf(Error)
  expect(await listTalentPool(ada)).toMatchObject({ total: 0 })
})
