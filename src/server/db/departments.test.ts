import { eq } from 'drizzle-orm'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import type { JobInput } from '#/lib/jobs.ts'
import { getDb } from '#/server/db/client.ts'
import { deleteOrganization } from '#/server/db/deletion.ts'
import * as departments from '#/server/db/departments.ts'
import { getJobsOverview } from '#/server/db/home.ts'
import * as jobs from '#/server/db/jobs.ts'
import { department, job, organization, user } from '#/server/db/schema.ts'
import { createQueueTables } from '../../../test/queue.ts'
import { asOwner, joinAsOwner } from '../../../test/viewer.ts'

let orgA: string
let orgB: string
let ada: string

const { addDepartment, listDepartments } = departments
const gone = 'This department is no longer in the list. Choose another one.'
const input: JobInput = { ...newJob, title: 'Cook', description: '<p>Hi</p>' }

async function createOrg(slug: string) {
  const [row] = await getDb()
    .insert(organization)
    .values({ name: slug, slug })
    .returning()
  return row!.id
}

const create = (departmentId: string | null, orgId = orgA) =>
  jobs.createJob(asOwner(orgId, ada), { ...input, departmentId })
const names = async (orgId = orgA) =>
  (await listDepartments(orgId)).map((row) => row.name)

beforeAll(createQueueTables)
beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  orgA = await createOrg('a')
  orgB = await createOrg('b')
  const [row] = await getDb()
    .insert(user)
    .values({ name: 'Ada', email: 'ada@example.com' })
    .returning()
  ada = row!.id
  await joinAsOwner(ada, orgA, orgB)
})

it('a company starts without departments, and adds them at the end', async () => {
  expect(await listDepartments(orgA)).toEqual([])
  const id = await addDepartment(orgA, { name: ' Kitchen ' })
  await addDepartment(orgA, { name: 'Bar' })
  await create(id)
  expect(
    (await listDepartments(orgA)).map((row) => [row.name, row.inUse]),
  ).toEqual([
    ['Kitchen', 1],
    ['Bar', 0],
  ])
})

it('a new name shows everywhere, and is no conflict for an open form', async () => {
  const id = await addDepartment(orgA, { name: 'Kitchen' })
  const jobId = await create(id)
  await jobs.changeJobStatus(asOwner(orgA), jobId, 'publish')
  await departments.renameDepartment(orgA, id, 'Food')

  expect((await jobs.findJob(asOwner(orgA), jobId))!.department).toBe('Food')
  expect((await jobs.findOpenJob(jobId))!.department).toBe('Food')
  expect((await jobs.findJobByAddress('a', 'cook'))!.department).toBe('Food')
  expect(await jobs.listOpenJobs(orgA)).toMatchObject([{ department: 'Food' }])
  expect(
    await jobs.listJobs(asOwner(orgA), {
      status: 'open',
      q: 'food',
      department: 'Food',
    }),
  ).toMatchObject([{ department: 'Food' }])

  const original = { ...input, departmentId: id }
  await jobs.updateJob(
    asOwner(orgA),
    jobId,
    { ...original, title: 'Chef' },
    original,
  )
  await jobs.updateJob(asOwner(orgA), jobId, input, {
    ...original,
    title: 'Chef',
  })
  expect(await jobs.listOpenJobs(orgA)).toMatchObject([{ department: '' }])
})

it('filters follow the order, archived ones last, and public ones only have listed jobs', async () => {
  const ids: Record<string, string> = {}
  for (const name of ['Draft', 'Closed', 'Hidden', 'Old', 'Zoo', 'Bar']) {
    ids[name] = await addDepartment(orgA, { name })
    if (name === 'Bar') await create(ids[name])
    const jobId = await jobs.createJob(asOwner(orgA, ada), {
      ...input,
      departmentId: ids[name],
      visibility: name === 'Hidden' ? 'unlisted' : 'public',
    })
    if (name !== 'Draft')
      await jobs.changeJobStatus(asOwner(orgA), jobId, 'publish')
    if (name === 'Closed')
      await jobs.changeJobStatus(asOwner(orgA), jobId, 'close')
  }
  await addDepartment(orgA, { name: 'Unused' })
  await departments.setDepartmentArchived(orgA, ids.Old!, true)
  expect(await jobs.listOpenDepartments(orgA)).toEqual(['Zoo', 'Bar', 'Old'])
  expect((await getJobsOverview(asOwner(orgA))).departments).toEqual([
    'Draft',
    'Closed',
    'Hidden',
    'Zoo',
    'Bar',
    'Old',
  ])

  const active = (await listDepartments(orgA)).filter((row) => !row.archived)
  await departments.reorderDepartments(
    orgA,
    active.map((row) => row.id).reverse(),
  )
  expect(await jobs.listOpenDepartments(orgA)).toEqual(['Bar', 'Zoo', 'Old'])
})

it('an archived department stays on its jobs, and goes on no other', async () => {
  const id = await addDepartment(orgA, { name: 'Kitchen' })
  const has = { ...input, departmentId: id }
  const jobId = await create(id)
  const other = await create(null)
  await departments.setDepartmentArchived(orgA, id, true)

  await jobs.updateJob(asOwner(orgA), jobId, { ...has, title: 'Chef' }, has)
  const copy = await jobs.duplicateJob(asOwner(orgA, ada), jobId)
  expect(await jobs.findJob(asOwner(orgA), copy)).toMatchObject({
    department: 'Kitchen',
    title: 'Chef (copy)',
  })
  await expect(create(id)).rejects.toThrow(gone)
  await expect(
    jobs.updateJob(asOwner(orgA), other, has, input),
  ).rejects.toThrow(gone)
  // Once changed, it cannot come back.
  const chef = { ...has, title: 'Chef' }
  await jobs.updateJob(asOwner(orgA), jobId, input, chef)
  await expect(
    jobs.updateJob(asOwner(orgA), jobId, has, input),
  ).rejects.toThrow(gone)
})

describe('refuses', () => {
  it('names that are empty, too long or taken', async () => {
    const id = await addDepartment(orgA, { name: 'Kitchen' })
    const old = await addDepartment(orgA, { name: 'Old' })
    await addDepartment(orgA, { name: 'Bar' })
    await departments.setDepartmentArchived(orgA, old, true)
    for (const [name, message] of [
      ['  ', 'Give the department a name.'],
      ['x'.repeat(61), 'at most 60 characters'],
      ['bAR ', 'already a department called "Bar"'],
      ['OLD', 'already an archived department called "Old"'],
    ] as const) {
      await expect(addDepartment(orgA, { name })).rejects.toThrow(message)
      await expect(
        departments.renameDepartment(orgA, id, name),
      ).rejects.toThrow(message)
    }
    await departments.renameDepartment(orgA, id, 'x'.repeat(60))
  })

  it('to delete a department that any job has', async () => {
    for (const [status, visibility] of [
      ['draft', 'public'],
      ['open', 'unlisted'],
      ['closed', 'public'],
      ['archived', 'public'],
    ] as const) {
      const id = await addDepartment(orgA, { name: status })
      const jobId = await create(id)
      await getDb()
        .update(job)
        .set({ status, visibility })
        .where(eq(job.id, jobId))
      const remove = () => departments.deleteDepartment(orgA, id)
      await expect(remove(), status).rejects.toThrow(
        'You can archive it instead',
      )
      // The database does too.
      await expect(
        getDb().delete(department).where(eq(department.id, id)),
      ).rejects.toThrow()
      await getDb().delete(job).where(eq(job.id, jobId))
      await remove()
    }
    expect(await names()).toEqual([])
  })
})

it('at the same moment, a job gets a department or it is taken away', async () => {
  // Several rounds, because not every pair really overlaps.
  for (let round = 0; round < 20; round++) {
    const id = await addDepartment(orgA, { name: `D${round}` })
    const has = { ...input, departmentId: id }
    const jobId = await create(null)
    const [saved, created, removed] = await Promise.allSettled([
      jobs.updateJob(asOwner(orgA), jobId, has, input),
      create(id),
      round % 2
        ? departments.deleteDepartment(orgA, id)
        : departments.setDepartmentArchived(orgA, id, true),
    ])
    for (const result of [saved, created]) {
      if (result.status === 'rejected') {
        expect(result.reason).toHaveProperty('message', gone)
      }
    }
    expect((await jobs.findJob(asOwner(orgA), jobId))!.departmentId).toBe(
      saved.status === 'fulfilled' ? id : null,
    )
    if (removed.status === 'rejected') {
      expect(removed.reason).toHaveProperty(
        'message',
        `"D${round}" is in use now, so it cannot be deleted. You can archive it instead.`,
      )
    }
    if (round % 2) {
      const used = [saved, created].some(({ status }) => status === 'fulfilled')
      expect(removed.status).toBe(used ? 'rejected' : 'fulfilled')
    }
  }
})

it('another company cannot read, change, use or count the departments', async () => {
  const id = await addDepartment(orgA, { name: 'Kitchen' })
  await addDepartment(orgA, { name: 'Bar' })
  const jobId = await create(id)
  await jobs.changeJobStatus(asOwner(orgA), jobId, 'publish')
  const before = await listDepartments(orgA)
  const own = await create(null, orgB)

  expect(await listDepartments(orgB)).toEqual([])
  expect(await jobs.listOpenDepartments(orgB)).toEqual([])
  expect((await getJobsOverview(asOwner(orgB))).departments).toEqual([])
  const attempts = [
    () => departments.renameDepartment(orgB, id, 'x'),
    () => departments.setDepartmentArchived(orgB, id, true),
    () => departments.setDepartmentArchived(orgB, id, false),
    () => departments.deleteDepartment(orgB, id),
    () =>
      departments.reorderDepartments(
        orgB,
        before.map((row) => row.id),
      ),
    () => create(id, orgB),
    () =>
      jobs.updateJob(asOwner(orgB), own, { ...input, departmentId: id }, input),
  ]
  for (const attempt of attempts) {
    await expect(attempt(), attempt.toString()).rejects.toThrow()
  }
  // The same name is free there, and only ever added to the own list.
  const theirs = await addDepartment(orgB, { name: 'Kitchen' })
  await create(theirs, orgB)
  expect(await listDepartments(orgB)).toMatchObject([{ inUse: 1 }])
  expect(await listDepartments(orgA)).toEqual(before)
})

it('deleting a company removes its departments, also those in use', async () => {
  await create(await addDepartment(orgA, { name: 'Kitchen' }))
  await addDepartment(orgB, { name: 'Bar' })
  await deleteOrganization(orgA, 'a')
  expect(await getDb().select().from(department)).toMatchObject([
    { name: 'Bar', organizationId: orgB },
  ])
})
