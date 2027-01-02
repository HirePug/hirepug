import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import type { NotificationSettings } from '#/lib/email-templates.ts'
import type { JobRole } from '#/lib/jobs.ts'
import { placeOf } from '#/lib/notifications.ts'
import { receiveApplication } from '#/server/applications.ts'
import { getEmailsToReview } from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import {
  findNotificationSettings,
  saveNotificationSettings,
  sendDailyEmails,
} from '#/server/db/emails.ts'
import * as feedback from '#/server/db/feedback.ts'
import { attachEmail, storeReceivedEmail } from '#/server/db/inbound.ts'
import {
  addToTeam,
  changeTeamRole,
  listJobTeam,
  removeFromTeam,
} from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import {
  addNotifications,
  countUnread,
  findNewestUnread,
  listNotifications,
  markRead,
} from '#/server/db/notifications.ts'
import { findMembership, listMembers } from '#/server/db/organizations.ts'
import {
  applicationTable as application,
  candidateTable as candidate,
  emailMessage,
  jobMember,
  member,
  note,
  notification,
  organization,
  user,
} from '#/server/db/schema.ts'
import { getEnv } from '#/server/env.ts'

const queueEmail = vi.hoisted(() =>
  vi.fn(async (_: unknown, __: unknown, ___: { to: string }) => {}),
)
const scheduleEmail = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('#/server/jobs/email.ts', () => ({ queueEmail, scheduleEmail }))

// Ada owns the company, Bea is an admin, and Cem and Dan are members. Ada leads
// the job. Dan is not on it.
let orgId: string
let ada: Viewer
let bea: Viewer
let cem: Viewer
let dan: Viewer
let jobId: string

async function join(name: string, role: string, org = orgId) {
  const [person] = await getDb()
    .insert(user)
    .values({ name, email: `${name}@x.com` })
    .returning()
  await getDb()
    .insert(member)
    .values({ userId: person!.id, organizationId: org, role })
  return (await findMembership(person!.id, org))!
}

async function createOrg(slug: string) {
  const [row] = await getDb()
    .insert(organization)
    .values({ name: slug, slug })
    .returning()
  return row!.id
}

/** Through the careers page. Returns the application's id. */
async function apply(fullName: string) {
  await receiveApplication(
    { id: orgId, name: 'acme', slug: 'acme' },
    { id: jobId, title: 'Cook', slug: 'cook' },
    {
      fullName,
      email: `${fullName}@example.com`,
      phone: null,
      linkedinUrl: null,
      coverLetter: null,
      source: 'careers_page',
      consentGivenAt: new Date(),
      resume: null,
      answers: [],
    },
  )
  const [row] = await getDb()
    .select({ id: application.id })
    .from(application)
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .where(eq(candidate.fullName, fullName))
  return row!.id
}

const token = (applicationId: string) => applicationId.replaceAll('-', '')
const receive = (from: string, to: string, id: string = crypto.randomUUID()) =>
  storeReceivedEmail(
    {
      id,
      receivedAt: new Date(),
      recipients: [`${to}@reply.example.com`],
      from,
      subject: 'Secret subject',
      text: 'Secret text',
      html: '',
      messageId: `<${id}@mail.example>`,
      headers: new Map(),
      attachments: [],
    },
    [],
  )
const answer = async (applicationId: string, from = 'Ann@example.com') => {
  await getDb()
    .update(application)
    .set({ replyToken: token(applicationId) })
    .where(eq(application.id, applicationId))
  await receive(from, `reply+${token(applicationId)}`)
}

const choose = ({ userId }: Viewer, change: Partial<NotificationSettings>) =>
  saveNotificationSettings(orgId, userId, change)
const setRole = (person: Viewer, role: Exclude<JobRole, 'lead'>) =>
  changeTeamRole(ada, jobId, person.userId, role)
const items = async (viewer: Viewer) => (await listNotifications(viewer)).items
const unread = async (viewer: Viewer) => (await countUnread(viewer)).older
/** A place that everything is before. */
const farAhead = {
  createdAt: '2100-01-01T00:00:00.000Z',
  id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
}
const markAll = (viewer: Viewer) => markRead(viewer, { upTo: farAhead })
const types = async (viewer: Viewer) =>
  (await items(viewer)).map(({ type }) => type)

/** Who has one of a type, whether they can see it or not. */
const told = async (type: 'application' | 'answer' | 'mention') =>
  (
    await getDb()
      .select({ name: user.name })
      .from(notification)
      .innerJoin(user, eq(user.id, notification.userId))
      .where(eq(notification.type, type))
      .orderBy(asc(user.name))
  ).map(({ name }) => name)
const emailed = () =>
  queueEmail.mock.calls
    .map(([, , { to }]) => to)
    .filter((to) => to.endsWith('@x.com'))
    .map((to) => to.replace('@x.com', ''))
    .sort()

beforeEach(async () => {
  getEnv().INBOUND_DOMAIN = 'reply.example.com'
  await getDb().delete(organization)
  await getDb().delete(user)
  orgId = await createOrg('acme')
  ada = await join('Ada', 'owner')
  bea = await join('Bea', 'admin')
  cem = await join('Cem', 'member')
  dan = await join('Dan', 'member')
  jobId = await jobs.createJob(ada, { ...newJob, title: 'Cook' })
  await addToTeam(ada, jobId, cem.userId, 'full_access')
  queueEmail.mockClear()
})
afterEach(() => {
  getEnv().INBOUND_DOMAIN = undefined
})

describe('a new application', () => {
  it('is for the hiring team that sees candidates, whatever emails they want', async () => {
    const eve = await join('Eve', 'member')
    await addToTeam(ada, jobId, eve.userId, 'can_create')
    await choose(cem, { applicationEmails: 'off' })
    const id = await apply('Ann')
    // Bea sees every job, but is not on this one.
    expect(await told('application')).toEqual(['Ada', 'Cem'])
    expect(emailed()).toEqual(['Ada'])
    expect(await items(cem)).toEqual([
      {
        id: expect.any(String),
        type: 'application',
        createdAt: expect.any(Date),
        isUnread: true,
        applicationId: id,
        candidateId: expect.any(String),
        candidate: 'Ann',
        job: 'Cook',
        author: null,
        isFromCandidate: false,
      },
    ])
    for (const viewer of [bea, dan, eve]) {
      expect(await items(viewer)).toEqual([])
      expect(await unread(viewer)).toBe(0)
    }
  })

  it('is saved also when telling the team fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => log.mockRestore())
    queueEmail.mockRejectedValueOnce(new Error('No queue'))
    expect(await apply('Ann')).toBeDefined()
    expect(log).toHaveBeenCalled()
    expect(await told('application')).toEqual([])
  })
})

describe('an answer', () => {
  it('is for who gets the email, also from "Needs review"', async () => {
    const id = await apply('Ann')
    await getDb().insert(emailMessage).values({
      organizationId: orgId,
      applicationId: id,
      sentBy: cem.userId,
      toCandidate: true,
      to: 'Ann@example.com',
      subject: 'Hi',
      body: 'Hi',
      status: 'sent',
    })
    queueEmail.mockClear()
    await answer(id)
    // The lead, and who wrote to them last.
    expect(await told('answer')).toEqual(emailed())
    expect(await told('answer')).toEqual(['Ada', 'Cem'])
    expect((await items(ada))[0]).toMatchObject({
      type: 'answer',
      candidate: 'Ann',
      isFromCandidate: true,
    })
    await answer(id, 'elsewhere@example.com')
    expect((await items(ada))[0]).toMatchObject({ isFromCandidate: false })

    // Not for who attached it.
    await getDb().delete(notification)
    queueEmail.mockClear()
    for (const viewer of [ada, bea]) {
      await receive('Ann@example.com', 'hello')
      const [waiting] = (await getEmailsToReview(viewer)).emails
      await attachEmail(viewer, waiting!.id, id)
      expect(await told('answer')).toEqual(emailed())
      expect((await told('answer')).includes('Ada')).toBe(viewer !== ada)
    }
  })

  it('has the same limit a day as the emails', async () => {
    const id = await apply('Ann')
    queueEmail.mockClear()
    for (let count = 0; count < 12; count++) await answer(id)
    expect(emailed()).toHaveLength(10)
    expect(await told('answer')).toHaveLength(10)
  })
})

describe('a mention', () => {
  it('is for who gets the email, once for each note', async () => {
    const id = await apply('Ann')
    queueEmail.mockClear()
    await feedback.addNote(ada, id, '@everyone please look')
    // Not the author, and not Dan, who cannot see the application.
    expect(await told('mention')).toEqual(emailed())
    expect(await told('mention')).toEqual(['Bea', 'Cem'])
    expect((await items(cem))[0]).toMatchObject({
      type: 'mention',
      author: 'Ada',
      candidate: 'Ann',
      job: 'Cook',
    })

    const [saved] = await getDb().select().from(note)
    await setRole(cem, 'can_review')
    await feedback.updateNote(ada, saved!.id, '@everyone look again')
    await feedback.updateNote(ada, saved!.id, '@everyone look again', true)
    await feedback.updateNote(ada, saved!.id, '@everyone look again', false)
    expect(await told('mention')).toEqual(['Bea', 'Cem'])
    // Someone who is added to it later gets their first one.
    await feedback.addNote(ada, id, 'Nobody')
    const [other] = await getDb()
      .select()
      .from(note)
      .where(eq(note.body, 'Nobody'))
    await feedback.updateNote(ada, other!.id, 'Now @Cem')
    expect(await told('mention')).toEqual(['Bea', 'Cem', 'Cem'])
    // Taking the name out takes nothing back.
    await feedback.updateNote(ada, other!.id, 'Nobody')
    expect(await told('mention')).toEqual(['Bea', 'Cem', 'Cem'])

    await feedback.deleteNote(ada, other!.id)
    expect(await told('mention')).toEqual(['Bea', 'Cem'])
    await getDb().delete(user).where(eq(user.id, ada.userId))
    expect((await items(bea))[0]).toMatchObject({ author: null })
  })
})

describe('the settings', () => {
  const allOn: NotificationSettings = {
    applicationsInApp: true,
    applicationEmails: 'immediate',
    answersInApp: true,
    answerEmails: true,
    mentionsInApp: true,
    mentionEmails: true,
    rsvpsInApp: true,
    rsvpEmails: true,
  }
  const meeting = {
    date: '2099-01-05',
    time: '14:00',
    timeZone: 'Europe/Berlin',
    durationMinutes: 45,
    locationType: 'video' as const,
    locationOrLink: '',
    instructions: '',
    includeCandidate: true,
    notes: '',
    sendEmail: true,
  }

  it('are all on at first, and each is saved by itself', async () => {
    expect(await findNotificationSettings(orgId, cem.userId)).toEqual(allOn)
    await Promise.all([
      choose(cem, { applicationsInApp: false }),
      choose(cem, { applicationEmails: 'daily' }),
      choose(cem, { answersInApp: false }),
      choose(cem, { answerEmails: false }),
      choose(cem, { mentionsInApp: false }),
      choose(cem, { mentionEmails: false }),
      choose(cem, { rsvpsInApp: false }),
      choose(cem, { rsvpEmails: false }),
    ])
    expect(await findNotificationSettings(orgId, cem.userId)).toEqual({
      applicationsInApp: false,
      applicationEmails: 'daily',
      answersInApp: false,
      answerEmails: false,
      mentionsInApp: false,
      mentionEmails: false,
      rsvpsInApp: false,
      rsvpEmails: false,
    })
    expect(await findNotificationSettings(orgId, ada.userId)).toEqual(allOn)
  })

  for (const inApp of [true, false]) {
    it.each([true, false])(
      `decide what arrives, with ${inApp} in the app and %s by email`,
      async (email) => {
        await choose(cem, {
          applicationsInApp: inApp,
          applicationEmails: email ? 'immediate' : 'off',
          answersInApp: inApp,
          answerEmails: email,
          mentionsInApp: inApp,
          mentionEmails: email,
        })
        const expectTold = async (
          type: Parameters<typeof told>[0],
          other: string,
        ) => {
          expect(await told(type)).toEqual(inApp ? [other, 'Cem'] : [other])
          expect(emailed()).toEqual(email ? [other, 'Cem'] : [other])
          queueEmail.mockClear()
        }
        const id = await apply('Ann')
        await expectTold('application', 'Ada')
        await getDb().insert(emailMessage).values({
          organizationId: orgId,
          applicationId: id,
          sentBy: cem.userId,
          toCandidate: true,
          to: 'Ann@example.com',
          subject: 'Hi',
          body: 'Hi',
          status: 'sent',
        })
        await answer(id)
        await expectTold('answer', 'Ada')
        await feedback.addNote(ada, id, 'Hi @Bea and @Cem')
        await expectTold('mention', 'Bea')

        // The invitation to an interview comes always.
        await feedback.saveInterview(ada, id, undefined, {
          ...meeting,
          interviewerIds: [cem.userId],
        })
        expect(emailed()).toEqual(['Cem'])
      },
    )

    it(`keep the daily email, with ${inApp} in the app`, async () => {
      await choose(cem, {
        applicationsInApp: inApp,
        applicationEmails: 'daily',
      })
      await apply('Ann')
      expect(await told('application')).toEqual(
        inApp ? ['Ada', 'Cem'] : ['Ada'],
      )
      expect(emailed()).toEqual(['Ada'])
      queueEmail.mockClear()
      await sendDailyEmails()
      expect(emailed()).toEqual(['Cem'])
      expect(queueEmail.mock.calls[0]![2]).toMatchObject({
        text: expect.stringContaining(
          'You can change this in HirePug under "Notification settings".',
        ),
      })
      // What still waits goes out early.
      await apply('Ben')
      queueEmail.mockClear()
      await choose(cem, { applicationEmails: 'immediate' })
      expect(emailed()).toEqual(['Cem'])
    })
  }

  it('leave what is there, and bring back nothing', async () => {
    const id = await apply('Ann')
    await feedback.addNote(ada, id, 'First @Cem')
    await choose(cem, { mentionsInApp: false, mentionEmails: false })
    expect(await types(cem)).toContain('mention')
    expect(await unread(cem)).toBe(2)
    await feedback.addNote(ada, id, 'Second @Cem')
    expect(await unread(cem)).toBe(2)

    await choose(cem, { mentionsInApp: true, mentionEmails: true })
    queueEmail.mockClear()
    const [second] = await getDb()
      .select()
      .from(note)
      .where(eq(note.body, 'Second @Cem'))
    await setRole(cem, 'can_review')
    for (const [body, isPrivate] of [
      ['Second, @Cem', false],
      ['Second, @Cem', true],
      ['Second, @Cem', false],
    ] as const)
      await feedback.updateNote(ada, second!.id, body, isPrivate)
    expect(await unread(cem)).toBe(2)
    expect(emailed()).toEqual([])
  })

  it('are for one company, and not for the eyes of teammates', async () => {
    const elsewhere = await createOrg('other')
    await getDb()
      .insert(member)
      .values({ userId: cem.userId, organizationId: elsewhere, role: 'owner' })
    await saveNotificationSettings(elsewhere, cem.userId, {
      applicationsInApp: false,
      applicationEmails: 'off',
      mentionsInApp: false,
      mentionEmails: false,
    })
    expect(await findNotificationSettings(orgId, cem.userId)).toEqual(allOn)
    const id = await apply('Ann')
    expect(await told('application')).toEqual(['Ada', 'Cem'])
    queueEmail.mockClear()
    await feedback.addNote(ada, id, 'Hi @Cem')
    expect(await told('mention')).toEqual(['Cem'])
    expect(emailed()).toEqual(['Cem'])

    // Not of a company that they are not in.
    await saveNotificationSettings(elsewhere, ada.userId, allOn)
    await expect(
      findNotificationSettings(elsewhere, ada.userId),
    ).rejects.toThrow('not in this organization')
    // Both go to the browser.
    for (const person of [
      ...(await listJobTeam(orgId, jobId)),
      ...(await listMembers(orgId)),
    ])
      expect(Object.keys(person).join()).not.toMatch(/inApp|emails|settings/i)
  })
})

it('shows only what the viewer can see now, with the current names', async () => {
  const id = await apply('Ann')
  await answer(id)
  await feedback.addNote(ada, id, 'Hi @Cem')
  // As if Cem had written to the candidate.
  const [toAda] = await getDb()
    .select()
    .from(notification)
    .where(eq(notification.type, 'answer'))
  await getDb()
    .insert(notification)
    .values({ ...toAda!, id: undefined, userId: cem.userId })
  const all = ['mention', 'answer', 'application']
  const expectShown = async (shown: string[]) => {
    expect((await types(cem)).sort()).toEqual([...shown].sort())
    expect(await unread(cem)).toBe(shown.length)
  }
  await expectShown(all)
  for (const { createdAt } of await items(ada))
    expect(Math.abs(Date.now() - createdAt.getTime())).toBeLessThan(60_000)

  await setRole(cem, 'can_review')
  await expectShown(['mention', 'application'])
  const [saved] = await getDb().select().from(note)
  await feedback.updateNote(ada, saved!.id, 'Hi @Cem', true)
  await expectShown(['application'])
  // What they cannot see stays unread.
  await markAll(cem)
  await expect(unread(cem)).resolves.toBe(0)
  await setRole(cem, 'can_create')
  expect(await types(cem)).toEqual([])
  await removeFromTeam(ada, jobId, cem.userId)
  expect(await types(cem)).toEqual([])

  await addToTeam(ada, jobId, cem.userId, 'full_access')
  await feedback.updateNote(ada, saved!.id, 'Hi @Cem', false)
  await getDb().update(candidate).set({ fullName: 'Ann Married' })
  const back = await items(cem)
  expect(back.map(({ type }) => type).sort()).toEqual([...all].sort())
  expect(new Set(back.map((item) => item.candidate))).toEqual(
    new Set(['Ann Married']),
  )
  expect(
    back.filter(({ isUnread }) => isUnread).map(({ type }) => type),
  ).toEqual(['mention', 'answer'])
})

it('is only of one person in one company', async () => {
  const id = await apply('Ann')
  const other = await apply('Ben')
  const elsewhere = await createOrg('other')
  await getDb()
    .insert(member)
    .values({ userId: ada.userId, organizationId: elsewhere, role: 'owner' })
  const adaElsewhere = (await findMembership(ada.userId, elsewhere))!
  const spy = await join('Spy', 'owner', elsewhere)
  for (const viewer of [adaElsewhere, spy, bea, dan]) {
    expect(await items(viewer)).toEqual([])
    expect(await unread(viewer)).toBe(0)
    expect(await findNewestUnread(viewer, id)).toBeUndefined()
    expect(await markRead(viewer, { upTo: farAhead, applicationId: id })).toBe(
      false,
    )
    expect(await markAll(viewer)).toBe(false)
  }
  expect(await unread(ada)).toBe(2)

  // Only what is about one application, and not that of a teammate.
  const upTo = (await findNewestUnread(ada, id))!
  // One that came after that stays unread.
  await answer(id)
  expect(await markRead(ada, { upTo, applicationId: id })).toBe(true)
  expect(await markRead(ada, { upTo, applicationId: id })).toBe(false)
  expect(
    (await items(ada)).map((item) => [item.applicationId, item.isUnread]),
  ).toEqual([
    [id, true],
    [other, true],
    [id, false],
  ])
  expect(await unread(cem)).toBe(2)
})

it('comes in parts, without a double or a missing one', async () => {
  const id = await apply('Ann')
  await getDb().delete(notification)
  const row = {
    organizationId: orgId,
    userId: ada.userId,
    applicationId: id,
    type: 'application' as const,
  }
  // Many at the same moment.
  const createdAt = new Date('2026-04-03T10:00:00.123Z')
  await getDb()
    .insert(notification)
    .values(Array.from({ length: 101 }, () => ({ ...row, createdAt })))
  expect(await unread(ada)).toBe(100)
  const first = await listNotifications(ada)
  expect([first.items.length, first.hasMore]).toEqual([50, true])
  await getDb().insert(notification).values(row)
  const second = await listNotifications(ada, {
    after: placeOf(first.items.at(-1)!),
  })
  expect([second.items.length, second.hasMore]).toEqual([50, true])
  const third = await listNotifications(ada, {
    after: placeOf(second.items.at(-1)!),
  })
  expect([third.items.length, third.hasMore]).toEqual([1, false])
  const ids = [first, second, third].flatMap((part) =>
    part.items.map((item) => item.id),
  )
  expect(new Set(ids).size).toBe(101)
  await markAll(ada)
  expect(await unread(ada)).toBe(0)
})

it('ends at a place in the list, also among those of one moment', async () => {
  const id = await apply('Ann')
  await getDb().delete(notification)
  const row = {
    organizationId: orgId,
    userId: ada.userId,
    applicationId: id,
    type: 'application' as const,
  }
  const at = (second: number) => new Date(Date.UTC(2026, 3, 3, 10, 0, second))
  await getDb()
    .insert(notification)
    .values([1, 2, 2, 2, 3].map((n) => ({ ...row, createdAt: at(n) })))
  // Of a teammate, and of the same person in another company.
  const elsewhere = await createOrg('other')
  await getDb()
    .insert(notification)
    .values([
      { ...row, userId: cem.userId, createdAt: at(3) },
      { ...row, organizationId: elsewhere, createdAt: at(3) },
    ])
  const all = await items(ada)
  const middle = placeOf(all[2]!)
  expect(all.map(({ createdAt }) => createdAt.getUTCSeconds())).toEqual([
    3, 2, 2, 2, 1,
  ])
  expect(await countUnread(ada, middle)).toEqual({ older: 3, newer: 2 })
  expect(await countUnread(ada, null)).toEqual({ older: 0, newer: 5 })
  expect(await countUnread(ada)).toEqual({ older: 5, newer: 0 })
  const down = await listNotifications(ada, { downTo: middle })
  expect(down).toEqual({ items: all.slice(0, 3), hasMore: true })
  expect(await listNotifications(ada, { downTo: placeOf(all[4]!) })).toEqual({
    items: all,
    hasMore: false,
  })

  // The place of someone else shows and marks only the viewer's own.
  expect(await countUnread(cem, middle)).toEqual({ older: 0, newer: 1 })
  expect(await countUnread(dan, middle)).toEqual({ older: 0, newer: 0 })
  expect(await markRead(cem, { upTo: middle })).toBe(false)
  expect(await markRead(dan, { upTo: placeOf(all[0]!) })).toBe(false)
  expect(await countUnread(ada, middle)).toEqual({ older: 3, newer: 2 })

  expect(await markRead(ada, { upTo: middle })).toBe(true)
  expect((await items(ada)).map(({ isUnread }) => isUnread)).toEqual([
    true,
    true,
    false,
    false,
    false,
  ])
  expect(await countUnread(ada, middle)).toEqual({ older: 0, newer: 2 })
  expect(await countUnread(cem)).toEqual({ older: 1, newer: 0 })
  const [other] = await getDb()
    .select()
    .from(notification)
    .where(eq(notification.organizationId, elsewhere))
  expect(other!.readAt).toBeNull()

  // Only what they may see now.
  await removeFromTeam(ada, jobId, cem.userId)
  expect(await countUnread(cem, null)).toEqual({ older: 0, newer: 0 })

  // The list goes on when all that was shown is gone.
  await getDb().delete(notification).where(eq(notification.id, all[0]!.id))
  expect(await listNotifications(ada, { downTo: placeOf(all[0]!) })).toEqual({
    items: all.slice(1).map((item) => ({
      ...item,
      isUnread: item.id === all[1]!.id,
    })),
    hasMore: false,
  })
})

describe('two that are saved at almost the same moment', () => {
  /** Tells Ada of an application in a transaction that is open already, and stays
   * open after it. */
  async function begin(applicationId: string) {
    const start = Promise.withResolvers<void>()
    const added = Promise.withResolvers<void>()
    const end = Promise.withResolvers<void>()
    const isOpen = Promise.withResolvers<void>()
    const saved = getDb().transaction(async (tx) => {
      // The transaction gets its time here.
      await tx.execute(sql`select now()`)
      isOpen.resolve()
      await start.promise
      await addNotifications(tx, [{ id: ada.userId }], {
        organizationId: orgId,
        applicationId,
        type: 'application',
      })
      added.resolve()
      await end.promise
    })
    // Or a test that fails would leave it open.
    onTestFinished(async () => {
      start.resolve()
      end.resolve()
      await saved
    })
    await Promise.race([isOpen.promise, saved])
    return {
      add: () => {
        start.resolve()
        return Promise.race([added.promise, saved])
      },
      save: () => {
        end.resolve()
        return saved
      },
    }
  }
  const tell = (tx: Tx, applicationId: string) =>
    addNotifications(tx, [{ id: ada.userId }], {
      organizationId: orgId,
      applicationId,
      type: 'application',
    })
  const expectWaiting = (count: number) =>
    vi.waitFor(async () => {
      const { rows } = await getDb().execute(
        sql`select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
      )
      expect(rows).toHaveLength(count)
    })
  /** Two in the same millisecond have no order. */
  const nextMillisecond = () => getDb().execute(sql`select pg_sleep(0.002)`)
  const shown = async () =>
    (await items(ada)).map((item) => [item.applicationId, item.isUnread])

  let first: string
  let second: string
  beforeEach(async () => {
    first = await apply('Ann')
    second = await apply('Ben')
    await getDb().delete(notification)
  })

  it('are in the order in which they were saved, not begun', async () => {
    const early = await begin(first)
    await nextMillisecond()
    const late = await begin(second)
    await late.add()
    await late.save()
    const [newest] = await items(ada)
    expect(await shown()).toEqual([[second, true]])

    await nextMillisecond()
    await early.add()
    await early.save()
    expect(await countUnread(ada, placeOf(newest!))).toEqual({
      older: 1,
      newer: 1,
    })
    await markRead(ada, { upTo: placeOf(newest!) })
    expect(await shown()).toEqual([
      [first, true],
      [second, false],
    ])
  })

  it('wait for each other', async () => {
    const one = await begin(first)
    const other = await begin(second)
    await one.add()
    const added = other.add()
    await vi.waitFor(async () => {
      const { rows } = await getDb().execute(
        sql`select from pg_stat_activity where datname = current_database() and wait_event = 'advisory'`,
      )
      expect(rows).toHaveLength(1)
    })
    expect(await shown()).toEqual([])
    await one.save()
    await added
    const [newest] = await items(ada)
    expect(await shown()).toEqual([[first, true]])
    await other.save()
    expect(await countUnread(ada, placeOf(newest!))).toEqual({
      older: 1,
      newer: 1,
    })
    expect(await shown()).toEqual([
      [second, true],
      [first, true],
    ])
  })

  it('do not block a deletion of both applications', async () => {
    const [a, b] = [first, second].sort()
    await getDb().transaction(async (tx) => {
      await tx
        .select()
        .from(application)
        .where(eq(application.id, b!))
        .for('no key update')
      // Has the first one, and waits for the second.
      const deletion = getDb().transaction((other) =>
        other
          .select()
          .from(application)
          .where(inArray(application.id, [a!, b!]))
          .orderBy(asc(application.id))
          .for('update'),
      )
      onTestFinished(async () => void (await deletion))
      await expectWaiting(1)
      const added = getDb().transaction((other) => tell(other, a!))
      onTestFinished(() => added)
      await expectWaiting(2)
      await tell(tx, b!)
    })
    await vi.waitFor(async () => expect(await shown()).toHaveLength(2))
  })

  it('do not block a deletion of the company', async () => {
    const both = await getDb().transaction(async (tx) => {
      await tell(tx, first)
      const deletion = getDb().transaction(async (other) => {
        await other
          .select()
          .from(organization)
          .where(eq(organization.id, orgId))
          .for('update')
        await other.delete(organization).where(eq(organization.id, orgId))
      })
      onTestFinished(() => deletion)
      await expectWaiting(1)
      const added = getDb().transaction((other) => tell(other, second))
      onTestFinished(() => added)
      await expectWaiting(2)
      return [deletion, added]
    })
    await Promise.all(both)
    expect(await shown()).toEqual([])
  })

  it('do not block a deletion of the company while a note is edited', async () => {
    await feedback.addNote(ada, first, 'Hello')
    const [saved] = await getDb().select().from(note)
    const both = await getDb().transaction(async (tx) => {
      // Holds the edit at the note until the deletion waits too.
      await tx.select().from(note).where(eq(note.id, saved!.id)).for('update')
      const edit = feedback.updateNote(ada, saved!.id, 'Hello @Cem')
      onTestFinished(() => edit)
      await expectWaiting(1)
      const deletion = getDb().transaction(async (other) => {
        const isCompany = eq(organization.id, orgId)
        await other.select().from(organization).where(isCompany).for('update')
        await other.delete(organization).where(isCompany)
      })
      onTestFinished(() => deletion)
      await expectWaiting(2)
      return [edit, deletion]
    })
    await Promise.all(both)
    expect(await getDb().select().from(organization)).toEqual([])
  })

  it('leave no note to edit after a deletion of the company', async () => {
    await feedback.addNote(ada, first, 'Hello')
    const [saved] = await getDb().select().from(note)
    const isCompany = eq(organization.id, orgId)
    let edit: Promise<void> | undefined
    await getDb().transaction(async (tx) => {
      await tx.select().from(organization).where(isCompany).for('update')
      edit = expect(
        feedback.updateNote(ada, saved!.id, 'Hello @Cem'),
      ).rejects.toThrow('You can only edit your own notes.')
      onTestFinished(() => edit)
      await expectWaiting(1)
      await tx.delete(organization).where(isCompany)
    })
    await edit
  })
})

it('goes with the person, and stays with who leaves only their job', async () => {
  await apply('Ann')
  await getDb()
    .delete(jobMember)
    .where(and(eq(jobMember.jobId, jobId), eq(jobMember.userId, cem.userId)))
  expect(await told('application')).toEqual(['Ada', 'Cem'])
  await getDb().delete(user).where(eq(user.id, cem.userId))
  expect(await told('application')).toEqual(['Ada'])
})
