import { asc, eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import type { Client } from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'
import {
  applicationTable as application,
  candidateTable as candidate,
  source,
} from '#/server/db/schema.ts'
import { sourceName } from '#/server/db/sources.ts'
import { databaseBefore } from '../../../test/database.ts'

// Runs the migration on rows from before it, in a database of its own.

let client: Client

/** What people saw before the migration, by the old value. */
const shown = {
  careers_page: 'Careers page',
  embed: 'Widget',
  manual: 'Added by the team',
  referral: 'Referral',
}

/** Every column that the migration must not touch. */
const others = async () => {
  const { rows } = await client.query<Record<string, unknown>>(
    'select * from application order by id',
  )
  return rows.map(({ source: _, origin: __, source_id: ___, ...row }) => row)
}
let before: Record<string, unknown>[]

beforeAll(async () => {
  const database = await databaseBefore('0015_sources')
  client = database.client
  for (const company of ['a', 'b', 'empty']) {
    await client.query(
      'insert into organization (name, slug) values ($1, $1)',
      [company],
    )
    if (company === 'empty') continue
    await client.query(
      `insert into job (organization_id, title, workplace_type, employment_type, salary_currency, salary_period)
       select id, 'Cook', 'remote', 'full_time', 'EUR', 'year' from organization where slug = $1`,
      [company],
    )
    await client.query(
      `insert into stage (organization_id, job_id, name, position, kind)
       select organization_id, id, 'Applied', 0, 'applied' from job
       where organization_id = (select id from organization where slug = $1)`,
      [company],
    )
    for (const old of Object.keys(shown)) {
      await client.query(
        `with person as (
           insert into candidate (organization_id, full_name, email)
           select id, $2, $2 from organization where slug = $1 returning *
         )
         insert into application (organization_id, job_id, candidate_id, stage_id, rejected_details, cover_letter, source)
         select p.organization_id, s.job_id, p.id, s.id, 'details', 'letter', $2
         from person p join stage s on s.organization_id = p.organization_id`,
        [company, old],
      )
    }
  }
  before = await others()
  await database.migrate()
}, 30_000)
afterAll(() => client.end())

it('gives every application its origin and source, and changes nothing else', async () => {
  const rows = await drizzle(client, { casing: 'snake_case' })
    .select({
      old: candidate.fullName,
      origin: application.origin,
      shown: sourceName,
      system: source.system,
      orgId: application.organizationId,
      sourceOrgId: source.organizationId,
    })
    .from(application)
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .leftJoin(source, eq(source.id, application.sourceId))
    .orderBy(asc(application.organizationId), asc(candidate.fullName))
  const expected = [
    ['careers_page', 'applied', 'careers_page'],
    ['embed', 'applied', 'embed'],
    ['manual', 'sourced', null],
    ['referral', 'sourced', null],
  ]
  expect(rows.map((row) => [row.old, row.origin, row.system])).toEqual([
    ...expected,
    ...expected,
  ])
  expect(rows.map((row) => row.shown)).toEqual([
    ...Object.values(shown),
    ...Object.values(shown),
  ])
  for (const row of rows) {
    expect(row.sourceOrgId).toBe(row.old === 'manual' ? null : row.orgId)
  }
  expect(await others()).toEqual(before)
})

it('gives every company the seven sources once', async () => {
  const { rows } = await client.query(
    `select o.slug, array_agg(s.name order by s.name collate "C") as names,
       array_agg(s.name order by s.name collate "C") filter (where s.system is not null) as system
     from organization o join source s on s.organization_id = o.id
     group by o.slug order by o.slug`,
  )
  const names = [
    'Careers page',
    'Event',
    'GitHub',
    'Indeed',
    'LinkedIn',
    'Referral',
    'Widget',
  ]
  const system = ['Careers page', 'Widget']
  expect(rows).toEqual(
    ['a', 'b', 'empty'].map((slug) => ({ slug, names, system })),
  )
})
