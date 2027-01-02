import {
  infiniteQueryOptions,
  keepPreviousData,
  queryOptions,
} from '@tanstack/react-query'
import type { QueryClient, QueryKey } from '@tanstack/react-query'
import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import {
  EMAILS_AT_ONCE,
  PAGE_SIZE,
  addCandidateSchema,
  applicationFilterSchema,
  applicationTabSchema,
  attachmentSchema,
  candidateSchema,
  pageNumberSchema,
  rejectSchema,
  reviewDraftSchema,
  reviewSchema,
  saveNoteSchema,
} from '#/lib/application.ts'
import type { ApplicationConditions } from '#/lib/application.ts'
import { MAX_SHOWN, applicationSorts } from '#/lib/application-sort.ts'
import type { ApplicationSort } from '#/lib/application-sort.ts'
import { emailSchema, requestIdSchema } from '#/lib/email-templates.ts'
import { fetchWholeAnswer, readForm, toForm } from '#/lib/form-data.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { interviewSchema, startedFromSchema } from '#/lib/interviews.ts'
import { isRefusal } from '#/lib/jobs.ts'
import { requireMember, requireMemberEvenIfReadOnly } from '#/lib/middleware.ts'
import { eventPlaceSchema, eventViewSchema } from '#/lib/schedule.ts'
import type { EventPlace, EventView } from '#/lib/schedule.ts'
import { isUuid } from '#/lib/schemas.ts'
import { readResume, saveApplication } from '#/server/applications.ts'
import * as applications from '#/server/db/applications.ts'
import { findEmailsLeft } from '#/server/db/billing.ts'
import * as emails from '#/server/db/emails.ts'
import * as feedback from '#/server/db/feedback.ts'
import { listJobTeam, listSenders } from '#/server/db/job-access.ts'
import { findJob } from '#/server/db/jobs.ts'
import * as notifications from '#/server/db/notifications.ts'
import * as reviews from '#/server/db/reviews.ts'
import { withUploads } from '#/server/email-files.ts'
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
      page: pageNumberSchema,
      jobId: id.optional(),
      tab: applicationTabSchema.optional(),
      timeZone: interviewSchema.shape.timeZone.optional(),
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

export const applicationsQuery = (
  filter: ApplicationConditions & {
    page: number
    size?: number
    sort?: ApplicationSort
    withIds?: boolean
  },
) =>
  queryOptions({
    queryKey: [...jobsKey, 'applications', filter],
    queryFn: () => listApplications({ data: filter }),
    placeholderData: keepPreviousData,
  })

export const listJobStages = createServerFn()
  .middleware([requireMember])
  .handler(({ context }) => applications.listJobStages(context.membership))

export const jobStagesQuery = queryOptions({
  queryKey: [...jobsKey, 'stages'],
  queryFn: () => listJobStages(),
})

/** For a page with emails: which of them it has, see `knownEmails`. */
const pageSchema = z.object({ id: z.string(), known: z.array(id) })

export const getApplication = createServerFn()
  .middleware([requireMember])
  .validator(pageSchema)
  .handler(async ({ data, context }) => {
    if (!isUuid(data.id)) throw notFound()
    const newestUnread = await notifications.findNewestUnread(
      context.membership,
      data.id,
    )
    const application = await applications.findApplication(
      context.membership,
      data.id,
      data.known,
    )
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
      /** The newest notification about what is here, when it is unread. */
      newestUnread,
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

export type ApplicationEmail = ApplicationDetails['emails'][number]
type WithEmails = { emails: ApplicationEmail[] }

/** The one after which `listOlderEmails` goes on. */
export const oldestEmail = (
  loaded: ApplicationEmail[],
  applicationId: string,
) =>
  loaded
    .filter(
      (email) =>
        email.applicationId === applicationId && email.status !== 'scheduled',
    )
    .at(-1)

/** Which emails a page has, so that a reload brings them again with all newer
 * ones: the oldest of each application. */
function knownEmails(queryClient: QueryClient, queryKey: QueryKey) {
  const loaded = queryClient.getQueryData<WithEmails>(queryKey)?.emails ?? []
  // The last one of each application stays in the map.
  const oldest = new Map(
    loaded
      .filter(({ status }) => status !== 'scheduled')
      .map((email) => [email.applicationId, email.id]),
  )
  return [...oldest.values()]
}

/** Loads a page that the browser has no data for yet. What is on its way then may
 * have been read before a save, and invalidating does not ask for it again. So
 * this does, when a save has ended meanwhile. */
async function loadPage<T>(
  queryClient: QueryClient,
  queryKey: QueryKey,
  ask: () => Promise<T>,
) {
  const query = queryClient.getQueryCache().find({ queryKey })
  if (!query || query.state.data !== undefined) return ask()
  for (;;) {
    // Also left by an earlier load that failed.
    query.setState({ isInvalidated: false })
    const answer = await ask()
    if (!query.state.isInvalidated) return answer
  }
}

export const applicationQuery = (applicationId: string) =>
  queryOptions({
    queryKey: [...jobsKey, 'application', applicationId],
    queryFn: ({ client, queryKey }) =>
      loadPage(client, queryKey, () =>
        getApplication({
          data: { id: applicationId, known: knownEmails(client, queryKey) },
        }),
      ),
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
  .validator(pageSchema)
  .handler(async ({ data, context }) => {
    const candidate = isUuid(data.id)
      ? await applications.findCandidate(context.membership, data.id)
      : undefined
    if (!candidate) throw notFound()
    return {
      ...candidate,
      ...(await applications.listCandidateEmails(
        context.membership,
        candidate.id,
        data.known,
      )),
    }
  })

export const candidateQuery = (candidateId: string) =>
  queryOptions({
    queryKey: [...jobsKey, 'candidate', candidateId],
    queryFn: ({ client, queryKey }) =>
      loadPage(client, queryKey, () =>
        getCandidate({
          data: { id: candidateId, known: knownEmails(client, queryKey) },
        }),
      ),
  })

export const getOlderEmails = createServerFn()
  .middleware([requireMember])
  .validator(z.object({ applicationId: id, oldestId: id }))
  .handler(({ data: { applicationId, oldestId }, context }) =>
    applications.listOlderEmails(context.membership, applicationId, oldestId),
  )

/** Adds the emails before `oldest` to what the browser remembers of a page. */
export function addOlderEmails(
  queryClient: QueryClient,
  queryKey: QueryKey,
  oldest: ApplicationEmail,
  older: ApplicationEmail[],
) {
  queryClient.setQueryData<WithEmails>(queryKey, (found) =>
    // Not when they are there by now, or `oldest` is not: that leaves a gap.
    found && oldestEmail(found.emails, oldest.applicationId)?.id === oldest.id
      ? { ...found, emails: [...found.emails, ...older] }
      : found,
  )
  // What is on its way was asked for without them.
  if (queryClient.isFetching({ queryKey }) > 0) {
    void queryClient.invalidateQueries({ queryKey })
  }
}

/** For a page that closes: leaves only the emails that it starts with. */
export function forgetOlderEmails(
  queryClient: QueryClient,
  queryKey: QueryKey,
) {
  const found = queryClient.getQueryData<WithEmails>(queryKey)
  if (!found) return
  const isOutdated =
    queryClient.isFetching({ queryKey }) > 0 ||
    queryClient.getQueryState(queryKey)?.isInvalidated
  // What is on its way was asked for with the older ones. It can also be from
  // before a save that ends later, and would count as new all the same. This
  // also takes back what changed here meanwhile, so `found` was read before.
  void queryClient.cancelQueries({ queryKey })
  const kept = new Map<string, number>()
  const newest = found.emails.filter(({ applicationId, status }) => {
    if (status === 'scheduled') return true
    const count = (kept.get(applicationId) ?? 0) + 1
    kept.set(applicationId, count)
    return count <= EMAILS_AT_ONCE
  })
  queryClient.setQueryData<WithEmails>(queryKey, { ...found, emails: newest })
  // Otherwise what was just set counts as new, and is not loaded again.
  if (isOutdated) {
    void queryClient.invalidateQueries({ queryKey, refetchType: 'none' })
  }
}

const emailWithFiles = emailSchema.extend({ files: z.array(attachmentSchema) })

const changeSchema = z.object({
  ids: z.array(id).min(1).max(PAGE_SIZE),
  change: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('move'),
      stageId: id,
      isUndo: z.boolean().optional(),
    }),
    rejectSchema.extend({
      action: z.literal('reject'),
      email: emailWithFiles.optional(),
    }),
    z.object({ action: z.literal('withdraw') }),
    z.object({ action: z.literal('restore') }),
    rejectSchema
      .pick({ reasonId: true })
      .extend({ action: z.literal('change_reason') }),
  ]),
})
export type ApplicationChange = z.input<typeof changeSchema>['change']

const changeWithForm = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator((form: unknown) => changeSchema.parse(readForm(form)))
  .handler(({ data: { ids, change }, context: { membership } }) => {
    if (change.action !== 'reject') {
      return applications.changeApplications(
        membership,
        ids,
        change.action === 'change_reason'
          ? { ...change, reasonId: change.reasonId || undefined }
          : change,
      )
    }
    const { reasonId, details, email } = change
    return withUploads(membership, email?.files ?? [], (files) =>
      applications.changeApplications(membership, ids, {
        action: 'reject',
        reasonId: reasonId || undefined,
        details: details || undefined,
        email: email && { ...email, files },
      }),
    )
  })

/** Changes one or more applications. Returns how many really changed, and which
 * automatic emails that started. */
export const changeApplications = async ({
  data,
}: {
  data: z.input<typeof changeSchema>
}) => changeWithForm({ data: await toForm(data) })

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
  const result = await changeApplications({
    data: { ids: [applicationId], change },
  })
  if (!result.changed) {
    throw new Error(changedFirst)
  }
  return result
}

/** Checks what a form without lists sends. */
export const fromForm =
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

/** Adds someone the team knows to another job. Nobody gets an email. */
export const addToJob = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(
    z.object({ jobId: id, candidateId: id, applicationId: id.optional() }),
  )
  .handler(({ data, context }) =>
    applications.addToJob(context.membership, data),
  )

export const updateCandidate = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(fromForm(candidateSchema.extend({ candidateId: id })))
  .handler(({ data: { candidateId, ...input }, context }) =>
    applications.updateCandidate(context.membership, candidateId, input),
  )

const newEmailSchema = emailWithFiles.extend({
  applicationId: id,
  sendAs: id.optional(),
  // Text in a form.
  sendAt: z.coerce.date<Date>().optional(),
  requestId: requestIdSchema,
})

const sendWithForm = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator((form: unknown) => newEmailSchema.parse(readForm(form)))
  .handler(
    ({
      data: {
        applicationId,
        sendAs,
        sendAt,
        requestId,
        files: attached,
        ...text
      },
      context: { membership },
    }) =>
      withUploads(membership, attached, (files) =>
        emails.sendCandidateEmail(
          membership,
          applicationId,
          { ...text, files },
          sendAs,
          sendAt,
          requestId,
        ),
      ),
  )

export const sendCandidateEmail = async ({
  data,
}: {
  data: z.input<typeof newEmailSchema>
}) => sendWithForm({ data: await toForm(data), fetch: fetchWholeAnswer })

const scheduled = z.object({ applicationId: id, emailId: id })

const editedEmailSchema = emailWithFiles.extend({
  ...scheduled.shape,
  sendAs: id.optional(),
  sendAt: z.coerce.date<Date>(),
  savedAt: z.coerce.date<Date>(),
})

const editWithForm = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator((form: unknown) => editedEmailSchema.parse(readForm(form)))
  .handler(
    ({
      data: { applicationId, emailId, sendAs, sendAt, savedAt, ...email },
      context: { membership },
    }) =>
      withUploads(membership, email.files, (files) =>
        emails.editScheduledEmail(
          membership,
          applicationId,
          emailId,
          savedAt,
          { ...email, files },
          sendAt,
          sendAs,
        ),
      ),
  )

export const editScheduledEmail = async ({
  data,
}: {
  data: z.input<typeof editedEmailSchema>
}) => editWithForm({ data: await toForm(data) })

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
    (found) =>
      found && {
        ...found,
        emails: clearEmails(found.emails),
        mailbox: {
          ...found.mailbox,
          unread:
            found.mailbox.unread -
            found.emails.filter(
              (email) => email.isUnread && emailIds.includes(email.id),
            ).length,
        },
      },
  )
  // Also of those that are not loaded.
  const unread = application?.mailbox.unread
  const clear = <T extends { id: string; hasNewEmail: boolean }>(rows: T[]) =>
    rows.map((row) =>
      unread === 0 && row.id === applicationId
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
        mailboxes: Object.fromEntries(
          Object.entries(person.mailboxes).map(([key, mailbox]) => [
            key,
            key === applicationId && unread !== undefined
              ? { ...mailbox, unread }
              : mailbox,
          ]),
        ),
      },
  )
  // Also for what was on its way by then. But not while someone moves a card:
  // that reloads everything itself, and before it is saved the card would jump.
  if (queryClient.isMutating() === 0) {
    void queryClient.invalidateQueries({ queryKey: jobsKey })
  }
}

/** Adds a note, or changes `note`, unless that has changed since. */
export const saveNote = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(saveNoteSchema)
  .handler(({ data: { applicationId, note, body, isPrivate }, context }) =>
    note
      ? feedback.updateNote(context.membership, note.id, body, isPrivate, note)
      : feedback.addNote(context.membership, applicationId, body, isPrivate),
  )

export const deleteNote = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(z.object({ noteId: id }))
  .handler(({ data, context }) =>
    feedback.deleteNote(context.membership, data.noteId),
  )

const reviewed = z.object({ applicationId: id, stageId: id })
/** With the scorecard from the settings that its author chose, if any. */
const authored = reviewed.extend({
  scorecardId: id.nullable(),
  /** Whether the draft had this scorecard before. */
  hadScorecard: z.boolean().default(false),
})

/** Submits the viewer's review for a stage, or changes the submitted one. */
export const saveReview = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(authored.extend(reviewSchema.shape))
  .handler(({ data, context }) => {
    const { applicationId, stageId, scorecardId, hadScorecard, ...input } = data
    return reviews.saveReview(
      context.membership,
      applicationId,
      stageId,
      input,
      scorecardId,
      hadScorecard,
    )
  })

export const saveReviewDraft = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(authored.extend(reviewDraftSchema.shape))
  .handler(({ data, context }) => {
    const { applicationId, stageId, scorecardId, hadScorecard, ...input } = data
    return reviews.saveDraft(
      context.membership,
      applicationId,
      stageId,
      input,
      scorecardId,
      hadScorecard,
    )
  })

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
  // Of another save. The reviews alone would make the page count as new.
  const isOutdated = queryClient.getQueryState(queryKey)?.isInvalidated
  queryClient.setQueryData(
    queryKey,
    (found) => found && { ...found, reviews: saved },
  )
  // What is on its way may have been read before the save.
  if (isOutdated || queryClient.isFetching({ queryKey }) > 0) {
    void queryClient.invalidateQueries({ queryKey })
  }
}

/** Adds an interview, or changes `interview`, given as the form last showed it,
 * with what the form sent before. Returns the email to the candidate instead, and
 * saves nothing, unless it is the one that was `previewed`.
 * Strict, or a change that does not say what it started from would add one. */
export const saveInterview = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(
    z.strictObject({
      ...interviewSchema.shape,
      includeCandidate: z.boolean(),
      applicationId: id,
      interview: startedFromSchema.optional(),
      interviewerIds: z.array(id).max(100),
      sendEmail: z.boolean(),
      previewed: z.string().max(64),
    }),
  )
  .handler(({ data: { applicationId, interview, ...input }, context }) =>
    feedback.saveInterview(
      context.membership,
      applicationId,
      interview?.id,
      input,
      interview && [interview, ...interview.attempts],
    ),
  )

const weekSchema = z.object({
  applicationId: id,
  interviewId: id.optional(),
  monday: interviewSchema.shape.date,
  timeZone: interviewSchema.shape.timeZone,
})

export const listWeek = createServerFn()
  .middleware([requireMember])
  .validator(weekSchema)
  .handler(({ data, context }) => feedback.listWeek(context.membership, data))

/** What the interviewers have in a week, next to the form of an interview. */
export const weekQuery = (data: z.infer<typeof weekSchema>) =>
  queryOptions({
    // Not with `jobsKey`: a save would wait for it.
    queryKey: ['interview-week', data],
    queryFn: ({ signal }) => listWeek({ data, signal }),
    // A week that is opened again shows what is there by then.
    gcTime: 0,
    // Says at once that it failed. The form works without it.
    retry: false,
  })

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

export const listEvents = createServerFn()
  .middleware([requireMember])
  .validator(eventViewSchema.extend({ after: eventPlaceSchema.optional() }))
  .handler(({ data, context }) => feedback.listEvents(context.membership, data))

export const eventsQuery = (view: EventView) =>
  infiniteQueryOptions({
    queryKey: [...jobsKey, 'events', view],
    queryFn: ({ pageParam }) =>
      listEvents({ data: { ...view, after: pageParam } }),
    initialPageParam: undefined as EventPlace | undefined,
    getNextPageParam: ({ items, hasMore }) => {
      const last = items.at(-1)
      return hasMore && last
        ? { startsAt: last.startsAt, id: last.id }
        : undefined
    },
    // Who presses "Show more" waits for the answer.
    retry: false,
  })
