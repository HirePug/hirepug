import { and, eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import type { ApplicationStatus } from '#/lib/application.ts'
import { jobRoles, keysOf } from '#/lib/jobs.ts'
import type { JobRole } from '#/lib/jobs.ts'
import { getDb } from '#/server/db/client.ts'
import { addDepartment } from '#/server/db/departments.ts'
import { getJobsOverview, listYourJobs } from '#/server/db/home.ts'
import * as jobs from '#/server/db/jobs.ts'
import { addLocation } from '#/server/db/locations.ts'
import {
  applicationTable as application,
  candidateTable as candidate,
  jobMember,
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
      {
        title: 'Cook',
        people: { applied: 2, inProgress: 2, offer: 1, applicants: 8 },
      },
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
      seesPeople: true,
      plansInterviews: true,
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
      seesPeople: true,
      waiting: 0,
      jobsWaiting: 0,
      mostWaiting: null,
    })
    expect(await getJobsOverview(asOwner(orgB))).toMatchObject({
      jobs: 0,
      seesPeople: false,
      waiting: 0,
    })
  })
})

describe('plansInterviews', () => {
  it('needs a role that allows it on at least one job of the company', async () => {
    const [mate] = await getDb()
      .insert(user)
      .values({ name: 'Mate', email: 'mate@x.com' })
      .returning()
    const may = async (role: string) =>
      (await getJobsOverview({ orgId: orgA, userId: mate!.id, role }))
        .plansInterviews
    const join = (orgId: string, jobId: string, role: JobRole) =>
      getDb()
        .insert(jobMember)
        .values({ organizationId: orgId, jobId, userId: mate!.id, role })
    expect(await may('owner')).toBe(true)
    expect(await may('admin')).toBe(true)
    expect(await may('member')).toBe(false)

    await join(orgB, await jobWith(orgB, { title: 'Other' }, []), 'full_access')
    await join(orgA, await jobWith(orgA, { title: 'Cook' }, []), 'can_review')
    // A draft counts too.
    const jobId = await jobWith(orgA, { title: 'Waiter' }, [], false)
    await join(orgA, jobId, 'can_create')
    expect(await may('member')).toBe(false)
    await getDb()
      .delete(jobMember)
      .where(and(eq(jobMember.jobId, jobId), eq(jobMember.role, 'lead')))
    for (const role of ['can_hire', 'full_access', 'lead'] as const) {
      await getDb()
        .update(jobMember)
        .set({ role })
        .where(eq(jobMember.jobId, jobId))
      expect(await may('member'), role).toBe(true)
    }
  })
})

describe('listYourJobs', () => {
  const titles = async (orgId: string, id: string, role: string) =>
    (await listYourJobs({ orgId, userId: id, role })).map((row) => row.title)

  it('has the open jobs someone is on, whatever their role', async () => {
    const [mate] = await getDb()
      .insert(user)
      .values({ name: 'Mate', email: 'mate@x.com' })
      .returning()
    const join = async (orgId: string, jobId: string, role: JobRole) => {
      // Every job has one lead.
      await getDb().delete(jobMember).where(eq(jobMember.jobId, jobId))
      await getDb()
        .insert(jobMember)
        .values({ organizationId: orgId, jobId, userId: mate!.id, role })
    }
    await jobWith(orgA, { title: 'Not theirs' }, [])
    await join(orgA, await jobWith(orgA, { title: 'Draft' }, [], false), 'lead')
    for (const [title, action] of [
      ['Closed', 'close'],
      ['Archived', 'archive'],
    ] as const) {
      const jobId = await jobWith(orgA, { title }, [])
      await join(orgA, jobId, 'can_review')
      await jobs.changeJobStatus(asOwner(orgA), jobId, action)
    }
    const roles = keysOf(jobRoles)
    for (const role of roles) {
      const jobId = await jobWith(orgA, { title: role }, [])
      await join(orgA, jobId, role)
    }
    await join(orgB, await jobWith(orgB, { title: 'Other' }, []), 'can_review')

    const expected = [...roles].sort()
    for (const role of ['member', 'admin', 'owner']) {
      expect(await titles(orgA, mate!.id, role)).toEqual(expected)
      expect(await titles(orgB, mate!.id, role)).toEqual(['Other'])
    }
    expect((await getJobsOverview(asOwner(orgA, mate!.id))).jobs).toBe(
      roles.length + 4,
    )
  })

  it('sorts by title without regard to capitals, then the newest first', async () => {
    const older = await jobWith(orgA, { title: 'cook' }, [])
    await jobWith(orgA, { title: 'Waiter' }, [])
    await jobWith(orgA, { title: 'baker' }, [])
    const newer = await jobWith(orgA, { title: 'Cook' }, [])
    const rows = await listYourJobs(asOwner(orgA, userId))
    expect(rows.map((row) => row.title)).toEqual([
      'baker',
      'Cook',
      'cook',
      'Waiter',
    ])
    expect(rows.slice(1, 3).map((row) => row.id)).toEqual([newer, older])
  })
})
