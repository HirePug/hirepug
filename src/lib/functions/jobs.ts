import { keepPreviousData, queryOptions } from '@tanstack/react-query'
import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { setResponseStatus } from '@tanstack/react-start/server'
import { z } from 'zod'
import { embedSnippet } from '#/lib/careers.ts'
import {
  closingFields,
  formSettingsSchema,
  jobActions,
  jobSchema,
  jobStatuses,
  keysOf,
  questionSchema,
  stageNameSchema,
} from '#/lib/jobs.ts'
import type { JobStatus } from '#/lib/jobs.ts'
import { requireMember } from '#/lib/middleware.ts'
import { careersUrl, embedScriptUrl } from '#/server/careers-url.ts'
import { getBilling } from '#/server/db/billing.ts'
import * as jobs from '#/server/db/jobs.ts'
import { sanitizeDescription } from '#/server/sanitize.ts'

const jobId = z.uuid()

/**
 * Every query about jobs and applications starts with this, so one change
 * refreshes them all.
 */
export const jobsKey = ['jobs']

export const listJobs = createServerFn()
  .middleware([requireMember])
  .validator(
    z.object({
      status: z.enum(keysOf(jobStatuses)),
      q: z.string().max(200),
      department: z.string().max(120),
    }),
  )
  .handler(({ data, context }) => jobs.listJobs(context.orgId, data))

export const jobsQuery = (filter: {
  status: JobStatus
  q: string
  department: string
}) =>
  queryOptions({
    queryKey: [...jobsKey, 'list', filter],
    queryFn: () => listJobs({ data: filter }),
    placeholderData: keepPreviousData,
  })

export const getJob = createServerFn()
  .middleware([requireMember])
  .validator(z.object({ id: z.string() }))
  .handler(async ({ data: { id }, context: { orgId, membership } }) => {
    const job = jobId.safeParse(id).success
      ? await jobs.findJob(orgId, id)
      : undefined
    if (!job) throw notFound()
    const [stages, questions] = await Promise.all([
      jobs.listStages(orgId, id),
      jobs.listQuestions(orgId, id),
    ])
    const { organizationId, createdBy, ...details } = job
    return {
      ...details,
      ...closingFields(job),
      stages,
      questions,
      // Previews use the id and stay on this host, where people are signed in.
      publicUrl:
        job.status === 'open'
          ? careersUrl(membership.slug, job.slug!)
          : `/jobs/${membership.slug}/${job.id}`,
      // Public, unlike the careers settings: every member may share a job.
      embedCode: embedSnippet(embedScriptUrl(), { org: membership.slug }),
    }
  })

export const jobQuery = (id: string) =>
  queryOptions({
    queryKey: [...jobsKey, id],
    queryFn: () => getJob({ data: { id } }),
  })

const withCleanDescription = (input: z.output<typeof jobSchema>) => ({
  ...input,
  description: sanitizeDescription(input.description),
})

export const createJob = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(jobSchema)
  .handler(({ data, context }) =>
    jobs.createJob(context.orgId, context.user.id, withCleanDescription(data)),
  )

export const updateJob = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(z.object({ jobId, job: jobSchema, original: jobSchema }))
  .handler(async ({ data, context }) => {
    const saved = withCleanDescription(data.job)
    await jobs.updateJob(context.orgId, data.jobId, saved, data.original)
    // What the form must send as `original` next time.
    return saved
  })

export const updateFormSettings = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(z.object({ jobId, settings: formSettingsSchema }))
  .handler(({ data, context }) =>
    jobs.updateFormSettings(context.orgId, data.jobId, data.settings),
  )

export const changeJobStatus = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(
    z.object({
      jobId,
      action: z.enum(keysOf(jobActions)),
    }),
  )
  .handler(async ({ data, context }) => {
    const billing = await getBilling(context.orgId)
    try {
      return await jobs.changeJobStatus(
        context.orgId,
        data.jobId,
        data.action,
        billing?.openJobLimit ?? null,
      )
    } catch (error) {
      if (error instanceof jobs.OpenJobLimitError) setResponseStatus(402)
      throw error
    }
  })

export const duplicateJob = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(z.object({ jobId }))
  .handler(({ data, context }) =>
    jobs.duplicateJob(context.orgId, context.user.id, data.jobId),
  )

/** Adds a stage, or renames the one with `stageId`. Returns its id. */
export const saveStage = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(stageNameSchema.extend({ jobId, stageId: z.uuid().optional() }))
  .handler(async ({ data, context }) => {
    if (!data.stageId) {
      return jobs.addStage(context.orgId, data.jobId, data.name)
    }
    await jobs.renameStage(context.orgId, data.stageId, data.name)
    return data.stageId
  })

export const deleteStage = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(
    z.object({ jobId, stageId: z.uuid(), moveTo: z.uuid().optional() }),
  )
  .handler(({ data, context }) =>
    jobs.deleteStage(
      context.orgId,
      context.user.id,
      data.jobId,
      data.stageId,
      data.moveTo,
    ),
  )

export const saveQuestion = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(
    z.object({
      jobId,
      questionId: z.uuid().optional(),
      question: questionSchema,
    }),
  )
  .handler(({ data, context }) =>
    jobs.saveQuestion(
      context.orgId,
      data.jobId,
      data.questionId,
      data.question,
    ),
  )

export const deleteQuestion = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(z.object({ jobId, questionId: z.uuid() }))
  .handler(({ data, context }) =>
    jobs.deleteQuestion(context.orgId, data.jobId, data.questionId),
  )

export const reorder = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(
    z.object({
      jobId,
      list: z.enum(['stages', 'questions']),
      ids: z.array(z.uuid()).max(500),
    }),
  )
  .handler(({ data, context }) =>
    jobs.reorder(context.orgId, data.jobId, data.list, data.ids),
  )
