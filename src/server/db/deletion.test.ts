import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq, inArray, sql } from 'drizzle-orm'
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
import { describeAudit } from '#/lib/audit.ts'
import type { RetentionPeriods } from '#/lib/schemas.ts'
import { saveApplication } from '#/server/applications.ts'
import { intervals, planIds } from '#/server/billing/plans.ts'
import { handleBillingWebhook } from '#/server/billing/webhook.ts'
import { exportCandidate } from '#/server/candidate-export.ts'
import * as applications from '#/server/db/applications.ts'
import { listAuditLog } from '#/server/db/audit.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import * as deletion from '#/server/db/deletion.ts'
import * as emails from '#/server/db/emails.ts'
import * as feedback from '#/server/db/feedback.ts'
import { storeReceivedEmail } from '#/server/db/inbound.ts'
import { addToTeam } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import {
  findOrganization,
  setRetentionConsent,
} from '#/server/db/organizations.ts'
import { saveReview, skipReview } from '#/server/db/reviews.ts'
import {
  activity,
  applicationTable as application,
  billingEvent,
  candidate as liveCandidate,
  candidateTable as candidate,
  deletedOrganization,
  emailCount,
  file,
  invitation,
  jobViewDaily,
  member,
  notification,
  organization,
  replacedSubscription,
  subscription,
  user,
  emailMessage,
} from '#/server/db/schema.ts'
import { addPersonToPool, addToPool } from '#/server/db/talent-pool.ts'
import { addWebhook } from '#/server/db/webhooks.ts'
import {
  organizationMetadata,
  signCreemBody,
} from '#/server/drivers/billing/creem.ts'
import { getStorageDriver } from '#/server/drivers/storage/index.ts'
import { getEnv } from '#/server/env.ts'
import {
  createEmailQueue,
  deliver as deliverEmail,
  queueEmail,
  sendEmail,
} from '#/server/jobs/email.ts'
import { createFileQueue, registerFileWorker } from '#/server/jobs/files.ts'
import { createWebhookQueue } from '#/server/jobs/webhooks.ts'
import { runtime } from '#/server/runtime.ts'
import { samePeriod, daysPass, deleteForGood } from '../../../test/deletion.ts'
import { asOwner, joinAsOwner } from '../../../test/viewer.ts'

let boss: PgBoss
let ada: string
let spy: string
let orgA: string
let orgB: string
let jobId: string

beforeAll(async () => {
  getEnv().STORAGE_LOCAL_PATH = mkdtempSync(join(tmpdir(), 'hirepug-files-'))
  boss = new PgBoss(process.env.DATABASE_URL!)
  await boss.start()
  await createEmailQueue(boss)
  await createFileQueue(boss)
  await createWebhookQueue(boss)
  await registerFileWorker(boss)
  runtime.boss = boss
})
afterAll(() => boss.stop())

async function createTeam(name: string) {
  const [org] = await getDb()
    .insert(organization)
    .values({ name, slug: name.toLowerCase() })
    .returning()
  const [person] = await getDb()
    .insert(user)
    .values({ name: `${name} owner`, email: `${name}@x.com` })
    .returning()
  await getDb()
    .insert(member)
    .values({ userId: person!.id, organizationId: org!.id, role: 'owner' })
  return [org!.id, person!.id] as const
}

beforeEach(async () => {
  await boss.deleteAllJobs('email')
  await boss.deleteAllJobs('webhook')
  await getDb().delete(organization)
  await getDb().delete(user)
  ;[orgA, ada] = await createTeam('Acme')
  ;[orgB, spy] = await createTeam('Other')
  jobId = await jobs.createJob(asOwner(orgA, ada), { ...newJob, title: 'Cook' })
})

/** Someone with a resume. Returns ids and where the file is. */
async function apply(name: string) {
  const { id } = await saveApplication(orgA, jobId, {
    fullName: name,
    email: `${name.toLowerCase()}@example.com`,
    phone: null,
    linkedinUrl: null,
    coverLetter: null,
    source: 'careers_page',
    consentGivenAt: new Date(),
    answers: [],
    resume: {
      name: `../${name}.pdf`,
      content: Buffer.from(`%PDF ${name}`),
      type: { extension: 'pdf', mimeType: 'application/pdf' },
    },
  })
  const found = (await applications.findApplication(asOwner(orgA), id))!
  const [stored] = await getDb()
    .select({ key: file.storageKey })
    .from(file)
    .where(eq(file.id, found.resume!.id))
  return { id, candidateId: found.candidate.id, key: stored!.key }
}

/** Stores an answer from a candidate, sent to the address of an application, with
 * a file and one that was not saved. Returns where the file is. */
async function receive(
  applicationId: string,
  text: string,
  receivedAt = new Date('2026-04-03T22:13:42Z'),
) {
  getEnv().INBOUND_DOMAIN = 'reply.example.com'
  onTestFinished(() => {
    getEnv().INBOUND_DOMAIN = undefined
  })
  const token = applicationId.replaceAll('-', '')
  const [row] = await getDb()
    .update(application)
    .set({ replyToken: sql`coalesce(${application.replyToken}, ${token})` })
    .where(eq(application.id, applicationId))
    .returning({ token: application.replyToken })
  const key = `${orgA}/attachments/${crypto.randomUUID()}.pdf`
  await getStorageDriver().put(key, Buffer.from(`%PDF ${text}`))
  const email = {
    id: text,
    receivedAt,
    recipients: [`reply+${row!.token}@reply.example.com`],
    from: 'private@home.example',
    subject: `About ${text}`,
    text: `${text}, to reply+${row!.token}@reply.example.com`,
    html: '',
    messageId: `<${text}@home.example>`,
    headers: new Map([['from', 'At Home <private@home.example>']]),
    attachments: [],
  }
  const saved = { storageKey: key, mimeType: 'application/pdf', sizeBytes: 9 }
  await storeReceivedEmail(email, [
    { name: `../${text} home.example.pdf`, saved },
    { name: `${text} home.example.zip` },
  ])
  return key
}

/** Stores an email that answers none, for "Needs review", with a file. Returns
 * where the file is. */
async function receiveNew(
  from: string,
  text: string,
  receivedAt = new Date('2026-04-03T22:13:42Z'),
) {
  const key = `${orgA}/attachments/${crypto.randomUUID()}.pdf`
  await getStorageDriver().put(key, Buffer.from(`%PDF ${text}`))
  const email = {
    id: text,
    receivedAt,
    recipients: ['hello@reply.example.com'],
    from,
    subject: `About ${text}`,
    text,
    html: '',
    messageId: `<${text}@home.example>`,
    headers: new Map(),
    attachments: [],
  }
  const saved = { storageKey: key, mimeType: 'application/pdf', sizeBytes: 9 }
  expect(
    await storeReceivedEmail(email, [{ name: `${text}.pdf`, saved }]),
  ).toBe(true)
  return key
}

/** Of which applications someone has notifications, once for each. */
const notified = async () =>
  (
    await getDb()
      .selectDistinct({ id: notification.applicationId })
      .from(notification)
  ).map(({ id }) => id)

/** Every row of every table that contains a text, as "table: row". */
async function rowsWith(text: string) {
  const { rows: tables } = await getDb().execute<{ name: string }>(sql`
    select format('%I.%I', table_schema, table_name) as name
    from information_schema.tables
    where table_schema in ('public', 'pgboss') and table_type = 'BASE TABLE'`)
  const found: string[] = []
  for (const { name } of tables) {
    const { rows } = await getDb().execute<{ row: string }>(sql`
      select t::text as row from ${sql.raw(name)} t
      where t::text ilike ${`%${text}%`}`)
    found.push(...rows.map(({ row }) => `${name}: ${row}`))
  }
  return found
}

describe('deleteCandidate', () => {
  it('removes every trace, but nothing of others', async () => {
    getEnv().INBOUND_DOMAIN = 'reply.example.com'
    onTestFinished(() => {
      getEnv().INBOUND_DOMAIN = undefined
    })
    const grace = await apply('Grace')
    const linus = await apply('Linus')
    for (const { id } of [grace, linus]) {
      await feedback.addNote(asOwner(orgA, ada), id, 'Good with knives')
      await feedback.addNote(asOwner(orgA, ada), id, `${id} costs a lot`, true)
      const { stageId } = (await applications.findApplication(
        asOwner(orgA, ada),
        id,
      ))!
      await saveReview(asOwner(orgA, spy), id, stageId, {
        verdict: 4,
        takeaways: `${id} is good`,
        ratings: [],
      })
      await skipReview(asOwner(orgA, ada), id, stageId)
      await feedback.saveInterview(asOwner(orgA, ada), id, undefined, {
        date: '2099-01-02',
        time: '10:00',
        timeZone: 'Asia/Kolkata',
        durationMinutes: 45,
        locationType: 'video' as const,
        locationOrLink: '',
        instructions: '',
        includeCandidate: true,
        notes: '',
        interviewerIds: [ada],
        sendEmail: true,
      })
      await emails.sendCandidateEmail(asOwner(orgA, ada), id, {
        subject: 'Hi [first name]',
        body: 'Hi',
      })
      for (const text of ['Later', 'Never'])
        await emails.sendCandidateEmail(
          asOwner(orgA, ada),
          id,
          { subject: text, body: 'Hi [first name]' },
          ada,
          new Date(Date.now() + 86_400_000),
        )
      const never = (await applications.findApplication(
        asOwner(orgA, ada),
        id,
      ))!.emails.find(({ subject }) => subject === 'Never')!
      await emails.cancelScheduledEmail(asOwner(orgA, ada), id, never.id)
    }
    const kiwi = await receive(grace.id, 'kiwi')
    const plum = await receive(linus.id, 'plum')
    // The email, its two attachments and the file.
    expect(await rowsWith('kiwi')).toHaveLength(4)
    const plumBefore = await rowsWith('plum')
    expect((await notified()).sort()).toEqual([grace.id, linus.id].sort())
    // The lead hears of it: the record, and the email in the queue.
    expect((await rowsWith('New answer about Grace')).length).toBeGreaterThan(1)
    // A daily email that was sent, and names both.
    await getDb().transaction((tx) =>
      queueEmail(
        tx,
        { organizationId: orgA, body: '2 new applications' },
        {
          to: 'ada@x.com',
          subject: 'Daily',
          text: 'Grace, Cook',
          html: 'Grace, Cook',
        },
      ),
    )
    await getDb().execute(
      sql`update pgboss.job set state = 'completed' where data->>'subject' = 'Daily'`,
    )
    expect((await rowsWith('grace')).length).toBeGreaterThan(5)
    const linusBefore = await rowsWith('linus')
    const [{ replyToken } = { replyToken: null }] = await getDb()
      .select({ replyToken: application.replyToken })
      .from(application)
      .where(eq(application.id, grace.id))
    // The application, and the emails in the queue.
    expect((await rowsWith(replyToken!)).length).toBeGreaterThan(1)
    const exported = await new Response(
      await exportCandidate(asOwner(orgA, ada), grace.candidateId),
    ).text()
    expect(exported).toContain('"fullName": "Grace"')
    expect(exported).not.toContain(replyToken)

    const [later] = (await applications.findApplication(
      asOwner(orgA, ada),
      grace.id,
    ))!.emails
    // The email, and its job in the queue, which is in two tables.
    expect(await rowsWith(later!.id)).toHaveLength(3)
    await expect(
      deletion.deleteCandidate(orgB, spy, grace.candidateId),
    ).rejects.toThrow('does not exist')
    await deleteForGood(orgA, ada, grace.candidateId)

    expect(await rowsWith(later!.id)).toEqual([])
    expect(await rowsWith('grace')).toEqual([])
    expect(await rowsWith(grace.candidateId)).toEqual([])
    expect(await rowsWith(grace.id)).toEqual([])
    expect(await rowsWith(replyToken!)).toEqual([])
    expect(await rowsWith('kiwi')).toEqual([])
    expect(await rowsWith('plum')).toEqual(plumBefore)
    expect(await notified()).toEqual([linus.id])
    expect(await rowsWith('New answer about Grace')).toEqual([])
    expect(await rowsWith('linus')).toEqual(linusBefore)
    const storage = getStorageDriver()
    await expect
      .poll(() => storage.get(grace.key), { timeout: 10_000 })
      .toBeNull()
    await expect.poll(() => storage.get(kiwi), { timeout: 10_000 }).toBeNull()
    expect(await storage.get(linus.key)).not.toBeNull()
    expect(await storage.get(plum)).not.toBeNull()
    expect((await listAuditLog(orgA)).rows).toMatchObject([
      { type: 'candidate_purged', actor: 'Acme owner', data: {} },
      { type: 'candidate_deleted', actor: 'Acme owner', data: {} },
    ])
  }, 20_000)
})

it('someone in two jobs with one resume can be downloaded and deleted', async () => {
  const { id, candidateId, key } = await apply('Grace')
  const viewer = asOwner(orgA, ada)
  const details = {
    pronouns: 'she/her',
    birthDate: '1990-03-04',
    address: 'Main Street 1\nBerlin',
    githubUrl: 'https://github.com/hopper',
    xUrl: 'https://x.com/hopper',
    websiteUrl: 'https://hopper.example.com',
  }
  const retentionConsentAt = new Date('2026-05-01T10:00:00Z')
  await getDb()
    .update(candidate)
    .set({ ...details, retentionConsentAt })
    .where(eq(candidate.id, candidateId))
  await applications.addToJob(viewer, {
    candidateId,
    applicationId: id,
    jobId: await jobs.createJob(viewer, { ...newJob, title: 'Waiter' }),
  })
  const folder = mkdtempSync(join(tmpdir(), 'hirepug-export-'))
  const path = join(folder, 'export.zip')
  writeFileSync(
    path,
    await new Response(await exportCandidate(viewer, candidateId)).bytes(),
  )
  execFileSync('unzip', ['-q', path, '-d', folder])
  const data = JSON.parse(readFileSync(join(folder, 'candidate.json'), 'utf8'))
  expect(data.candidate).toMatchObject({
    ...details,
    agreedToBeKeptAt: '2026-05-01T10:00:00.000Z',
  })
  expect(data.applications).toMatchObject([{ job: 'Waiter' }, { job: 'Cook' }])
  for (const { resume } of data.applications) {
    expect(readFileSync(join(folder, resume.file), 'utf8')).toBe('%PDF Grace')
  }

  await deleteForGood(orgA, ada, candidateId)
  expect(await rowsWith('grace')).toEqual([])
  expect(await rowsWith('hopper')).toEqual([])
  expect(await rowsWith(candidateId)).toEqual([])
  await expect
    .poll(() => getStorageDriver().get(key), { timeout: 10_000 })
    .toBeNull()
}, 20_000)

it('deleteCandidate deletes emails that belong to no application', async () => {
  const grace = await apply('Grace')
  await apply('Linus')
  const fig = await receiveNew('grace@example.com', 'fig')
  const lime = await receiveNew('linus@example.com', 'lime')
  // The email, its attachment and the file.
  expect(await rowsWith('fig')).toHaveLength(3)
  const limeBefore = await rowsWith('lime')
  await getDb()
    .update(candidate)
    .set({ email: 'new@example.com' })
    .where(eq(candidate.id, grace.candidateId))
  await deleteForGood(orgA, ada, grace.candidateId)
  expect(await rowsWith('fig')).toEqual([])
  expect(await rowsWith('grace@')).toEqual([])
  expect(await rowsWith('lime')).toEqual(limeBefore)
  const storage = getStorageDriver()
  await expect.poll(() => storage.get(fig), { timeout: 10_000 }).toBeNull()
  expect(await storage.get(lime)).not.toBeNull()

  await deletion.deleteOrganization(orgA, 'Acme')
  expect(await rowsWith('lime')).toEqual([])
  await expect.poll(() => storage.get(lime), { timeout: 10_000 }).toBeNull()
}, 25_000)

it('deleteCandidate waits for an email that is being written', async () => {
  const { id, candidateId } = await apply('Grace')
  let deleting: Promise<void> | undefined
  await getDb().transaction(async (tx) => {
    const text = { subject: 'Hi', body: 'Dear Grace' }
    await emails.emailCandidates(tx, orgA, [id], text, { senderId: ada })
    deleting = deleteForGood(orgA, ada, candidateId)
    // Enough to reach the lock.
    await new Promise((resolve) => setTimeout(resolve, 300))
  })
  await deleting
  expect(await rowsWith('grace')).toEqual([])
})

it('someone who applies while they are deleted is asked to try again', async () => {
  const { candidateId } = await apply('Grace')
  let applying: Promise<unknown> | undefined
  await getDb().transaction(async (tx) => {
    const isGrace = eq(candidate.id, candidateId)
    await tx.select().from(candidate).where(isGrace).for('update')
    applying = expect(apply('Grace')).rejects.toThrow('Please try again')
    await new Promise((resolve) => setTimeout(resolve, 300))
    await tx.delete(candidate).where(isGrace)
  })
  await applying
  await apply('Grace')
})

it('deleting people or a company also deletes what webhooks have of them', async () => {
  const { secret } = await addWebhook(orgA, ada, {
    url: 'https://tools.example.com/hook',
    events: ['application.created', 'application.rejected'],
  })
  // Without a resume, whose file the next tests would wait for.
  const added = async (name: string) => {
    const { id } = await applications.createApplication(orgA, jobId, {
      fullName: name,
      email: `${name}@example.com`,
      coverLetter: null,
      source: {},
      consentGivenAt: null,
      resume: null,
      answers: [],
    })
    const found = await applications.findApplication(asOwner(orgA), id)
    return { id, candidateId: found!.candidate.id }
  }
  const states = ['created', 'retry', 'active', 'completed', 'failed']
  const people: { id: string; candidateId: string }[] = []
  for (const state of states) {
    const person = await added(`Grace-${state}`)
    await getDb().execute(
      sql`update pgboss.job set state = ${state}::pgboss.job_state
          where name = 'webhook' and data->>'candidateId' = ${person.candidateId}`,
    )
    people.push(person)
  }
  const linus = await added('Linus')
  const deliveries = async (text: string) =>
    (await rowsWith(text)).filter((row) => row.includes('application.created'))
  const before = await deliveries('linus')
  expect(before.length).toBeGreaterThan(0)
  for (const state of states)
    expect((await deliveries(`grace-${state}`)).length).toBeGreaterThan(0)

  // Three by hand, and the others by the time limit.
  for (const { candidateId } of people.slice(0, 3))
    await deletion.deleteCandidate(orgA, ada, candidateId)
  const others = people.slice(3).map(({ id }) => id)
  await applications.changeApplications(asOwner(orgA, ada), others, {
    action: 'reject',
  })
  const longAgo = new Date(Date.now() - 200 * 86_400_000)
  await getDb()
    .update(application)
    .set({ appliedAt: longAgo })
    .where(inArray(application.id, others))
  await getDb()
    .update(activity)
    .set({ createdAt: longAgo })
    .where(inArray(activity.applicationId, others))
  await deletion.setRetention(orgA, ada, samePeriod(30), null)
  await deletion.deleteExpiredCandidates()
  // At once, and not only after 30 days.
  expect(await deliveries('grace')).toEqual([])
  await daysPass(31)
  expect(await rowsWith('grace')).toEqual([])
  expect(await deliveries('linus')).toEqual(before)

  expect((await rowsWith(secret)).length).toBe(1)
  await deletion.deleteOrganization(orgA, 'Acme')
  expect(await rowsWith('linus')).toEqual([])
  expect(await rowsWith(linus.candidateId)).toEqual([])
  expect(await rowsWith(secret)).toEqual([])
}, 20_000)

describe('Recently deleted', () => {
  it('counts and lists the same people when one is deleted meanwhile', async () => {
    const add = (db: Pick<Tx, 'insert'>, names: string[], deletedAt: Date) =>
      db.insert(candidate).values(
        names.map((name) => ({
          organizationId: orgA,
          fullName: name,
          email: `${name}@example.com`,
          deletedAt,
        })),
      )
    const first = Array.from({ length: 50 }, (_, n) => `Person${n + 1}`)
    await add(getDb(), first, new Date(Date.now() - 60_000))
    let reading: ReturnType<typeof deletion.listDeletedCandidates> | undefined
    await getDb().transaction(async (tx) => {
      // The list must wait for it, but the count does not.
      await tx.execute(sql`lock table ${user} in access exclusive mode`)
      reading = deletion.listDeletedCandidates(orgA, 1)
      await vi.waitFor(async () => {
        const { rows } = await getDb().execute(sql`
          select from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`)
        expect(rows).toHaveLength(1)
      })
      await add(tx, ['Late'], new Date())
    })
    const { rows, total, pages } = (await reading)!
    const names = rows.map(({ fullName }) => fullName)
    expect({ total, pages }).toEqual({ total: 50, pages: 1 })
    expect(names.sort()).toEqual(first.sort())
    expect(await deletion.listDeletedCandidates(orgA, 1)).toMatchObject({
      total: 51,
      pages: 2,
    })
  })
})

describe('the time limit', () => {
  /** Rejects someone who applied 200 or more days ago, as if that was `days`
   * ago. */
  async function rejected(name: string, days: number) {
    const { id } = await apply(name)
    await applications.changeApplications(asOwner(orgA, ada), [id], {
      action: 'reject',
    })
    await getDb()
      .update(application)
      .set({ appliedAt: daysAgo(Math.max(200, days)) })
      .where(eq(application.id, id))
    await getDb()
      .update(activity)
      .set({ createdAt: new Date(Date.now() - days * 86_400_000) })
      .where(eq(activity.applicationId, id))
    return { id }
  }
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000)
  /** As if they ticked the box long ago. */
  const agree = (name: string) =>
    getDb()
      .update(candidate)
      .set({ retentionConsentAt: daysAgo(500) })
      .where(eq(candidate.fullName, name))
  const names = async () =>
    (
      await getDb()
        .select({ name: liveCandidate.fullName })
        .from(liveCandidate)
        .orderBy(liveCandidate.fullName)
    ).map((row) => row.name)

  it('deletes closed candidates after it, and nobody else', async () => {
    await rejected('Old', 31)
    await rejected('Recent', 29)
    // Closed for one job, active for another.
    await rejected('Both', 31)
    const otherJob = await jobs.createJob(asOwner(orgA, ada), {
      ...newJob,
      title: 'Waiter',
    })
    await applications.createApplication(orgA, otherJob, {
      fullName: 'Both',
      email: 'both@example.com',
      phone: null,
      linkedinUrl: null,
      coverLetter: null,
      source: {},
      consentGivenAt: null,
      resume: null,
      answers: [],
    })
    const keys: string[] = []
    for (const name of ['Old', 'Recent']) {
      const [found] = await getDb()
        .select({ id: application.id })
        .from(application)
        .innerJoin(candidate, eq(candidate.id, application.candidateId))
        .where(eq(candidate.fullName, name))
      keys.push(await receive(found!.id, `From ${name}`))
    }
    // Rejected long ago, but considered again.
    const again = await rejected('Again', 100)
    await applications.changeApplications(asOwner(orgA, ada), [again.id], {
      action: 'restore',
    })

    // Without a limit, nothing happens.
    await deletion.deleteExpiredCandidates()
    expect(await names()).toEqual(['Again', 'Both', 'Old', 'Recent'])
    expect(await notified()).toHaveLength(2)

    await deletion.setRetention(orgA, ada, samePeriod(30), null)
    expect(await deletion.countExpiring(orgA, samePeriod(30), 0)).toBe(1)
    expect(await deletion.countExpiring(orgA, samePeriod(30), 30)).toBe(2)
    expect(await deletion.countExpiring(orgB, samePeriod(30), 30)).toBe(0)
    await deletion.deleteExpiredCandidates()
    expect(await names()).toEqual(['Again', 'Both', 'Recent'])
    // Nothing of theirs is gone yet.
    expect(await rowsWith('From Old')).toHaveLength(4)
    expect((await deletion.listDeletedCandidates(orgA, 1)).rows).toMatchObject([
      { fullName: 'Old', isAutomatic: true, deletedBy: null, daysLeft: 30 },
    ])
    await daysPass(29)
    expect(await rowsWith('From Old')).toHaveLength(4)
    expect(await deletion.listDeletedCandidates(orgA, 1)).toMatchObject({
      rows: [{ daysLeft: 1 }],
    })
    await daysPass(2)
    expect(await rowsWith('From Old')).toEqual([])
    expect(await rowsWith('From Recent')).toHaveLength(4)
    expect(await notified()).toHaveLength(1)
    await expect
      .poll(() => getStorageDriver().get(keys[0]!), { timeout: 10_000 })
      .toBeNull()
    expect(await getStorageDriver().get(keys[1]!)).not.toBeNull()

    const { rows } = await listAuditLog(orgA)
    expect(rows).toMatchObject([
      { type: 'candidates_purged', actor: null, data: { count: 1 } },
      { type: 'candidates_expired', actor: null, data: { count: 1 } },
      { type: 'retention_changed', data: { from: null, to: samePeriod(30) } },
    ])
  }, 20_000)

  it('starts again when someone joins the talent pool', async () => {
    const pooled = async (name: string, days: number) => {
      const [person] = await getDb()
        .select({ id: candidate.id })
        .from(candidate)
        .where(eq(candidate.fullName, name))
      if (person) await addToPool(asOwner(orgA, ada), [person.id])
      else {
        await addPersonToPool(asOwner(orgA, ada), {
          fullName: name,
          email: `${name.toLowerCase()}@example.com`,
          phone: null,
          location: null,
          linkedinUrl: null,
          websiteUrl: null,
        })
      }
      await getDb()
        .update(candidate)
        .set({ pooledAt: new Date(Date.now() - days * 86_400_000) })
        .where(eq(candidate.fullName, name))
    }
    await rejected('Closed', 100)
    await rejected('Kept', 100)
    await pooled('Kept', 10)
    // Closed after they were added.
    await rejected('Later', 50)
    await pooled('Later', 150)
    await rejected('Long', 120)
    await pooled('Long', 100)
    await pooled('Never', 100)
    await pooled('New', 10)
    const { id } = await rejected('Active', 200)
    await applications.changeApplications(asOwner(orgA, ada), [id], {
      action: 'restore',
    })
    await pooled('Active', 200)

    await deletion.setRetention(orgA, ada, samePeriod(90), null)
    expect(await deletion.countExpiring(orgA, samePeriod(90), 0)).toBe(3)
    await deletion.deleteExpiredCandidates()
    expect(await names()).toEqual(['Active', 'Kept', 'Later', 'New'])
    expect(await deletion.countExpiring(orgA, samePeriod(90), 0)).toBe(0)
  }, 20_000)

  it('is another one for people who agreed to be kept', async () => {
    await rejected('Asked', 31)
    await rejected('Agreed', 31)
    await agree('Agreed')
    await rejected('Long ago', 366)
    await agree('Long ago')
    await rejected('Recent', 29)
    const periods = { withConsent: 365, withoutConsent: 30 }
    await deletion.setRetention(orgA, ada, periods, null)
    expect(await deletion.countExpiring(orgA, periods, 0)).toBe(2)
    expect(await deletion.countExpiring(orgA, periods, 30)).toBe(3)
    await deletion.deleteExpiredCandidates()
    expect(await names()).toEqual(['Agreed', 'Recent'])

    // It can be the shorter one too.
    const swapped = { withConsent: 30, withoutConsent: 365 }
    await deletion.setRetention(orgA, ada, swapped, periods)
    await deletion.deleteExpiredCandidates()
    expect(await names()).toEqual(['Recent'])
    await deletion.setRetention(orgA, ada, null, swapped)
    await deletion.setRetention(orgA, ada, null, null)
    const { rows } = await listAuditLog(orgA)
    expect(
      rows
        .filter(({ type }) => type === 'retention_changed')
        .map(({ type, data }) => describeAudit(type, data)),
    ).toEqual([
      'Changed the time limits for candidates from 30 days with consent and 365 days without to no limit',
      'Changed the time limits for candidates from 365 days with consent and 30 days without to 30 days with consent and 365 days without',
      'Changed the time limits for candidates from no limit to 365 days with consent and 30 days without',
    ])
  }, 20_000)

  it('starts again with an email from or to them', async () => {
    const yesterday = daysAgo(1)
    const replied = await rejected('Replied', 31)
    await receive(replied.id, 'kiwi', yesterday)
    const wroteLongAgo = await rejected('Wrote long ago', 50)
    await receive(wroteLongAgo.id, 'plum', daysAgo(31))
    await rejected('Unsorted', 31)
    await receiveNew('unsorted@example.com', 'fig', yesterday)

    /** An email as if it was written 31 days ago. */
    const write = async (
      applicationId: string,
      values: Partial<typeof emailMessage.$inferInsert>,
    ) => {
      const [row] = await getDb()
        .insert(emailMessage)
        .values({
          organizationId: orgA,
          applicationId,
          toCandidate: true,
          to: 'someone@example.com',
          subject: 'Hi',
          body: 'Hi',
          createdAt: daysAgo(31),
          updatedAt: daysAgo(31),
          ...values,
        })
        .returning({ id: emailMessage.id })
      return row!.id
    }
    const emailed = await rejected('Emailed', 31)
    await write(emailed.id, { status: 'sent', updatedAt: yesterday })
    // Counts from now on, when it goes.
    const sentNow = await rejected('Sent now', 31)
    const recordId = await write(sentNow.id, { status: 'queued' })
    await deliverEmail(
      '1',
      {
        recordId,
        to: 'someone@example.com',
        subject: 'Hi',
        text: '',
        html: '',
      },
      false,
    )
    const emailedLongAgo = await rejected('Emailed long ago', 50)
    await write(emailedLongAgo.id, { status: 'sent' })

    // These did not go, or went to the team.
    const now = { createdAt: new Date(), updatedAt: new Date() }
    for (const status of [
      'scheduled',
      'queued',
      'canceled',
      'replaced',
      'failed',
      'not_sent',
    ] as const) {
      const { id } = await rejected(`Not ${status}`, 31)
      await write(id, { ...now, status })
    }
    const toTeam = await rejected('To the team', 31)
    await write(toTeam.id, { ...now, status: 'sent', toCandidate: false })

    await deletion.setRetention(orgA, ada, samePeriod(30), null)
    await deletion.deleteExpiredCandidates()
    expect(await names()).toEqual([
      'Emailed',
      'Replied',
      'Sent now',
      'Unsorted',
    ])
  }, 30_000)

  it('also deletes their emails that belong to no application', async () => {
    await rejected('Old', 31)
    const key = await receiveNew('old@example.com', 'quince')
    await deletion.setRetention(orgA, ada, samePeriod(30), null)
    await deletion.deleteExpiredCandidates()
    await daysPass(31)
    expect(await rowsWith('quince')).toEqual([])
    await expect
      .poll(() => getStorageDriver().get(key), { timeout: 10_000 })
      .toBeNull()
  }, 20_000)

  it('waits for someone who is undoing a rejection', async () => {
    const { id } = await rejected('Lucky', 31)
    await deletion.setRetention(orgA, ada, samePeriod(30), null)
    let run: Promise<void> | undefined
    await getDb().transaction(async (tx) => {
      await tx
        .update(application)
        .set({ status: 'active' })
        .where(eq(application.id, id))
      run = deletion.deleteExpiredCandidates()
      // Enough to reach the lock.
      await new Promise((resolve) => setTimeout(resolve, 300))
    })
    await run
    expect(await names()).toEqual(['Lucky'])
  })

  it('counts hired people from the day they were hired', async () => {
    const { id } = await apply('Hilde')
    const stages = await jobs.listStages(asOwner(orgA), jobId)
    await applications.changeApplications(asOwner(orgA, ada), [id], {
      action: 'move',
      stageId: stages.at(-1)!.id,
    })
    expect(await deletion.countExpiring(orgA, samePeriod(30), 29)).toBe(0)
    expect(await deletion.countExpiring(orgA, samePeriod(30), 30)).toBe(1)
  })
})

it('a time limit that a teammate changed in the meantime is not replaced', async () => {
  const savedNow = async () =>
    deletion.periodsOf((await findOrganization(orgA))!)
  const changes = async () =>
    (await listAuditLog(orgA)).rows.filter(
      ({ type }) => type === 'retention_changed',
    ).length
  const [theirs, mine] = [samePeriod(90), samePeriod(30)]

  // Two at the same time, by people who both saw no limit: one of them wins, and
  // both learn which.
  const answers = await Promise.all(
    [theirs, mine].map((periods) =>
      deletion.setRetention(orgA, ada, periods, null),
    ),
  )
  const winner = await savedNow()
  expect([theirs, mine]).toContainEqual(winner)
  expect(answers.map((answer) => answer.periods)).toEqual([winner, winner])
  expect(await changes()).toBe(1)

  const save = async (
    periods: RetentionPeriods | null,
    seen: RetentionPeriods | null,
  ) => (await deletion.setRetention(orgA, ada, periods, seen)).periods

  // Not turned off by someone who saw other periods either.
  const other = samePeriod(60)
  expect(await save(null, other)).toEqual(winner)
  // What is saved already is fine, whatever they saw.
  expect(await save(winner, other)).toEqual(winner)
  expect(await savedNow()).toEqual(winner)
  expect(await changes()).toBe(1)

  expect(await save(other, winner)).toEqual(other)
  expect(await savedNow()).toEqual(other)
  expect(await save(mine, null)).toEqual(other)
  expect(await save(null, other)).toBeNull()
  // And not turned on again.
  expect(await save(mine, other)).toBeNull()
  expect(await savedNow()).toBeNull()
  expect(await changes()).toBe(3)
})

it('tells only the person who saved the time limits that they are theirs', async () => {
  const periods = samePeriod(90)
  const areMine = () =>
    Promise.all(
      [ada, spy].map(
        async (id) => (await deletion.findRetention(orgA, id)).mine,
      ),
    )
  expect(await areMine()).toEqual([false, false])

  await deletion.setRetention(orgA, spy, periods, null)
  expect(await areMine()).toEqual([false, true])
  // Refused, or saved already: still not hers.
  for (const choice of [samePeriod(30), periods])
    expect(await deletion.setRetention(orgA, ada, choice, null)).toEqual({
      periods,
      mine: false,
    })
  // Nor by what she saves elsewhere.
  await deletion.setRetention(orgB, ada, periods, null)
  expect(await deletion.findRetention(orgA, ada)).toEqual({
    periods,
    mine: false,
  })

  await deletion.setRetention(orgA, ada, null, periods)
  await deletion.setRetention(orgA, ada, periods, null)
  expect(await areMine()).toEqual([true, false])
})

it('the box to be kept for longer is of one company only', async () => {
  const boxOf = async (orgId: string) => {
    const found = (await findOrganization(orgId))!
    return [found.retentionConsentText, found.retentionConsentRequired]
  }
  const usual = ['Keep my details for future openings', false]
  expect(await boxOf(orgA)).toEqual(usual)
  await setRetentionConsent(orgA, { text: 'Keep me' })
  await setRetentionConsent(orgA, { required: true })
  await deletion.setRetention(orgA, ada, samePeriod(30), null)
  expect(await boxOf(orgA)).toEqual(['Keep me', true])
  expect(await boxOf(orgB)).toEqual(usual)
  expect(deletion.periodsOf((await findOrganization(orgB))!)).toBeNull()
})

it('an application without the box leaves an earlier consent in place', async () => {
  const applyTo = async (title: string, retentionConsentAt?: Date) => {
    await applications.createApplication(
      orgA,
      await jobs.createJob(asOwner(orgA, ada), { ...newJob, title }),
      {
        fullName: 'Grace',
        email: 'grace@example.com',
        coverLetter: null,
        source: 'careers_page',
        consentGivenAt: new Date(),
        retentionConsentAt,
        resume: null,
        answers: [],
      },
    )
    const [person] = await getDb().select().from(candidate)
    return person!.retentionConsentAt
  }
  const [first, later] = [new Date('2026-05-01'), new Date('2026-06-01')]
  expect(await applyTo('Cook')).toBeNull()
  expect(await applyTo('Waiter', first)).toEqual(first)
  expect(await applyTo('Baker')).toEqual(first)
  expect(await applyTo('Butcher', later)).toEqual(later)
})

it('deleteOrganization needs the name, and leaves other organizations alone', async () => {
  const { id, key } = await apply('Grace')
  const kiwi = await receive(id, 'kiwi')
  const logo = `${orgA}/logo.png`
  await getStorageDriver().put(logo, new Uint8Array([1]))
  await getDb()
    .update(organization)
    .set({ logoKey: logo })
    .where(eq(organization.id, orgA))

  for (const [organizationId, inviterId] of [
    [orgA, ada],
    [orgB, spy],
  ] as const) {
    const [invited] = await getDb()
      .insert(invitation)
      .values({
        organizationId,
        inviterId,
        email: 'guest@example.com',
        expiresAt: new Date(),
      })
      .returning()
    const link = `http://localhost:3000/invite/${invited!.id}`
    await sendEmail({
      to: 'guest@example.com',
      subject: `Join ${organizationId}`,
      text: `Accept: ${link}`,
      html: link,
    })
  }

  await getDb()
    .insert(emailCount)
    .values(
      [orgA, orgB].map((organizationId) => ({
        organizationId,
        day: '2026-01-02',
        count: 1,
      })),
    )
  await getDb()
    .insert(jobViewDaily)
    .values({ organizationId: orgA, jobId, day: '2026-01-02', count: 1 })

  await expect(deletion.deleteOrganization(orgA, 'Other')).rejects.toThrow(
    'not the name',
  )
  await emails.listTemplates(orgA)
  await emails.saveTemplate(orgA, undefined, {
    name: 'Own',
    subject: 'x',
    body: 'x',
  })
  const own = (await emails.listTemplates(orgA)).find(
    ({ name }) => name === 'Own',
  )!
  await jobs.updateFormSettings(asOwner(orgA), jobId, {
    confirmationTemplateId: own.id,
  })

  const { id: waiting } = await apply('Waiting')
  await emails.sendCandidateEmail(
    asOwner(orgA, ada),
    waiting,
    { subject: 'Later', body: 'x' },
    ada,
    new Date(Date.now() + 86_400_000),
  )
  const [later] = (await applications.findApplication(asOwner(orgA), waiting))!
    .emails
  expect(await rowsWith(later!.id)).toHaveLength(3)

  expect(await getDb().$count(organization)).toBe(2)
  expect(await notified()).toEqual([id])
  await deletion.deleteOrganization(orgA, ' acme ')

  expect(await rowsWith(later!.id)).toEqual([])
  const left = await rowsWith(orgA)
  // Only the job that deletes the files.
  expect(left.filter((row) => !row.includes('delete-files'))).toEqual([])
  expect(await rowsWith('grace')).toEqual([])
  expect(await rowsWith('home.example')).toEqual([])
  const { rows: invitations } = await getDb().execute(
    sql`select data->>'subject' as subject from pgboss.job where data->>'to' = 'guest@example.com'`,
  )
  expect(invitations).toEqual([{ subject: `Join ${orgB}` }])
  expect(await getDb().$count(organization)).toBe(1)
  expect(await getDb().$count(jobViewDaily)).toBe(0)
  expect(await notified()).toEqual([])
  await expect
    .poll(() => getStorageDriver().get(key), { timeout: 10_000 })
    .toBeNull()
  await expect
    .poll(() => getStorageDriver().get(logo), { timeout: 10_000 })
    .toBeNull()
  await expect
    .poll(() => getStorageDriver().get(kiwi), { timeout: 10_000 })
    .toBeNull()
}, 20_000)

describe('deleting an organization with a plan', () => {
  const NOT_CANCELED =
    "We couldn't confirm that your plan is canceled, so nothing was deleted. Try again in a few minutes."
  // In the recorded events.
  const SUB = 'sub_6pC2lNB6joCRQIZ1aMrTpi'
  const refused = () => new Response('Creem says no', { status: 400 })
  const status = (value: string) => () => Response.json({ status: value })

  /** Answers Creem's two endpoints, and records what was asked. */
  function creem(cancel: () => unknown, look: () => unknown = cancel) {
    const asked: string[] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      asked.push(`${init.method} ${url} ${init.body ?? ''}`.trim())
      return init.method === 'POST' ? cancel() : look()
    })
    return asked
  }
  const cancelOf = (id: string) =>
    `POST https://test-api.creem.io/v1/subscriptions/${id}/cancel {"mode":"immediate"}`
  const lookAt = (id: string) =>
    `GET https://test-api.creem.io/v1/subscriptions?subscription_id=${id}`

  const subscribe = (
    organizationId: string,
    id: string | null,
    state: 'trialing' | 'active' | 'past_due' | 'canceled' = 'active',
  ) =>
    getDb().insert(subscription).values({
      organizationId,
      plan: 'growth',
      status: state,
      trialEndsAt: new Date(),
      providerSubscriptionId: id,
    })

  const exists = async (id: string) =>
    (await getDb().$count(organization, eq(organization.id, id))) === 1

  const remembered = async () =>
    (await getDb().select().from(deletedOrganization)).map((row) => row.id)

  /** Sends a recorded Creem event to the webhook, after some replacements. */
  function deliver(
    name: string,
    changes: Record<string, string> = {},
    secret = 'whsec_test',
  ) {
    let body = readFileSync(
      new URL(`../drivers/billing/fixtures/${name}.json`, import.meta.url),
      'utf8',
    )
    for (const [from, to] of Object.entries({
      '{{org}}': orgA,
      '{{signature}}': organizationMetadata(changes['{{org}}'] ?? orgA)
        .organizationSignature,
      ...changes,
    })) {
      body = body.replaceAll(from, to)
    }
    return handleBillingWebhook(
      body,
      new Headers({ 'creem-signature': signCreemBody(body, secret) }),
    )
  }

  beforeEach(async () => {
    Object.assign(getEnv(), {
      BILLING_ENABLED: true,
      BILLING_DRIVER: 'creem',
      CREEM_API_KEY: 'creem_test_key',
      CREEM_WEBHOOK_SECRET: 'whsec_test',
      ...Object.fromEntries(
        planIds.flatMap((plan) =>
          intervals.map((interval) => [
            `CREEM_PRODUCT_${plan}_${interval}`.toUpperCase(),
            `prod_${plan}_${interval}`,
          ]),
        ),
      ),
    })
    await getDb().delete(billingEvent)
    await getDb().delete(deletedOrganization)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await subscribe(orgB, 'sub_b')
  })
  afterEach(() => {
    getEnv().BILLING_ENABLED = false
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('cancels its subscription first, at once, and no other', async () => {
    await subscribe(orgA, 'sub_a')
    let existedWhenAsked = false
    const asked = creem(async () => {
      existedWhenAsked = await exists(orgA)
      return Response.json({ status: 'canceled' })
    })
    await deletion.deleteOrganization(orgA, 'Acme')
    expect(asked).toEqual([cancelOf('sub_a')])
    expect(existedWhenAsked).toBe(true)
    expect(await exists(orgA)).toBe(false)
    expect(
      await getDb().$count(
        subscription,
        eq(subscription.providerSubscriptionId, 'sub_b'),
      ),
    ).toBe(1)
  })

  it.each([
    [
      'no connection',
      () => {
        throw new TypeError('fetch failed')
      },
    ],
    [
      'a timeout',
      () => {
        throw new DOMException('Timed out', 'TimeoutError')
      },
    ],
    ['an HTTP error', refused],
    ['a scheduled cancellation', status('scheduled_cancel')],
    ['an expired subscription', status('expired')],
    ['an answer without a status', () => Response.json({})],
  ])(
    'deletes nothing after %s, until a second try works',
    async (_, answer) => {
      await subscribe(orgA, 'sub_a')
      const { id } = await apply('Grace')
      creem(answer)
      await expect(deletion.deleteOrganization(orgA, 'Acme')).rejects.toThrow(
        NOT_CANCELED,
      )
      expect(await exists(orgA)).toBe(true)
      expect(
        await applications.findApplication(asOwner(orgA), id),
      ).toBeDefined()
      expect(await remembered()).toEqual([])

      creem(status('canceled'))
      await deletion.deleteOrganization(orgA, 'Acme')
      expect(await exists(orgA)).toBe(false)
    },
  )

  it('gives both requests to Creem one time limit', async () => {
    await subscribe(orgA, 'sub_a')
    const signals: unknown[] = []
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
      signals.push(init.signal)
      return refused()
    })
    await expect(deletion.deleteOrganization(orgA, 'Acme')).rejects.toThrow()
    expect(signals).toHaveLength(2)
    expect(signals[0]).toBeInstanceOf(AbortSignal)
    expect(signals[1]).toBe(signals[0])
  })

  it('goes ahead when the subscription had already ended', async () => {
    await subscribe(orgA, 'sub_a')
    const asked = creem(refused, status('canceled'))
    await deletion.deleteOrganization(orgA, 'Acme')
    expect(asked).toEqual([cancelOf('sub_a'), lookAt('sub_a')])
    expect(await exists(orgA)).toBe(false)
  })

  it('also ends a subscription that HirePug has as canceled', async () => {
    await subscribe(orgA, 'sub_a', 'canceled')
    const asked = creem(status('canceled'))
    await deletion.deleteOrganization(orgA, 'Acme')
    expect(asked).toEqual([cancelOf('sub_a')])
    expect(await exists(orgA)).toBe(false)
  })

  it('cancels nothing for a wrong name', async () => {
    await subscribe(orgA, 'sub_a')
    const asked = creem(status('canceled'))
    await expect(deletion.deleteOrganization(orgA, 'Other')).rejects.toThrow(
      'not the name',
    )
    expect(asked).toEqual([])
    expect(await exists(orgA)).toBe(true)
  })

  it('deletes nothing when another plan was paid for meanwhile', async () => {
    await subscribe(orgA, 'sub_a')
    creem(async () => {
      await getDb()
        .update(subscription)
        .set({ providerSubscriptionId: 'sub_new' })
        .where(eq(subscription.organizationId, orgA))
      return Response.json({ status: 'canceled' })
    })
    await expect(deletion.deleteOrganization(orgA, 'Acme')).rejects.toThrow(
      NOT_CANCELED,
    )
    expect(await exists(orgA)).toBe(true)
    expect(await remembered()).toEqual([])
  })

  describe('and an older one that Creem has not confirmed', () => {
    beforeEach(async () => {
      await subscribe(orgA, 'sub_a')
      await getDb()
        .insert(replacedSubscription)
        .values(
          [
            { id: 'sub_old', organizationId: orgA, canceledAt: null },
            { id: 'sub_done', organizationId: orgA, canceledAt: new Date() },
            { id: 'sub_other', organizationId: orgB, canceledAt: null },
          ].map((row) => ({
            ...row,
            plan: 'starter' as const,
            interval: 'monthly' as const,
            wasRunning: true,
          })),
        )
    })

    it('ends both, at the same time, and nothing else', async () => {
      const asked: string[] = []
      let answer = () => {}
      const both = new Promise<void>((resolve) => (answer = resolve))
      vi.stubGlobal('fetch', async (url: string) => {
        asked.push(url.split('/').at(-2)!)
        // Answers nobody until it was asked for both.
        if (asked.length === 2) answer()
        await both
        return Response.json({ status: 'canceled' })
      })
      await deletion.deleteOrganization(orgA, 'Acme')
      expect(asked.sort()).toEqual(['sub_a', 'sub_old'])
      expect(await exists(orgA)).toBe(false)
      expect(
        (await getDb().select().from(replacedSubscription)).map((r) => r.id),
      ).toEqual(['sub_other'])
    })

    it.each(['sub_a', 'sub_old'])(
      'deletes nothing when %s is not confirmed, until a second try works',
      async (id) => {
        vi.stubGlobal('fetch', async (url: string) =>
          url.includes(id) ? refused() : Response.json({ status: 'canceled' }),
        )
        await expect(deletion.deleteOrganization(orgA, 'Acme')).rejects.toThrow(
          NOT_CANCELED,
        )
        expect(await exists(orgA)).toBe(true)
        creem(status('canceled'))
        await deletion.deleteOrganization(orgA, 'Acme')
        expect(await exists(orgA)).toBe(false)
      },
    )

    it('deletes nothing when Creem reports another payment meanwhile', async () => {
      let paid: Promise<Response> | undefined
      const asked = creem(async () => {
        paid ??= deliver('subscription-paid')
        return Response.json({ status: 'canceled' })
      })
      // The deletion is answered only after the new plan is there.
      const answers = fetch
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        const first = !paid
        const response = await answers(url, init)
        if (first) await paid
        return response
      })
      await expect(deletion.deleteOrganization(orgA, 'Acme')).rejects.toThrow(
        NOT_CANCELED,
      )
      expect(await exists(orgA)).toBe(true)
      expect((await paid)!.status).toBe(200)
      expect(asked).not.toContain(cancelOf(SUB))
      const [plan] = await getDb()
        .select()
        .from(subscription)
        .where(eq(subscription.organizationId, orgA))
      expect(plan!.providerSubscriptionId).toBe(SUB)
    })
  })

  it('leaves Creem alone without a subscription, or with billing off', async () => {
    const asked = creem(refused)
    await subscribe(orgA, null, 'trialing')
    await deletion.deleteOrganization(orgA, 'Acme')
    getEnv().BILLING_ENABLED = false
    await deletion.deleteOrganization(orgB, 'Other')
    expect(asked).toEqual([])
    expect(await getDb().$count(organization)).toBe(0)
    // Nothing uses the id with billing off.
    expect(await remembered()).toEqual([orgA])
  })

  it('remembers no id when the deletion fails halfway', async () => {
    await apply('Grace')
    vi.spyOn(boss, 'send').mockRejectedValue(new Error('No queue'))
    await expect(deletion.deleteOrganization(orgA, 'Acme')).rejects.toThrow(
      'No queue',
    )
    expect(await exists(orgA)).toBe(true)
    expect(await remembered()).toEqual([])
  })

  it("accepts Creem's event about it after the deletion", async () => {
    await subscribe(orgA, SUB)
    creem(status('canceled'))
    await deletion.deleteOrganization(orgA, 'Acme')
    const asked = creem(refused, status('canceled'))
    expect((await deliver('subscription-canceled')).status).toBe(200)
    expect(asked).toEqual([cancelOf(SUB), lookAt(SUB)])
    expect(await exists(orgA)).toBe(false)
    expect(await getDb().$count(subscription)).toBe(1)
  })

  describe('and paying after that', () => {
    beforeEach(() => deletion.deleteOrganization(orgA, 'Acme'))

    it.each(['checkout-completed', 'subscription-paid'])(
      'cancels the plan of a %s event, once',
      async (name) => {
        const asked = creem(status('canceled'))
        expect((await deliver(name)).status).toBe(200)
        expect(asked).toEqual([cancelOf(SUB)])
        expect((await deliver(name)).status).toBe(200)
        expect(asked).toHaveLength(1)
        expect(vi.mocked(console.log).mock.calls).toEqual([
          [`[billing] canceled ${SUB} of a deleted organization`],
        ])
      },
    )

    it('cancels every plan that was paid for', async () => {
      const asked = creem(status('canceled'))
      await deliver('checkout-completed')
      const second = { evt_: 'evt_2', [SUB]: 'sub_second' }
      expect((await deliver('checkout-completed', second)).status).toBe(200)
      expect(asked).toEqual([cancelOf(SUB), cancelOf('sub_second')])
    })

    it.each([
      ['no connection', () => Promise.reject(new TypeError('fetch failed'))],
      ['an HTTP error', refused],
      ['another status', status('scheduled_cancel')],
    ])('asks Creem to send the event again after %s', async (_, answer) => {
      creem(answer)
      expect((await deliver('checkout-completed')).status).toBe(503)
      const logged = vi.mocked(console.error).mock.calls.flat().join(' ')
      expect(logged).toContain(`could not cancel ${SUB}`)
      expect(logged).not.toMatch(/acme|tester|@/i)

      const asked = creem(status('canceled'))
      expect((await deliver('checkout-completed')).status).toBe(200)
      expect(asked).toEqual([cancelOf(SUB)])
    })

    it.each([
      ['an unknown organization', { '{{org}}': crypto.randomUUID() }],
      ['an id that is not ours', { '{{org}}': 'customer-12' }],
      ['no organization', { organizationId: 'somethingElse' }],
      ['an id without its signature', { '{{signature}}': 'a'.repeat(64) }],
      ['another product', { prod_growth_annual: 'prod_other' }],
    ])('leaves a plan of %s alone', async (_, changes) => {
      const asked = creem(status('canceled'))
      expect((await deliver('checkout-completed', changes)).status).toBe(200)
      expect(asked).toEqual([])
    })

    it('leaves the plan of an existing organization alone', async () => {
      const asked = creem(status('canceled'))
      for (const name of ['checkout-completed', 'subscription-canceled']) {
        const response = await deliver(name, {
          '{{org}}': orgB,
          [SUB]: 'sub_b',
        })
        expect(await response.text()).toBe('applied')
      }
      expect(asked).toEqual([])
    })

    it('cancels nothing for a wrong signature, or with billing off', async () => {
      const asked = creem(status('canceled'))
      expect((await deliver('checkout-completed', {}, 'other')).status).toBe(
        401,
      )
      getEnv().BILLING_ENABLED = false
      expect((await deliver('checkout-completed')).status).toBe(404)
      expect(asked).toEqual([])
    })
  })
})

it('exportCandidate has the data and the resume, and only for the team', async () => {
  const { id, candidateId } = await apply('Grace')
  await feedback.addNote(asOwner(orgA, ada), id, 'Good with knives')
  await feedback.addNote(asOwner(orgA, ada), id, 'Costs a lot', true)
  const [mate] = await getDb()
    .insert(user)
    .values({ name: 'Mia Mate', email: 'mia@x.com' })
    .returning()
  await joinAsOwner(mate!.id, orgA)
  await addToTeam(asOwner(orgA, ada), jobId, mate!.id, 'can_hire')
  await emails.sendCandidateEmail(
    asOwner(orgA, ada),
    id,
    { subject: 'Hi', body: 'Dear Grace' },
    mate!.id,
  )
  const at = new Date(Date.now() + 86_400_000)
  for (const subject of ['Later', 'Never'])
    await emails.sendCandidateEmail(
      asOwner(orgA, ada),
      id,
      { subject, body: 'Dear [first name]' },
      ada,
      at,
    )
  const never = (await applications.findApplication(
    asOwner(orgA, ada),
    id,
  ))!.emails.find(({ subject }) => subject === 'Never')
  await emails.cancelScheduledEmail(asOwner(orgA, ada), id, never!.id)
  await receive(id, 'kiwi')
  await getStorageDriver().delete(await receive(id, 'lost'))
  await receiveNew('grace@example.com', 'fig')
  await addToPool(asOwner(orgA, ada), [candidateId])
  expect(await exportCandidate(asOwner(orgB, spy), candidateId)).toBeUndefined()

  const folder = mkdtempSync(join(tmpdir(), 'hirepug-export-'))
  const path = join(folder, 'export.zip')
  writeFileSync(
    path,
    await new Response(
      await exportCandidate(asOwner(orgA, ada), candidateId),
    ).bytes(),
  )
  execFileSync('unzip', ['-q', path, '-d', folder])
  const data = JSON.parse(readFileSync(join(folder, 'candidate.json'), 'utf8'))
  expect(data).toMatchObject({
    candidate: {
      fullName: 'Grace',
      email: 'grace@example.com',
      talentPool: { addedAt: expect.any(String), addedBy: 'Acme owner' },
    },
    applications: [
      {
        job: 'Cook',
        status: 'active',
        resume: { name: '../Grace.pdf', file: 'resumes/1 .._Grace.pdf' },
        notes: [
          { author: 'Acme owner', body: 'Costs a lot', private: true },
          { author: 'Acme owner', body: 'Good with knives', private: false },
        ],
      },
    ],
  })
  expect(data.emailsWithoutApplication).toEqual([
    {
      direction: 'in',
      fromName: null,
      fromAddress: 'grace@example.com',
      subject: 'About fig',
      body: 'fig',
      createdAt: '2026-04-03T22:13:42.000Z',
      attachments: [{ name: 'fig.pdf', file: 'attachments/2 fig.pdf' }],
    },
  ])
  expect(
    readFileSync(
      join(folder, data.emailsWithoutApplication[0].attachments[0].file),
      'utf8',
    ),
  ).toBe('%PDF fig')
  const [scheduled, canceled, first, ...answers] = data.applications[0].emails
  expect([scheduled, canceled]).toMatchObject([
    {
      subject: 'Later',
      body: 'Dear Grace',
      status: 'scheduled',
      scheduledFor: at.toISOString(),
    },
    {
      subject: 'Never',
      status: 'canceled',
      scheduledFor: at.toISOString(),
    },
  ])
  expect(scheduled).not.toHaveProperty('draft')
  expect(first).not.toHaveProperty('scheduledFor')
  const [kiwi, lost] = ['About kiwi', 'About lost'].map((subject) =>
    answers.find((email: { subject: string }) => email.subject === subject),
  )
  expect(lost.attachments).toEqual([
    { name: '../lost home.example.pdf', file: null },
    { name: 'lost home.example.zip', file: null },
  ])
  expect(first.attachments).toEqual([])
  expect([first, kiwi]).toEqual([
    expect.objectContaining({
      direction: 'out',
      status: 'queued',
      sender: 'Acme owner',
      sendAs: 'Mia Mate',
    }),
    {
      direction: 'in',
      sender: null,
      sendAs: null,
      fromName: 'At Home',
      fromAddress: 'private@home.example',
      subject: 'About kiwi',
      body: 'kiwi, to reply@reply.example.com',
      createdAt: '2026-04-03T22:13:42.000Z',
      attachments: [
        {
          name: '../kiwi home.example.pdf',
          file: 'attachments/1 .._kiwi home.example.pdf',
        },
        { name: 'kiwi home.example.zip', file: null },
      ],
    },
  ])
  expect(readFileSync(join(folder, kiwi.attachments[0].file), 'utf8')).toBe(
    '%PDF kiwi',
  )
  expect(
    readFileSync(join(folder, data.applications[0].resume.file), 'utf8'),
  ).toBe('%PDF Grace')
})

it('exportCandidate has every email of a long conversation', async () => {
  const { id, candidateId } = await apply('Grace')
  await getDb()
    .insert(emailMessage)
    .values(
      Array.from({ length: 45 }, (_, index) => ({
        organizationId: orgA,
        applicationId: id,
        direction: 'in' as const,
        status: 'sent' as const,
        to: '',
        subject: `Long ${index}.`,
        body: 'x',
      })),
    )
  const folder = mkdtempSync(join(tmpdir(), 'hirepug-export-'))
  const path = join(folder, 'export.zip')
  writeFileSync(
    path,
    await new Response(
      await exportCandidate(asOwner(orgA, ada), candidateId),
    ).bytes(),
  )
  execFileSync('unzip', ['-q', path, '-d', folder])
  const data = JSON.parse(readFileSync(join(folder, 'candidate.json'), 'utf8'))
  expect(data.applications[0].emails).toHaveLength(45)
})
