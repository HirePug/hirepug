import { eq } from 'drizzle-orm'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { arrival } from '#/lib/application.ts'
import { exportCandidate } from '#/server/candidate-export.ts'
import * as applications from '#/server/db/applications.ts'
import type { NewApplication } from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import { deleteOrganization } from '#/server/db/deletion.ts'
import { exportApplications } from '#/server/db/exports.ts'
import * as jobs from '#/server/db/jobs.ts'
import { forRole } from '#/server/db/managed-list.ts'
import { getReport } from '#/server/db/reports.ts'
import {
  activity,
  application,
  candidate,
  organization,
  source,
  user,
} from '#/server/db/schema.ts'
import * as sources from '#/server/db/sources.ts'
import { deleteForGood } from '../../../test/deletion.ts'
import { createQueueTables } from '../../../test/queue.ts'
import { asOwner, joinAsOwner } from '../../../test/viewer.ts'

let orgA: string
let orgB: string
let ada: string
let jobId: string

const defaults = ['LinkedIn', 'GitHub', 'Indeed', 'Referral', 'Event']
const names = [...defaults, 'Careers page', 'Widget']
const { listSources } = sources

async function createOrg(slug: string) {
  const [row] = await getDb()
    .insert(organization)
    .values({ name: slug, slug })
    .returning()
  return row!.id
}

const apply = (name: string, from: NewApplication['source']) =>
  applications
    .createApplication(orgA, jobId, {
      fullName: name,
      email: `${name}@example.com`,
      phone: null,
      linkedinUrl: null,
      coverLetter: null,
      source: from,
      consentGivenAt: null,
      addedBy: typeof from === 'string' ? undefined : asOwner(orgA, ada),
      resume: null,
      answers: [],
    })
    .then(({ id }) => id)

const named = async (name: string, orgId = orgA) =>
  (await listSources(orgId)).find((row) => row.name === name)!
/** The team's own sources that can be chosen, or the archived ones. */
const own = async (archived = false) =>
  (await listSources(orgA))
    .filter((row) => !row.system && row.archived === archived)
    .map((row) => row.name)
const find = async (id: string) =>
  (await applications.findApplication(asOwner(orgA), id))!
const originOf = async (id: string) => {
  const [row] = await getDb()
    .select({ origin: application.origin, sourceId: application.sourceId })
    .from(application)
    .where(eq(application.id, id))
  return row
}

beforeAll(createQueueTables)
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
  await joinAsOwner(ada, orgA, orgB)
  jobId = await jobs.createJob(asOwner(orgA, ada), { ...newJob, title: 'Cook' })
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

it('renaming a system source keeps it in use, and adds nothing', async () => {
  const page = await named('Careers page')
  const widget = await named('Widget')
  // The old name is free, and does not matter.
  await sources.renameSource(orgA, page.id, 'Our website')
  await sources.renameSource(orgA, widget.id, 'Careers page')
  const applied = await apply('grace', 'careers_page')
  const embedded = await apply('alan', 'embed')
  expect((await originOf(applied))!.sourceId).toBe(page.id)
  expect((await originOf(embedded))!.sourceId).toBe(widget.id)
  expect((await find(applied)).timeline[0]!.data.source).toBe('Our website')
  expect((await listSources(orgA)).map((row) => row.name)).toEqual([
    ...defaults,
    'Our website',
    'Careers page',
  ])
})

it('does not bring back what a company deleted', async () => {
  for (const name of defaults) {
    await sources.deleteSource(orgA, (await named(name)).id)
  }
  await apply('grace', {})
  await apply('alan', 'embed')
  expect((await listSources(orgA)).map((row) => row.name)).toEqual([
    'Careers page',
    'Widget',
  ])
})

it('adds, orders, archives and restores', async () => {
  const id = await sources.addSource(orgA, { name: ' Local board ' })
  expect(await own()).toEqual([...defaults, 'Local board'])
  const ids = (await listSources(orgA))
    .filter((row) => !row.system)
    .map((row) => row.id)
  await sources.reorderSources(orgA, [...ids].reverse())
  expect(await own()).toEqual([...defaults, 'Local board'].reverse())

  const used = await apply('grace', { id })
  await sources.setSourceArchived(orgA, id, true)
  expect(await own()).toEqual([...defaults].reverse())
  expect(await own(true)).toEqual(['Local board'])
  expect((await find(used)).source).toBe('Local board')
  const report = await getReport(asOwner(orgA), {
    from: '2000-01-01',
    to: '2100-01-01',
    step: 'month',
  })
  expect(report.sources).toEqual([
    { name: 'Local board', system: null, applications: 1 },
  ])
  await expect(apply('alan', { id })).rejects.toThrow('Choose another one')
  await sources.setSourceArchived(orgA, id, false)
  await apply('alan', { id })
  expect((await named('Local board')).inUse).toBe(2)
  // The number includes people whom a member may not see.
  const inUse = async (role: string) =>
    forRole(role, await listSources(orgA)).find((row) => row.id === id)!.inUse
  expect(await inUse('admin')).toBe(2)
  expect(await inUse('member')).toBeNull()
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
  await sources.renameSource(orgA, linkedIn.id, 'Social')
  const filter = { q: '' } as const
  const { rows } = await applications.listApplications(asOwner(orgA), {
    ...filter,
    page: 1,
  })
  const row = rows.find(({ fullName }) => fullName === 'found')!
  expect(row.source).toBe('Social')
  expect((await find(row.id)).timeline[0]!.data.source).toBe('LinkedIn')

  let csv = ''
  for await (const part of exportApplications(asOwner(orgA), filter))
    csv += part
  for (const { fullName, source: text } of rows) {
    expect(csv).toMatch(new RegExp(`^${fullName},.*,Active,,${text},`, 'm'))
  }
  // The zip is not compressed.
  const zip = await new Response(
    await exportCandidate(asOwner(orgA, ada), row.candidateId),
  ).text()
  expect(zip).toContain('"source": "Social"')
  expect(zip).toContain('"source": "LinkedIn"')
})

it('reads timeline entries from before there were sources', async () => {
  const id = await apply('grace', {})
  await getDb()
    .update(activity)
    .set({ data: { source: 'careers_page' } })
  const { candidate: person } = await find(id)
  const zip = await new Response(
    await exportCandidate(asOwner(orgA, ada), person.id),
  ).text()
  expect(zip).toContain('"fullName": "grace"')
  expect(zip).not.toContain('careers_page')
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
    const ours = (await listSources(orgA)).map((row) => row.id)
    const theirs = (await listSources(orgB)).map((row) => row.id)
    expect(theirs.filter((id) => ours.includes(id))).toEqual([])
  })

  it('to delete a source in use, until the candidate goes', async () => {
    const event = await named('Event')
    const id = await apply('grace', event)
    const remove = () => sources.deleteSource(orgA, event.id)
    await expect(remove()).rejects.toThrow('You can archive it instead')
    // The database does too.
    await expect(
      getDb().delete(source).where(eq(source.id, event.id)),
    ).rejects.toThrow()
    await deleteForGood(orgA, ada, (await find(id)).candidate.id)
    expect((await listSources(orgA)).map((row) => row.name)).toEqual(names)
    await remove()
    expect(await own()).not.toContain('Event')
  })

  it('everything but a new name for a system source', async () => {
    const before = await listSources(orgA)
    const ids = before.map((row) => row.id)
    for (const { id } of before.filter((row) => row.system)) {
      for (const attempt of [
        () => sources.deleteSource(orgA, id),
        () => sources.setSourceArchived(orgA, id, true),
        () => sources.setSourceArchived(orgA, id, false),
        () => sources.reorderSources(orgA, ids),
        () => sources.reorderSources(orgA, [id, ...ids.slice(1, 5)]),
      ]) {
        await expect(attempt(), attempt.toString()).rejects.toThrow()
      }
    }
    expect(await listSources(orgA)).toEqual(before)
  })

  it('names that are empty, too long, taken or misleading', async () => {
    const event = await named('Event')
    await sources.setSourceArchived(orgA, (await named('Indeed')).id, true)
    for (const [name, message] of [
      ['  ', 'Give the source a name.'],
      ['x'.repeat(61), 'at most 60 characters'],
      ['linkedIN ', 'already a source called "LinkedIn"'],
      ['INDEED', 'already an archived source called "Indeed"'],
      ['widget', 'already a source called "Widget"'],
      [' added by THE team', 'is shown for candidates without a source'],
    ] as const) {
      await expect(sources.addSource(orgA, { name })).rejects.toThrow(message)
      await expect(sources.renameSource(orgA, event.id, name)).rejects.toThrow(
        message,
      )
    }
    await sources.renameSource(orgA, event.id, 'x'.repeat(60))
  })
})

describe('at the same moment', () => {
  it('a source is either used or taken away, never both', async () => {
    // Several rounds, because not every pair really overlaps.
    for (let round = 0; round < 20; round++) {
      const name = `S${round}`
      const id = await sources.addSource(orgA, { name })
      const [added, deleted] = await Promise.allSettled([
        apply(`person${round}`, { id }),
        sources.deleteSource(orgA, id),
      ])
      expect(added.status).not.toBe(deleted.status)
      if (added.status === 'fulfilled') {
        expect((await find(added.value)).source).toBe(name)
      }
      const [lost] = [added, deleted].filter(
        (result) => result.status === 'rejected',
      )
      expect(String(lost?.reason)).toMatch(
        added.status === 'rejected'
          ? 'This source is no longer in the list. Choose another one.'
          : 'in use now, so it cannot be deleted. You can archive it instead.',
      )
    }
  })

  it('archiving waits for a candidate that is being saved', async () => {
    const event = await named('Event')
    const steps: string[] = []
    let archived: Promise<unknown> | undefined
    await getDb().transaction(async (tx) => {
      await sources.findSourceForUse(tx, orgA, event)
      archived = sources
        .setSourceArchived(orgA, event.id, true)
        .then(() => steps.push('archived'))
      await new Promise((resolve) => setTimeout(resolve, 100))
      steps.push('saved')
    })
    await archived
    expect(steps).toEqual(['saved', 'archived'])
    await expect(apply('grace', event)).rejects.toThrow(
      'This source is no longer in the list. Choose another one.',
    )
  })
})

it('another company cannot read, change or count the sources', async () => {
  const event = await named('Event')
  await apply('grace', event)
  await apply('alan', 'embed')
  const before = await listSources(orgA)
  const theirs = await listSources(orgB)
  expect(theirs.map((row) => row.inUse)).toEqual(names.map(() => 0))
  expect(theirs.some((row) => before.some((a) => a.id === row.id))).toBe(false)
  for (const { id } of [event, await named('Widget')]) {
    for (const attempt of [
      () => sources.renameSource(orgB, id, 'x'),
      () => sources.setSourceArchived(orgB, id, true),
      () => sources.setSourceArchived(orgB, id, false),
      () => sources.deleteSource(orgB, id),
      () =>
        sources.reorderSources(
          orgB,
          before.filter((row) => !row.system).map((row) => row.id),
        ),
    ]) {
      await expect(attempt(), attempt.toString()).rejects.toThrow()
    }
  }
  // Adding only ever adds to the own list.
  await sources.addSource(orgB, { name: 'Only in B' })
  expect(await listSources(orgA)).toEqual(before)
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
