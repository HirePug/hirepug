import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  inArray,
  like,
  lte,
  or,
  sql,
} from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { z } from 'zod'
import {
  canCloseAt,
  closingDateInPast,
  closingMoment,
  jobActions,
  sampleRefused,
  scorecardChanged,
} from '#/lib/jobs.ts'
import type {
  JobAction,
  JobInput,
  JobRight,
  JobStatus,
  QuestionInput,
  formTabSchema,
} from '#/lib/jobs.ts'
import {
  automaticEmailChanged,
  automaticEmailSchema,
  senderRefused,
} from '#/lib/email-templates.ts'
import type { AutomaticEmail } from '#/lib/email-templates.ts'
import { isUuid, slugify } from '#/lib/schemas.ts'
import { lockApplications, moveApplications } from '#/server/db/applications.ts'
import { countOpenJobs } from '#/server/db/billing.ts'
import { contains, getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { lockConfirmationForUse } from '#/server/db/emails.ts'
import {
  departmentName,
  lockDepartmentForUse,
} from '#/server/db/departments.ts'
import {
  checkRight,
  hasRight,
  holdMember,
  listTeamSenders,
  seesJob,
} from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import { lockEventTemplateForUse } from '#/server/db/event-templates.ts'
import {
  addressColumns,
  locationName,
  lockLocationForUse,
} from '#/server/db/locations.ts'
import { checkTraits } from '#/server/db/scorecards.ts'
import {
  application,
  applicationTable,
  department,
  eventTemplate,
  job,
  jobMember,
  jobQuestion,
  location,
  organization,
  pageSection,
  review,
  scorecard,
  stage,
  stageAutomation,
  user,
} from '#/server/db/schema.ts'
import { getEnv } from '#/server/env.ts'

// Data access for jobs, their stages and questions. The viewer always
// comes from the caller's verified membership.

const isJob = (viewer: Viewer, jobId: string) =>
  and(
    eq(job.id, jobId),
    eq(job.organizationId, viewer.orgId),
    seesJob(viewer, job.id),
  )

/** Makes changes to one job wait for each other. Fails for jobs that the viewer
 * cannot see, or on which they do not have this right. */
export async function lockJob(
  tx: Tx,
  viewer: Viewer,
  jobId: string,
  right: JobRight,
) {
  const [row] = await tx
    .select()
    .from(job)
    .where(isJob(viewer, jobId))
    .for('no key update')
  if (!row) throw new Error('This job does not exist.')
  await checkRight(tx, viewer, right, jobId)
  return row
}

/** Active applications in stages of one kind. */
const inStages = (kind: (typeof stage.kind.enumValues)[number]) =>
  sql<number>`count(*) filter (where ${application.status} = 'active' and ${stage.kind} = ${kind})`.mapWith(
    Number,
  )

/** For queries that join the department and location of a job: whether every
 * word of a search is in its title or one of those. */
export const matchesWords = (q: string) =>
  and(
    ...q
      .split(/\s+/)
      .filter(Boolean)
      .map((word) =>
        or(
          contains(job.title, word),
          contains(department.name, word),
          contains(location.name, word),
        ),
      ),
  )

/**
 * The jobs of one status with how many people are where. The first stage is
 * always of kind "applied" and the last "hired", so Applied counts the people
 * nobody has looked at yet, In progress those in the stages in between, Offer
 * those with an offer, and `applicants` everyone, rejected and hired included.
 * `people` is null for jobs whose candidates the viewer cannot see.
 */
export async function listJobs(
  viewer: Viewer,
  filter: { status: JobStatus; q: string; department?: string },
) {
  const rows = await getDb()
    .select({
      id: job.id,
      title: job.title,
      department: departmentName,
      location: locationName,
      visibility: job.visibility,
      seesPeople: sql<boolean>`${hasRight(viewer, 'seeCandidates', job.id)}`,
      people: {
        applied: inStages('applied'),
        inProgress: inStages('in_progress'),
        offer: inStages('offer'),
        applicants: count(application.id),
      },
    })
    .from(job)
    .leftJoin(department, eq(department.id, job.departmentId))
    .leftJoin(location, eq(location.id, job.locationId))
    .leftJoin(application, eq(application.jobId, job.id))
    .leftJoin(stage, eq(stage.id, application.stageId))
    .where(
      and(
        eq(job.organizationId, viewer.orgId),
        seesJob(viewer, job.id),
        eq(job.status, filter.status),
        filter.department ? eq(department.name, filter.department) : undefined,
        matchesWords(filter.q),
      ),
    )
    .groupBy(job.id, department.id, location.id)
    .orderBy(desc(job.createdAt))
  return rows.map(({ seesPeople, people, ...row }) => ({
    ...row,
    people: seesPeople ? people : null,
  }))
}

export async function findJob(viewer: Viewer, jobId: string) {
  const [row] = await getDb()
    .select({
      ...getTableColumns(job),
      department: departmentName,
      location: locationName,
    })
    .from(job)
    .leftJoin(department, eq(department.id, job.departmentId))
    .leftJoin(location, eq(location.id, job.locationId))
    .where(isJob(viewer, jobId))
  return row
}

/** The form's fields as columns. */
function toColumns(input: JobInput) {
  const { closingDate, closingTime, closingTimeZone, ...columns } = input
  const closesAt = closingMoment(input)
  return {
    ...columns,
    closesAt,
    closesAtTimeZone: closesAt && closingTimeZone,
  }
}

/** Whoever makes a job leads it. */
async function addLead(tx: Tx, { orgId, userId }: Viewer, jobId: string) {
  if (!(await holdMember(tx, orgId, userId))) {
    throw new Error('You are not a member of this organization any more.')
  }
  await tx
    .insert(jobMember)
    .values({ organizationId: orgId, jobId, userId, role: 'lead' })
}

/** Adds a draft with a copy of the organization's default stages, and of the
 * traits that their scorecards have now. Their event templates are not copied. */
export async function insertJob(
  tx: Tx,
  viewer: Viewer,
  values: Omit<typeof job.$inferInsert, 'organizationId' | 'createdBy'>,
) {
  const [row] = await tx
    .insert(job)
    .values({
      ...values,
      organizationId: viewer.orgId,
      createdBy: viewer.userId,
    })
    .returning({ id: job.id })
  const jobId = row!.id
  await addLead(tx, viewer, jobId)
  const [defaultsOf] = await tx
    .select({ stages: organization.defaultStages })
    .from(organization)
    .where(eq(organization.id, viewer.orgId))
  const scorecards = await tx
    .select({ id: scorecard.id, traits: scorecard.traits })
    .from(scorecard)
    .where(eq(scorecard.organizationId, viewer.orgId))
  const eventTemplates = await tx
    .select({ id: eventTemplate.id })
    .from(eventTemplate)
    .where(eq(eventTemplate.organizationId, viewer.orgId))
    // None of them can be deleted until the stages have them.
    .for('key share')
  const stages = await tx
    .insert(stage)
    .values(
      defaultsOf!.stages.map(
        ({ scorecardId, eventTemplateId, ...defaults }, position) => ({
          ...defaults,
          scorecard: scorecards.find(({ id }) => id === scorecardId)?.traits,
          eventTemplateId: eventTemplates.find(
            ({ id }) => id === eventTemplateId,
          )?.id,
          position,
          jobId,
          organizationId: viewer.orgId,
        }),
      ),
    )
    .returning({ id: stage.id, name: stage.name, kind: stage.kind })
  return { jobId, stages }
}

export async function createJob(viewer: Viewer, input: JobInput) {
  const columns = toColumns(input)
  if (!canCloseAt(columns.closesAt, null)) throw new Error(closingDateInPast)
  return getDb().transaction(async (tx) => {
    if (columns.departmentId) {
      await lockDepartmentForUse(tx, viewer.orgId, columns.departmentId)
    }
    if (columns.locationId) {
      await lockLocationForUse(tx, viewer.orgId, columns.locationId)
    }
    return (await insertJob(tx, viewer, columns)).jobId
  })
}

/**
 * Saves a job's details. `original` is what the form started from: if the
 * stored details differ, someone else saved first and must not be overwritten.
 */
export function updateJob(
  viewer: Viewer,
  jobId: string,
  input: JobInput,
  original: JobInput,
) {
  return getDb().transaction(async (tx) => {
    const current = await lockJob(tx, viewer, jobId, 'editPost')
    const columns = toColumns(input)
    const before = toColumns(original)
    // Both removed the closing date.
    if (!current.closesAt && !columns.closesAt)
      before.closesAt = before.closesAtTimeZone = null
    const fields = Object.keys(before) as (keyof typeof before)[]
    if (
      fields.some((field) => !isDeepStrictEqual(current[field], before[field]))
    ) {
      throw new Error(
        'Someone else changed this job after you opened it. Copy your changes, then reload the page.',
      )
    }
    if (current.status === 'open' && !input.description) {
      throw new Error('A published job needs a description.')
    }
    if (!canCloseAt(columns.closesAt, current.closesAt)) {
      throw new Error(closingDateInPast)
    }
    // Those it already has can stay, also when they are archived.
    if (columns.departmentId && columns.departmentId !== current.departmentId) {
      await lockDepartmentForUse(tx, viewer.orgId, columns.departmentId)
    }
    if (columns.locationId && columns.locationId !== current.locationId) {
      await lockLocationForUse(tx, viewer.orgId, columns.locationId)
    }
    await tx.update(job).set(columns).where(eq(job.id, jobId))
  })
}

export async function updateFormSettings(
  viewer: Viewer,
  jobId: string,
  { formFields, confirmationTemplateId }: z.output<typeof formTabSchema>,
) {
  await getDb().transaction(async (tx) => {
    const current = await lockJob(tx, viewer, jobId, 'editPost')
    if (confirmationTemplateId) {
      await lockConfirmationForUse(tx, viewer.orgId, confirmationTemplateId)
    }
    await tx
      .update(job)
      .set({
        confirmationTemplateId,
        formFields: formFields && { ...current.formFields, ...formFields },
      })
      .where(eq(job.id, jobId))
  })
}

/** Copies a job with its stages, questions and page sections into a new draft. */
export function duplicateJob(viewer: Viewer, jobId: string) {
  return getDb().transaction(async (tx) => {
    const original = await lockJob(tx, viewer, jobId, 'editPost')
    // `undefined` lets the database fill in its default.
    const fresh = { id: undefined, createdAt: undefined, updatedAt: undefined }
    const [copy] = await tx
      .insert(job)
      .values({
        ...original,
        ...fresh,
        title: `${original.title.slice(0, 113)} (copy)`,
        slug: null,
        status: 'draft',
        publishedAt: null,
        closesAt: null,
        closesAtTimeZone: null,
        isSample: false,
        createdBy: viewer.userId,
      })
      .returning({ id: job.id })
    const newId = copy!.id
    await addLead(tx, viewer, newId)

    const stages = await tx.select().from(stage).where(eq(stage.jobId, jobId))
    const copies = new Map(stages.map(({ id }) => [id, randomUUID()]))
    await tx.insert(stage).values(
      stages.map((row) => ({
        ...row,
        ...fresh,
        id: copies.get(row.id),
        jobId: newId,
      })),
    )
    const automations = await tx
      .select()
      .from(stageAutomation)
      .where(inArray(stageAutomation.stageId, [...copies.keys()]))
    if (automations.length > 0) {
      await tx.insert(stageAutomation).values(
        automations.map(({ createdAt, updatedAt, ...row }) => ({
          ...row,
          stageId: copies.get(row.stageId)!,
        })),
      )
    }
    const questions = await tx
      .select()
      .from(jobQuestion)
      .where(eq(jobQuestion.jobId, jobId))
    if (questions.length > 0) {
      await tx
        .insert(jobQuestion)
        .values(questions.map((row) => ({ ...row, ...fresh, jobId: newId })))
    }
    const sections = await tx
      .select()
      .from(pageSection)
      .where(eq(pageSection.jobId, jobId))
    if (sections.length > 0) {
      // With the same photos: a file is deleted with the last section that has it.
      await tx
        .insert(pageSection)
        .values(sections.map((row) => ({ ...row, ...fresh, jobId: newId })))
    }
    return newId
  })
}

/** Publishing a job past the plan's open jobs. */
export class OpenJobLimitError extends Error {}

/**
 * `openJobLimit` comes from the plan, see db/billing.ts. Null: no limit.
 * Returns whether reopening removed a closing date that has passed.
 */
export function changeJobStatus(
  viewer: Viewer,
  jobId: string,
  action: JobAction,
  openJobLimit: number | null = null,
): Promise<boolean> {
  return getDb().transaction(async (tx) => {
    // One status change at a time per organization, so two jobs published
    // together cannot pick the same address.
    await tx
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, viewer.orgId))
      .for('no key update')
    const { right, from }: { right: JobRight; from: readonly JobStatus[] } =
      jobActions[action]
    const current = await lockJob(tx, viewer, jobId, right)

    if (!from.includes(current.status)) {
      throw new Error('Someone else changed this job. Reload the page.')
    }
    if (action === 'close' || action === 'archive') {
      const status = action === 'close' ? 'closed' : 'archived'
      await tx.update(job).set({ status }).where(eq(job.id, jobId))
      return false
    }
    // An archived draft was never public, so it goes back to being a draft.
    if (action === 'reopen' && !current.publishedAt) {
      await tx.update(job).set({ status: 'draft' }).where(eq(job.id, jobId))
      return false
    }
    if (current.isSample) throw new Error(sampleRefused)
    const closingDatePassed =
      current.closesAt !== null && current.closesAt <= new Date()
    if (action === 'publish' && closingDatePassed) {
      throw new Error(
        'The closing date has passed. Change or remove it before you publish this job.',
      )
    }
    if (!current.description) {
      throw new Error('Write a description before publishing this job.')
    }
    // The lock above makes jobs published at the same time count each other.
    if (
      openJobLimit !== null &&
      (await countOpenJobs(viewer.orgId, tx)) >= openJobLimit
    ) {
      throw new OpenJobLimitError(
        `You can have ${openJobLimit} open ${openJobLimit === 1 ? 'job' : 'jobs'} at the moment. Close one, or get room for more in Settings, Billing.`,
      )
    }
    await tx
      .update(job)
      .set({
        status: 'open',
        slug: current.slug ?? (await freeSlug(tx, viewer.orgId, current.title)),
        publishedAt: current.publishedAt ?? new Date(),
        // Or the job would close again at once.
        ...(closingDatePassed && { closesAt: null, closesAtTimeZone: null }),
      })
      .where(eq(job.id, jobId))
    return closingDatePassed
  })
}

/** Closes the open jobs of all organizations whose closing date has passed. */
export async function closeExpiredJobs(): Promise<void> {
  await getDb()
    .update(job)
    .set({ status: 'closed' })
    .where(and(eq(job.status, 'open'), lte(job.closesAt, new Date())))
}

async function freeSlug(tx: Tx, orgId: string, title: string) {
  const base = slugify(title) || 'job'
  const rows = await tx
    .select({ slug: job.slug })
    .from(job)
    .where(and(eq(job.organizationId, orgId), like(job.slug, `${base}%`)))
  const taken = new Set(rows.map((row) => row.slug))
  let slug = base
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`
  return slug
}

export function listStages(viewer: Viewer, jobId: string) {
  return getDb()
    .select({
      id: stage.id,
      name: stage.name,
      kind: stage.kind,
      /** The traits to look at, or none. */
      scorecard: stage.scorecard,
      eventTemplate: {
        id: eventTemplate.id,
        name: eventTemplate.name,
        archived: eventTemplate.archived,
      },
      /** Null for who cannot see the candidates. */
      applicants: sql<
        number | null
      >`case when ${hasRight(viewer, 'seeCandidates', stage.jobId)} then count(${application.id})::int end`,
    })
    .from(stage)
    .leftJoin(application, eq(application.stageId, stage.id))
    .leftJoin(eventTemplate, eq(eventTemplate.id, stage.eventTemplateId))
    .where(
      and(
        eq(stage.organizationId, viewer.orgId),
        eq(stage.jobId, jobId),
        seesJob(viewer, stage.jobId),
      ),
    )
    .groupBy(stage.id, eventTemplate.id)
    .orderBy(asc(stage.position))
}

/** Adds a stage in front of Hired, the last one. Returns its id. */
export function addStage(viewer: Viewer, jobId: string, name: string) {
  return getDb().transaction(async (tx) => {
    await lockJob(tx, viewer, jobId, 'manageJob')
    const [hired] = await tx
      .select({ position: stage.position })
      .from(stage)
      .where(and(eq(stage.jobId, jobId), eq(stage.kind, 'hired')))
    const { position } = hired!
    await tx
      .update(stage)
      .set({ position: sql`${stage.position} + 1` })
      .where(and(eq(stage.jobId, jobId), gte(stage.position, position)))
    const [row] = await tx
      .insert(stage)
      .values({
        name,
        position,
        jobId,
        kind: 'in_progress',
        organizationId: viewer.orgId,
      })
      .returning({ id: stage.id })
    return row!.id
  })
}

/** Makes changes to one stage wait for each other. Fails for who may not change
 * the stages of its job. */
async function lockStage(tx: Tx, viewer: Viewer, stageId: string) {
  const [row] = await tx
    .select()
    .from(stage)
    .where(
      and(
        eq(stage.id, stageId),
        eq(stage.organizationId, viewer.orgId),
        seesJob(viewer, stage.jobId),
      ),
    )
    .for('no key update')
  if (!row) throw new Error('This stage does not exist.')
  await checkRight(tx, viewer, 'manageJob', row.jobId)
  return row
}

export async function renameStage(
  viewer: Viewer,
  stageId: string,
  name: string,
) {
  await getDb().transaction(async (tx) => {
    await lockStage(tx, viewer, stageId)
    await tx.update(stage).set({ name }).where(eq(stage.id, stageId))
  })
}

/** Gives a stage a scorecard, or takes it away without any traits. `original` is
 * what the change was made to. */
export async function saveStageScorecard(
  viewer: Viewer,
  stageId: string,
  traits: string[],
  original: string[],
) {
  await getDb().transaction(async (tx) => {
    const current = await lockStage(tx, viewer, stageId)
    if (!isDeepStrictEqual(current.scorecard, original)) {
      throw new Error(scorecardChanged)
    }
    await tx
      .update(stage)
      .set({ scorecard: checkTraits(traits) })
      .where(eq(stage.id, stageId))
  })
}

/** Gives a stage an event template, or takes it away with null. `original` is what
 * the change was made to. */
export async function saveStageEventTemplate(
  viewer: Viewer,
  stageId: string,
  eventTemplateId: string | null,
  original: string | null,
  isUndo = false,
) {
  await getDb().transaction(async (tx) => {
    const current = await lockStage(tx, viewer, stageId)
    if (current.eventTemplateId !== original) {
      throw new Error(
        'Someone else changed this stage, so this was not saved. The list now shows theirs.',
      )
    }
    if (eventTemplateId) {
      await lockEventTemplateForUse(tx, viewer.orgId, eventTemplateId, isUndo)
    }
    await tx.update(stage).set({ eventTemplateId }).where(eq(stage.id, stageId))
  })
}

const automaticEmailColumns = {
  subject: stageAutomation.subject,
  body: stageAutomation.body,
  sendAs: stageAutomation.sendAs,
  delayMinutes: stageAutomation.delayMinutes,
  active: stageAutomation.active,
}

/** The automatic emails of a job's stages, only for who may change them. */
export const listAutomaticEmails = (viewer: Viewer, jobId: string) =>
  getDb()
    .select({
      stageId: stageAutomation.stageId,
      ...automaticEmailColumns,
      /** The name of `sendAs`, unless that account was deleted. */
      sender: user.name,
    })
    .from(stageAutomation)
    .innerJoin(stage, eq(stage.id, stageAutomation.stageId))
    .leftJoin(user, eq(user.id, stageAutomation.sendAs))
    .where(
      and(
        eq(stageAutomation.organizationId, viewer.orgId),
        eq(stage.jobId, jobId),
        hasRight(viewer, 'manageJob', stage.jobId),
      ),
    )

/** Proves that a change of a stage's automatic email replaced `before` with
 * `after`, so that only an Undo of it can bring back who can't send any more.
 * shortcut: it also works later, once the stage has `after` again. Store the
 * changes if that ever matters. */
const undoKeyOf = (
  stageId: string,
  before: AutomaticEmail | null,
  after: AutomaticEmail | null,
) =>
  createHmac('sha256', getEnv().AUTH_SECRET)
    .update(
      `automatic-email:${JSON.stringify([
        stageId,
        // Always with the fields in the same order.
        ...automaticEmailSchema.nullable().array().parse([before, after]),
      ])}`,
    )
    .digest('hex')

function isSame(given: string, expected: string) {
  const [a, b] = [Buffer.from(given), Buffer.from(expected)]
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Gives a stage an automatic email, or takes it away with null. `original` is
 * what the change was made to. Returns the `undoKey` for the change back. */
export async function saveAutomaticEmail(
  viewer: Viewer,
  stageId: string,
  input: AutomaticEmail | null,
  original: AutomaticEmail | null,
  undoKey = '',
): Promise<string | undefined> {
  return getDb().transaction(async (tx) => {
    const { kind, jobId } = await lockStage(tx, viewer, stageId)
    if (kind === 'applied') {
      throw new Error('The Applied stage cannot have an automatic email.')
    }
    const next = automaticEmailSchema.nullable().parse(input)
    if (next?.sendAs && !isSame(undoKey, undoKeyOf(stageId, next, original))) {
      const senders = await listTeamSenders(viewer, jobId, tx)
      if (!senders.some(({ id }) => id === next.sendAs)) {
        throw new Error(senderRefused)
      }
    }
    const isIt = eq(stageAutomation.stageId, stageId)
    const [current = null] = await tx
      .select(automaticEmailColumns)
      .from(stageAutomation)
      .where(isIt)
    // Saved before, and the answer was lost.
    if (isDeepStrictEqual(current, next)) return undefined
    if (!isDeepStrictEqual(current, original)) {
      throw new Error(automaticEmailChanged)
    }
    await tx.delete(stageAutomation).where(isIt)
    if (next) {
      await tx
        .insert(stageAutomation)
        .values({ ...next, stageId, organizationId: viewer.orgId })
    }
    return undoKeyOf(stageId, current, next)
  })
}

/** Deletes a stage. Its applications, if any, move to `moveTo` first. Without it,
 * only those of candidates in Recently deleted do, to the Applied stage. */
export function deleteStage(
  viewer: Viewer,
  jobId: string,
  stageId: string,
  moveTo?: string,
) {
  return getDb().transaction(async (tx) => {
    await lockJob(tx, viewer, jobId, 'manageJob')
    const stages = await tx
      .select({
        id: stage.id,
        name: stage.name,
        kind: stage.kind,
        position: stage.position,
      })
      .from(stage)
      .where(eq(stage.jobId, jobId))
    const target = stages.find((row) => row.id === stageId)
    if (!target) throw new Error('This stage does not exist.')
    if (target.kind === 'applied' || target.kind === 'hired') {
      throw new Error('The Applied and Hired stages cannot be deleted.')
    }

    const next = stages.find((row) =>
      moveTo ? row.id === moveTo : row.kind === 'applied',
    )
    if (!next || next === target) {
      throw new Error('Choose another stage of this job.')
    }
    const rows = await lockApplications(
      tx,
      eq(applicationTable.stageId, stageId),
      applicationTable,
    )
    // Nobody is asked about candidates in Recently deleted.
    if (
      !moveTo &&
      (await tx.$count(application, eq(application.stageId, stageId)))
    ) {
      throw new Error('Choose where to move the applications.')
    }
    await moveApplications(tx, viewer, rows, next)
    // One that someone moved here while this ran.
    if (
      await tx.$count(applicationTable, eq(applicationTable.stageId, stageId))
    )
      throw new Error('Choose where to move the applications.')
    // From here on nobody can add a review for it.
    const [deleted] = await tx
      .select({ name: stage.name })
      .from(stage)
      .where(eq(stage.id, stageId))
      .for('update')
    await tx
      .delete(review)
      .where(and(eq(review.stageId, stageId), eq(review.status, 'draft')))
    await tx
      .update(review)
      .set({ stageName: deleted!.name })
      .where(eq(review.stageId, stageId))
    await tx.delete(stage).where(eq(stage.id, stageId))
    // Without a gap, a stage's position is its place in the list.
    await tx
      .update(stage)
      .set({ position: sql`${stage.position} - 1` })
      .where(and(eq(stage.jobId, jobId), gt(stage.position, target.position)))
  })
}

const selectQuestions = (condition: SQL | undefined) =>
  getDb()
    .select({
      id: jobQuestion.id,
      label: jobQuestion.label,
      type: jobQuestion.type,
      options: jobQuestion.options,
      required: jobQuestion.required,
    })
    .from(jobQuestion)
    .where(condition)
    .orderBy(asc(jobQuestion.position))

export const listQuestions = (viewer: Viewer, jobId: string) =>
  selectQuestions(
    and(
      eq(jobQuestion.organizationId, viewer.orgId),
      eq(jobQuestion.jobId, jobId),
      seesJob(viewer, jobQuestion.jobId),
    ),
  )

const isQuestion = (viewer: Viewer, jobId: string, questionId: string) =>
  and(
    eq(jobQuestion.id, questionId),
    eq(jobQuestion.jobId, jobId),
    eq(jobQuestion.organizationId, viewer.orgId),
    seesJob(viewer, jobQuestion.jobId),
  )

/** Updates a question, or adds one at the end when there is no id.
 * Returns the question's id. */
export function saveQuestion(
  viewer: Viewer,
  jobId: string,
  questionId: string | undefined,
  input: QuestionInput,
) {
  return getDb().transaction(async (tx) => {
    await lockJob(tx, viewer, jobId, 'editPost')
    if (questionId) {
      const rows = await tx
        .update(jobQuestion)
        .set(input)
        .where(isQuestion(viewer, jobId, questionId))
        .returning({ id: jobQuestion.id })
      if (rows.length === 0) throw new Error('This question does not exist.')
      return questionId
    }
    const [last] = await tx
      .select({ position: jobQuestion.position })
      .from(jobQuestion)
      .where(eq(jobQuestion.jobId, jobId))
      .orderBy(desc(jobQuestion.position))
      .limit(1)
    const [row] = await tx
      .insert(jobQuestion)
      .values({
        ...input,
        jobId,
        organizationId: viewer.orgId,
        position: last ? last.position + 1 : 0,
      })
      .returning({ id: jobQuestion.id })
    return row!.id
  })
}

export async function deleteQuestion(
  viewer: Viewer,
  jobId: string,
  questionId: string,
) {
  await getDb().transaction(async (tx) => {
    const deleted = await tx
      .delete(jobQuestion)
      .where(isQuestion(viewer, jobId, questionId))
      .returning({ id: jobQuestion.id })
    // Failing brings it back.
    if (deleted.length > 0) await checkRight(tx, viewer, 'editPost', jobId)
  })
}

/** Puts stages or questions in the order of `ids`, which must list them all. */
export function reorder(
  viewer: Viewer,
  jobId: string,
  list: 'stages' | 'questions',
  ids: string[],
) {
  const table = list === 'stages' ? stage : jobQuestion
  return getDb().transaction(async (tx) => {
    const right = list === 'stages' ? 'manageJob' : 'editPost'
    await lockJob(tx, viewer, jobId, right)
    const rows = await tx
      .select({ id: table.id })
      .from(table)
      .where(eq(table.jobId, jobId))
    const known = new Set(rows.map((row) => row.id))
    if (
      ids.length !== known.size ||
      new Set(ids).size !== ids.length ||
      !ids.every((id) => known.has(id))
    ) {
      // Perhaps by the same person, while an Undo was on its way.
      throw new Error(
        'The list has changed meanwhile, so its order was not saved.',
      )
    }
    for (const [position, id] of ids.entries()) {
      await tx.update(table).set({ position }).where(eq(table.id, id))
    }
    if (list === 'stages') {
      const ordered = await tx
        .select({ kind: stage.kind })
        .from(stage)
        .where(eq(stage.jobId, jobId))
        .orderBy(asc(stage.position))
      if (ordered[0]?.kind !== 'applied' || ordered.at(-1)?.kind !== 'hired') {
        throw new Error('Applied must stay first and Hired last.')
      }
    }
  })
}

// The functions below serve the public and take no orgId from a session.

const isListed = (orgId: string) =>
  and(
    eq(job.organizationId, orgId),
    eq(job.status, 'open'),
    eq(job.visibility, 'public'),
  )

/** The open jobs to show in public lists, so without the unlisted ones. */
export function listOpenJobs(orgId: string) {
  return getDb()
    .select({
      slug: sql<string>`${job.slug}`,
      title: job.title,
      department: departmentName,
      location: locationName,
      workplaceType: job.workplaceType,
      employmentType: job.employmentType,
      publishedAt: job.publishedAt,
      updatedAt: job.updatedAt,
    })
    .from(job)
    .leftJoin(department, eq(department.id, job.departmentId))
    .leftJoin(location, eq(location.id, job.locationId))
    .where(isListed(orgId))
    .orderBy(desc(job.publishedAt))
}

/** The same jobs with everything that job boards ask for. */
export const listFeedJobs = (orgId: string) =>
  getDb()
    .select({
      job,
      slug: sql<string>`${job.slug}`,
      location: locationName,
      address: addressColumns,
    })
    .from(job)
    .leftJoin(location, eq(location.id, job.locationId))
    .where(isListed(orgId))
    .orderBy(desc(job.publishedAt))

/** The names that those jobs have from a list, in the order of the settings. */
async function listOpenNames(
  orgId: string,
  table: typeof department | typeof location,
  usedBy: typeof job.departmentId | typeof job.locationId,
) {
  const rows = await getDb()
    .select({ name: table.name })
    .from(table)
    .innerJoin(job, eq(usedBy, table.id))
    .where(isListed(orgId))
    .groupBy(table.id)
    .orderBy(
      asc(table.archived),
      asc(table.position),
      asc(sql`lower(${table.name})`),
    )
  return rows.map((row) => row.name)
}

export const listOpenDepartments = (orgId: string) =>
  listOpenNames(orgId, department, job.departmentId)

export const listOpenLocations = (orgId: string) =>
  listOpenNames(orgId, location, job.locationId)

const findWithOrganization = async (condition: SQL | undefined) => {
  const [row] = await getDb()
    .select({
      job,
      organization,
      department: departmentName,
      location: locationName,
      address: addressColumns,
    })
    .from(job)
    .innerJoin(organization, eq(organization.id, job.organizationId))
    .leftJoin(department, eq(department.id, job.departmentId))
    .leftJoin(location, eq(location.id, job.locationId))
    .where(condition)
  return row
}

/**
 * Looks up a job by its public address. Drafts have no slug yet, so their id
 * works too. The caller must hide jobs that are not open from the public.
 */
export const findJobByAddress = (orgSlug: string, jobSlug: string) =>
  findWithOrganization(
    and(
      eq(organization.slug, orgSlug),
      isUuid(jobSlug) ? eq(job.id, jobSlug) : eq(job.slug, jobSlug),
    ),
  )

/** The questions in the form of a job that the caller may show. */
export const listPublicQuestions = (jobId: string) =>
  selectQuestions(eq(jobQuestion.jobId, jobId))

/** A job that takes applications. */
export const findOpenJob = (jobId: string) =>
  findWithOrganization(and(eq(job.id, jobId), eq(job.status, 'open')))
