import { createHmac, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { and, eq, sql } from 'drizzle-orm'
import { PgBoss } from 'pg-boss'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import * as applications from '#/server/db/applications.ts'
import { isReadOnly } from '#/server/db/billing.ts'
import { getDb } from '#/server/db/client.ts'
import { deleteOrganization, discardEmail } from '#/server/db/deletion.ts'
import {
  sendCandidateEmail,
  sendDueEmail,
  sendScheduledNow,
} from '#/server/db/emails.ts'
import { attachEmail } from '#/server/db/inbound.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import {
  applicationTable as application,
  auditLog,
  candidateTable,
  emailAttachment,
  emailMessage,
  file,
  jobMember,
  member,
  organization,
  subscription,
  user,
} from '#/server/db/schema.ts'
import type {
  ReceivedAttachment,
  ReceivedEmail,
} from '#/server/drivers/inbound/index.ts'
import { getInboundDriver } from '#/server/drivers/inbound/index.ts'
import { resendDriver } from '#/server/drivers/inbound/resend.ts'
import { getStorageDriver } from '#/server/drivers/storage/index.ts'
import { localDriver } from '#/server/drivers/storage/local.ts'
import { getEnv } from '#/server/env.ts'
import { createEmailQueue } from '#/server/jobs/email.ts'
import { createFileQueue, registerFileWorker } from '#/server/jobs/files.ts'
import {
  createInboundQueue,
  handleInboundWebhook,
  receiveEmail,
  registerInboundWorker,
} from '#/server/jobs/inbound.ts'
import { runtime } from '#/server/runtime.ts'
import { MAX_RECEIVED, noLongerListed } from '#/lib/application.ts'
import { deleteForGood } from '../../../test/deletion.ts'
import { asOwner, joinAsOwner } from '../../../test/viewer.ts'

// The rest of the driver is the real one.
const fetchEmail = vi.spyOn(resendDriver, 'fetchEmail')
const fetchFile = vi.spyOn(resendDriver, 'fetchFile')

const domain = 'reply.example.com'
const secret = 'whsec_plJ3nmyCDGBKInavdOK15jsl'
const pdf = Buffer.from('%PDF-1.7 a real one')
const token = (letter: string) => letter.repeat(32)
const replyTo = (letter: string) => `reply+${token(letter)}@${domain}`

let boss: PgBoss
let ada: string
let orgA: string
let orgB: string
/** Ann and Ben applied at A, Cleo at B. Their tokens are a, b and c. */
let ann: string
let ben: string
let cleo: string

beforeAll(async () => {
  boss = new PgBoss(process.env.DATABASE_URL!)
  await boss.start()
  await createEmailQueue(boss)
  await createFileQueue(boss)
  await createInboundQueue(boss)
})
afterAll(() => boss.stop())

async function apply(orgId: string, name: string, letter: string) {
  const jobId = await jobs.createJob(asOwner(orgId, ada), {
    ...newJob,
    title: `Job of ${name}`,
  })
  const { id } = await applications.createApplication(orgId, jobId, {
    fullName: name,
    email: `${name.toLowerCase()}@example.com`,
    phone: null,
    linkedinUrl: null,
    coverLetter: null,
    source: 'careers_page',
    consentGivenAt: new Date(),
    resume: null,
    answers: [],
  })
  await getDb()
    .update(application)
    .set({ replyToken: token(letter) })
    .where(eq(application.id, id))
  await getDb()
    .insert(emailMessage)
    .values({
      organizationId: orgId,
      applicationId: id,
      toCandidate: true,
      to: `${name.toLowerCase()}@example.com`,
      subject: 'Hello',
      body: 'Hello',
      status: 'sent',
      messageId: `<to-${name.toLowerCase()}@${domain}>`,
    })
  return id
}

/** One more application of Ann. */
async function applyAgain() {
  const jobId = await jobs.createJob(asOwner(orgA, ada), {
    ...newJob,
    title: 'Second job',
  })
  const { id } = await applications.createApplication(orgA, jobId, {
    fullName: 'Ann',
    email: 'ann@example.com',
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

beforeEach(async () => {
  fetchEmail.mockReset()
  fetchFile.mockReset().mockImplementation(async () => pdf)
  getEnv().STORAGE_LOCAL_PATH = mkdtempSync(join(tmpdir(), 'hirepug-inbound-'))
  vi.spyOn(console, 'error')
    .mockReset()
    .mockImplementation(() => {})
  Object.assign(getEnv(), {
    INBOUND_DOMAIN: domain,
    RESEND_WEBHOOK_SECRET: secret,
  })
  runtime.boss = boss
  await boss.deleteAllJobs('receive-email')
  await boss.deleteAllJobs('email')
  await getDb().delete(organization)
  await getDb().delete(user)
  const [first, second] = await getDb()
    .insert(organization)
    .values([
      { name: 'Acme', slug: 'acme' },
      { name: 'Other', slug: 'other' },
    ])
    .returning()
  ;[orgA, orgB] = [first!.id, second!.id]
  const [person] = await getDb()
    .insert(user)
    .values({ name: 'Ada', email: 'ada@x.com' })
    .returning()
  ada = person!.id
  await joinAsOwner(ada, orgA, orgB)
  ann = await apply(orgA, 'Ann', 'a')
  ben = await apply(orgA, 'Ben', 'b')
  cleo = await apply(orgB, 'Cleo', 'c')
})
afterEach(() => {
  Object.assign(getEnv(), {
    INBOUND_DOMAIN: undefined,
    RESEND_WEBHOOK_SECRET: undefined,
  })
})

const email = ({
  headers = {},
  ...changes
}: Partial<Omit<ReceivedEmail, 'headers'>> & {
  headers?: Record<string, string>
} = {}): ReceivedEmail => ({
  id: 'resend-1',
  receivedAt: new Date('2026-04-03T22:13:42Z'),
  recipients: [],
  from: 'ann@example.com',
  subject: 'Re: Hello',
  text: 'See you then',
  html: '',
  messageId: '<answer-1@mail.example>',
  attachments: [],
  ...changes,
  headers: new Map([
    ['from', 'Ann One <ann@example.com>'],
    ...Object.entries(headers),
  ]),
})

const isReceived = eq(emailMessage.direction, 'in')
const received = () => getDb().select().from(emailMessage).where(isReceived)
/** Receives an email. Returns the application that has it. */
async function receive(changes?: Parameters<typeof email>[0]) {
  fetchEmail.mockResolvedValueOnce(email(changes))
  await receiveEmail('resend-1')
  const rows = await received()
  expect(rows.length).toBeLessThan(2)
  return rows[0]?.applicationId
}
const queued = async () =>
  (
    await getDb().execute<{ name: string; data: unknown }>(
      sql`select name, data from pgboss.job where name in ('email', 'receive-email')`,
    )
  ).rows

describe('the webhook', () => {
  const event = (changes = {}, type = 'email.received') =>
    JSON.stringify({
      type,
      created_at: '2026-04-03T22:13:42.674Z',
      data: {
        email_id: 'resend-1',
        from: 'Ann One <ann@example.com>',
        to: [replyTo('a')],
        cc: [],
        bcc: [],
        received_for: [],
        message_id: '<answer-1@mail.example>',
        subject: 'Re: Hello',
        ...changes,
      },
    })
  const post = async (body: string, changes: Record<string, string> = {}) => {
    const id = 'msg_1'
    const timestamp = changes['svix-timestamp'] ?? String(Date.now() / 1000)
    const signature = createHmac(
      'sha256',
      Buffer.from(secret.slice('whsec_'.length), 'base64'),
    )
      .update(`${id}.${timestamp}.${body}`)
      .digest('base64')
    const { status } = await handleInboundWebhook(
      body,
      new Headers({
        'svix-id': id,
        'svix-timestamp': timestamp,
        'svix-signature': `v1,${signature}`,
        ...changes,
      }),
    )
    return status
  }

  it('does not exist without INBOUND_DOMAIN', async () => {
    getEnv().INBOUND_DOMAIN = undefined
    expect(await post(event())).toBe(404)
    expect(await queued()).toEqual([])
  })

  it("queues only the provider's id of the email", async () => {
    expect(await post(event())).toBe(200)
    expect(
      await post(
        event({ to: ['x@y.com'], cc: [`Any <any@REPLY.example.com>`] }),
      ),
    ).toBe(200)
    const job = { name: 'receive-email', data: { emailId: 'resend-1' } }
    expect(await queued()).toEqual([job, job])
  })

  it('refuses what is not signed, or not now', async () => {
    const seconds = Date.now() / 1000
    const attempts: Record<string, string>[] = [
      { 'svix-signature': '' },
      { 'svix-signature': 'v1,AAAA' },
      { 'svix-timestamp': String(seconds - 301) },
      { 'svix-timestamp': String(seconds + 301) },
      { 'svix-timestamp': '' },
      { 'svix-timestamp': 'x' },
    ]
    for (const changes of attempts) {
      expect(await post(event(), changes)).toBe(401)
    }
    expect(await queued()).toEqual([])
  })

  it('ignores other events, and emails for other domains', async () => {
    expect(await post(event({}, 'email.sent'))).toBe(200)
    for (const to of [
      ['any@example.com'],
      [`any@not${domain}`],
      [`any@${domain}.example`],
      [],
    ]) {
      expect(await post(event({ to }))).toBe(200)
    }
    expect(await queued()).toEqual([])
  })

  describe('about an email that did not arrive', () => {
    const undelivered = (record: unknown, type = 'email.bounced') =>
      event(
        {
          tags: { record },
          bounce: { type: 'Transient', message: 'ann@example.com is full' },
        },
        type,
      )
    const rows = () =>
      getDb().select().from(emailMessage).orderBy(emailMessage.id)
    const toAnn = async () =>
      (await rows()).find((row) => row.applicationId === ann)!

    it.each(['email.bounced', 'email.suppressed', 'email.failed'])(
      '%s marks that one only, and says nothing more',
      async (type) => {
        const { id } = await toAnn()
        const before = await rows()
        expect(await post(undelivered(id, type))).toBe(200)
        expect(await post(undelivered(id, type))).toBe(200)
        const after = await rows()
        expect(after).toEqual(
          before.map((row) =>
            row.id === id
              ? { ...row, status: 'failed', updatedAt: expect.any(Date) }
              : row,
          ),
        )
        const found = await applications.findApplication(asOwner(orgA), ann)
        expect(found!.emails).toMatchObject([{ status: 'failed' }])
        expect(await queued()).toEqual([])
        expect(await getDb().$count(auditLog)).toBe(0)
        expect(console.error).not.toHaveBeenCalled()
      },
    )

    it('changes nothing else', async () => {
      const { id } = await toAnn()
      const other = {
        organizationId: orgA,
        applicationId: ann,
        subject: 'x',
        body: 'x',
        status: 'sent' as const,
      }
      const others = await getDb()
        .insert(emailMessage)
        .values([
          { ...other, to: 'ada@x.com' },
          { ...other, to: '', direction: 'in' },
        ])
        .returning()
      const before = await rows()
      for (const body of [
        ...others.map((row) => undelivered(row.id)),
        undelivered(crypto.randomUUID()),
        undelivered('x'),
        undelivered(undefined),
        undelivered(id, 'email.delivered'),
        undelivered(id, 'email.complained'),
      ]) {
        expect(await post(body)).toBe(200)
      }
      const body = undelivered(id)
      expect(await post(body, { 'svix-signature': 'v1,AAAA' })).toBe(401)
      getEnv().INBOUND_DOMAIN = undefined
      expect(await post(body)).toBe(404)
      expect(await rows()).toEqual(before)
    })

    it('asks for another try when that cannot be saved', async () => {
      const { id } = await toAnn()
      await getDb().execute(
        sql`alter table email_message rename column status to gone`,
      )
      try {
        expect(await post(undelivered(id))).toBe(503)
      } finally {
        await getDb().execute(
          sql`alter table email_message rename column gone to status`,
        )
      }
      expect(await post(undelivered(id))).toBe(200)
      expect((await toAnn()).status).toBe('failed')
      expect(
        JSON.stringify(vi.mocked(console.error).mock.calls.map(String)),
      ).not.toContain('ann@')
    })
  })

  it('refuses what is not a readable event', async () => {
    for (const body of [
      'x',
      '[]',
      '{"type":"email.received"}',
      event({ email_id: undefined }),
    ]) {
      expect(await post(body)).toBe(400)
    }
    expect(await queued()).toEqual([])
  })

  it('asks for another try when the email cannot be queued', async () => {
    runtime.boss = undefined
    expect(await post(event())).toBe(503)
  })
})

describe('an answer goes to the application', () => {
  it.each([
    ['To', [replyTo('b')]],
    ['another place in the list', ['team@example.com', `Me <${replyTo('b')}>`]],
    ['capitals', [replyTo('b').toUpperCase()]],
  ])('of its token, in %s', async (_, recipients) => {
    expect(await receive({ recipients })).toBe(ben)
  })

  it.each([
    ['in-reply-to', '<to-ben@reply.example.com>'],
    ['references', '<to-ben@reply.example.com>'],
    ['references', '<to-ann@reply.example.com>\r\n <to-ben@reply.example.com>'],
    ['references', '<to-ben@reply.example.com> <unknown@x.com>'],
  ])('that %s names: %s', async (name, value) => {
    const recipients = [`reply+broken@${domain}`]
    expect(await receive({ recipients, headers: { [name]: value } })).toBe(ben)
  })

  it('of the token, when other headers name another', async () => {
    expect(
      await receive({
        recipients: [replyTo('a')],
        headers: {
          'in-reply-to': '<to-ben@reply.example.com>',
          references: '<to-cleo@reply.example.com>',
        },
      }),
    ).toBe(ann)
  })

  it('of the first token that exists', async () => {
    const recipients = [replyTo('f'), replyTo('b'), replyTo('a')]
    expect(await receive({ recipients })).toBe(ben)
  })

  it('and only in the company of what matched', async () => {
    await receive({
      from: 'ann@example.com',
      recipients: [replyTo('c'), replyTo('a')],
      headers: { 'in-reply-to': '<to-ann@reply.example.com>' },
    })
    expect(await received()).toMatchObject([
      { applicationId: cleo, organizationId: orgB },
    ])
    await getDb().delete(emailMessage).where(eq(emailMessage.direction, 'in'))
    await receive({ headers: { references: '<to-cleo@reply.example.com>' } })
    expect(await received()).toMatchObject([
      { applicationId: cleo, organizationId: orgB },
    ])
  })

  it('also when it is closed, and the company read-only', async () => {
    await applications.changeApplications(asOwner(orgA, ada), [ann], {
      action: 'reject',
    })
    getEnv().BILLING_ENABLED = true
    onTestFinished(() => {
      getEnv().BILLING_ENABLED = false
    })
    await getDb()
      .insert(subscription)
      .values({
        organizationId: orgA,
        plan: 'starter',
        trialEndsAt: new Date(0),
      })
    expect(await isReadOnly(orgA)).toBe(true)
    expect(await receive({ recipients: [replyTo('a')] })).toBe(ann)
  })
})

describe('an email is dropped', () => {
  it('when nothing matches, not even its sender', async () => {
    const from = 'stranger@example.com'
    expect(
      await receive({ from, recipients: [`hello@${domain}`] }),
    ).toBeUndefined()
    expect(
      await receive({
        from,
        // The token of an address at another domain says nothing.
        recipients: [replyTo('a').replace(domain, 'example.com')],
        headers: { 'in-reply-to': '<unknown@x.com>\0' },
      }),
    ).toBeUndefined()
  })

  it('when it answers an email to the team, or a received one', async () => {
    await getDb()
      .insert(emailMessage)
      .values([
        {
          organizationId: orgA,
          applicationId: ann,
          to: 'ada@x.com',
          subject: 'x',
          body: 'x',
          messageId: '<to-team@x.com>',
        },
        {
          organizationId: orgA,
          applicationId: ann,
          direction: 'in',
          to: '',
          subject: 'x',
          body: 'x',
          messageId: '<from-ann@x.com>',
        },
      ])
    for (const id of ['<to-team@x.com>', '<from-ann@x.com>']) {
      await receive({
        from: 'stranger@example.com',
        headers: { 'in-reply-to': id, references: id },
      })
    }
    expect(await received()).toHaveLength(1)
  })

  it.each([
    ['auto-submitted', 'auto-replied'],
    ['auto-submitted', 'Auto-Generated; type=x'],
    ['precedence', 'bulk'],
    ['precedence', 'List'],
  ])('with %s: %s', async (name, value) => {
    const recipients = [replyTo('a')]
    expect(
      await receive({ recipients, headers: { [name]: value } }),
    ).toBeUndefined()
  })

  it('but not with Auto-Submitted: No', async () => {
    expect(
      await receive({
        recipients: [replyTo('a')],
        headers: { 'auto-submitted': 'No', precedence: 'normal' },
      }),
    ).toBe(ann)
  })
})

it.each(['<answer-1@mail.example>', ''])(
  'the same email twice, with the id "%s", is stored once',
  async (messageId) => {
    fetchEmail.mockImplementation(async () =>
      email({ recipients: [replyTo('a')], messageId }),
    )
    await Promise.all([receiveEmail('resend-1'), receiveEmail('resend-1')])
    await receiveEmail('resend-1')
    expect(await received()).toMatchObject([
      { messageId: messageId || 'resend-1' },
    ])
  },
)

it('an answer to an email that was scheduled goes to its application', async () => {
  const viewer = asOwner(orgA, ada)
  await sendCandidateEmail(
    viewer,
    ann,
    { subject: 'x', body: 'x' },
    ada,
    new Date(Date.now() + 86_400_000),
  )
  const [waiting] = (await applications.findApplication(viewer, ann))!.emails
  await sendScheduledNow(viewer, ann, waiting!.id)
  const [sent] = (
    await getDb().execute<{ id: string }>(
      sql`select data->>'messageId' as id from pgboss.job where name = 'email'`,
    )
  ).rows
  await receive({ headers: { 'in-reply-to': sent!.id } })
  expect(await received()).toMatchObject([{ applicationId: ann }])
})

it('an answer does not stop an email that waits, which stays below it', async () => {
  const viewer = asOwner(orgA, ada)
  await sendCandidateEmail(
    viewer,
    ann,
    { subject: 'Later', body: 'x' },
    ada,
    new Date(Date.now() + 86_400_000),
  )
  await receive({
    recipients: [replyTo('a')],
    subject: 'Answer',
    receivedAt: new Date(),
  })
  // The newest first.
  const listed = async () =>
    (await applications.findApplication(viewer, ann))!.emails
  const [waiting, ...before] = await listed()
  expect(waiting).toMatchObject({ subject: 'Later', status: 'scheduled' })
  expect(before[0]!.subject).toBe('Answer')
  await getDb()
    .update(emailMessage)
    .set({ scheduledFor: sql`now()` })
    .where(eq(emailMessage.id, waiting!.id))
  await sendDueEmail(waiting!.id)
  expect(await listed()).toMatchObject([
    { subject: 'Later', status: 'queued' },
    { subject: 'Answer' },
    { subject: 'Hello' },
  ])
})

describe('the team hears of an answer', () => {
  /** Who got an email about it, in the order of the alphabet. */
  const notified = async () =>
    (
      await getDb().execute<{ to: string }>(
        sql`select data->>'to' as to from pgboss.job where name = 'email' order by 1`,
      )
    ).rows.map((row) => row.to)
  const jobOf = async (applicationId: string) =>
    (await applications.findApplication(asOwner(orgA), applicationId))!.job.id
  /** Someone on Ann's job, and the id of an email they sent her. */
  async function colleague(
    name: string,
    role: 'lead' | 'full_access' | 'can_hire' | 'can_review' = 'can_hire',
  ) {
    const [person] = await getDb()
      .insert(user)
      .values({ name, email: `${name.toLowerCase()}@x.com` })
      .returning()
    const userId = person!.id
    await getDb()
      .insert(member)
      .values({ organizationId: orgA, userId, role: 'member' })
    await getDb()
      .insert(jobMember)
      .values({ organizationId: orgA, jobId: await jobOf(ann), userId, role })
    return userId
  }
  const wrote = (sentBy: string, messageId: string, sendAs?: string) =>
    getDb().insert(emailMessage).values({
      organizationId: orgA,
      applicationId: ann,
      toCandidate: true,
      sentBy,
      sendAs,
      to: 'ann@example.com',
      subject: 'Hello',
      body: 'Hello',
      status: 'sent',
      messageId,
    })
  const answer = (changes: Parameters<typeof email>[0] = {}) =>
    receive({ recipients: [replyTo('a')], ...changes })

  it('the lead and whoever wrote the email, with nothing from the answer', async () => {
    await wrote(await colleague('Bea'), '<bea@x.com>')
    await wrote(await colleague('Cem'), '<cem@x.com>')
    await answer({
      from: 'Ann@Example.com',
      subject: 'Secret subject',
      text: 'Secret text',
      headers: {
        from: 'Secret name <Ann@Example.com>',
        'in-reply-to': '<bea@x.com>',
      },
    })
    expect(await notified()).toEqual(['ada@x.com', 'bea@x.com'])
    const mail = JSON.stringify(await queued())
    expect(mail).toContain('New answer from Ann: Job of Ann')
    expect(mail).toContain(
      `http://localhost:3000/dashboard/applications/${ann}?tab=emails#timeline`,
    )
    expect(mail).not.toMatch(/secret|ann@example|a{32}/i)
  })

  it('also the person whose name it carries, each once', async () => {
    const bea = await colleague('Bea')
    const cem = await colleague('Cem')
    const hear = async (sentBy: string, sendAs: string) => {
      const messageId = `<${crypto.randomUUID()}@x.com>`
      await wrote(sentBy, messageId, sendAs)
      await boss.deleteAllJobs('email')
      await getDb().delete(emailMessage).where(eq(emailMessage.direction, 'in'))
      await answer({ headers: { 'in-reply-to': messageId } })
      return notified()
    }
    expect(await hear(bea, cem)).toEqual([
      'ada@x.com',
      'bea@x.com',
      'cem@x.com',
    ])
    expect(await hear(bea, ada)).toEqual(['ada@x.com', 'bea@x.com'])
    // The last one to her, when it answers none.
    await boss.deleteAllJobs('email')
    await getDb().delete(emailMessage).where(eq(emailMessage.direction, 'in'))
    await wrote(cem, '<last@x.com>', bea)
    await answer()
    expect(await notified()).toEqual(['ada@x.com', 'bea@x.com', 'cem@x.com'])
    await getDb().delete(jobMember).where(eq(jobMember.userId, cem))
    expect(await hear(bea, cem)).toEqual(['ada@x.com', 'bea@x.com'])
  })

  it('whose answer it is, only when the address fits', async () => {
    await answer({ from: 'other@example.com' })
    const mail = JSON.stringify(await queued())
    expect(mail).toContain('New answer about Ann: Job of Ann')
    expect(mail).not.toContain('other@example.com')
  })

  it('whoever wrote last, when it answers an automatic email or none', async () => {
    await wrote(await colleague('Bea'), '<bea@x.com>')
    await wrote(await colleague('Cem'), '<cem@x.com>')
    // Automatic, but it also refers to one of a colleague.
    await answer({
      headers: {
        'in-reply-to': '<to-ann@reply.example.com>',
        references: '<bea@x.com> <to-ann@reply.example.com>',
      },
    })
    expect(await notified()).toEqual(['ada@x.com', 'cem@x.com'])
    await boss.deleteAllJobs('email')
    await getDb().delete(emailMessage).where(eq(emailMessage.direction, 'in'))
    await answer()
    expect(await notified()).toEqual(['ada@x.com', 'cem@x.com'])
  })

  it('not of an email that was scheduled or canceled', async () => {
    await wrote(await colleague('Bea'), '<bea@x.com>')
    const cem = await colleague('Cem')
    for (const status of ['scheduled', 'canceled', 'not_sent'] as const)
      await getDb().insert(emailMessage).values({
        organizationId: orgA,
        applicationId: ann,
        toCandidate: true,
        sentBy: cem,
        to: 'ann@example.com',
        subject: 'Later',
        body: 'Later',
        status,
      })
    await answer()
    expect(await notified()).toEqual(['ada@x.com', 'bea@x.com'])
  })

  it('once, when the lead wrote it', async () => {
    await wrote(ada, '<ada@x.com>')
    await answer({ headers: { 'in-reply-to': '<ada@x.com>' } })
    expect(await notified()).toEqual(['ada@x.com'])
  })

  it('but not someone who can no longer read it', async () => {
    const bea = await colleague('Bea', 'can_review')
    const cem = await colleague('Cem')
    const dan = await colleague('Dan')
    await getDb().delete(jobMember).where(eq(jobMember.userId, cem))
    await getDb().delete(jobMember).where(eq(jobMember.userId, dan))
    await getDb().delete(member).where(eq(member.userId, dan))
    for (const [index, id] of [bea, cem, dan].entries()) {
      await wrote(id, `<${index}@x.com>`)
      fetchEmail.mockResolvedValueOnce(
        email({
          recipients: [replyTo('a')],
          messageId: `<answer-${index}@x.com>`,
          headers: { 'in-reply-to': `<${index}@x.com>` },
        }),
      )
      await receiveEmail('resend-1')
    }
    expect(await notified()).toEqual(['ada@x.com', 'ada@x.com', 'ada@x.com'])
  })

  it('at most ten times in 24 hours, also at once', async () => {
    const receiveMany = async (from: number, count: number, hour: number) => {
      for (let index = from; index < from + count; index++) {
        fetchEmail.mockResolvedValueOnce(
          email({
            recipients: [replyTo('a')],
            messageId: `<answer-${index}@x.com>`,
            receivedAt: new Date(Date.UTC(2026, 3, 3, hour)),
          }),
        )
      }
      await Promise.all(
        Array.from({ length: count }, () => receiveEmail('resend-1')),
      )
    }
    await receiveMany(0, 8, 1)
    await receiveMany(8, 6, 2)
    expect(await notified()).toHaveLength(10)
    const rows = await received()
    expect(rows).toHaveLength(14)
    expect(rows.every((row) => row.readAt === null)).toBe(true)
    // Those of another application count for themselves.
    fetchEmail.mockResolvedValueOnce(
      email({ recipients: [replyTo('b')], messageId: '<ben@x.com>' }),
    )
    await receiveEmail('resend-1')
    expect(await notified()).toHaveLength(11)
    // The next day.
    await receiveMany(14, 1, 27)
    expect(await notified()).toHaveLength(12)
  })

  it('once, when it is delivered twice, and not when it is dropped', async () => {
    fetchEmail.mockImplementation(async () =>
      email({ recipients: [replyTo('a')] }),
    )
    await Promise.all([receiveEmail('resend-1'), receiveEmail('resend-1')])
    await receiveEmail('resend-1')
    expect(await notified()).toEqual(['ada@x.com'])
    fetchEmail.mockImplementation(async () =>
      email({
        recipients: [replyTo('a')],
        messageId: '<other@x.com>',
        headers: { precedence: 'bulk' },
      }),
    )
    await receiveEmail('resend-1')
    expect(await notified()).toEqual(['ada@x.com'])
  })
})

const attachment = (
  name: string,
  changes: Partial<ReceivedAttachment> = {},
): ReceivedAttachment => ({
  id: name,
  name,
  type: 'application/pdf',
  size: 100,
  ...changes,
})
const inStorage = () =>
  readdirSync(getEnv().STORAGE_LOCAL_PATH, {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
const nothingSaved = async () => {
  expect(inStorage()).toEqual([])
  expect(await getDb().$count(file)).toBe(0)
}

describe('attachments', () => {
  const answer = (...attachments: ReceivedAttachment[]) =>
    email({ recipients: [replyTo('a')], attachments })
  /** The database refuses to store it: its id is too long for the index. */
  const unstorable = (...attachments: ReceivedAttachment[]) => ({
    ...answer(...attachments),
    messageId: '',
    id: randomBytes(5000).toString('hex'),
  })
  /** What the page shows. */
  const shown = async () => {
    const found = await applications.findApplication(asOwner(orgA), ann)
    return found!.emails
      .filter((row) => row.direction === 'in')
      .map((row) =>
        row.attachments.map(({ size: _, ...shownFile }) => shownFile),
      )
  }
  const teamEmails = async () =>
    (await queued()).filter((row) => row.name === 'email')

  it('that are documents are saved, and the others named, in their order', async () => {
    const docx = Buffer.from('PK\x03\x04 word/document.xml', 'latin1')
    const contents: Record<string, Buffer | undefined> = {
      'false.pdf': Buffer.from('<script>'),
      'cv.docx': docx,
      // What the driver answers when it is larger than the email says.
      'larger.pdf': undefined,
      'empty.pdf': Buffer.alloc(0),
    }
    fetchFile.mockImplementation(async (_, id) =>
      id in contents ? contents[id] : pdf,
    )
    const saved = [
      attachment('cv.pdf'),
      attachment('b.PDF', { type: 'application/octet-stream' }),
      attachment('c.pdf', { type: 'Application/PDF; name="c.pdf"' }),
      attachment('cv.docx', { type: '' }),
    ]
    const refused = [
      attachment('false.pdf'),
      attachment('photo.png', { type: 'image/png' }),
      attachment('all.zip', { type: 'application/zip' }),
      attachment('image.pdf', { type: 'image/png' }),
      attachment('large.pdf', { size: 10 * 1024 * 1024 + 1 }),
      attachment('larger.pdf'),
      attachment('empty.pdf'),
      attachment('', { id: 'x' }),
    ]
    const [first, ...others] = saved
    fetchEmail.mockResolvedValueOnce(answer(first!, ...refused, ...others))
    await receiveEmail('resend-1', true)
    const id = expect.any(String)
    expect(await shown()).toEqual([
      [
        { name: 'cv.pdf', fileId: id, notFetched: false },
        ...refused.map(({ name }) => ({
          name: name || 'Unnamed file',
          fileId: null,
          notFetched: false,
        })),
        ...others.map(({ name }) => ({ name, fileId: id, notFetched: false })),
      ],
    ])
    const files = await getDb().select().from(file)
    expect(
      files.map((row) => [row.originalName, row.mimeType, row.sizeBytes]),
    ).toEqual([
      ['cv.pdf', 'application/pdf', pdf.length],
      ['b.PDF', 'application/pdf', pdf.length],
      ['c.pdf', 'application/pdf', pdf.length],
      [
        'cv.docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        docx.length,
      ],
    ])
    expect(files.every((row) => row.organizationId === orgA)).toBe(true)
    expect(
      Buffer.from((await getStorageDriver().get(files[0]!.storageKey))!),
    ).toEqual(pdf)
    expect(inStorage()).toHaveLength(4)
    // Not downloaded, because their name or size already refuses them.
    const fetched = fetchFile.mock.calls.map(([, fileId]) => fileId)
    for (const name of ['photo.png', 'all.zip', 'large.pdf', 'x']) {
      expect(fetched).not.toContain(name)
    }
  })

  it('have no company in the name of the stored file', async () => {
    fetchEmail.mockResolvedValueOnce(answer(attachment('cv.pdf')))
    await receiveEmail('resend-1')
    const [saved] = await getDb().select().from(file)
    expect(saved!.storageKey).toMatch(/^attachments\/[0-9a-f-]{36}\.pdf$/)
    const found = await applications.findFileForUser(ada, saved!.id)
    const content = await getStorageDriver().get(found!.storageKey)
    expect(Buffer.from(content!)).toEqual(pdf)
  })

  it('are saved up to 20, and listed up to 100', async () => {
    fetchEmail.mockResolvedValueOnce(
      answer(
        attachment('photo.png'),
        ...Array.from({ length: 110 }, (_, index) =>
          attachment(`${index + 1}.pdf`),
        ),
      ),
    )
    await receiveEmail('resend-1', true)
    const [list] = await shown()
    expect(list).toHaveLength(100)
    expect(list!.some((row) => row.notFetched)).toBe(false)
    expect(list!.filter((row) => row.fileId).map((row) => row.name)).toEqual(
      Array.from({ length: 20 }, (_, index) => `${index + 1}.pdf`),
    )
    expect(inStorage()).toHaveLength(20)
    expect(fetchFile).toHaveBeenCalledTimes(20)
  })

  it.each([
    ['<b>cv</b>.pdf', '<b>cv</b>.pdf'],
    ['a\u202Efdp.exe\u2066.pdf', 'afdp.exe.pdf'],
    [' my\r\n  c\0v\x07.pdf ', 'my cv.pdf'],
    [`${'x'.repeat(300)}.pdf`, `${'x'.repeat(196)}.pdf`],
    // No half emoji where it is cut, and a whole one stays.
    [`a😀${'b'.repeat(195)}.pdf`, `${'b'.repeat(195)}.pdf`],
    [`a😀${'b'.repeat(194)}.pdf`, `😀${'b'.repeat(194)}.pdf`],
    [`${replyTo('a')}.pdf`, `reply@${domain}.pdf`],
    // Not put together again by what is taken out.
    [`rep\0ly+aaaa\u202E${'a'.repeat(28)}@x.com.pdf`, 'reply@x.com.pdf'],
    // Nor cut so that only the start is lost.
    [
      `reply+${token('a')}${'x'.repeat(170)}.pdf`,
      `reply${'x'.repeat(170)}.pdf`,
    ],
    ['\u202E\n', 'Unnamed file'],
  ])('have a harmless name: %j', async (name, expected) => {
    fetchEmail.mockResolvedValueOnce(answer(attachment(name)))
    await receiveEmail('resend-1')
    const [list] = await shown()
    expect(list).toMatchObject([{ name: expected }])
  })

  it('are saved once when the email is delivered twice', async () => {
    fetchEmail.mockImplementation(async () =>
      answer(attachment('a.pdf'), attachment('b.pdf')),
    )
    await Promise.all([receiveEmail('resend-1'), receiveEmail('resend-1')])
    fetchFile.mockClear()
    await receiveEmail('resend-1')
    expect(fetchFile).not.toHaveBeenCalled()
    expect(await getDb().$count(emailMessage, isReceived)).toBe(1)
    expect(await getDb().$count(emailAttachment)).toBe(2)
    expect(await getDb().$count(file)).toBe(2)
    expect(inStorage()).toHaveLength(2)
  })

  it('are not fetched for an email that is dropped', async () => {
    for (const changes of [
      { recipients: [replyTo('a')], headers: { precedence: 'bulk' } },
      { recipients: [replyTo('f')] },
    ]) {
      fetchEmail.mockResolvedValueOnce(
        email({ ...changes, attachments: [attachment('cv.pdf')] }),
      )
      await receiveEmail('resend-1')
    }
    expect(fetchFile).not.toHaveBeenCalled()
    await nothingSaved()
  })

  it.each([
    [
      'fetched',
      () =>
        fetchFile
          .mockResolvedValueOnce(pdf)
          .mockRejectedValueOnce(new Error('Resend: no file (HTTP 500)')),
    ],
    [
      'stored',
      () => {
        const put = localDriver.put
        const spy = vi
          .spyOn(localDriver, 'put')
          .mockImplementationOnce(put)
          .mockImplementationOnce(async (...all) => {
            // Written, but the answer was lost.
            await put(...all)
            spy.mockRestore()
            throw new Error('disk')
          })
      },
    ],
  ])(
    'that cannot be %s are tried again, and left out in the end',
    async (_, fail) => {
      fetchEmail.mockImplementation(async () =>
        answer(attachment('Secret a.pdf'), attachment('Secret b.pdf')),
      )
      fail()
      await expect(receiveEmail('resend-1')).rejects.toThrow(
        /^Could not receive an email\.$/,
      )
      expect(await received()).toEqual([])
      expect(await teamEmails()).toEqual([])
      await nothingSaved()

      await receiveEmail('resend-1')
      expect(await shown()).toEqual([
        [
          {
            name: 'Secret a.pdf',
            fileId: expect.any(String),
            notFetched: false,
          },
          {
            name: 'Secret b.pdf',
            fileId: expect.any(String),
            notFetched: false,
          },
        ],
      ])
      expect(inStorage()).toHaveLength(2)
      expect(await teamEmails()).toHaveLength(1)

      await getDb().delete(emailMessage).where(isReceived)
      fetchEmail.mockResolvedValueOnce(
        answer(
          attachment('Secret a.pdf'),
          attachment('Secret b.pdf'),
          attachment('Secret c.pdf'),
        ),
      )
      fail()
      await receiveEmail('resend-1', true)
      expect(await shown()).toEqual([
        [
          {
            name: 'Secret a.pdf',
            fileId: expect.any(String),
            notFetched: false,
          },
          { name: 'Secret b.pdf', fileId: null, notFetched: true },
          {
            name: 'Secret c.pdf',
            fileId: expect.any(String),
            notFetched: false,
          },
        ],
      ])
      expect(await received()).toMatchObject([{ body: 'See you then' }])
      expect(await teamEmails()).toHaveLength(2)
      expect(
        JSON.stringify(vi.mocked(console.error).mock.calls.map(String)),
      ).not.toMatch(/secret|example\.com|a{32}/i)
    },
  )

  it('are deleted again when the email cannot be stored', async () => {
    let during = 0
    fetchFile.mockImplementation(async () => {
      during = inStorage().length
      return pdf
    })
    fetchEmail.mockResolvedValueOnce(
      unstorable(attachment('a.pdf'), attachment('b.pdf')),
    )
    await expect(receiveEmail('resend-1')).rejects.toThrow()
    expect(during).toBe(1)
    await nothingSaved()
  })

  it('are deleted again when the candidate goes in the meantime', async () => {
    const { candidate } = (await applications.findApplication(
      asOwner(orgA),
      ann,
    ))!
    fetchFile.mockResolvedValueOnce(pdf).mockImplementationOnce(async () => {
      await deleteForGood(orgA, ada, candidate.id)
      return pdf
    })
    fetchEmail.mockResolvedValueOnce(
      answer(attachment('a.pdf'), attachment('b.pdf')),
    )
    await receiveEmail('resend-1')
    expect(await received()).toEqual([])
    await nothingSaved()
  })

  describe('when the database is lost', () => {
    /** Fails in some of the transactions that follow, counted from 1. */
    function lose(when: Record<number, 'before' | 'while' | 'after'>) {
      const db = getDb()
      const transaction = db.transaction.bind(db)
      let count = 0
      const ended: Promise<unknown>[] = []
      const spy = vi
        .spyOn(db, 'transaction')
        .mockImplementation(async (run, config) => {
          const moment = when[++count]
          const lost = new Error('Connection terminated')
          if (moment === 'before') throw lost
          if (moment !== 'while') {
            const result = await transaction(run, config)
            if (moment === 'after') throw lost
            return result
          }
          return new Promise((_, reject) => {
            const end = transaction(async (tx) => {
              const result = await run(tx)
              reject(lost)
              await new Promise((resolve) => setTimeout(resolve, 300))
              return result
            }, config)
            end.catch(reject)
            ended.push(end)
          })
        })
      // It goes on after what it was lost for. The test fails when it does.
      onTestFinished(async () => {
        spy.mockRestore()
        await Promise.all(ended)
      })
    }
    const receiveTwoFiles = async () => {
      fetchEmail.mockResolvedValueOnce(
        answer(attachment('Secret a.pdf'), attachment('Secret b.pdf')),
      )
      await receiveEmail('resend-1')
    }
    const expectNothingPrivate = () =>
      expect(
        JSON.stringify(vi.mocked(console.error).mock.calls.map(String)),
      ).not.toMatch(/secret|example\.com|hello|see you|a{32}/i)

    // First it looks for the receiver, then it stores the email.
    it.each(['after', 'while'] as const)(
      'stay with an email that was stored: %s it was saved',
      async (moment) => {
        lose({ 2: moment })
        await expect(receiveTwoFiles()).rejects.toThrow()
        expect(await received()).toHaveLength(1)
        expect(inStorage()).toHaveLength(2)

        await receiveTwoFiles()
        expect(await received()).toHaveLength(1)
        expect(await teamEmails()).toHaveLength(1)
        const files = await getDb().select().from(file)
        expect(files).toHaveLength(2)
        for (const { storageKey } of files) {
          const content = await getStorageDriver().get(storageKey)
          expect(Buffer.from(content!)).toEqual(pdf)
        }
        expect(inStorage()).toHaveLength(2)
        expectNothingPrivate()
      },
    )

    it('stay with an email that was stored for another company', async () => {
      fetchFile.mockImplementationOnce(async () => {
        await getDb().delete(application).where(eq(application.id, ann))
        return pdf
      })
      fetchEmail.mockResolvedValueOnce(
        email({
          recipients: [replyTo('a'), replyTo('c')],
          attachments: [attachment('Secret a.pdf')],
        }),
      )
      lose({ 2: 'while' })
      await expect(receiveEmail('resend-1')).rejects.toThrow()
      expect(await received()).toMatchObject([{ organizationId: orgB }])
      expect(inStorage()).toHaveLength(1)
    })

    it('are deleted when the email was not stored', async () => {
      lose({ 2: 'before' })
      await expect(receiveTwoFiles()).rejects.toThrow()
      await nothingSaved()
    })

    it('stay when it cannot look for the email, and the log has their keys', async () => {
      lose({ 2: 'before', 3: 'before' })
      await expect(receiveTwoFiles()).rejects.toThrow()
      expect(await received()).toEqual([])
      const kept = inStorage()
      expect(kept).toHaveLength(2)
      const log = String(vi.mocked(console.error).mock.calls)
      for (const path of kept) {
        expect(log).toContain(
          path.slice(getEnv().STORAGE_LOCAL_PATH.length + 1),
        )
      }
      expectNothingPrivate()
    })
  })

  it.each([
    [
      'was dropped',
      async () => {
        const found = await applications.findApplication(asOwner(orgA), ann)
        fetchFile.mockImplementationOnce(async () => {
          await deleteForGood(orgA, ada, found!.candidate.id)
          return pdf
        })
      },
    ],
    [
      'could not be stored',
      () => {
        fetchEmail
          .mockReset()
          .mockResolvedValueOnce(unstorable(attachment('Secret.pdf')))
      },
    ],
    [
      'has a file that was saved in part',
      () => {
        const put = localDriver.put
        const spy = vi
          .spyOn(localDriver, 'put')
          .mockImplementationOnce(async (...all) => {
            await put(...all)
            throw new Error('disk')
          })
        onTestFinished(() => spy.mockRestore())
      },
    ],
  ])(
    'are deleted later when that fails, of an email that %s',
    async (_, prepare) => {
      await boss.deleteAllJobs('delete-files')
      fetchEmail.mockResolvedValueOnce(answer(attachment('Secret.pdf')))
      await prepare()
      const remove = vi
        .spyOn(localDriver, 'delete')
        .mockRejectedValueOnce(new Error('disk'))
      onTestFinished(() => remove.mockRestore())
      await receiveEmail('resend-1').catch(() => {})

      const [path, ...others] = inStorage()
      expect(others).toEqual([])
      const key = path!.slice(getEnv().STORAGE_LOCAL_PATH.length + 1)
      const { rows } = await getDb().execute(
        sql`select data from pgboss.job where name = 'delete-files'`,
      )
      expect(rows).toEqual([{ data: { keys: [key] } }])
      expect(String(vi.mocked(console.error).mock.calls)).not.toContain(
        'could not delete',
      )

      const worker = new PgBoss(process.env.DATABASE_URL!)
      await worker.start()
      onTestFinished(() => worker.stop())
      await registerFileWorker(worker)
      await expect.poll(inStorage, { timeout: 10_000 }).toEqual([])
    },
    25_000,
  )

  it('are named in the log when they cannot be deleted later either', async () => {
    const remove = vi
      .spyOn(localDriver, 'delete')
      .mockRejectedValueOnce(new Error('disk'))
    const send = vi.spyOn(boss, 'send').mockRejectedValueOnce(new Error('gone'))
    onTestFinished(() => {
      remove.mockRestore()
      send.mockRestore()
    })
    fetchEmail.mockResolvedValueOnce(unstorable(attachment('Secret.pdf')))
    await expect(receiveEmail('resend-1')).rejects.toThrow()
    const [path] = inStorage()
    expect(console.error).toHaveBeenCalledWith(
      `[storage] could not delete ${path!.slice(getEnv().STORAGE_LOCAL_PATH.length + 1)}`,
    )
  })
})

it('the fake driver reads an email from its id, and asks nobody', async () => {
  const request = vi.spyOn(globalThis, 'fetch')
  Object.assign(getEnv(), { INBOUND_DRIVER: 'fake' })
  onTestFinished(() => {
    Object.assign(getEnv(), { INBOUND_DRIVER: 'resend' })
    request.mockRestore()
  })
  const id = Buffer.from(
    JSON.stringify({
      created_at: '2026-04-03T22:13:42Z',
      from: 'ann@example.com',
      to: [replyTo('a')],
      subject: 'Hi',
      text: 'Fake',
      message_id: '<fake@x.com>',
      headers: { From: 'Ann <ann@example.com>' },
      attachments: [
        {
          id: '1',
          filename: 'cv.pdf',
          content_type: 'application/pdf',
          content: pdf.toString('base64'),
        },
      ],
    }),
  ).toString('base64url')
  expect(getInboundDriver()).not.toBe(resendDriver)
  await receiveEmail(id)
  expect(await received()).toMatchObject([
    { applicationId: ann, body: 'Fake', fromName: 'Ann' },
  ])
  const [saved] = await getDb().select().from(file)
  const path = join(getEnv().STORAGE_LOCAL_PATH, saved!.storageKey)
  expect(readFileSync(path)).toEqual(pdf)
  expect(request).not.toHaveBeenCalled()
})

describe('what is stored', () => {
  const store = async (changes: Parameters<typeof email>[0]) => {
    await receive({ recipients: [replyTo('a')], ...changes })
    const [row] = await received()
    return row!
  }

  it('is who wrote what and when, and never the token', async () => {
    const row = await store({
      from: 'Someone <real@example.com>',
      text: `Yes!\r\n\r\nTo: ${replyTo('a')}`,
      headers: {
        from: '"One, \\"Ann\\"" <ann@example.com>',
        'in-reply-to': '<to-ann@reply.example.com>',
      },
    })
    expect(row).toMatchObject({
      organizationId: orgA,
      fromAddress: 'real@example.com',
      fromName: 'One, "Ann"',
      subject: 'Re: Hello',
      body: `Yes!\n\nTo: reply@${domain}`,
      messageId: '<answer-1@mail.example>',
      inReplyTo: '<to-ann@reply.example.com>',
      createdAt: new Date('2026-04-03T22:13:42Z'),
      sentBy: null,
      toCandidate: false,
    })
    expect(JSON.stringify(row)).not.toContain(token('a'))
  })

  it('has no name, subject or text when the email has none', async () => {
    expect(
      await store({
        subject: ' ',
        text: ' \n',
        headers: { from: 'ann@example.com' },
      }),
    ).toMatchObject({
      fromName: null,
      fromAddress: 'ann@example.com',
      subject: '',
      body: '',
    })
  })

  it('is the text of the HTML when the text part is blank', async () => {
    const html = '<style>p{}</style><p>Hi &amp; bye</p><script>x()</script>'
    expect(await store({ text: '\n', html })).toMatchObject({
      body: 'Hi & bye',
    })
  })

  it('has no NUL characters, and a limit', async () => {
    const row = await store({
      from: 'an\0n@example.com',
      subject: `a\0b${'s'.repeat(5000)}`,
      text: `a\0b${'x'.repeat(100_000)}`,
      messageId: `<${'m'.repeat(5000)}@x.com>`,
      headers: { from: `A\0nn${'n'.repeat(5000)} <ann@example.com>` },
    })
    expect(row.body).toBe(`ab${'x'.repeat(99_998)}…`)
    expect(row.subject).toMatch(/^abs+…$/)
    expect(row.fromName).toMatch(/^Annn+…$/)
    expect(row.fromAddress).toBe('ann@example.com')
    // Too long for the index.
    expect(row.messageId).toBe('resend-1')
  })
})

describe('the job', () => {
  it('fails without personal data, and stores the email once later', async () => {
    const log = vi.mocked(console.error)
    fetchEmail
      .mockRejectedValueOnce(new Error('Resend: HTTP 500'))
      // A failure of the database, whose query has the email in it.
      .mockResolvedValueOnce(
        email({ recipients: [replyTo('a')], receivedAt: new Date(NaN) }),
      )
      .mockResolvedValue(email({ recipients: [replyTo('a')] }))
    for (let count = 0; count < 2; count++) {
      await expect(receiveEmail('resend-1')).rejects.toThrow(
        /^Could not receive an email\.$/,
      )
    }
    expect(log).toHaveBeenCalledTimes(2)
    expect(
      JSON.stringify(log.mock.calls.map((call) => call.map(String))),
    ).not.toMatch(/example\.com|Hello|See you|a{32}/)
    await receiveEmail('resend-1')
    await receiveEmail('resend-1')
    expect(await received()).toHaveLength(1)
  })

  it('leaves out a file that fails only at its last attempt', async () => {
    fetchEmail.mockImplementation(async (id) =>
      email({
        id,
        recipients: [replyTo('a')],
        messageId: `<${id}@x.com>`,
        attachments: [
          { id: '1', name: 'cv.pdf', type: 'application/pdf', size: 1 },
        ],
      }),
    )
    fetchFile.mockRejectedValue(new Error('Resend: no file (HTTP 500)'))
    await boss.send('receive-email', { emailId: 'last' }, { retryLimit: 0 })
    await boss.send('receive-email', { emailId: 'again' }, { retryDelay: 60 })
    const worker = new PgBoss(process.env.DATABASE_URL!)
    await worker.start()
    await registerInboundWorker(worker)
    await expect
      .poll(
        async () =>
          (
            await getDb().execute(
              sql`select data->>'emailId' as id, state from pgboss.job where name = 'receive-email'`,
            )
          ).rows,
        { timeout: 10_000 },
      )
      .toEqual([{ id: 'again', state: 'retry' }])
    expect(await received()).toMatchObject([{ messageId: '<last@x.com>' }])
    await worker.stop()
  }, 25_000)

  it('is tried again, and leaves nothing in the queue', async () => {
    fetchEmail
      .mockRejectedValueOnce(new Error('Resend: HTTP 500'))
      .mockResolvedValue(email({ recipients: [replyTo('a')] }))
    await boss.send('receive-email', { emailId: 'resend-1' })
    const worker = new PgBoss(process.env.DATABASE_URL!)
    await worker.start()
    await registerInboundWorker(worker)
    const state = async () =>
      (
        await getDb().execute(
          sql`select state, retry_limit from pgboss.job where name = 'receive-email'`,
        )
      ).rows
    await expect
      .poll(state, { timeout: 10_000 })
      .toEqual([{ state: 'retry', retry_limit: 10 }])
    // Not a minute later.
    await getDb().execute(
      sql`update pgboss.job set start_after = now() where name = 'receive-email'`,
    )
    await expect.poll(state, { timeout: 10_000 }).toEqual([])
    expect(await received()).toHaveLength(1)
    await worker.stop()
  }, 25_000)
})

describe('an email that comes in during a deletion', () => {
  const answer = () =>
    email({
      recipients: [replyTo('a')],
      headers: { 'in-reply-to': '<to-ann@reply.example.com>' },
    })
  const removeAnn = async () => {
    const found = await applications.findApplication(asOwner(orgA), ann)
    await deleteForGood(orgA, ada, found!.candidate.id)
  }

  it('is dropped when the candidate goes while it is fetched', async () => {
    fetchEmail.mockImplementationOnce(async () => {
      await removeAnn()
      return answer()
    })
    await receiveEmail('resend-1')
    expect(await received()).toEqual([])
  })

  it.each([
    ['candidate', removeAnn],
    ['organization', () => deleteOrganization(orgA, 'Acme')],
  ])('leaves nothing when it is stored at that moment: %s', async (_, run) => {
    fetchEmail.mockImplementation(async () => answer())
    await Promise.all([
      run(),
      ...Array.from({ length: 5 }, () => receiveEmail('resend-1')),
    ])
    expect(await received()).toEqual([])
  })
})

describe('the limit of received emails', () => {
  const HOUR = 3_600_000
  const ago = (hours: number) => new Date(Date.now() - hours * HOUR)
  /** Stores emails that were received some hours ago. */
  const stored = (hours: number[], applicationId = ann) =>
    getDb()
      .insert(emailMessage)
      .values(
        hours.map((hour) => ({
          organizationId: orgA,
          applicationId,
          direction: 'in' as const,
          status: 'sent' as const,
          to: '',
          subject: 'Before',
          body: 'x',
          createdAt: ago(hour),
        })),
      )
  const times = (count: number, hour: number) =>
    Array.from({ length: count }, () => hour)
  /** Another application of Ann, with the token d. */
  async function second() {
    const id = await applyAgain()
    await getDb()
      .update(application)
      .set({ replyToken: token('d') })
      .where(eq(application.id, id))
    return id
  }
  let sent = 0
  async function arrive(changes: Parameters<typeof email>[0] = {}) {
    fetchEmail.mockResolvedValueOnce(
      email({
        recipients: [replyTo('a')],
        messageId: `<limit-${++sent}@x.com>`,
        receivedAt: new Date(),
        attachments: [attachment('cv.pdf')],
        ...changes,
      }),
    )
    await receiveEmail('resend-1')
  }
  const count = (applicationId = ann) =>
    getDb().$count(
      emailMessage,
      and(isReceived, eq(emailMessage.applicationId, applicationId)),
    )
  const mailbox = async () =>
    (await applications.findApplication(asOwner(orgA), ann))!.mailbox

  it('stores and tells of the 50th, and nothing of the next', async () => {
    // Those that the team sent do not count, nor those of others.
    await getDb()
      .insert(emailMessage)
      .values(
        times(60, 1).map(() => ({
          organizationId: orgA,
          applicationId: ann,
          toCandidate: true,
          status: 'sent' as const,
          to: 'ann@example.com',
          subject: 'x',
          body: 'x',
        })),
      )
    await stored(times(50, 1), await second())
    // 40 are too long ago for the team to hear of one more.
    await stored([...times(45, 25), ...times(4, 2)])
    await arrive()
    expect(await count()).toBe(50)
    expect(await queued()).toMatchObject([{ data: { to: 'ada@x.com' } }])
    expect(inStorage()).toHaveLength(1)

    await stored(times(45, 1))
    expect(await count()).toBe(95)
    await boss.deleteAllJobs('email')
    fetchFile.mockClear()
    await arrive()
    expect(await count()).toBe(95)
    expect(fetchFile).not.toHaveBeenCalled()
    expect(inStorage()).toHaveLength(1)
    expect(await getDb().$count(emailAttachment)).toBe(1)
    expect(await queued()).toEqual([])
  })

  it('stores exactly one of several at once', async () => {
    await stored(times(49, 1))
    await Promise.all(times(5, 0).map(() => arrive()))
    expect(await count()).toBe(50)
    expect(inStorage()).toHaveLength(1)
    expect(await getDb().$count(file)).toBe(1)
  })

  it('stores the next once the oldest is a day old', async () => {
    await stored([23.99, ...times(49, 2)])
    await arrive()
    expect(await count()).toBe(50)
    await getDb()
      .update(emailMessage)
      .set({ createdAt: ago(24.01) })
      .where(and(isReceived, sql`${emailMessage.createdAt} < ${ago(23)}`))
    await arrive()
    expect(await count()).toBe(51)
  })

  it('goes by when an email was received, not when it is stored', async () => {
    // Tried again for hours, while others were stored.
    await stored([...times(20, 30), ...times(29, 10)])
    await arrive({ receivedAt: ago(20) })
    expect(await count()).toBe(50)
    for (const hour of [29, 20, 9]) await arrive({ receivedAt: ago(hour) })
    expect(await count()).toBe(50)
    // Only 30 from then on, and only 20 up to then.
    await arrive({ receivedAt: ago(5) })
    await arrive({ receivedAt: ago(40) })
    expect(await count()).toBe(52)
  })

  it('does not offer it to another application, or "Needs review"', async () => {
    await stored(times(50, 1))
    const other = await second()
    await arrive({ recipients: [replyTo('a'), replyTo('d')] })
    await arrive({ headers: { 'in-reply-to': `<to-ben@${domain}>` } })
    expect(await count(other)).toBe(0)
    expect(await count(ben)).toBe(0)
    expect((await applications.getEmailsToReview(asOwner(orgA))).total).toBe(0)
    // What is only for the other one still arrives.
    await arrive({ recipients: [replyTo('d')] })
    expect(await count(other)).toBe(1)
  })

  it('leaves one alone that is delivered again', async () => {
    await stored(times(49, 1))
    await arrive({ messageId: '<same@x.com>' })
    const before = await received()
    await arrive({ messageId: '<same@x.com>' })
    expect(await received()).toEqual(before)
    expect(inStorage()).toHaveLength(1)
  })

  it('never refuses one that someone attaches, which then counts', async () => {
    const attach = async () => {
      await arrive({ recipients: [`hello@${domain}`] })
      const { emails } = await applications.getEmailsToReview(asOwner(orgA))
      await attachEmail(asOwner(orgA, ada), emails[0]!.id, ann)
    }
    await stored(times(49, 1))
    await attach()
    expect(await count()).toBe(50)
    await arrive()
    expect(await count()).toBe(50)
    await attach()
    expect(await count()).toBe(51)
  })

  it('is on the page for 30 days, with the time of the 50th', async () => {
    const reachedAfter = async (hours: number[]) => {
      await getDb().delete(emailMessage).where(isReceived)
      await stored(hours)
      const { limitReachedAt } = await mailbox()
      return (
        limitReachedAt &&
        Math.round((Date.now() - limitReachedAt.getTime()) / HOUR)
      )
    }
    expect(await reachedAfter(times(MAX_RECEIVED - 1, 5))).toBeNull()
    expect(await reachedAfter([...times(49, 6), 5])).toBe(5)
    // Not that of one more, which someone attached.
    expect(await reachedAfter([...times(49, 6), 5, 4])).toBe(5)
    // The oldest is a day older.
    expect(await reachedAfter([30, ...times(48, 6), 5])).toBeNull()
    const month = 30 * 24
    expect(await reachedAfter(times(50, month - 1))).toBe(month - 1)
    expect(await reachedAfter(times(50, month + 1))).toBeNull()
    // The latest time counts.
    expect(await reachedAfter([...times(50, 200), ...times(50, 100)])).toBe(100)
  })
})

describe('"Needs review"', () => {
  const none = 'This application does not exist.'
  /** Receives an email that answers none, by default from Ann. */
  async function arrive(changes: Parameters<typeof email>[0] = {}) {
    fetchEmail.mockResolvedValueOnce(
      email({ recipients: [`hello@${domain}`], subject: 'Hi', ...changes }),
    )
    await receiveEmail('resend-1')
  }
  const listed = async (orgId = orgA) =>
    (await applications.getEmailsToReview(asOwner(orgId))).emails
  const candidateOf = async (orgId: string, applicationId: string) =>
    (await applications.findApplication(asOwner(orgId), applicationId))!
      .candidate.id
  async function joinTeam(name: string, role: string, orgId = orgA) {
    const [person] = await getDb()
      .insert(user)
      .values({ name, email: `${name.toLowerCase()}@x.com` })
      .returning()
    const viewer: Viewer = { orgId, userId: person!.id, role }
    await getDb()
      .insert(member)
      .values({ organizationId: orgId, userId: viewer.userId, role })
    return viewer
  }
  const notified = async () =>
    (
      await getDb().execute<{ to: string }>(
        sql`select data->>'to' as to from pgboss.job where name = 'email' order by 1`,
      )
    ).rows.map((row) => row.to)

  it.each(['ann@example.com', 'ANN@Example.COM'])(
    'gets a new email from the address of a candidate: %s',
    async (from) => {
      const other = await applyAgain()
      await arrive({ from, headers: { from: `Ann One <${from}>` } })
      expect(await received()).toMatchObject([
        { organizationId: orgA, applicationId: null, readAt: null },
      ])
      expect(await listed()).toMatchObject([
        {
          subject: 'Hi',
          fromName: 'Ann One',
          fromAddress: from,
          candidate: { fullName: 'Ann' },
          applications: [{ id: other }, { id: ann }],
        },
      ])
      expect(await listed(orgB)).toEqual([])
      expect(await queued()).toEqual([])
      const found = await applications.findApplication(asOwner(orgA), ann)
      expect(found!.emails).toHaveLength(1)
    },
  )

  it('goes by the address that HirePug shows, not by the header', async () => {
    await arrive({ from: 'stranger@example.com' })
    expect(await received()).toEqual([])
  })

  it('does not get what answers an email', async () => {
    await arrive({ recipients: [replyTo('b')] })
    await arrive({
      messageId: '<2@x.com>',
      recipients: [`reply+broken@${domain}`],
      headers: { 'in-reply-to': '<to-ben@reply.example.com>' },
    })
    expect((await received()).map((row) => row.applicationId)).toEqual([
      ben,
      ben,
    ])
    expect(await listed()).toEqual([])
  })

  it.each<Parameters<typeof email>[0]>([
    { recipients: [replyTo('a')] },
    {
      recipients: [`reply+broken@${domain}`],
      headers: { 'in-reply-to': `<to-ann@${domain}>` },
    },
    {
      recipients: [`hello@${domain}`],
      headers: { references: `<to-ann@${domain.toUpperCase()}> <x@x.com>` },
    },
  ])(
    'does not get an answer to a deleted application of another company',
    async (changes) => {
      const candidateId = await candidateOf(orgA, ann)
      const inB = await apply(orgB, 'Ann', 'd')
      // `apply` gives both the same id, and the answer would match this one.
      await getDb()
        .update(emailMessage)
        .set({ messageId: null })
        .where(eq(emailMessage.applicationId, inB))
      await deleteForGood(orgA, ada, candidateId)
      await arrive({ ...changes, attachments: [attachment('cv.pdf')] })
      expect(await received()).toEqual([])
      await nothingSaved()
      // A new email of hers does.
      await arrive()
      expect(await listed(orgB)).toHaveLength(1)
    },
  )

  it('does not get what is unclear, made up or automatic', async () => {
    await getDb()
      .insert(candidateTable)
      .values([
        { organizationId: orgB, fullName: 'Ann', email: 'Ann@example.com' },
        {
          organizationId: orgA,
          fullName: 'Sam',
          email: 'sam@example.com',
          isSample: true,
        },
      ])
    const attachments = [attachment('cv.pdf')]
    const unclear: Parameters<typeof email>[0][] = [
      {},
      { from: 'sam@example.com' },
      { from: 'stranger@example.com' },
      { from: 'ben@example.com', headers: { precedence: 'bulk' } },
      {
        from: 'ben@example.com',
        headers: { 'auto-submitted': 'auto-replied' },
      },
    ]
    for (const changes of unclear) {
      await arrive({ ...changes, attachments })
    }
    expect(await received()).toEqual([])
    expect(fetchFile).not.toHaveBeenCalled()
    await nothingSaved()
  })

  it('has an email that arrives twice once, with its files', async () => {
    const attachments = [attachment('a.pdf'), attachment('b.zip')]
    fetchEmail.mockImplementation(async () => email({ attachments }))
    await Promise.all([receiveEmail('resend-1'), receiveEmail('resend-1')])
    await receiveEmail('resend-1')
    expect(await listed()).toMatchObject([
      {
        attachments: [
          { name: 'a.pdf', fileId: expect.any(String) },
          { name: 'b.zip', fileId: null },
        ],
      },
    ])
    expect(inStorage()).toHaveLength(1)
    // Nor a second time once it is attached.
    await attachEmail(asOwner(orgA, ada), (await listed())[0]!.id, ann)
    await receiveEmail('resend-1')
    expect(await listed()).toEqual([])
    expect(await received()).toHaveLength(1)
  })

  it('has at most 20 of a candidate, also when they come at once', async () => {
    const arriveMany = async (from: number, count: number) => {
      for (let index = from; index < from + count; index++) {
        fetchEmail.mockResolvedValueOnce(
          email({
            messageId: `<${index}@x.com>`,
            attachments: [attachment('cv.pdf')],
          }),
        )
      }
      await Promise.all(
        Array.from({ length: count }, () => receiveEmail('resend-1')),
      )
    }
    await arriveMany(0, 18)
    await arriveMany(18, 5)
    expect(await listed()).toHaveLength(20)
    expect(inStorage()).toHaveLength(20)
    fetchFile.mockClear()
    await arriveMany(30, 1)
    expect(fetchFile).not.toHaveBeenCalled()
    // Those of others count for themselves.
    await arrive({ from: 'ben@example.com', messageId: '<ben@x.com>' })
    expect(await listed()).toHaveLength(21)

    const ofAnn = (await listed()).filter(
      (row) => row.candidate.fullName === 'Ann',
    )
    await attachEmail(asOwner(orgA, ada), ofAnn[0]!.id, ann)
    await discardEmail(asOwner(orgA, ada), ofAnn[1]!.id)
    await arriveMany(40, 3)
    expect(await listed()).toHaveLength(21)
  })

  it('shows the newest 50, and how many there are', async () => {
    const candidateId = await candidateOf(orgA, ann)
    await getDb()
      .insert(emailMessage)
      .values(
        Array.from({ length: 53 }, (_, index) => ({
          organizationId: orgA,
          candidateId,
          direction: 'in' as const,
          to: '',
          subject: `${index}`,
          body: '',
          createdAt: new Date(index * 1000),
        })),
      )
    const { total, emails } = await applications.getEmailsToReview(
      asOwner(orgA),
    )
    expect(total).toBe(53)
    expect(emails.map((row) => row.subject)).toEqual(
      Array.from({ length: 50 }, (_, index) => `${52 - index}`),
    )
  })

  it('is only for owners and admins of the company', async () => {
    await arrive({ attachments: [attachment('cv.pdf')] })
    const [row] = await listed()
    const fileId = row!.attachments[0]!.fileId!
    const admin = await joinTeam('Bea', 'admin')
    const lead = await joinTeam('Cem', 'member')
    const other = await joinTeam('Spy', 'owner', orgB)
    const jobOfAnn = (await applications.findApplication(asOwner(orgA), ann))!
      .job.id
    await getDb()
      .update(jobMember)
      .set({ userId: lead.userId })
      .where(eq(jobMember.jobId, jobOfAnn))
    const getsFile = async ({ userId }: Viewer) =>
      (await applications.findFileForUser(userId, fileId)) !== undefined

    for (const viewer of [lead, other]) {
      expect(await applications.getEmailsToReview(viewer)).toEqual({
        total: 0,
        emails: [],
      })
      expect(await applications.countEmailsToReview(viewer)).toBe(0)
      expect(await getsFile(viewer)).toBe(false)
      for (const id of [ann, cleo]) {
        await expect(attachEmail(viewer, row!.id, id)).rejects.toThrow(
          noLongerListed,
        )
      }
      await expect(discardEmail(viewer, row!.id)).rejects.toThrow(
        noLongerListed,
      )
    }
    for (const id of [ben, cleo, crypto.randomUUID()]) {
      await expect(attachEmail(admin, row!.id, id)).rejects.toThrow(none)
    }
    expect(await listed()).toEqual([row])
    expect(inStorage()).toHaveLength(1)
    expect(await applications.countEmailsToReview(admin)).toBe(1)
    expect(await getsFile(admin)).toBe(true)

    // The lead reads it once it belongs to the job.
    await attachEmail(admin, row!.id, ann)
    expect(await getsFile(lead)).toBe(true)
    expect(await getsFile(admin)).toBe(true)
    expect(await getsFile(other)).toBe(false)
  })

  it('leaves emails alone that are not on it', async () => {
    const viewer = asOwner(orgA, ada)
    await receive({ recipients: [replyTo('a')] })
    await getDb().insert(emailMessage).values({
      organizationId: orgA,
      to: 'ada@x.com',
      subject: 'x',
      body: 'x',
    })
    const rows = () =>
      getDb().select().from(emailMessage).orderBy(emailMessage.id)
    const before = await rows()
    expect(await listed()).toEqual([])
    for (const { id } of before) {
      await expect(attachEmail(viewer, id, ann)).rejects.toThrow(noLongerListed)
      await expect(discardEmail(viewer, id)).rejects.toThrow(noLongerListed)
    }
    expect(await rows()).toEqual(before)
  })

  it('gives an email to an application, and the team hears of it', async () => {
    const writer = await joinTeam('Wim', 'admin')
    await getDb().insert(emailMessage).values({
      organizationId: orgA,
      applicationId: ann,
      toCandidate: true,
      sentBy: writer.userId,
      to: 'ann@example.com',
      subject: 'Hello',
      body: 'Hello',
      status: 'sent',
    })
    const admin = await joinTeam('Bea', 'admin')
    const other = await applyAgain()
    await applications.changeApplications(asOwner(orgA, ada), [ann], {
      action: 'reject',
    })
    await arrive({
      subject: 'Secret subject',
      text: 'Secret text',
      attachments: [attachment('Secret.pdf')],
    })
    const [row] = await listed()
    await attachEmail(admin, row!.id, ann)

    expect(await listed()).toEqual([])
    const found = await applications.findApplication(admin, ann)
    expect(found!.emails.filter((mail) => mail.direction === 'in')).toEqual([
      expect.objectContaining({
        id: row!.id,
        isUnread: true,
        createdAt: new Date('2026-04-03T22:13:42Z'),
        attachments: row!.attachments,
      }),
    ])
    expect((await applications.findApplication(admin, other))!.emails).toEqual(
      [],
    )
    expect(await notified()).toEqual(['ada@x.com', 'wim@x.com'])

    // Whoever attaches it knows already.
    await boss.deleteAllJobs('email')
    await arrive({ messageId: '<2@x.com>', subject: 'Secret subject' })
    await attachEmail(writer, (await listed())[0]!.id, ann)
    expect(await notified()).toEqual(['ada@x.com'])

    await arrive({ messageId: '<3@x.com>', subject: 'Secret subject' })
    await discardEmail(admin, (await listed())[0]!.id)
    const traces = JSON.stringify([
      await queued(),
      await getDb().select().from(auditLog),
      vi.mocked(console.error).mock.calls.map(String),
    ])
    expect(traces).not.toMatch(/secret|ann@example/i)
  })

  it('counts for the limit of notifications, in any order', async () => {
    const day = Date.UTC(2026, 3, 3)
    const viewer = await joinTeam('Bea', 'admin')
    const arriveAt = (hour: number) =>
      arrive({
        messageId: `<${hour}@x.com>`,
        receivedAt: new Date(day + hour * 3_600_000),
      })
    for (let hour = 0; hour < 12; hour++) await arriveAt(hour)
    // The newest is attached first.
    for (const { id } of await listed()) await attachEmail(viewer, id, ann)
    expect(await notified()).toHaveLength(10)
    // An old one is not kept back by everything after it.
    await arriveAt(-100)
    await attachEmail(viewer, (await listed())[0]!.id, ann)
    expect(await notified()).toHaveLength(11)
  })

  it('discards an email with its files, and nothing else', async () => {
    const worker = new PgBoss(process.env.DATABASE_URL!)
    await worker.start()
    onTestFinished(() => worker.stop())
    await registerFileWorker(worker)
    const attachments = [attachment('a.pdf'), attachment('b.zip')]
    await arrive({ attachments })
    await arrive({
      from: 'ben@example.com',
      messageId: '<ben@x.com>',
      attachments,
    })
    const [first, second] = await listed()
    await discardEmail(asOwner(orgA, ada), first!.id)
    expect(await listed()).toEqual([second])
    expect(await getDb().$count(emailAttachment)).toBe(2)
    expect(await getDb().$count(file)).toBe(1)
    await expect.poll(inStorage, { timeout: 10_000 }).toHaveLength(1)
    const [left] = await getDb().select().from(file)
    expect(inStorage()[0]).toContain(left!.storageKey)
  }, 25_000)

  it('lets one of two people deal with an email', async () => {
    const viewer = asOwner(orgA, ada)
    const other = await applyAgain()
    const attach = (id: string) => attachEmail(viewer, id, ann)
    const attachOther = (id: string) => attachEmail(viewer, id, other)
    const discard = (id: string) => discardEmail(viewer, id)
    for (const [index, both] of [
      [attach, attachOther],
      [attach, discard],
      [discard, attach],
      [discard, discard],
    ].entries()) {
      await arrive({
        messageId: `<${index}@x.com>`,
        attachments: [attachment('cv.pdf')],
      })
      const { id } = (await listed())[0]!
      const results = await Promise.allSettled(both.map((run) => run(id)))
      const refused = results.filter((result) => result.status === 'rejected')
      expect(refused).toHaveLength(1)
      expect(refused[0]!.reason).toMatchObject({ message: noLongerListed })
      expect(await listed()).toEqual([])
      // Each email that was kept still has its file.
      expect(await getDb().$count(file)).toBe(
        await getDb().$count(emailMessage, isReceived),
      )
    }
  })
})
