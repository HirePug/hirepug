import { queryOptions } from '@tanstack/react-query'
import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { jobQuery } from '#/lib/functions/jobs.ts'
import { requireAdmin, requireMember } from '#/lib/middleware.ts'
import {
  MAX_PHOTO_BYTES,
  listSectionSchema,
  photoTooLarge,
  sectionTypeSchema,
} from '#/lib/page-sections.ts'
import { videoAddress } from '#/lib/video.ts'
import { findJob } from '#/server/db/jobs.ts'
import * as sections from '#/server/db/page-sections.ts'
import { allowPhotoUpload } from '#/server/db/rate-limit.ts'
import { storePhoto } from '#/server/section-image.ts'
import * as video from '#/server/video-poster.ts'

export const getCareersSections = createServerFn()
  .middleware([requireAdmin])
  .handler(({ context }) => sections.getSections(context.membership, null))

export const careersSectionsQuery = queryOptions({
  queryKey: ['page-sections'],
  queryFn: () => getCareersSections(),
})

export const getJobSections = createServerFn()
  .middleware([requireMember])
  .validator(z.object({ jobId: z.uuid() }))
  .handler(async ({ data, context: { membership, orgId } }) => {
    const job = await findJob(membership, data.jobId)
    if (!job) throw notFound()
    const own = await sections.getSections(membership, job.id)
    const careers = await sections.listSections(orgId, null)
    return {
      hasOwn: job.hasOwnSections,
      own,
      /** What the job shows without its own: those that are on. */
      careers: careers
        .filter(({ enabled }) => enabled)
        .map(({ type, content }) => ({ type, isEmpty: content.length === 0 })),
    }
  })

/** Below the job's own, so that whatever loads the job again loads this too. */
export const jobSectionsQuery = (jobId: string) =>
  queryOptions({
    queryKey: [...jobQuery(jobId).queryKey, 'sections'],
    queryFn: () => getJobSections({ data: { jobId } }),
  })

// Below, `jobId` is null for the careers page. The data layer checks who may
// change which.
const jobId = z.uuid().nullable()

export const switchSection = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(z.object({ jobId, type: sectionTypeSchema, enabled: z.boolean() }))
  .handler(({ data, context }) =>
    sections.switchSection(
      context.membership,
      data.jobId,
      data.type,
      data.enabled,
    ),
  )

export const reorderSections = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(z.object({ jobId, types: z.array(sectionTypeSchema).max(50) }))
  .handler(({ data, context }) =>
    sections.reorderSections(context.membership, data.jobId, data.types),
  )

/** Given the schema itself, Start would answer with all issues as JSON. */
const firstIssueOf =
  <T extends z.ZodType>(schema: T) =>
  (data: z.input<T>) => {
    const { data: change, error } = schema.safeParse(data)
    if (error) throw new Error(error.issues[0]!.message)
    return change
  }

const sectionChange = z.object({
  jobId,
  section: listSectionSchema,
  original: listSectionSchema,
})

export const saveSection = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(firstIssueOf(sectionChange))
  .handler(({ data, context }) =>
    sections.saveSection(
      context.membership,
      data.jobId,
      data.section,
      data.original,
    ),
  )

const videoChange = z.object({
  jobId,
  /** Empty to remove the video. */
  address: videoAddress,
  original: videoAddress,
})

export const saveVideo = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(firstIssueOf(videoChange))
  .handler(({ data, context }) =>
    video.saveVideo(
      context.membership,
      data.jobId,
      data.address,
      data.original,
    ),
  )

export const chooseSections = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(z.object({ jobId: z.uuid(), own: z.boolean() }))
  .handler(({ data, context }) =>
    sections.chooseSections(context.membership, data.jobId, data.own),
  )

/** Stores a photo for a section that is saved later. Returns its id. The form has
 * the `photo`, and `jobId` for a job's own sections. */
export const uploadPhoto = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator((data: FormData) => {
    const photo = data.get('photo')
    if (!(photo instanceof File)) throw new Error('Choose an image.')
    if (photo.size > MAX_PHOTO_BYTES) throw new Error(photoTooLarge)
    return { photo, jobId: jobId.parse(data.get('jobId')) }
  })
  .handler(async ({ data, context: { membership } }) => {
    await sections.checkEditor(membership, data.jobId)
    if (!(await allowPhotoUpload(membership.userId))) {
      throw new Error(
        'Too many uploads in a short time. Try again in a few minutes.',
      )
    }
    return storePhoto(
      membership,
      new Uint8Array(await data.photo.arrayBuffer()),
    )
  })
