import { asc, eq } from 'drizzle-orm'
import { PgBoss } from 'pg-boss'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { interviewChanged } from '#/lib/interviews.ts'
import * as applications from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import { deleteCandidate } from '#/server/db/deletion.ts'
import { listTemplates, saveTemplate } from '#/server/db/emails.ts'
import * as feedback from '#/server/db/feedback.ts'
import { addToTeam, changeTeamRole } from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import { findMembership } from '#/server/db/organizations.ts'
import {
  activity,
  applicationTable,
  emailMessage,
  interview,
  job,
  member,
  organization,
  user,
} from '#/server/db/schema.ts'
import { createEmailQueue } from '#/server/jobs/email.ts'
import { createWebhookQueue } from '#/server/jobs/webhooks.ts'
import { runtime } from '#/server/runtime.ts'

// Ada owns the company. Cem is a member who plans interviews for the cook, and is
// not on the job of the baker. Dee is only on that one.
let boss: PgBoss
let orgId: string
let ada: Viewer
let cem: Viewer
let dee: Viewer
/** Grace wants to be a cook, and Bob a baker. */
let grace: string
let bob: string
let cook: string

beforeAll(async () => {
  boss = new PgBoss(process.env.DATABASE_URL!)
  await boss.start()
  await createEmailQueue(boss)
  await createWebhookQueue(boss)
  runtime.boss = boss
})
afterAll(() => boss.stop())

async function found(name: string) {
  const [org] = await getDb()
    .insert(organization)
    .values({ name, slug: name.toLowerCase() })
    .returning()
  return org!.id
}

async function join(name: string, role: string, to = orgId) {
  const [person] = await getDb()
    .insert(user)
    .values({ name, email: `${name.toLowerCase()}@x.com` })
    .returning()
  await getDb()
    .insert(member)
    .values({ userId: person!.id, organizationId: to, role })
  return (await findMembership(person!.id, to))!
}

const apply = async (jobId: string, fullName: string, to = orgId) =>
  (
    await applications.createApplication(to, jobId, {
      fullName,
      email: `${fullName.toLowerCase()}@example.com`,
      phone: null,
      linkedinUrl: null,
      coverLetter: null,
      source: 'careers_page',
      consentGivenAt: new Date(),
      resume: null,
      answers: [],
    })
  ).id

const meeting = {
  date: '2099-01-06',
  time: '14:00',
  timeZone: 'Asia/Kolkata',
  durationMinutes: 45,
  locationType: 'video' as const,
  locationOrLink: 'https://meet.example/secret',
  instructions: 'Ring the bell',
  includeCandidate: true,
  notes: 'Ask about the gap',
  sendEmail: false,
}
const plan = (
  applicationId: string,
  who: Viewer[],
  changes = {},
  id?: string,
  viewer = ada,
) =>
  feedback.saveInterview(viewer, applicationId, id, {
    ...meeting,
    interviewerIds: who.map(({ userId }) => userId),
    ...changes,
  })
const week = (viewer = cem, changes = {}) =>
  feedback.listWeek(viewer, {
    applicationId: grace,
    monday: '2099-01-05',
    timeZone: 'Asia/Kolkata',
    ...changes,
  })
const ids = async () =>
  (
    await getDb()
      .select({ id: interview.id })
      .from(interview)
      .orderBy(asc(interview.createdAt))
  ).map(({ id }) => id)

beforeEach(async () => {
  await boss.deleteAllJobs('email')
  await getDb().delete(organization)
  await getDb().delete(user)
  orgId = await found('Acme')
  ada = await join('Ada', 'owner')
  cem = await join('Cem', 'member')
  dee = await join('Dee', 'member')
  cook = await jobs.createJob(ada, { ...newJob, title: 'Cook' })
  const baker = await jobs.createJob(ada, { ...newJob, title: 'Baker' })
  await addToTeam(ada, cook, cem.userId, 'full_access')
  await addToTeam(ada, baker, dee.userId, 'full_access')
  grace = await apply(cook, 'Grace')
  bob = await apply(baker, 'Bob')
})

describe('the week', () => {
  const startsAt = new Date('2099-01-06T08:30:00Z')

  it('says "Busy" and who is there for a job that the viewer cannot see', async () => {
    await plan(bob, [ada, dee])
    await plan(grace, [cem])
    const adas = { id: ada.userId, name: 'Ada' }
    const deer = { id: dee.userId, name: 'Dee' }
    const rows = await week()
    expect(rows).toHaveLength(2)
    // All that there is about it. Dee cannot be chosen here.
    expect(rows).toContainEqual({
      startsAt,
      durationMinutes: 45,
      interviewers: [adas],
    })
    expect(rows).toContainEqual({
      startsAt,
      durationMinutes: 45,
      interviewers: [{ id: cem.userId, name: 'Cem' }],
      about: { candidate: 'Grace', job: 'Cook' },
    })
    expect(JSON.stringify(rows)).not.toMatch(/Bob|Baker|Dee|secret|gap|bell/)
    expect(await week(ada)).toContainEqual({
      startsAt,
      durationMinutes: 45,
      interviewers: [adas, deer],
      about: { candidate: 'Bob', job: 'Baker' },
    })
  })

  it('has only the interviews that take time of this team', async () => {
    // Nobody here can hold one for the cook.
    await plan(bob, [dee])
    expect(await week()).toEqual([])
    await plan(grace, [cem])
    const [, id] = await ids()
    expect(await week(cem, { interviewId: id })).toEqual([])
    const shown = async () => (await week()).length
    const set = (values: Partial<typeof interview.$inferInsert>) =>
      getDb().update(interview).set(values).where(eq(interview.id, id!))
    await set({ status: 'completed' })
    expect(await shown()).toBe(1)
    await set({ status: 'canceled' })
    expect(await shown()).toBe(0)
    await set({ status: 'scheduled' })
    for (const [status, count] of [
      ['rejected', 0],
      ['withdrawn', 0],
      ['hired', 1],
      ['active', 1],
    ] as const) {
      await getDb()
        .update(applicationTable)
        .set({ status })
        .where(eq(applicationTable.id, grace))
      expect(await shown(), status).toBe(count)
    }
    // Of the same interviewer, whose candidate is in Recently deleted.
    const other = await apply(cook, 'Hank')
    await plan(other, [cem])
    expect(await shown()).toBe(2)
    const person = (await applications.findApplication(ada, other))!
    await deleteCandidate(orgId, ada.userId, person.candidate.id)
    expect(await shown()).toBe(1)
  })

  it('has nothing of another company, and nothing for who may not plan', async () => {
    const otherId = await found('Other')
    const olga = await join('Olga', 'owner', otherId)
    await getDb()
      .insert(member)
      .values({ userId: ada.userId, organizationId: otherId, role: 'owner' })
    const theirs = await jobs.createJob(olga, { ...newJob, title: 'Spy' })
    const mata = await apply(theirs, 'Mata', otherId)
    await plan(mata, [{ ...ada, orgId: otherId }], {}, undefined, olga)
    expect(await week(ada)).toEqual([])
    expect(await week(olga, { applicationId: mata })).toHaveLength(1)
    const missing = 'This application does not exist.'
    await expect(week(olga)).rejects.toThrow(missing)
    await expect(week(dee)).rejects.toThrow(missing)
    await changeTeamRole(ada, cook, cem.userId, 'can_review')
    await expect(week()).rejects.toThrow()
  })

  it('starts and ends at midnight in the chosen zone', async () => {
    // Each ends or starts a minute inside the week, or just outside of it.
    const at = (date: string, time: string, durationMinutes: number) =>
      plan(grace, [cem], { date, time, durationMinutes })
    await at('2099-01-04', '23:00', 60)
    expect(await week()).toEqual([])
    await at('2099-01-04', '23:00', 61)
    await at('2099-01-11', '23:59', 5)
    expect(await week()).toHaveLength(2)
    await at('2099-01-12', '00:00', 60)
    expect(await week()).toHaveLength(2)
    // There, all of them are before that Monday, or in the week.
    expect(await week(cem, { timeZone: 'America/New_York' })).toHaveLength(2)
  })
})

describe('the preview', () => {
  const invite = (previewed: string, changes = {}, id?: string) =>
    plan(grace, [cem], { sendEmail: true, previewed, ...changes }, id, cem)
  type Queued = { to: string; subject: string; text: string; fromName: string }
  const queued = async () =>
    (
      await getDb().execute<{ data: Queued }>(
        `select data from pgboss.job where name = 'email'
         and data->>'to' = 'grace@example.com' order by created_on`,
      )
    ).rows.map(({ data }) => data)
  const stored = async () => ({
    interviews: await getDb().select().from(interview),
    timeline: await getDb().select().from(activity),
    emails: await getDb().select().from(emailMessage),
    queued: await queued(),
  })
  const changeTemplate = async (body: string) => {
    const template = (await listTemplates(orgId)).find(
      ({ kind }) => kind === 'interview',
    )!
    await saveTemplate(orgId, template.id, {
      name: template.name,
      subject: template.subject,
      body,
      files: [],
    })
  }

  it('is the email that is queued, for a new and a changed interview', async () => {
    const before = await stored()
    const first = (await invite(''))!
    expect(await stored()).toEqual(before)
    expect(first).toMatchObject({
      from: 'Cem',
      name: 'Grace',
      to: 'grace@example.com',
      actions: ['Accept interview', 'Decline interview'],
      attachments: ['interview.ics'],
    })
    expect(first.body).toContain('14:00')
    expect(await invite(first.version)).toBeUndefined()

    const [id] = await ids()
    const planned = await stored()
    const change = { time: '16:00' }
    const second = (await invite('', change, id))!
    expect(await stored()).toEqual(planned)
    expect(second.subject).toBe(`Changed: ${first.subject}`)
    expect(second.body).toContain('16:00')
    // Its links would work.
    expect(JSON.stringify([first, second])).not.toContain('/rsvp/')
    // What was read before is another email.
    expect(await invite(first.version, change, id)).toEqual(second)
    expect(await invite(second.version, change, id)).toBeUndefined()

    const sent = await queued()
    expect(sent).toHaveLength(2)
    for (const [index, email] of [first, second].entries()) {
      const { subject, body, footer, actions } = email
      expect(sent[index]).toMatchObject({ subject, fromName: email.from })
      const text = sent[index]!.text
      expect(text.startsWith(`${body}\n\n${actions[0]}: http`)).toBe(true)
      expect(text.endsWith(`\n\n${footer}`)).toBe(true)
    }
    const records = await getDb()
      .select({ subject: emailMessage.subject, body: emailMessage.body })
      .from(emailMessage)
      .where(eq(emailMessage.toCandidate, true))
      .orderBy(asc(emailMessage.createdAt))
    expect(records).toEqual(
      [first, second].map(({ subject, body }) => ({ subject, body })),
    )
  })

  it('shows again when the template was changed meanwhile', async () => {
    const first = (await invite(''))!
    await changeTemplate('New words')
    const before = await stored()
    const second = (await invite(first.version))!
    expect(second.body).toMatch(/^New words/)
    expect(await stored()).toEqual(before)
    expect(await invite(second.version)).toBeUndefined()
    expect(await queued()).toHaveLength(1)
  })

  it('is not there when the candidate gets no email', async () => {
    for (const changes of [{ sendEmail: false }, { includeCandidate: false }])
      expect(await invite('', changes)).toBeUndefined()
    await getDb().update(job).set({ isSample: true })
    expect(await invite('')).toBeUndefined()
    expect(await ids()).toHaveLength(3)
    expect(await queued()).toEqual([])
  })

  it('is refused like a save', async () => {
    await invite((await invite(''))!.version)
    const [id] = await ids()
    const known = { ...meeting, interviewerIds: [cem.userId] }
    const change = {
      ...known,
      sendEmail: true,
      previewed: '',
    }
    await getDb().update(interview).set({ notes: 'Theirs' })
    await expect(
      feedback.saveInterview(cem, grace, id, change, [
        { ...known, notes: 'Older' },
      ]),
    ).rejects.toThrow(interviewChanged)
  })
})
