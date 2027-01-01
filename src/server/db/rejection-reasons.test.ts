import { eq } from 'drizzle-orm'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { defaultRejectionReasons } from '#/lib/application.ts'
import { exportCandidate } from '#/server/candidate-export.ts'
import * as applications from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import { deleteOrganization } from '#/server/db/deletion.ts'
import { exportApplications } from '#/server/db/exports.ts'
import * as jobs from '#/server/db/jobs.ts'
import * as reasons from '#/server/db/rejection-reasons.ts'
import { getReport } from '#/server/db/reports.ts'
import {
  emailMessage,
  organization,
  rejectionReason,
  user,
} from '#/server/db/schema.ts'
import { deleteForGood } from '../../../test/deletion.ts'
import { createQueueTables } from '../../../test/queue.ts'
import { asOwner, joinAsOwner } from '../../../test/viewer.ts'

let orgA: string
let orgB: string
let ada: string
let jobId: string

const defaults = [...defaultRejectionReasons]

async function createOrg(slug: string) {
  const [row] = await getDb()
    .insert(organization)
    .values({ name: slug, slug })
    .returning()
  return row!.id
}

async function apply(name: string) {
  const { id } = await applications.createApplication(orgA, jobId, {
    fullName: name,
    email: `${name}@example.com`,
    phone: null,
    linkedinUrl: null,
    coverLetter: null,
    source: 'careers_page',
    consentGivenAt: new Date(),
    resume: null,
    answers: [],
  })
  return id
}

const find = async (id: string) =>
  (await applications.findApplication(asOwner(orgA), id))!
const reason = async (name: string, orgId = orgA) =>
  (await reasons.listReasons(orgId)).find((row) => row.name === name)!
const names = async (archived = false) =>
  (await reasons.listReasons(orgA))
    .filter((row) => row.archived === archived)
    .map((row) => row.name)
const reject = (ids: string[], reasonId?: string, details?: string) =>
  applications.changeApplications(asOwner(orgA, ada), ids, {
    action: 'reject',
    reasonId,
    details,
  })
const restore = (id: string) =>
  applications.changeApplications(asOwner(orgA, ada), [id], {
    action: 'restore',
  })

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

it('starts with the default reasons, once, and does not bring them back', async () => {
  await Promise.all(Array.from({ length: 5 }, () => reasons.listReasons(orgA)))
  expect(await names()).toEqual(defaults)
  for (const { id } of await reasons.listReasons(orgA)) {
    await reasons.deleteReason(orgA, id)
  }
  expect(await names()).toEqual([])
  // Rejecting still works, with and without details.
  const ids = [await apply('grace'), await apply('alan')]
  expect(await reject(ids)).toEqual({ changed: 2 })
  expect((await find(ids[0]!)).rejectedReason).toBeNull()
})

it('adds, orders, archives and restores', async () => {
  await reasons.addReason(orgA, { name: '  No work permit ' })
  expect(await names()).toEqual([...defaults, 'No work permit'])

  const ids = (await reasons.listReasons(orgA)).map((row) => row.id)
  await reasons.reorderReasons(orgA, [...ids].reverse())
  expect(await names()).toEqual([...defaults, 'No work permit'].reverse())
  await reasons.reorderReasons(orgA, ids)
  for (const wrong of [ids.slice(1), [...ids.slice(1), ids[1]!]]) {
    await expect(reasons.reorderReasons(orgA, wrong)).rejects.toThrow(
      'Someone else changed',
    )
  }

  const { id } = await reason('Missing skills')
  await reasons.setReasonArchived(orgA, id, true)
  expect(await names()).not.toContain('Missing skills')
  expect(await names(true)).toEqual(['Missing skills'])
  await reasons.setReasonArchived(orgA, id, false)
  expect((await names()).at(-1)).toBe('Missing skills')
  // As undoing does.
  await reasons.setReasonArchived(orgA, id, true)
  await reasons.setReasonArchived(orgA, id, false, 1)
  await reasons.deleteReason(orgA, id)
  await reasons.addReason(orgA, { name: 'Missing skills', index: 1 })
  expect(await names()).toEqual([...defaults, 'No work permit'])
})

it('refuses names that are empty, too long or taken', async () => {
  const other = await reason('Other')
  const id = await reasons.addReason(orgA, { name: 'Zu weit: Österreich' })
  const attempts = (name: string) => [
    () => reasons.addReason(orgA, { name }),
    () => reasons.renameReason(orgA, other.id, name),
  ]
  const refused = async (name: string, message: string) => {
    for (const attempt of attempts(name)) {
      await expect(attempt()).rejects.toThrow(message)
    }
  }
  await refused('  ', 'Give the reason a name.')
  await refused('x'.repeat(61), 'at most 60 characters')
  await refused(
    'zu weit: öSTERREICH ',
    'already a reason called "Zu weit: Österreich"',
  )
  await reasons.setReasonArchived(orgA, id, true)
  await refused('ZU WEIT: ÖSTERREICH', 'already an archived reason called')
  // Changing only the case of its own name is fine, and so is 60.
  await reasons.renameReason(orgA, other.id, 'OTHER')
  await reasons.renameReason(orgA, other.id, 'x'.repeat(60))
})

it('counts who has a reason, and shows its new name except in the timeline', async () => {
  const { id: reasonId } = await reason('Missing skills')
  const id = await apply('grace')
  await reject([id], reasonId, 'No: sourdough')
  expect((await reason('Missing skills')).inUse).toBe(1)
  await reasons.renameReason(orgA, reasonId, 'Skills')
  const found = await find(id)
  expect(found.rejectedReason).toBe('Skills: No: sourdough')
  expect(found.timeline[0]!.data).toEqual({
    reason: 'Missing skills: No: sourdough',
  })
  let csv = ''
  for await (const part of exportApplications(asOwner(orgA), {
    q: '',
  })) {
    csv += part
  }
  expect(csv).toContain(',Rejected,Skills: No: sourdough,')

  const exported = await new Response(
    await exportCandidate(asOwner(orgA, ada), found.candidate.id),
  ).text()
  // The zip is not compressed.
  expect(exported).toContain('"rejectedReason": "Skills: No: sourdough"')

  await restore(id)
  expect((await find(id)).rejectedReason).toBeNull()
  expect((await reason('Skills')).inUse).toBe(0)
})

it('refuses to delete a reason in use, and archives it instead', async () => {
  const { id: reasonId } = await reason('Other')
  const [grace, alan] = [await apply('grace'), await apply('alan')]
  await reject([grace], reasonId)
  await expect(reasons.deleteReason(orgA, reasonId)).rejects.toThrow(
    'You can archive it instead',
  )
  await expect(
    getDb().delete(rejectionReason).where(eq(rejectionReason.id, reasonId)),
  ).rejects.toThrow()

  await reasons.setReasonArchived(orgA, reasonId, true)
  expect((await find(grace)).rejectedReason).toBe('Other')
  await expect(
    applications.changeApplications(asOwner(orgA, ada), [alan], {
      action: 'reject',
      reasonId,
      email: { subject: 'x', body: 'x' },
    }),
  ).rejects.toThrow('Choose another one')
  expect((await find(alan)).status).toBe('active')
  expect(await getDb().$count(emailMessage)).toBe(0)
  await reasons.setReasonArchived(orgA, reasonId, false)
  expect(await reject([alan], reasonId)).toEqual({ changed: 1 })

  // Deleting a candidate frees the reason but keeps it.
  await deleteCandidateOf(grace)
  expect((await reason('Other')).inUse).toBe(1)
  await deleteCandidateOf(alan)
  await reasons.deleteReason(orgA, reasonId)
})

it('changes only the reason of someone who is rejected', async () => {
  const skills = await reason('Missing skills')
  const other = await reason('Other')
  const id = await apply('grace')
  const set = (reasonId?: string) =>
    applications.changeApplications(asOwner(orgA, ada), [id], {
      action: 'change_reason',
      reasonId,
    })
  expect(await set(skills.id)).toEqual({ changed: 0 })
  await reject([id], skills.id, 'No sourdough')
  const range = { from: '2000-01-01', to: '2100-01-01', step: 'month' } as const
  const report = await getReport(asOwner(orgA), range)

  expect(await set(other.id)).toEqual({ changed: 1 })
  // Twice changes nothing.
  expect(await set(other.id)).toEqual({ changed: 0 })
  expect((await find(id)).rejection).toEqual({
    reasonId: other.id,
    reason: 'Other',
    details: 'No sourdough',
  })
  expect((await reason('Missing skills')).inUse).toBe(0)
  expect((await reason('Other')).inUse).toBe(1)
  expect(await set()).toEqual({ changed: 1 })
  expect(await find(id)).toMatchObject({
    status: 'rejected',
    rejectedReason: 'No sourdough',
  })
  expect(await set(skills.id)).toEqual({ changed: 1 })

  // None of these can be chosen.
  await reasons.setReasonArchived(orgA, other.id, true)
  const deleted = await reason('No response')
  await reasons.deleteReason(orgA, deleted.id)
  const foreign = await reason('Other', orgB)
  for (const refused of [other, deleted, foreign]) {
    await expect(set(refused.id)).rejects.toThrow('Choose another one')
  }
  const found = await find(id)
  expect(found.rejectedReason).toBe('Missing skills: No sourdough')
  expect(found.timeline.map(({ type, data }) => [type, data.reason])).toEqual([
    ['reason_changed', 'Missing skills'],
    ['reason_changed', undefined],
    ['reason_changed', 'Other'],
    ['rejected', 'Missing skills: No sourdough'],
    ['applied', undefined],
  ])
  expect(await getDb().$count(emailMessage)).toBe(0)
  const { numbers, stages } = await getReport(asOwner(orgA), range)
  expect({ numbers, stages }).toEqual({
    numbers: report.numbers,
    stages: report.stages,
  })

  await restore(id)
  expect(await set(skills.id)).toEqual({ changed: 0 })
  expect((await find(id)).rejection).toEqual({
    reasonId: null,
    reason: null,
    details: null,
  })
})

describe('at the same moment', () => {
  it('a reason is either used or deleted, never both', async () => {
    // Several rounds, because not every pair really overlaps.
    for (let round = 0; round < 10; round++) {
      const reasonId = await reasons.addReason(orgA, { name: `R${round}` })
      const id = await apply(`person${round}`)
      const [rejected, deleted] = await Promise.allSettled([
        reject([id], reasonId),
        reasons.deleteReason(orgA, reasonId),
      ])
      expect(rejected.status).not.toBe(deleted.status)
      expect((await find(id)).rejectedReason).toBe(
        rejected.status === 'fulfilled' ? `R${round}` : null,
      )
      const [lost] = [rejected, deleted].filter(
        (result) => result.status === 'rejected',
      )
      expect(String(lost?.reason)).toMatch(/in use now|no longer in the list/)
    }
  })

  it('a deletion waits for a rejection that is being saved', async () => {
    const { id: reasonId } = await reason('Other')
    const id = await apply('grace')
    let deletion: Promise<void> | undefined
    await getDb().transaction(async (tx) => {
      await reasons.lockReasonForUse(tx, orgA, reasonId)
      deletion = expect(reasons.deleteReason(orgA, reasonId)).rejects.toThrow(
        'in use now',
      )
      await new Promise((resolve) => setTimeout(resolve, 100))
      await reject([id], reasonId)
    })
    await deletion
  })
})

it('another organization cannot read, change or use the reasons', async () => {
  const { id } = await reason('Other')
  const application = await apply('grace')
  await reject([application], id)
  const before = await reasons.listReasons(orgA)
  const own = await reasons.listReasons(orgB)
  expect(own.map((row) => row.inUse)).toEqual(defaults.map(() => 0))
  expect(own.some((row) => before.some((a) => a.id === row.id))).toBe(false)

  const foreign = await reason('Missing skills', orgB)
  const attempts = [
    () => reasons.renameReason(orgB, id, 'x'),
    () =>
      reasons.reorderReasons(
        orgB,
        before.map((row) => row.id),
      ),
    () => reasons.setReasonArchived(orgB, id, true),
    () => reasons.setReasonArchived(orgB, id, false),
    () => reasons.deleteReason(orgB, id),
    async () => reject([await apply('alan')], foreign.id),
  ]
  for (const attempt of attempts) {
    await expect(attempt(), attempt.toString()).rejects.toThrow()
  }
  // Adding only ever adds to the own list.
  await reasons.addReason(orgB, { name: 'Only in B' })
  expect(await reasons.listReasons(orgA)).toEqual(before)
})

it('deleting a company removes its reasons, also those in use', async () => {
  const id = await apply('grace')
  await reject([id], (await reason('Other')).id)
  await reasons.listReasons(orgB)
  await deleteOrganization(orgA, 'a')
  const left = await getDb().select().from(rejectionReason)
  expect(new Set(left.map((row) => row.organizationId))).toEqual(
    new Set([orgB]),
  )
})

async function deleteCandidateOf(applicationId: string) {
  const { candidate } = await find(applicationId)
  await deleteForGood(orgA, ada, candidate.id)
}
