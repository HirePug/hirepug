import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import type { JobRole, JobStatus } from '#/lib/jobs.ts'
import { getDb } from '#/server/db/client.ts'
import { addDepartment } from '#/server/db/departments.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import { addLocation } from '#/server/db/locations.ts'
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

let orgId: string
let owner: Viewer
let mia: Viewer
/** Owns another company. */
let stranger: Viewer

async function join(
  name: string,
  organizationId: string,
  role: 'owner' | 'member',
) {
  const [person] = await getDb()
    .insert(user)
    .values({ name, email: `${name}@x.com` })
    .returning()
  const userId = person!.id
  await getDb().insert(member).values({ organizationId, userId, role })
  return { orgId: organizationId, userId, role }
}

async function createOrg(slug: string) {
  const [row] = await getDb()
    .insert(organization)
    .values({ name: slug, slug })
    .returning()
  return row!.id
}

const addJob = (
  title: string,
  details: { departmentId?: string; locationId?: string } = {},
  viewer = owner,
) => jobs.createJob(viewer, { ...newJob, ...details, title })

const setStatus = (jobId: string, status: JobStatus) =>
  getDb().update(job).set({ status }).where(eq(job.id, jobId))

const addMia = (jobId: string, role: JobRole) =>
  getDb()
    .insert(jobMember)
    .values({ organizationId: orgId, jobId, userId: mia.userId, role })

async function addPerson(fullName: string, email = `${crypto.randomUUID()}@x`) {
  const [person] = await getDb()
    .insert(candidate)
    .values({ organizationId: orgId, fullName, email })
    .returning()
  return person!.id
}

/** `day` is the day in January on which they applied. */
async function apply(candidateId: string, jobId: string, day = 1) {
  const [applied] = await jobs.listStages(owner, jobId)
  const [row] = await getDb()
    .insert(application)
    .values({
      organizationId: orgId,
      jobId,
      candidateId,
      stageId: applied!.id,
      origin: 'applied',
      appliedAt: new Date(Date.UTC(2026, 0, day)),
    })
    .returning()
  return row!.id
}

const peopleFor = async (viewer: Viewer, q: string) =>
  (await search(viewer, q)).candidates.rows.map((row) => row.fullName)
const jobsFor = async (viewer: Viewer, q: string) =>
  (await search(viewer, q)).jobs.rows.map((row) => row.title)

beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  orgId = await createOrg('org-a')
  owner = await join('owner', orgId, 'owner')
  mia = await join('mia', orgId, 'member')
  stranger = await join('stranger', await createOrg('org-b'), 'owner')
})

describe('search', () => {
  it('finds nothing of a job that a member is not on', async () => {
    const departmentId = await addDepartment(orgId, { name: 'Kitchen' })
    const locationId = await addLocation(orgId, { name: 'Utrecht' })
    const cook = await addJob('Cook', { departmentId, locationId })
    const waiter = await addJob('Waiter')
    await addMia(waiter, 'can_review')
    await apply(await addPerson('Hidden Hal', 'hal@example.com'), cook)
    const ada = await addPerson('Ada Both', 'ada@example.com')
    const visible = await apply(ada, waiter, 1)
    const newer = await apply(ada, cook, 2)

    for (const q of ['Hidden', 'hal@example', 'Cook', 'Kitchen', 'Utrecht']) {
      const found = await search(mia, q)
      expect(found.candidates.rows, q).toEqual([])
      expect(found.jobs.rows, q).toEqual([])
      const all = await search(owner, q)
      expect(all.candidates.rows.length + all.jobs.rows.length, q).toBe(1)
    }
    expect((await search(mia, 'ada')).candidates).toEqual({
      rows: [
        {
          id: visible,
          fullName: 'Ada Both',
          email: 'ada@example.com',
          jobTitle: 'Waiter',
        },
      ],
      more: false,
    })
    // One result for the owner too, with the newest.
    expect((await search(owner, 'ada')).candidates.rows).toMatchObject([
      { id: newer, jobTitle: 'Cook' },
    ])
  })

  it('finds the job but none of its candidates with "Can create"', async () => {
    const cook = await addJob('Cook')
    await addMia(cook, 'can_create')
    await apply(await addPerson('Cook Carl'), cook)
    const found = await search(mia, 'cook')
    expect(found.jobs.rows).toMatchObject([{ id: cook }])
    expect(found.candidates.rows).toEqual([])
  })

  it('finds nothing of another organization', async () => {
    const cook = await addJob('Cook')
    await apply(await addPerson('Carl Cook'), cook)
    expect(await search(stranger, 'cook')).toEqual({
      candidates: { rows: [], more: false },
      jobs: { rows: [], more: false },
    })
  })

  it('puts names with a word that starts with the text first, then the newest', async () => {
    const cook = await addJob('Cook')
    await apply(await addPerson('Joanna Old'), cook, 1)
    await apply(await addPerson('Hanna New'), cook, 9)
    await apply(await addPerson('Someone', 'anna@example.com'), cook, 8)
    await apply(await addPerson('Bo Annals'), cook, 3)
    await apply(await addPerson('anna Small'), cook, 2)
    expect(await peopleFor(owner, 'ANNA')).toEqual([
      'Bo Annals',
      'anna Small',
      'Hanna New',
      'Someone',
      'Joanna Old',
    ])
  })

  it('says that more match from the sixth on', async () => {
    const add = async (n: number) =>
      apply(await addPerson(`Cook ${n}`), await addJob(`Cook ${n}`), n)
    for (const n of [1, 2, 3, 4, 5]) await add(n)
    const five = await search(owner, 'cook')
    expect([five.candidates.more, five.jobs.more]).toEqual([false, false])
    await add(6)
    const six = await search(owner, 'cook')
    expect([six.candidates.more, six.jobs.more]).toEqual([true, true])
    const newest = ['Cook 6', 'Cook 5', 'Cook 4', 'Cook 3', 'Cook 2']
    expect(await peopleFor(owner, 'cook')).toEqual(newest)
    expect(await jobsFor(owner, 'cook')).toEqual(newest)
  })

  it('finds jobs of every status, the open ones first', async () => {
    const statuses = ['open', 'draft', 'closed', 'archived'] as const
    const locationId = await addLocation(orgId, { name: 'Utrecht' })
    for (const status of statuses) {
      await setStatus(await addJob(`Cook ${status}`, { locationId }), status)
    }
    // Every word, wherever it is.
    expect((await search(owner, 'utr  cook')).jobs.rows).toMatchObject(
      ['open', 'archived', 'closed', 'draft'].map((status) => ({
        title: `Cook ${status}`,
        location: 'Utrecht',
        status,
      })),
    )
  })

  it('searches %, _ and \\ as they are', async () => {
    const plain = await addJob('Plain')
    await apply(await addPerson('Plain Pat'), plain)
    for (const sign of ['%', '_', '\\']) {
      expect(await peopleFor(owner, sign), sign).toEqual([])
      expect(await jobsFor(owner, sign), sign).toEqual([])
      await apply(await addPerson(`Odd ${sign}`), await addJob(`Odd${sign}`))
      expect(await peopleFor(owner, sign), sign).toEqual([`Odd ${sign}`])
      expect(await jobsFor(owner, sign), sign).toEqual([`Odd${sign}`])
    }
  })
})

describe('listRecentlyViewed', () => {
  it('has each person and job once, with the page viewed last', async () => {
    const cook = await addJob('Cook')
    const waiter = await addJob('Waiter')
    const ada = await addPerson('Ada')
    const first = await apply(ada, cook)
    const second = await apply(ada, waiter)
    const bo = await addPerson('Bo')
    await apply(bo, cook)
    expect(
      await listRecentlyViewed(owner, [
        { page: 'stages', id: cook },
        { page: 'applications', id: second },
        { page: 'candidates', id: ada },
        { page: 'applications', id: first },
        { page: 'candidates', id: bo },
        { page: 'details', id: cook },
      ]),
    ).toEqual([
      { page: 'stages', id: cook, title: 'Cook', status: 'draft' },
      {
        page: 'applications',
        id: second,
        candidateId: ada,
        name: 'Ada',
        jobTitle: 'Waiter',
      },
      { page: 'candidates', id: bo, name: 'Bo' },
    ])
  })

  it('leaves out what is gone, and fills up to five', async () => {
    const ids: string[] = []
    for (const n of [1, 2, 3, 4, 5, 6, 7]) ids.push(await addJob(`Job ${n}`))
    const viewed = ids.map((id) => ({ page: 'form' as const, id }))
    await getDb().delete(job).where(eq(job.id, ids[0]!))
    expect(await listRecentlyViewed(owner, viewed)).toMatchObject(
      [2, 3, 4, 5, 6].map((n) => ({ title: `Job ${n}` })),
    )
  })

  it('shows nobody what they may not see', async () => {
    const cook = await addJob('Cook')
    const waiter = await addJob('Waiter')
    const hal = await addPerson('Hal')
    const viewed = [
      { page: 'applications' as const, id: await apply(hal, cook) },
      { page: 'candidates' as const, id: hal },
      { page: 'details' as const, id: cook },
    ]
    // Hal is there once, with the first of his two pages.
    expect(await listRecentlyViewed(owner, viewed)).toHaveLength(2)
    expect(await listRecentlyViewed(stranger, viewed)).toEqual([])
    await addMia(waiter, 'full_access')
    expect(await listRecentlyViewed(mia, viewed)).toEqual([])
    await addMia(cook, 'can_create')
    expect(await listRecentlyViewed(mia, viewed)).toMatchObject([
      { title: 'Cook' },
    ])
  })

  it('takes ids that are no ids', async () => {
    expect(
      await listRecentlyViewed(owner, [
        { page: 'applications', id: "'; drop" },
        { page: 'candidates', id: '' },
        { page: 'details', id: '1' },
      ]),
    ).toEqual([])
  })
})
