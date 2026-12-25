import { readFileSync } from 'node:fs'
import { asc, eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Client } from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { defaultRejectionReasons } from '#/lib/application.ts'
import { rejectedReason } from '#/server/db/rejection-reasons.ts'
import { application, rejectionReason } from '#/server/db/schema.ts'
import {
  createDatabase,
  databaseUrl,
  testDatabase,
} from '../../../test/database.ts'

// Runs the migration on rows from before it, in a database of its own.

const url = databaseUrl(`${testDatabase}_migration`)
const client = new Client({ connectionString: url })
const migration = '0014_rejection_reasons'

const apply = async (tag: string) => {
  const text = readFileSync(`drizzle/${tag}.sql`, 'utf8')
  for (const statement of text.split('--> statement-breakpoint')) {
    await client.query(statement)
  }
}

/** The reasons before the migration, by the candidate's name. */
const before: Record<string, string | null> = {
  ...Object.fromEntries(defaultRejectionReasons.map((name) => [name, name])),
  details: 'Missing skills: No sourdough',
  colon: 'Other: moved: to Bern: soon ',
  typed: 'Wants to work: remotely',
  similar: 'Other people were better',
  case: 'missing skills',
  bare: 'Other: ',
  spaces: '  Other',
  none: null,
}

beforeAll(async () => {
  await createDatabase(url)
  await client.connect()
  const journal = JSON.parse(
    readFileSync('drizzle/meta/_journal.json', 'utf8'),
  ) as { entries: { tag: string }[] }
  const tags = journal.entries.map((entry) => entry.tag)
  for (const tag of tags.slice(0, tags.indexOf(migration))) await apply(tag)

  for (const company of ['a', 'b', 'empty']) {
    await client.query(
      'insert into organization (name, slug) values ($1, $1)',
      [company],
    )
    if (company === 'empty') continue
    await client.query(
      `insert into job (organization_id, title, workplace_type, employment_type, salary_currency, salary_period, visibility, closes_at, closes_at_time_zone)
       select id, 'Cook', 'remote', 'full_time', 'EUR', 'year', 'unlisted', now(), 'Europe/Zurich' from organization where slug = $1`,
      [company],
    )
    await client.query(
      `insert into stage (organization_id, job_id, name, position, kind)
       select organization_id, id, 'Applied', 0, 'applied' from job
       where organization_id = (select id from organization where slug = $1)`,
      [company],
    )
    for (const [name, reason] of Object.entries(before)) {
      await client.query(
        `with person as (
           insert into candidate (organization_id, full_name, email)
           select id, $2, $2 from organization where slug = $1 returning *
         )
         insert into application (organization_id, job_id, candidate_id, stage_id, status, rejected_reason, source)
         select p.organization_id, s.job_id, p.id, s.id, 'rejected', $3, 'manual'
         from person p join stage s on s.organization_id = p.organization_id`,
        [company, name, reason],
      )
    }
  }
  await apply(migration)
}, 30_000)
afterAll(() => client.end())

it('keeps the reason text of every application', async () => {
  const shown = await drizzle(client, { casing: 'snake_case' })
    .select({ id: application.id, reason: rejectedReason })
    .from(application)
    .leftJoin(
      rejectionReason,
      eq(rejectionReason.id, application.rejectedReasonId),
    )
    .orderBy(asc(application.id))
  const { rows } = await client.query<{ id: string; name: string }>(
    `select a.id, c.full_name as name from application a
     join candidate c on c.id = a.candidate_id order by a.id`,
  )
  expect(rows).toHaveLength(2 * Object.keys(before).length)
  expect(shown).toEqual(
    rows.map(({ id, name }) => ({ id, reason: before[name] })),
  )
})

it('links only the reasons that the app could save', async () => {
  const { rows } = await client.query<{ name: string }>(
    `select c.full_name as name, r.name as reason, a.rejected_details as details
     from application a join candidate c on c.id = a.candidate_id
     join organization o on o.id = a.organization_id and o.slug = 'a'
     left join rejection_reason r on r.id = a.rejected_reason_id
       and r.organization_id = a.organization_id`,
  )
  const find = (name: string) => rows.find((row) => row.name === name)
  expect(find('Other')).toMatchObject({ reason: 'Other', details: null })
  expect(find('details')).toMatchObject({
    reason: 'Missing skills',
    details: 'No sourdough',
  })
  expect(find('colon')).toMatchObject({
    reason: 'Other',
    details: 'moved: to Bern: soon ',
  })
  for (const name of ['typed', 'similar', 'case', 'spaces', 'none']) {
    expect(find(name)).toMatchObject({ reason: null, details: before[name] })
  }
})

it('gives every company the seven reasons in order, with the right counts', async () => {
  const { rows } = await client.query<{
    slug: string
    names: string[]
    counts: number[]
  }>(
    `select o.slug, array_agg(r.name order by r.position) as names,
       array_agg((select count(*)::int from application a
         where a.rejected_reason_id = r.id) order by r.position) as counts
     from organization o join rejection_reason r on r.organization_id = o.id
     where not r.archived and o.rejection_reasons_added
     group by o.slug order by o.slug`,
  )
  const names = [...defaultRejectionReasons]
  // Alone, and with details for "Missing skills" and twice for "Other".
  const counts = [1, 2, 1, 1, 1, 1, 3]
  expect(rows).toEqual([
    { slug: 'a', names, counts },
    { slug: 'b', names, counts },
    { slug: 'empty', names, counts: names.map(() => 0) },
  ])
})
