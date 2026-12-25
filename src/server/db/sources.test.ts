import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { arrival } from '#/lib/application.ts'
import { exportCandidate } from '#/server/candidate-export.ts'
import * as applications from '#/server/db/applications.ts'
import type { NewApplication } from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import { deleteCandidate, deleteOrganization } from '#/server/db/deletion.ts'
import { exportApplications } from '#/server/db/exports.ts'
import * as jobs from '#/server/db/jobs.ts'
import {
  activity,
  application,
  candidate,
  organization,
  source,
  user,
} from '#/server/db/schema.ts'
import { listSources } from '#/server/db/sources.ts'

let orgA: string
let orgB: string
let ada: string
let jobId: string

const names = [
  'Careers page',
  'Event',
  'GitHub',
  'Indeed',
  'LinkedIn',
  'Referral',
  'Widget',
]

async function createOrg(slug: string) {
  const [row] = await getDb()
    .insert(organization)
    .values({ name: slug, slug })
    .returning()
  return row!.id
}

const apply = (name: string, from: NewApplication['source']) =>
  applications.createApplication(orgA, jobId, {
    fullName: name,
    email: `${name}@example.com`,
    phone: null,
    linkedinUrl: null,
    coverLetter: null,
    source: from,
    consentGivenAt: null,
    actorId: typeof from === 'string' ? undefined : ada,
    resume: null,
    answers: [],
  })

const named = async (name: string, orgId = orgA) =>
  (await listSources(orgId)).find((row) => row.name === name)!
const find = async (id: string) =>
  (await applications.findApplication(orgA, id))!
const originOf = async (id: string) => {
  const [row] = await getDb()
    .select({ origin: application.origin, sourceId: application.sourceId })
    .from(application)
    .where(eq(application.id, id))
  return row
}

beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  orgA = await createOrg('a')
  orgB = await createOrg('b')
  const [row] = await getDb()
    .insert(user)
    .values({ name: 'Ada', email: 'ada@example.com' })
    .returning()
  ada = row!.id
  jobId = await jobs.createJob(orgA, ada, { ...newJob, title: 'Cook' })
})

it('a new company starts with seven sources, once', async () => {
  // Someone may even apply before the team looks at the list.
  await Promise.all([
    ...Array.from({ length: 5 }, () => listSources(orgA)),
    apply('grace', 'embed'),
    apply('alan', 'careers_page'),
  ])
  const rows = await listSources(orgA)
  expect(rows.map((row) => row.name)).toEqual(names)
  expect(rows.filter((row) => row.system).map((row) => row.name)).toEqual([
    'Careers page',
    'Widget',
  ])
})

it('keeps where someone came from, also in the timeline and exports', async () => {
  const linkedIn = await named('LinkedIn')
  const cases = [
    ['page', 'careers_page', 'applied', 'Careers page'],
    ['widget', 'embed', 'applied', 'Widget'],
    ['found', linkedIn, 'sourced', 'LinkedIn'],
    ['nowhere', {}, 'sourced', 'Added by the team'],
  ] as const
  for (const [name, from, origin, shown] of cases) {
    const id = await apply(name, from)
    const { source: text, timeline } = await find(id)
    expect(text).toBe(shown)
    expect(timeline[0]!.data).toEqual({ origin, source: shown })
    expect(await originOf(id)).toEqual({
      origin,
      sourceId: name === 'nowhere' ? null : (await named(shown)).id,
    })
  }

  // The timeline keeps the name of the day.
  await getDb()
    .update(source)
    .set({ name: 'Social' })
    .where(eq(source.id, linkedIn.id))
  const filter = { q: '', stage: '', status: '' } as const
  const { rows } = await applications.listApplications(orgA, {
    ...filter,
    page: 1,
  })
  const row = rows.find(({ fullName }) => fullName === 'found')!
  expect(row.source).toBe('Social')
  expect((await find(row.id)).timeline[0]!.data.source).toBe('LinkedIn')

  let csv = ''
  for await (const part of exportApplications(orgA, filter)) csv += part
  for (const { fullName, source: text } of rows) {
    expect(csv).toMatch(new RegExp(`^${fullName},.*,Active,,${text},`, 'm'))
  }
  // The zip is not compressed.
  const zip = Buffer.from(
    (await exportCandidate(orgA, ada, row.candidateId))!,
  ).toString()
  expect(zip).toContain('"source": "Social"')
  expect(zip).toContain('"source": "LinkedIn"')
})

it('reads timeline entries from before there were sources', async () => {
  const id = await apply('grace', {})
  await getDb()
    .update(activity)
    .set({ data: { source: 'careers_page' } })
  const { candidate: person } = await find(id)
  const zip = await exportCandidate(orgA, ada, person.id)
  expect(Buffer.from(zip!).toString()).not.toContain('careers_page')
  expect(
    ['careers_page', 'embed', 'manual', 'referral', undefined].map((old) =>
      Object.values(arrival({ source: old })),
    ),
  ).toEqual([
    ['applied', 'Careers page'],
    ['applied', 'Widget'],
    ['sourced', 'Added by the team'],
    ['sourced', 'Referral'],
    ['applied', 'Careers page'],
  ])
})

describe('refuses', () => {
  it('system, unknown and other companies’ sources, and saves nothing', async () => {
    const refused = [
      await named('Careers page'),
      await named('Widget'),
      { id: crypto.randomUUID() },
      await named('LinkedIn', orgB),
    ]
    for (const from of refused) {
      await expect(apply('grace', from)).rejects.toThrow('Choose another one')
    }
    expect(await getDb().$count(application)).toBe(0)
    expect(await getDb().$count(candidate)).toBe(0)
    // Each company sees only its own.
    const own = (await listSources(orgA)).map((row) => row.id)
    const theirs = (await listSources(orgB)).map((row) => row.id)
    expect(theirs.filter((id) => own.includes(id))).toEqual([])
  })

  it('to delete a source in use, which stays when the candidate goes', async () => {
    const event = await named('Event')
    const id = await apply('grace', event)
    const remove = () =>
      getDb().delete(source).where(eq(source.id, event.id)).returning()
    await expect(remove()).rejects.toThrow()
    await deleteCandidate(orgA, ada, (await find(id)).candidate.id)
    expect((await listSources(orgA)).map((row) => row.name)).toEqual(names)
    expect(await remove()).toHaveLength(1)
  })
})

it('deleting a company removes its sources, also those in use', async () => {
  await apply('grace', await named('Event'))
  await apply('alan', 'careers_page')
  await listSources(orgB)
  await deleteOrganization(orgA, 'a')
  const left = await getDb().select().from(source)
  expect(left).toHaveLength(7)
  expect(new Set(left.map((row) => row.organizationId))).toEqual(
    new Set([orgB]),
  )
})
