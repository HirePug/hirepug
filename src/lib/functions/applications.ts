import { keepPreviousData, queryOptions } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import {
  PAGE_SIZE,
  addCandidateSchema,
  applicationFilterSchema,
  applicationTabSchema,
  candidateSchema,
  noteSchema,
  rejectSchema,
  reviewDraftSchema,
  reviewSchema,
} from '#/lib/application.ts'
import type { ApplicationFilter } from '#/lib/application.ts'
import { MAX_SHOWN, applicationSorts } from '#/lib/application-sort.ts'
import type { ApplicationSort } from '#/lib/application-sort.ts'
import { emailSchema, sendAtSchema } from '#/lib/email-templates.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { interviewSchema } from '#/lib/interviews.ts'
import { isRefusal } from '#/lib/jobs.ts'
import { requireMember, requireMemberEvenIfReadOnly } from '#/lib/middleware.ts'
import { isUuid } from '#/lib/schemas.ts'
import { readResume, saveApplication } from '#/server/applications.ts'
import * as applications from '#/server/db/applications.ts'
import { findEmailsLeft } from '#/server/db/billing.ts'
import * as emails from '#/server/db/emails.ts'
import * as feedback from '#/server/db/feedback.ts'
import { listJobTeam, listSenders } from '#/server/db/job-access.ts'
import { findJob } from '#/server/db/jobs.ts'
import * as reviews from '#/server/db/reviews.ts'
import { getEnv } from '#/server/env.ts'

const id = z.uuid()
const DAY = 86_400_000

export const getPipeline = createServerFn()
  .middleware([requireMember])
  .validator(z.object({ jobId: id }))
  .handler(async ({ data: { jobId }, context: { membership } }) => {
    const cards = await applications.listPipeline(membership, jobId)
    // Or the board looks empty to someone who was taken off the job.
    if (cards.length === 0 && !(await findJob(membership, jobId))) {
      throw notFound()
    }
    return cards
  })

export const pipelineQuery = (jobId: string) =>
  queryOptions({
    queryKey: [...jobsKey, jobId, 'pipeline'],
    queryFn: () => getPipeline({ data: { jobId } }),
  })

export const listApplications = createServerFn()
  .middleware([requireMember])
  .validator(
    applicationFilterSchema.extend({
      jobId: id.optional(),
      tab: applicationTabSchema.optional(),
      size: z.int().min(1).max(MAX_SHOWN).optional(),
      sort: z
        .object({ by: z.enum(applicationSorts), dir: z.enum(['asc', 'desc']) })
        .optional(),
      withIds: z.boolean().optional(),
    }),
  )
  .handler(({ data, context }) =>
    applications.listApplications(context.membership, data),
  )

export const applicationsQuery = ({
  q,
  stage,
  status,
  page,
  jobId,
  tab,
  size,
  sort,
  withIds,
}: ApplicationFilter & {
  jobId?: string
  tab?: string
  size?: number
  sort?: ApplicationSort
  withIds?: boolean
}) => {
  const filter = { q, stage, status, page, jobId, tab, size, sort, withIds }
  return queryOptions({
    queryKey: [...jobsKey, 'applications', filter],
    queryFn: () => listApplications({ data: filter }),
    placeholderData: keepPreviousData,
  })
}

export const listJobStages = createServerFn()
  .middleware([requireMember])
  .handler(({ context }) => applications.listJobStages(context.membership))

export const jobStagesQuery = queryOptions({
  queryKey: [...jobsKey, 'stages'],
  queryFn: () => listJobStages(),
})

export const getApplication = createServerFn()
  .middleware([requireMember])
  .validator(z.object({ id: z.string() }))
  .handler(async ({ data, context }) => {
    const application = isUuid(data.id)
      ? await applications.findApplication(context.membership, data.id)
      : undefined
    if (!application) throw notFound()
    const [stageReviews, interviews, team, senders, emailsLeft] =
      await Promise.all([
        reviews.listReviews(context.membership, data.id),
        feedback.listInterviews(context.membership, data.id),
        listJobTeam(context.orgId, application.job.id),
        listSenders(context.membership, application.job.id),
        findEmailsLeft(context.orgId),
      ])
    return {
      ...application,
      reviews: stageReviews,
      interviews,
      team: team.map((person) => ({ id: person.id, name: person.name })),
      /** Whose name an email to the candidate can carry, the viewer first. */
      senders,
      viewerId: context.user.id,
      company: context.membership.name,
      /** Or answers go to the inbox of whoever wrote. */
      receivesAnswers: getEnv().INBOUND_DOMAIN !== undefined,
      /** To candidates, today. Null: there is no limit. */
      emailsLeft,
    }
  })
export type ApplicationDetails = Awaited<ReturnType<typeof getApplication>>

export const applicationQuery = (applicationId: string) =>
  queryOptions({
    queryKey: [...jobsKey, 'application', applicationId],
    queryFn: () => getApplication({ data: { id: applicationId } }),
    // Shows when the worker has sent an email, also a scheduled one.
    refetchInterval: ({ state }) => {
      const waits = (state.data?.emails ?? []).flatMap(
        ({ status, scheduledFor }) =>
          status === 'queued'
            ? 0
            : status === 'scheduled' && scheduledFor
              ? scheduledFor.getTime() - Date.now()
              : [],
      )
      // Browsers cannot count further than 24 days.
      return (
        waits.length > 0 && Math.min(Math.max(3000, Math.min(...waits)), DAY)
      )
    },
  })

export const getCandidate = createServerFn()
  .middleware([requireMember])
  .validator(z.object({ id: z.string() }))
  .handler(async ({ data, context }) => {
    const candidate = isUuid(data.id)
      ? await applications.findCandidate(context.membership, data.id)
      : undefined
    if (!candidate) throw notFound()
    return {
      ...candidate,
      emails: await applications.listCandidateEmails(
        context.membership,
        candidate.id,
      ),
    }
  })

export const candidateQuery = (candidateId: string) =>
  queryOptions({
    queryKey: [...jobsKey, 'candidate', candidateId],
    queryFn: () => getCandidate({ data: { id: candidateId } }),
  })

/** Changes one or more applications. Returns how many really changed. */
export const changeApplications = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(
    z.object({
      ids: z.array(id).min(1).max(PAGE_SIZE),
      change: z.discriminatedUnion('action', [
        z.object({ action: z.literal('move'), stageId: id }),
        rejectSchema.extend({
          action: z.literal('reject'),
          email: emailSchema.optional(),
        }),
        z.object({ action: z.literal('withdraw') }),
        z.object({ action: z.literal('restore') }),
        rejectSchema
          .pick({ reasonId: true })
          .extend({ action: z.literal('change_reason') }),
      ]),
    }),
  )
  .handler(({ data: { ids, change }, context }) =>
    applications.changeApplications(
      context.membership,
      ids,
      change.action === 'reject'
        ? {
            action: 'reject',
            reasonId: change.reasonId || undefined,
            details: change.details || undefined,
            email: change.email,
          }
        : change.action === 'change_reason'
          ? { ...change, reasonId: change.reasonId || undefined }
          : change,
    ),
  )
export type ApplicationChange = Parameters<
  typeof changeApplications
>[0]['data']['change']

const changedFirst = 'Someone else changed this application first.'

/** Whether the server would refuse the same change again. */
export const isFinalRefusal = (message: string) =>
  isRefusal(message) ||
  [
    changedFirst,
    'This stage does not exist. Reload the page.',
    'You are not a member of an organization.',
  ].includes(message)

/** The same for one application. Fails when a teammate was faster. */
export async function changeApplication(
  applicationId: string,
  change: ApplicationChange,
) {
  const changed = await changeApplications({
    data: { ids: [applicationId], change },
  })
  if (!changed) {
    throw new Error(changedFirst)
  }
}

const fromForm =
  <T extends z.ZodType>(schema: T) =>
  (data: unknown) => {
    if (!(data instanceof FormData)) throw new Error('Expected a form.')
    return schema.parse(Object.fromEntries(data))
  }

export const addCandidate = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(fromForm(addCandidateSchema.extend({ jobId: id })))
  .handler(async ({ data: { jobId, resume, sourceId, ...input }, context }) =>
    saveApplication(context.orgId, jobId, {
      ...input,
      source: { id: sourceId || undefined },
      resume: await readResume(resume),
      coverLetter: null,
      consentGivenAt: null,
      answers: [],
      addedBy: context.membership,
    }),
  )

export const updateCandidate = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(fromForm(candidateSchema.extend({ candidateId: id })))
  .handler(({ data: { candidateId, ...input }, context }) =>
    applications.updateCandidate(context.membership, candidateId, input),
  )

export const sendCandidateEmail = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(
    emailSchema.extend({
      applicationId: id,
      sendAs: id.optional(),
      sendAt: sendAtSchema.optional(),
    }),
  )
  .handler(({ data: { applicationId, sendAs, sendAt, ...text }, context }) =>
    emails.sendCandidateEmail(
      context.membership,
      applicationId,
      text,
      sendAs,
      sendAt,
    ),
  )

const scheduled = z.object({ applicationId: id, emailId: id })

export const editScheduledEmail = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(
    emailSchema.extend({
      ...scheduled.shape,
      sendAs: id.optional(),
      sendAt: sendAtSchema,
      savedAt: z.date(),
    }),
  )
  .handler(
    ({
      data: { applicationId, emailId, sendAs, sendAt, savedAt, ...text },
      context,
    }) =>
      emails.editScheduledEmail(
        context.membership,
        applicationId,
        emailId,
        savedAt,
        text,
        sendAt,
        sendAs,
      ),
  )

export const sendScheduledNow = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(scheduled)
  .handler(({ data: { applicationId, emailId }, context }) =>
    emails.sendScheduledNow(context.membership, applicationId, emailId),
  )

export const cancelScheduledEmail = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(scheduled)
  .handler(({ data: { applicationId, emailId }, context }) =>
    emails.cancelScheduledEmail(context.membership, applicationId, emailId),
  )

// More at once than anyone reads. The page marks the others after these.
const MAX_READ = 500

export const markEmailsRead = createServerFn({ method: 'POST' })
  .middleware([requireMemberEvenIfReadOnly])
  .validator(
    z.object({
      applicationId: id,
      emailIds: z
        .array(id)
        .min(1)
        .transform((ids) => ids.slice(0, MAX_READ)),
    }),
  )
  .handler(({ data: { applicationId, emailIds }, context }) =>
    applications.markEmailsRead(context.membership, applicationId, emailIds),
  )

/** Shows emails as read in what the browser remembers. After the last new one,
 * the "New email" mark of the application goes from the lists too, so that it is
 * gone at once on the way back to them. */
export function showAsRead(
  queryClient: QueryClient,
  applicationId: string,
  emailIds: string[],
) {
  const clearEmails = <T extends { id: string; isUnread: boolean }>(
    rows: T[],
  ) =>
    rows.map((row) =>
      emailIds.includes(row.id) ? { ...row, isUnread: false } : row,
    )
  const application = queryClient.setQueryData(
    applicationQuery(applicationId).queryKey,
    (found) => found && { ...found, emails: clearEmails(found.emails) },
  )
  const allRead = application?.emails.every((email) => !email.isUnread)
  const clear = <T extends { id: string; hasNewEmail: boolean }>(rows: T[]) =>
    rows.map((row) =>
      allRead && row.id === applicationId
        ? { ...row, hasNewEmail: false }
        : row,
    )
  queryClient.setQueriesData<Awaited<ReturnType<typeof getPipeline>>>(
    { predicate: ({ queryKey }) => queryKey.at(-1) === 'pipeline' },
    (cards) => cards && clear(cards),
  )
  queryClient.setQueriesData<Awaited<ReturnType<typeof listApplications>>>(
    { queryKey: [...jobsKey, 'applications'] },
    (result) => result && { ...result, rows: clear(result.rows) },
  )
  queryClient.setQueriesData<Awaited<ReturnType<typeof getCandidate>>>(
    { queryKey: [...jobsKey, 'candidate'] },
    (person) =>
      person && {
        ...person,
        applications: clear(person.applications),
        emails: clearEmails(person.emails),
      },
  )
  // Also for what was on its way by then. But not while someone moves a card:
  // that reloads everything itself, and before it is saved the card would jump.
  if (queryClient.isMutating() === 0) {
    void queryClient.invalidateQueries({ queryKey: jobsKey })
  }
}

/** Adds a note, or changes the one with `noteId`. */
export const saveNote = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(
    noteSchema.extend({
      applicationId: id,
      noteId: id.optional(),
      isPrivate: z.boolean(),
    }),
  )
  .handler(({ data: { applicationId, noteId, body, isPrivate }, context }) =>
    noteId
      ? feedback.updateNote(context.membership, noteId, body, isPrivate)
      : feedback.addNote(context.membership, applicationId, body, isPrivate),
  )

export const deleteNote = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(z.object({ noteId: id }))
  .handler(({ data, context }) =>
    feedback.deleteNote(context.membership, data.noteId),
  )

const reviewed = z.object({ applicationId: id, stageId: id })

/** Submits the viewer's review for a stage, or changes the submitted one. */
export const saveReview = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(reviewed.extend(reviewSchema.shape))
  .handler(({ data: { applicationId, stageId, ...input }, context }) =>
    reviews.saveReview(context.membership, applicationId, stageId, input),
  )

export const saveReviewDraft = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(reviewed.extend(reviewDraftSchema.shape))
  .handler(({ data: { applicationId, stageId, ...input }, context }) =>
    reviews.saveDraft(context.membership, applicationId, stageId, input),
  )

export const skipReview = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(reviewed)
  .handler(({ data: { applicationId, stageId }, context }) =>
    reviews.skipReview(context.membership, applicationId, stageId),
  )

/** Shows the reviews that came with the answer to a save. */
export function showReviews(
  queryClient: QueryClient,
  applicationId: string,
  saved: ApplicationDetails['reviews'],
) {
  const { queryKey } = applicationQuery(applicationId)
  queryClient.setQueryData(
    queryKey,
    (found) => found && { ...found, reviews: saved },
  )
  // What is on its way may have been read before the save.
  if (queryClient.isFetching({ queryKey }) > 0) {
    void queryClient.invalidateQueries({ queryKey })
  }
}

/** Adds an interview, or changes the one with `interviewId`. */
export const saveInterview = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(
    interviewSchema.extend({
      applicationId: id,
      interviewId: id.optional(),
      interviewerIds: z.array(id).max(100),
      sendEmail: z.boolean(),
    }),
  )
  .handler(({ data: { applicationId, interviewId, ...input }, context }) =>
    feedback.saveInterview(
      context.membership,
      applicationId,
      interviewId,
      input,
    ),
  )

export const closeInterview = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(
    z.object({
      applicationId: id,
      interviewId: id,
      status: z.enum(['completed', 'canceled']),
    }),
  )
  .handler(({ data, context }) =>
    feedback.closeInterview(
      context.membership,
      data.applicationId,
      data.interviewId,
      data.status,
    ),
  )

export const listUpcomingInterviews = createServerFn()
  .middleware([requireMember])
  .handler(({ context }) => feedback.listUpcomingInterviews(context.membership))

export const upcomingInterviewsQuery = queryOptions({
  queryKey: [...jobsKey, 'interviews'],
  queryFn: () => listUpcomingInterviews(),
})
