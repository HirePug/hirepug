import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  exists,
  getViewSelectedFields,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  not,
  notInArray,
  or,
  sql,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { Column, SQL, SQLWrapper } from 'drizzle-orm'
import {
  ADDED_BY_TEAM,
  EMAILS_AT_ONCE,
  MAX_RECEIVED,
  NO_SOURCE,
  PAGE_SIZE,
} from '#/lib/application.ts'
import type { AutomaticEmails } from '#/lib/email-limit.ts'
import type { ApplicationSort } from '#/lib/application-sort.ts'
import type { ApplicationConditions, SystemSource } from '#/lib/application.ts'
import {
  addRefused,
  detailsRefused,
  keysOf,
  roleRefused,
  sampleRefused,
} from '#/lib/jobs.ts'
import { nextDay, startOfDay } from '#/lib/schedule.ts'
import { canManage } from '#/lib/schemas.ts'
import { contains, getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import {
  cancelScheduledEmails,
  emailCandidates,
  startAutomaticEmails,
} from '#/server/db/emails.ts'
import {
  canEditDetails,
  checkApplication,
  checkRight,
  hasRight,
  hasRightOnCandidate,
  hasReviewed,
  hasRightOnPerson,
  isInPool,
  memberManages,
  memberSeesCandidates,
  memberWorksWithCandidates,
  seesJob,
  seesNote,
  seesPool,
  seesReview,
} from '#/server/db/job-access.ts'
import { eventTemplateColumns } from '#/server/db/event-templates.ts'
import { findAttached, isTemplateFile } from '#/server/db/files.ts'
import type { Attached } from '#/server/db/files.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import { lockOrganization } from '#/server/db/managed-list.ts'
import { memberMayOpen } from '#/server/db/organizations.ts'
import {
  lockReasonForUse,
  rejectedReason,
  rejectionText,
} from '#/server/db/rejection-reasons.ts'
import {
  activity,
  application,
  applicationAnswer,
  applicationTable,
  candidate,
  candidateTable,
  candidateTag,
  emailAttachment,
  emailMessage,
  eventTemplate,
  file,
  interview,
  job,
  jobQuestion,
  member,
  note,
  organization,
  rejectionReason,
  review,
  source,
  stage,
  user,
} from '#/server/db/schema.ts'
import { findSourceForUse, sourceName } from '#/server/db/sources.ts'
import { tagsOf } from '#/server/db/tags.ts'
import { queueEvents } from '#/server/jobs/webhooks.ts'

// Data access for candidates, their applications and files. As everywhere,
// `orgId` never comes from client input.

export type Person = Pick<
  typeof candidateTable.$inferInsert,
  | 'fullName'
  | 'email'
  | 'phone'
  | 'pronouns'
  | 'birthDate'
  | 'location'
  | 'address'
  | 'linkedinUrl'
  | 'githubUrl'
  | 'xUrl'
  | 'websiteUrl'
  | 'retentionConsentAt'
>

export type NewApplication = Person & {
  coverLetter: string | null
  /** The page someone applied on, or what the team chose, which may be none. */
  source: SystemSource | { id?: string }
  consentGivenAt: Date | null
  /** The team member who added the candidate. Empty when they applied. */
  addedBy?: Viewer
  resume: Pick<
    typeof file.$inferInsert,
    'storageKey' | 'originalName' | 'mimeType' | 'sizeBytes'
  > | null
  answers: { questionId: string; value: string }[]
}

/** Makes other changes to a candidate and new applications of theirs wait, then
 * reads what the viewer may do. */
async function lockCandidate(
  tx: Tx,
  viewer: Viewer,
  condition: SQL | undefined,
) {
  await tx
    .select({ id: candidate.id })
    .from(candidate)
    .where(condition)
    .for('no key update')
  // Not in one query: Postgres would leave out an application that was added
  // while this waited for the lock.
  const [person] = await tx
    .select({
      canTag: canTag(viewer),
      canEdit: canEdit(viewer),
      isSample: candidate.isSample,
    })
    .from(candidate)
    .where(condition)
  return person
}

/** Adds someone, or completes the candidate who has this email already.
 * `keptDetails`: whether something that the team entered was not stored, because
 * they may not change the details that this person already had. */
export async function savePerson(
  tx: Tx,
  orgId: string,
  typed: Person,
  /** The team member who entered it. Empty when someone applied. */
  addedBy?: Viewer,
) {
  await tx
    .insert(candidateTable)
    .values({ organizationId: orgId, ...typed })
    .onConflictDoNothing()
  const isPerson = (table: typeof candidate | typeof candidateTable) =>
    and(
      eq(table.organizationId, orgId),
      eq(sql`lower(${table.email})`, sql`lower(${typed.email})`),
      isNull(table.deletedAt),
    )
  // Anyone can type in any email address, so an application only completes a
  // returning candidate's details. What the team enters replaces them, if it
  // comes from someone who may edit them.
  const replaces =
    addedBy && (await lockCandidate(tx, addedBy, isPerson(candidate)))?.canEdit
  const merge = (
    key: Exclude<keyof Person, 'fullName' | 'email' | 'retentionConsentAt'>,
  ) => {
    const [column, value] = [candidateTable[key], typed[key] ?? null]
    return replaces
      ? sql`coalesce(${value}, ${column})`
      : sql`coalesce(${column}, ${value})`
  }
  const [person] = await tx
    .update(candidateTable)
    .set({
      fullName: replaces ? typed.fullName : undefined,
      phone: merge('phone'),
      pronouns: merge('pronouns'),
      birthDate: merge('birthDate'),
      location: merge('location'),
      address: merge('address'),
      linkedinUrl: merge('linkedinUrl'),
      githubUrl: merge('githubUrl'),
      xUrl: merge('xUrl'),
      websiteUrl: merge('websiteUrl'),
      // An application without it does not take back an earlier one.
      retentionConsentAt: typed.retentionConsentAt ?? undefined,
      // Someone real stays when the sample is removed.
      isSample: false,
    })
    .where(isPerson(candidateTable))
    .returning()
  // Deleted at this very moment. The next attempt adds a new candidate.
  if (!person) throw new Error('Something went wrong. Please try again.')
  const keptDetails =
    addedBy !== undefined &&
    keysOf(typed).some(
      (key) =>
        // Found by it, also in other capitals.
        key !== 'email' && typed[key] && typed[key] !== person[key],
    )
  return { id: person.id, keptDetails }
}

/** The first stage of a job, for new people. `addedBy` is the team member who
 * adds them, and fails without the right to. */
async function findFirstStage(
  tx: Tx,
  orgId: string,
  jobId: string,
  addedBy?: Viewer,
) {
  const [first] = await tx
    .select({ id: stage.id, isSample: job.isSample })
    .from(stage)
    .innerJoin(job, eq(job.id, stage.jobId))
    .where(
      and(
        eq(stage.organizationId, orgId),
        eq(stage.jobId, jobId),
        eq(stage.kind, 'applied'),
        addedBy && seesJob(addedBy, stage.jobId),
      ),
    )
  if (!first) {
    throw new Error(addedBy ? addRefused : 'This job does not exist.')
  }
  if (addedBy) await checkRight(tx, addedBy, 'workWithCandidates', jobId)
  if (first.isSample) throw new Error(sampleRefused)
  return first.id
}

/** Adds an application and the start of its timeline. Fails with `refusal` if
 * the person has one for this job. */
async function startApplication(
  tx: Tx,
  values: typeof applicationTable.$inferInsert,
  refusal: string,
  actorId?: string,
  sourceText = ADDED_BY_TEAM,
) {
  const [created] = await tx
    .insert(applicationTable)
    .values(values)
    .onConflictDoNothing()
    .returning({ id: applicationTable.id })
  // Also undoes what the transaction did before.
  if (!created) throw new Error(refusal)
  await tx.insert(activity).values({
    organizationId: values.organizationId,
    applicationId: created.id,
    actorId,
    type: 'applied',
    // Its own copy, because sources can be renamed.
    data: { origin: values.origin, source: sourceText },
  })
  await queueEvents(
    tx,
    values.organizationId,
    [created.id],
    ['application.created'],
  )
  return created.id
}

/** Adds an application in the Applied stage. Fails if this email has one. For
 * `keptDetails`, see `savePerson`. */
export function createApplication(
  orgId: string,
  jobId: string,
  {
    source: cameFrom,
    coverLetter,
    consentGivenAt,
    addedBy,
    resume: upload,
    answers,
    ...person
  }: NewApplication,
) {
  const actorId = addedBy?.userId
  return getDb().transaction(async (tx) => {
    const stageId = await findFirstStage(tx, orgId, jobId, addedBy)
    const origin = typeof cameFrom === 'string' ? 'applied' : 'sourced'
    const from = await findSourceForUse(tx, orgId, cameFrom)
    const { id: candidateId, keptDetails } = await savePerson(
      tx,
      orgId,
      person,
      addedBy,
    )

    const [resume] = upload
      ? await tx
          .insert(file)
          .values({
            organizationId: orgId,
            uploadedBy: actorId,
            ...upload,
          })
          .returning({ id: file.id })
      : []
    const applicationId = await startApplication(
      tx,
      {
        organizationId: orgId,
        jobId,
        candidateId,
        stageId,
        origin,
        sourceId: from?.id,
        resumeFileId: resume?.id,
        coverLetter,
        consentGivenAt,
      },
      actorId
        ? 'This candidate has already applied for this job.'
        : 'You have already applied for this job.',
      actorId,
      from?.name,
    )
    if (answers.length > 0) {
      await tx.insert(applicationAnswer).values(
        answers.map((answer) => ({
          ...answer,
          applicationId,
          organizationId: orgId,
        })),
      )
    }
    return { id: applicationId, keptDetails }
  })
}

/** Rejected and withdrawn people keep their stage, but are not in it. */
const inPipeline = inArray(application.status, ['active', 'hired'])

/** Until it ends, also when nobody marked it. */
export const isNotOver = sql`${interview.startsAt} + make_interval(mins => ${interview.durationMinutes}) > now()`

/** For queries with `email_message`. */
const isUnread = and(
  eq(emailMessage.direction, 'in'),
  isNull(emailMessage.readAt),
)

/** For queries with `application`: whether it has an answer that nobody on the
 * team has seen yet. Never for who cannot read emails. */
const hasNewEmail = (viewer: Viewer) =>
  sql<boolean>`(${and(
    hasRight(viewer, 'workWithCandidates', application.jobId),
    exists(
      getDb()
        .select({ id: emailMessage.id })
        .from(emailMessage)
        .where(and(eq(emailMessage.applicationId, application.id), isUnread)),
    ),
  )})`

/** Everyone in a job's pipeline, with their next interview. Rejected and
 * withdrawn people are not. */
export function listPipeline(viewer: Viewer, jobId: string) {
  const next = getDb()
    .select({
      startsAt: interview.startsAt,
      locationType: interview.locationType,
      locationOrLink: interview.locationOrLink,
      candidateRsvp: interview.candidateRsvp,
    })
    .from(interview)
    .where(
      and(
        eq(interview.organizationId, viewer.orgId),
        eq(interview.applicationId, application.id),
        eq(interview.status, 'scheduled'),
        isNotOver,
      ),
    )
    .orderBy(asc(interview.startsAt), asc(interview.id))
    .limit(1)
    .as('next')
  return getDb()
    .select({
      id: application.id,
      jobId: application.jobId,
      candidateId: candidate.id,
      fullName: candidate.fullName,
      tags: tagsOf(candidate.id),
      canTag: canTag(viewer),
      stageId: application.stageId,
      origin: application.origin,
      appliedAt: application.appliedAt,
      hasNewEmail: hasNewEmail(viewer),
      interview: {
        startsAt: next.startsAt,
        locationType: next.locationType,
        locationOrLink: next.locationOrLink,
        candidateRsvp: next.candidateRsvp,
      },
    })
    .from(application)
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .leftJoinLateral(next, sql`true`)
    .where(
      and(
        eq(application.organizationId, viewer.orgId),
        eq(application.jobId, jobId),
        hasRight(viewer, 'seeCandidates', application.jobId),
        inPipeline,
      ),
    )
    .orderBy(desc(application.appliedAt), asc(application.id))
}

/** Whether the person with this id has one of the tags, for a column with that
 * id. */
export const hasTag = (orgId: string, candidateId: Column, tagIds: string[]) =>
  inArray(
    candidateId,
    getDb()
      .select({ id: candidateTag.candidateId })
      .from(candidateTag)
      .where(
        and(
          eq(candidateTag.organizationId, orgId),
          inArray(candidateTag.tagId, tagIds),
        ),
      ),
  )

/** For queries with `candidate`: whether the name or the email has this text. */
export const matchesText = (q: string) =>
  or(contains(candidate.fullName, q), contains(candidate.email, q))

/** Without values, there is no condition. */
const isOneOf = (column: Column, values: string[] = []) =>
  values.length > 0 ? inArray(column, values) : undefined

/** For queries with `application`: whether the viewer still has to review it. */
const waitsForReview = (viewer: Viewer) =>
  and(
    eq(application.status, 'active'),
    not(hasReviewed(viewer, application.id, application.stageId)),
  )

/** The same for whether a review that the viewer may read has such a verdict. */
const hasVerdict = (viewer: Viewer, verdicts: number[]) =>
  inArray(
    application.id,
    getDb()
      .select({ id: review.applicationId })
      .from(review)
      .where(
        and(
          eq(review.organizationId, viewer.orgId),
          eq(review.status, 'submitted'),
          inArray(sql`${review.verdict}`, verdicts),
          seesReview(viewer),
        ),
      ),
  )

const isOver = or(eq(interview.status, 'completed'), not(isNotOver))!

/** The same for whether it has an interview that was not canceled. */
const hasInterview = (viewer: Viewer, condition?: SQL) =>
  exists(
    getDb()
      .select({ id: interview.id })
      .from(interview)
      .where(
        and(
          eq(interview.organizationId, viewer.orgId),
          eq(interview.applicationId, application.id),
          ne(interview.status, 'canceled'),
          condition,
        ),
      ),
  )

/** For queries that join the candidate and the stage of an application. */
export const matchingApplications = (
  viewer: Viewer,
  {
    q,
    jobId,
    tab,
    job: jobIds,
    stage: stageNames,
    status,
    tag: tagIds,
    source: sources = [],
    origin,
    from,
    to,
    timeZone = 'UTC',
    reason,
    review: reviews = [],
    interview: interviews = [],
  }: ApplicationConditions,
) => {
  const verdicts = reviews.filter((value) => value !== 'waiting').map(Number)
  return and(
    eq(application.organizationId, viewer.orgId),
    hasRight(viewer, 'seeCandidates', application.jobId),
    jobId ? eq(application.jobId, jobId) : undefined,
    tab === 'active' || tab === 'rejected' || tab === 'withdrawn'
      ? eq(application.status, tab)
      : tab
        ? and(eq(application.stageId, tab), inPipeline)
        : undefined,
    q ? matchesText(q) : undefined,
    isOneOf(application.jobId, jobIds),
    isOneOf(stage.name, stageNames),
    isOneOf(application.status, status),
    tagIds?.length
      ? hasTag(viewer.orgId, application.candidateId, tagIds)
      : undefined,
    or(
      isOneOf(
        application.sourceId,
        sources.filter((id) => id !== NO_SOURCE),
      ),
      sources.includes(NO_SOURCE) ? isNull(application.sourceId) : undefined,
    ),
    isOneOf(application.origin, origin),
    from ? gte(application.appliedAt, startOfDay(from, timeZone)) : undefined,
    to
      ? lt(application.appliedAt, startOfDay(nextDay(to), timeZone))
      : undefined,
    isOneOf(application.rejectedReasonId, reason),
    or(
      reviews.includes('waiting') ? waitsForReview(viewer) : undefined,
      verdicts.length > 0 ? hasVerdict(viewer, verdicts) : undefined,
    ),
    or(
      ...interviews.map((value) =>
        value === 'none'
          ? not(hasInterview(viewer))
          : hasInterview(viewer, value === 'past' ? isOver : not(isOver)),
      ),
    ),
  )
}

/** Whether a job is not the sample, for a column with its id. */
export const isRealJob = (orgId: string, jobId: SQLWrapper) =>
  notInArray(
    jobId,
    getDb()
      .select({ id: job.id })
      .from(job)
      .where(and(eq(job.organizationId, orgId), eq(job.isSample, true))),
  )

/** For queries with `candidate` and `application`: whether it is about the
 * person. Someone real may be in the sample job too, which says nothing. */
export const isAboutThem = (orgId: string) =>
  or(eq(candidate.isSample, true), isRealJob(orgId, application.jobId))

const sortColumns = {
  name: sql`lower(${candidate.fullName})`,
  job: sql`lower(${job.title})`,
  // The order of the pipeline, not of the alphabet.
  stage: stage.position,
  applied: application.appliedAt,
  source: sql`lower(${sourceName})`,
}

/** How many people each tab holds. Tabs without anyone are left out. */
async function countTabs(viewer: Viewer, conditions: ApplicationConditions) {
  const groups = await getDb()
    .select({
      stageId: application.stageId,
      status: application.status,
      people: count(),
    })
    .from(application)
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .innerJoin(stage, eq(stage.id, application.stageId))
    .where(matchingApplications(viewer, { ...conditions, tab: undefined }))
    .groupBy(application.stageId, application.status)
  const counts: Record<string, number> = {}
  for (const { stageId, status, people } of groups) {
    const tabs =
      status === 'active'
        ? [status, stageId]
        : status === 'hired'
          ? [stageId]
          : [status]
    for (const tab of tabs) counts[tab] = (counts[tab] ?? 0) + people
  }
  return counts
}

/** One page of the applications that match a filter, newest first unless
 * sorted otherwise. */
export async function listApplications(
  viewer: Viewer,
  {
    page,
    size = PAGE_SIZE,
    sort,
    withIds,
    ...conditions
  }: ApplicationConditions & {
    page: number
    size?: number
    sort?: ApplicationSort
    /** For a job's table: adds the ids of all matches, on every page, in the
     * same order, and how many people each tab holds. */
    withIds?: boolean
  },
) {
  const matches = matchingApplications(viewer, conditions)
  const isExported = isRealJob(viewer.orgId, application.jobId)
  const [counted] = await getDb()
    .select({
      total: count(),
      // One person can apply to several jobs.
      people: countDistinct(application.candidateId),
      exported: sql`count(*) filter (where ${isExported})`.mapWith(Number),
    })
    .from(application)
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .innerJoin(stage, eq(stage.id, application.stageId))
    .where(matches)
  const { total, people, exported } = counted!
  // The last page can disappear while someone is looking at it.
  const pages = Math.max(1, Math.ceil(total / size))
  const current = Math.min(page, pages)
  const column = sort && sortColumns[sort.by]
  const order = [
    ...(column ? [sort.dir === 'asc' ? asc(column) : desc(column)] : []),
    ...newestFirst,
  ]
  const rows = await selectApplications(viewer, matches, order)
    .limit(size)
    .offset((current - 1) * size)
  const all = withIds
    ? await getDb()
        .select({ id: application.id })
        .from(application)
        .innerJoin(candidate, eq(candidate.id, application.candidateId))
        .innerJoin(stage, eq(stage.id, application.stageId))
        .innerJoin(job, eq(job.id, application.jobId))
        .leftJoin(source, eq(source.id, application.sourceId))
        .where(matches)
        .orderBy(...order)
    : undefined
  return {
    rows,
    ids: all?.map((row) => row.id),
    total,
    people,
    /** How many of them are in the CSV file, which leaves out the sample. */
    exported,
    page: current,
    pages,
    tabCounts:
      withIds && conditions.tab
        ? await countTabs(viewer, conditions)
        : undefined,
  }
}

// Ties in the newest first, and pages that never share a row.
const newestFirst = [desc(application.appliedAt), asc(application.id)]

const selectApplications = (
  viewer: Viewer,
  condition: SQL | undefined,
  order: SQL[] = newestFirst,
) =>
  getDb()
    .select({
      id: application.id,
      candidateId: candidate.id,
      fullName: candidate.fullName,
      email: candidate.email,
      tags: tagsOf(candidate.id),
      canTag: canTag(viewer),
      jobId: job.id,
      jobTitle: job.title,
      stageId: stage.id,
      stage: stage.name,
      stageKind: stage.kind,
      stagePosition: stage.position,
      status: application.status,
      source: sourceName,
      appliedAt: application.appliedAt,
      resumeFileId: application.resumeFileId,
      hasNewEmail: hasNewEmail(viewer),
    })
    .from(application)
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .innerJoin(stage, eq(stage.id, application.stageId))
    .innerJoin(job, eq(job.id, application.jobId))
    .leftJoin(source, eq(source.id, application.sourceId))
    .where(condition)
    .orderBy(...order)

/** The jobs whose candidates the viewer sees, with their stages, to filter by
 * and to move people to. */
export function listJobStages(viewer: Viewer) {
  return getDb()
    .select({
      id: job.id,
      title: job.title,
      status: job.status,
      isSample: job.isSample,
      canMove: sql<boolean>`${hasRight(viewer, 'workWithCandidates', job.id)}`,
      stages: sql<
        Pick<typeof stage.$inferSelect, 'id' | 'name' | 'kind'>[]
      >`json_agg(json_build_object('id', ${stage.id}, 'name', ${stage.name}, 'kind', ${stage.kind}) order by ${stage.position})`,
    })
    .from(job)
    .innerJoin(stage, eq(stage.jobId, job.id))
    .where(
      and(
        eq(job.organizationId, viewer.orgId),
        hasRight(viewer, 'seeCandidates', job.id),
      ),
    )
    .groupBy(job.id)
    .orderBy(asc(job.title), asc(job.id))
}

const isCandidate = (viewer: Viewer, candidateId: string) =>
  and(
    eq(candidate.id, candidateId),
    eq(candidate.organizationId, viewer.orgId),
    hasRightOnPerson(viewer, 'seeCandidates'),
  )

/** For queries with `candidate`: whether they may work with them on some job. */
const canWork = (viewer: Viewer) =>
  sql<boolean>`${hasRightOnCandidate(viewer, 'workWithCandidates', candidate.id)}`

/** The same for whether they may give them tags, also in the talent pool. */
const canTag = (viewer: Viewer) =>
  sql<boolean>`${hasRightOnPerson(viewer, 'workWithCandidates')}`

/** The same for whether they may change their details. */
const canEdit = (viewer: Viewer) =>
  sql<boolean>`${canEditDetails(viewer, candidate.id)}`

/** The same for whether they may add them to a job, which need not be one that
 * the person is in. Not the people of the sample job, who go away with it. */
const canAddToJob = (viewer: Viewer) =>
  sql<boolean>`(${and(seesPool(viewer), eq(candidate.isSample, false))})`

// Not whether they are in the talent pool, which not everyone may know. Nor that
// they were in Recently deleted.
const {
  pooledAt: _,
  pooledBy: __,
  deletedAt: ___,
  deletedBy: ____,
  restoredAt: _____,
  ...candidateColumns
} = getViewSelectedFields(candidate)

/** For who sees the talent pool: when someone was added to it, and by whom. Null
 * if they are not in it. */
export async function findPooled(viewer: Viewer, candidateId: string) {
  const [pooled] = await getDb()
    .select({
      addedAt: sql`${candidate.pooledAt}`.mapWith(candidate.createdAt),
      /** Null when that account was deleted. */
      addedBy: user.name,
      /** Not without an application: nobody would find them any more. */
      canRemove: hasApplication(viewer.orgId),
      /** Also true when that is only in the sample job, which does not count. */
      hasAnyApplication: sql<boolean>`${exists(
        getDb()
          .select({ id: application.id })
          .from(application)
          .where(eq(application.candidateId, candidate.id)),
      )}`,
    })
    .from(candidate)
    .leftJoin(user, eq(user.id, candidate.pooledBy))
    .where(
      and(
        eq(candidate.id, candidateId),
        eq(candidate.organizationId, viewer.orgId),
        isInPool(viewer),
      ),
    )
  return pooled ?? null
}

/** For queries with `candidate`: whether they have an application, also one that
 * the viewer cannot see. */
export const hasApplication = (orgId: string) =>
  sql<boolean>`${exists(
    getDb()
      .select({ id: application.id })
      .from(application)
      .where(
        and(eq(application.candidateId, candidate.id), isAboutThem(orgId)),
      ),
  )}`

export async function findCandidate(viewer: Viewer, candidateId: string) {
  const [person] = await getDb()
    .select({
      ...candidateColumns,
      tags: tagsOf(candidate.id),
      canWork: canWork(viewer),
      canTag: canTag(viewer),
      canEdit: canEdit(viewer),
      canAddToJob: canAddToJob(viewer),
    })
    .from(candidate)
    .where(isCandidate(viewer, candidateId))
  if (!person) return undefined
  const [pool, rows] = await Promise.all([
    findPooled(viewer, candidateId),
    selectApplications(
      viewer,
      and(
        eq(application.organizationId, viewer.orgId),
        eq(application.candidateId, candidateId),
        hasRight(viewer, 'seeCandidates', application.jobId),
      ),
    ),
  ])
  return { ...person, pool, applications: rows }
}

export async function updateCandidate(
  viewer: Viewer,
  candidateId: string,
  input: Person,
) {
  await getDb().transaction(async (tx) => {
    // First, or the message below would tell who else is a candidate.
    const person = await lockCandidate(
      tx,
      viewer,
      isCandidate(viewer, candidateId),
    )
    if (!person) throw new Error('This candidate does not exist.')
    if (!person.canTag) throw new Error(roleRefused)
    if (!person.canEdit) throw new Error(detailsRefused)
    const others = await tx
      .select({ id: candidate.id })
      .from(candidate)
      .where(
        and(
          eq(candidate.organizationId, viewer.orgId),
          eq(sql`lower(${candidate.email})`, sql`lower(${input.email})`),
        ),
      )
    if (others.some((other) => other.id !== candidateId)) {
      throw new Error('Another candidate has this email address.')
    }
    await tx
      .update(candidateTable)
      .set(input)
      .where(eq(candidateTable.id, candidateId))
  })
}

/** Adds someone to another job, in its first stage. The timeline does not say
 * from which one, because not everyone on the new job may see that. */
export const addToJob = (
  viewer: Viewer,
  {
    jobId,
    candidateId,
    applicationId,
  }: {
    jobId: string
    candidateId: string
    /** Whose resume it gets. Without one, that of their newest application with a
     * resume that the viewer can see. */
    applicationId?: string
  },
) =>
  getDb().transaction(async (tx) => {
    const { orgId } = viewer
    // First, in the same order as deleting a company.
    await lockOrganization(tx, orgId)
    const stageId = await findFirstStage(tx, orgId, jobId, viewer)
    const person = await lockCandidate(
      tx,
      viewer,
      isCandidate(viewer, candidateId),
    )
    if (!person) throw new Error('This candidate does not exist.')
    if (person.isSample) throw new Error(sampleRefused)
    const [from] = await tx
      .select({ resumeFileId: application.resumeFileId })
      .from(application)
      .where(
        and(
          eq(application.organizationId, orgId),
          eq(application.candidateId, candidateId),
          hasRight(viewer, 'seeCandidates', application.jobId),
          applicationId
            ? eq(application.id, applicationId)
            : isNotNull(application.resumeFileId),
        ),
      )
      .orderBy(...newestFirst)
      .limit(1)
    if (applicationId && !from) {
      throw new Error('This application does not exist.')
    }
    const id = await startApplication(
      tx,
      {
        organizationId: orgId,
        jobId,
        candidateId,
        stageId,
        origin: 'sourced',
        resumeFileId: from?.resumeFileId,
      },
      'This candidate already has an application for this job.',
      viewer.userId,
    )
    return { id }
  })

const namedSender = alias(user, 'named_sender')

const emailColumns = {
  id: emailMessage.id,
  direction: emailMessage.direction,
  fromName: emailMessage.fromName,
  fromAddress: emailMessage.fromAddress,
  subject: emailMessage.subject,
  body: emailMessage.body,
  status: emailMessage.status,
  isUnread: sql<boolean>`(${isUnread})`,
  /** In the order of the email. Without a `fileId` if it was not saved. */
  attachments: sql<
    {
      name: string
      fileId: string | null
      notFetched: boolean
      size: number | null
    }[]
  >`(
    select coalesce(
      json_agg(json_build_object('name', ${emailAttachment.name}, 'fileId', ${emailAttachment.fileId}, 'notFetched', ${emailAttachment.notFetched}, 'size', ${file.sizeBytes}) order by ${emailAttachment.position}),
      '[]'
    )
    from ${emailAttachment} left join ${file} on ${file.id} = ${emailAttachment.fileId}
    where ${emailAttachment.emailMessageId} = ${emailMessage.id}
  )`,
  createdAt: emailMessage.createdAt,
}

/** For queries with `email_message` and `application`: the emails to and from
 * candidates that the viewer can read. */
const isReadable = (viewer: Viewer, condition: SQL) =>
  and(
    eq(application.organizationId, viewer.orgId),
    hasRight(viewer, 'workWithCandidates', application.jobId),
    or(eq(emailMessage.toCandidate, true), eq(emailMessage.direction, 'in')),
    condition,
  )

/** Those emails, the newest first. Before them those that are scheduled.
 * `known` are ids of emails that a page has. Without `part`, it gets the newest
 * of each application, down to the oldest that it has. */
function selectEmails(
  db: Tx,
  viewer: Viewer,
  condition: SQL,
  known: string[],
  part?: 'older' | 'all',
) {
  const ranked = db.$with('ranked').as(
    db
      .select({
        id: emailMessage.id,
        applicationId: emailMessage.applicationId,
        isScheduled: sql<boolean>`${emailMessage.status} = 'scheduled'`.as(
          'is_scheduled',
        ),
        // In the order below.
        position:
          sql<number>`row_number() over (partition by ${emailMessage.applicationId}, ${emailMessage.status} = 'scheduled' order by ${emailMessage.createdAt} desc, ${emailMessage.scheduledFor} desc, ${emailMessage.id} desc)`.as(
            'position',
          ),
      })
      .from(emailMessage)
      .innerJoin(application, eq(application.id, emailMessage.applicationId))
      .where(isReadable(viewer, condition)),
  )
  const oldest = db.$with('oldest').as(
    db
      .select({
        applicationId: ranked.applicationId,
        position: sql<number>`max(${ranked.position})`.as('oldest_position'),
      })
      .from(ranked)
      .where(and(inArray(ranked.id, known), eq(ranked.isScheduled, false)))
      .groupBy(ranked.applicationId),
  )
  return db
    .with(ranked, oldest)
    .select({
      ...emailColumns,
      applicationId: application.id,
      sender: user.name,
      /** Whose name it carries, if not the sender's own. A scheduled one still
       * knows of an account that was deleted, and so does one that was not sent
       * because of that. */
      sendAs: sql<
        string | null
      >`coalesce(${namedSender.name}, case when ${emailMessage.draft}->>'from' <> ${emailMessage.sentBy}::text or ${emailMessage.unsentReason} = 'send_as' then 'Deleted user' end)`,
      scheduledFor: emailMessage.scheduledFor,
      /** Whether it is the automatic email of a stage. The sender is then who
       * moved them there. */
      isAutomatic: sql<boolean>`${isNotNull(emailMessage.automaticStageId)}`,
      /** Only while it is scheduled. */
      draft: emailMessage.draft,
      unsentReason: emailMessage.unsentReason,
    })
    .from(emailMessage)
    .innerJoin(ranked, eq(ranked.id, emailMessage.id))
    .innerJoin(application, eq(application.id, emailMessage.applicationId))
    .leftJoin(oldest, eq(oldest.applicationId, application.id))
    .leftJoin(user, eq(user.id, emailMessage.sentBy))
    .leftJoin(namedSender, eq(namedSender.id, emailMessage.sendAs))
    .where(
      part === 'all'
        ? undefined
        : part === 'older'
          ? and(
              eq(ranked.isScheduled, false),
              sql`${ranked.position} - ${oldest.position} between 1 and ${EMAILS_AT_ONCE}`,
            )
          : or(
              eq(ranked.isScheduled, true),
              sql`${ranked.position} <= greatest(${EMAILS_AT_ONCE}, ${oldest.position})`,
            ),
    )
    .orderBy(
      // Those that wait come after all others, the one that goes last at the end.
      sql`case ${emailMessage.status} when 'scheduled' then ${emailMessage.scheduledFor} end desc nulls last`,
      desc(emailMessage.createdAt),
      // Several can be canceled at once.
      desc(emailMessage.scheduledFor),
      desc(emailMessage.id),
    )
}

/** About all emails of an application, also those that are not loaded. */
export type Mailbox = {
  total: number
  unread: number
  /** When it last got as many emails as it stores in 24 hours. Only for as long
   * as the provider keeps those that HirePug dropped after that. */
  limitReachedAt: Date | null
}

const emptyMailbox: Mailbox = { total: 0, unread: 0, limitReachedAt: null }

/** By application. Those without emails are left out. */
async function selectMailboxes(db: Tx, viewer: Viewer, condition: SQL) {
  const at = emailMessage.createdAt
  /** Whether one received so many emails before is from the last 24 hours. */
  const isRecent = (before: number) =>
    sql`${at} - lag(${at}, ${before}) over (partition by ${emailMessage.applicationId}, ${emailMessage.direction} order by ${at}) <= interval '24 hours'`
  const dated = db
    .select({
      applicationId: application.id,
      isUnread: sql<boolean>`(${isUnread})`.as('is_unread'),
      limitReachedAt:
        sql`case when ${emailMessage.direction} = 'in' and ${at} > now() - interval '30 days' and ${isRecent(MAX_RECEIVED - 1)} and (${isRecent(MAX_RECEIVED)}) is not true then ${at} end`.as(
          'limit_reached_at',
        ),
    })
    .from(emailMessage)
    .innerJoin(application, eq(application.id, emailMessage.applicationId))
    .where(isReadable(viewer, condition))
    .as('dated')
  const rows = await db
    .select({
      applicationId: dated.applicationId,
      total: count(),
      unread: sql`count(*) filter (where ${dated.isUnread})`.mapWith(Number),
      limitReachedAt: sql`max(${dated.limitReachedAt})`.mapWith(at),
    })
    .from(dated)
    .groupBy(dated.applicationId)
  return Object.fromEntries(
    rows.map(({ applicationId, ...mailbox }): [string, Mailbox] => [
      applicationId,
      mailbox,
    ]),
  )
}

/** Emails with the numbers about all of them, from the same moment. */
const readEmails = (
  viewer: Viewer,
  condition: SQL,
  known: string[],
  part?: 'all',
) =>
  getDb().transaction(
    async (tx) => ({
      emails: await selectEmails(tx, viewer, condition, known, part),
      mailboxes: await selectMailboxes(tx, viewer, condition),
    }),
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )

/** The newest emails of each application of a candidate, as far as the viewer
 * can read them. For `known`, see `selectEmails`. */
export const listCandidateEmails = (
  viewer: Viewer,
  candidateId: string,
  known: string[] = [],
) => readEmails(viewer, eq(application.candidateId, candidateId), known)

/** The emails that come before the oldest one that a page has. */
export const listOlderEmails = (
  viewer: Viewer,
  applicationId: string,
  oldestId: string,
) =>
  getDb().transaction(async (tx) => {
    await checkApplication(tx, viewer, applicationId, 'workWithCandidates')
    return selectEmails(
      tx,
      viewer,
      eq(application.id, applicationId),
      [oldestId],
      'older',
    )
  })

/** For queries with `email_message`: whether it is under "Needs review", for
 * owners and admins only. Such an email belongs to no job yet. */
export const isToReview = (viewer: Viewer) =>
  and(
    eq(emailMessage.organizationId, viewer.orgId),
    inArray(
      emailMessage.candidateId,
      getDb().select({ id: candidate.id }).from(candidate),
    ),
    canManage(viewer.role) ? undefined : sql`false`,
  )

export const countEmailsToReview = (viewer: Viewer) =>
  getDb().$count(emailMessage, isToReview(viewer))

/** The newest emails under "Needs review", of everyone or of one candidate, who
 * never has more than are listed. */
export const listEmailsToReview = (viewer: Viewer, candidateId?: string) =>
  getDb()
    .select({
      ...emailColumns,
      candidate: {
        id: candidate.id,
        fullName: candidate.fullName,
        email: candidate.email,
      },
    })
    .from(emailMessage)
    .innerJoin(candidate, eq(candidate.id, emailMessage.candidateId))
    .where(
      and(
        isToReview(viewer),
        candidateId ? eq(candidate.id, candidateId) : undefined,
      ),
    )
    .orderBy(desc(emailMessage.createdAt), asc(emailMessage.id))
    .limit(50)

/** What the page "Needs review" shows. */
export async function getEmailsToReview(viewer: Viewer) {
  const [total, emails] = await Promise.all([
    countEmailsToReview(viewer),
    listEmailsToReview(viewer),
  ])
  const applications = await selectApplications(
    viewer,
    and(
      eq(application.organizationId, viewer.orgId),
      inArray(
        application.candidateId,
        emails.map((email) => email.candidate.id),
      ),
      hasRight(viewer, 'seeCandidates', application.jobId),
    ),
  )
  return {
    total,
    emails: emails.map((email) => ({
      ...email,
      /** Which it can be attached to. */
      applications: applications.filter(
        (row) => row.candidateId === email.candidate.id,
      ),
    })),
  }
}

/** Marks received emails as read, for the whole team. */
export const markEmailsRead = (
  viewer: Viewer,
  applicationId: string,
  ids: string[],
) =>
  getDb().transaction(async (tx) => {
    await checkApplication(tx, viewer, applicationId, 'workWithCandidates')
    await tx
      .update(emailMessage)
      .set({ readAt: sql`now()` })
      .where(
        and(
          eq(emailMessage.applicationId, applicationId),
          inArray(emailMessage.id, ids),
          isUnread,
        ),
      )
  })

/** Everything the application page shows, with its newest emails, or all. For
 * `known`, see `selectEmails`. */
export async function findApplication(
  viewer: Viewer,
  applicationId: string,
  known: string[] = [],
  part?: 'all',
) {
  const db = getDb()
  const [found] = await db
    .select({
      id: application.id,
      canWork: sql<boolean>`${hasRight(viewer, 'workWithCandidates', application.jobId)}`,
      canEditDetails: canEdit(viewer),
      /** Whether they may change the stages of the job, with their scorecards. */
      canManageJob: sql<boolean>`${hasRight(viewer, 'manageJob', application.jobId)}`,
      tags: tagsOf(candidate.id),
      canTag: canTag(viewer),
      canAddToJob: canAddToJob(viewer),
      status: application.status,
      rejectedReason,
      rejection: {
        reasonId: application.rejectedReasonId,
        reason: rejectionReason.name,
        details: application.rejectedDetails,
      },
      source: sourceName,
      coverLetter: application.coverLetter,
      consentGivenAt: application.consentGivenAt,
      appliedAt: application.appliedAt,
      stageId: application.stageId,
      job: { id: job.id, title: job.title, isSample: job.isSample },
      candidate: candidateColumns,
      resume: {
        id: file.id,
        name: file.originalName,
        mimeType: file.mimeType,
      },
    })
    .from(application)
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .innerJoin(job, eq(job.id, application.jobId))
    .leftJoin(file, eq(file.id, application.resumeFileId))
    .leftJoin(source, eq(source.id, application.sourceId))
    .leftJoin(
      rejectionReason,
      eq(rejectionReason.id, application.rejectedReasonId),
    )
    .where(
      and(
        eq(application.id, applicationId),
        eq(application.organizationId, viewer.orgId),
        hasRight(viewer, 'seeCandidates', application.jobId),
      ),
    )
  if (!found) return undefined

  const [pool, others, stages, answers, notes, timeline, loaded] =
    await Promise.all([
      findPooled(viewer, found.candidate.id),
      db
        .select({ id: application.id, jobId: job.id, jobTitle: job.title })
        .from(application)
        .innerJoin(job, eq(job.id, application.jobId))
        .where(
          and(
            eq(application.organizationId, viewer.orgId),
            eq(application.candidateId, found.candidate.id),
            ne(application.id, applicationId),
            hasRight(viewer, 'seeCandidates', application.jobId),
          ),
        )
        .orderBy(...newestFirst),
      db
        .select({
          id: stage.id,
          name: stage.name,
          kind: stage.kind,
          scorecard: stage.scorecard,
          /** What a new interview starts with. */
          eventTemplate: { name: eventTemplate.name, ...eventTemplateColumns },
        })
        .from(stage)
        .leftJoin(eventTemplate, eq(eventTemplate.id, stage.eventTemplateId))
        .where(eq(stage.jobId, found.job.id))
        .orderBy(asc(stage.position)),
      db
        .select({
          id: jobQuestion.id,
          question: jobQuestion.label,
          value: applicationAnswer.value,
        })
        .from(applicationAnswer)
        .innerJoin(
          jobQuestion,
          eq(jobQuestion.id, applicationAnswer.questionId),
        )
        .where(eq(applicationAnswer.applicationId, applicationId))
        .orderBy(asc(jobQuestion.position)),
      db
        .select({
          id: note.id,
          authorId: note.authorId,
          author: user.name,
          body: note.body,
          isPrivate: note.isPrivate,
          createdAt: note.createdAt,
        })
        .from(note)
        .leftJoin(user, eq(user.id, note.authorId))
        .where(
          and(
            eq(note.applicationId, applicationId),
            seesNote(viewer, found.job.id),
          ),
        )
        .orderBy(desc(note.createdAt), asc(note.id)),
      db
        .select({
          id: activity.id,
          actor: user.name,
          type: activity.type,
          data: activity.data,
          createdAt: activity.createdAt,
        })
        .from(activity)
        .leftJoin(user, eq(user.id, activity.actorId))
        .where(eq(activity.applicationId, applicationId))
        .orderBy(desc(activity.createdAt), asc(activity.id)),
      readEmails(viewer, eq(application.id, applicationId), known, part),
    ])
  return {
    ...found,
    pool,
    /** Their other applications that the viewer can see. */
    others,
    stages,
    answers,
    notes,
    timeline,
    emails: loaded.emails,
    mailbox: loaded.mailboxes[applicationId] ?? emptyMailbox,
  }
}

type Stage = Pick<typeof stage.$inferSelect, 'id' | 'name' | 'kind'>

/** Reads applications for a change and makes other changes to them wait. The
 * condition is about `table`. */
export async function lockApplications(
  tx: Tx,
  condition: SQL | undefined,
  table: typeof application | typeof applicationTable = application,
) {
  const locked = await tx
    .select({ id: table.id })
    .from(table)
    .where(condition)
    // Always in the same order, so two changes cannot block each other.
    .orderBy(asc(table.id))
    .for('update')
  // Not in one query: Postgres would leave out applications that moved to
  // another stage while this waited for the lock.
  return tx
    .select({
      id: table.id,
      organizationId: table.organizationId,
      jobId: table.jobId,
      status: table.status,
      stage: { id: stage.id, name: stage.name, kind: stage.kind },
    })
    .from(table)
    .innerJoin(stage, eq(stage.id, table.stageId))
    .where(
      inArray(
        table.id,
        locked.map((row) => row.id),
      ),
    )
}

type Locked = Awaited<ReturnType<typeof lockApplications>>

const isOpen = ({ status }: Locked[number]) =>
  status === 'active' || status === 'hired'

/** Moves applications to another stage of their job and records it. Cancels the
 * automatic email of the stage they leave, if it still waits. */
export async function moveApplications(
  tx: Tx,
  { orgId, userId: actorId }: Viewer,
  rows: Locked,
  { id, name, kind }: Stage,
) {
  if (rows.length === 0) return
  const ids = rows.map((row) => row.id)
  await tx
    .update(applicationTable)
    .set({ stageId: id })
    .where(inArray(applicationTable.id, ids))
  // Rejected and withdrawn people keep their status.
  await tx
    .update(applicationTable)
    .set({ status: kind === 'hired' ? 'hired' : 'active' })
    .where(
      and(
        inArray(applicationTable.id, ids),
        inArray(applicationTable.status, ['active', 'hired']),
      ),
    )
  await tx.insert(activity).values(
    rows.map((row) => ({
      organizationId: orgId,
      applicationId: row.id,
      actorId,
      type: 'moved' as const,
      data: { from: row.stage, to: { id, name, kind } },
    })),
  )
  await cancelScheduledEmails(tx, orgId, ids, 'moved')
  await queueEvents(
    tx,
    orgId,
    rows.filter(isOpen).map((row) => row.id),
    kind === 'hired'
      ? ['application.stage_changed', 'application.hired']
      : ['application.stage_changed'],
  )
}

export type ApplicationChange =
  | {
      action: 'move'
      stageId: string
      /** Whether it undoes a move, which starts no automatic email. */
      isUndo?: boolean
    }
  | {
      action: 'reject'
      reasonId?: string
      details?: string
      /** Sent to everyone who is rejected. */
      email?: { subject: string; body: string; files?: Attached[] }
    }
  | { action: 'withdraw' }
  | { action: 'restore' }
  /** Of people who are rejected already. */
  | { action: 'change_reason'; reasonId?: string }

/**
 * Changes one or more applications. Leaves out those that the change does not
 * apply to, such as ones a teammate rejected first. Returns how many changed, and
 * what a move did with the automatic email of the stage, if it has one.
 */
export function changeApplications(
  viewer: Viewer,
  ids: string[],
  change: ApplicationChange,
): Promise<{ changed: number; automatic?: AutomaticEmails }> {
  const actorId = viewer.userId
  return getDb().transaction(async (tx) => {
    const found = await lockApplications(
      tx,
      and(
        eq(application.organizationId, viewer.orgId),
        inArray(application.id, ids),
        hasRight(viewer, 'seeCandidates', application.jobId),
      ),
    )
    if (found.length !== new Set(ids).size) {
      throw new Error('This application does not exist.')
    }
    for (const jobId of new Set(found.map((row) => row.jobId))) {
      await checkRight(tx, viewer, 'workWithCandidates', jobId)
    }
    if (change.action === 'move') {
      const [target] = await tx
        .select({
          id: stage.id,
          name: stage.name,
          kind: stage.kind,
          jobId: stage.jobId,
        })
        .from(stage)
        .where(
          and(
            eq(stage.id, change.stageId),
            eq(stage.organizationId, viewer.orgId),
          ),
        )
      if (!target || found.some((row) => row.jobId !== target.jobId)) {
        throw new Error('This stage does not exist. Reload the page.')
      }
      const rows = found.filter(
        (row) => isOpen(row) && row.stage.id !== target.id,
      )
      await moveApplications(tx, viewer, rows, target)
      const automatic = await startAutomaticEmails(
        tx,
        viewer,
        target.id,
        // In the order that was asked for, each of them once.
        [...new Set(ids)].filter((id) => rows.some((row) => row.id === id)),
        change.isUndo ?? false,
      )
      return { changed: rows.length, automatic }
    }

    if (change.action === 'change_reason') {
      const { reasonId } = change
      const chosen =
        reasonId && (await lockReasonForUse(tx, viewer.orgId, reasonId))
      const rows = await tx
        .update(applicationTable)
        .set({ rejectedReasonId: reasonId ?? null })
        .where(
          and(
            inArray(
              applicationTable.id,
              found.map((row) => row.id),
            ),
            eq(applicationTable.status, 'rejected'),
            sql`${applicationTable.rejectedReasonId} is distinct from ${reasonId ?? null}::uuid`,
          ),
        )
        .returning({ id: applicationTable.id })
      if (rows.length === 0) return { changed: 0 }
      await tx.insert(activity).values(
        rows.map((row) => ({
          organizationId: viewer.orgId,
          applicationId: row.id,
          actorId,
          type: 'reason_changed' as const,
          data: chosen ? { reason: chosen.name } : {},
        })),
      )
      return { changed: rows.length }
    }

    const restoring = change.action === 'restore'
    const rows = found.filter((row) => isOpen(row) !== restoring)
    if (rows.length === 0) return { changed: 0 }
    const { reasonId, details }: { reasonId?: string; details?: string } =
      change.action === 'reject' ? change : {}
    const chosen =
      reasonId && (await lockReasonForUse(tx, viewer.orgId, reasonId))
    // The timeline keeps its own copy, because reasons can be renamed.
    const reason = rejectionText(chosen ? chosen.name : undefined, details)
    const [status, type] = (
      {
        reject: ['rejected', 'rejected'],
        withdraw: ['withdrawn', 'withdrawn'],
        restore: ['active', 'restored'],
      } as const
    )[change.action]
    const update = (
      targets: Locked,
      values: Partial<typeof applicationTable.$inferInsert>,
    ) =>
      tx
        .update(applicationTable)
        .set(values)
        .where(
          inArray(
            applicationTable.id,
            targets.map((row) => row.id),
          ),
        )
    await update(rows, {
      status,
      rejectedReasonId: reasonId ?? null,
      rejectedDetails: details ?? null,
    })
    if (restoring) {
      const hired = rows.filter((row) => row.stage.kind === 'hired')
      await update(hired, { status: 'hired' })
    }
    await tx.insert(activity).values(
      rows.map((row) => ({
        organizationId: viewer.orgId,
        applicationId: row.id,
        actorId,
        type,
        data: reason ? { reason } : {},
      })),
    )
    const changed = rows.map((row) => row.id)
    if (status !== 'active') {
      // First, because it gives back their places in the daily limit.
      await cancelScheduledEmails(tx, viewer.orgId, changed, status)
    }
    if (change.action === 'reject' && change.email) {
      const files = await findAttached(
        tx,
        viewer.orgId,
        change.email.files ?? [],
      )
      await emailCandidates(
        tx,
        viewer.orgId,
        changed,
        { ...change.email, files },
        { senderId: actorId, signed: true },
      )
    }
    if (change.action === 'reject') {
      await queueEvents(tx, viewer.orgId, changed, ['application.rejected'])
    }
    return { changed: rows.length }
  })
}

/** A resume, or the file of an email or a template, in any organization this
 * user belongs to and may open. */
export async function findFileForUser(userId: string, fileId: string) {
  const [row] = await getDb()
    .select({
      storageKey: file.storageKey,
      originalName: file.originalName,
      mimeType: file.mimeType,
    })
    .from(file)
    .innerJoin(member, eq(member.organizationId, file.organizationId))
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .innerJoin(user, eq(user.id, member.userId))
    .leftJoin(emailAttachment, eq(emailAttachment.fileId, file.id))
    .leftJoin(emailMessage, eq(emailMessage.id, emailAttachment.emailMessageId))
    .leftJoin(candidate, eq(candidate.id, emailMessage.candidateId))
    .leftJoin(
      application,
      or(
        and(
          eq(application.resumeFileId, file.id),
          memberSeesCandidates(application.jobId),
        ),
        and(
          eq(application.id, emailMessage.applicationId),
          memberWorksWithCandidates(application.jobId),
        ),
      ),
    )
    .where(
      and(
        eq(file.id, fileId),
        eq(member.userId, userId),
        memberMayOpen(),
        or(
          isNotNull(application.id),
          isTemplateFile(),
          // Under "Needs review".
          and(isNotNull(candidate.id), memberManages),
        ),
      ),
    )
    // Many emails can have the same file.
    .limit(1)
  return row
}
