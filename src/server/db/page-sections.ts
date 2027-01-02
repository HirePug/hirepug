import { isDeepStrictEqual } from 'node:util'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { roleRefused } from '#/lib/jobs.ts'
import { photosOf, sectionChanged, sectionSchema } from '#/lib/page-sections.ts'
import type { PageSection, Section, SectionType } from '#/lib/page-sections.ts'
import { canManage } from '#/lib/schemas.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { deleteUnusedFiles } from '#/server/db/files.ts'
import { getRights } from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import { lockJob } from '#/server/db/jobs.ts'
import { file, job, organization, pageSection } from '#/server/db/schema.ts'

// The sections of a company's careers page (`jobId` is null), and those that a
// job has of its own. The viewer always comes from the caller's verified
// membership.

const none: PageSection[] = [
  { type: 'team', enabled: false, content: [] },
  { type: 'perks', enabled: false, content: [] },
  { type: 'gallery', enabled: false, content: [] },
  { type: 'video', enabled: false, content: [] },
]

const isOfPage = (orgId: string, jobId: string | null) =>
  and(
    eq(pageSection.organizationId, orgId),
    jobId ? eq(pageSection.jobId, jobId) : isNull(pageSection.jobId),
  )

/** All of them in order, also those that are off. For the public: leave those out
 * with `isShown`. */
export async function listSections(
  orgId: string,
  jobId: string | null,
  db: Tx | ReturnType<typeof getDb> = getDb(),
): Promise<PageSection[]> {
  const rows = await db
    .select({
      type: pageSection.type,
      enabled: pageSection.enabled,
      content: pageSection.content,
    })
    .from(pageSection)
    .where(isOfPage(orgId, jobId))
    .orderBy(asc(pageSection.position))
  return [
    ...rows.map(({ enabled, ...row }) => ({
      ...sectionSchema.parse(row),
      enabled,
    })),
    // Nothing is stored before the first change.
    ...none.filter(({ type }) => !rows.some((row) => row.type === type)),
  ]
}

const checkManager = (viewer: Viewer) => {
  if (!canManage(viewer.role)) {
    throw new Error('Only owners and admins can do this.')
  }
}

/** The same for who may change them. */
export async function getSections(viewer: Viewer, jobId: string | null) {
  await checkEditor(viewer, jobId)
  return listSections(viewer.orgId, jobId)
}

/** Fails for who may not change these sections. */
export async function checkEditor(viewer: Viewer, jobId: string | null) {
  if (!jobId) checkManager(viewer)
  else if (!(await getRights(viewer, jobId)).editPost)
    throw new Error(roleRefused)
}

/** Until the transaction ends, others who change the careers page wait. */
const lockCareersPage = (tx: Tx, orgId: string) =>
  tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, orgId))
    .for('no key update')

/** Replaces the sections by what `edit` makes of them. Changes to the same page
 * wait for each other. Returns whether the public sees these sections: not when
 * the job shows those of the careers page. */
function change(
  viewer: Viewer,
  jobId: string | null,
  edit: (
    sections: PageSection[],
    tx: Tx,
  ) => PageSection[] | Promise<PageSection[]>,
) {
  const { orgId } = viewer
  return getDb().transaction(async (tx) => {
    let isPublic = true
    if (jobId)
      isPublic = (await lockJob(tx, viewer, jobId, 'editPost')).hasOwnSections
    else {
      checkManager(viewer)
      await lockCareersPage(tx, orgId)
    }
    const before = await listSections(orgId, jobId, tx)
    const after = await edit(before, tx)
    await tx.delete(pageSection).where(isOfPage(orgId, jobId))
    await tx.insert(pageSection).values(
      after.map((section, position) => ({
        ...section,
        position,
        jobId,
        organizationId: orgId,
      })),
    )
    const kept = after.flatMap(photosOf)
    const removed = before.flatMap(photosOf).filter((id) => !kept.includes(id))
    if (removed.length > 0) await deleteUnusedFiles(tx, removed)
    return isPublic
  })
}

export const switchSection = (
  viewer: Viewer,
  jobId: string | null,
  type: SectionType,
  enabled: boolean,
) =>
  change(viewer, jobId, (sections) =>
    sections.map((section) =>
      section.type === type ? { ...section, enabled } : section,
    ),
  )

/** Puts the sections in the order of `types`, which must list them all. */
export const reorderSections = (
  viewer: Viewer,
  jobId: string | null,
  types: SectionType[],
) =>
  change(viewer, jobId, (sections) => {
    const next = types.flatMap((type) =>
      sections.filter((section) => section.type === type),
    )
    if (
      next.length !== sections.length ||
      new Set(next).size !== sections.length
    ) {
      throw new Error(
        'The list has changed meanwhile, so its order was not saved.',
      )
    }
    return next
  })

/** Files that are photos of sections. No other file may ever become public. */
const isPhoto = sql`${file.storageKey} like ${file.organizationId}::text || '/sections/%'`

/** Fails for a photo that is not in the section yet, unless the viewer uploaded
 * it. The others then stay until the transaction ends. */
async function checkPhotos(
  tx: Tx,
  viewer: Viewer,
  section: Section,
  current: string[],
) {
  const added = photosOf(section).filter((id) => !current.includes(id))
  if (added.length === 0) return
  const rows = await tx
    .select({ id: file.id })
    .from(file)
    .where(
      and(
        eq(file.organizationId, viewer.orgId),
        eq(file.uploadedBy, viewer.userId),
        isPhoto,
        inArray(file.id, added),
      ),
    )
    .orderBy(asc(file.id))
    .for('key share')
  const gone = added.find((photo) => !rows.some(({ id }) => id === photo))
  if (!gone) return
  const what =
    section.type === 'team'
      ? `The photo of ${section.content.find(({ photo }) => photo === gone)!.name}`
      : `Image ${photosOf(section).indexOf(gone) + 1}`
  throw new Error(
    `${what} is no longer there. Remove it or choose another one.`,
  )
}

/** Saves what is in a section. `original` is what the change was made to: if
 * someone else saved since, theirs must not be overwritten. */
export const saveSection = (
  viewer: Viewer,
  jobId: string | null,
  section: Section,
  original: Section,
) =>
  change(viewer, jobId, async (sections, tx) => {
    const current = sections.find(({ type }) => type === section.type)!
    if (
      !isDeepStrictEqual(current.content, original.content) &&
      // Saved already, when only the answer was lost.
      !isDeepStrictEqual(current.content, section.content)
    ) {
      throw new Error(sectionChanged)
    }
    await checkPhotos(tx, viewer, section, photosOf(current))
    return sections.map((other) =>
      other === current ? { ...section, enabled: current.enabled } : other,
    )
  })

/** Whether a job shows sections of its own, or those of the careers page. Its own
 * stay stored. Without any, they start as a copy of the careers page's. */
export const chooseSections = (viewer: Viewer, jobId: string, own: boolean) =>
  getDb().transaction(async (tx) => {
    // Or a photo could be deleted while it is copied. Before the job, as in
    // `changeJobStatus`.
    if (own) await lockCareersPage(tx, viewer.orgId)
    const { hasOwnSections } = await lockJob(tx, viewer, jobId, 'editPost')
    if (own === hasOwnSections) return
    await tx.update(job).set({ hasOwnSections: own }).where(eq(job.id, jobId))
    if (!own || (await tx.$count(pageSection, isOfPage(viewer.orgId, jobId))))
      return
    const careers = await tx
      .select()
      .from(pageSection)
      .where(isOfPage(viewer.orgId, null))
    if (careers.length === 0) return
    // With the same photos: a file is deleted with the last section that has it.
    const fresh = { id: undefined, createdAt: undefined, updatedAt: undefined }
    await tx
      .insert(pageSection)
      .values(careers.map((row) => ({ ...row, ...fresh, jobId })))
  })

/** Remembers a photo before it is stored. Without a section that has it, it is
 * deleted after a day: see `deleteLeftoverFiles`. */
export async function addPhoto(
  { orgId, userId }: Viewer,
  id: string,
  sizeBytes: number,
) {
  const storageKey = `${orgId}/sections/${id}.webp`
  await getDb().insert(file).values({
    id,
    organizationId: orgId,
    uploadedBy: userId,
    storageKey,
    originalName: 'photo.webp',
    mimeType: 'image/webp',
    sizeBytes,
  })
  return storageKey
}

/** Where a photo is stored. Everyone may see it: only who gets the page knows the
 * id. With a company, only one of its own. */
export async function findPhotoKey(id: string, orgId?: string) {
  const [row] = await getDb()
    .select({ key: file.storageKey })
    .from(file)
    .where(
      and(
        eq(file.id, id),
        isPhoto,
        orgId ? eq(file.organizationId, orgId) : undefined,
      ),
    )
  return row?.key
}
