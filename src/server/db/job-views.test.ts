import { eq, getTableColumns } from 'drizzle-orm'
import { beforeEach, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import type { ReportRange } from '#/lib/reports.ts'
import { getDb } from '#/server/db/client.ts'
import { addJobView } from '#/server/db/job-views.ts'
import { createJob } from '#/server/db/jobs.ts'
import { getReport } from '#/server/db/reports.ts'
import { job, jobViewDaily, organization, user } from '#/server/db/schema.ts'
import { asOwner, joinAsOwner } from '../../../test/viewer.ts'

let orgId: string
let jobId: string

beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  const [person] = await getDb()
    .insert(user)
    .values({ name: 'Ada', email: 'ada@x.com' })
    .returning()
  const [org] = await getDb()
    .insert(organization)
    .values({ name: 'A', slug: 'a' })
    .returning()
  orgId = org!.id
  await joinAsOwner(person!.id, orgId)
  jobId = await createJob(asOwner(orgId, person!.id), {
    ...newJob,
    title: 'Cook',
  })
  await change({ status: 'open', slug: 'cook' })
})

const change = (values: Partial<typeof job.$inferInsert>) =>
  getDb().update(job).set(values).where(eq(job.id, jobId))

const counts = () =>
  getDb()
    .select({ day: jobViewDaily.day, count: jobViewDaily.count })
    .from(jobViewDaily)
    .orderBy(jobViewDaily.day)

it('counts views at the same moment, by the UTC day', async () => {
  const late = new Date('2027-01-04T23:59:59.999Z')
  const early = new Date('2027-01-05T00:00:00.000Z')
  await addJobView('a', 'cook', late)
  await Promise.all([1, 2, 3].map(() => addJobView('a', 'cook', early)))
  expect(await counts()).toEqual([
    { day: '2027-01-04', count: 1 },
    { day: '2027-01-05', count: 3 },
  ])
  const range: ReportRange = {
    from: '2027-01-04',
    to: '2027-01-04',
    step: 'day',
  }
  expect((await getReport(asOwner(orgId), range)).jobViews).toEqual([
    { title: 'Cook', views: 1, applied: 0 },
  ])
})

it('counts unlisted jobs, but none that is not open or not there', async () => {
  await change({ visibility: 'unlisted' })
  await addJobView('a', 'cook')
  for (const status of ['draft', 'closed', 'archived'] as const) {
    await change({ status })
    await addJobView('a', 'cook')
    await addJobView('a', jobId)
  }
  await change({ status: 'open' })
  await addJobView('a', 'baker')
  await addJobView('b', 'cook')
  expect(await counts()).toMatchObject([{ count: 1 }])
})

it('keeps the job, the day and the number, and nothing else', async () => {
  expect(Object.keys(getTableColumns(jobViewDaily))).toEqual([
    'organizationId',
    'jobId',
    'day',
    'count',
  ])
  await addJobView('a', 'cook')
  await getDb().delete(job).where(eq(job.id, jobId))
  expect(await counts()).toEqual([])
})
