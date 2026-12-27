import { eq, sql } from 'drizzle-orm'
import ICAL from 'ical.js'
import { PgBoss } from 'pg-boss'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import type { JobRole } from '#/lib/jobs.ts'
import * as applications from '#/server/db/applications.ts'
import type { NewApplication } from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import * as emails from '#/server/db/emails.ts'
import * as feedback from '#/server/db/feedback.ts'
import { addToTeam, changeTeamRole } from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import {
  application,
  emailMessage,
  member,
  organization,
  user,
} from '#/server/db/schema.ts'
import { listSources } from '#/server/db/sources.ts'
import type { EmailMessage } from '#/server/drivers/email/index.ts'
import {
  createEmailQueue,
  deliver,
  queueEmail,
  registerEmailWorker,
} from '#/server/jobs/email.ts'
import { logError } from '#/server/log-error.ts'
import { runtime } from '#/server/runtime.ts'
import { asOwner } from '../../../test/viewer.ts'

const driver = vi.hoisted(() => ({ send: vi.fn(async () => {}) }))
vi.mock('#/server/drivers/email/index.ts', () => ({
  getEmailDriver: () => driver,
}))

type Queued = EmailMessage & { recordId: string }
const queue = vi.fn(async (_: string, __: Queued) => 'id')
const queued = () => queue.mock.calls.map(([, message]) => message)

let ada: string
let bob: string
let spy: string
let orgA: string
let orgB: string
let jobId: string

async function createUser(name: string, orgId: string) {
  const [row] = await getDb()
    .insert(user)
    .values({ name, email: `${name.split(' ')[0]!.toLowerCase()}@x.com` })
    .returning()
  await getDb()
    .insert(member)
    .values({ userId: row!.id, organizationId: orgId, role: 'owner' })
  return row!.id
}

async function createOrg(name: string) {
  const [row] = await getDb()
    .insert(organization)
    .values({ name, slug: name.toLowerCase() })
    .returning()
  return row!.id
}

const apply = (
  fullName: string,
  source: NewApplication['source'] = 'careers_page',
) =>
  applications
    .createApplication(orgA, jobId, {
      fullName,
      email: `${fullName.split(' ')[0]!.toLowerCase()}@example.com`,
      phone: null,
      linkedinUrl: null,
      coverLetter: null,
      source,
      consentGivenAt: new Date(),
      resume: null,
      answers: [],
    })
    .then(({ id }) => id)
const find = async (id: string) =>
  (await applications.findApplication(asOwner(orgA), id))!

beforeEach(async () => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  runtime.boss = { send: queue } as unknown as PgBoss
  await getDb().delete(organization)
  await getDb().delete(user)
  orgA = await createOrg('Acme')
  orgB = await createOrg('Other')
  ada = await createUser('Ada Boss', orgA)
  bob = await createUser('Bob Ray', orgA)
  spy = await createUser('Spy', orgB)
  jobId = await jobs.createJob(asOwner(orgA, ada), { ...newJob, title: 'Cook' })
})

describe('templates', () => {
  it('are added once, also by two first calls at once', async () => {
    const lists = await Promise.all([
      emails.listTemplates(orgA),
      emails.listTemplates(orgA),
    ])
    expect(lists[0]).toEqual(lists[1])
    expect(lists[0].map((row) => row.kind).sort()).toEqual([
      'application_received',
      'custom',
      'interview',
      'rejection',
    ])
  })

  it('belong to one organization, and the built-in ones stay', async () => {
    const list = await emails.listTemplates(orgA)
    const rejection = list.find((row) => row.kind === 'rejection')!
    const blank = list.find((row) => row.kind === 'custom')!
    const input = { name: 'x', subject: 'x', body: 'x' }
    await expect(
      emails.saveTemplate(orgB, rejection.id, input),
    ).rejects.toThrow('does not exist')
    await expect(emails.deleteTemplate(orgB, blank.id)).rejects.toThrow()
    await expect(emails.deleteTemplate(orgA, rejection.id)).rejects.toThrow()
    await expect(
      emails.saveTemplate(orgA, rejection.id, { ...input, body: '' }),
    ).rejects.toThrow()
    await emails.deleteTemplate(orgA, blank.id)
    // Deleting it must not bring the default ones back.
    expect(await emails.listTemplates(orgA)).toHaveLength(3)
  })
})

describe('emailing candidates', () => {
  it('fills in the placeholders for everyone who is rejected', async () => {
    const ids = [await apply('Grace Hopper'), await apply('Alan Turing')]
    await applications.changeApplications(asOwner(orgA, ada), [ids[1]!], {
      action: 'withdraw',
    })
    await applications.changeApplications(asOwner(orgA, ada), ids, {
      action: 'reject',
      email: { subject: '[job title]', body: 'Hi [first name]' },
    })
    // Not to the one who had already withdrawn.
    expect(queued()).toMatchObject([
      { to: 'grace@example.com', subject: 'Cook', replyTo: 'ada@x.com' },
    ])
    expect(queued()[0]!.text).toContain('Hi Grace')
    expect((await find(ids[0]!)).emails).toMatchObject([
      { sender: 'Ada Boss', body: 'Hi Grace', status: 'queued' },
    ])
    expect((await find(ids[1]!)).emails).toEqual([])
  })

  it('escapes what people typed', async () => {
    const id = await apply('Grace')
    const text = { subject: 'a\nb', body: '<b>\nx' }
    await emails.sendCandidateEmail(asOwner(orgA, ada), id, text)
    expect(queued()[0]).toMatchObject({ subject: 'a b' })
    expect(queued()[0]!.html).toContain('&lt;b&gt;<br>\nx')
  })

  it('is impossible for another organization', async () => {
    const id = await apply('Grace')
    await expect(
      emails.sendCandidateEmail(asOwner(orgB, spy), id, {
        subject: 'x',
        body: 'x',
      }),
    ).rejects.toThrow('does not exist')
    expect(queue).not.toHaveBeenCalled()
  })
})

describe('deliver', () => {
  const record = async () => {
    const id = await apply('Grace')
    await emails.sendCandidateEmail(asOwner(orgA, ada), id, {
      subject: 'x',
      body: 'x',
    })
    const status = async () => (await find(id)).emails[0]!.status
    return { id, job: queued()[0]!, status }
  }

  it('marks an email as failed only after the last attempt', async () => {
    const { job, status } = await record()
    driver.send.mockRejectedValue(new Error('no such mailbox'))
    await expect(deliver('1', job, false)).rejects.toThrow()
    expect(await status()).toBe('queued')
    await expect(deliver('1', job, true)).rejects.toThrow()
    expect(await status()).toBe('failed')
    expect(await getDb().select().from(emailMessage)).toMatchObject([
      { error: 'no such mailbox' },
    ])
    driver.send.mockReset()
  })

  it('sends once, and not when the candidate was deleted', async () => {
    const { id, job, status } = await record()
    await deliver('1', job, false)
    expect(await status()).toBe('sent')
    await deliver('1', job, false)
    expect(driver.send).toHaveBeenCalledTimes(1)
    await getDb().update(emailMessage).set({ status: 'queued' })
    await getDb().delete(application).where(eq(application.id, id))
    await deliver('1', job, false)
    expect(driver.send).toHaveBeenCalledTimes(1)
  })
})

/** A real queue instead of the one that only remembers. */
async function startQueue() {
  const boss = new PgBoss(process.env.DATABASE_URL!)
  await boss.start()
  await createEmailQueue(boss)
  await boss.deleteAllJobs('email')
  runtime.boss = boss
  return boss
}

it('the worker knows which attempt is the last', async () => {
  const ids = [await apply('Last'), await apply('Again')]
  for (const id of ids) {
    await emails.sendCandidateEmail(asOwner(orgA, ada), id, {
      subject: 'x',
      body: 'x',
    })
  }
  const [last, again] = queued()
  driver.send.mockRejectedValue(new Error('refused'))
  const boss = await startQueue()
  await boss.send('email', last, { retryLimit: 0 })
  await boss.send('email', again, { retryLimit: 1, retryDelay: 60 })
  await registerEmailWorker(boss)
  await vi.waitFor(
    async () => {
      const rows = await getDb()
        .select({ to: emailMessage.to, status: emailMessage.status })
        .from(emailMessage)
        .where(eq(emailMessage.error, 'refused'))
        .orderBy(emailMessage.to)
      expect(rows).toEqual([
        { to: 'again@example.com', status: 'queued' },
        { to: 'last@example.com', status: 'failed' },
      ])
    },
    { timeout: 10_000, interval: 200 },
  )
  await boss.stop()
  driver.send.mockReset()
}, 15_000)

it('failed queries are logged without their values', async () => {
  const log = vi.mocked(console.error)
  log.mockClear()
  await getDb()
    .execute(sql`select ${'ada@example.com'} from nothing`)
    .catch((error: unknown) => logError('[x]', error))
  expect(log.mock.calls).toEqual([['[x]', expect.stringContaining('nothing')]])
  expect(String(log.mock.calls)).not.toContain('ada@')
})

it('queues nothing when the transaction fails', async () => {
  const boss = await startQueue()
  const send = (fail: boolean) =>
    getDb().transaction(async (tx) => {
      await queueEmail(
        tx,
        { organizationId: orgA, body: 'x' },
        { to: 'a@x.com', subject: 'x', text: 'x', html: 'x' },
      )
      if (fail) throw new Error('rolled back')
    })
  const count = async () =>
    (await getDb().execute(sql`select 1 from pgboss.job where name = 'email'`))
      .rows.length
  await expect(send(true)).rejects.toThrow('rolled back')
  expect(await count()).toBe(0)
  await send(false)
  expect(await count()).toBe(1)
  expect(await getDb().select().from(emailMessage)).toHaveLength(1)
  await boss.stop()
})

describe('daily email', () => {
  beforeEach(() => addToTeam(asOwner(orgA, ada), jobId, bob, 'can_review'))

  it('lists the applications since the last one, once', async () => {
    await apply('Early Bird')
    await emails.saveNotificationSetting(orgA, bob, 'daily')
    await apply('Grace Hopper')
    await apply('Alan Turing')
    await apply('Added Byhand', {})
    const all = await listSources(orgA)
    const event = all.find((row) => row.name === 'Event')
    await apply('Eve Added', event)
    await apply('Wendy Widget', 'embed')
    // Saving the same choice again must not skip the ones waiting.
    await emails.saveNotificationSetting(orgA, bob, 'daily')

    await Promise.all([emails.sendDailyEmails(), emails.sendDailyEmails()])
    expect(queued()).toMatchObject([
      { to: 'bob@x.com', subject: '3 new applications at Acme' },
    ])
    expect(queued()[0]!.text).toContain('Grace Hopper, Cook\nAlan Turing, Cook')
    expect(queued()[0]!.text).toContain('Wendy Widget, Cook')
    expect(queued()[0]!.text).not.toMatch(/Early|Added/)
    // The record outlives the candidates, so it must not name them.
    const [record] = await getDb().select().from(emailMessage)
    expect(record!.body).toBe('3 new applications')

    await emails.sendDailyEmails()
    expect(queue).toHaveBeenCalledTimes(1)
  })

  it('goes out early when someone wants to hear at once', async () => {
    await emails.saveNotificationSetting(orgA, bob, 'daily')
    await apply('Grace Hopper')
    await emails.saveNotificationSetting(orgA, bob, 'immediate')
    expect(queued()).toMatchObject([{ subject: '1 new application at Acme' }])
    expect(await emails.findNotificationSetting(orgA, bob)).toBe('immediate')
  })
})

describe('mentions', () => {
  it('email each teammate once, and nobody outside the team', async () => {
    const id = await apply('Grace')
    await feedback.addNote(
      asOwner(orgA, ada),
      id,
      'Hi @Bob and @Ada Boss and @Spy',
    )
    expect(queued()).toMatchObject([
      {
        to: 'bob@x.com',
        subject: 'Ada Boss mentioned you in a note about Grace',
      },
    ])
    const noteId = (await find(id)).notes[0]!.id
    await feedback.updateNote(asOwner(orgA, ada), noteId, 'Hello @Bob Ray')
    expect(queue).toHaveBeenCalledTimes(1)
    // Emails to the team are not on the timeline.
    expect((await find(id)).emails).toEqual([])
  })

  describe('that wait when the note becomes private', () => {
    const text = 'Hi @Eve and @Dan'
    let id: string
    let cem: Viewer
    let eve: string

    beforeEach(async () => {
      const join = async (name: string, role: JobRole) => {
        const userId = await createUser(name, orgA)
        await getDb()
          .update(member)
          .set({ role: 'member' })
          .where(eq(member.userId, userId))
        await addToTeam(asOwner(orgA, ada), jobId, userId, 'full_access')
        await changeTeamRole(asOwner(orgA, ada), jobId, userId, role)
        return userId
      }
      const userId = await join('Cem', 'can_review')
      cem = { orgId: orgA, userId, role: 'member' }
      eve = await join('Eve', 'full_access')
      await join('Dan', 'lead')
      id = await apply('Grace')
      queue.mockClear()
    })

    /** Adds a shared note by Cem. Returns how to change it. */
    const write = async (body = text) => {
      await feedback.addNote(cem, id, body)
      const { notes } = await find(id)
      const noteId = notes.find((row) => row.body === body)!.id
      return (to: string, isPrivate: boolean) =>
        feedback.updateNote(cem, noteId, to, isPrivate)
    }
    /** Tries to send all that was queued so far. Returns who got one. */
    const deliverAll = async () => {
      const waiting = queued()
      queue.mockClear()
      driver.send.mockClear()
      for (const message of waiting) await deliver('1', message, false)
      return (driver.send.mock.calls as unknown as [EmailMessage][])
        .map(([message]) => message.to)
        .sort()
    }

    it('go only to who can still read it, and to the others once shared', async () => {
      const save = await write()
      expect(queued()).toHaveLength(2)
      await save(text, true)
      expect(await deliverAll()).toEqual(['dan@x.com'])
      await save(`${text}!`, true)
      expect(await deliverAll()).toEqual([])
      await save(text, false)
      expect(await deliverAll()).toEqual(['eve@x.com'])
      // Nobody gets a second one for the same mention.
      await save(text, true)
      await save(text, false)
      expect(await deliverAll()).toEqual([])
    })

    it('go to someone who became the lead before it was shared again', async () => {
      const save = await write('Hi @Eve')
      await save('Hi @Eve', true)
      expect(await deliverAll()).toEqual([])
      await changeTeamRole(asOwner(orgA, ada), jobId, eve, 'lead')
      await save('Hi @Eve', false)
      expect(await deliverAll()).toEqual(['eve@x.com'])
      await save('Hi @Eve!', false)
      expect(await deliverAll()).toEqual([])
    })

    it('are not tried again after a failure', async () => {
      const save = await write('Hi @Eve')
      const [message] = queued()
      driver.send.mockRejectedValueOnce(new Error('refused'))
      await expect(deliver('1', message!, false)).rejects.toThrow()
      await save('Hi @Eve', true)
      expect(await deliverAll()).toEqual([])
    })

    it('are stopped with an earlier text too, also without a mention', async () => {
      const save = await write('Old words @Eve')
      await save('New words', false)
      await save('New words', true)
      expect(await deliverAll()).toEqual([])
    })

    it('count as sent when they were being sent at that moment', async () => {
      const save = await write('Hi @Eve')
      const [message] = queued()
      driver.send.mockImplementationOnce(() => save('Hi @Eve', true))
      await deliver('1', message!, false)
      queue.mockClear()
      await save('Hi @Eve', false)
      expect(queued()).toEqual([])
    })

    it('are left alone when they are about another note', async () => {
      const save = await write('Same @Eve')
      const [first] = queued()
      await feedback.addNote(cem, id, 'Same @Eve')
      const [, second] = queued()
      await save('Same @Eve', true)
      await deliver('1', first!, false)
      await deliver('2', second!, false)
      expect(driver.send).toHaveBeenCalledTimes(1)
      expect(driver.send).toHaveBeenCalledWith(expect.anything(), '2')
    })
  })
})

describe('interview invitations', () => {
  const input = {
    date: '2099-01-05',
    time: '14:00',
    timeZone: 'Asia/Kolkata',
    durationMinutes: 45,
    locationOrLink: 'https://meet.example/x',
    notes: 'Ask about the gap',
    sendEmail: true,
  }
  const parse = (message: EmailMessage) => {
    const calendar = new ICAL.Component(ICAL.parse(message.calendar!.content))
    const event = calendar.getFirstSubcomponent('vevent')!
    return {
      method: calendar.getFirstPropertyValue('method'),
      uid: event.getFirstPropertyValue('uid'),
      sequence: event.getFirstPropertyValue('sequence'),
      start: String(event.getFirstPropertyValue('dtstart')),
    }
  }

  it('follow the interview until it is canceled', async () => {
    const id = await apply('Grace Hopper')
    const save = (interviewId?: string, changes = {}) =>
      feedback.saveInterview(asOwner(orgA, ada), id, interviewId, {
        ...input,
        interviewerIds: [ada, bob],
        ...changes,
      })
    await save()
    const first = queued()
    expect(first.map((message) => message.to)).toEqual([
      'grace@example.com',
      'ada@x.com',
      'bob@x.com',
    ])
    const { uid } = parse(first[0]!)
    for (const message of first) {
      expect(parse(message)).toEqual({
        method: 'REQUEST',
        uid,
        sequence: 0,
        start: '2099-01-05T08:30:00Z',
      })
      expect(message.text).toContain('5 January 2099')
      expect(message.text).toContain('14:00 (Asia/Kolkata)')
    }
    // The notes are for the team.
    expect(JSON.stringify(first[0])).not.toContain('gap')
    expect(first[1]!.text).toContain('gap')

    const [{ id: interviewId, invited } = { id: '', invited: false }] =
      await feedback.listInterviews(asOwner(orgA), id)
    expect(invited).toBe(true)
    queue.mockClear()
    await save(interviewId, { time: '15:00', interviewerIds: [ada] })
    expect(
      queued().map((message) => [
        message.to,
        parse(message).method,
        message.subject,
      ]),
    ).toEqual([
      ['grace@example.com', 'REQUEST', 'Changed: Your interview for Cook'],
      ['ada@x.com', 'REQUEST', 'Changed: Interview with Grace Hopper for Cook'],
      ['bob@x.com', 'CANCEL', 'Canceled: Interview with Grace Hopper for Cook'],
    ])
    expect(parse(queued()[0]!)).toMatchObject({ uid, sequence: 1 })

    queue.mockClear()
    await feedback.closeInterview(
      asOwner(orgA, ada),
      id,
      interviewId,
      'canceled',
    )
    expect(
      queued().map((message) => [message.to, parse(message).sequence]),
    ).toEqual([
      ['grace@example.com', 2],
      ['ada@x.com', 2],
    ])
    expect(parse(queued()[0]!).method).toBe('CANCEL')

    // The invitations were still waiting. They must not arrive after this.
    for (const message of first) await deliver('1', message, false)
    expect(driver.send).not.toHaveBeenCalled()
    expect((await find(id)).emails.map((email) => email.status)).toEqual([
      'queued',
      'replaced',
      'replaced',
    ])
  })

  it('greet a new interviewer without "Changed"', async () => {
    const id = await apply('Grace')
    const save = (interviewId: string | undefined, interviewerIds: string[]) =>
      feedback.saveInterview(asOwner(orgA, ada), id, interviewId, {
        ...input,
        interviewerIds,
      })
    await save(undefined, [ada])
    const [row] = await feedback.listInterviews(asOwner(orgA), id)
    queue.mockClear()
    await save(row!.id, [ada, bob])
    expect(queued().slice(1)).toMatchObject([
      { to: 'ada@x.com', subject: 'Changed: Interview with Grace for Cook' },
      { to: 'bob@x.com', subject: 'Interview with Grace for Cook' },
    ])
  })

  it('are not sent unless asked, also not when canceling', async () => {
    const id = await apply('Grace')
    await feedback.saveInterview(asOwner(orgA, ada), id, undefined, {
      ...input,
      sendEmail: false,
      interviewerIds: [ada],
    })
    const [row] = await feedback.listInterviews(asOwner(orgA), id)
    await feedback.closeInterview(asOwner(orgA, ada), id, row!.id, 'canceled')
    expect(queue).not.toHaveBeenCalled()
  })

  it('are not sent to people who left the team', async () => {
    const id = await apply('Grace')
    await feedback.saveInterview(asOwner(orgA, ada), id, undefined, {
      ...input,
      interviewerIds: [ada, bob],
    })
    const [row] = await feedback.listInterviews(asOwner(orgA), id)
    await getDb().delete(member).where(eq(member.userId, bob))
    queue.mockClear()
    await feedback.closeInterview(asOwner(orgA, ada), id, row!.id, 'canceled')
    expect(queued().map((message) => message.to)).toEqual([
      'grace@example.com',
      'ada@x.com',
    ])
  })
})
