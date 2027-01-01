import { readFileSync } from 'node:fs'
import { eq, sql } from 'drizzle-orm'
import type { PgBoss } from 'pg-boss'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { initialStages } from '#/lib/jobs.ts'
import type { DefaultStages } from '#/lib/jobs.ts'
import * as applications from '#/server/db/applications.ts'
import { addAuditEntry, listAuditLog } from '#/server/db/audit.ts'
import { getDb } from '#/server/db/client.ts'
import * as emails from '#/server/db/emails.ts'
import * as jobs from '#/server/db/jobs.ts'
import {
  countOrganizationData,
  findOrganization,
  setEmbedOpen,
  updateCareersSettings,
  updateDefaultStages,
} from '#/server/db/organizations.ts'
import { getReport } from '#/server/db/reports.ts'
import {
  application,
  emailTemplate,
  organization,
  user,
} from '#/server/db/schema.ts'
import { runtime } from '#/server/runtime.ts'
import { asOwner, joinAsOwner } from '../../../test/viewer.ts'

const send = vi.fn(async () => 'id')

let orgA: string
let orgB: string
let ada: string
let bob: string

async function createOrg(name: string) {
  const [row] = await getDb()
    .insert(organization)
    .values({ name, slug: name.toLowerCase() })
    .returning()
  return row!.id
}

async function createUser(name: string) {
  const [row] = await getDb()
    .insert(user)
    .values({ name, email: `${name.toLowerCase()}@x.com` })
    .returning()
  return row!.id
}

const apply = (fullName: string, jobId: string) =>
  applications
    .createApplication(orgA, jobId, {
      fullName,
      email: `${fullName.split(' ')[0]!.toLowerCase()}@example.com`,
      phone: null,
      linkedinUrl: null,
      coverLetter: null,
      source: 'careers_page',
      consentGivenAt: new Date(),
      resume: null,
      answers: [],
    })
    .then(({ id }) => id)

beforeEach(async () => {
  send.mockClear()
  runtime.boss = { send } as unknown as PgBoss
  await getDb().delete(organization)
  await getDb().delete(user)
  orgA = await createOrg('Acme')
  orgB = await createOrg('Other')
  ada = await createUser('Ada')
  bob = await createUser('Bob')
  await joinAsOwner(ada, orgA, orgB)
})

describe('audit log filters', () => {
  beforeEach(async () => {
    const db = getDb()
    await addAuditEntry(db, orgA, ada, 'signed_in')
    await addAuditEntry(db, orgA, bob, 'signed_in')
    await addAuditEntry(db, orgA, ada, 'csv_exported', { kind: 'candidates' })
    await addAuditEntry(db, orgA, null, 'candidates_expired', { count: 2 })
    await addAuditEntry(db, orgB, ada, 'candidate_deleted')
  })

  it('filters by type and person, and names everyone in the log', async () => {
    const all = await listAuditLog(orgA)
    expect(all.rows).toHaveLength(4)
    expect(all.more).toBe(false)
    expect(all.people).toEqual([
      { id: ada, name: 'Ada' },
      { id: bob, name: 'Bob' },
      { id: 'hirepug', name: 'HirePug' },
    ])
    const signIns = await listAuditLog(orgA, { group: 'Sign-ins' })
    expect(signIns.rows.map((row) => row.actor).sort()).toEqual(['Ada', 'Bob'])
    const byAda = await listAuditLog(orgA, { actor: ada, group: 'Exports' })
    expect(byAda.rows).toMatchObject([{ type: 'csv_exported' }])
    const byHirePug = await listAuditLog(orgA, { actor: 'hirepug' })
    expect(byHirePug.rows).toMatchObject([{ type: 'candidates_expired' }])
    // Another organization's entries never show.
    expect(
      (await listAuditLog(orgA, { group: 'Deletions' })).rows,
    ).toHaveLength(1)
  })

  it('says when there are older entries', async () => {
    const page = await listAuditLog(orgA, { limit: 3 })
    expect(page.rows).toHaveLength(3)
    expect(page.more).toBe(true)
    expect((await listAuditLog(orgA, { limit: 4 })).more).toBe(false)
  })

  it('ignores a person that is not an id', async () => {
    expect((await listAuditLog(orgA, { actor: 'x' })).rows).toHaveLength(4)
  })
})

describe('template sample and test emails', () => {
  it('uses made-up details until someone applies, then the newest', async () => {
    expect(await emails.findTemplateSample(orgA)).toEqual({
      fullName: 'Ada Lovelace',
      values: {
        candidate_first_name: 'Ada',
        candidate_full_name: 'Ada Lovelace',
        job_title: 'Engineer',
        company_name: 'Acme',
      },
    })
    const jobId = await jobs.createJob(asOwner(orgA, ada), {
      ...newJob,
      title: 'Cook',
    })
    await apply('Zoe Tanaka', jobId)
    expect((await emails.findTemplateSample(orgA)).values).toMatchObject({
      candidate_first_name: 'Zoe',
      job_title: 'Cook',
    })
    // Not another organization's applicants.
    expect((await emails.findTemplateSample(orgB)).fullName).toBe(
      'Ada Lovelace',
    )
  })

  it('sends a filled-in test to the person only, without a record', async () => {
    await emails.sendTemplateTest(orgA, 'ada@x.com', {
      subject: 'About [job title]',
      body: 'Hi [first name] at [company]',
    })
    expect(send).toHaveBeenCalledTimes(1)
    const [, message] = send.mock.calls[0] as unknown as [
      string,
      { to: string; subject: string; text: string },
    ]
    expect(message).toMatchObject({
      to: 'ada@x.com',
      subject: 'Test: About Engineer',
    })
    expect(message.text).toContain('Hi Ada at Acme')
  })
})

describe('organization settings', () => {
  it('keeps where the widget opens a job, per organization', async () => {
    expect((await findOrganization(orgA))!.embedOpen).toBe('widget')
    await setEmbedOpen(orgA, 'page')
    expect((await findOrganization(orgA))!.embedOpen).toBe('page')
    expect((await findOrganization(orgB))!.embedOpen).toBe('widget')
  })

  it('saves only the careers settings it is given, per organization', async () => {
    const [linkedinUrl, xUrl] = ['https://linkedin.com/a', 'https://x.com/a']
    await updateCareersSettings(orgA, { linkedinUrl })
    await updateCareersSettings(orgA, { xUrl })
    expect(await findOrganization(orgA)).toMatchObject({ linkedinUrl, xUrl })
    expect(await findOrganization(orgB)).toMatchObject({
      linkedinUrl: null,
      xUrl: null,
    })
  })

  it('stores the default brand colour only where there is none', async () => {
    const save = async (
      settings: Parameters<typeof updateCareersSettings>[1],
    ) => {
      await updateCareersSettings(orgA, settings)
      return (await findOrganization(orgA))!.brandColor
    }
    expect(await save({ careersIntro: 'Hi' })).toBeNull()
    const defaultBrandColor = '#2f170e'
    expect(await save({ defaultBrandColor })).toBe('#2f170e')
    expect(await save({ defaultBrandColor, brandColor: '#14213d' })).toBe(
      '#14213d',
    )
    expect(await save({ defaultBrandColor, careersIntro: '' })).toBe('#14213d')
    expect((await findOrganization(orgB))!.brandColor).toBeNull()
  })

  it('counts what deleting would remove', async () => {
    const jobId = await jobs.createJob(asOwner(orgA, ada), {
      ...newJob,
      title: 'Cook',
    })
    await apply('Zoe Tanaka', jobId)
    expect(await countOrganizationData(orgA)).toEqual({
      jobs: 1,
      candidates: 1,
    })
    expect(await countOrganizationData(orgB)).toEqual({
      jobs: 0,
      candidates: 0,
    })
  })
})

describe('default stages', () => {
  // Offer renamed and moved up, and a stage of their own.
  const ours: DefaultStages = [
    { name: 'New', kind: 'applied' },
    { name: 'Contract', kind: 'offer' },
    { name: 'Test task', kind: 'in_progress' },
    { name: 'Joined', kind: 'hired' },
  ]
  const saved = async (orgId: string) =>
    (await findOrganization(orgId))!.defaultStages
  const create = (orgId: string) =>
    jobs.createJob(asOwner(orgId, ada), { ...newJob, title: 'Cook' })
  const stagesOf = async (orgId: string, jobId: string) =>
    (await jobs.listStages(asOwner(orgId), jobId)).map(({ name, kind }) => ({
      name,
      kind,
    }))

  it('are the usual five until someone changes them', async () => {
    expect(await saved(orgA)).toEqual(initialStages)
    expect(await stagesOf(orgA, await create(orgA))).toEqual(initialStages)
  })

  it('are copied into new jobs of the same organization only', async () => {
    const before = await create(orgA)
    await updateDefaultStages(orgA, ours, initialStages)
    expect(await stagesOf(orgA, before)).toEqual(initialStages)
    const after = await create(orgA)
    expect(await stagesOf(orgA, after)).toEqual(ours)
    expect(
      await stagesOf(orgA, await jobs.duplicateJob(asOwner(orgA, ada), before)),
    )
      // Not the defaults.
      .toEqual(initialStages)

    expect(await saved(orgB)).toEqual(initialStages)
    expect(await stagesOf(orgB, await create(orgB))).toEqual(initialStages)

    await jobs.addStage(asOwner(orgA), after, 'Only here')
    expect(await saved(orgA)).toEqual(ours)
  })

  it('refuse a change to an outdated list', async () => {
    await updateDefaultStages(orgA, ours, initialStages)
    await expect(
      updateDefaultStages(orgA, initialStages.slice(1), initialStages),
    ).rejects.toThrow('Someone else changed')
    expect(await saved(orgA)).toEqual(ours)
    // As Undo does.
    await updateDefaultStages(orgA, initialStages, ours)
    expect(await saved(orgA)).toEqual(initialStages)
  })

  it('keep their meaning in new jobs', async () => {
    await updateDefaultStages(orgA, ours, initialStages)
    const jobId = await create(orgA)
    await apply('Zoe Tanaka', jobId)
    const day = (offset: number) =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
    const now = async () => {
      const range = { from: day(-1), to: day(1), step: 'day' } as const
      const { stages } = await getReport(asOwner(orgA), range)
      return stages.filter((row) => row.now > 0).map((row) => row.stage)
    }
    expect(await now()).toEqual(['applied'])
    const [, offer, , hired] = await jobs.listStages(asOwner(orgA), jobId)
    const [person] = await getDb().select().from(application)
    for (const [stage, kind, status] of [
      [offer!, 'offer', 'active'],
      [hired!, 'hired', 'hired'],
    ] as const) {
      await applications.changeApplications(asOwner(orgA, ada), [person!.id], {
        action: 'move',
        stageId: stage.id,
      })
      expect(await now()).toEqual([kind])
      const [row] = await getDb().select().from(application)
      expect(row!.status).toBe(status)
    }
  })

  it('are given to organizations from before the migration', async () => {
    const migration = readFileSync('drizzle/0013_default_stages.sql', 'utf8')
    const undone = new Error('undone')
    await expect(
      getDb().transaction(async (tx) => {
        await tx.execute(
          sql`alter table organization drop column default_stages`,
        )
        await tx.execute(sql.raw(migration))
        const rows = await tx
          .select({ stages: organization.defaultStages })
          .from(organization)
        expect(rows).toEqual([
          { stages: initialStages },
          { stages: initialStages },
        ])
        throw undone
      }),
    ).rejects.toBe(undone)
  })
})

it('the migration rewrites placeholders as [first name]', async () => {
  const update = readFileSync('drizzle/0008_settings.sql', 'utf8')
    .split('--> statement-breakpoint')
    .find((statement) => statement.includes('UPDATE'))!
  const [row] = await getDb()
    .insert(emailTemplate)
    .values({
      organizationId: orgA,
      kind: 'custom',
      name: 'Old',
      subject: '{{job_title}} at {{ company_name }}',
      body: 'Hi {{candidate_first_name}}, {{other}} stays.',
    })
    .returning({ id: emailTemplate.id })
  await getDb().execute(sql.raw(update))
  const [after] = await getDb()
    .select({ subject: emailTemplate.subject, body: emailTemplate.body })
    .from(emailTemplate)
    .where(eq(emailTemplate.id, row!.id))
  expect(after).toEqual({
    subject: '[job title] at [company]',
    body: 'Hi [first name], {{other}} stays.',
  })
})
