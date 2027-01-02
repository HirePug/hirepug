import { keepPreviousData, queryOptions } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { setResponseStatus } from '@tanstack/react-start/server'
import { z } from 'zod'
import { embedSnippet } from '#/lib/careers.ts'
import { automaticEmailSchema } from '#/lib/email-templates.ts'
import {
  closingFields,
  formTabSchema,
  jobActions,
  jobRoleSchema,
  jobSchema,
  jobStatuses,
  keysOf,
  newTeamMemberSchema,
  noClosingDate,
  questionSchema,
  stageNameSchema,
} from '#/lib/jobs.ts'
import type { JobStatus } from '#/lib/jobs.ts'
import { requireAdminEvenIfReadOnly, requireMember } from '#/lib/middleware.ts'
import { canManage } from '#/lib/schemas.ts'
import { embedScriptUrl } from '#/server/careers-url.ts'
import { careersUrl } from '#/server/db/custom-domains.ts'
import { getBilling } from '#/server/db/billing.ts'
import * as deletion from '#/server/db/deletion.ts'
import * as access from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import { getEnv } from '#/server/env.ts'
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
  .handler(({ data, context }) => jobs.listJobs(context.membership, data))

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
  .handler(async ({ data: { id }, context: { membership } }) => {
    const job = jobId.safeParse(id).success
      ? await jobs.findJob(membership, id)
      : undefined
    if (!job) throw notFound()
    const [rights, stages, automaticEmails, senders, questions, team] =
      await Promise.all([
        access.getRights(membership, id),
        jobs.listStages(membership, id),
        jobs.listAutomaticEmails(membership, id),
        access.listTeamSenders(membership, id),
        jobs.listQuestions(membership, id),
        access.listHiringTeam(membership, id),
      ])
    const { organizationId, createdBy, ...details } = job
    return {
      ...details,
      ...closingFields(job),
      /** What the viewer may do. The server checks it again with each change. */
      rights,
      canRemoveSample: job.isSample && canManage(membership.role),
      stages,
      /** Of its stages, and whose name they can carry. Both are empty for who may
       * not change the stages. */
      automaticEmails,
      senders,
      viewerId: membership.userId,
      questions,
      team,
      // Previews use the id and stay on this host, where people are signed in.
      publicUrl:
        job.status === 'open'
          ? `${await careersUrl(membership.slug)}/${job.slug}`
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

/** Shows that a job has no closing date, before the reload, which can fail. */
export const showNoClosingDate = (queryClient: QueryClient, id: string) =>
  queryClient.setQueryData(
    jobQuery(id).queryKey,
    (found) => found && { ...found, ...noClosingDate, closesAt: null },
  )

/** For the dialog. People to add, with their emails, only for who may do so. */
export const getHiringTeam = createServerFn()
  .middleware([requireMember])
  .validator(z.object({ jobId }))
  .handler(async ({ data, context: { membership } }) => {
    if (!(await jobs.findJob(membership, data.jobId))) throw notFound()
    return {
      orgId: membership.orgId,
      viewerId: membership.userId,
      canInvite: canManage(membership.role),
      emailIsSetUp: getEnv().EMAIL_DRIVER !== 'console',
      ...(await access.getHiringTeam(membership, data.jobId)),
    }
  })

export const hiringTeamQuery = (id: string) =>
  queryOptions({
    queryKey: [...jobQuery(id).queryKey, 'team'],
    queryFn: () => getHiringTeam({ data: { jobId: id } }),
  })

export const addToTeam = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(newTeamMemberSchema.extend({ jobId }))
  .handler(({ data, context }) =>
    access.addToTeam(context.membership, data.jobId, data.userId, data.role),
  )

/** The role Job lead goes from the lead until then to this person. */
export const changeTeamRole = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(z.object({ jobId, userId: z.uuid(), role: jobRoleSchema }))
  .handler(({ data, context }) =>
    access.changeTeamRole(
      context.membership,
      data.jobId,
      data.userId,
      data.role,
    ),
  )

export const removeFromTeam = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(z.object({ jobId, userId: z.uuid() }))
  .handler(({ data, context }) =>
    access.removeFromTeam(context.membership, data.jobId, data.userId),
  )

const withCleanDescription = (input: z.output<typeof jobSchema>) => ({
  ...input,
  description: sanitizeDescription(input.description),
})

export const createJob = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(jobSchema)
  .handler(({ data, context }) =>
    jobs.createJob(context.membership, withCleanDescription(data)),
  )

export const updateJob = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(z.object({ jobId, job: jobSchema, original: jobSchema }))
  .handler(async ({ data, context }) => {
    const saved = withCleanDescription(data.job)
    await jobs.updateJob(context.membership, data.jobId, saved, data.original)
    // What the form must send as `original` next time.
    return saved
  })

export const updateFormSettings = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(z.object({ jobId, settings: formTabSchema }))
  .handler(({ data, context }) =>
    jobs.updateFormSettings(context.membership, data.jobId, data.settings),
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
        context.membership,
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
    jobs.duplicateJob(context.membership, data.jobId),
  )

export const removeSampleData = createServerFn({ method: 'POST' })
  .middleware([requireAdminEvenIfReadOnly])
  .handler(({ context }) => deletion.removeSampleData(context.orgId))

/** Adds a stage, or renames the one with `stageId`. Returns its id. */
export const saveStage = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(stageNameSchema.extend({ jobId, stageId: z.uuid().optional() }))
  .handler(async ({ data, context }) => {
    if (!data.stageId) {
      return jobs.addStage(context.membership, data.jobId, data.name)
    }
    await jobs.renameStage(context.membership, data.stageId, data.name)
    return data.stageId
  })

export const saveStageScorecard = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  // The data layer checks the traits, for a message people can read.
  .validator(
    z.object({
      stageId: z.uuid(),
      traits: z.array(z.string()),
      original: z.array(z.string()),
    }),
  )
  .handler(({ data, context }) =>
    jobs.saveStageScorecard(
      context.membership,
      data.stageId,
      data.traits,
      data.original,
    ),
  )

export const saveStageEventTemplate = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(
    z.object({
      stageId: z.uuid(),
      eventTemplateId: z.uuid().nullable(),
      original: z.uuid().nullable(),
      isUndo: z.boolean().optional(),
    }),
  )
  .handler(({ data, context }) =>
    jobs.saveStageEventTemplate(
      context.membership,
      data.stageId,
      data.eventTemplateId,
      data.original,
      data.isUndo,
    ),
  )

export const saveAutomaticEmail = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(
    z.object({
      stageId: z.uuid(),
      email: automaticEmailSchema.nullable(),
      original: automaticEmailSchema.nullable(),
      /** For an Undo: what the change that it takes back returned. */
      undoKey: z.string().max(100).optional(),
    }),
  )
  .handler(({ data: { stageId, email, original, undoKey }, context }) =>
    jobs.saveAutomaticEmail(
      context.membership,
      stageId,
      email,
      original,
      undoKey,
    ),
  )

export const deleteStage = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(
    z.object({ jobId, stageId: z.uuid(), moveTo: z.uuid().optional() }),
  )
  .handler(({ data, context }) =>
    jobs.deleteStage(context.membership, data.jobId, data.stageId, data.moveTo),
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
      context.membership,
      data.jobId,
      data.questionId,
      data.question,
    ),
  )

export const deleteQuestion = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(z.object({ jobId, questionId: z.uuid() }))
  .handler(({ data, context }) =>
    jobs.deleteQuestion(context.membership, data.jobId, data.questionId),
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
    jobs.reorder(context.membership, data.jobId, data.list, data.ids),
  )
