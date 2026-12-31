import { and, asc, desc, eq, inArray, notExists, or, sql } from 'drizzle-orm'
import { unionAll } from 'drizzle-orm/pg-core'
import type { Viewed } from '#/lib/recently-viewed.ts'
import { isUuid } from '#/lib/schemas.ts'
import { matchingApplications } from '#/server/db/applications.ts'
import { contains, getDb } from '#/server/db/client.ts'
import { departmentName } from '#/server/db/departments.ts'
import {
  hasRight,
  hasRightOnPerson,
  isInPool,
  seesJob,
} from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import { matchesWords } from '#/server/db/jobs.ts'
import { locationName } from '#/server/db/locations.ts'
import {
  application,
  candidate,
  department,
  job,
  location,
} from '#/server/db/schema.ts'

/** How many of each kind are shown. */
const SHOWN = 5

const firstOf = <T>(rows: T[]) => ({
  rows: rows.slice(0, SHOWN),
  more: rows.length > SHOWN,
})

/** The candidates and jobs that match a text, of all statuses. Each person is
 * there once, with the newest application that the viewer can see, or else from
 * the talent pool, with their own id and no job title. */
export async function search(viewer: Viewer, q: string) {
  const newest = getDb()
    .selectDistinctOn([candidate.id], {
      id: application.id,
      at: application.appliedAt,
      fullName: candidate.fullName,
      email: candidate.email,
      jobTitle: sql<string | null>`${job.title}`.as('job_title'),
    })
    .from(application)
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .innerJoin(job, eq(job.id, application.jobId))
    .where(matchingApplications(viewer, { q, stage: '', status: '' }))
    .orderBy(candidate.id, desc(application.appliedAt), asc(application.id))
  const pooled = getDb()
    .select({
      id: candidate.id,
      at: sql`${candidate.pooledAt}`.mapWith(candidate.createdAt).as('at'),
      fullName: candidate.fullName,
      email: candidate.email,
      jobTitle: sql<string | null>`null`.as('job_title'),
    })
    .from(candidate)
    .where(
      and(
        eq(candidate.organizationId, viewer.orgId),
        isInPool(viewer),
        or(contains(candidate.fullName, q), contains(candidate.email, q)),
        notExists(
          getDb()
            .select({ id: application.id })
            .from(application)
            .where(
              and(
                eq(application.candidateId, candidate.id),
                hasRight(viewer, 'seeCandidates', application.jobId),
              ),
            ),
        ),
      ),
    )
  const people = unionAll(newest, pooled).as('people')
  const [candidates, jobs] = await Promise.all([
    getDb()
      .select({
        id: people.id,
        fullName: people.fullName,
        email: people.email,
        jobTitle: people.jobTitle,
      })
      .from(people)
      .orderBy(
        // With a word in the name that starts with the text.
        desc(contains(sql`' ' || ${people.fullName}`, ` ${q}`)),
        desc(people.at),
        asc(people.id),
      )
      .limit(SHOWN + 1),
    getDb()
      .select({
        id: job.id,
        title: job.title,
        department: departmentName,
        location: locationName,
        status: job.status,
      })
      .from(job)
      .leftJoin(department, eq(department.id, job.departmentId))
      .leftJoin(location, eq(location.id, job.locationId))
      .where(
        and(
          eq(job.organizationId, viewer.orgId),
          seesJob(viewer, job.id),
          matchesWords(q),
        ),
      )
      .orderBy(desc(eq(job.status, 'open')), desc(job.createdAt), asc(job.id))
      .limit(SHOWN + 1),
  ])
  return { candidates: firstOf(candidates), jobs: firstOf(jobs) }
}

/** The people and jobs behind what a browser remembers, in the same order.
 * Leaves out what the viewer cannot see. Each is there once, with the page that
 * was viewed last. */
export async function listRecentlyViewed(viewer: Viewer, viewed: Viewed[]) {
  const idsOf = (isOne: (page: Viewed['page']) => boolean) =>
    viewed.filter(({ page, id }) => isOne(page) && isUuid(id)).map((v) => v.id)
  const [applications, candidates, jobs] = await Promise.all([
    getDb()
      .select({
        id: application.id,
        candidateId: application.candidateId,
        name: candidate.fullName,
        jobTitle: job.title,
      })
      .from(application)
      .innerJoin(candidate, eq(candidate.id, application.candidateId))
      .innerJoin(job, eq(job.id, application.jobId))
      .where(
        and(
          eq(application.organizationId, viewer.orgId),
          inArray(
            application.id,
            idsOf((page) => page === 'applications'),
          ),
          hasRight(viewer, 'seeCandidates', application.jobId),
        ),
      ),
    getDb()
      .select({ id: candidate.id, name: candidate.fullName })
      .from(candidate)
      .where(
        and(
          eq(candidate.organizationId, viewer.orgId),
          inArray(
            candidate.id,
            idsOf((page) => page === 'candidates'),
          ),
          hasRightOnPerson(viewer, 'seeCandidates'),
        ),
      ),
    getDb()
      .select({ id: job.id, title: job.title, status: job.status })
      .from(job)
      .where(
        and(
          eq(job.organizationId, viewer.orgId),
          inArray(
            job.id,
            idsOf((page) => page !== 'applications' && page !== 'candidates'),
          ),
          seesJob(viewer, job.id),
        ),
      ),
  ])
  type Row =
    | ({ page: 'applications' } & (typeof applications)[number])
    | ({ page: 'candidates' } & (typeof candidates)[number])
    | ({
        page: Exclude<Viewed['page'], 'applications' | 'candidates'>
      } & (typeof jobs)[number])
  const seen = new Set<string>()
  const isNew = (id: string) => !seen.has(id) && Boolean(seen.add(id))
  return viewed
    .flatMap(({ page, id }): Row[] => {
      if (page === 'applications') {
        return applications
          .filter((row) => row.id === id && isNew(row.candidateId))
          .map((row) => ({ page, ...row }))
      }
      if (page === 'candidates') {
        return candidates
          .filter((row) => row.id === id && isNew(id))
          .map((row) => ({ page, ...row }))
      }
      return jobs
        .filter((row) => row.id === id && isNew(id))
        .map((row) => ({ page, ...row }))
    })
    .slice(0, SHOWN)
}
