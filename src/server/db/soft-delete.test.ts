import { eq, sql } from 'drizzle-orm'
import { PgBoss } from 'pg-boss'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { applicationFilterSchema, emailTakenText } from '#/lib/application.ts'
import { describeAudit } from '#/lib/audit.ts'
import { exportCandidate } from '#/server/candidate-export.ts'
import * as applications from '#/server/db/applications.ts'
import { listAuditLog } from '#/server/db/audit.ts'
import {
  createCalendarLink,
  listFeedEvents,
} from '#/server/db/calendar-feed.ts'
import { getDb } from '#/server/db/client.ts'
import * as deletion from '#/server/db/deletion.ts'
import * as emails from '#/server/db/emails.ts'
import { exportApplications, exportCandidates } from '#/server/db/exports.ts'
import * as feedback from '#/server/db/feedback.ts'
import { deleteLeftoverFiles } from '#/server/db/files.ts'
import { getJobsOverview } from '#/server/db/home.ts'
import { storeReceivedEmail } from '#/server/db/inbound.ts'
import {
  addToTeam,
  findPageOrganization,
  getHiringTeam,
} from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import { countUnread, listNotifications } from '#/server/db/notifications.ts'
import { countOrganizationData } from '#/server/db/organizations.ts'
import * as reasons from '#/server/db/rejection-reasons.ts'
import { getReport } from '#/server/db/reports.ts'
import { listReviews, saveReview } from '#/server/db/reviews.ts'
import {
  activity,
  applicationTable,
  candidateTable,
  emailMessage,
  file,
  member,
  organization,
  user,
} from '#/server/db/schema.ts'
import { listRecentlyViewed, search } from '#/server/db/search.ts'
import * as sources from '#/server/db/sources.ts'
import * as tags from '#/server/db/tags.ts'
import { addToPool, listTalentPool } from '#/server/db/talent-pool.ts'
import { addWebhook } from '#/server/db/webhooks.ts'
import { getEnv } from '#/server/env.ts'
import { createEmailQueue } from '#/server/jobs/email.ts'
import { createFileQueue } from '#/server/jobs/files.ts'
import { createWebhookQueue } from '#/server/jobs/webhooks.ts'
import { runtime } from '#/server/runtime.ts'
import { samePeriod, daysPass, deleteForGood } from '../../../test/deletion.ts'
import { asOwner, joinAsOwner } from '../../../test/viewer.ts'

// What Recently deleted hides, and what comes back.

let boss: PgBoss
let orgA: string
let orgB: string
let ada: Viewer
/** On the job, and no owner or admin. */
let mia: Viewer
let jobId: string

beforeAll(async () => {
  boss = new PgBoss(process.env.DATABASE_URL!)
  await boss.start()
  await createEmailQueue(boss)
  await createFileQueue(boss)
  await createWebhookQueue(boss)
  runtime.boss = boss
})
afterAll(() => boss.stop())

beforeEach(async () => {
  getEnv().INBOUND_DOMAIN = 'reply.example.com'
  for (const queue of ['email', 'scheduled-email', 'webhook'])
    await boss.deleteAllJobs(queue)
  await getDb().delete(organization)
  await getDb().delete(user)
  const companies = await getDb()
    .insert(organization)
    .values([
      { name: 'Acme', slug: 'acme' },
      { name: 'Other', slug: 'other' },
    ])
    .returning({ id: organization.id })
  ;[orgA, orgB] = companies.map(({ id }) => id) as [string, string]
  const people = await getDb()
    .insert(user)
    .values([
      { name: 'Ada', email: 'ada@x.com' },
      { name: 'Mia', email: 'mia@x.com' },
    ])
    .returning({ id: user.id })
  ada = asOwner(orgA, people[0]!.id)
  mia = { orgId: orgA, userId: people[1]!.id, role: 'member' }
  await joinAsOwner(ada.userId, orgA)
  await getDb()
    .insert(member)
    .values({ organizationId: orgA, userId: mia.userId, role: 'member' })
  jobId = await jobs.createJob(ada, {
    ...newJob,
    title: 'Cook',
    description: '<p>Work</p>',
  })
  await jobs.changeJobStatus(ada, jobId, 'publish')
  await addToTeam(ada, jobId, mia.userId, 'full_access')
})
afterEach(() => {
  getEnv().INBOUND_DOMAIN = undefined
})

/** Applies on the careers page. */
async function apply(name: string, job = jobId) {
  const { id } = await applications.createApplication(orgA, job, {
    fullName: name,
    email: `${name.toLowerCase()}@example.com`,
    coverLetter: null,
    source: 'careers_page',
    consentGivenAt: null,
    resume: {
      storageKey: `${orgA}/${name}-${crypto.randomUUID()}.pdf`,
      originalName: 'cv.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1,
    },
    answers: [],
  })
  return { id, candidateId: (await find(id)).candidate.id }
}
const find = async (id: string) =>
  (await applications.findApplication(ada, id))!
const remove = (candidateId: string) =>
  deletion.deleteCandidate(orgA, ada.userId, candidateId)
const restore = (candidateId: string) =>
  deletion.restoreCandidate(orgA, ada.userId, candidateId)
const deleted = async (orgId = orgA) =>
  (await deletion.listDeletedCandidates(orgId, 1)).rows
const stageNamed = async (name: string) =>
  (await jobs.listStages(ada, jobId)).find((row) => row.name === name)!

/** Gives someone one of everything. */
async function fill({ id, candidateId }: { id: string; candidateId: string }) {
  await feedback.addNote(ada, id, 'Good with knives @Mia')
  const { stageId } = await find(id)
  await saveReview(mia, id, stageId, {
    verdict: 4,
    takeaways: 'Yes',
    ratings: [],
  })
  await feedback.saveInterview(ada, id, undefined, {
    date: '2099-01-02',
    time: '10:00',
    timeZone: 'UTC',
    durationMinutes: 45,
    locationType: 'video' as const,
    locationOrLink: '',
    instructions: '',
    includeCandidate: true,
    notes: '',
    interviewerIds: [mia.userId],
    sendEmail: false,
  })
  await addToPool(ada, [candidateId])
  await tags.tagCandidates(ada, [candidateId], { name: 'Dutch' })
  await emails.sendCandidateEmail(ada, id, { subject: 'Hi', body: 'Hi' })
}

const replyTo = async (id: string) => {
  const [row] = await getDb()
    .select({ token: applicationTable.replyToken })
    .from(applicationTable)
    .where(eq(applicationTable.id, id))
  return `reply+${row!.token}@reply.example.com`
}
const receive = (from: string, text: string, to = 'hello@reply.example.com') =>
  storeReceivedEmail(
    {
      id: text,
      receivedAt: new Date(),
      recipients: [to],
      from,
      subject: text,
      text,
      html: '',
      messageId: `<${text}@home.example>`,
      headers: new Map(),
      attachments: [],
    },
    [],
  )

const textOf = async (lines: AsyncIterable<string>) => {
  let text = ''
  for await (const line of lines) text += line
  return text
}

/** Everything that shows candidates or counts them, for a viewer. */
async function everywhere(
  viewer: Viewer,
  calendarToken: string,
  viewed: { id: string; candidateId: string }[],
) {
  const all = applicationFilterSchema.parse({})
  const today = new Date().toISOString().slice(0, 10)
  const report = { from: today, to: today, step: 'day' } as const
  const list = (conditions = {}) =>
    applications.listApplications(viewer, { ...all, page: 1, ...conditions })
  return {
    all: await list({ jobId, tab: 'active', withIds: true }),
    filtered: await list({ q: 'a', interview: ['upcoming'] }),
    board: await applications.listPipeline(viewer, jobId),
    pool: await listTalentPool(viewer),
    toReview: await applications.getEmailsToReview(viewer),
    jobs: await jobs.listJobs(viewer, { status: 'open', q: '' }),
    stages: await jobs.listStages(viewer, jobId),
    home: await getJobsOverview(viewer),
    upcoming: await feedback.listUpcomingInterviews(viewer),
    calendar: await listFeedEvents(calendarToken),
    team: (await getHiringTeam(viewer, jobId)).team,
    report: await getReport(viewer, report),
    jobReport: await getReport(viewer, report, jobId),
    search: await search(viewer, 'example.com'),
    recent: await listRecentlyViewed(
      viewer,
      viewed.flatMap(({ id, candidateId }) => [
        { page: 'applications' as const, id },
        { page: 'candidates' as const, id: candidateId },
      ]),
    ),
    notifications: await listNotifications(viewer),
    unread: await countUnread(viewer),
    tags: await tags.listTags(viewer),
    sources: await sources.listSources(orgA),
    applicationsCsv: await textOf(exportApplications(viewer, all)),
    candidatesCsv: await textOf(exportCandidates(viewer, all)),
    sample: await emails.findTemplateSample(orgA),
    total: await countOrganizationData(orgA),
  }
}

describe('someone in Recently deleted', () => {
  it('is nowhere, and is back everywhere once restored', async () => {
    const linus = await apply('Linus')
    await fill(linus)
    const token = (await createCalendarLink(mia.userId)).url
      .split('/')
      .at(-1)!
      .replace(/\.ics$/, '')
    const viewed = [linus]
    const look = async () => ({
      ada: await everywhere(ada, token, viewed),
      mia: await everywhere(mia, token, viewed),
    })
    const without = await look()
    expect(without.mia.calendar).toHaveLength(1)
    expect(without.mia.notifications.items.length).toBeGreaterThan(0)

    const grace = await apply('Grace')
    await fill(grace)
    await receive('grace@example.com', 'New question')
    viewed.push(grace)
    const before = await look()
    for (const viewer of ['ada', 'mia'] as const)
      for (const [name, shown] of Object.entries(before[viewer])) {
        // Members never see this list, and Ada was mentioned nowhere.
        if (viewer === 'mia' && name === 'toReview') continue
        if (viewer === 'ada' && /notifications|unread|upcoming/.test(name))
          continue
        // Mia's calendar is the same for both.
        expect(shown, `${viewer}: ${name}`).not.toEqual(
          without[viewer][name as keyof typeof without.ada],
        )
      }

    await remove(grace.candidateId)
    expect(await look()).toEqual(without)
    expect(await countExpiringSoon()).toBe(0)

    await restore(grace.candidateId)
    expect(await look()).toEqual(before)
  }, 30_000)

  const countExpiringSoon = async () => {
    const closed = await apply('Closed')
    await reject(closed.id)
    await remove(closed.candidateId)
    return deletion.countExpiring(orgA, samePeriod(30), 40)
  }

  it('has no page and no files, for anyone', async () => {
    const grace = await apply('Grace')
    await fill(grace)
    const { resume, notes } = await find(grace.id)
    const ids = { applicationId: grace.id, candidateId: grace.candidateId }
    for (const [name, id] of Object.entries(ids))
      expect(await findPageOrganization(ada.userId, { [name]: id })).toBe(orgA)
    await remove(grace.candidateId)
    for (const viewer of [ada, mia]) {
      const { userId } = viewer
      expect(await applications.findApplication(viewer, grace.id)).toBe(
        undefined,
      )
      expect(await applications.findCandidate(viewer, grace.candidateId)).toBe(
        undefined,
      )
      expect(await applications.findFileForUser(userId, resume!.id)).toBe(
        undefined,
      )
      expect(await feedback.listInterviews(viewer, grace.id)).toEqual([])
      expect(await listReviews(viewer, grace.id)).toEqual([])
      expect(
        (await applications.listCandidateEmails(viewer, grace.candidateId))
          .emails,
      ).toEqual([])
      for (const [name, id] of Object.entries(ids))
        expect(await findPageOrganization(userId, { [name]: id })).toBe(
          undefined,
        )
      await expect(feedback.addNote(viewer, grace.id, 'Hi')).rejects.toThrow(
        'does not exist',
      )
      await expect(
        applications.changeApplications(viewer, [grace.id], {
          action: 'reject',
        }),
      ).rejects.toThrow('does not exist')
    }
    await expect(
      feedback.updateNote(ada, notes[0]!.id, 'Changed'),
    ).rejects.toThrow('your own')
    expect(await exportCandidate(ada, grace.candidateId)).toBe(undefined)
    await expect(remove(grace.candidateId)).rejects.toThrow('does not exist')
    await restore(grace.candidateId)
    expect(
      await applications.findFileForUser(mia.userId, resume!.id),
    ).toBeDefined()
  })

  it('keeps files that nobody else has', async () => {
    const grace = await apply('Grace')
    await remove(grace.candidateId)
    await getDb()
      .update(file)
      .set({ createdAt: new Date(0) })
    await deleteLeftoverFiles()
    await restore(grace.candidateId)
    expect((await find(grace.id)).resume).toMatchObject({ name: 'cv.pdf' })
  })

  it('is not in the daily email', async () => {
    await emails.saveNotificationSettings(orgA, mia.userId, {
      applicationEmails: 'daily',
    })
    const grace = await apply('Grace')
    await remove(grace.candidateId)
    await emails.sendDailyEmails()
    expect(
      await getDb().$count(emailMessage, eq(emailMessage.to, 'mia@x.com')),
    ).toBe(0)
  })

  it('cannot be seen, restored or removed by another company', async () => {
    const { candidateId } = await apply('Grace')
    await remove(candidateId)
    expect(await deleted(orgB)).toEqual([])
    for (const act of [deletion.restoreCandidate, deletion.deletePermanently])
      await expect(act(orgB, ada.userId, candidateId)).rejects.toThrow(
        'no longer in Recently deleted',
      )
    expect(await deleted()).toHaveLength(1)
  })

  it('says who deleted them, also when that account is gone', async () => {
    const grace = await apply('Grace')
    await apply(
      'Grace',
      await jobs.createJob(ada, { ...newJob, title: 'Chef' }),
    )
    await deletion.deleteCandidate(orgA, mia.userId, grace.candidateId)
    const row = {
      fullName: 'Grace',
      email: 'grace@example.com',
      jobs: ['Chef', 'Cook'],
      isAutomatic: false,
      daysLeft: 30,
    }
    expect(await deleted()).toMatchObject([{ ...row, deletedBy: 'Mia' }])
    await getDb().delete(user).where(eq(user.id, mia.userId))
    expect(await deleted()).toMatchObject([{ ...row, deletedBy: null }])
  })

  it('sends nothing to webhooks any more', async () => {
    const { candidateId } = await apply('Linus')
    await addWebhook(orgA, ada.userId, {
      url: 'https://tools.example.com/hook',
      events: ['application.created'],
    })
    const grace = await apply('Grace')
    const waiting = async () =>
      (
        await getDb().execute<{ id: string }>(
          sql`select data->>'candidateId' as id from pgboss.job where name = 'webhook'`,
        )
      ).rows.map(({ id }) => id)
    expect(await waiting()).toEqual([grace.candidateId])
    await remove(candidateId)
    expect(await waiting()).toEqual([grace.candidateId])
    await remove(grace.candidateId)
    expect(await waiting()).toEqual([])
  })
})

describe('emails', () => {
  it('that are scheduled are canceled, and do not go after a restore', async () => {
    const grace = await apply('Grace')
    const at = new Date(Date.now() + 86_400_000)
    const text = { subject: 'Later', body: 'Hi' }
    await emails.sendCandidateEmail(ada, grace.id, text, ada.userId, at)
    const [{ id } = { id: '' }] = (await find(grace.id)).emails
    await remove(grace.candidateId)
    const due = async () => {
      await getDb()
        .update(emailMessage)
        .set({ scheduledFor: sql`now() - interval '1 second'` })
        .where(eq(emailMessage.id, id))
      await emails.sendDueEmail(id)
    }
    await due()
    await restore(grace.candidateId)
    await due()
    expect((await find(grace.id)).emails).toMatchObject([
      { id, status: 'canceled', unsentReason: 'deleted' },
    ])
  })

  it('that answer one are kept, and tell nobody', async () => {
    const grace = await apply('Grace')
    await emails.sendCandidateEmail(ada, grace.id, {
      subject: 'Hi',
      body: 'Hi',
    })
    const to = await replyTo(grace.id)
    await remove(grace.candidateId)
    const before = await getDb().$count(emailMessage)
    expect(await receive('grace@example.com', 'Answer', to)).toBe(true)
    // Only the answer, and no email to the team.
    expect(await getDb().$count(emailMessage)).toBe(before + 1)
    // Any other email is from a stranger.
    expect(await receive('grace@example.com', 'Hello')).toBe(false)
    expect((await listNotifications(ada)).items).toEqual([])
    await restore(grace.candidateId)
    expect((await listNotifications(ada)).items).toEqual([])
    expect(await find(grace.id)).toMatchObject({
      emails: [{ subject: 'Answer', isUnread: true }, { subject: 'Hi' }],
      mailbox: { total: 2, unread: 1 },
    })
  })
})

describe('the same email address', () => {
  it('makes a new candidate, and then nobody can be restored', async () => {
    const grace = await apply('Grace')
    await fill(grace)
    await remove(grace.candidateId)
    // For the same job.
    const again = await apply('grace')
    expect(again.candidateId).not.toBe(grace.candidateId)
    const found = (await applications.findCandidate(ada, again.candidateId))!
    expect(found).toMatchObject({ fullName: 'grace', tags: [], pool: null })
    expect(found.applications.map(({ id }) => id)).toEqual([again.id])
    expect(await find(again.id)).toMatchObject({ notes: [], others: [] })

    const before = await getDb()
      .select()
      .from(candidateTable)
      .orderBy(candidateTable.id)
    await expect(restore(grace.candidateId)).rejects.toThrow(
      'Another candidate has this email address, so Grace cannot be restored. Delete that one first, or delete this one permanently.',
    )
    expect(
      await getDb().select().from(candidateTable).orderBy(candidateTable.id),
    ).toEqual(before)

    await remove(again.candidateId)
    expect((await deleted()).map((row) => row.fullName)).toEqual([
      'grace',
      'Grace',
    ])
    await restore(grace.candidateId)
    expect(await find(grace.id)).toMatchObject({ notes: [{}] })
  })

  it('that someone gets while a restore is going on refuses it', async () => {
    const grace = await apply('Grace')
    await remove(grace.candidateId)
    let restoring: Promise<unknown> | undefined
    await getDb().transaction(async (tx) => {
      // Nobody else sees it yet, but the restore must wait for it.
      await tx.insert(candidateTable).values({
        organizationId: orgA,
        fullName: 'Grace New',
        email: 'GRACE@example.com',
      })
      restoring = restore(grace.candidateId).catch((error: unknown) => error)
      await vi.waitFor(async () => {
        const { rows } = await getDb().execute(sql`
          select from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'
            and query like 'update "candidate"%'`)
        expect(rows).toHaveLength(1)
      })
    })
    expect(await restoring).toEqual(new Error(emailTakenText('Grace')))
    expect((await deleted()).map((row) => row.fullName)).toEqual(['Grace'])
    const { rows } = await listAuditLog(orgA, { group: 'Deletions' })
    expect(rows.map(({ type }) => type)).toEqual(['candidate_deleted'])
  })

  it('of two who are restored at once brings back one', async () => {
    const first = await apply('Grace')
    await remove(first.candidateId)
    const second = await apply('grace')
    await remove(second.candidateId)
    const results = await Promise.allSettled([
      restore(first.candidateId),
      restore(second.candidateId),
    ])
    const left = await deleted()
    expect(left).toHaveLength(1)
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(
      1,
    )
    expect(results).toContainEqual({
      status: 'rejected',
      reason: new Error(emailTakenText(left[0]!.fullName)),
    })
  })

  it('can be given to someone else', async () => {
    const grace = await apply('Grace')
    const linus = await apply('Linus')
    const change = () =>
      applications.updateCandidate(ada, linus.candidateId, {
        fullName: 'Linus',
        email: 'GRACE@example.com',
      })
    await expect(change()).rejects.toThrow('Another candidate')
    await remove(grace.candidateId)
    await change()
    await expect(restore(grace.candidateId)).rejects.toThrow(
      'Another candidate',
    )
  })

  it('of someone who is deleted at that moment makes a new candidate too', async () => {
    const grace = await apply('Grace')
    let applying: ReturnType<typeof apply> | undefined
    await getDb().transaction(async (tx) => {
      await tx
        .update(candidateTable)
        .set({ deletedAt: new Date() })
        .where(eq(candidateTable.id, grace.candidateId))
      applying = apply('Grace')
      // Enough to reach the lock.
      await new Promise((resolve) => setTimeout(resolve, 300))
    })
    expect((await applying)!.candidateId).not.toBe(grace.candidateId)
  })
})

const reject = (id: string, reasonId?: string) =>
  applications.changeApplications(ada, [id], { action: 'reject', reasonId })

describe('settings', () => {
  it('refuse to delete what only someone in Recently deleted has', async () => {
    const fair = await sources.addSource(orgA, { name: 'Fair' })
    const { id } = await applications.createApplication(orgA, jobId, {
      fullName: 'Grace',
      email: 'grace@example.com',
      coverLetter: null,
      source: { id: fair },
      consentGivenAt: null,
      resume: null,
      answers: [],
      addedBy: ada,
    })
    const { candidateId } = { candidateId: (await find(id)).candidate.id }
    const slow = await reasons.addReason(orgA, { name: 'Slow' })
    await reject(id, slow)
    const dutch = await tags.tagCandidates(ada, [candidateId], {
      name: 'Dutch',
    })
    const items = [
      {
        name: 'Fair',
        id: fair,
        list: () => sources.listSources(orgA),
        drop: () => sources.deleteSource(orgA, fair),
      },
      {
        name: 'Slow',
        id: slow,
        list: () => reasons.listReasons(orgA),
        drop: () => reasons.deleteReason(orgA, slow),
      },
      {
        name: 'Dutch',
        id: dutch.id,
        list: () => tags.listTags(ada),
        drop: () => tags.deleteTag(orgA, dutch.id),
      },
    ]
    for (const { name, drop } of items)
      await expect(drop()).rejects.toThrow(`"${name}" is in use now`)
    await remove(candidateId)
    await tags.setTagArchived(orgA, dutch.id, true)
    for (const { name, id: itemId, list, drop } of items) {
      expect((await list()).find((row) => row.id === itemId)?.inUse).toBe(0)
      await expect(drop()).rejects.toThrow(
        `Only candidates in Recently deleted have “${name}”, so it cannot be deleted yet.${name === 'Dutch' ? '' : ' You can archive it instead.'}`,
      )
    }
    await deletion.deletePermanently(orgA, ada.userId, candidateId)
    for (const { drop } of items) await drop()
  })

  it('a stage with only them looks empty, and they move to Applied', async () => {
    const grace = await apply('Grace')
    const linus = await apply('Linus')
    const move = async (id: string, name: string) =>
      applications.changeApplications(ada, [id], {
        action: 'move',
        stageId: (await stageNamed(name)).id,
      })
    await move(grace.id, 'Interview')
    await move(linus.id, 'Interview')
    await remove(grace.candidateId)
    const { id } = await stageNamed('Interview')
    await expect(jobs.deleteStage(ada, jobId, id)).rejects.toThrow(
      'Choose where to move',
    )
    await move(linus.id, 'Applied')
    expect((await stageNamed('Interview')).applicants).toBe(0)
    await jobs.deleteStage(ada, jobId, id)
    await restore(grace.candidateId)
    const applied = (await stageNamed('Applied')).id
    expect(await find(grace.id)).toMatchObject({
      stageId: applied,
      status: 'active',
    })

    // Or to where the others go.
    await move(grace.id, 'Offer')
    await move(linus.id, 'Offer')
    await remove(grace.candidateId)
    const hired = (await stageNamed('Hired')).id
    await jobs.deleteStage(ada, jobId, (await stageNamed('Offer')).id, hired)
    await restore(grace.candidateId)
    for (const { id: each } of [grace, linus])
      expect(await find(each)).toMatchObject({
        stageId: hired,
        status: 'hired',
      })
  })
})

describe('at night', () => {
  const entries = async () =>
    (await listAuditLog(orgA)).rows.map(({ type, actor, data }) => [
      actor,
      describeAudit(type, data),
    ])

  it('everyone is deleted for good after 30 days, also without a limit', async () => {
    const grace = await apply('Grace')
    const linus = await apply('Linus')
    await remove(grace.candidateId)
    await daysPass(2)
    await remove(linus.candidateId)
    await daysPass(29)
    expect(await deleted()).toMatchObject([{ fullName: 'Linus', daysLeft: 1 }])
    expect(await getDb().$count(candidateTable)).toBe(1)
    expect(await getDb().$count(file)).toBe(1)
    expect(await entries()).toEqual([
      [null, 'Permanently deleted 1 candidate automatically'],
      ['Ada', 'Deleted 1 candidate'],
      ['Ada', 'Deleted 1 candidate'],
    ])
  })

  it('someone who was restored is not moved there again', async () => {
    const grace = await apply('Grace')
    await reject(grace.id)
    const longAgo = new Date(Date.now() - 200 * 86_400_000)
    await getDb().update(applicationTable).set({ appliedAt: longAgo })
    await getDb().update(activity).set({ createdAt: longAgo })
    await deletion.setRetention(orgA, ada.userId, samePeriod(30), null)
    await deletion.deleteExpiredCandidates()
    expect(await deleted()).toMatchObject([
      { fullName: 'Grace', isAutomatic: true },
    ])
    await restore(grace.candidateId)
    expect(await deletion.countExpiring(orgA, samePeriod(30), 1)).toBe(0)
    await deletion.deleteExpiredCandidates()
    expect(await find(grace.id)).toMatchObject({ status: 'rejected' })
    expect(await entries()).toEqual([
      ['Ada', 'Restored 1 candidate'],
      [null, 'Deleted 1 candidate automatically'],
      [
        'Ada',
        'Changed the time limits for candidates from no limit to 30 days with consent and 30 days without',
      ],
    ])
  })
})

it('deleting permanently is in the audit log, without a name', async () => {
  const { candidateId } = await apply('Grace')
  await deleteForGood(orgA, ada.userId, candidateId)
  const { rows } = await listAuditLog(orgA, { group: 'Deletions' })
  expect(
    rows.map(({ type, data }) => [describeAudit(type, data), data]),
  ).toEqual([
    ['Permanently deleted 1 candidate', {}],
    ['Deleted 1 candidate', {}],
  ])
  await expect(
    deletion.deletePermanently(orgA, ada.userId, candidateId),
  ).rejects.toThrow('This candidate is no longer in Recently deleted.')
})
