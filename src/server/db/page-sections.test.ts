import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { PgBoss } from 'pg-boss'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import type { JobRole } from '#/lib/jobs.ts'
import { isShown, photosOf, sectionChanged } from '#/lib/page-sections.ts'
import type { Person, Section } from '#/lib/page-sections.ts'
import { getDb } from '#/server/db/client.ts'
import { deleteOrganization, removeSampleData } from '#/server/db/deletion.ts'
import { deleteLeftoverFiles } from '#/server/db/files.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import * as sections from '#/server/db/page-sections.ts'
import {
  applicationAttempt,
  file,
  job,
  jobMember,
  member,
  organization,
  pageSection,
  user,
} from '#/server/db/schema.ts'
import { getStorageDriver } from '#/server/drivers/storage/index.ts'
import { getEnv } from '#/server/env.ts'
import { createEmailQueue } from '#/server/jobs/email.ts'
import { createFileQueue, registerFileWorker } from '#/server/jobs/files.ts'
import { runtime } from '#/server/runtime.ts'
import { storePhoto } from '#/server/section-image.ts'
import { saveVideo } from '#/server/video-poster.ts'
import { asOwner, joinAsOwner } from '../../../test/viewer.ts'

let boss: PgBoss
let owner: Viewer
let stranger: Viewer
let jobId: string

beforeAll(async () => {
  getEnv().STORAGE_LOCAL_PATH = mkdtempSync(join(tmpdir(), 'hirepug-photos-'))
  boss = new PgBoss(process.env.DATABASE_URL!)
  await boss.start()
  await createEmailQueue(boss)
  await createFileQueue(boss)
  // Those of other test files, each of which would take two seconds.
  await boss.deleteAllJobs('delete-files')
  await registerFileWorker(boss)
  runtime.boss = boss
})
afterAll(() => boss.stop())

async function createUser(name: string) {
  const [row] = await getDb()
    .insert(user)
    .values({ name, email: `${name}@x.com` })
    .returning()
  return row!.id
}

async function createOwner(name: string) {
  const [org] = await getDb()
    .insert(organization)
    .values({ name, slug: name.toLowerCase() })
    .returning()
  const userId = await createUser(name)
  await joinAsOwner(userId, org!.id)
  return asOwner(org!.id, userId)
}

beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  owner = await createOwner('Acme')
  stranger = await createOwner('Other')
  jobId = await jobs.createJob(owner, { ...newJob, title: 'Cook' })
})

const team = (...people: Partial<Person>[]): Section => ({
  type: 'team',
  content: people.map((person) => ({
    name: 'Ann',
    role: '',
    photo: null,
    ...person,
  })),
})
const perks = (...titles: string[]): Section => ({
  type: 'perks',
  content: titles.map((title) => ({ title, text: '' })),
})

const gallery = (
  ...images: [photo: string, description: string][]
): Section => ({
  type: 'gallery',
  content: images.map(([photo, description]) => ({ photo, description })),
})
const video = (...photos: string[]): Section => ({
  type: 'video',
  content: photos.map((photo) => ({
    address: 'https://vimeo.com/76979871',
    photo,
  })),
})

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==',
  'base64',
)
const addPhoto = (viewer = owner) => storePhoto(viewer, png)

const keyOf = (id: string) => `${owner.orgId}/sections/${id}.webp`
const isStored = async (id: string) =>
  (await getStorageDriver().get(keyOf(id))) !== null
const expectDeleted = async (id: string) => {
  expect(await getDb().$count(file, eq(file.id, id))).toBe(0)
  await expect.poll(() => isStored(id), { timeout: 10_000 }).toBe(false)
}

/** What a page shows. */
const shown = async (of: string | null) =>
  (await sections.listSections(owner.orgId, of)).filter(isShown)

/** Saves over whatever is there. */
async function save(of: string | null, section: Section, viewer = owner) {
  const current = await sections.getSections(viewer, of)
  const original = current.find(({ type }) => type === section.type)!
  return sections.saveSection(viewer, of, section, original)
}

it('starts with empty sections that are off', async () => {
  for (const of of [null, jobId]) {
    expect(await sections.getSections(owner, of)).toEqual([
      { type: 'team', enabled: false, content: [] },
      { type: 'perks', enabled: false, content: [] },
      { type: 'gallery', enabled: false, content: [] },
      { type: 'video', enabled: false, content: [] },
    ])
  }
})

it('shows what is on and has entries, and keeps what is off', async () => {
  await sections.switchSection(owner, null, 'team', true)
  await sections.switchSection(owner, null, 'perks', true)
  await save(null, team({ name: 'Ann', role: 'Chef' }))
  expect(await shown(null)).toMatchObject([
    { type: 'team', content: [{ name: 'Ann', role: 'Chef' }] },
  ])
  await sections.switchSection(owner, null, 'team', false)
  expect(await shown(null)).toEqual([])
  await sections.switchSection(owner, null, 'team', true)
  expect(await shown(null)).toMatchObject([{ content: [{ name: 'Ann' }] }])
  expect(await shown(jobId)).toEqual([])
})

it('saves a new order, which must have every section once', async () => {
  await save(null, perks('Dogs'))
  await sections.reorderSections(owner, null, [
    'video',
    'perks',
    'team',
    'gallery',
  ])
  expect(await sections.getSections(owner, null)).toMatchObject([
    { type: 'video' },
    { type: 'perks', content: [{ title: 'Dogs' }] },
    { type: 'team' },
    { type: 'gallery' },
  ])
  for (const types of [
    ['team', 'perks'],
    ['team', 'team', 'perks', 'gallery'],
  ] as const) {
    await expect(
      sections.reorderSections(owner, null, [...types]),
    ).rejects.toThrow('The list has changed meanwhile')
  }
})

it('does not overwrite what someone else saved meanwhile', async () => {
  const mine = perks('Dogs')
  await sections.saveSection(owner, null, mine, perks())
  // The same again, when the answer was lost.
  await sections.saveSection(owner, null, mine, perks())
  await expect(
    sections.saveSection(owner, null, perks('Cats'), perks()),
  ).rejects.toThrow(sectionChanged)
  await sections.saveSection(owner, null, perks('Cats'), mine)
  expect(await sections.getSections(owner, null)).toMatchObject([
    {},
    { content: [{ title: 'Cats' }] },
    {},
    {},
  ])
})

it('deletes a photo that is replaced or removed', async () => {
  const [first, second] = [await addPhoto(), await addPhoto()]
  await save(null, team({ photo: first }))
  expect(await isStored(first)).toBe(true)
  expect(await sections.findPhotoKey(first)).toBe(keyOf(first))
  // On a company's own domain, only its own photos.
  expect(await sections.findPhotoKey(first, owner.orgId)).toBe(keyOf(first))
  expect(
    await sections.findPhotoKey(first, crypto.randomUUID()),
  ).toBeUndefined()
  await save(null, team({ photo: second }))
  await expectDeleted(first)
  expect(await sections.findPhotoKey(first)).toBeUndefined()
  expect(await isStored(second)).toBe(true)
  await save(null, team())
  await expectDeleted(second)
}, 20_000)

it('deletes an image of a gallery and the preview of a video the same way', async () => {
  const [first, second, poster, next] = [
    await addPhoto(),
    await addPhoto(),
    await addPhoto(),
    await addPhoto(),
  ]
  await save(null, gallery([first, 'The oven'], [second, 'The shop']))
  await save(null, video(poster))
  await save(null, gallery([second, 'The shop']))
  await expectDeleted(first)
  await save(null, video(next))
  await expectDeleted(poster)
  expect(await isStored(second)).toBe(true)
  // A file that two sections have goes with the last of them.
  await save(null, gallery([next, 'The film']))
  await expectDeleted(second)
  await save(null, video())
  expect(await isStored(next)).toBe(true)
  await save(null, gallery())
  await expectDeleted(next)
}, 30_000)

it('takes only photos, and only from who uploaded them', async () => {
  const [resume] = await getDb()
    .insert(file)
    .values({
      organizationId: owner.orgId,
      uploadedBy: owner.userId,
      storageKey: `${owner.orgId}/resumes/ada.pdf`,
      originalName: 'ada.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1,
    })
    .returning()
  expect(await sections.findPhotoKey(resume!.id)).toBeUndefined()
  const theirs = await addPhoto(stranger)
  for (const photo of [resume!.id, theirs, crypto.randomUUID()]) {
    await expect(save(null, team({ photo }))).rejects.toThrow(
      'The photo of Ann is no longer there.',
    )
    await expect(
      save(null, gallery([await addPhoto(), 'Ours'], [photo, 'Theirs'])),
    ).rejects.toThrow('Image 2 is no longer there.')
    await expect(save(null, video(photo))).rejects.toThrow('no longer there')
  }
  // One that is in the section already can stay, whoever uploaded it.
  const photo = await addPhoto()
  await save(null, team({ photo }))
  const admin = { ...owner, userId: await createUser('Adam'), role: 'admin' }
  await save(null, team({ photo }, { name: 'Bo' }), admin)
  expect(await isStored(photo)).toBe(true)
})

it('deletes a photo that was never saved after a day', async () => {
  const [saved, image, poster, forgotten, recent] = [
    await addPhoto(),
    await addPhoto(),
    await addPhoto(),
    await addPhoto(),
    await addPhoto(),
  ]
  await save(jobId, team({ photo: saved }))
  await save(jobId, gallery([image, 'The oven']))
  await save(jobId, video(poster))
  for (const id of [saved, image, poster, forgotten]) {
    await getDb()
      .update(file)
      .set({ createdAt: new Date(Date.now() - 2 * 86_400_000) })
      .where(eq(file.id, id))
  }
  await deleteLeftoverFiles()
  await expectDeleted(forgotten)
  for (const id of [saved, image, poster, recent])
    expect(await isStored(id)).toBe(true)
})

it('copies the sections of a job, whose photos do not depend on it', async () => {
  const [photo, image, poster] = [
    await addPhoto(),
    await addPhoto(),
    await addPhoto(),
  ]
  await sections.chooseSections(owner, jobId, true)
  await sections.switchSection(owner, jobId, 'team', true)
  await sections.reorderSections(owner, jobId, [
    'perks',
    'video',
    'gallery',
    'team',
  ])
  await save(jobId, team({ photo }))
  await save(jobId, gallery([image, 'The oven']))
  await save(jobId, video(poster))
  const copyId = await jobs.duplicateJob(owner, jobId)
  const before = await sections.getSections(owner, jobId)
  expect(await sections.getSections(owner, copyId)).toEqual(before)
  expect((await jobs.findJob(owner, copyId))?.hasOwnSections).toBe(true)

  await save(copyId, team())
  expect(await sections.getSections(owner, jobId)).toEqual(before)
  expect(await isStored(photo)).toBe(true)
  expect(await sections.findPhotoKey(photo)).toBe(keyOf(photo))
  await save(jobId, team())
  await expectDeleted(photo)

  // The copy keeps what the original no longer has.
  await save(jobId, gallery())
  await save(jobId, video())
  expect((await sections.getSections(owner, copyId)).flatMap(photosOf)).toEqual(
    [poster, image],
  )
  for (const id of [image, poster]) expect(await isStored(id)).toBe(true)
  await save(copyId, gallery())
  await save(copyId, video())
  await expectDeleted(image)
  await expectDeleted(poster)
}, 30_000)

it('keeps the own sections of a job that shows those of the careers page', async () => {
  expect((await jobs.findJob(owner, jobId))?.hasOwnSections).toBe(false)
  await sections.chooseSections(owner, jobId, true)
  await save(jobId, perks('Dogs'))
  await sections.chooseSections(owner, jobId, false)
  expect((await jobs.findJob(owner, jobId))?.hasOwnSections).toBe(false)
  await save(null, perks('Cats'))
  await sections.switchSection(owner, null, 'perks', true)
  const before = await sections.getSections(owner, jobId)
  expect(before[1]).toMatchObject({
    enabled: false,
    content: [{ title: 'Dogs' }],
  })
  await sections.chooseSections(owner, jobId, true)
  expect(await sections.getSections(owner, jobId)).toEqual(before)

  // Also when nothing is left in them.
  await save(jobId, perks())
  await sections.chooseSections(owner, jobId, false)
  await sections.chooseSections(owner, jobId, true)
  expect((await sections.getSections(owner, jobId))[1]).toEqual({
    type: 'perks',
    enabled: false,
    content: [],
  })
})

it('tells with a save whether the public sees it', async () => {
  expect(await save(null, perks('Cats'))).toBe(true)
  expect(await save(jobId, perks('Dogs'))).toBe(false)
  await sections.chooseSections(owner, jobId, true)
  expect(await save(jobId, perks('Birds'))).toBe(true)
  await sections.chooseSections(owner, jobId, false)
  expect(await save(jobId, perks())).toBe(false)
})

it('starts the own sections of a job as a copy of those of the careers page', async () => {
  const [photo, image, poster] = [
    await addPhoto(),
    await addPhoto(),
    await addPhoto(),
  ]
  await save(null, team({ photo }))
  await save(null, perks('Dogs'))
  await save(null, gallery([image, 'The oven']))
  await save(null, video(poster))
  await sections.switchSection(owner, null, 'team', true)
  await sections.switchSection(owner, null, 'video', true)
  await sections.reorderSections(owner, null, [
    'video',
    'perks',
    'team',
    'gallery',
  ])
  const before = await sections.getSections(owner, null)
  await sections.chooseSections(owner, jobId, true)
  expect(await sections.getSections(owner, jobId)).toEqual(before)
  expect(await shown(jobId)).toEqual(before.filter(isShown))

  // A change on one side stays there, and a file goes with the last of them.
  await save(jobId, team())
  await save(jobId, perks('Cats'))
  expect(await sections.getSections(owner, null)).toEqual(before)
  await save(null, gallery())
  await save(null, video())
  expect((await sections.getSections(owner, jobId)).flatMap(photosOf)).toEqual([
    poster,
    image,
  ])
  for (const id of [photo, image, poster]) expect(await isStored(id)).toBe(true)
  await save(null, team())
  await expectDeleted(photo)
  await save(jobId, gallery())
  await expectDeleted(image)
}, 30_000)

it('copies no photo that is being removed from the careers page', async () => {
  await save(null, team({ photo: await addPhoto() }))
  let choosing: Promise<unknown> | undefined
  // The removal has the lock and is not done yet.
  await getDb().transaction(async (tx) => {
    await tx
      .select()
      .from(organization)
      .where(eq(organization.id, owner.orgId))
      .for('no key update')
    await tx
      .delete(pageSection)
      .where(eq(pageSection.organizationId, owner.orgId))
    choosing = sections.chooseSections(owner, jobId, true)
    // Enough to reach the lock.
    await new Promise((resolve) => setTimeout(resolve, 300))
  })
  await choosing
  expect((await sections.getSections(owner, jobId)).flatMap(photosOf)).toEqual(
    [],
  )
})

it('copies nothing that is not there, or to a job that has its own', async () => {
  await sections.chooseSections(owner, jobId, true)
  expect(await getDb().$count(pageSection)).toBe(0)
  await save(null, perks('Dogs'))
  await save(null, perks('Theirs'), stranger)
  await sections.chooseSections(owner, jobId, true)
  expect(await getDb().$count(pageSection, eq(pageSection.jobId, jobId))).toBe(
    0,
  )
})

it('fetches twenty videos per person in ten minutes, and removes any', async () => {
  await getDb().delete(applicationAttempt)
  await save(null, video(await addPhoto()))
  const fetching = vi.spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(async () => new Response('', { status: 404 }), {
      preconnect: () => {},
    }),
  )
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const saved = 'https://vimeo.com/76979871'
  const other = 'https://vimeo.com/1'
  for (let n = 0; n < 20; n++) {
    await expect(saveVideo(owner, null, other, saved)).rejects.toThrow(
      'Could not get this video.',
    )
    // Asks nobody, so it does not count.
    await saveVideo(owner, null, saved, saved)
  }
  expect(fetching).toHaveBeenCalledTimes(20)
  await expect(saveVideo(owner, null, other, saved)).rejects.toThrow(
    'Too many video saves in a short time. Try again in a few minutes.',
  )
  expect(fetching).toHaveBeenCalledTimes(20)
  await saveVideo(owner, null, '', saved)
  expect((await sections.getSections(owner, null)).flatMap(photosOf)).toEqual(
    [],
  )
  await expect(saveVideo(stranger, null, other, '')).rejects.toThrow(
    'Could not get this video.',
  )
  fetching.mockRestore()
  log.mockRestore()
})

/** All ways to read or change the sections of a page. */
const attempts = (viewer: Viewer, of: string | null) => [
  () => sections.getSections(viewer, of),
  () => sections.checkEditor(viewer, of),
  () => sections.switchSection(viewer, of, 'team', true),
  () =>
    sections.reorderSections(viewer, of, ['video', 'gallery', 'perks', 'team']),
  () => sections.saveSection(viewer, of, perks('x'), perks()),
  () => sections.saveSection(viewer, of, gallery(), gallery()),
  () => saveVideo(viewer, of, 'https://vimeo.com/76979871', ''),
  ...(of ? [() => sections.chooseSections(viewer, of, true)] : []),
]

it('is only for who may edit the post, or for owners and admins', async () => {
  const userId = await createUser('Mia')
  await getDb()
    .insert(member)
    .values({ organizationId: owner.orgId, userId, role: 'member' })
  const mia = { ...owner, userId, role: 'member' }
  const refused = async (of: string | null, viewer: Viewer, why: string) => {
    for (const attempt of attempts(viewer, of))
      await expect(attempt(), attempt.toString()).rejects.toThrow(why)
  }
  await refused(null, mia, 'Only owners and admins')
  await refused(jobId, mia, 'This job does not exist.')
  await refused(jobId, stranger, 'This job does not exist.')
  const setRole = async (role: JobRole) => {
    await getDb().delete(jobMember).where(eq(jobMember.userId, userId))
    await getDb()
      .insert(jobMember)
      .values({ organizationId: owner.orgId, jobId, userId, role })
  }
  for (const role of ['can_hire', 'can_review'] as const) {
    await setRole(role)
    await refused(jobId, mia, 'Your role on this job')
  }
  expect(await getDb().$count(pageSection)).toBe(0)

  await setRole('can_create')
  await save(jobId, perks('Dogs'), mia)
  await refused(null, mia, 'Only owners and admins')
  // Their own careers page is another one.
  await save(null, perks('Theirs'), stranger)
  for (const { content } of await sections.getSections(owner, null))
    expect(content).toEqual([])
})

it('goes away with the sample data and with the organization', async () => {
  const [ofSample, sampleImage, samplePoster, ofJob, ofCompany, image, poster] =
    [
      await addPhoto(),
      await addPhoto(),
      await addPhoto(),
      await addPhoto(),
      await addPhoto(),
      await addPhoto(),
      await addPhoto(),
    ]
  const sampleId = await jobs.createJob(owner, { ...newJob, title: 'Sample' })
  await getDb().update(job).set({ isSample: true }).where(eq(job.id, sampleId))
  await save(sampleId, team({ photo: ofSample }))
  await save(sampleId, gallery([sampleImage, 'The oven']))
  await save(sampleId, video(samplePoster))
  await save(jobId, team({ photo: ofJob }))
  await save(null, team({ photo: ofCompany }))
  await save(null, gallery([image, 'The oven']))
  await save(null, video(poster))
  await removeSampleData(owner.orgId)
  for (const id of [ofSample, sampleImage, samplePoster])
    await expectDeleted(id)
  expect(await getDb().$count(pageSection)).toBe(8)
  for (const of of [jobId, null]) {
    const kept = (await sections.getSections(owner, of)).flatMap(photosOf)
    expect(await isStored(kept[0]!)).toBe(true)
  }
  await deleteOrganization(owner.orgId, 'Acme')
  expect(await getDb().$count(pageSection)).toBe(0)
  for (const id of [ofJob, ofCompany, image, poster]) await expectDeleted(id)
}, 30_000)
