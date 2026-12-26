import { eq } from 'drizzle-orm'
import { beforeAll, beforeEach, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { noAddress } from '#/lib/address.ts'
import type { JobInput } from '#/lib/jobs.ts'
import { getDb } from '#/server/db/client.ts'
import { deleteOrganization } from '#/server/db/deletion.ts'
import { addDepartment } from '#/server/db/departments.ts'
import * as jobs from '#/server/db/jobs.ts'
import * as locations from '#/server/db/locations.ts'
import { job, location, organization, user } from '#/server/db/schema.ts'
import { createQueueTables } from '../../../test/queue.ts'
import { asOwner, joinAsOwner } from '../../../test/viewer.ts'

// What locations share with departments is mostly tested there.

let orgA: string
let orgB: string
let ada: string

const { addLocation, listLocations, saveLocationAddress } = locations
const gone = 'This location is no longer in the list. Choose another one.'
const input: JobInput = { ...newJob, title: 'Cook', description: '<p>Hi</p>' }
const berlin = {
  address: 'Main Street 1',
  postalCode: '10115',
  city: 'Berlin',
  region: 'BE',
  countryCode: 'DE',
}

async function createOrg(slug: string) {
  const [row] = await getDb()
    .insert(organization)
    .values({ name: slug, slug })
    .returning()
  return row!.id
}

const create = (locationId: string | null, orgId = orgA) =>
  jobs.createJob(asOwner(orgId, ada), { ...input, locationId })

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

it('a company starts without locations, and adds them without an address', async () => {
  expect(await listLocations(orgA)).toEqual([])
  const id = await addLocation(orgA, { name: ' HQ ' })
  await addLocation(orgA, { name: 'Bar' })
  await create(id)
  expect(await listLocations(orgA)).toMatchObject([
    { name: 'HQ', inUse: 1, address: noAddress },
    { name: 'Bar', inUse: 0, address: noAddress },
  ])
})

it('an address is saved, cleared, and back after undoing a deletion', async () => {
  const id = await addLocation(orgA, { name: 'HQ' })
  await addLocation(orgA, { name: 'Bar' })
  await saveLocationAddress(orgA, id, { ...berlin, city: ' Berlin ' })
  const [before] = await listLocations(orgA)
  expect(before!.address).toEqual(berlin)

  await locations.deleteLocation(orgA, id)
  const { name, archived, address } = before!
  const again = await addLocation(orgA, { name, archived, address, index: 0 })
  expect(await listLocations(orgA)).toMatchObject([
    { name: 'HQ', address: berlin },
    { name: 'Bar', address: noAddress },
  ])
  await saveLocationAddress(orgA, again, noAddress)
  expect((await listLocations(orgA))[0]!.address).toEqual(noAddress)
})

it('refuses names and addresses that are not valid, and says why', async () => {
  const id = await addLocation(orgA, { name: 'HQ' })
  const old = await addLocation(orgA, { name: 'Old' })
  await addLocation(orgA, { name: 'Bar' })
  await locations.setLocationArchived(orgA, old, true)
  for (const [name, message] of [
    ['  ', 'Give the location a name.'],
    ['x'.repeat(61), 'Use at most 60 characters.'],
    ['bAR ', 'There is already a location called "Bar".'],
    ['OLD', 'There is already an archived location called "Old".'],
  ] as const) {
    await expect(addLocation(orgA, { name })).rejects.toThrow(message)
    await expect(locations.renameLocation(orgA, id, name)).rejects.toThrow(
      message,
    )
  }
  for (const [part, value, message] of [
    ['address', 'x'.repeat(121), 'Use at most 120 characters.'],
    ['postalCode', 'x'.repeat(21), 'Use at most 20 characters.'],
    ['city', 'x'.repeat(81), 'Use at most 80 characters.'],
    ['region', 'x'.repeat(81), 'Use at most 80 characters.'],
    ['countryCode', 'XX', 'Choose a country from the list.'],
    ['countryCode', 'de', 'Choose a country from the list.'],
    ['countryCode', 'toString', 'Choose a country from the list.'],
  ] as const) {
    const address = { ...noAddress, [part]: value }
    await expect(saveLocationAddress(orgA, id, address)).rejects.toThrow(
      message,
    )
    await expect(addLocation(orgA, { name: 'New', address })).rejects.toThrow(
      message,
    )
  }
  expect(await listLocations(orgA)).toHaveLength(3)
  await locations.deleteLocation(orgA, id)
  await expect(saveLocationAddress(orgA, id, berlin)).rejects.toThrow(
    'This location does not exist any more.',
  )
})

it('refuses to delete a location that any job has', async () => {
  for (const [status, visibility] of [
    ['draft', 'public'],
    ['open', 'unlisted'],
    ['closed', 'public'],
    ['archived', 'public'],
  ] as const) {
    const id = await addLocation(orgA, { name: status })
    const jobId = await create(id)
    await getDb()
      .update(job)
      .set({ status, visibility })
      .where(eq(job.id, jobId))
    await expect(locations.deleteLocation(orgA, id), status).rejects.toThrow(
      'You can archive it instead',
    )
  }
})

it('a new name shows everywhere, and neither that nor an address is a conflict', async () => {
  const id = await addLocation(orgA, { name: 'HQ' })
  const departmentId = await addDepartment(orgA, { name: 'Kitchen' })
  const original = { ...input, locationId: id, departmentId }
  const jobId = await jobs.createJob(asOwner(orgA, ada), original)
  await jobs.changeJobStatus(asOwner(orgA), jobId, 'publish')
  await locations.renameLocation(orgA, id, 'Centre')
  await saveLocationAddress(orgA, id, berlin)

  expect(await jobs.findJob(asOwner(orgA), jobId)).toMatchObject({
    location: 'Centre',
  })
  expect(await jobs.findJobByAddress('a', 'cook')).toMatchObject({
    department: 'Kitchen',
    location: 'Centre',
    address: berlin,
  })
  const [listed] = await jobs.listOpenJobs(orgA)
  expect(listed).toMatchObject({ location: 'Centre' })
  expect(JSON.stringify(listed)).not.toMatch(/10115|Berlin/)
  expect(
    await jobs.listJobs(asOwner(orgA), {
      status: 'open',
      q: 'centre kitchen cook',
    }),
  ).toMatchObject([{ location: 'Centre' }])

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
  expect(await jobs.listOpenJobs(orgA)).toMatchObject([{ location: '' }])
  expect(await jobs.findJobByAddress('a', 'cook')).toMatchObject({
    location: '',
    address: null,
  })
})

it('public filters follow the order, and only have listed jobs', async () => {
  const ids: Record<string, string> = {}
  for (const name of ['Draft', 'Closed', 'Hidden', 'Old', 'Zoo', 'Bar']) {
    ids[name] = await addLocation(orgA, { name })
    const jobId = await jobs.createJob(asOwner(orgA, ada), {
      ...input,
      locationId: ids[name],
      visibility: name === 'Hidden' ? 'unlisted' : 'public',
    })
    if (name !== 'Draft')
      await jobs.changeJobStatus(asOwner(orgA), jobId, 'publish')
    if (name === 'Closed')
      await jobs.changeJobStatus(asOwner(orgA), jobId, 'close')
  }
  await locations.setLocationArchived(orgA, ids.Old!, true)
  expect(await jobs.listOpenLocations(orgA)).toEqual(['Zoo', 'Bar', 'Old'])
  const active = (await listLocations(orgA)).filter((row) => !row.archived)
  await locations.reorderLocations(orgA, active.map((row) => row.id).reverse())
  expect(await jobs.listOpenLocations(orgA)).toEqual(['Bar', 'Zoo', 'Old'])
})

it('an archived location stays on its jobs, and goes on no other', async () => {
  const id = await addLocation(orgA, { name: 'HQ' })
  const has = { ...input, locationId: id }
  const jobId = await create(id)
  const other = await create(null)
  await locations.setLocationArchived(orgA, id, true)

  await jobs.updateJob(asOwner(orgA), jobId, { ...has, title: 'Chef' }, has)
  const copy = await jobs.duplicateJob(asOwner(orgA, ada), jobId)
  expect(await jobs.findJob(asOwner(orgA), copy)).toMatchObject({
    location: 'HQ',
  })
  await expect(create(id)).rejects.toThrow(gone)
  await expect(
    jobs.updateJob(asOwner(orgA), other, has, input),
  ).rejects.toThrow(gone)
})

it('at the same moment, a job gets a location or it is taken away', async () => {
  // Several rounds, because not every pair really overlaps.
  for (let round = 0; round < 20; round++) {
    const id = await addLocation(orgA, { name: `L${round}` })
    const has = { ...input, locationId: id }
    const jobId = await create(null)
    const [saved, created, removed] = await Promise.allSettled([
      jobs.updateJob(asOwner(orgA), jobId, has, input),
      create(id),
      round % 2
        ? locations.deleteLocation(orgA, id)
        : locations.setLocationArchived(orgA, id, true),
    ])
    for (const result of [saved, created]) {
      if (result.status === 'rejected') {
        expect(result.reason).toHaveProperty('message', gone)
      }
    }
    expect((await jobs.findJob(asOwner(orgA), jobId))!.locationId).toBe(
      saved.status === 'fulfilled' ? id : null,
    )
    if (removed.status === 'rejected') {
      expect(removed.reason).toHaveProperty(
        'message',
        `"L${round}" is in use now, so it cannot be deleted. You can archive it instead.`,
      )
    }
    if (round % 2) {
      const used = [saved, created].some(({ status }) => status === 'fulfilled')
      expect(removed.status).toBe(used ? 'rejected' : 'fulfilled')
    }
  }
})

it('another company cannot read, change, use or count the locations', async () => {
  const id = await addLocation(orgA, { name: 'HQ', address: berlin })
  await addLocation(orgA, { name: 'Bar' })
  await jobs.changeJobStatus(asOwner(orgA), await create(id), 'publish')
  const before = await listLocations(orgA)
  const own = await create(null, orgB)

  expect(await listLocations(orgB)).toEqual([])
  expect(await jobs.listOpenLocations(orgB)).toEqual([])
  const attempts = [
    () => locations.renameLocation(orgB, id, 'x'),
    () => saveLocationAddress(orgB, id, noAddress),
    () => locations.setLocationArchived(orgB, id, true),
    () => locations.setLocationArchived(orgB, id, false),
    () => locations.deleteLocation(orgB, id),
    () =>
      locations.reorderLocations(
        orgB,
        before.map((row) => row.id),
      ),
    () => create(id, orgB),
    () =>
      jobs.updateJob(asOwner(orgB), own, { ...input, locationId: id }, input),
  ]
  for (const attempt of attempts) {
    await expect(attempt(), attempt.toString()).rejects.toThrow()
  }
  // The same name is free there, and only ever added to the own list.
  await create(await addLocation(orgB, { name: 'HQ' }), orgB)
  expect(await listLocations(orgB)).toMatchObject([
    { inUse: 1, address: noAddress },
  ])
  expect(await listLocations(orgA)).toEqual(before)
})

it('deleting a company removes its locations, also those in use', async () => {
  await create(await addLocation(orgA, { name: 'HQ' }))
  await addLocation(orgB, { name: 'Bar' })
  await deleteOrganization(orgA, 'a')
  expect(await getDb().select().from(location)).toMatchObject([
    { name: 'Bar', organizationId: orgB },
  ])
})
