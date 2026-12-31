import { and, count, desc, eq, inArray, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { applicationStatuses, isFiltered } from '#/lib/application.ts'
import type { ApplicationConditions } from '#/lib/application.ts'
import { csvLine } from '#/server/csv.ts'
import type { CsvValue } from '#/server/csv.ts'
import { isRealJob, matchingApplications } from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import { hasRightOnPerson } from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import { listQuestions } from '#/server/db/jobs.ts'
import { findOrganization } from '#/server/db/organizations.ts'
import { rejectedReason } from '#/server/db/rejection-reasons.ts'
import {
  activity,
  application,
  applicationAnswer,
  candidate,
  job,
  rejectionReason,
  source,
  stage,
} from '#/server/db/schema.ts'
import { sourceName } from '#/server/db/sources.ts'

// CSV files, read in pieces so that each query stays small. As everywhere, the
// viewer comes from the caller's verified membership. The sample job is left out,
// and with it the sample candidates.

const BATCH = 500

/** Reads all rows in batches. Each one starts after the last row before it. Fails
 * if the organization was deleted meanwhile, because rows are then missing. */
async function* inBatches<T extends { id: string; position: string }>(
  { orgId }: Viewer,
  read: (after: T | undefined) => Promise<T[]>,
) {
  let last: T | undefined
  do {
    const rows = await read(last)
    if (rows.length > 0) yield rows
    last = rows.length === BATCH ? rows.at(-1) : undefined
  } while (last)
  // Everything goes at once, so all that was read before this was there.
  if (!(await findOrganization(orgId)))
    throw new Error('The organization was deleted during an export.')
}

/** Times as text, because a JavaScript date drops the microseconds. */
const before = (time: SQL, id: SQL, row?: { position: string; id: string }) =>
  row && sql`(${time}, ${id}) < (${row.position}::timestamptz, ${row.id}::uuid)`

/** For queries with `candidate`: whether they are in the file of candidates.
 * Without a filter, it also has people without an application, who can be in the
 * talent pool. */
const isExported = (viewer: Viewer, filter: ApplicationConditions) =>
  and(
    eq(candidate.organizationId, viewer.orgId),
    isFiltered(filter)
      ? inArray(
          candidate.id,
          getDb()
            .select({ id: application.candidateId })
            .from(application)
            .innerJoin(candidate, eq(candidate.id, application.candidateId))
            .innerJoin(stage, eq(stage.id, application.stageId))
            .where(
              and(
                matchingApplications(viewer, filter),
                isRealJob(viewer.orgId, application.jobId),
              ),
            ),
        )
      : and(
          eq(candidate.isSample, false),
          hasRightOnPerson(viewer, 'seeCandidates'),
        ),
  )

export const countExportedCandidates = (
  viewer: Viewer,
  filter: ApplicationConditions,
) => getDb().$count(candidate, isExported(viewer, filter))

export async function* exportCandidates(
  viewer: Viewer,
  filter: ApplicationConditions,
) {
  yield csvLine([
    'Name',
    'Email',
    'Phone',
    'Pronouns',
    'Date of birth',
    'Location',
    'Address',
    'LinkedIn',
    'GitHub',
    'X',
    'Website',
    'Applications',
    'Added at (UTC)',
  ])
  const batches = inBatches<
    typeof candidate.$inferSelect & { applications: number; position: string }
  >(viewer, async (last) => {
    const rows = await getDb()
      .select({
        candidate,
        applications: count(application.id),
        position: sql<string>`${candidate.createdAt}::text`,
      })
      .from(candidate)
      .leftJoin(
        application,
        and(
          eq(application.candidateId, candidate.id),
          isRealJob(viewer.orgId, application.jobId),
        ),
      )
      .where(
        and(
          isExported(viewer, filter),
          before(sql`${candidate.createdAt}`, sql`${candidate.id}`, last),
        ),
      )
      .groupBy(candidate.id)
      .orderBy(desc(candidate.createdAt), desc(candidate.id))
      .limit(BATCH)
    return rows.map(({ candidate: person, ...rest }) => ({
      ...person,
      ...rest,
    }))
  })
  for await (const rows of batches) {
    yield rows
      .map((row) =>
        csvLine([
          row.fullName,
          row.email,
          row.phone,
          row.pronouns,
          row.birthDate,
          row.location,
          row.address,
          row.linkedinUrl,
          row.githubUrl,
          row.xUrl,
          row.websiteUrl,
          row.applications,
          row.createdAt,
        ]),
      )
      .join('')
  }
}

/** When something last happened to an application, if it still holds. */
const happenedAt = (
  status: 'hired' | 'rejected',
  type: 'moved' | 'rejected',
  condition?: SQL,
) =>
  sql<Date | null>`case when ${application.status} = ${status} then (
    select max(${activity.createdAt}) from ${activity}
    where ${and(
      eq(activity.applicationId, application.id),
      eq(activity.type, type),
      condition,
    )}) end`.mapWith(activity.createdAt)

/** The export of a single job also has a column for each of its questions. */
export async function* exportApplications(
  viewer: Viewer,
  filter: ApplicationConditions,
) {
  const questions = filter.jobId
    ? await listQuestions(viewer, filter.jobId)
    : []
  yield csvLine([
    'Name',
    'Email',
    'Job',
    'Stage',
    'Status',
    'Rejection reason',
    'Source',
    'Applied at (UTC)',
    'Hired at (UTC)',
    'Rejected at (UTC)',
    ...questions.map((question) => question.label),
  ])
  const batches = inBatches(viewer, (last?: { id: string; position: string }) =>
    getDb()
      .select({
        id: application.id,
        position: sql<string>`${application.appliedAt}::text`,
        fullName: candidate.fullName,
        email: candidate.email,
        job: job.title,
        stage: stage.name,
        status: application.status,
        rejectedReason,
        source: sourceName,
        appliedAt: application.appliedAt,
        hiredAt: happenedAt(
          'hired',
          'moved',
          sql`${activity.data}->'to'->>'kind' = 'hired'`,
        ),
        rejectedAt: happenedAt('rejected', 'rejected'),
      })
      .from(application)
      .innerJoin(candidate, eq(candidate.id, application.candidateId))
      .innerJoin(stage, eq(stage.id, application.stageId))
      .innerJoin(job, eq(job.id, application.jobId))
      .leftJoin(source, eq(source.id, application.sourceId))
      .leftJoin(
        rejectionReason,
        eq(rejectionReason.id, application.rejectedReasonId),
      )
      .where(
        and(
          matchingApplications(viewer, filter),
          isRealJob(viewer.orgId, application.jobId),
          before(sql`${application.appliedAt}`, sql`${application.id}`, last),
        ),
      )
      .orderBy(desc(application.appliedAt), desc(application.id))
      .limit(BATCH),
  )
  for await (const rows of batches) {
    const answers = new Map<string, string>()
    if (questions.length > 0) {
      const found = await getDb()
        .select()
        .from(applicationAnswer)
        .where(
          inArray(
            applicationAnswer.applicationId,
            rows.map((row) => row.id),
          ),
        )
      for (const { applicationId, questionId, value } of found) {
        answers.set(applicationId + questionId, value)
      }
    }
    yield rows
      .map((row) =>
        csvLine([
          row.fullName,
          row.email,
          row.job,
          row.stage,
          applicationStatuses[row.status],
          row.rejectedReason,
          row.source,
          row.appliedAt,
          row.hiredAt,
          row.rejectedAt,
          ...questions.map(
            (question): CsvValue => answers.get(row.id + question.id) ?? null,
          ),
        ]),
      )
      .join('')
  }
}
