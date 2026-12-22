import { readFileSync } from 'node:fs'
import { eq, sql } from 'drizzle-orm'
import type { PgBoss } from 'pg-boss'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import * as applications from '#/server/db/applications.ts'
import { addAuditEntry, listAuditLog } from '#/server/db/audit.ts'
import { getDb } from '#/server/db/client.ts'
import * as emails from '#/server/db/emails.ts'
import * as jobs from '#/server/db/jobs.ts'
import {
  countOrganizationData,
  findOrganization,
  setEmbedOpen,
} from '#/server/db/organizations.ts'
import { emailTemplate, organization, user } from '#/server/db/schema.ts'
import { runtime } from '#/server/runtime.ts'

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
  applications.createApplication(orgA, jobId, {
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

beforeEach(async () => {
  send.mockClear()
  runtime.boss = { send } as unknown as PgBoss
  await getDb().delete(organization)
  await getDb().delete(user)
  orgA = await createOrg('Acme')
  orgB = await createOrg('Other')
  ada = await createUser('Ada')
  bob = await createUser('Bob')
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
    const jobId = await jobs.createJob(orgA, ada, { ...newJob, title: 'Cook' })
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

  it('counts what deleting would remove', async () => {
    const jobId = await jobs.createJob(orgA, ada, { ...newJob, title: 'Cook' })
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
