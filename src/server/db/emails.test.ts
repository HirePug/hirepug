import { eq, inArray, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import ICAL from 'ical.js'
import { PgBoss } from 'pg-boss'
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
import { senderRefused } from '#/lib/email-templates.ts'
import type { AutomaticEmail } from '#/lib/email-templates.ts'
import type { JobRole } from '#/lib/jobs.ts'
import { receiveApplication } from '#/server/applications.ts'
import * as applications from '#/server/db/applications.ts'
import type { NewApplication } from '#/server/db/applications.ts'
import { findEmailsLeft } from '#/server/db/billing.ts'
import { getDb } from '#/server/db/client.ts'
import * as emails from '#/server/db/emails.ts'
import * as feedback from '#/server/db/feedback.ts'
import { markNotDelivered } from '#/server/db/inbound.ts'
import {
  addToTeam,
  changeTeamRole,
  removeFromTeam,
  removeMember,
} from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import {
  activity,
  applicationTable as application,
  candidateTable as candidate,
  emailCount,
  emailMessage,
  interview,
  job as jobTable,
  member,
  notification,
  organization,
  subscription,
  user,
} from '#/server/db/schema.ts'
import { listSources } from '#/server/db/sources.ts'
import type { EmailMessage } from '#/server/drivers/email/index.ts'
import { getEnv } from '#/server/env.ts'
import {
  GIVEN_UP_QUEUE,
  SCHEDULED_QUEUE,
  createEmailQueue,
  deliver,
  queueEmail,
  registerEmailWorker,
} from '#/server/jobs/email.ts'
import { registerScheduledEmails } from '#/server/jobs/scheduled-emails.ts'
import { logError } from '#/server/log-error.ts'
import { runtime } from '#/server/runtime.ts'
import { deleteForGood } from '../../../test/deletion.ts'
import { asOwner } from '../../../test/viewer.ts'

const driver = vi.hoisted(() => ({
  send: vi.fn(async (): Promise<string | undefined> => undefined),
}))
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
      email: `${fullName.split(/\s/)[0]!.toLowerCase()}@example.com`,
      phone: null,
      linkedinUrl: null,
      coverLetter: null,
      source,
      consentGivenAt: new Date(),
      resume: null,
      answers: [],
    })
    .then(({ id }) => id)
/** What happens when a visitor applies, with the emails. */
const receive = (fullName: string, id = jobId) =>
  receiveApplication(
    { id: orgA, name: 'Acme', slug: 'acme' },
    { id, title: 'Cook', slug: null },
    {
      fullName,
      email: `${fullName.split(/\s/)[0]!.toLowerCase()}@example.com`,
      phone: null,
      linkedinUrl: null,
      coverLetter: null,
      source: 'careers_page',
      consentGivenAt: new Date(),
      resume: null,
      answers: [],
    },
  )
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

describe('sending as a teammate', () => {
  const text = { subject: 'x', body: 'Hi [first name]' }
  const sign = (userId: string, signature: string) =>
    emails.saveSignature(userId, signature)
  afterEach(() => {
    getEnv().INBOUND_DOMAIN = undefined
  })

  it.each([undefined, 'reply.example.com'])(
    'carries their name and signature, with the domain %s',
    async (domain) => {
      getEnv().INBOUND_DOMAIN = domain
      await addToTeam(asOwner(orgA, ada), jobId, bob, 'can_hire')
      await sign(ada, 'Ada, 555')
      await sign(bob, 'Bob <b>\n[first name] https://x.com')
      const id = await apply('Grace')
      await emails.sendCandidateEmail(asOwner(orgA, ada), id, text, bob)
      await emails.sendCandidateEmail(asOwner(orgA, ada), id, text, ada)
      await sign(bob, '')
      await emails.sendCandidateEmail(asOwner(orgA, ada), id, text, bob)

      const [asBob, asAda, unsigned] = queued()
      expect([asBob!.fromName, asAda!.fromName]).toEqual([
        'Bob Ray',
        'Ada Boss',
      ])
      if (domain) expect(asBob!.replyTo).toContain(domain)
      else expect(asBob!.replyTo).toBe('bob@x.com')
      const signed = 'Hi Grace\n\nBob <b>\n[first name] https://x.com'
      expect(asBob!.text).toContain(`${signed}\n\nSent by the hiring team`)
      expect(asBob!.html).toContain(
        'Hi Grace<br>\n<br>\nBob &lt;b&gt;<br>\n[first name] https://x.com</p>',
      )
      expect(asAda!.text).toContain('Hi Grace\n\nAda, 555\n\nSent by')
      expect(unsigned!.text).toContain('Hi Grace\n\nSent by')
      // Those that were sent stay as they were.
      expect((await find(id)).emails).toMatchObject([
        { sender: 'Ada Boss', sendAs: 'Bob Ray', body: 'Hi Grace' },
        { sender: 'Ada Boss', sendAs: null, body: 'Hi Grace\n\nAda, 555' },
        { sender: 'Ada Boss', sendAs: 'Bob Ray', body: signed },
      ])
    },
  )

  it('signs rejections, but nothing that HirePug writes', async () => {
    await sign(ada, 'Ada, 555')
    await receive('Alan')
    const ids = [await apply('Grace'), await apply('Mary')]
    await feedback.saveInterview(asOwner(orgA, ada), ids[0]!, undefined, {
      date: '2099-01-05',
      time: '14:00',
      timeZone: 'UTC',
      durationMinutes: 45,
      locationType: 'video' as const,
      locationOrLink: '',
      instructions: '',
      includeCandidate: true,
      notes: '',
      interviewerIds: [bob],
      sendEmail: true,
    })
    await emails.sendTemplateTest(orgA, 'ada@x.com', text)
    expect(queued().length).toBeGreaterThan(3)
    for (const message of queued())
      expect(message.text).not.toContain('Ada, 555')
    expect(
      queued().find(({ to }) => to === 'grace@example.com')!.fromName,
    ).toBe('Ada Boss')

    queue.mockClear()
    await applications.changeApplications(asOwner(orgA, ada), ids, {
      action: 'reject',
      email: text,
    })
    expect(queued()).toHaveLength(2)
    for (const message of queued()) {
      expect(message.text).toContain('\n\nAda, 555\n\n')
      expect(message.fromName).toBe('Ada Boss')
    }
  })

  it('keeps a signature with its own person', async () => {
    await sign(ada, 'Ada, 555')
    expect(await emails.findSignature(ada)).toBe('Ada, 555')
    expect(await emails.findSignature(bob)).toBe('')
  })
})

describe('the confirmation email of a job', () => {
  const text = { name: 'Own', subject: 'Thanks', body: 'Dear [full name]' }
  const choose = (templateId: string | null, viewer = asOwner(orgA, ada)) =>
    jobs.updateFormSettings(viewer, jobId, {
      confirmationTemplateId: templateId,
    })
  const add = async (orgId: string, changes: Partial<typeof text> = {}) => {
    const input = { ...text, ...changes }
    await emails.listTemplates(orgId)
    await emails.saveTemplate(orgId, undefined, input)
    return (await emails.listTemplates(orgId)).find(
      ({ name }) => name === input.name,
    )!.id
  }

  it('goes to whoever applies there, also when no emails are left, but not on trial', async () => {
    const env = getEnv()
    Object.assign(env, { BILLING_ENABLED: true, EMAIL_DAILY_CAP_PAID: 0 })
    onTestFinished(() => {
      Object.assign(env, { BILLING_ENABLED: false, EMAIL_DAILY_CAP_PAID: 500 })
    })
    await choose(await add(orgA))
    await receive('Tim Trial')
    expect(queued().map(({ to }) => to)).toEqual(['ada@x.com'])
    expect(
      await getDb().$count(emailMessage, eq(emailMessage.toCandidate, true)),
    ).toBe(0)
    await getDb().update(subscription).set({ status: 'active' })
    const other = await jobs.createJob(asOwner(orgA, ada), {
      ...newJob,
      title: 'Baker',
    })
    await receive('Grace Hopper')
    await receive('Grace Hopper', other)
    const [own, standard] = queued().filter(
      ({ to }) => to === 'grace@example.com',
    )
    expect(own!.subject).toBe('Thanks')
    expect(own!.text).toMatch(
      /^Dear Grace Hopper\n\nView the job: \S+\n\nIf you did not apply/,
    )
    expect(standard!.subject).toBe('We got your application for Baker')
    expect(await getDb().select().from(emailCount)).toEqual([])
  })

  describe('for a visitor who typed a link as their name', () => {
    const typed = 'Prize\nClaim your 500 EUR: https://evil.example/pay'
    const withName = { subject: 'Hi [full name]!', body: 'Dear [full name],' }
    const toCandidate = () =>
      queued().filter(({ to }) => to === 'prize@example.com')

    it.each(['own', 'standard'])('has no link in the %s one', async (which) => {
      if (which === 'own') {
        await choose(await add(orgA, withName))
      } else {
        const { id, name } = (await emails.listTemplates(orgA)).find(
          ({ kind }) => kind === 'application_received',
        )!
        await emails.saveTemplate(orgA, id, { name, ...withName })
      }
      await receive(typed)
      const [sent, ...others] = toCandidate()
      expect(others).toEqual([])
      expect(sent!.subject).toBe('Hi Prize!')
      expect(sent!.text).toMatch(/^Dear Prize,\n/)
      expect(sent!.html).toContain('Dear Prize,')
      for (const part of [sent!.subject, sent!.text, sent!.html]) {
        expect(part).not.toContain('evil.example')
        expect(part).not.toContain('Claim')
      }

      // The team sees what was typed.
      const [saved] = await getDb().select().from(candidate)
      expect(saved!.fullName).toBe(typed)
      expect(queued().find(({ to }) => to === 'ada@x.com')!.text).toContain(
        `${typed} applied for Cook.`,
      )
    })

    it('leaves the name whole in what the team sends', async () => {
      const invitation = (await emails.listTemplates(orgA)).find(
        ({ kind }) => kind === 'interview',
      )!
      await emails.saveTemplate(orgA, invitation.id, {
        name: invitation.name,
        ...withName,
      })
      const id = await apply(typed)
      const viewer = asOwner(orgA, ada)
      await emails.sendCandidateEmail(viewer, id, withName)
      await emails.sendCandidateEmail(
        viewer,
        id,
        withName,
        undefined,
        new Date(Date.now() + 86_400_000),
      )
      await feedback.saveInterview(viewer, id, undefined, {
        date: '2099-01-05',
        time: '14:00',
        timeZone: 'UTC',
        durationMinutes: 45,
        locationType: 'video' as const,
        locationOrLink: '',
        instructions: '',
        includeCandidate: true,
        notes: '',
        interviewerIds: [bob],
        sendEmail: true,
      })
      const { emails: before } = await find(id)
      const scheduled = before.find(({ status }) => status === 'scheduled')!
      expect(scheduled.body).toContain(`Dear ${typed},`)
      // Before the rejection, which would cancel it.
      await emails.sendScheduledNow(viewer, id, scheduled.id)
      await applications.changeApplications(viewer, [id], {
        action: 'reject',
        email: withName,
      })
      expect(toCandidate()).toHaveLength(4)
      for (const { subject, text: body } of toCandidate()) {
        expect(subject).toBe(`Hi ${typed.replace('\n', ' ')}!`)
        expect(body).toContain(`Dear ${typed},`)
      }
    })
  })

  it('is a template of the company with a subject and a message', async () => {
    const list = await emails.listTemplates(orgA)
    for (const id of [
      ...list.filter(({ kind }) => kind !== 'custom').map((row) => row.id),
      await add(orgB),
      await add(orgA, { name: 'No subject', subject: '' }),
      await add(orgA, { name: 'No message', body: ' ' }),
      crypto.randomUUID(),
    ]) {
      await expect(choose(id)).rejects.toThrow('cannot be used any more')
    }
    const [row] = await getDb().select().from(jobTable)
    expect(row!.confirmationTemplateId).toBeNull()
  })

  it('cannot be deleted or emptied while a job uses it', async () => {
    const id = await add(orgA)
    await choose(id)
    await expect(emails.deleteTemplate(orgA, id)).rejects.toThrow(
      'Cook uses this as its confirmation email. Choose another one there first.',
    )
    for (const field of ['subject', 'body']) {
      await expect(
        emails.saveTemplate(orgA, id, { ...text, [field]: '' }),
      ).rejects.toThrow('It needs a subject and a message.')
    }
    await emails.saveTemplate(orgA, id, { ...text, subject: 'New' })
    // Of every status.
    await jobs.changeJobStatus(asOwner(orgA, ada), jobId, 'archive')
    await jobs.duplicateJob(asOwner(orgA, ada), jobId)
    await expect(emails.deleteTemplate(orgA, id)).rejects.toThrow(
      '2 jobs use this as their confirmation email. Choose another one there first.',
    )
    await getDb().update(jobTable).set({ confirmationTemplateId: null })
    await emails.deleteTemplate(orgA, id)
  })

  it('is never one that is deleted at the same moment', async () => {
    const id = await add(orgA)
    const results = await Promise.allSettled([
      choose(id),
      emails.deleteTemplate(orgA, id),
    ])
    expect(results.map(({ status }) => status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ])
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

  it('keeps the code of an error without a message', async () => {
    const { job } = await record()
    driver.send.mockRejectedValueOnce(
      Object.assign(new AggregateError([], ''), { code: 'ECONNREFUSED' }),
    )
    await expect(deliver('1', job, true)).rejects.toThrow()
    expect(await getDb().select().from(emailMessage)).toMatchObject([
      { status: 'failed', error: 'ECONNREFUSED' },
    ])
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

  it('does not replace that it did not arrive, which can be known earlier', async () => {
    const { job, status } = await record()
    driver.send.mockImplementationOnce(async () => {
      await markNotDelivered(job.recordId)
      return '<real@ses.example>'
    })
    await deliver('1', job, false)
    expect(await status()).toBe('failed')
    expect(await getDb().select().from(emailMessage)).toMatchObject([
      { messageId: '<real@ses.example>', error: null },
    ])
  })
})

/** A real queue instead of the one that only remembers. */
async function startQueue() {
  const boss = new PgBoss(process.env.DATABASE_URL!)
  await boss.start()
  await createEmailQueue(boss)
  await boss.deleteAllJobs('email')
  await boss.deleteAllJobs(SCHEDULED_QUEUE)
  await boss.deleteAllJobs(GIVEN_UP_QUEUE)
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
    await emails.saveNotificationSettings(orgA, bob, {
      applicationEmails: 'daily',
    })
    await apply('Grace Hopper')
    await apply('Alan Turing')
    await apply('Added Byhand', {})
    const all = await listSources(orgA)
    const event = all.find((row) => row.name === 'Event')
    await apply('Eve Added', event)
    await apply('Wendy Widget', 'embed')
    // Saving the same choice again, or another one, must not skip the ones waiting.
    await emails.saveNotificationSettings(orgA, bob, {
      applicationEmails: 'daily',
    })
    await emails.saveNotificationSettings(orgA, bob, {
      applicationsInApp: false,
    })

    await Promise.all([emails.sendDailyEmails(), emails.sendDailyEmails()])
    expect(queued()).toMatchObject([
      { to: 'bob@x.com', subject: '3 new applications at Acme' },
    ])
    expect(queued()[0]!.text).toContain('Grace Hopper, Cook\nAlan Turing, Cook')
    expect(queued()[0]!.text).toContain('Wendy Widget, Cook')
    expect(queued()[0]!.text).not.toMatch(/Early|Added/)
    expect(queued()[0]!.text).toContain(
      `/dashboard/candidates?organization=${orgA}`,
    )
    // The record outlives the candidates, so it must not name them.
    const [record] = await getDb().select().from(emailMessage)
    expect(record!.body).toBe('3 new applications')

    await emails.sendDailyEmails()
    expect(queue).toHaveBeenCalledTimes(1)
  })

  it('goes out early when someone wants to hear at once', async () => {
    await emails.saveNotificationSettings(orgA, bob, {
      applicationEmails: 'daily',
    })
    await apply('Grace Hopper')
    await emails.saveNotificationSettings(orgA, bob, {
      applicationEmails: 'immediate',
    })
    expect(queued()).toMatchObject([{ subject: '1 new application at Acme' }])
    expect(await emails.findNotificationSettings(orgA, bob)).toMatchObject({
      applicationEmails: 'immediate',
    })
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

    it('are not sent again to who has turned these off, also not later', async () => {
      const save = await write()
      await save(text, true)
      queue.mockClear()
      await emails.saveNotificationSettings(orgA, eve, { mentionEmails: false })
      await save(text, false)
      expect(queued()).toEqual([])
      await emails.saveNotificationSettings(orgA, eve, { mentionEmails: true })
      await save(`${text}!`, false)
      await save(text, true)
      await save(text, false)
      expect(queued()).toEqual([])
    })

    it('bring back nothing in HirePug that was turned off', async () => {
      const mentions = () =>
        getDb().$count(notification, eq(notification.userId, eve))
      await emails.saveNotificationSettings(orgA, eve, { mentionsInApp: false })
      const save = await write()
      await emails.saveNotificationSettings(orgA, eve, { mentionsInApp: true })
      await save(text, true)
      queue.mockClear()
      await save(text, false)
      expect(queued()).toMatchObject([{ to: 'eve@x.com' }])
      expect(await mentions()).toBe(0)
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
      driver.send.mockImplementationOnce(async () => {
        await save('Hi @Eve', true)
        return undefined
      })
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
    locationType: 'video' as const,
    locationOrLink: 'https://meet.example/x',
    instructions: '',
    includeCandidate: true,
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

  it('say how to meet and what to bring, but no notes to the candidate', async () => {
    const id = await apply('Grace')
    await feedback.saveInterview(asOwner(orgA, ada), id, undefined, {
      ...input,
      locationType: 'phone',
      locationOrLink: '+1 555 0100',
      instructions: 'Have your portfolio ready.',
      interviewerIds: [ada],
    })
    const [toCandidate, toTeam] = queued()
    const description = (message: EmailMessage) =>
      new ICAL.Component(ICAL.parse(message.calendar!.content))
        .getFirstSubcomponent('vevent')!
        .getFirstPropertyValue('description')
    const read = 'Where: Phone call: +1 555 0100\n\nHave your portfolio ready.'
    expect(toCandidate!.text).toContain(read)
    expect(toTeam!.text).toContain(`${read}\n\nAsk about the gap`)
    expect(description(toCandidate!)).toBe('Have your portfolio ready.')
    expect(description(toTeam!)).toMatch(
      /^http\S+\n\nHave your portfolio ready\.\n\nAsk about the gap$/,
    )
    expect(JSON.stringify(toCandidate)).not.toContain('gap')

    const [row] = await feedback.listInterviews(asOwner(orgA), id)
    queue.mockClear()
    await feedback.closeInterview(asOwner(orgA, ada), id, row!.id, 'canceled')
    expect(queued()).toHaveLength(2)
    expect(JSON.stringify(queued())).not.toContain('portfolio')
  })

  it('leave the candidate out of what is only for the team', async () => {
    const id = await apply('Grace')
    const save = (changes = {}, interviewId?: string) =>
      feedback.saveInterview(asOwner(orgA, ada), id, interviewId, {
        ...input,
        includeCandidate: false,
        interviewerIds: [ada],
        ...changes,
      })
    const sent = async (change: Promise<unknown>) => {
      queue.mockClear()
      await change
      return queued().map(({ to, subject }) => [to, subject])
    }
    const first = ['ada@x.com', 'Interview with Grace for Cook']
    const changed = ['ada@x.com', 'Changed: Interview with Grace for Cook']
    const canceled = ['ada@x.com', 'Canceled: Interview with Grace for Cook']
    expect(await sent(save())).toEqual([first])
    const [debrief] = await feedback.listInterviews(asOwner(orgA), id)
    expect(debrief).toMatchObject({ invited: true, candidateInvited: false })
    const change = (changes = {}) => save(changes, debrief!.id)
    expect(await sent(change({ time: '15:00' }))).toEqual([changed])

    // Part of it by now, but nobody told them.
    await change({ includeCandidate: true, sendEmail: false })
    await change({ sendEmail: false })
    expect(await sent(change({ includeCandidate: true }))).toEqual([
      ['grace@example.com', 'Your interview for Cook'],
      changed,
    ])
    expect(
      (await feedback.listInterviews(asOwner(orgA), id))[0]!.candidateInvited,
    ).toBe(true)
    await expect(change()).rejects.toThrow(
      'The candidate already has an invitation.',
    )

    await save({ time: '16:00' })
    const other = (await feedback.listInterviews(asOwner(orgA), id)).find(
      (row) => row.id !== debrief!.id,
    )!
    // The candidate never got an invitation that this would take back.
    await save({ includeCandidate: true, sendEmail: false }, other.id)
    expect(
      await sent(
        feedback.closeInterview(asOwner(orgA, ada), id, other.id, 'canceled'),
      ),
    ).toEqual([canceled])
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

describe('an interview for someone who is just being deleted', () => {
  const save = (id: string, sendEmail: boolean, interviewId?: string) =>
    feedback.saveInterview(asOwner(orgA, ada), id, interviewId, {
      date: '2099-01-05',
      time: '14:00',
      timeZone: 'Asia/Kolkata',
      durationMinutes: 45,
      locationType: 'video' as const,
      locationOrLink: '',
      instructions: '',
      includeCandidate: true,
      notes: '',
      interviewerIds: [bob],
      sendEmail,
    })

  /** The change waits for the deletion, and leaves nothing behind. */
  async function expectRefused(id: string, change: () => Promise<unknown>) {
    let changing: Promise<unknown> | undefined
    await getDb().transaction(async (tx) => {
      await tx.delete(application).where(eq(application.id, id))
      changing = change().catch((error: unknown) => error)
      await vi.waitFor(async () => {
        const { rows } = await getDb().execute(
          sql`select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
        )
        expect(rows).toHaveLength(1)
      })
    })
    expect(await changing).toEqual(
      new Error('This application does not exist.'),
    )
    expect(await getDb().$count(interview)).toBe(0)
    expect(await getDb().$count(emailMessage)).toBe(0)
    expect(queue).not.toHaveBeenCalled()
  }

  it.each([
    ['a new one', false, false],
    ['a new one with an email', false, true],
    ['a changed one', true, false],
    ['a changed one with an email', true, true],
  ])('is not saved: %s', async (_, exists, sendEmail) => {
    const id = await apply('Grace')
    if (exists) await save(id, false)
    const [row] = await feedback.listInterviews(asOwner(orgA), id)
    await expectRefused(id, () => save(id, sendEmail, row?.id))
  })

  it.each([
    ['canceled, with an invitation', 'canceled', true],
    ['canceled, without one', 'canceled', false],
    ['completed', 'completed', false],
  ] as const)('is not closed: %s', async (_, status, invited) => {
    const id = await apply('Grace')
    await save(id, invited)
    const [row] = await feedback.listInterviews(asOwner(orgA), id)
    queue.mockClear()
    await expectRefused(id, () =>
      feedback.closeInterview(asOwner(orgA, ada), id, row!.id, status),
    )
  })
})

describe('answers to HirePug', () => {
  const text = { subject: 'x', body: 'x' }
  const interviewInput = {
    date: '2099-01-05',
    time: '14:00',
    timeZone: 'Asia/Kolkata',
    durationMinutes: 45,
    locationType: 'video' as const,
    locationOrLink: '',
    instructions: '',
    includeCandidate: true,
    notes: '',
    sendEmail: true,
  }
  const send = (id: string) =>
    emails.sendCandidateEmail(asOwner(orgA, ada), id, text)
  const invite = (id: string) =>
    feedback.saveInterview(asOwner(orgA, ada), id, undefined, {
      ...interviewInput,
      interviewerIds: [bob],
    })
  const toCandidates = () =>
    queued().filter(({ to }) => to.endsWith('@example.com'))
  const stored = async (recordId: string) => {
    const [row] = await getDb()
      .select({ messageId: emailMessage.messageId })
      .from(emailMessage)
      .where(eq(emailMessage.id, recordId))
    return row!.messageId
  }

  it('are off by default: the sender gets them, and nothing is stored', async () => {
    await receive('Grace')
    const [found] = await getDb().select().from(application)
    await send(found!.id)
    const [received, written] = toCandidates()
    expect(written!.replyTo).toBe('ada@x.com')
    expect(received!.replyTo).toBeUndefined()
    expect(written!.fromName).toBe('Ada Boss')
    expect(received!.fromName).toBeUndefined()
    for (const message of [received!, written!]) {
      for (const key of ['messageId', 'inReplyTo', 'references']) {
        expect(message).not.toHaveProperty(key)
      }
      await deliver('1', message, false)
      expect(await stored(message.recordId)).toBeNull()
    }
    const [after] = await getDb().select().from(application)
    expect(after!.replyToken).toBeNull()
  })

  describe('with INBOUND_DOMAIN', () => {
    beforeEach(() => {
      getEnv().INBOUND_DOMAIN = 'reply.example.com'
    })
    afterEach(() => {
      getEnv().INBOUND_DOMAIN = undefined
    })

    it('go to an address of the application, also from an email by itself', async () => {
      await receive('Grace')
      const [found] = await getDb().select().from(application)
      await send(found!.id)
      const [received, written] = toCandidates()
      expect(received!.replyTo).toMatch(
        /^reply\+[a-z0-9]{32}@reply\.example\.com$/,
      )
      expect(received!.replyTo).toContain(found!.replyToken)
      expect(received!.fromName).toBeUndefined()
      expect(written).toMatchObject({
        replyTo: received!.replyTo,
        fromName: 'Ada Boss',
      })
      expect(JSON.stringify(written)).not.toContain('ada@x.com')
      expect(JSON.stringify(await find(found!.id))).not.toContain(
        found!.replyToken,
      )
    })

    it('have one address, also when the first emails are sent at once', async () => {
      const id = await apply('Grace')
      await Promise.all([send(id), send(id), invite(id), invite(id)])
      const sent = toCandidates()
      expect(sent).toHaveLength(4)
      expect(new Set(sent.map(({ replyTo }) => replyTo)).size).toBe(1)
      expect(new Set(sent.map(({ messageId }) => messageId)).size).toBe(4)
      // Each of them continues the thread of those before it.
      expect(
        sent.map(({ references = [] }) => references.length).sort(),
      ).toEqual([0, 1, 2, 3])
    })

    it('do not wait for something that is being added to the application', async () => {
      const id = await apply('Grace')
      await getDb().transaction(async (tx) => {
        await tx
          .select({ id: application.id })
          .from(application)
          .where(eq(application.id, id))
          // As Postgres does for a new interview or note.
          .for('key share')
        await send(id)
      })
      expect(toCandidates()).toHaveLength(1)
    })

    it('are not asked for when the application is just being deleted', async () => {
      const id = await apply('Grace')
      let sending: Promise<unknown> | undefined
      await getDb().transaction(async (tx) => {
        await tx.delete(application).where(eq(application.id, id))
        sending = send(id).catch((error: unknown) => error)
        await vi.waitFor(async () => {
          const { rows } = await getDb().execute(
            sql`select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
          )
          expect(rows).toHaveLength(1)
        })
      })
      expect(await sending).toEqual(
        new Error('This application does not exist.'),
      )
      expect(queue).not.toHaveBeenCalled()
      expect(await getDb().select().from(emailMessage)).toEqual([])
    })

    it('have another address for each application, also of one person', async () => {
      const ids = [await apply('Grace'), await apply('Alan')]
      const first = jobId
      jobId = await jobs.createJob(asOwner(orgA, ada), {
        ...newJob,
        title: 'Baker',
      })
      const again = await apply('Grace')
      jobId = first
      await applications.changeApplications(asOwner(orgA, ada), ids, {
        action: 'reject',
        email: text,
      })
      await send(again)
      const sent = toCandidates()
      expect(new Set(sent.map(({ replyTo }) => replyTo)).size).toBe(3)
      expect(sent.flatMap(({ inReplyTo }) => inReplyTo ?? [])).toEqual([])
    })

    it('change nothing for the team', async () => {
      const id = await apply('Grace')
      await invite(id)
      await feedback.addNote(asOwner(orgA, ada), id, 'Hi @Bob')
      const [invited, ...team] = queued()
      expect(invited!.replyTo).toContain('@reply.example.com')
      expect(team.map(({ to }) => to)).toEqual(['bob@x.com', 'bob@x.com'])
      for (const message of team) {
        expect(message.replyTo).toBeUndefined()
        expect(message.fromName).toBeUndefined()
        expect(message.messageId).toBeUndefined()
      }
      for (const { calendar } of [invited!, team[0]!]) {
        expect(calendar!.content).toContain(
          'ORGANIZER;CN="Acme":mailto:hirepug@localhost',
        )
      }
      queue.mockClear()
      await emails.sendTemplateTest(orgA, 'ada@x.com', text)
      expect(Object.keys(queued()[0]!).sort()).toEqual([
        'html',
        'subject',
        'text',
        'to',
      ])
    })

    it('are part of one thread, with the ids that the emails really got', async () => {
      const id = await apply('Grace')
      await send(id)
      const [first] = queued()
      expect(first).not.toHaveProperty('inReplyTo')
      expect(first).not.toHaveProperty('references')
      expect(await stored(first!.recordId)).toBe(first!.messageId)
      driver.send.mockResolvedValueOnce('<real@ses.example>')
      await deliver('1', first!, false)
      expect(await stored(first!.recordId)).toBe('<real@ses.example>')

      await send(id)
      const second = queued()[1]!
      expect(second.inReplyTo).toBe('<real@ses.example>')
      expect(second.references).toEqual(['<real@ses.example>'])
      // Without a reported id, our own stays.
      await deliver('2', second, false)
      expect(await stored(second.recordId)).toBe(second.messageId)

      await send(id)
      const third = queued()[2]!
      expect(third.inReplyTo).toBe(second.messageId)
      expect(third.references).toEqual(['<real@ses.example>', second.messageId])
    })

    it('never name emails that failed or were replaced, and at most ten', async () => {
      const id = await apply('Grace')
      await send(id)
      await send(id)
      for (const [index, status] of (['failed', 'replaced'] as const).entries())
        await getDb()
          .update(emailMessage)
          .set({ status })
          .where(eq(emailMessage.id, queued()[index]!.recordId))
      queue.mockClear()
      for (let count = 0; count < 12; count++) await send(id)
      const sent = queued()
      expect(sent[0]).not.toHaveProperty('references')
      expect(sent[11]!.references).toEqual(
        sent.slice(1, 11).map(({ messageId }) => messageId),
      )
    })

    it('do not change an email that waits for its next attempt', async () => {
      const id = await apply('Grace')
      await send(id)
      const [first] = queued()
      driver.send.mockRejectedValueOnce(new Error('busy'))
      await expect(deliver('1', first!, false)).rejects.toThrow('busy')
      await send(id)
      await deliver('2', queued()[1]!, false)
      await deliver('1', first!, false)
      const calls = driver.send.mock.calls as unknown as [EmailMessage][]
      expect(calls[2]).toEqual(calls[0])
      expect(calls[0]![0].messageId).toBe(await stored(first!.recordId))
    })
  })
})

describe('the daily limit on emails to candidates', () => {
  const env = getEnv()
  const text = { subject: 'x', body: 'x' }
  const usedUp = (limit: number) =>
    `Nothing was sent or saved. Your company has used its ${limit} emails to candidates for today. It can send more after midnight UTC.`

  const turnOn = (trial: number, paid = 500) =>
    Object.assign(env, {
      BILLING_ENABLED: true,
      EMAIL_DAILY_CAP_TRIAL: trial,
      EMAIL_DAILY_CAP_PAID: paid,
    })
  afterEach(() => {
    vi.useRealTimers()
    turnOn(50)
    env.BILLING_ENABLED = false
    env.INBOUND_DOMAIN = undefined
  })

  const send = (id: string) =>
    emails.sendCandidateEmail(asOwner(orgA, ada), id, text)
  const reject = (ids: string[], email?: typeof text) =>
    applications.changeApplications(asOwner(orgA, ada), ids, {
      action: 'reject',
      email,
    })
  const saveInterview = (
    id: string,
    sendEmail: boolean,
    interviewId?: string,
  ) =>
    feedback.saveInterview(asOwner(orgA, ada), id, interviewId, {
      date: '2099-01-05',
      time: '14:00',
      timeZone: 'Asia/Kolkata',
      durationMinutes: 45,
      locationType: 'video' as const,
      locationOrLink: '',
      instructions: '',
      includeCandidate: true,
      notes: '',
      interviewerIds: [bob],
      sendEmail,
    })
  const applyAll = async (n: number) => {
    const ids: string[] = []
    for (let i = 0; i < n; i++) ids.push(await apply(`Person${i}`))
    return ids
  }
  const counted = async () =>
    (await getDb().select().from(emailCount)).map((row) => row.count)
  const left = async () => (await findEmailsLeft(orgA))?.left

  it('refuses the email after the last one, and records nothing of it', async () => {
    turnOn(2)
    const id = await apply('Grace')
    expect(await findEmailsLeft(orgA)).toEqual({ left: 2, limit: 2 })
    await send(id)
    await send(id)
    await expect(send(id)).rejects.toThrow(usedUp(2))
    expect(queue).toHaveBeenCalledTimes(2)
    expect((await find(id)).emails).toHaveLength(2)
    expect(await counted()).toEqual([2])
    expect(await left()).toBe(0)
    expect(await findEmailsLeft(orgB)).toEqual({ left: 2, limit: 2 })
  })

  it('lets the same email go once after it was refused, also twice at once', async () => {
    const [other, id] = await applyAll(2)
    turnOn(1)
    const request = (to: string, requestId: string) =>
      emails.sendCandidateEmail(
        asOwner(orgA, ada),
        to,
        text,
        undefined,
        undefined,
        requestId,
      )
    await request(other!, 'other form')
    await expect(request(id!, 'form 1')).rejects.toThrow(
      'Nothing was sent or saved.',
    )
    turnOn(2)
    await Promise.all([request(id!, 'form 1'), request(id!, 'form 1')])
    await request(id!, 'form 1')
    expect(await counted()).toEqual([2])
    expect(await getDb().$count(emailMessage)).toBe(2)
  })

  it('does not exist with billing off', async () => {
    Object.assign(env, { EMAIL_DAILY_CAP_TRIAL: 1, EMAIL_DAILY_CAP_PAID: 1 })
    const id = await apply('Grace')
    for (let i = 0; i < 100; i++) await send(id)
    expect(queue).toHaveBeenCalledTimes(100)
    expect(await counted()).toEqual([])
    expect(await findEmailsLeft(orgA)).toBeNull()
  })

  it('grows at once with a plan, and Unlimited has none', async () => {
    turnOn(2, 5)
    const id = await apply('Grace')
    await send(id)
    await send(id)
    const choose = (plan: 'starter' | 'unlimited') =>
      getDb().update(subscription).set({ status: 'active', plan })
    await choose('starter')
    expect(await left()).toBe(3)
    for (let i = 0; i < 3; i++) await send(id)
    await expect(send(id)).rejects.toThrow(usedUp(5))
    await choose('unlimited')
    expect(await findEmailsLeft(orgA)).toBeNull()
    await send(id)
    // It still counts, for a smaller plan on the same day.
    await choose('starter')
    expect(await left()).toBe(0)
    expect(await counted()).toEqual([6])
  })

  it.each(['Pacific/Kiritimati', 'Pacific/Pago_Pago'])(
    'starts again at midnight UTC, also for a server in %s',
    async (timeZone) => {
      vi.stubEnv('TZ', timeZone)
      onTestFinished(() => {
        vi.unstubAllEnvs()
      })
      turnOn(1)
      const id = await apply('Grace')
      vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 0, 1, 23, 59) })
      expect(new Date().getTimezoneOffset()).not.toBe(0)
      await send(id)
      await expect(send(id)).rejects.toThrow('has used its 1 email to')
      vi.setSystemTime(Date.UTC(2026, 0, 2))
      expect(await left()).toBe(1)
      await send(id)
      expect(
        await getDb()
          .select({ day: emailCount.day, count: emailCount.count })
          .from(emailCount)
          .orderBy(emailCount.day),
      ).toEqual([
        { day: '2026-01-01', count: 1 },
        { day: '2026-01-02', count: 1 },
      ])
    },
  )

  it('gives the last email to one of two requests at once', async () => {
    turnOn(1)
    const ids = await applyAll(2)
    const results = await Promise.allSettled(ids.map(send))
    expect(results.map((result) => result.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ])
    expect(
      results.find((result) => result.status === 'rejected')?.reason,
    ).toMatchObject({ message: expect.stringContaining('has used its 1') })
    expect(queue).toHaveBeenCalledTimes(1)
  })

  it('does not let emails, interviews and a rejection block each other', async () => {
    turnOn(500)
    env.INBOUND_DOMAIN = 'reply.example.com'
    for (const id of await applyAll(10)) {
      await saveInterview(id, false)
      const [row] = await feedback.listInterviews(asOwner(orgA), id)
      await Promise.all([
        send(id),
        saveInterview(id, true),
        reject([id], text),
        saveInterview(id, true, row!.id),
        send(id),
      ])
    }
    expect(await counted()).toEqual([50])
  }, 30_000)

  it('does not count sample candidates', async () => {
    turnOn(1)
    const id = await apply('Grace')
    await getDb().update(jobTable).set({ isSample: true })
    expect(await reject([id], text)).toEqual({ changed: 1 })
    expect(await counted()).toEqual([])
  })

  it('refuses all of a rejection of too many, and changes nobody', async () => {
    turnOn(3)
    const ids = await applyAll(5)
    const before = await getDb().$count(activity)
    await expect(reject(ids, text)).rejects.toThrow(
      'Nothing was sent or saved. This needs 5 emails to candidates, and your company has 3 left today. It can send more after midnight UTC.',
    )
    for (const id of ids) expect((await find(id)).status).toBe('active')
    expect(await getDb().$count(activity)).toBe(before)
    expect(await left()).toBe(3)
    expect(await reject(ids.slice(0, 2))).toEqual({ changed: 2 })
    expect(await left()).toBe(3)
    expect(await reject(ids.slice(2), text)).toEqual({ changed: 3 })
    expect(await left()).toBe(0)
  })

  it('refuses an invitation, but never a cancellation', async () => {
    turnOn(1)
    const id = await apply('Grace')
    await saveInterview(id, true)
    const [invited] = await feedback.listInterviews(asOwner(orgA), id)
    queue.mockClear()
    await expect(saveInterview(id, true)).rejects.toThrow('has used its 1')
    expect(await getDb().$count(interview)).toBe(1)
    expect(queue).not.toHaveBeenCalled()
    expect(await getDb().$count(emailMessage)).toBe(2)
    await saveInterview(id, false)
    expect(await getDb().$count(interview)).toBe(2)

    await feedback.closeInterview(
      asOwner(orgA, ada),
      id,
      invited!.id,
      'canceled',
    )
    expect(queued().map(({ to }) => to)).toEqual([
      'grace@example.com',
      'bob@x.com',
    ])
    expect(await counted()).toEqual([2])
    expect(await left()).toBe(0)
  })

  it('is not about "application received", or emails to the team', async () => {
    turnOn(50, 1)
    const id = await apply('Grace')
    expect(await left()).toBe(50)
    // On trial, nobody gets "application received".
    await getDb().update(subscription).set({ status: 'active' })
    await send(id)
    expect(await left()).toBe(0)
    queue.mockClear()
    await receive('Alan')
    await feedback.addNote(asOwner(orgA, ada), id, 'Hi @Bob')
    await emails.sendTemplateTest(orgA, 'ada@x.com', text)
    expect(queued().map(({ to }) => to)).toEqual([
      'alan@example.com',
      'ada@x.com',
      'bob@x.com',
      'ada@x.com',
    ])
    expect(await counted()).toEqual([1])
  })

  it('keeps counting what failed, was replaced or was about someone deleted', async () => {
    turnOn(3)
    const id = await apply('Grace')
    await send(id)
    driver.send.mockRejectedValueOnce(new Error('refused'))
    await expect(deliver('1', queued()[0]!, true)).rejects.toThrow()
    await saveInterview(id, true)
    const [row] = await feedback.listInterviews(asOwner(orgA), id)
    await feedback.closeInterview(asOwner(orgA, ada), id, row!.id, 'canceled')
    expect((await find(id)).emails.map(({ status }) => status).sort()).toEqual([
      'failed',
      'queued',
      'replaced',
    ])
    const boss = await startQueue()
    await deleteForGood(orgA, ada, (await find(id)).candidate.id)
    await boss.stop()
    expect(await counted()).toEqual([3])
  })

  it('holds for every caller that does not say otherwise', async () => {
    turnOn(1)
    const id = await apply('Grace')
    const call = () =>
      getDb().transaction((tx) =>
        emails.emailCandidates(tx, orgA, [id], text, {}),
      )
    expect(await call()).toEqual({ queued: 1, notSent: [] })
    await expect(call()).rejects.toThrow('has used its 1 email to candidates')
    expect(await counted()).toEqual([1])
  })
})

describe('one email to several candidates', () => {
  const env = getEnv()
  const text = {
    subject: '[first name] and [job title]',
    body: 'Dear [full name], about [job title] at [company]',
  }
  const viewer = () => asOwner(orgA, ada)
  const write = (ids: string[], by = viewer()) =>
    emails.sendBulkEmail(by, ids, text)
  const applyAll = async (...names: string[]) => {
    const ids: string[] = []
    for (const name of names) ids.push(await apply(name))
    return ids
  }
  const limitTo = (trial: number) =>
    Object.assign(env, { BILLING_ENABLED: true, EMAIL_DAILY_CAP_TRIAL: trial })
  const counted = async () =>
    (await getDb().select().from(emailCount)).map((row) => row.count)
  const statuses = async (ids: string[]) => {
    const all = []
    for (const id of ids)
      all.push(
        (await find(id)).emails.map(
          ({ status, unsentReason }) => unsentReason ?? status,
        ),
      )
    return all
  }
  const nothingHappened = async () => {
    expect(queue).not.toHaveBeenCalled()
    expect(await getDb().$count(emailMessage)).toBe(0)
    expect(await counted()).toEqual([])
  }
  afterEach(() => {
    Object.assign(env, {
      BILLING_ENABLED: false,
      EMAIL_DAILY_CAP_TRIAL: 50,
      INBOUND_DOMAIN: undefined,
    })
  })

  it('fills in the details of each, and names nobody else', async () => {
    env.INBOUND_DOMAIN = 'reply.example.com'
    await emails.saveSignature(ada, 'Ada, 555')
    const people = [
      ['Grace Hopper', 'grace@example.com'],
      ['Alan Turing', 'alan@example.com'],
      ['Mary Shelley', 'mary@example.com'],
    ] as const
    const ids = await applyAll(...people.map(([name]) => name))
    expect(await write(ids)).toEqual({ queued: 3, notSent: [] })
    expect(queued()).toHaveLength(3)
    for (const [index, [name, address]] of people.entries()) {
      const message = queued()[index]!
      const first = name.split(' ')[0]!
      expect(message).toMatchObject({
        to: address,
        subject: `${first} and Cook`,
        fromName: 'Ada Boss',
      })
      const body = `Dear ${name}, about Cook at Acme\n\nAda, 555`
      expect(message.text).toContain(body)
      for (const other of people) {
        if (other[0] === name) continue
        for (const part of [other[0].split(' ')[0]!, other[1]])
          expect(JSON.stringify(message)).not.toContain(part)
      }
      const { emails: conversation } = await find(ids[index]!)
      expect(conversation).toMatchObject([
        { sender: 'Ada Boss', sendAs: null, body, status: 'queued' },
      ])
      const [row] = await getDb()
        .select({ token: application.replyToken })
        .from(application)
        .where(eq(application.id, ids[index]!))
      expect(message.replyTo).toBe(`reply+${row!.token}@reply.example.com`)
    }
    expect(new Set(queued().map(({ replyTo }) => replyTo)).size).toBe(3)
  })

  it('goes to the first ones when there are too few emails left', async () => {
    limitTo(3)
    const [e, d, c, b, a] = await applyAll('E', 'D', 'C', 'B', 'A')
    await emails.sendCandidateEmail(viewer(), e!, { subject: 'x', body: 'x' })
    queue.mockClear()
    // Not the order in which they applied.
    const order = [c!, a!, e!, d!, b!]
    expect(await write(order)).toEqual({ queued: 2, notSent: [e, d, b] })
    expect(queued().map(({ to }) => to)).toEqual([
      'c@example.com',
      'a@example.com',
    ])
    expect(await counted()).toEqual([3])
    expect(await statuses([c!, a!, d!, b!])).toEqual([
      ['queued'],
      ['queued'],
      ['daily_limit'],
      ['daily_limit'],
    ])
    expect((await find(d!)).emails).toMatchObject([
      {
        status: 'not_sent',
        sender: 'Ada Boss',
        subject: 'D and Cook',
        body: 'Dear D, about Cook at Acme',
        scheduledFor: null,
      },
    ])
    // A single one is refused, and so is a rejection.
    await expect(emails.sendCandidateEmail(viewer(), d!, text)).rejects.toThrow(
      'has used its 3 emails',
    )
    await expect(
      applications.changeApplications(viewer(), order, {
        action: 'reject',
        email: text,
      }),
    ).rejects.toThrow('Nothing was sent or saved.')
    expect((await find(d!)).status).toBe('active')
    expect((await find(d!)).emails).toHaveLength(1)
  })

  it('is only recorded when no emails are left, also above the limit', async () => {
    limitTo(1)
    const ids = await applyAll('A', 'B')
    await write([ids[0]!])
    await getDb().update(emailCount).set({ count: 2 })
    queue.mockClear()
    expect(await write(ids)).toEqual({ queued: 0, notSent: ids })
    expect(queue).not.toHaveBeenCalled()
    expect(await counted()).toEqual([2])
  })

  it('has no limit on Unlimited and with billing off', async () => {
    const ids = await applyAll('A', 'B')
    env.EMAIL_DAILY_CAP_TRIAL = 1
    expect((await write(ids)).queued).toBe(2)
    limitTo(1)
    await write([ids[0]!])
    await getDb()
      .update(subscription)
      .set({ status: 'active', plan: 'unlimited' })
    expect((await write(ids)).queued).toBe(2)
  })

  it('stays within the limit when two are sent at once', async () => {
    limitTo(5)
    const ids = await applyAll('A', 'B', 'C', 'D')
    const results = await Promise.all([write(ids), write([...ids].reverse())])
    expect(results.map(({ queued: n }) => n).sort()).toEqual([1, 4])
    expect(results.flatMap(({ notSent }) => notSent)).toHaveLength(3)
    expect(queue).toHaveBeenCalledTimes(5)
    expect(await counted()).toEqual([5])
  })

  it.each(['can_review', 'can_create', undefined] as const)(
    'is refused for a member with the role %s on the job of one of them',
    async (role) => {
      limitTo(50)
      const [own] = await applyAll('Grace')
      const first = jobId
      jobId = await jobs.createJob(viewer(), { ...newJob, title: 'Baker' })
      const [other] = await applyAll('Alan')
      await addToTeam(viewer(), first, bob, 'can_hire')
      if (role) await addToTeam(viewer(), jobId, bob, role)
      const asBob = { orgId: orgA, userId: bob, role: 'member' }
      await expect(write([own!, other!], asBob)).rejects.toThrow(
        role === 'can_review'
          ? 'Your role on this job does not allow this.'
          : 'This application does not exist.',
      )
      await nothingHappened()
      expect((await write([own!], asBob)).queued).toBe(1)
    },
  )

  it('is refused for another company, also beside one of its own', async () => {
    limitTo(50)
    const [grace] = await applyAll('Grace')
    await expect(write([grace!], asOwner(orgB, spy))).rejects.toThrow(
      'does not exist',
    )
    const theirJob = await jobs.createJob(asOwner(orgB, spy), newJob)
    const own = await applications.createApplication(orgB, theirJob, {
      fullName: 'Own',
      email: 'own@example.com',
      phone: null,
      linkedinUrl: null,
      coverLetter: null,
      source: 'careers_page',
      consentGivenAt: new Date(),
      resume: null,
      answers: [],
    })
    await expect(write([own.id, grace!], asOwner(orgB, spy))).rejects.toThrow(
      'does not exist',
    )
    await nothingHappened()
  })

  it('leaves out who was deleted, and writes to nobody twice', async () => {
    const [a, b, c] = await applyAll('A', 'B', 'C')
    await getDb().delete(application).where(eq(application.id, b!))
    expect(await write([a!, b!, c!, a!])).toEqual({ queued: 2, notSent: [] })
    expect(queued().map(({ to }) => to)).toEqual([
      'a@example.com',
      'c@example.com',
    ])
    await expect(write([b!])).rejects.toThrow('do not exist any more')
  })

  it('leaves out who is just being deleted', async () => {
    const [a, b] = await applyAll('A', 'B')
    let sending: ReturnType<typeof write> | undefined
    await getDb().transaction(async (tx) => {
      await tx.delete(application).where(eq(application.id, b!))
      sending = write([b!, a!])
      await vi.waitFor(async () => {
        const { rows } = await getDb().execute(
          sql`select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
        )
        expect(rows).toHaveLength(1)
      })
    })
    expect(await sending).toEqual({ queued: 1, notSent: [] })
    expect(queued().map(({ to }) => to)).toEqual(['a@example.com'])
  })

  describe('that is requested again', () => {
    const again = (
      ids: string[],
      changes = {},
      by = viewer(),
      key = 'form 1',
    ) => emails.sendBulkEmail(by, ids, { ...text, ...changes }, key)

    it('is saved once, also when both come at once', async () => {
      limitTo(3)
      const ids = await applyAll('A', 'B', 'C', 'D')
      const first = { queued: 3, notSent: [ids[3]] }
      expect(await Promise.all([again(ids), again(ids)])).toEqual([
        first,
        first,
      ])
      // The limit is used up by now.
      expect(await again(ids)).toEqual(first)
      expect(await again([...ids].reverse())).toEqual(first)
      expect(queue).toHaveBeenCalledTimes(3)
      expect(await counted()).toEqual([3])
      expect(await getDb().$count(emailMessage)).toBe(4)
    })

    it('says what came of the first one when it was changed', async () => {
      const ids = await applyAll('A', 'B')
      await again(ids)
      for (const change of [{ subject: 'New' }, { body: 'New' }])
        await expect(again(ids, change)).rejects.toThrow(
          'The first version was already saved: 2 emails queued. Your changes were not sent.',
        )
      expect(queue).toHaveBeenCalledTimes(2)
    })

    it('goes from another form', async () => {
      const ids = await applyAll('A')
      await again(ids)
      await again(ids, {}, viewer(), 'form 2')
      expect(queue).toHaveBeenCalledTimes(2)
    })

    it('goes when the first one was refused', async () => {
      const ids = await applyAll('A')
      const files = [{ id: crypto.randomUUID(), name: 'gone.pdf' }]
      await expect(again(ids, { files })).rejects.toThrow('no longer there')
      expect(await again(ids)).toEqual({ queued: 1, notSent: [] })
      expect(queue).toHaveBeenCalledTimes(1)
    })

    it('is another one for other people, or from someone else', async () => {
      const [a, b] = await applyAll('A', 'B')
      await again([a!])
      await again([a!, b!])
      expect(queue).toHaveBeenCalledTimes(3)
      await getDb()
        .insert(member)
        .values({ organizationId: orgA, userId: bob, role: 'admin' })
        .onConflictDoNothing()
      await again([a!], {}, { ...asOwner(orgA, bob), role: 'admin' })
      expect(queue).toHaveBeenCalledTimes(4)
      // Of another company, also the same person.
      for (const by of [asOwner(orgB, bob), asOwner(orgB, ada)])
        await expect(again([a!], {}, by)).rejects.toThrow(
          'This application does not exist.',
        )
      expect(queue).toHaveBeenCalledTimes(4)
    })
  })

  it('never goes to sample candidates', async () => {
    limitTo(1)
    const ids = await applyAll('A', 'B')
    await getDb().update(jobTable).set({ isSample: true })
    await expect(write(ids)).rejects.toThrow(
      'Sample candidates never get emails.',
    )
    await nothingHappened()
  })
})

describe('scheduled emails', () => {
  const env = getEnv()
  const text = { subject: 'Hi [first name]', body: 'About [job title]' }
  const HOUR = 3_600_000
  const DAY = 24 * HOUR
  const tomorrow = () => new Date(Date.now() + DAY)
  const viewer = () => asOwner(orgA, ada)
  const schedule = async (id: string, at = tomorrow(), sendAs?: string) => {
    const before = (await find(id)).emails.map((row) => row.id)
    await emails.sendCandidateEmail(viewer(), id, text, sendAs, at)
    return (await find(id)).emails.find((row) => !before.includes(row.id))!
  }
  /** The emails that were given to the ordinary queue. */
  const sent = () =>
    queue.mock.calls.flatMap(([name, message]) =>
      name === 'email' ? message : [],
    )
  /** As when its time comes. */
  const isDue = async (emailId: string) => {
    await getDb()
      .update(emailMessage)
      .set({ scheduledFor: sql`now() - interval '1 second'` })
      .where(eq(emailMessage.id, emailId))
    await emails.sendDueEmail(emailId)
  }
  const now = (id: string, emailId: string) =>
    emails.sendScheduledNow(viewer(), id, emailId)
  const cancel = (id: string, emailId: string) =>
    emails.cancelScheduledEmail(viewer(), id, emailId)
  const edit = async (
    id: string,
    emailId: string,
    changes: {
      text?: typeof text
      at?: Date
      sendAs?: string
      by?: Viewer
    } = {},
  ) => {
    const email = (await find(id)).emails.find((row) => row.id === emailId)!
    await emails.editScheduledEmail(
      changes.by ?? viewer(),
      id,
      emailId,
      email.createdAt,
      changes.text ?? text,
      changes.at ?? email.scheduledFor!,
      changes.sendAs,
    )
  }
  const row = async (emailId: string) =>
    (
      await getDb()
        .select()
        .from(emailMessage)
        .where(eq(emailMessage.id, emailId))
    )[0]!
  const reject = (ids: string[], email?: typeof text) =>
    applications.changeApplications(viewer(), ids, { action: 'reject', email })

  afterEach(() => {
    vi.useRealTimers()
    Object.assign(env, {
      BILLING_ENABLED: false,
      EMAIL_DAILY_CAP_TRIAL: 50,
      INBOUND_DOMAIN: undefined,
    })
  })

  it('wait for their time, with the text that goes out', async () => {
    await emails.saveSignature(ada, 'Ada, 555')
    const id = await apply('Grace')
    const at = tomorrow()
    const email = await schedule(id, at)
    expect(email).toMatchObject({
      status: 'scheduled',
      scheduledFor: at,
      subject: 'Hi Grace',
      body: 'About Cook\n\nAda, 555',
      draft: { ...text, from: ada },
    })
    expect(queue.mock.calls).toEqual([
      [
        'scheduled-email',
        // Nothing about the candidate.
        { recordId: email.id },
        expect.objectContaining({ startAfter: at }),
      ],
    ])
    // Too early, as for the job of an earlier time.
    await emails.sendDueEmail(email.id)
    expect(sent()).toEqual([])

    // The text stays, and the address is that of the moment of sending.
    await getDb()
      .update(candidate)
      .set({ fullName: 'Grete', email: 'new@example.com' })
    await emails.saveSignature(ada, 'Changed')
    await Promise.all([isDue(email.id), isDue(email.id)])
    expect(sent()).toMatchObject([
      {
        recordId: email.id,
        to: 'new@example.com',
        subject: 'Hi Grace',
        fromName: 'Ada Boss',
        replyTo: 'ada@x.com',
      },
    ])
    expect(sent()[0]!.text).toBe(
      'About Cook\n\nAda, 555\n\nSent by the hiring team of Acme.',
    )
    expect(await row(email.id)).toMatchObject({
      status: 'queued',
      to: 'new@example.com',
      draft: null,
    })
    await deliver('1', sent()[0]!, false)
    expect((await row(email.id)).status).toBe('sent')
  })

  it('come after all others, in the order in which they go', async () => {
    const id = await apply('Grace')
    const late = await schedule(id, new Date(Date.now() + 3 * DAY))
    const early = await schedule(id, tomorrow())
    await emails.sendCandidateEmail(viewer(), id, text)
    const order = async () => (await find(id)).emails.map((email) => email.id)
    const ordinary = sent()[0]!.recordId
    expect(await order()).toEqual([late.id, early.id, ordinary])
    // It then has the time of the sending.
    await isDue(late.id)
    expect(await order()).toEqual([early.id, late.id, ordinary])
    await cancel(id, early.id)
    expect(await order()).toEqual([early.id, late.id, ordinary])
  })

  it('go out once in their last version, of whoever saved it', async () => {
    await addToTeam(viewer(), jobId, bob, 'can_hire')
    await emails.saveSignature(ada, 'Ada, 555')
    await emails.saveSignature(bob, 'Bob, 777')
    const id = await apply('Grace')
    const email = await schedule(id)
    await getDb().update(candidate).set({ fullName: 'Grete' })
    const at = new Date(Date.now() + HOUR)
    const changes = {
      text: { ...text, body: 'New' },
      at,
      by: asOwner(orgA, bob),
      sendAs: bob,
    }
    await edit(id, email.id, changes)
    // Also when nothing changes.
    await edit(id, email.id, changes)
    expect((await find(id)).emails).toMatchObject([
      {
        id: email.id,
        sender: 'Bob Ray',
        sendAs: null,
        subject: 'Hi Grete',
        body: 'New\n\nBob, 777',
        scheduledFor: at,
      },
    ])
    await isDue(email.id)
    // The jobs of the earlier versions.
    await emails.sendDueEmail(email.id)
    expect(sent()).toHaveLength(1)
    expect(sent()[0]).toMatchObject({
      fromName: 'Bob Ray',
      subject: 'Hi Grete',
    })
  })

  it.each(['edited', 'canceled', 'sent'])(
    'are saved once when they are requested again, also once %s',
    async (what) => {
      const id = await apply('Grace')
      const at = tomorrow()
      const request = (changed = {}, sendAt: Date | undefined = at) =>
        emails.sendCandidateEmail(
          viewer(),
          id,
          { ...text, ...changed },
          undefined,
          sendAt,
          'form 1',
        )
      await Promise.all([request(), request()])
      const [email, ...others] = (await find(id)).emails
      expect(others).toEqual([])
      if (what === 'edited')
        await edit(id, email!.id, { text: { subject: 'Other', body: 'Text' } })
      else if (what === 'canceled') await cancel(id, email!.id)
      else await now(id, email!.id)
      const before = await row(email!.id)
      queue.mockClear()

      await request()
      const changed =
        'The first version was already scheduled. Your changes were not.'
      await expect(request({ body: 'New' })).rejects.toThrow(changed)
      await expect(request({}, new Date(+at + HOUR))).rejects.toThrow(changed)
      // Its time has passed.
      vi.useFakeTimers({ now: +at + HOUR, toFake: ['Date'] })
      await request()
      vi.useRealTimers()
      expect(await getDb().$count(emailMessage)).toBe(1)
      expect(await row(email!.id)).toEqual(before)
      expect(queue).not.toHaveBeenCalled()
    },
  )

  it('are not sent in another name after a lost answer', async () => {
    const id = await apply('Grace')
    const request = (sendAs: string) =>
      emails.sendCandidateEmail(viewer(), id, text, sendAs, undefined, 'form 1')
    await request(ada)
    await request(ada)
    await expect(request(bob)).rejects.toThrow(
      'The first version was already sent. Your changes were not.',
    )
    expect(sent()).toHaveLength(1)
  })

  it('are refused, in words, for a time that cannot be', async () => {
    const id = await apply('Grace')
    const past = new Date(Date.now() - 1000)
    const far = new Date(Date.now() + 367 * DAY)
    const problems = [
      [past, 'Choose a date and time in the future.'],
      [far, 'Choose a date at most a year from now.'],
    ] as const
    for (const [at, message] of problems)
      await expect(schedule(id, at)).rejects.toThrow(message)
    expect(await getDb().$count(emailMessage)).toBe(0)
    const email = await schedule(id)
    const before = await row(email.id)
    for (const [at, message] of problems)
      await expect(edit(id, email.id, { at })).rejects.toThrow(message)
    expect(await row(email.id)).toEqual(before)
  })

  it('do not lose what someone else saved in the meantime', async () => {
    const id = await apply('Grace')
    const email = await schedule(id)
    await edit(id, email.id, { text: { ...text, body: 'Newer' } })
    await expect(
      emails.editScheduledEmail(
        viewer(),
        id,
        email.id,
        email.createdAt,
        text,
        tomorrow(),
      ),
    ).rejects.toThrow('Someone else changed this email')
    expect((await row(email.id)).body).toBe('Newer')
  })

  it('are sent now, once', async () => {
    const id = await apply('Grace')
    const email = await schedule(id)
    const results = await Promise.allSettled([
      now(id, email.id),
      now(id, email.id),
    ])
    expect(results.map(({ status }) => status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ])
    await isDue(email.id)
    expect(sent()).toHaveLength(1)
  })

  it.each([
    ['queued', 'This email has already been sent.'],
    ['sent', 'This email has already been sent.'],
    ['canceled', 'This email was already canceled.'],
    ['not_sent', 'This email is no longer scheduled.'],
  ] as const)('are left alone once they are %s', async (status, message) => {
    const id = await apply('Grace')
    const email = await schedule(id)
    await getDb().update(emailMessage).set({ status })
    const before = await row(email.id)
    for (const change of [edit, now, cancel])
      await expect(change(id, email.id)).rejects.toThrow(message)
    await isDue(email.id)
    expect(sent()).toEqual([])
    expect((await row(email.id)).status).toBe(before.status)
  })

  it('are never sent once they are canceled', async () => {
    const id = await apply('Grace')
    const email = await schedule(id)
    await cancel(id, email.id)
    await isDue(email.id)
    expect(sent()).toEqual([])
    expect(await row(email.id)).toMatchObject({
      status: 'canceled',
      unsentReason: null,
      draft: null,
    })
  })

  it.each([true, false])(
    'are canceled by a rejection, with an email: %s',
    async (withEmail) => {
      const ids = [await apply('Grace'), await apply('Alan')]
      const other = await apply('Mary')
      const waiting = [
        await schedule(ids[0]!),
        await schedule(ids[0]!),
        await schedule(ids[1]!),
      ]
      const kept = await schedule(other)
      await reject(ids, withEmail ? text : undefined)
      expect(sent()).toHaveLength(withEmail ? 2 : 0)
      await applications.changeApplications(viewer(), ids, {
        action: 'restore',
      })
      for (const { id } of waiting) {
        await isDue(id)
        expect(await row(id)).toMatchObject({
          status: 'canceled',
          unsentReason: 'rejected',
        })
      }
      expect(sent()).toHaveLength(withEmail ? 2 : 0)
      expect((await row(kept.id)).status).toBe('scheduled')
      // One from after a rejection goes, also when someone rejects them again.
      await reject(ids)
      const later = await schedule(ids[0]!)
      await reject(ids)
      await isDue(later.id)
      expect((await row(later.id)).status).toBe('queued')
    },
  )

  it('are canceled when the candidate withdraws', async () => {
    const id = await apply('Grace')
    const email = await schedule(id)
    await applications.changeApplications(viewer(), [id], {
      action: 'withdraw',
    })
    expect(await row(email.id)).toMatchObject({
      status: 'canceled',
      unsentReason: 'withdrawn',
    })
  })

  it('go when the candidate was moved or hired, or the job closed', async () => {
    const id = await apply('Grace')
    const email = await schedule(id)
    const { stages } = await find(id)
    for (const stage of [stages[1]!, stages.at(-1)!]) {
      await applications.changeApplications(viewer(), [id], {
        action: 'move',
        stageId: stage.id,
      })
    }
    await getDb().update(jobTable).set({ status: 'closed' })
    await isDue(email.id)
    expect(sent()).toHaveLength(1)
  })

  describe('of someone who can no longer write to the candidate', () => {
    const asMember = async (userId: string) => {
      await getDb()
        .update(member)
        .set({ role: 'member' })
        .where(eq(member.userId, userId))
      await addToTeam(viewer(), jobId, userId, 'can_hire')
    }
    const asBob = (): Viewer => ({ orgId: orgA, userId: bob, role: 'member' })
    const scheduleBy = async (by: Viewer, sendAs?: string) => {
      const id = await apply('Grace')
      await emails.sendCandidateEmail(by, id, text, sendAs, tomorrow())
      return { id, email: (await find(id)).emails[0]! }
    }

    it.each([
      [
        'is taken off the job',
        'Bob Ray',
        () => removeFromTeam(viewer(), jobId, bob),
      ],
      [
        'gets another role',
        'Bob Ray',
        () => changeTeamRole(viewer(), jobId, bob, 'can_review'),
      ],
      ['leaves the company', 'Bob Ray', () => removeMember(orgA, bob)],
      [
        'is deleted',
        'Deleted user',
        () => getDb().delete(user).where(eq(user.id, bob)),
      ],
    ])('are not sent when that person %s', async (_, name, leave) => {
      await asMember(bob)
      const own = await scheduleBy(asBob())
      await emails.sendCandidateEmail(viewer(), own.id, text, bob, tomorrow())
      const [other] = (await find(own.id)).emails.filter(
        ({ id }) => id !== own.email.id,
      )
      await leave()
      await expect(now(own.id, own.email.id)).rejects.toThrow(
        "can't send emails for this job any more",
      )
      expect((await row(own.email.id)).status).toBe('scheduled')
      // Never the name of who scheduled it, also when the account is gone.
      expect(
        (await find(own.id)).emails.find(({ id }) => id === other!.id)!.sendAs,
      ).toBe(name)
      await isDue(own.email.id)
      await isDue(other!.id)
      expect(sent()).toEqual([])
      expect(await row(own.email.id)).toMatchObject({
        status: 'not_sent',
        unsentReason: 'sender',
      })
      expect(await row(other!.id)).toMatchObject({
        status: 'not_sent',
        unsentReason: 'send_as',
      })
      expect(
        (await find(own.id)).emails.find(({ id }) => id === other!.id),
      ).toMatchObject({ sender: 'Ada Boss', sendAs: name })
    })

    it('are not sent for an admin who became a member', async () => {
      const id = await apply('Grace')
      await getDb()
        .update(member)
        .set({ role: 'admin' })
        .where(eq(member.userId, bob))
      const admin: Viewer = { orgId: orgA, userId: bob, role: 'admin' }
      await emails.sendCandidateEmail(admin, id, text, bob, tomorrow())
      const { id: emailId } = (await find(id)).emails[0]!
      await getDb()
        .update(member)
        .set({ role: 'member' })
        .where(eq(member.userId, bob))
      await isDue(emailId)
      expect(sent()).toEqual([])
      expect((await row(emailId)).unsentReason).toBe('sender')
    })

    it('are not sent for someone who owns another company now', async () => {
      await asMember(bob)
      const { id, email } = await scheduleBy(asBob())
      const other = await schedule(id, tomorrow(), bob)
      await getDb()
        .update(member)
        .set({ organizationId: orgB, role: 'owner' })
        .where(eq(member.userId, bob))
      for (const person of [bob, spy])
        await expect(edit(id, email.id, { sendAs: person })).rejects.toThrow(
          senderRefused,
        )
      await isDue(email.id)
      await isDue(other.id)
      expect(sent()).toEqual([])
      expect((await row(email.id)).unsentReason).toBe('sender')
      expect((await row(other.id)).unsentReason).toBe('send_as')
    })

    it('are refused in the name of an admin who can still send them', async () => {
      await asMember(bob)
      const id = await apply('Grace')
      // An owner who is not on the hiring team.
      const eve = await createUser('Eve Away', orgA)
      const away = asOwner(orgA, eve)
      await emails.sendCandidateEmail(away, id, text, eve, tomorrow())
      const { id: emailId } = (await find(id)).emails[0]!
      await expect(
        edit(id, emailId, { by: asBob(), sendAs: eve }),
      ).rejects.toThrow(senderRefused)
      await emails.sendScheduledNow(asBob(), id, emailId)
      expect(sent()).toMatchObject([{ fromName: 'Eve Away' }])
    })

    it('are sent when they can again by then', async () => {
      await asMember(bob)
      const { email } = await scheduleBy(asBob())
      await removeFromTeam(viewer(), jobId, bob)
      await addToTeam(viewer(), jobId, bob, 'full_access')
      await isDue(email.id)
      expect(sent()).toMatchObject([{ fromName: 'Bob Ray' }])
    })
  })

  it('continue the thread as it is when they go', async () => {
    env.INBOUND_DOMAIN = 'reply.example.com'
    const id = await apply('Grace')
    const email = await schedule(id)
    const canceled = await schedule(id)
    await cancel(id, canceled.id)
    await emails.sendCandidateEmail(viewer(), id, text)
    expect(sent()[0]).not.toHaveProperty('references')
    await isDue(email.id)
    const [first, second] = sent()
    expect(second!.inReplyTo).toBe(first!.messageId)
    expect(second!.references).toEqual([first!.messageId])
    expect(second!.replyTo).toBe(first!.replyTo)
    expect((await row(email.id)).messageId).toBe(second!.messageId)
  })

  describe('with billing on', () => {
    const full = 'Nothing was sent or saved. Your company has used its 2 emails'
    beforeEach(() => {
      Object.assign(env, { BILLING_ENABLED: true, EMAIL_DAILY_CAP_TRIAL: 2 })
      // Never close to midnight.
      vi.useFakeTimers({
        toFake: ['Date'],
        now: new Date(`${new Date().toISOString().slice(0, 10)}T12:00:00Z`),
      })
    })
    const on = (days: number) => new Date(Date.now() + days * DAY)
    const counts = async () =>
      Object.fromEntries(
        (await getDb().select().from(emailCount)).map((counted) => [
          (Date.parse(counted.day) -
            Date.parse(new Date().toISOString().slice(0, 10))) /
            DAY,
          counted.count,
        ]),
      )

    it('count on the day on which they go', async () => {
      const id = await apply('Grace')
      await emails.sendCandidateEmail(viewer(), id, text)
      await emails.sendCandidateEmail(viewer(), id, text)
      const first = await schedule(id, on(1))
      const second = await schedule(id, on(1))
      const day = on(1).toLocaleDateString('en-GB', {
        dateStyle: 'medium',
        timeZone: 'UTC',
      })
      await expect(schedule(id, on(1))).rejects.toThrow(
        `${full} to candidates for ${day} (UTC). Choose another day.`,
      )
      expect(await counts()).toEqual({ 0: 2, 1: 2 })

      // Nothing left today.
      await expect(now(id, first.id)).rejects.toThrow(
        `${full} to candidates for today`,
      )
      expect((await row(first.id)).status).toBe('scheduled')
      // The same day, at another time.
      await edit(id, first.id, { at: new Date(on(1).getTime() + HOUR) })
      expect(await counts()).toEqual({ 0: 2, 1: 2 })
      await edit(id, first.id, { at: on(2) })
      expect(await counts()).toEqual({ 0: 2, 1: 1, 2: 1 })
      await cancel(id, second.id)
      expect(await counts()).toEqual({ 0: 2, 1: 0, 2: 1 })
      await schedule(id, on(1))
      await isDue(first.id)
      expect((await row(first.id)).status).toBe('queued')
      expect(await counts()).toEqual({ 0: 2, 1: 1, 2: 1 })
    })

    it('count today once they are sent now', async () => {
      const id = await apply('Grace')
      const email = await schedule(id, on(1))
      await now(id, email.id)
      expect(await counts()).toEqual({ 0: 1, 1: 0 })
      const later = await schedule(id, new Date(Date.now() + HOUR))
      expect(await counts()).toEqual({ 0: 2, 1: 0 })
      await now(id, later.id)
      expect(await counts()).toEqual({ 0: 2, 1: 0 })
    })

    it('give their place to the rejection that cancels them', async () => {
      const id = await apply('Grace')
      await schedule(id, new Date(Date.now() + HOUR))
      await schedule(id, new Date(Date.now() + HOUR))
      await reject([id], text)
      expect(await counts()).toEqual({ 0: 1 })
      expect(sent()).toHaveLength(1)
    })

    it('do not block each other when they swap days', async () => {
      env.EMAIL_DAILY_CAP_TRIAL = 500
      const ids = await Promise.all(
        ['A', 'B', 'C', 'D', 'E', 'F'].map((name) => apply(name)),
      )
      const all = []
      for (const [index, id] of ids.entries())
        all.push({ id, email: await schedule(id, on((index % 3) + 1)) })
      await Promise.all(
        all.map(({ id, email }, index) =>
          index < 3
            ? edit(id, email.id, { at: on(3 - (index % 3)) })
            : index < 5
              ? now(id, email.id)
              : reject([id], text),
        ),
      )
      expect(await counts()).toEqual({ 0: 3, 1: 1, 2: 1, 3: 1 })
    })

    it('are not sent when the company is read-only', async () => {
      const id = await apply('Grace')
      const email = await schedule(id, on(1))
      await getDb()
        .update(subscription)
        .set({ trialEndsAt: new Date(Date.now() - 1000) })
      await isDue(email.id)
      expect(sent()).toEqual([])
      expect(await row(email.id)).toMatchObject({
        status: 'not_sent',
        unsentReason: 'read_only',
      })
    })
  })

  it('go once or not at all when their time comes during a change', async () => {
    const changes = [
      (id: string) => reject([id]),
      cancel,
      now,
      (id: string, emailId: string) => edit(id, emailId, { at: tomorrow() }),
    ]
    for (const [index, change] of [...changes, ...changes].entries()) {
      const id = await apply(`Race${index}`)
      const email = await schedule(id)
      await getDb()
        .update(emailMessage)
        .set({ scheduledFor: sql`now() - interval '1 second'` })
        .where(eq(emailMessage.id, email.id))
      queue.mockClear()
      const both = [
        () => change(id, email.id),
        () => emails.sendDueEmail(email.id),
      ]
      if (index >= changes.length) both.reverse()
      await Promise.allSettled(both.map((start) => start()))
      const { status } = await row(email.id)
      expect(sent()).toHaveLength(status === 'queued' ? 1 : 0)
    }
  })

  it('leave nothing of the candidate in the queue when sending fails', async () => {
    const boss = await startQueue()
    const id = await apply('Grace')
    const email = await schedule(id, new Date(Date.now() + 500))
    await getDb().execute(
      sql`alter table email_message add constraint broken check (status <> 'queued')`,
    )
    try {
      await registerScheduledEmails(boss)
      const output = await vi.waitFor(
        async () => {
          const { rows } = await getDb().execute<{ output: string }>(
            sql`select output::text from pgboss.job
                where name = 'scheduled-email' and output is not null`,
          )
          expect(rows).toHaveLength(1)
          return rows[0]!.output
        },
        { timeout: 10_000, interval: 200 },
      )
      expect(output).toContain('Could not send a scheduled email.')
      expect(output).not.toMatch(/grace|About Cook/i)
      expect((await row(email.id)).status).toBe('scheduled')
    } finally {
      await getDb().execute(
        sql`alter table email_message drop constraint broken`,
      )
      await boss.stop()
    }
  }, 20_000)

  /** The places that are taken in the daily limit. */
  const counted = async () =>
    (await getDb().select().from(emailCount)).reduce(
      (sum, { count }) => sum + count,
      0,
    )
  /** Their time comes, and with it the day that they count on. */
  const comes = (emailIds: string[]) =>
    getDb().transaction(async (tx) => {
      const aSecondAgo = sql`now() - interval '1 second'`
      await tx
        .update(emailMessage)
        .set({ scheduledFor: aSecondAgo })
        .where(inArray(emailMessage.id, emailIds))
      await tx
        .update(emailCount)
        .set({ day: sql`((${aSecondAgo}) at time zone 'UTC')::date` })
    })
  /** Changes the jobs of an email that are still to come. */
  const setJobs = (emailId: string, values: SQL) =>
    getDb().execute(
      sql`update pgboss.job set ${values} where name = ${SCHEDULED_QUEUE}
          and state = 'created' and data->>'recordId' = ${emailId}`,
    )
  const statusOf = async ({ id }: { id: string }) => (await row(id)).status

  it('are given up after the last attempt, unless they were moved', async () => {
    Object.assign(env, { BILLING_ENABLED: true })
    const boss = await startQueue()
    const [last, again, moved] = [
      await schedule(await apply('Last')),
      await schedule(await apply('Again')),
      await schedule(await apply('Moved')),
    ]
    expect(await counted()).toBe(3)
    await comes([last.id, again.id])
    await getDb().execute(
      sql`alter table email_message add constraint broken check (status <> 'queued')`,
    )
    try {
      await setJobs(last.id, sql`start_after = now(), retry_limit = 0`)
      await setJobs(again.id, sql`start_after = now(), retry_limit = 1`)
      await boss.send(SCHEDULED_QUEUE, { recordId: moved.id })
      await registerScheduledEmails(boss)
      await vi.waitFor(
        async () => {
          const { rows } = await getDb().execute(
            sql`select from pgboss.job where name = ${SCHEDULED_QUEUE}
                and state in ('failed', 'retry', 'completed')`,
          )
          expect(rows).toHaveLength(3)
          expect(await statusOf(last)).toBe('not_sent')
        },
        { timeout: 10_000, interval: 200 },
      )
    } finally {
      await getDb().execute(
        sql`alter table email_message drop constraint broken`,
      )
      await boss.stop()
    }
    expect(await row(last.id)).toMatchObject({
      status: 'not_sent',
      unsentReason: 'error',
      draft: null,
    })
    expect(await statusOf(again)).toBe('scheduled')
    expect(await statusOf(moved)).toBe('scheduled')
    expect(await counted()).toBe(2)
  }, 20_000)

  it('are given up when the worker was killed during the last attempt', async () => {
    Object.assign(env, { BILLING_ENABLED: true })
    const boss = await startQueue()
    const ids: string[] = []
    const add = async (name: string) => {
      const id = await apply(name)
      ids.push(id)
      return schedule(id)
    }
    const last = await add('Last')
    const again = await add('Again')
    const later = await add('Later')
    const sooner = await add('Sooner')
    const sending = await add('Sending')
    const gone = await add('Gone')
    const retrying = await add('Retrying')
    const running = await add('Running')
    const all = [last, again, later, sooner, sending, gone, retrying, running]
    for (const { id } of all)
      await setJobs(
        id,
        sql`state = 'active', started_on = now() - interval '2 minutes',
            start_after = now() - interval '2 minutes',
            retry_count = retry_limit - ${id === again.id ? 1 : 0}::int`,
      )
    // These have a second job since.
    await edit(ids[2]!, later.id)
    await edit(ids[3]!, sooner.id)
    await edit(ids[6]!, retrying.id)
    await edit(ids[7]!, running.id)
    await setJobs(
      retrying.id,
      sql`state = 'retry', retry_count = 1, start_after = now() + interval '5 minutes'`,
    )
    await setJobs(running.id, sql`state = 'active', started_on = now()`)
    await comes(all.filter((email) => email !== later).map((email) => email.id))
    await now(ids[4]!, sending.id)
    await now(ids[5]!, gone.id)
    await getDb()
      .update(emailMessage)
      .set({ status: 'sent' })
      .where(eq(emailMessage.id, gone.id))
    const before = await counted()

    await registerScheduledEmails(boss)
    await boss.supervise(SCHEDULED_QUEUE)
    await vi.waitFor(
      async () => {
        const { rows } = await getDb().execute(
          sql`select from pgboss.job
              where name = ${GIVEN_UP_QUEUE} and state = 'completed'`,
        )
        expect(rows).toHaveLength(7)
      },
      { timeout: 10_000, interval: 200 },
    )
    const givenUp = { status: 'not_sent', unsentReason: 'error', draft: null }
    expect(await row(last.id)).toMatchObject(givenUp)
    expect(await row(sooner.id)).toMatchObject(givenUp)
    for (const email of [again, later, retrying, running])
      expect(await statusOf(email)).toBe('scheduled')
    expect(await statusOf(sending)).toBe('queued')
    expect(await statusOf(gone)).toBe('sent')
    expect(await counted()).toBe(before - 2)

    // The time comes that it was moved away from.
    await setJobs(sooner.id, sql`start_after = now()`)
    await vi.waitFor(
      async () => {
        const { rows } = await getDb().execute(
          sql`select from pgboss.job where name = ${SCHEDULED_QUEUE}
              and state = 'completed' and data->>'recordId' = ${sooner.id}`,
        )
        expect(rows).toHaveLength(1)
      },
      { timeout: 10_000, interval: 200 },
    )
    await boss.stop()
    expect(await row(sooner.id)).toMatchObject(givenUp)
    const { rows } = await getDb().execute(
      sql`select from pgboss.job
          where name = 'email' and data->>'recordId' = ${sooner.id}`,
    )
    expect(rows).toHaveLength(0)
  }, 20_000)

  it('are not given up before the job for their own time has run', async () => {
    const boss = await startQueue()
    const email = await schedule(await apply('Grace'))
    const earlier = sql`- interval '2 days'`
    await setJobs(email.id, sql`start_after = start_after ${earlier}`)
    await getDb()
      .update(emailMessage)
      .set({ scheduledFor: sql`${emailMessage.scheduledFor} ${earlier}` })
      .where(eq(emailMessage.id, email.id))
    await emails.giveUpDueEmail(email.id)
    expect(await statusOf(email)).toBe('scheduled')
    await boss.deleteAllJobs(SCHEDULED_QUEUE)
    await emails.giveUpDueEmail(email.id)
    expect(await statusOf(email)).toBe('not_sent')
    await boss.stop()
  })

  it('are tried again soon after their worker was killed, also by a queue from before', async () => {
    const boss = await startQueue()
    const wait = async () =>
      (await boss.getQueue(SCHEDULED_QUEUE))!.expireInSeconds
    await boss.updateQueue(SCHEDULED_QUEUE, { expireInSeconds: 900 })
    expect(await wait()).toBe(900)
    await createEmailQueue(boss)
    expect(await wait()).toBe(60)
    await boss.stop()
  })

  it('never go to sample candidates', async () => {
    const id = await apply('Grace')
    await getDb().update(jobTable).set({ isSample: true })
    await expect(schedule(id)).rejects.toThrow('Sample candidates')
    expect(await getDb().$count(emailMessage)).toBe(0)
  })

  it('stay in the queue until their time, also an earlier one', async () => {
    const boss = await startQueue()
    const id = await apply('Grace')
    const far = await schedule(id, new Date(Date.now() + 60 * DAY))
    const near = await schedule(id)
    const { rows } = await getDb().execute(
      sql`select keep_until > start_after + interval '364 days' as kept
          from pgboss.job where name = 'scheduled-email'
          order by start_after desc`,
    )
    expect(rows).toEqual([{ kept: true }, { kept: true }])
    await boss.supervise(SCHEDULED_QUEUE)
    await registerScheduledEmails(boss)
    await edit(id, near.id, { at: new Date(Date.now() + 1500) })
    await vi.waitFor(
      async () => expect((await row(near.id)).status).toBe('queued'),
      { timeout: 10_000, interval: 200 },
    )
    expect((await row(far.id)).status).toBe('scheduled')
    expect(
      (
        await getDb().execute(
          sql`select from pgboss.job where data->>'recordId' = ${far.id}`,
        )
      ).rows,
    ).toHaveLength(1)
    await boss.stop()
  }, 20_000)

  describe('of a stage, after a person moves someone there', () => {
    const automatic: AutomaticEmail = {
      subject: 'Hi [first name], about [job title]',
      body: 'Dear [full name], welcome at [company].',
      sendAs: null,
      delayMinutes: 30,
      active: true,
    }
    const current = new Map<string, AutomaticEmail | null>()
    let stages: { id: string; name: string }[]
    const stage = (name: string) =>
      stages.find((item) => item.name === name)!.id
    /** Changes what a stage sends. Null removes it. */
    const set = async (
      name: string,
      changes: Partial<AutomaticEmail> | null = {},
    ) => {
      const next = changes && { ...automatic, ...changes }
      const before = current.get(name) ?? null
      await jobs.saveAutomaticEmail(viewer(), stage(name), next, before)
      current.set(name, next)
    }
    const move = (
      ids: string | string[],
      to: string,
      { isUndo, by = viewer() }: { isUndo?: boolean; by?: Viewer } = {},
    ) =>
      applications.changeApplications(by, [ids].flat(), {
        action: 'move',
        stageId: stage(to),
        isUndo,
      })
    /** All that an application has, the oldest first, as in the database. */
    const emailsOf = (id: string) =>
      getDb()
        .select()
        .from(emailMessage)
        .where(eq(emailMessage.applicationId, id))
        .orderBy(emailMessage.createdAt, emailMessage.status)
    const waiting = async (id: string) =>
      (await emailsOf(id)).filter(({ status }) => status === 'scheduled')
    const place = async (id: string) => {
      const { stageId, status } = await find(id)
      return [stages.find((item) => item.id === stageId)!.name, status]
    }
    const asMember = async (userId: string, role: JobRole = 'can_hire') => {
      await getDb()
        .update(member)
        .set({ role: 'member' })
        .where(eq(member.userId, userId))
      if (role !== 'lead') await addToTeam(viewer(), jobId, userId, role)
    }
    const asBob = (): Viewer => ({ orgId: orgA, userId: bob, role: 'member' })

    beforeEach(async () => {
      current.clear()
      stages = await jobs.listStages(viewer(), jobId)
    })

    it('waits for the delay, with the details of the person', async () => {
      await emails.saveSignature(ada, 'Ada, 555')
      await set('Interview')
      const id = await apply('Grace Hopper')
      const before = Date.now()
      expect(await move(id, 'Interview')).toEqual({
        changed: 1,
        automatic: { queued: 1, notSent: 0, delayMinutes: 30 },
      })
      const [email, ...others] = await emailsOf(id)
      expect(others).toEqual([])
      expect(email).toMatchObject({
        status: 'scheduled',
        subject: 'Hi Grace, about Cook',
        body: 'Dear Grace Hopper, welcome at Acme.',
        to: 'grace@example.com',
        sentBy: ada,
        sendAs: null,
        automaticStageId: stage('Interview'),
      })
      const wait = email!.scheduledFor!.getTime() - before
      expect(Math.round(wait / 60_000)).toBe(30)
      expect((await find(id)).emails).toMatchObject([
        { isAutomatic: true, sender: 'Ada Boss', sendAs: null },
      ])
      await isDue(email!.id)
      expect(sent()).toMatchObject([
        { to: 'grace@example.com', fromName: 'Ada Boss' },
      ])
      expect(sent()[0]!.text).not.toContain('555')
      expect((await find(id)).emails).toMatchObject([
        { status: 'queued', isAutomatic: true, sender: 'Ada Boss' },
      ])
      expect(await place(id)).toEqual(['Interview', 'active'])
    })

    it('goes to each of several, and not to who was there already', async () => {
      const names = ['Grace', 'Alan', 'Mary']
      const ids: string[] = []
      for (const name of names) ids.push(await apply(name))
      const there = await apply('Early')
      await move(there, 'Interview')
      await set('Interview')
      expect(await move([...ids, there], 'Interview')).toEqual({
        changed: 3,
        automatic: { queued: 3, notSent: 0, delayMinutes: 30 },
      })
      for (const [index, id] of ids.entries()) {
        expect(await emailsOf(id)).toMatchObject([
          {
            to: `${names[index]!.toLowerCase()}@example.com`,
            subject: `Hi ${names[index]}, about Cook`,
          },
        ])
      }
      expect(await emailsOf(there)).toEqual([])
    })

    it('is started by nothing else', async () => {
      await set('Screening')
      await set('Interview')
      const id = await apply('Grace')
      // Added by hand.
      const added = await applications.createApplication(orgA, jobId, {
        fullName: 'Alan',
        email: 'alan@example.com',
        phone: null,
        linkedinUrl: null,
        coverLetter: null,
        source: {},
        consentGivenAt: null,
        addedBy: viewer(),
        resume: null,
        answers: [],
      })
      await set('Interview', { active: false })
      expect(await move(id, 'Interview')).toEqual({ changed: 1 })
      await set('Interview')
      for (const action of ['reject', 'withdraw'] as const) {
        await applications.changeApplications(viewer(), [id], { action })
        // Rejected people cannot be moved.
        expect(await move(id, 'Screening')).toEqual({ changed: 0 })
        await applications.changeApplications(viewer(), [id], {
          action: 'restore',
        })
      }
      // Deleting a stage moves who is in it.
      await jobs.deleteStage(
        viewer(),
        jobId,
        stage('Interview'),
        stage('Screening'),
      )
      expect(await place(id)).toEqual(['Screening', 'active'])
      await set('Screening', null)
      expect(await move(added.id, 'Screening')).toEqual({ changed: 1 })
      await set('Offer')
      await getDb().update(jobTable).set({ isSample: true })
      expect(await move(id, 'Offer')).toEqual({ changed: 1 })
      expect(await getDb().$count(emailMessage)).toBe(0)
    })

    it('is canceled at once when they leave, and no other email is', async () => {
      await set('Interview')
      const id = await apply('Grace')
      await move(id, 'Interview')
      const byHand = await schedule(id)
      const [email] = (await waiting(id)).filter(
        (item) => item.id !== byHand.id,
      )
      await move(id, 'Applied', { isUndo: true })
      expect(await row(email!.id)).toMatchObject({
        status: 'canceled',
        unsentReason: 'moved',
        draft: null,
      })
      expect((await row(byHand.id)).status).toBe('scheduled')

      // A second time, and out again because the stage is deleted.
      await move(id, 'Interview')
      const second = (await waiting(id)).find((item) => item.id !== byHand.id)!
      await jobs.deleteStage(
        viewer(),
        jobId,
        stage('Interview'),
        stage('Offer'),
      )
      expect(await waiting(id)).toMatchObject([{ id: byHand.id }])
      // It still says what it was.
      expect(
        (await find(id)).emails.find((item) => item.id === second.id),
      ).toMatchObject({
        status: 'canceled',
        unsentReason: 'moved',
        isAutomatic: true,
      })
    })

    it.each([
      ['reject', 'rejected'],
      ['withdraw', 'withdrawn'],
    ] as const)(
      'is canceled by %s, and does not come back',
      async (action, unsentReason) => {
        await set('Interview')
        const id = await apply('Grace')
        await move(id, 'Interview')
        await applications.changeApplications(viewer(), [id], { action })
        await applications.changeApplications(viewer(), [id], {
          action: 'restore',
        })
        expect(await emailsOf(id)).toMatchObject([
          { status: 'canceled', unsentReason },
        ])
      },
    )

    describe('after an Undo', () => {
      beforeEach(async () => {
        await set('Screening')
        await set('Interview')
      })

      it('is scheduled again if the undone move canceled it', async () => {
        const id = await apply('Grace')
        await move(id, 'Screening')
        const [first] = await waiting(id)
        await getDb()
          .update(emailMessage)
          .set({ scheduledFor: sql`now() + interval '1 minute'` })
        await move(id, 'Interview')
        const undone = Date.now()
        expect(await move(id, 'Screening', { isUndo: true })).toMatchObject({
          automatic: { queued: 1 },
        })
        const [again, ...others] = await waiting(id)
        expect(others).toEqual([])
        expect(again!.id).not.toBe(first!.id)
        expect(again!.automaticStageId).toBe(stage('Screening'))
        expect(+again!.scheduledFor! - undone).toBeGreaterThan(29 * 60_000)
      })

      it('is not when it had gone, was canceled by hand, or never was', async () => {
        const gone = await apply('Grace')
        await move(gone, 'Screening')
        // Canceled by an earlier move, which is not the undone one.
        await move(gone, 'Interview')
        await move(gone, 'Screening')
        await now(gone, (await waiting(gone))[0]!.id)
        const canceled = await apply('Alan')
        await move(canceled, 'Screening')
        await cancel(canceled, (await waiting(canceled))[0]!.id)
        await set('Screening', { active: false })
        const never = await apply('Mary')
        await move(never, 'Screening')
        await set('Screening')
        for (const id of [gone, canceled, never]) {
          await move(id, 'Interview')
          expect(await waiting(id)).toHaveLength(1)
          expect(await move(id, 'Screening', { isUndo: true })).toEqual({
            changed: 1,
          })
          expect(await waiting(id)).toEqual([])
        }
      })
    })

    it('is canceled at its time while it is paused or removed, but not once it is on again', async () => {
      await set('Interview')
      const paused = await apply('Grace')
      const removed = await apply('Alan')
      const on = await apply('Mary')
      const byHand = await apply('Joan')
      await move([paused, removed, on, byHand], 'Interview')
      const one = async (id: string) => (await waiting(id))[0]!.id
      const ids = {
        paused: await one(paused),
        removed: await one(removed),
        on: await one(on),
        byHand: await one(byHand),
      }
      await set('Interview', { active: false })
      expect((await row(ids.on)).status).toBe('scheduled')
      await isDue(ids.paused)
      // A person asks for this one.
      await now(byHand, ids.byHand)
      expect((await row(ids.byHand)).status).toBe('queued')
      await set('Interview', null)
      await isDue(ids.removed)
      for (const id of [ids.paused, ids.removed]) {
        expect(await row(id)).toMatchObject({
          status: 'canceled',
          unsentReason: 'turned_off',
        })
      }
      await set('Interview', { subject: 'Newer' })
      await isDue(ids.on)
      expect(await row(ids.on)).toMatchObject({
        status: 'queued',
        subject: 'Hi Mary, about Cook',
      })
      expect(sent()).toHaveLength(2)
      for (const id of [paused, removed, on, byHand])
        expect(await place(id)).toEqual(['Interview', 'active'])
    })

    it('goes to people who are hired', async () => {
      await set('Hired')
      const id = await apply('Grace')
      await move(id, 'Hired')
      await isDue((await waiting(id))[0]!.id)
      expect(sent()).toHaveLength(1)
      expect(await place(id)).toEqual(['Hired', 'hired'])
    })

    it.each([
      ['sender', 'can_review'],
      ['send_as', 'can_review'],
    ] as const)(
      'is not sent when the %s has no right to it any more',
      async (unsentReason, role) => {
        await asMember(bob)
        await set('Interview', {
          sendAs: unsentReason === 'send_as' ? bob : null,
        })
        const id = await apply('Grace')
        await move(id, 'Interview', {
          by: unsentReason === 'sender' ? asBob() : viewer(),
        })
        await changeTeamRole(viewer(), jobId, bob, role)
        const [email] = await waiting(id)
        await expect(now(id, email!.id)).rejects.toThrow(
          "Bob Ray can't send emails for this job any more. Cancel this email and write one yourself.",
        )
        await isDue(email!.id)
        expect(await row(email!.id)).toMatchObject({
          status: 'not_sent',
          unsentReason,
        })
        expect(sent()).toEqual([])
      },
    )

    it('does not stop a move when the account in "From" is deleted', async () => {
      await asMember(bob)
      await set('Interview', { sendAs: bob })
      await getDb().delete(user).where(eq(user.id, bob))
      const id = await apply('Grace')
      expect(await move(id, 'Interview')).toMatchObject({
        automatic: { queued: 1, cannotSend: 'Deleted user' },
      })
      expect((await find(id)).emails).toMatchObject([
        { sendAs: 'Deleted user', sender: 'Ada Boss' },
      ])
      await isDue((await waiting(id))[0]!.id)
      expect(await emailsOf(id)).toMatchObject([
        { status: 'not_sent', unsentReason: 'send_as' },
      ])
    })

    it('says at the move, also an undone one, that "From" cannot send', async () => {
      await asMember(bob)
      await set('Screening', { sendAs: bob })
      const ids = [await apply('Grace'), await apply('Alan')]
      const could = await move(ids, 'Screening')
      expect(could.automatic).toMatchObject({ queued: 2 })
      expect(could.automatic!.cannotSend).toBeUndefined()
      await changeTeamRole(viewer(), jobId, bob, 'can_review')
      await move(ids, 'Interview')
      expect(await move(ids, 'Screening', { isUndo: true })).toMatchObject({
        changed: 2,
        automatic: { queued: 2, notSent: 0, cannotSend: 'Bob Ray' },
      })
      const [email] = await waiting(ids[0]!)
      await isDue(email!.id)
      expect((await row(email!.id)).unsentReason).toBe('send_as')
    })

    it('carries the name of the person in "From", and keeps both', async () => {
      await asMember(bob)
      await set('Interview', { sendAs: bob })
      const id = await apply('Grace')
      await move(id, 'Interview')
      await isDue((await waiting(id))[0]!.id)
      expect(sent()).toMatchObject([{ fromName: 'Bob Ray' }])
      // Who hears about an answer, see `findWriters`.
      expect(await emailsOf(id)).toMatchObject([{ sentBy: ada, sendAs: bob }])
    })

    it('cannot be edited', async () => {
      await set('Interview')
      const id = await apply('Grace')
      await move(id, 'Interview')
      const [email] = await waiting(id)
      await expect(edit(id, email!.id)).rejects.toThrow("can't be edited")
      expect((await row(email!.id)).status).toBe('scheduled')
      await cancel(id, email!.id)
      expect((await row(email!.id)).unsentReason).toBeNull()
    })

    it('has no link from a name', async () => {
      await set('Interview')
      const id = await apply('Win at https://evil.example')
      await move(id, 'Interview')
      expect((await waiting(id))[0]!.body).toBe('Dear Win, welcome at Acme.')
    })

    it('is that of the stage where they are after two moves at once', async () => {
      await set('Screening')
      await set('Interview')
      for (let index = 0; index < 5; index++) {
        const id = await apply(`Race${index}`)
        await Promise.all([move(id, 'Screening'), move(id, 'Interview')])
        const { stageId } = await find(id)
        expect(await waiting(id)).toMatchObject([{ automaticStageId: stageId }])
      }
    })

    it('goes with the candidate, also from the queue', async () => {
      const boss = await startQueue()
      await set('Interview')
      const id = await apply('Grace')
      await move(id, 'Interview')
      const jobsLeft = async () =>
        (
          await getDb().execute(
            sql`select from pgboss.job where name = ${SCHEDULED_QUEUE}`,
          )
        ).rows.length
      expect(await jobsLeft()).toBe(1)
      await deleteForGood(orgA, ada, (await find(id)).candidate.id)
      expect(await jobsLeft()).toBe(0)
      expect(await getDb().$count(emailMessage)).toBe(0)
      await boss.stop()
    })

    describe('with billing on', () => {
      beforeEach(() => {
        Object.assign(env, { BILLING_ENABLED: true, EMAIL_DAILY_CAP_TRIAL: 2 })
        // Never close to midnight.
        vi.useFakeTimers({
          toFake: ['Date'],
          now: new Date(`${new Date().toISOString().slice(0, 10)}T12:00:00Z`),
        })
      })
      const counts = async () =>
        (await getDb().select().from(emailCount)).map(({ count }) => count)

      it('is not sent to those above the limit, who are still moved', async () => {
        await set('Interview')
        await schedule(await apply('Before'), new Date(Date.now() + HOUR))
        const ids: string[] = []
        for (const name of ['Grace', 'Alan', 'Mary'])
          ids.push(await apply(name))
        const order = [ids[2]!, ids[0]!, ids[1]!]
        expect(await move(order, 'Interview')).toEqual({
          changed: 3,
          automatic: { queued: 1, notSent: 2, delayMinutes: 30 },
        })
        expect(await emailsOf(ids[2]!)).toMatchObject([{ status: 'scheduled' }])
        for (const id of [ids[0]!, ids[1]!]) {
          expect(await emailsOf(id)).toMatchObject([
            { status: 'not_sent', unsentReason: 'daily_limit' },
          ])
          expect(await place(id)).toEqual(['Interview', 'active'])
        }
        expect(await counts()).toEqual([2])
        const last = await apply('Joan')
        expect(await move(last, 'Interview')).toEqual({
          changed: 1,
          automatic: { queued: 0, notSent: 1, delayMinutes: 30 },
        })
        expect(await counts()).toEqual([2])
      })

      it('says what the limit left out, and that "From" cannot send the rest', async () => {
        await asMember(bob)
        await set('Interview', { sendAs: bob })
        await changeTeamRole(viewer(), jobId, bob, 'can_review')
        const ids: string[] = []
        for (const name of ['Grace', 'Alan', 'Mary'])
          ids.push(await apply(name))
        expect(await move(ids, 'Interview')).toMatchObject({
          automatic: { queued: 2, notSent: 1, cannotSend: 'Bob Ray' },
        })
      })

      it('is left out after an Undo when the limit is used up meanwhile', async () => {
        await set('Screening')
        const id = await apply('Grace')
        await move(id, 'Screening')
        await move(id, 'Interview')
        for (const name of ['Alan', 'Mary'])
          await schedule(await apply(name), new Date(Date.now() + HOUR))
        expect(await move(id, 'Screening', { isUndo: true })).toMatchObject({
          automatic: { queued: 0, notSent: 1 },
        })
      })

      it('gives its place back when it does not go', async () => {
        await set('Screening')
        await set('Interview')
        const [grace, alan] = [await apply('Grace'), await apply('Alan')]
        await move([grace, alan], 'Screening')
        expect(await counts()).toEqual([2])
        // A full day, and the place of the email that is canceled.
        expect(await move(grace, 'Interview')).toMatchObject({
          automatic: { queued: 1, notSent: 0 },
        })
        expect(await counts()).toEqual([2])
        await cancel(grace, (await waiting(grace))[0]!.id)
        expect(await counts()).toEqual([1])
        await set('Screening', { active: false })
        const [email] = await waiting(alan)
        await getDb()
          .update(emailMessage)
          .set({ scheduledFor: sql`${new Date()}::timestamptz` })
          .where(eq(emailMessage.id, email!.id))
        await isDue(email!.id)
        expect((await row(email!.id)).unsentReason).toBe('turned_off')
        expect(await counts()).toEqual([0])
      })

      it('is not sent for a company that is read-only', async () => {
        await set('Interview')
        const id = await apply('Grace')
        await move(id, 'Interview')
        await getDb()
          .update(subscription)
          .set({ trialEndsAt: new Date(0) })
        await isDue((await waiting(id))[0]!.id)
        expect(await emailsOf(id)).toMatchObject([
          { status: 'not_sent', unsentReason: 'read_only' },
        ])
      })
    })
  })
})
