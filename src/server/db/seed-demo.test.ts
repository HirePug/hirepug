import { eq, isNotNull, sql } from 'drizzle-orm'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, it } from 'vitest'
import { defaultRejectionReasons } from '#/lib/application.ts'
import { reportRange } from '#/lib/reports.ts'
import { getAuth } from '#/server/auth.ts'
import { getDb } from '#/server/db/client.ts'
import { listDepartments } from '#/server/db/departments.ts'
import { listLocations } from '#/server/db/locations.ts'
import { listNotifications } from '#/server/db/notifications.ts'
import { getReport } from '#/server/db/reports.ts'
import { listReasons } from '#/server/db/rejection-reasons.ts'
import {
  application,
  candidate,
  organization,
  review,
  stage,
  user,
} from '#/server/db/schema.ts'
import { listScorecards } from '#/server/db/scorecards.ts'
import { listSources } from '#/server/db/sources.ts'
import { listTags } from '#/server/db/tags.ts'
import { listTalentPool } from '#/server/db/talent-pool.ts'
import { TAKEAWAYS, seedDemo } from '#/server/db/seed-demo.ts'
import { getEnv } from '#/server/env.ts'
import { asOwner } from '../../../test/viewer.ts'

let orgId: string
const login = { email: 'seed@example.com', password: 'a long password' }

beforeAll(async () => {
  getEnv().STORAGE_LOCAL_PATH = mkdtempSync(join(tmpdir(), 'hirepug-seed-'))
  await getDb().delete(organization)
  await getDb().delete(user)
  ;({ orgId } = await seedDemo(login))
}, 60_000)

const ownerOf = async () => {
  const [owner] = await getDb()
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, login.email))
  return asOwner(orgId, owner!.id)
}

const count = async (query: ReturnType<typeof sql>) =>
  Number((await getDb().execute<{ n: string }>(query)).rows[0]!.n)

it('makes a believable company that follows HirePug’s rules', async () => {
  expect(
    await count(
      sql`select count(*) n from application where organization_id = ${orgId}`,
    ),
  ).toBeGreaterThan(500)
  // Hired in the Hired stage, and nobody else there unless rejected or gone.
  expect(
    await count(sql`select count(*) n from application a join stage s on s.id = a.stage_id
      where (a.status = 'hired') <> (s.kind = 'hired')
        and a.status not in ('rejected', 'withdrawn')`),
  ).toBe(0)
  // Every application starts with "applied", and nothing happens before it.
  expect(
    await count(sql`select count(*) n from application a where not exists (
      select from activity where application_id = a.id and type = 'applied'
        and created_at = a.applied_at)
      or exists (select from activity where application_id = a.id
        and created_at < a.applied_at)`),
  ).toBe(0)
  expect(
    await count(
      sql`select count(*) n from interview where status = 'scheduled' and starts_at > now()`,
    ),
  ).toBeGreaterThan(0)
  expect(
    await count(sql`select count(*) n from stage s
      join event_template t on t.id = s.event_template_id
      where (s.name, t.name) in (('Screening', 'Phone screen'), ('Interview', 'Video interview'))`),
  ).toBe(2 * (await count(sql`select count(*) n from job`)))
  // A link only for a video call.
  expect(
    await count(
      sql`select count(*) n from interview where (location_type = 'video') <> (location_or_link like 'https://%')`,
    ),
  ).toBe(0)
  // Nothing goes out: emails are only on the timeline.
  expect(
    await count(
      sql`select count(*) n from email_message where status <> 'sent'`,
    ),
  ).toBe(0)
})

it('has one application with a conversation, and an unread answer', async () => {
  const answers = sql`from email_message where direction = 'in'`
  expect(await count(sql`select count(*) n ${answers}`)).toBe(2)
  expect(
    await count(sql`select count(distinct application_id) n ${answers}`),
  ).toBe(1)
  expect(
    await count(sql`select count(*) n ${answers} and read_at is null`),
  ).toBe(1)
  expect(
    await count(sql`select count(*) n from email_message e
      join application a on a.id = e.application_id
      where e.created_at < a.applied_at or e.created_at > now()`),
  ).toBe(0)
})

it('tells its owner of a few things of each type, some of them read', async () => {
  const { items } = await listNotifications(await ownerOf())
  for (const type of ['application', 'answer', 'mention'])
    expect(
      new Set(
        items.filter((item) => item.type === type).map((item) => item.isUnread),
      ),
    ).toEqual(new Set([true, false]))
  expect(
    await count(sql`select count(*) n from notification t
      join application a on a.id = t.application_id
      join "user" u on u.id = t.user_id
      where t.created_at < a.applied_at - interval '1 millisecond'
        or t.created_at > now() or u.email <> ${login.email}`),
  ).toBe(0)
})

it('has reviews in several stages, some hidden from the owner, and one draft', async () => {
  const submitted = sql`from review r where status = 'submitted'`
  expect(
    await count(sql`select count(distinct stage_name) n ${submitted}`),
  ).toBe(3)
  const byOwner = sql`exists (select from review o join "user" u
    on u.id = o.author_id where u.email = ${login.email}
      and o.status = 'submitted' and o.application_id = r.application_id
      and o.stage_id = r.stage_id)`
  expect(
    await count(sql`select count(*) n ${submitted} and ${byOwner}`),
  ).toBeGreaterThan(0)
  expect(
    await count(sql`select count(*) n ${submitted} and not ${byOwner}`),
  ).toBeGreaterThan(0)
  expect(
    await count(sql`select count(*) n from review r
      join "user" u on u.id = r.author_id
      join application a on a.id = r.application_id and a.stage_id = r.stage_id
      where r.status = 'draft' and u.email = ${login.email}`),
  ).toBe(1)
  expect(
    await count(sql`select count(*) n from review where status = 'draft'`),
  ).toBe(1)
})

it('has reviews that say what their verdict says', async () => {
  const reviews = await getDb()
    .select()
    .from(review)
    .where(eq(review.status, 'submitted'))
  expect(new Set(reviews.map((row) => row.verdict)).size).toBe(4)
  for (const { verdict, takeaways } of reviews) {
    expect(TAKEAWAYS[verdict!]).toContain(takeaways)
  }
})

it('has scorecards on two stages, with stars that fit the verdict', async () => {
  const stages = await getDb()
    .selectDistinct({ name: stage.name, scorecard: stage.scorecard })
    .from(stage)
  expect(Object.fromEntries(stages.map((s) => [s.name, s.scorecard]))).toEqual({
    Applied: [],
    Screening: ['Motivation', 'Communication', 'Relevant experience'],
    Interview: ['Job knowledge', 'Problem solving', 'Quality of work'],
    Offer: [],
    Hired: [],
  })
  expect(stages).toHaveLength(5)
  expect(
    (await listScorecards(orgId)).map(({ name, inUse }) => [name, inUse]),
  ).toEqual([
    ['Screening interview', 1],
    ['Skills interview', 1],
    ['Values interview', 0],
  ])

  const reviews = await getDb()
    .select({ review, scorecard: stage.scorecard })
    .from(review)
    .innerJoin(stage, eq(stage.id, review.stageId))
  for (const { review: row, scorecard } of reviews) {
    expect(row.ratings.map(({ trait }) => trait)).toEqual(scorecard)
    if (scorecard.length === 0) continue
    const sum = row.ratings.reduce((all, { stars }) => all + stars!, 0)
    expect(sum / 3 > 3, `${row.verdict} ${sum}`).toBe(row.verdict! > 2)
  }
  const noted = reviews.filter(({ review: row }) =>
    row.ratings.some(({ note }) => note),
  )
  expect(noted.length).toBeGreaterThan(2)
  expect(noted.length).toBeLessThan(reviews.length / 2)
})

it('has figures for every open job in the last 30 days', async () => {
  const report = await getReport(
    asOwner(orgId),
    reportRange({ period: '30d', from: '', to: '' }),
  )
  expect(report.numbers.daysToReply).toBeGreaterThan(0)
  expect(report.jobViews).toHaveLength(report.numbers.openJobs)
  for (const { title, views, applied } of report.jobViews) {
    expect(views, title).toBeGreaterThan(applied)
  }
  expect(
    await count(sql`select count(*) n from job_view_daily v
      join job j on j.id = v.job_id
      where v.day < (j.published_at at time zone 'UTC')::date
        or v.day > (now() at time zone 'UTC')::date`),
  ).toBe(0)
})

it('has the whole team on every job, led by its creator', async () => {
  expect(
    await count(sql`select count(*) n from job j join member m
      on m.organization_id = j.organization_id
      left join job_member jm on jm.job_id = j.id and jm.user_id = m.user_id
      where jm.role is distinct from
        case when m.user_id = j.created_by then 'lead' else 'full_access' end`),
  ).toBe(0)
})

it('has its departments in the list, once each, on its jobs', async () => {
  expect(
    (await listDepartments(orgId)).map((row) => [row.name, row.inUse]),
  ).toEqual([
    ['Engineering', 6],
    ['Design', 2],
    ['Support', 1],
    ['Marketing', 2],
    ['Operations', 2],
    ['Sales', 1],
  ])
})

it('has its locations in the list, once each, and the cities with a country', async () => {
  expect(
    (await listLocations(orgId)).map(({ name, inUse, address }) => [
      name,
      inUse,
      address.city,
      address.countryCode,
    ]),
  ).toEqual([
    ['Berlin', 3, 'Berlin', 'DE'],
    ['Remote, Europe', 3, '', ''],
    ['Lisbon', 2, 'Lisbon', 'PT'],
    ['Remote', 3, '', ''],
    ['London', 2, 'London', 'GB'],
    ['Amsterdam', 1, 'Amsterdam', 'NL'],
  ])
})

it('starts with the default rejection reasons, and uses them', async () => {
  const reasons = await listReasons(orgId)
  expect(reasons.map((row) => row.name)).toEqual([...defaultRejectionReasons])
  expect(reasons.some((row) => row.inUse > 0)).toBe(true)
})

it('starts with the default sources, and uses them', async () => {
  const sources = await listSources(orgId)
  expect(sources.map((row) => row.name)).toEqual([
    'LinkedIn',
    'GitHub',
    'Indeed',
    'Referral',
    'Event',
    'Careers page',
    'Widget',
  ])
  // Only people from the pages applied by themselves.
  expect(
    await count(sql`select count(*) n from application a
      left join source s on s.id = a.source_id
      where (a.origin = 'applied') <> (s.system is not null)`),
  ).toBe(0)
  expect(
    await count(sql`select count(distinct source_id) n from application`),
  ).toBeGreaterThan(3)
})

it('has tags on several people, and more than three on one', async () => {
  const tags = await listTags(asOwner(orgId))
  expect(tags.length).toBeGreaterThan(3)
  for (const { inUse } of tags) expect(inUse).toBeGreaterThan(0)
  expect(
    await count(sql`select count(*) n from (
      select from candidate_tag group by candidate_id having count(*) > 3) p`),
  ).toBe(1)
})

it('has people in the talent pool, one of whom never applied', async () => {
  const pool = await listTalentPool(await ownerOf())
  expect(pool?.total).toBe(4)
  const statuses = await getDb()
    .select({ status: application.status })
    .from(candidate)
    .leftJoin(application, eq(application.candidateId, candidate.id))
    .where(isNotNull(candidate.pooledAt))
  expect(statuses.map(({ status }) => status)).toEqual(
    expect.arrayContaining(['active', 'rejected', null]),
  )
  expect(
    await count(sql`select count(*) n from candidate c
      join application a on a.candidate_id = c.id
      where c.pooled_at > now() or c.pooled_at < c.created_at`),
  ).toBe(0)
})

it('signs in with the chosen password, and refuses to run twice', async () => {
  await expect(
    getAuth().api.signInEmail({ body: login }),
  ).resolves.toMatchObject({ user: { email: login.email } })
  await expect(seedDemo(login)).rejects.toThrow('exists already')
})

it('adds the company to someone who exists, without changing their password', async () => {
  await getDb().delete(organization).where(eq(organization.id, orgId))
  const again = await seedDemo({ ...login, password: 'another password' })
  expect(again.created).toBe(false)
  await expect(
    getAuth().api.signInEmail({ body: login }),
  ).resolves.toBeDefined()
  // Seeds the whole company again, like beforeAll.
}, 60_000)
