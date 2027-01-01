import { and, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { ApplicationOrigin, SystemSource } from '#/lib/application.ts'
import type { ReportRange } from '#/lib/reports.ts'
import { isRealJob } from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import { hasRight } from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import { application } from '#/server/db/schema.ts'

// The figures of the reports page. As everywhere, the viewer comes from the
// caller's verified membership.

type Scope = ReportRange & { viewer: Viewer; jobId?: string }

/** Whether a time is on one of the report's days. */
const inRange = ({ from, to }: Scope, time: SQL) => sql`
  ${time} >= ${from}::date::timestamp at time zone 'UTC'
  and ${time} < (${to}::date + 1)::timestamp at time zone 'UTC'`

/** Rows of jobs whose candidates the viewer can see, and of the job if there is
 * one. Never of the sample job. */
const ofJobs = ({ viewer, jobId }: Scope, organizationId: SQL, id: SQL) =>
  and(
    sql`${organizationId} = ${viewer.orgId}`,
    hasRight(viewer, 'seeCandidates', id),
    isRealJob(viewer.orgId, id),
    jobId ? sql`${id} = ${jobId}` : undefined,
  )

const inScope = (scope: Scope) =>
  ofJobs(scope, sql`a.organization_id`, sql`a.job_id`)

async function query<T extends Record<string, unknown>>(text: SQL) {
  return (await getDb().execute<T>(text)).rows
}

/** Hires and rejections count on the day they happened, unless undone. So does the
 * first email that someone on the team sent to a person who applied. */
async function headline(scope: Scope) {
  const lastTime = (type: string, condition = sql``) => sql`(
    select max(e.created_at) from activity e
    where e.application_id = a.id and e.type = ${type} ${condition})`
  const [row] = await query<{
    openJobs: number
    applications: number
    hires: number
    daysToHire: number | null
    rejections: number
    daysToReply: number | null
  }>(sql`
    with hired as (
      select a.applied_at,
        ${lastTime('moved', sql`and e.data->'to'->>'kind' = 'hired'`)} as at
      from ${application} a where ${inScope(scope)} and a.status = 'hired'
    ), rejected as (
      select ${lastTime('rejected')} as at
      from ${application} a where ${inScope(scope)} and a.status = 'rejected'
    ), replied as (
      -- A scheduled email is stored anew when it is sent.
      select a.applied_at, min(e.created_at) as at
      from ${application} a join email_message e on e.application_id = a.id
      where ${inScope(scope)} and a.origin = 'applied'
        and e.to_candidate and e.sent_by is not null and e.status = 'sent'
      group by a.id, a.applied_at
    )
    select
      (select count(*)::int from job j
        where ${ofJobs(scope, sql`j.organization_id`, sql`j.id`)}
          and j.status = 'open') as "openJobs",
      (select count(*)::int from ${application} a
        where ${inScope(scope)} and ${inRange(scope, sql`a.applied_at`)}) as "applications",
      (select count(*)::int from hired where ${inRange(scope, sql`at`)}) as "hires",
      (select avg(extract(epoch from at - applied_at) / 86400)::float8
        from hired where ${inRange(scope, sql`at`)}) as "daysToHire",
      (select count(*)::int from rejected where ${inRange(scope, sql`at`)}) as "rejections",
      (select avg(extract(epoch from at - applied_at) / 86400)::float8
        from replied where ${inRange(scope, sql`at`)}) as "daysToReply"`)
  return row!
}

/**
 * Also lists the days, weeks or months without applications. Weeks count from
 * the first day of the report, so that only the last one can be shorter.
 */
const applicationsOverTime = (scope: Scope) => {
  const { from, to, step } = scope
  const startOf = (time: SQL) =>
    step === 'month'
      ? sql`date_trunc('month', ${time})`
      : sql`date_bin(${`1 ${step}`}::interval, ${time}, ${from}::timestamp)`
  return query<{ day: string; applications: number }>(sql`
    select
      greatest(start::date, ${from}::date)::text as day,
      count(a.id)::int as applications
    from generate_series(
      ${startOf(sql`${from}::timestamp`)},
      ${to}::timestamp,
      ${`1 ${step}`}::interval
    ) start
    left join ${application} a
      on ${startOf(sql`a.applied_at at time zone 'UTC'`)} = start
      and ${inScope(scope)} and ${inRange(scope, sql`a.applied_at`)}
    group by start order by start`)
}

const KINDS = sql`array['applied', 'in_progress', 'offer', 'hired']`

/**
 * How many of the people who applied got at least as far as each stage. Those
 * who were rejected or withdrew count up to the stage they were in. Stages of
 * different jobs are compared by their kind.
 */
const funnel = (scope: Scope) =>
  query<{ stage: string; reached: number; now: number }>(
    scope.jobId
      ? sql`
        select s.name as stage,
          count(a.id) filter (where current.position >= s.position)::int as reached,
          count(a.id) filter (
            where current.id = s.id and a.status in ('active', 'hired'))::int as now
        from stage s
        left join ${application} a on a.job_id = s.job_id
          and ${inScope(scope)} and ${inRange(scope, sql`a.applied_at`)}
        left join stage current on current.id = a.stage_id
        where ${ofJobs(scope, sql`s.organization_id`, sql`s.job_id`)}
        group by s.id order by s.position`
      : sql`
        select k.kind as stage,
          count(a.id) filter (
            where array_position(${KINDS}, current.kind) >= k.position)::int as reached,
          count(a.id) filter (
            where current.kind = k.kind and a.status in ('active', 'hired'))::int as now
        from unnest(${KINDS}) with ordinality k (kind, position)
        left join ${application} a
          on ${inScope(scope)} and ${inRange(scope, sql`a.applied_at`)}
        left join stage current on current.id = a.stage_id
        group by k.kind, k.position order by k.position`,
  )

const sources = (scope: Scope) =>
  query<{
    /** Empty when the team added them without a source. */
    name: string | null
    system: SystemSource | null
    applications: number
  }>(sql`
    select s.name, s.system, count(*)::int as applications
    from ${application} a left join source s on s.id = a.source_id
    where ${inScope(scope)} and ${inRange(scope, sql`a.applied_at`)}
    group by s.id order by count(*) desc, lower(s.name)`)

/** Views of each job's page, and how many people applied themselves. */
const jobViews = (scope: Scope) =>
  query<{ title: string; views: number; applied: number }>(sql`
    select j.title, v.views, count(a.id)::int as applied
    from (
      select job_id, sum(count)::int as views from job_view_daily d
      where ${ofJobs(scope, sql`d.organization_id`, sql`d.job_id`)}
        and d.day between ${scope.from}::date and ${scope.to}::date
      group by job_id
    ) v
    join job j on j.id = v.job_id
    left join ${application} a on a.job_id = j.id and a.origin = 'applied'
      and ${inScope(scope)} and ${inRange(scope, sql`a.applied_at`)}
    group by j.id, v.views order by v.views desc, lower(j.title), j.id`)

async function origins(scope: Scope) {
  const [row] = await query<Record<ApplicationOrigin, number>>(sql`
    select count(*) filter (where a.origin = 'applied')::int as applied,
      count(*) filter (where a.origin = 'sourced')::int as sourced
    from ${application} a
    where ${inScope(scope)} and ${inRange(scope, sql`a.applied_at`)}`)
  return row!
}

/**
 * Average days that people spent in a stage before they left it: by moving on,
 * or by being rejected or withdrawing. Time between a rejection and its undoing
 * does not count. People who are still in the stage are left out, because
 * nobody knows yet how long they will stay.
 */
const daysInStage = (scope: Scope) => {
  const key = scope.jobId ? 'id' : 'kind'
  return query<{ stage: string; days: number; people: number }>(sql`
    with events as (
      select a.id as application, a.applied_at as at, 0 as place,
        s.${sql.raw(key)}::text as stage, true as open
      from ${application} a
      join stage s on s.job_id = a.job_id and s.kind = 'applied'
      where ${inScope(scope)} and ${inRange(scope, sql`a.applied_at`)}
      union all
      select a.id, e.created_at, 1,
        e.data->'to'->>${key},
        case when e.type = 'restored' then true
          when e.type in ('rejected', 'withdrawn') then false end
      from activity e join ${application} a on a.id = e.application_id
      where ${inScope(scope)} and ${inRange(scope, sql`a.applied_at`)}
        and e.type in ('moved', 'rejected', 'withdrawn', 'restored')
    ), numbered as (
      -- Events that change only the stage, or only whether it is open, keep
      -- the other value of the event before them.
      select *, count(stage) over history as stage_number,
        count(open) over history as open_number,
        lead(at) over history as until
      from events
      window history as (partition by application order by at, place)
    ), periods as (
      select application, at, until,
        max(stage) over (partition by application, stage_number) as stage,
        bool_or(open) over (partition by application, open_number) as open
      from numbered
    ), stays as (
      select stage, sum(extract(epoch from until - at)) / 86400 as days
      from periods where open
      group by application, stage having bool_and(until is not null)
    )
    select ${scope.jobId ? sql`s.name` : sql`stays.stage`} as stage,
      avg(days)::float8 as days, count(*)::int as people
    from stays
    ${
      scope.jobId
        ? sql`join stage s on s.id::text = stays.stage
            where s.kind <> 'hired' group by s.id order by s.position`
        : sql`where stays.stage <> 'hired' group by stays.stage
            order by array_position(${KINDS}, stays.stage)`
    }`)
}

export async function getReport(
  viewer: Viewer,
  range: ReportRange,
  jobId?: string,
) {
  const scope = { ...range, viewer, jobId }
  const [numbers, overTime, stages, bySource, byOrigin, stageDays, views] =
    await Promise.all([
      headline(scope),
      applicationsOverTime(scope),
      funnel(scope),
      sources(scope),
      origins(scope),
      daysInStage(scope),
      jobViews(scope),
    ])
  return {
    numbers,
    overTime,
    stages,
    sources: bySource,
    origins: byOrigin,
    stageDays,
    jobViews: views,
  }
}
