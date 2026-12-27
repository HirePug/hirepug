import { eq, sql } from 'drizzle-orm'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import type { ActivityData } from '#/lib/application.ts'
import { reportRange } from '#/lib/reports.ts'
import * as applications from '#/server/db/applications.ts'
import type { NewApplication } from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import { exportApplications, exportCandidates } from '#/server/db/exports.ts'
import * as jobs from '#/server/db/jobs.ts'
import { listReasons } from '#/server/db/rejection-reasons.ts'
import { getReport } from '#/server/db/reports.ts'
import {
  activity,
  application,
  applicationAnswer,
  candidate,
  organization,
  source,
  user,
} from '#/server/db/schema.ts'
import { listSources } from '#/server/db/sources.ts'
import { seedLarge } from '#/server/db/seed.ts'
import { asOwner, joinAsOwner } from '../../../test/viewer.ts'

const everything = { q: '', stage: '', status: '' } as const
const collect = async (parts: AsyncGenerator<string>) => {
  let text = ''
  for await (const part of parts) text += part
  return text
}

async function reset() {
  await getDb().delete(organization)
  await getDb().delete(user)
}

describe('with the demo data', () => {
  let orgId: string
  beforeAll(async () => {
    await reset()
    orgId = await seedLarge()
  }, 30_000)

  it('leaves Postgres with the right size of each table', async () => {
    const { rows } = await getDb().execute<{ name: string; count: number }>(
      sql`select relname as name, reltuples::int as count from pg_class
        where oid in ('application'::regclass, 'candidate'::regclass, 'activity'::regclass)`,
    )
    const counts = Object.fromEntries(rows.map((row) => [row.name, row.count]))
    expect(counts.application).toBeCloseTo(5_000, -2)
    expect(counts.candidate).toBeCloseTo(5_000, -2)
    expect(counts.activity).toBeGreaterThan(5_000)
  })

  // Works everything out again in JavaScript, from all rows.
  async function recompute(from: string, to: string, jobId?: string) {
    const day = (date: Date) => date.toISOString().slice(0, 10)
    const within = (date?: Date) =>
      date !== undefined && day(date) >= from && day(date) <= to
    const apps = (await getDb().select().from(application)).filter(
      (row) => !jobId || row.jobId === jobId,
    )
    const byApplication = new Map<string, (typeof activity.$inferSelect)[]>()
    for (const row of await getDb().select().from(activity)) {
      const rows = byApplication.get(row.applicationId) ?? []
      byApplication.set(row.applicationId, [...rows, row])
    }
    const last = (id: string, matches: (data: ActivityData) => boolean) =>
      (byApplication.get(id) ?? [])
        .filter((row) => row.type !== 'applied' && matches(row.data))
        .map((row) => row.createdAt)
        .sort((a, b) => a.getTime() - b.getTime())
        .at(-1)
    const hires = apps
      .filter((row) => row.status === 'hired')
      .map((row) => ({
        from: row.appliedAt,
        at: last(row.id, (data) => data.to?.kind === 'hired'),
      }))
      .filter((row) => within(row.at))
    const days = hires.map(
      (row) => (row.at!.getTime() - row.from.getTime()) / 86_400_000,
    )
    return {
      day,
      applied: apps.filter((row) => within(row.appliedAt)),
      hires: hires.length,
      daysToHire: days.reduce((sum, value) => sum + value, 0) / days.length,
      rejections: apps.filter(
        (row) =>
          row.status === 'rejected' && within(last(row.id, (data) => !data.to)),
      ).length,
    }
  }

  it.each(['30d', '90d', '12m'] as const)(
    'every figure of the last %s is right',
    async (period) => {
      const range = reportRange({ period, from: '', to: '' })
      const [first] = await jobs.listJobs(asOwner(orgId), {
        status: 'open',
        q: '1',
      })
      for (const jobId of [undefined, first!.id]) {
        const report = await getReport(asOwner(orgId), range, jobId)
        const expected = await recompute(range.from, range.to, jobId)
        const { applied } = expected
        expect(applied.length).toBeGreaterThan(10)
        expect(report.numbers).toEqual({
          openJobs: jobId ? 1 : 10,
          applications: applied.length,
          hires: expected.hires,
          daysToHire: expect.closeTo(expected.daysToHire, 3),
          rejections: expected.rejections,
        })

        const starts = report.overTime.map((row) => row.day)
        expect(starts[0]).toBe(range.from)
        expect(starts).toEqual([...starts].sort())
        if (range.step === 'week') {
          // Every week is a whole one, except for the last.
          const gaps = starts
            .slice(1)
            .map((start, i) => Date.parse(start) - Date.parse(starts[i]!))
          expect(new Set(gaps)).toEqual(new Set([7 * 86_400_000]))
        }
        expect(report.overTime.map((row) => row.applications)).toEqual(
          starts.map(
            (start, i) =>
              applied.filter((row) => {
                const day = expected.day(row.appliedAt)
                return day >= start && day < (starts[i + 1] ?? '9999')
              }).length,
          ),
        )

        const used = await getDb().select().from(source)
        for (const { name, applications: found } of report.sources) {
          const id = used.find((row) => row.name === name)!.id
          expect(found).toBe(
            applied.filter((row) => row.sourceId === id).length,
          )
        }
        expect(
          report.sources.reduce((sum, row) => sum + row.applications, 0),
        ).toBe(applied.length)
        // Everyone reached the first stage.
        expect(report.stages[0]!.reached).toBe(applied.length)
      }
    },
  )

  it('exports every row once, across batches', async () => {
    const text = await collect(exportApplications(asOwner(orgId), everything))
    const names = text.trim().split('\r\n').slice(1)
    expect(names).toHaveLength(5000)
    expect(new Set(names.map((line) => line.split(',')[1])).size).toBe(5000)
    const people = await collect(
      exportCandidates(asOwner(orgId), { ...everything, status: 'hired' }),
    )
    expect(people.trim().split('\r\n')).toHaveLength(1001)
  })
})

describe('with known dates', () => {
  let orgId: string
  let userId: string
  let jobId: string
  let stages: Awaited<ReturnType<typeof jobs.listStages>>

  beforeEach(async () => {
    await reset()
    const [person] = await getDb()
      .insert(user)
      .values({ name: 'Ada', email: 'ada@x.com' })
      .returning()
    userId = person!.id
    const [org] = await getDb()
      .insert(organization)
      .values({ name: 'A', slug: 'a' })
      .returning()
    orgId = org!.id
    await joinAsOwner(userId, orgId)
    jobId = await jobs.createJob(asOwner(orgId, userId), {
      ...newJob,
      title: 'Cook',
    })
    stages = await jobs.listStages(asOwner(orgId), jobId)
  })

  const snapshot = (name: string) => {
    const { id, kind } = stages.find((row) => row.name === name)!
    return { id, name, kind }
  }

  /** An application with its history, as day of January 2027 and event. */
  async function add(
    name: string,
    history: [number, string][],
    status: 'active' | 'hired' | 'rejected',
  ) {
    const at = (day: number) => new Date(Date.UTC(2027, 0, day, 12))
    const [person] = await getDb()
      .insert(candidate)
      .values({
        organizationId: orgId,
        fullName: name,
        email: `${crypto.randomUUID()}@x.com`,
      })
      .returning()
    let current = 'Applied'
    const events: {
      type: 'moved' | 'rejected' | 'restored'
      createdAt: Date
      data: ActivityData
    }[] = []
    for (const [day, event] of history.slice(1)) {
      if (event === 'rejected' || event === 'restored') {
        events.push({ type: event, createdAt: at(day), data: {} })
      } else {
        const data = { from: snapshot(current), to: snapshot(event) }
        events.push({ type: 'moved', createdAt: at(day), data })
        current = event
      }
    }
    const [row] = await getDb()
      .insert(application)
      .values({
        organizationId: orgId,
        jobId,
        candidateId: person!.id,
        stageId: snapshot(current).id,
        status,
        origin: 'applied',
        sourceId: (await listSources(orgId)).find(
          (item) => item.name === 'Careers page',
        )!.id,
        appliedAt: at(history[0]![0]),
      })
      .returning()
    if (events.length > 0) {
      await getDb()
        .insert(activity)
        .values(
          events.map((event) => ({
            ...event,
            organizationId: orgId,
            applicationId: row!.id,
          })),
        )
    }
    return row!.id
  }

  const january = { from: '2027-01-01', to: '2027-01-31', step: 'day' } as const

  it('works out the days to hire and the days in each stage', async () => {
    await add(
      'Hired',
      [
        [1, 'applied'],
        [3, 'Screening'],
        [8, 'Interview'],
        [15, 'Hired'],
      ],
      'hired',
    )
    // 4 days in Applied, then 2 in Screening before and 1 after the rejection.
    await add(
      'Back again',
      [
        [1, 'applied'],
        [5, 'Screening'],
        [7, 'rejected'],
        [20, 'restored'],
        [21, 'Interview'],
      ],
      'active',
    )
    // Hired, but by mistake.
    await add(
      'Mistake',
      [
        [1, 'applied'],
        [2, 'Hired'],
        [3, 'Applied'],
      ],
      'active',
    )
    const report = await getReport(asOwner(orgId), january, jobId)
    expect(report.numbers).toMatchObject({
      hires: 1,
      daysToHire: 14,
      rejections: 0,
    })
    expect(report.stageDays).toEqual([
      // "Mistake" is in Applied again, so it does not count.
      { stage: 'Applied', days: 3, people: 2 },
      { stage: 'Screening', days: 4, people: 2 },
      // "Back again" is still there.
      { stage: 'Interview', days: 7, people: 1 },
    ])
    expect((await getReport(asOwner(orgId), january)).stageDays).toEqual([
      { stage: 'applied', days: 3, people: 2 },
      // Screening and Interview together: 12 days, for the one who left both.
      { stage: 'in_progress', days: 12, people: 1 },
    ])
  })

  it('counts people up to the stage they reached', async () => {
    await add(
      'Rejected',
      [
        [1, 'applied'],
        [2, 'Interview'],
        [3, 'rejected'],
      ],
      'rejected',
    )
    await add('New', [[4, 'applied']], 'active')
    expect((await getReport(asOwner(orgId), january, jobId)).stages).toEqual([
      { stage: 'Applied', reached: 2, now: 1 },
      { stage: 'Screening', reached: 1, now: 0 },
      { stage: 'Interview', reached: 1, now: 0 },
      { stage: 'Offer', reached: 0, now: 0 },
      { stage: 'Hired', reached: 0, now: 0 },
    ])
    expect((await getReport(asOwner(orgId), january)).stages).toEqual([
      { stage: 'applied', reached: 2, now: 1 },
      { stage: 'in_progress', reached: 1, now: 0 },
      { stage: 'offer', reached: 0, now: 0 },
      { stage: 'hired', reached: 0, now: 0 },
    ])
  })

  it('counts origins and sources as separately written SQL does', async () => {
    const other = await jobs.createJob(asOwner(orgId, userId), {
      ...newJob,
      title: 'Baker',
    })
    const [org] = await getDb()
      .insert(organization)
      .values({ name: 'B', slug: 'b' })
      .returning()
    await joinAsOwner(userId, org!.id)
    const theirs = await jobs.createJob(asOwner(org!.id, userId), newJob)
    const named = async (company: string, name: string) =>
      (await listSources(company)).find((row) => row.name === name)!
    const linkedIn = await named(orgId, 'LinkedIn')
    const referral = await named(orgId, 'Referral')
    // Job, day of January 2027, where from.
    const people: [string, number, NewApplication['source']][] = [
      [jobId, 4, linkedIn],
      [jobId, 5, linkedIn],
      [other, 6, linkedIn],
      [jobId, 7, 'careers_page'],
      [other, 8, 'careers_page'],
      [jobId, 9, 'embed'],
      [jobId, 10, {}],
      [other, 20, referral],
      [theirs, 5, await named(org!.id, 'GitHub')],
      [theirs, 5, 'embed'],
    ]
    for (const [job, day, from] of people) {
      const { id } = await applications.createApplication(
        job === theirs ? org!.id : orgId,
        job,
        {
          fullName: 'Ada',
          email: `${crypto.randomUUID()}@x.com`,
          phone: null,
          linkedinUrl: null,
          coverLetter: null,
          source: from,
          consentGivenAt: null,
          resume: null,
          answers: [],
        },
      )
      await getDb()
        .update(application)
        .set({ appliedAt: new Date(Date.UTC(2027, 0, day, 12)) })
        .where(eq(application.id, id))
    }

    const custom = reportRange(
      { period: 'custom', from: '2027-01-05', to: '2027-01-10' },
      new Date('2027-02-01'),
    )
    for (const range of [january, custom]) {
      for (const job of [undefined, jobId, other]) {
        const report = await getReport(asOwner(orgId), range, job)
        const matches = sql`organization_id = ${orgId}
          and (applied_at at time zone 'UTC')::date between ${range.from} and ${range.to}
          and job_id = coalesce(${job ?? null}::uuid, job_id)`
        const { rows: bySource } = await getDb().execute(sql`
          select (select name from source where id = found.source_id) as name,
            (select system from source where id = found.source_id) as system,
            applications
          from (select source_id, count(*)::int as applications
            from application where ${matches} group by source_id) found`)
        expect(report.sources).toHaveLength(bySource.length)
        expect(report.sources).toEqual(expect.arrayContaining(bySource))
        const { rows: byOrigin } = await getDb().execute(sql`
          select origin, count(*)::int as n from application
          where ${matches} group by origin order by origin`)
        expect(
          Object.entries(report.origins)
            .filter(([, n]) => n > 0)
            .map(([origin, n]) => ({ origin, n })),
        ).toEqual(byOrigin)
        const total = report.numbers.applications
        expect(report.origins.applied + report.origins.sourced).toBe(total)
        expect(
          report.sources.reduce((sum, row) => sum + row.applications, 0),
        ).toBe(total)
      }
    }
    // The biggest first, and by hand.
    const all = await getReport(asOwner(orgId), january)
    expect(all.origins).toEqual({ applied: 3, sourced: 5 })
    expect(all.sources).toEqual([
      { name: 'LinkedIn', system: null, applications: 3 },
      { name: 'Careers page', system: 'careers_page', applications: 2 },
      { name: 'Referral', system: null, applications: 1 },
      { name: 'Widget', system: 'embed', applications: 1 },
      { name: null, system: null, applications: 1 },
    ])
  })

  it('shows nothing of another organization', async () => {
    await add('New', [[4, 'applied']], 'active')
    const [other] = await getDb()
      .insert(organization)
      .values({ name: 'B', slug: 'b' })
      .returning()
    for (const job of [undefined, jobId]) {
      const report = await getReport(asOwner(other!.id), january, job)
      expect(report.numbers.applications).toBe(0)
      expect(report.sources).toEqual([])
      expect(report.origins).toEqual({ applied: 0, sourced: 0 })
      expect(report.stageDays).toEqual([])
      expect(report.stages.every((row) => row.reached === 0)).toBe(true)
      expect(report.overTime.every((row) => !row.applications)).toBe(true)
    }
    const filter = { ...everything, jobId }
    for (const text of [
      await collect(exportCandidates(asOwner(other!.id), filter)),
      await collect(exportApplications(asOwner(other!.id), filter)),
    ]) {
      expect(text.trim().split('\r\n')).toHaveLength(1)
    }
  })

  it('exports the answers of one job, and names as text', async () => {
    for (const label of ['Why?', 'Salary']) {
      await jobs.saveQuestion(asOwner(orgId), jobId, undefined, {
        label,
        type: 'short_text',
        options: [],
        required: false,
      })
    }
    const [, salary] = await jobs.listQuestions(asOwner(orgId), jobId)
    const id = await add('=HYPERLINK("x")', [[4, 'applied']], 'active')
    await getDb().insert(applicationAnswer).values({
      organizationId: orgId,
      applicationId: id,
      questionId: salary!.id,
      value: '1,000',
    })
    const other = (await listReasons(orgId)).find((r) => r.name === 'Other')!
    await applications.changeApplications(asOwner(orgId, userId), [id], {
      action: 'reject',
      reasonId: other.id,
    })
    const one = await collect(
      exportApplications(asOwner(orgId), { ...everything, jobId }),
    )
    const [header, row] = one.split('\r\n')
    expect(header).toMatch(/Rejected at \(UTC\),Why\?,Salary$/)
    expect(row).toMatch(
      /^"'=HYPERLINK\(""x""\)",.*,Cook,Applied,Rejected,Other,Careers page,2027-01-04 12:00,,\d{4}-\d\d-\d\d \d\d:\d\d,,"1,000"$/,
    )
    const all = await collect(exportApplications(asOwner(orgId), everything))
    expect(all.split('\r\n')[0]).not.toContain('Salary')
    await getDb().delete(candidate).where(eq(candidate.organizationId, orgId))
  })
})
