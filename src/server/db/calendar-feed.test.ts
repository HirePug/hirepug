import { eq } from 'drizzle-orm'
import ICAL from 'ical.js'
import { beforeEach, expect, it, vi } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import type { LocationType } from '#/lib/interviews.ts'
import type { JobRole } from '#/lib/jobs.ts'
import { Route } from '#/routes/api/calendar/$file.ts'
import * as applications from '#/server/db/applications.ts'
import {
  createCalendarLink,
  findCalendarLink,
  resetCalendarLink,
} from '#/server/db/calendar-feed.ts'
import * as client from '#/server/db/client.ts'
import { closeInterview, saveInterview } from '#/server/db/feedback.ts'
import {
  changeTeamRole,
  removeFromTeam,
  removeMember,
} from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import {
  calendarFeed,
  interview,
  jobMember,
  member,
  organization,
  user,
} from '#/server/db/schema.ts'

vi.mock('#/server/jobs/email.ts', () => ({ queueEmail: async () => {} }))

const { getDb } = client

// Ada owns both companies. Cem is a member of both, on one job of each.
let ada: string
let cem: string
let orgA: string
let orgB: string
let jobA: string
let jobB: string
let url: string

const owner = (orgId: string): Viewer => ({
  orgId,
  userId: ada,
  role: 'owner',
})

async function addPerson(name: string) {
  const [row] = await getDb()
    .insert(user)
    .values({ name, email: `${name}@x.com` })
    .returning()
  return row!.id
}

async function addCompany(name: string) {
  const [row] = await getDb()
    .insert(organization)
    .values({ name, slug: name.toLowerCase() })
    .returning()
  const organizationId = row!.id
  await getDb()
    .insert(member)
    .values([
      { organizationId, userId: ada, role: 'owner' },
      { organizationId, userId: cem, role: 'member' },
    ])
  return organizationId
}

async function addJob(organizationId: string, title: string, role?: JobRole) {
  const jobId = await jobs.createJob(owner(organizationId), {
    ...newJob,
    title,
    description: '<p>Hi</p>',
  })
  if (role) {
    await getDb()
      .insert(jobMember)
      .values({ organizationId, jobId, userId: cem, role })
  }
  return jobId
}

const meeting = {
  date: '2099-07-01',
  time: '10:00',
  timeZone: 'Europe/Berlin',
  durationMinutes: 45,
  locationType: 'video' as LocationType,
  locationOrLink: '',
  instructions: '',
  includeCandidate: true,
  notes: '',
  sendEmail: false,
}

/** Someone applies for a job and gets an interview. Returns the ids. */
async function plan(
  orgId: string,
  jobId: string,
  fullName: string,
  {
    interviewerIds = [cem],
    ...changes
  }: Partial<typeof meeting> & { interviewerIds?: string[] } = {},
) {
  const { id: applicationId } = await applications.createApplication(
    orgId,
    jobId,
    {
      fullName,
      email: `${fullName}@secret.example`,
      phone: '+49 30 1234567',
      linkedinUrl: null,
      coverLetter: null,
      source: 'careers_page',
      consentGivenAt: null,
      resume: {
        storageKey: fullName,
        originalName: 'cv.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1,
      },
      answers: [],
    },
  )
  await saveInterview(owner(orgId), applicationId, undefined, {
    ...meeting,
    ...changes,
    interviewerIds,
  })
  const [row] = await getDb()
    .select({ id: interview.id })
    .from(interview)
    .where(eq(interview.applicationId, applicationId))
  return { applicationId, id: row!.id }
}

/** What a calendar gets that asks for a link, or for another file there. */
async function get(file: string) {
  const { handlers } = Route.options.server!
  if (typeof handlers !== 'object') throw new Error('The route has no handlers')
  const response = await handlers.GET?.({
    request: new Request(url),
    params: { file: file.split('/').at(-1)! },
    pathname: '/api/calendar/$file',
    context: undefined,
    next: () => {
      throw new Error('The route must answer by itself')
    },
  })
  if (!(response instanceof Response)) throw new Error('No answer')
  return response
}

async function events(link = url) {
  const response = await get(link)
  expect(response.status).toBe(200)
  const text = await response.text()
  return new ICAL.Component(ICAL.parse(text))
    .getAllSubcomponents('vevent')
    .map((event) => new ICAL.Event(event))
}

const people = async () =>
  (await events())
    .map(({ summary }) => summary.match(/^Interview: (.+), .+$/)![1])
    .sort()

beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  ada = await addPerson('Ada')
  cem = await addPerson('Cem')
  orgA = await addCompany('Acme')
  orgB = await addCompany('Bolt')
  jobA = await addJob(orgA, 'Baker', 'can_review')
  jobB = await addJob(orgB, 'Cook', 'can_hire')
  ;({ url } = await createCalendarLink(cem))
})

it('is an empty calendar for someone without interviews', async () => {
  const response = await get(url)
  expect(response.headers.get('Content-Type')).toBe(
    'text/calendar; charset=utf-8',
  )
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  expect(await events()).toEqual([])
  await getDb().delete(member).where(eq(member.userId, cem))
  expect(await events()).toEqual([])
})

it('follows an interview that is moved and then canceled', async () => {
  const { applicationId, id } = await plan(orgA, jobA, 'Ann')
  const [before, ...others] = await events()
  expect(others).toEqual([])
  expect(before).toMatchObject({
    uid: `${id}@hirepug`,
    summary: 'Interview: Ann, Baker',
    description: `http://localhost:3000/dashboard/applications/${applicationId}`,
  })
  expect(before!.startDate.toString()).toBe('2099-07-01T08:00:00Z')
  expect(before!.endDate.toString()).toBe('2099-07-01T08:45:00Z')

  await saveInterview(owner(orgA), applicationId, id, {
    ...meeting,
    time: '15:30',
    interviewerIds: [cem],
  })
  const after = await events()
  expect(after.map(({ uid }) => uid)).toEqual([before!.uid])
  expect(after[0]!.startDate.toString()).toBe('2099-07-01T13:30:00Z')

  await closeInterview(owner(orgA), applicationId, id, 'canceled')
  expect(await events()).toEqual([])
})

it('has only what the person can see now, from all their companies', async () => {
  await plan(orgA, jobA, 'Ann')
  await plan(orgB, jobB, 'Bob')
  await plan(orgA, jobA, 'Not theirs', { interviewerIds: [ada] })
  const left = await addJob(orgA, 'Left', 'can_review')
  await plan(orgA, left, 'Off the job')
  await removeFromTeam(owner(orgA), left, cem)
  const post = await addJob(orgB, 'Post', 'can_review')
  await plan(orgB, post, 'Role sees nobody')
  await changeTeamRole(owner(orgB), post, cem, 'can_create')
  expect(await people()).toEqual(['Ann', 'Bob'])

  await removeMember(orgB, cem)
  expect(await people()).toEqual(['Ann'])
  // Also when only the membership is gone.
  await getDb().delete(member).where(eq(member.userId, cem))
  expect(await people()).toEqual([])
})

it('leaves out a company that they cannot open without two-factor sign-in', async () => {
  await plan(orgA, jobA, 'Ann')
  await plan(orgB, jobB, 'Bob')
  const weekAgo = new Date(Date.now() - 7 * 86_400_000)
  await getDb().update(member).set({ createdAt: weekAgo })
  const requireSince = (twoFactorRequiredSince: Date) =>
    getDb()
      .update(organization)
      .set({ twoFactorRequiredSince })
      .where(eq(organization.id, orgA))
  await requireSince(new Date())
  expect(await people()).toEqual(['Ann', 'Bob'])
  await requireSince(weekAgo)
  expect(await people()).toEqual(['Bob'])
  await getDb().update(user).set({ twoFactorEnabled: true })
  expect(await people()).toEqual(['Ann', 'Bob'])
})

it('says nothing about notes, contact details or other people', async () => {
  await plan(orgA, jobA, 'Ann', {
    interviewerIds: [cem, ada],
    notes: 'Ask about the gap',
    instructions: 'Keep a pen at hand',
    locationType: 'phone',
    locationOrLink: 'Call +49 170 7654321',
  })
  await plan(orgA, jobA, 'Bob', {
    locationOrLink: 'https://meet.example/a?b=1,2',
  })
  const text = (await (await get(url)).text()).replaceAll('\r\n ', '')
  expect(text).toContain('Ann')
  expect(text).not.toMatch(
    /gap|pen at hand|@secret|1234567|7654321|Ada|Cem|x\.com/,
  )
  expect(
    (await events()).map(({ location }) => location).filter(Boolean),
  ).toEqual(['https://meet.example/a?b=1,2'])
})

it('keeps past work, but not old or pointless interviews', async () => {
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000)
  for (const [name, action] of [
    ['Rejected', { action: 'reject' }],
    ['Withdrawn', { action: 'withdraw' }],
  ] as const) {
    const { applicationId } = await plan(orgA, jobA, name)
    await applications.changeApplications(owner(orgA), [applicationId], action)
  }
  for (const [name, days] of [
    ['Last week', 7],
    ['Day 89', 89],
    ['Day 91', 91],
  ] as const) {
    const { applicationId, id } = await plan(orgA, jobA, name)
    await closeInterview(owner(orgA), applicationId, id, 'completed')
    await getDb()
      .update(interview)
      .set({ startsAt: daysAgo(days) })
      .where(eq(interview.id, id))
    if (days === 7) {
      await applications.changeApplications(owner(orgA), [applicationId], {
        action: 'reject',
      })
    }
  }
  expect(await people()).toEqual(['Day 89', 'Last week'])
})

it('answers the same for every link that does not work', async () => {
  const { url: newer } = await resetCalendarLink(cem)
  expect(newer).not.toBe(url)
  expect(await events(newer)).toEqual([])
  const answers = await Promise.all(
    [
      url,
      `${'0'.repeat(32)}.ics`,
      'x.ics',
      '.ics',
      newer.replace('.ics', ''),
      `${newer}.ics`,
    ].map(async (file) => {
      const response = await get(file)
      return [
        response.status,
        [...response.headers],
        await response.text(),
      ] as const
    }),
  )
  expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1)
  expect(answers[0]![0]).toBe(404)
})

it('is an error, not an empty calendar, when the database fails', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const broken = vi.spyOn(client, 'getDb').mockImplementation(() => {
    throw new Error('The database is gone')
  })
  const response = await get(url)
  broken.mockRestore()
  expect(response.status).toBe(500)
  expect(await response.text()).toBe('Something went wrong')
  expect(JSON.stringify(log.mock.calls)).not.toContain(url.split('/').at(-1))
  log.mockRestore()
})

it('keeps one link for each person, and only its hash', async () => {
  await expect(createCalendarLink(cem)).rejects.toThrow(
    'You already have a calendar link. Reset it to get a new one.',
  )
  expect(await events()).toEqual([])
  const { url: other } = await createCalendarLink(ada)
  const link = await resetCalendarLink(cem)
  expect(await findCalendarLink(cem)).toEqual({ createdAt: link.createdAt })
  expect(await events(other)).toEqual([])

  const rows = await getDb().select().from(calendarFeed)
  expect(rows).toHaveLength(2)
  const token = link.url.match(/([\da-f]{32})\.ics$/)![1]!
  expect(JSON.stringify(rows)).not.toContain(token)

  await getDb().delete(user).where(eq(user.id, cem))
  expect(await getDb().$count(calendarFeed)).toBe(1)
  expect((await get(link.url)).status).toBe(404)
})
