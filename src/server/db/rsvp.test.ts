import { asc, eq } from 'drizzle-orm'
import { PgBoss } from 'pg-boss'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import type { RsvpAnswer } from '#/lib/interviews.ts'
import { exportCandidate } from '#/server/candidate-export.ts'
import * as applications from '#/server/db/applications.ts'
import { isReadOnly } from '#/server/db/billing.ts'
import { getDb } from '#/server/db/client.ts'
import { deleteCandidate, restoreCandidate } from '#/server/db/deletion.ts'
import { saveNotificationSettings } from '#/server/db/emails.ts'
import * as feedback from '#/server/db/feedback.ts'
import {
  addToTeam,
  changeTeamRole,
  removeFromTeam,
  removeMember,
} from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import { listNotifications } from '#/server/db/notifications.ts'
import { findMembership } from '#/server/db/organizations.ts'
import { allowRsvp } from '#/server/db/rate-limit.ts'
import { findInvitation, saveRsvp } from '#/server/db/rsvp.ts'
import {
  activity,
  applicationAttempt,
  emailMessage,
  interview,
  member,
  notification,
  organization,
  subscription,
  user,
} from '#/server/db/schema.ts'
import { getEnv } from '#/server/env.ts'
import { createEmailQueue } from '#/server/jobs/email.ts'
import { createFileQueue } from '#/server/jobs/files.ts'
import { createWebhookQueue } from '#/server/jobs/webhooks.ts'
import { runtime } from '#/server/runtime.ts'
import { deleteForGood } from '../../../test/deletion.ts'

// Ada owns the company, and Cem is a member who works on the job. Cem adds the
// interview of Grace, which Ada holds.
let boss: PgBoss
let orgId: string
let ada: Viewer
let cem: Viewer
let jobId: string
let applicationId: string
let interviewId: string

const meeting = {
  date: '2099-01-06',
  time: '14:00',
  timeZone: 'Asia/Kolkata',
  durationMinutes: 45,
  locationType: 'video' as const,
  locationOrLink: 'https://meet.example/x',
  instructions: 'Ring the bell',
  includeCandidate: true,
  notes: 'Ask about the gap',
  sendEmail: true,
}
const startsAt = new Date('2099-01-06T08:30:00Z')

beforeAll(async () => {
  boss = new PgBoss(process.env.DATABASE_URL!)
  await boss.start()
  await createEmailQueue(boss)
  await createFileQueue(boss)
  await createWebhookQueue(boss)
  runtime.boss = boss
})
afterAll(() => boss.stop())

async function join(name: string, role: string) {
  const [person] = await getDb()
    .insert(user)
    .values({ name, email: `${name.toLowerCase()}@x.com` })
    .returning()
  await getDb()
    .insert(member)
    .values({ userId: person!.id, organizationId: orgId, role })
  return (await findMembership(person!.id, orgId))!
}

const find = async () =>
  (await applications.findApplication(ada, applicationId))!
const list = async () =>
  (await feedback.listInterviews(ada, applicationId)).find(
    ({ id }) => !interviewId || id === interviewId,
  )!
const plan = (changes = {}, id: string | undefined = interviewId) =>
  feedback.saveInterview(cem, applicationId, id, {
    ...meeting,
    interviewerIds: [ada.userId],
    ...changes,
  })
const answer = (what: RsvpAnswer, at = startsAt) =>
  saveRsvp(interviewId, what, at)
const shown = async () => (await list()).candidateRsvp

type Sent = { to: string; subject: string; text: string; html: string }
/** Every email in the queue, the oldest first. */
const sent = async () =>
  (
    await getDb().execute<{ data: Sent }>(
      `select data from pgboss.job where name = 'email' order by created_on`,
    )
  ).rows.map(({ data }) => data)
/** Who was told of an answer by email. */
const told = async () =>
  (await sent())
    .filter(({ subject }) => /^\S+ (accepted|declined) /.test(subject))
    .map(({ to, subject }) => [to, subject])
const entries = async () =>
  (
    await getDb()
      .select({ type: activity.type, by: activity.actorId })
      .from(activity)
      .where(eq(activity.applicationId, applicationId))
      .orderBy(asc(activity.createdAt))
  )
    .filter(({ type }) => /accepted|declined/.test(type))
    .map(({ type }) => type)
const notified = () =>
  getDb()
    .select({ userId: notification.userId, type: notification.type })
    .from(notification)
    .orderBy(asc(notification.createdAt))

beforeEach(async () => {
  await boss.deleteAllJobs('email')
  await getDb().delete(organization)
  await getDb().delete(user)
  await getDb().delete(applicationAttempt)
  const [org] = await getDb()
    .insert(organization)
    .values({ name: 'Acme', slug: 'acme' })
    .returning()
  orgId = org!.id
  ada = await join('Ada', 'owner')
  cem = await join('Cem', 'member')
  jobId = await jobs.createJob(ada, { ...newJob, title: 'Cook' })
  await addToTeam(ada, jobId, cem.userId, 'full_access')
  const { id } = await applications.createApplication(orgId, jobId, {
    fullName: 'Grace',
    email: 'grace@example.com',
    phone: null,
    linkedinUrl: null,
    coverLetter: null,
    source: 'careers_page',
    consentGivenAt: new Date(),
    resume: null,
    answers: [],
  })
  applicationId = id
  interviewId = ''
  await plan({}, undefined)
  interviewId = (await list()).id
})

describe('the links', () => {
  const links = /\/rsvp\/(accepted|declined)-/g

  it('are in every invitation to the candidate, and nowhere else', async () => {
    expect(await list()).toMatchObject({
      candidateRsvp: 'pending',
      candidateRsvpAt: null,
      candidateInvited: true,
    })
    await plan({ notes: 'Changed' })
    await plan({ time: '15:00' })
    await feedback.closeInterview(cem, applicationId, interviewId, 'canceled')
    const all = await sent()
    const toCandidate = all.filter(({ to }) => to === 'grace@example.com')
    expect(
      toCandidate.map(({ text, html }) => [
        text.match(links),
        html.match(links),
      ]),
    ).toEqual([
      ...Array.from({ length: 3 }, () => [
        ['/rsvp/accepted-', '/rsvp/declined-'],
        ['/rsvp/accepted-', '/rsvp/declined-'],
      ]),
      [null, null],
    ])
    expect(toCandidate[0]).toHaveProperty('calendar.method', 'REQUEST')
    // Below the details.
    expect(toCandidate[0]!.text).toMatch(
      /Where: [^]*Accept interview: http\S+\nDecline interview: http\S+\n/,
    )
    for (const { to, text } of all)
      if (to !== 'grace@example.com') expect(text).not.toContain('/rsvp/')
    // What the team reads.
    for (const { body } of await getDb().select().from(emailMessage))
      expect(body).not.toContain('/rsvp/')
  })

  it('work until the interview ends, is canceled or completed', async () => {
    const set = (values: Partial<typeof interview.$inferInsert>) =>
      getDb().update(interview).set(values)
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000)
    const works = async (at: Date) => {
      const found = await findInvitation(interviewId)
      const saved = await answer('accepted', at)
      expect(!!saved).toBe(!!found)
      await set({ candidateRsvp: 'pending' })
      return !!found
    }
    expect(await works(startsAt)).toBe(true)
    for (const [minutes, open] of [
      [44, true],
      [46, false],
    ] as const) {
      const at = ago(minutes)
      await set({ startsAt: at })
      expect(await works(at)).toBe(open)
    }
    for (const status of ['canceled', 'completed'] as const) {
      await set({ startsAt, status })
      expect(await works(startsAt)).toBe(false)
      expect(await shown()).toBe('pending')
    }
    expect(await entries()).toHaveLength(2)
  })

  it('stop while the candidate is in Recently deleted', async () => {
    const candidateId = (await find()).candidate.id
    await deleteCandidate(orgId, ada.userId, candidateId)
    expect(await findInvitation(interviewId)).toBeUndefined()
    expect(await answer('accepted')).toBeUndefined()
    await restoreCandidate(orgId, ada.userId, candidateId)
    expect(await shown()).toBe('pending')
    expect(await entries()).toEqual([])
    expect(await notified()).toEqual([])

    expect(await answer('accepted')).toMatchObject({ answer: 'accepted' })
    expect(await shown()).toBe('accepted')
  })
})

describe('an answer', () => {
  it('is saved, and told to who added the interview', async () => {
    expect(await findInvitation(interviewId)).toMatchObject({
      answer: 'pending',
      jobTitle: 'Cook',
    })
    // Looking at it changes nothing.
    expect(await shown()).toBe('pending')
    expect([await entries(), await notified(), await told()]).toEqual([
      [],
      [],
      [],
    ])

    await answer('declined')
    expect(await list()).toMatchObject({
      candidateRsvp: 'declined',
      candidateRsvpAt: expect.any(Date),
    })
    await answer('accepted')
    expect(await shown()).toBe('accepted')
    const both = ['interview_declined', 'interview_accepted']
    expect(await entries()).toEqual(both)
    // Each keeps the answer that it was made for. Ada only holds the interview.
    expect(await notified()).toEqual(
      both.map((type) => ({ userId: cem.userId, type })),
    )
    expect((await listNotifications(cem)).items).toMatchObject([
      { type: 'interview_accepted', candidate: 'Grace', isUnread: true },
      { type: 'interview_declined', job: 'Cook', isUnread: true },
    ])
    expect(await told()).toEqual([
      ['cem@x.com', 'Grace declined the interview for Cook'],
      ['cem@x.com', 'Grace accepted the interview for Cook'],
    ])
    const last = (await sent()).at(-1)!
    expect(last.text).toContain('6 January 2099')
    expect(last.text).toContain('14:00 (Asia/Kolkata)')
    expect(last.text).toContain(
      `View application: ${getEnv().APP_URL}/dashboard/applications/${applicationId}`,
    )
    expect((await find()).timeline[0]).toMatchObject({
      type: 'interview_accepted',
      actor: null,
      data: { startsAt: startsAt.toISOString() },
    })
    const [card] = await applications.listPipeline(ada, jobId)
    expect(card!.interview).toMatchObject({ candidateRsvp: 'accepted' })
  })

  it('counts once when it is the same, also from two tabs at once', async () => {
    await Promise.all([1, 2, 3].map(() => answer('accepted')))
    expect(await answer('accepted')).toMatchObject({ answer: 'accepted' })
    expect(await entries()).toEqual(['interview_accepted'])
    expect(await notified()).toHaveLength(1)
    expect(await told()).toHaveLength(1)
  })

  it('is the newest in the timeline when it is saved last, also when it began first', async () => {
    const db = getDb()
    const transaction = db.transaction.bind(db)
    // The other tab answers after this one began, and is done before it.
    vi.spyOn(db, 'transaction').mockImplementationOnce((save) =>
      transaction(async (tx) => {
        await answer('declined')
        return save(tx)
      }),
    )
    await answer('accepted')
    expect(await shown()).toBe('accepted')
    expect((await find()).timeline.slice(0, 2)).toMatchObject([
      { type: 'interview_accepted' },
      { type: 'interview_declined' },
    ])
    expect(await entries()).toHaveLength(2)
  })

  it('is gone when the interview moves, and only then', async () => {
    await answer('accepted')
    for (const changes of [
      { notes: 'New' },
      { locationOrLink: 'Elsewhere' },
      { durationMinutes: 90 },
      { interviewerIds: [cem.userId] },
      // The same moment, in another zone.
      { time: '08:30', timeZone: 'UTC' },
    ]) {
      await plan(changes)
      expect(await list()).toMatchObject({
        candidateRsvp: 'accepted',
        candidateRsvpAt: expect.any(Date),
      })
    }
    for (const changes of [
      { date: '2099-01-07' },
      { time: '15:00', sendEmail: false },
      { time: '15:00', timeZone: 'Europe/Berlin' },
    ]) {
      await plan(changes)
      expect(await list()).toMatchObject({
        candidateRsvp: 'pending',
        candidateRsvpAt: null,
      })
      await answer('accepted', (await list()).startsAt)
      expect(await shown()).toBe('accepted')
    }
  })

  it('is not saved for a time that the candidate has not seen', async () => {
    await plan({ time: '15:00' })
    expect(await answer('accepted')).toMatchObject({
      answer: 'pending',
      startsAt: new Date('2099-01-06T09:30:00Z'),
    })
    expect(await shown()).toBe('pending')
    expect(await entries()).toEqual([])
  })

  it('follows the settings of who added the interview', async () => {
    const choose = (rsvpsInApp: boolean, rsvpEmails: boolean) =>
      saveNotificationSettings(orgId, cem.userId, { rsvpsInApp, rsvpEmails })
    await choose(true, false)
    await answer('accepted')
    expect(await notified()).toHaveLength(1)
    expect(await told()).toEqual([])
    await choose(false, true)
    await answer('declined')
    expect(await notified()).toHaveLength(1)
    expect(await told()).toHaveLength(1)
  })

  it('is told to nobody when that person cannot see the application', async () => {
    await answer('accepted')
    const seen = async () => (await listNotifications(cem)).items.length
    expect(await seen()).toBe(1)
    // Reviewers see it too.
    await changeTeamRole(ada, jobId, cem.userId, 'can_review')
    expect(await seen()).toBe(1)
    for (const leave of [
      () => changeTeamRole(ada, jobId, cem.userId, 'can_create'),
      () => removeFromTeam(ada, jobId, cem.userId),
      () => removeMember(orgId, cem.userId),
      () => getDb().delete(user).where(eq(user.id, cem.userId)),
    ]) {
      await leave()
      expect(await seen()).toBe(0)
      const before = (await told()).length
      await answer((await shown()) === 'accepted' ? 'declined' : 'accepted')
      expect(await told()).toHaveLength(before)
    }
    expect(await shown()).toBe('accepted')
    expect(await entries()).toHaveLength(5)
  })

  it('arrives also when the plan of the company has lapsed', async () => {
    const env = getEnv()
    Object.assign(env, { BILLING_ENABLED: true })
    onTestFinished(() => void Object.assign(env, { BILLING_ENABLED: false }))
    await getDb()
      .insert(subscription)
      .values({
        organizationId: orgId,
        plan: 'growth',
        status: 'canceled',
        trialEndsAt: new Date(0),
      })
    expect(await isReadOnly(orgId)).toBe(true)
    await answer('accepted')
    expect(await shown()).toBe('accepted')
    expect(await told()).toHaveLength(1)
  })

  it('goes with the candidate, and is in their export', async () => {
    await answer('declined')
    const { candidate } = await find()
    const at = (await list()).candidateRsvpAt!
    const data = await new Response(
      await exportCandidate(ada, candidate.id),
    ).text()
    expect(data).toContain('"candidateRsvp": "declined"')
    expect(data).toContain(`"candidateRsvpAt": "${at.toISOString()}"`)
    expect(data).not.toContain('/rsvp/')

    await deleteForGood(orgId, ada.userId, candidate.id)
    expect(await findInvitation(interviewId)).toBeUndefined()
    expect(await answer('accepted')).toBeUndefined()
    expect(await sent()).toEqual([])
    for (const table of [interview, activity, notification, emailMessage])
      expect(await getDb().$count(table)).toBe(0)
  })
})

it('is refused after ten in ten minutes from one address', async () => {
  for (let count = 0; count < 10; count++)
    expect(await allowRsvp('192.0.2.1')).toBe(true)
  expect(await allowRsvp('192.0.2.1')).toBe(false)
  expect(await allowRsvp('192.0.2.2')).toBe(true)
})
