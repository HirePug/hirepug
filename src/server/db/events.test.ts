import { and, eq } from 'drizzle-orm'
import { beforeEach, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import type { EventView } from '#/lib/schedule.ts'
import { getDb } from '#/server/db/client.ts'
import {
  EVENTS_STEP,
  listEvents,
  listUpcomingInterviews,
} from '#/server/db/feedback.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import { findMembership } from '#/server/db/organizations.ts'
import {
  applicationTable,
  candidateTable,
  emailMessage,
  interview,
  interviewInterviewer,
  jobMember,
  member,
  organization,
  stage,
  user,
} from '#/server/db/schema.ts'

// What the page "Events" lists. Ada owns Acme, Bea is an admin and Cem a member
// who reviews on job A. Eve owns another company.
let ada: Viewer
let bea: Viewer
let cem: Viewer
let eve: Viewer
let jobA: string
let jobB: string

async function join(orgId: string, name: string, role: string) {
  const [person] = await getDb()
    .insert(user)
    .values({ name, email: `${name}@x.com` })
    .returning()
  await getDb()
    .insert(member)
    .values({ userId: person!.id, organizationId: orgId, role })
  return (await findMembership(person!.id, orgId))!
}

async function createCompany(name: string) {
  const [org] = await getDb()
    .insert(organization)
    .values({ name, slug: name.toLowerCase() })
    .returning()
  return org!.id
}

/** In minutes from now. */
const from = (minutes: number) => new Date(Date.now() + minutes * 60_000)

/** Someone with one interview of half an hour. */
async function plan(
  viewer: Viewer,
  jobId: string,
  name: string,
  startsIn: number,
  {
    with: interviewers = [viewer],
    applied: applicationStatus,
    ...values
  }: {
    with?: Viewer[]
    /** The status of the application. */
    applied?: (typeof applicationTable.$inferInsert)['status']
  } & Partial<typeof interview.$inferInsert> = {},
) {
  const organizationId = viewer.orgId
  const [person] = await getDb()
    .insert(candidateTable)
    .values({
      organizationId,
      fullName: name,
      email: `${crypto.randomUUID()}@example.com`,
    })
    .returning()
  const [first] = await getDb()
    .select()
    .from(stage)
    .where(eq(stage.jobId, jobId))
    .limit(1)
  const [applied] = await getDb()
    .insert(applicationTable)
    .values({
      organizationId,
      jobId,
      candidateId: person!.id,
      stageId: first!.id,
      status: applicationStatus,
      origin: 'sourced',
    })
    .returning()
  const [planned] = await getDb()
    .insert(interview)
    .values({
      organizationId,
      applicationId: applied!.id,
      startsAt: from(startsIn),
      durationMinutes: 30,
      timeZone: 'UTC',
      ...values,
    })
    .returning()
  if (interviewers.length > 0)
    await getDb()
      .insert(interviewInterviewer)
      .values(
        interviewers.map(({ userId }) => ({
          organizationId,
          interviewId: planned!.id,
          userId,
        })),
      )
  return { candidateId: person!.id, interviewId: planned!.id }
}

const names = async (viewer: Viewer, view: EventView) =>
  (await listEvents(viewer, view)).items.map(({ candidate }) => candidate)
const views = (['upcoming', 'past'] as const).flatMap((when) =>
  (['mine', 'all'] as const).map((who) => ({ when, who })),
)

beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  const acme = await createCompany('Acme')
  ada = await join(acme, 'Ada', 'owner')
  bea = await join(acme, 'Bea', 'admin')
  cem = await join(acme, 'Cem', 'member')
  eve = await join(await createCompany('Other'), 'Eve', 'owner')
  jobA = await jobs.createJob(ada, { ...newJob, title: 'Cook' })
  jobB = await jobs.createJob(ada, { ...newJob, title: 'Waiter' })
  await getDb().insert(jobMember).values({
    organizationId: acme,
    jobId: jobA,
    userId: cem.userId,
    role: 'can_review',
  })
})

it('splits upcoming and past, in order, without the canceled ones', async () => {
  await plan(ada, jobA, 'Later', 2000)
  await plan(ada, jobA, 'Soon', 10)
  await plan(ada, jobA, 'Running', -10)
  await plan(ada, jobA, 'Over', -31)
  await plan(ada, jobA, 'Long over', -2000)
  await plan(ada, jobA, 'Done early', 60, { status: 'completed' })
  await plan(ada, jobA, 'Canceled', 60, { status: 'canceled' })
  await plan(ada, jobA, 'Canceled before', -60, { status: 'canceled' })
  for (const who of ['mine', 'all'] as const) {
    expect(await names(ada, { when: 'upcoming', who })).toEqual([
      'Running',
      'Soon',
      'Later',
    ])
    expect(await names(ada, { when: 'past', who })).toEqual([
      'Done early',
      'Over',
      'Long over',
    ])
  }
})

it('lists people who were rejected or withdrew only under past', async () => {
  for (const status of ['active', 'hired', 'rejected', 'withdrawn'] as const) {
    await plan(ada, jobA, `${status} next`, 60, { applied: status })
    await plan(ada, jobA, `${status} before`, -60, { applied: status })
  }
  for (const who of ['mine', 'all'] as const) {
    expect(await names(ada, { when: 'upcoming', who })).toEqual([
      'active next',
      'hired next',
    ])
    expect((await names(ada, { when: 'past', who })).sort()).toEqual([
      'active before',
      'hired before',
      'rejected before',
      'withdrawn before',
    ])
  }
})

it('tells mine from all, and mine is what Home lists', async () => {
  for (const startsIn of [60, -60]) {
    await plan(ada, jobA, 'Own', startsIn, { with: [cem, ada] })
    await plan(ada, jobA, 'Of Bea', startsIn + 1, { with: [bea] })
    await plan(ada, jobB, 'Of nobody', startsIn + 2, { with: [] })
  }
  for (const when of ['upcoming', 'past'] as const) {
    expect(await names(ada, { when, who: 'mine' })).toEqual(['Own'])
    for (const viewer of [ada, bea])
      expect((await names(viewer, { when, who: 'all' })).sort()).toEqual([
        'Of Bea',
        'Of nobody',
        'Own',
      ])
  }
  const { items } = await listEvents(ada, { when: 'upcoming', who: 'all' })
  expect(items.map(({ interviewers }) => interviewers)).toEqual([
    ['Ada', 'Cem'],
    ['Bea'],
    [],
  ])
  for (const viewer of [ada, bea, cem])
    expect(
      (await listEvents(viewer, { when: 'upcoming', who: 'mine' })).items.map(
        ({ id }) => id,
      ),
    ).toEqual((await listUpcomingInterviews(viewer)).map(({ id }) => id))
})

it('shows a member only the jobs where they can see candidates', async () => {
  for (const startsIn of [60, -60]) {
    await plan(ada, jobA, 'On the job', startsIn, { with: [cem] })
    // Cem was on this job before.
    await plan(ada, jobB, 'Elsewhere', startsIn, { with: [cem] })
  }
  for (const view of views)
    expect(await names(cem, view)).toEqual(['On the job'])

  await getDb()
    .update(jobMember)
    .set({ role: 'can_create' })
    .where(and(eq(jobMember.jobId, jobA), eq(jobMember.userId, cem.userId)))
  for (const view of views) expect(await names(cem, view)).toEqual([])
})

it('shows nothing of another company or in Recently deleted', async () => {
  const jobE = await jobs.createJob(eve, { ...newJob, title: 'Spy' })
  for (const startsIn of [60, -60]) {
    // Ada was in that company before.
    await plan(eve, jobE, 'Foreign', startsIn, { with: [eve, ada] })
    const { candidateId } = await plan(ada, jobA, 'Deleted', startsIn)
    await getDb()
      .update(candidateTable)
      .set({ deletedAt: new Date() })
      .where(eq(candidateTable.id, candidateId))
  }
  for (const view of views) {
    expect(await names(ada, view)).toEqual([])
    expect(await names(eve, view)).toEqual(['Foreign'])
  }
})

it('knows whether the candidate was invited', async () => {
  const { interviewId, candidateId } = await plan(ada, jobA, 'Invited', 60)
  await plan(ada, jobA, 'Not invited', 61)
  // To the interviewers only.
  const { interviewId: teamOnly } = await plan(ada, jobA, 'Team', 62, {
    includeCandidate: false,
    invitesSent: 1,
  })
  await getDb()
    .insert(emailMessage)
    .values(
      [interviewId, teamOnly].map((id) => ({
        organizationId: ada.orgId,
        candidateId,
        interviewId: id,
        toCandidate: id === interviewId,
        direction: 'out' as const,
        to: 'x@example.com',
        subject: 'Your interview',
        body: '',
      })),
    )
  const { items } = await listEvents(ada, { when: 'upcoming', who: 'mine' })
  expect(
    items.map((row) => [row.candidateInvited, row.includeCandidate]),
  ).toEqual([
    [true, true],
    [false, true],
    [false, false],
  ])
})

it('goes on after a place in the list, also among those of one moment', async () => {
  const total = EVENTS_STEP + 3
  const startsAt = { upcoming: from(60), past: from(-60) }
  for (const when of ['upcoming', 'past'] as const) {
    const { interviewId } = await plan(ada, jobA, when, 0, {
      startsAt: startsAt[when],
    })
    const [row] = await getDb()
      .select()
      .from(interview)
      .where(eq(interview.id, interviewId))
    const { id: _id, ...values } = row!
    const more = await getDb()
      .insert(interview)
      .values(Array.from({ length: total - 1 }, () => values))
      .returning()
    await getDb()
      .insert(interviewInterviewer)
      .values(
        more.map(({ id }) => ({
          organizationId: ada.orgId,
          interviewId: id,
          userId: ada.userId,
        })),
      )
    const view = { when, who: 'mine' } as const
    const first = await listEvents(ada, view)
    expect(first).toMatchObject({ hasMore: true })
    expect(first.items).toHaveLength(EVENTS_STEP)
    const rest = await listEvents(ada, { ...view, after: first.items.at(-1) })
    expect(rest).toMatchObject({ hasMore: false })
    expect(
      new Set([...first.items, ...rest.items].map(({ id }) => id)).size,
    ).toBe(total)
    expect(rest.items).toHaveLength(3)
  }
})
