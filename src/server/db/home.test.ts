import { beforeEach, describe, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import type { ApplicationStatus } from '#/lib/application.ts'
import { getDb } from '#/server/db/client.ts'
import { addDepartment } from '#/server/db/departments.ts'
import { getJobsOverview } from '#/server/db/home.ts'
import * as jobs from '#/server/db/jobs.ts'
import { addLocation } from '#/server/db/locations.ts'
import {
  application,
  candidate,
  organization,
  user,
} from '#/server/db/schema.ts'
import { asOwner, joinAsOwner } from '../../../test/viewer.ts'

let userId: string
let orgA: string
let orgB: string

async function createOrg(slug: string) {
  const [row] = await getDb()
    .insert(organization)
    .values({ name: slug, slug })
    .returning()
  return row!.id
}

/** A job with people in stages: `at` is each one's stage position. */
async function jobWith(
  orgId: string,
  details: { title: string; departmentId?: string; locationId?: string },
  people: { at: number; status?: ApplicationStatus }[],
  open = true,
) {
  const jobId = await jobs.createJob(asOwner(orgId, userId), {
    ...newJob,
    ...details,
    description: '<p>Work</p>',
  })
  if (open) await jobs.changeJobStatus(asOwner(orgId), jobId, 'publish')
  const stages = await jobs.listStages(asOwner(orgId), jobId)
  for (const { at, status = 'active' } of people) {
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
      stageId: stages[at]!.id,
      candidateId: person!.id,
      origin: 'sourced',
      status,
    })
  }
  return jobId
}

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

describe('listJobs', () => {
  it('counts the people in each kind of stage', async () => {
    // Default stages: Applied, Screening, Interview, Offer, Hired.
    await jobWith(orgA, { title: 'Cook' }, [
      { at: 0 },
      { at: 0 },
      { at: 0, status: 'rejected' },
      { at: 1 },
      { at: 2 },
      { at: 2, status: 'withdrawn' },
      { at: 3 },
      { at: 4, status: 'hired' },
    ])
    expect(
      await jobs.listJobs(asOwner(orgA), { status: 'open', q: '' }),
    ).toMatchObject([
      { title: 'Cook', applied: 2, inProgress: 2, offer: 1, applicants: 8 },
    ])
  })

  it('finds every word in the title, department or location', async () => {
    const kitchen = await addDepartment(orgA, { name: 'Kitchen' })
    const floor = await addDepartment(orgA, { name: 'Floor' })
    const berlin = await addLocation(orgA, { name: 'Berlin' })
    const lisbon = await addLocation(orgA, { name: 'Lisbon' })
    await jobWith(
      orgA,
      { title: 'Cook', departmentId: kitchen, locationId: berlin },
      [],
    )
    await jobWith(
      orgA,
      { title: 'Waiter', departmentId: floor, locationId: lisbon },
      [],
    )
    const titles = async (q: string, department?: string) =>
      (
        await jobs.listJobs(asOwner(orgA), { status: 'open', q, department })
      ).map((row) => row.title)
    expect(await titles('berlin')).toEqual(['Cook'])
    expect(await titles('kitchen  cook')).toEqual(['Cook'])
    expect(await titles('cook berl KITCHEN')).toEqual(['Cook'])
    expect(await titles('cook lisbon')).toEqual([])
    expect(await titles('', 'Floor')).toEqual(['Waiter'])
    expect(await titles('cook', 'Floor')).toEqual([])
    expect(await titles('')).toHaveLength(2)
  })
})

describe('getJobsOverview', () => {
  it('counts who waits for a first look in open jobs only', async () => {
    const kitchen = await addDepartment(orgA, { name: 'Kitchen' })
    const floor = await addDepartment(orgA, { name: 'Floor' })
    await addDepartment(orgA, { name: 'Nobody has this' })
    await jobWith(orgA, { title: 'Cook', departmentId: kitchen }, [
      { at: 0 },
      { at: 0 },
      { at: 0, status: 'rejected' },
      { at: 1 },
    ])
    await jobWith(orgA, { title: 'Baker', departmentId: kitchen }, [
      { at: 0 },
      { at: 0 },
    ])
    await jobWith(orgA, { title: 'Waiter', departmentId: floor }, [
      { at: 0 },
      { at: 0 },
      { at: 0 },
    ])
    await jobWith(orgA, { title: 'Host' }, [{ at: 0 }], false)
    await jobWith(orgB, { title: 'Other' }, [{ at: 0 }])

    expect(await getJobsOverview(asOwner(orgA))).toEqual({
      jobs: 4,
      openJobs: 3,
      departments: ['Kitchen', 'Floor'],
      waiting: 7,
      jobsWaiting: 3,
      mostWaiting: { title: 'Waiter', count: 3 },
    })
  })

  it('says when nobody is waiting or there are no jobs', async () => {
    await jobWith(orgA, { title: 'Cook' }, [{ at: 1 }])
    expect(await getJobsOverview(asOwner(orgA))).toMatchObject({
      jobs: 1,
      openJobs: 1,
      waiting: 0,
      jobsWaiting: 0,
      mostWaiting: null,
    })
    expect(await getJobsOverview(asOwner(orgB))).toMatchObject({
      jobs: 0,
      waiting: 0,
    })
  })
})
