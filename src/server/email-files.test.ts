import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq, sql } from 'drizzle-orm'
import type { PgBoss } from 'pg-boss'
import {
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
import { MAX_RESUME_BYTES, resumeTypes } from '#/lib/application.ts'
import type { AttachmentInput } from '#/lib/application.ts'
import { receiveApplication } from '#/server/applications.ts'
import { exportCandidate } from '#/server/candidate-export.ts'
import * as applications from '#/server/db/applications.ts'
import { listAuditLog } from '#/server/db/audit.ts'
import { getDb } from '#/server/db/client.ts'
import {
  deleteExpiredCandidates,
  deleteOrganization,
} from '#/server/db/deletion.ts'
import * as emails from '#/server/db/emails.ts'
import * as feedback from '#/server/db/feedback.ts'
import { deleteLeftoverFiles, deleteUnusedFiles } from '#/server/db/files.ts'
import * as jobs from '#/server/db/jobs.ts'
import {
  emailAttachment,
  emailCount,
  emailMessage,
  emailTemplate,
  emailTemplateFile,
  file,
  job as jobTable,
  organization,
  user,
} from '#/server/db/schema.ts'
import type { EmailMessage } from '#/server/drivers/email/index.ts'
import { getStorageDriver } from '#/server/drivers/storage/index.ts'
import { localDriver } from '#/server/drivers/storage/local.ts'
import { withUploads } from '#/server/email-files.ts'
import { getEnv } from '#/server/env.ts'
import { deliver } from '#/server/jobs/email.ts'
import { runtime } from '#/server/runtime.ts'
import { daysPass, deleteForGood } from '../../test/deletion.ts'
import { createQueueTables } from '../../test/queue.ts'
import { asOwner, joinAsOwner } from '../../test/viewer.ts'

type Sent = EmailMessage & { files?: { name: string; content: Buffer }[] }
const driver = vi.hoisted(() => ({
  send: vi.fn(async (_: object, __: string) => undefined),
}))
vi.mock('#/server/drivers/email/index.ts', () => ({
  getEmailDriver: () => driver,
}))
const queue = vi.fn(async (_: string, __: Sent & { keys: string[] }) => 'id')

const env = getEnv()
const root = mkdtempSync(join(tmpdir(), 'hirepug-files-'))
const text = { subject: 'Hi', body: 'Dear [first name]' }
const DAY = 86_400_000
const tomorrow = () => new Date(Date.now() + DAY)

let ada: string
let orgA: string
let orgB: string
let jobId: string
const viewer = () => asOwner(orgA, ada)

async function createOrg(name: string) {
  const [row] = await getDb()
    .insert(organization)
    .values({ name, slug: name.toLowerCase() })
    .returning()
  return row!.id
}

beforeAll(createQueueTables)
beforeEach(async () => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  env.STORAGE_LOCAL_PATH = root
  runtime.boss = { send: queue } as unknown as PgBoss
  await getDb().delete(organization)
  await getDb().delete(user)
  orgA = await createOrg('Acme')
  orgB = await createOrg('Other')
  const [row] = await getDb()
    .insert(user)
    .values({ name: 'Ada Boss', email: 'ada@x.com' })
    .returning()
  ada = row!.id
  await joinAsOwner(ada, orgA)
  jobId = await jobs.createJob(viewer(), { ...newJob, title: 'Cook' })
})
afterEach(() => {
  Object.assign(env, { BILLING_ENABLED: false, EMAIL_DAILY_CAP_TRIAL: 50 })
})

const upload = (name: string, content: string | Buffer, type = '') => ({
  name,
  file: new File([new Uint8Array(Buffer.from(content))], name, { type }),
})
const pdf = (name: string, content = name) =>
  upload(name, `%PDF-${content}`, resumeTypes.pdf)
const docx = (name: string) =>
  upload(name, 'PK\x03\x04 word/document.xml', resumeTypes.docx)
/** A PDF of exactly this size. */
const large = (name: string, bytes: number) =>
  upload(name, Buffer.concat([Buffer.from('%PDF-')], bytes), resumeTypes.pdf)

const input = (name: string) => ({
  fullName: name,
  email: `${name.toLowerCase()}@example.com`,
  phone: null,
  linkedinUrl: null,
  coverLetter: null,
  source: 'careers_page' as const,
  consentGivenAt: new Date(),
  resume: null,
  answers: [],
})
const apply = async (name: string) =>
  (await applications.createApplication(orgA, jobId, input(name))).id
const find = async (id: string) =>
  (await applications.findApplication(viewer(), id))!

const send = (id: string, attached: AttachmentInput[], sendAt?: Date) =>
  withUploads(viewer(), attached, (files) =>
    emails.sendCandidateEmail(viewer(), id, { ...text, files }, ada, sendAt),
  )
const schedule = async (id: string, attached: AttachmentInput[]) => {
  await send(id, attached, tomorrow())
  return (await find(id)).emails.find((row) => row.status === 'scheduled')!
}
const edit = async (
  id: string,
  emailId: string,
  attached: AttachmentInput[],
  at = tomorrow(),
) => {
  const email = (await find(id)).emails.find((row) => row.id === emailId)!
  return withUploads(viewer(), attached, (files) =>
    emails.editScheduledEmail(
      viewer(),
      id,
      emailId,
      email.createdAt,
      { ...text, files },
      at,
    ),
  )
}
const reject = (ids: string[], attached: AttachmentInput[]) =>
  withUploads(viewer(), attached, (files) =>
    applications.changeApplications(viewer(), ids, {
      action: 'reject',
      email: { ...text, files },
    }),
  )
const writeTo = (
  ids: string[],
  attached: AttachmentInput[],
  requestId?: string,
) =>
  withUploads(viewer(), attached, (files) =>
    emails.sendBulkEmail(viewer(), ids, { ...text, files }, requestId),
  )
const save = (
  templateId: string | undefined,
  attached: AttachmentInput[],
  name = 'Own',
) =>
  withUploads(viewer(), attached, (files) =>
    emails.saveTemplate(orgA, templateId, { ...text, name }, files),
  )
const template = async (name: string) =>
  (await emails.listTemplates(orgA)).find((row) => row.name === name)!
/** A new template with files. */
async function addTemplate(...attached: AttachmentInput[]) {
  await emails.listTemplates(orgA)
  await save(undefined, attached)
  return template('Own')
}

const inQueue = (name: string) =>
  queue.mock.calls.flatMap(([to, data]) => (to === name ? data : []))
/** The names of the files that each email took along, once it was sent. */
async function delivered() {
  driver.send.mockClear()
  for (const message of inQueue('email')) await deliver('1', message, false)
  return (driver.send.mock.calls as unknown as [Sent][]).map(
    ([{ to, files = [] }]) => [to, ...files.map(({ name }) => name)],
  )
}
const names = (files: { name: string }[]) => files.map(({ name }) => name)
const attachments = async (id: string) =>
  names((await find(id)).emails[0]!.attachments)

/** What the storage still has once the worker has deleted what it was told. */
async function stored(orgId = orgA) {
  for (const { keys } of inQueue('delete-files'))
    for (const key of keys) await getStorageDriver().delete(key)
  const folder = join(root, orgId, 'attachments')
  return existsSync(folder) ? readdirSync(folder).length : 0
}
const count = {
  files: () => getDb().$count(file),
  attachments: () => getDb().$count(emailAttachment),
  emails: () => getDb().$count(emailMessage),
}
/** As if everything happened two days ago. */
const twoDaysPass = async () => {
  const then = sql`now() - interval '2 days'`
  await getDb().update(file).set({ createdAt: then })
  await getDb().update(emailTemplateFile).set({ updatedAt: then })
}

describe('an email to a candidate', () => {
  it('takes its files along, unchanged and in their order', async () => {
    const id = await apply('Grace')
    await send(id, [docx('b.docx'), pdf('a.pdf', 'one'), pdf('a.pdf', 'two')])
    expect(await attachments(id)).toEqual(['b.docx', 'a.pdf', 'a.pdf'])
    const [message] = inQueue('email')
    expect(JSON.stringify(message)).not.toMatch(/%PDF|a\.pdf/)
    await deliver('1', message!, false)
    expect(driver.send.mock.calls[0]![0]).toMatchObject({
      files: [
        {
          name: 'b.docx',
          type: resumeTypes.docx,
          content: Buffer.from('PK\x03\x04 word/document.xml'),
        },
        {
          name: 'a.pdf',
          type: resumeTypes.pdf,
          content: Buffer.from('%PDF-one'),
        },
        { name: 'a.pdf', content: Buffer.from('%PDF-two') },
      ],
    })
    expect(JSON.stringify(await listAuditLog(orgA))).not.toContain('a.pdf')
  })

  it('is as before without files', async () => {
    const id = await apply('Grace')
    await send(id, [])
    expect(inQueue('email')[0]).not.toHaveProperty('fileIds')
    await deliver('1', inQueue('email')[0]!, false)
    expect(driver.send.mock.calls[0]![0]).not.toHaveProperty('files')
  })

  it('cleans the names', async () => {
    const id = await apply('Grace')
    await send(id, [pdf(`${'x'.repeat(300)}\u202e\n.pdf`)])
    const [name] = await attachments(id)
    expect(name).toHaveLength(200)
    expect(name).toMatch(/^x+ \.pdf$/)
  })

  it('can have exactly 10 MB in total, in one file or several', async () => {
    const id = await apply('Grace')
    await send(id, [large('a.pdf', MAX_RESUME_BYTES)])
    const half = MAX_RESUME_BYTES / 2
    await send(id, [large('a.pdf', half), large('b.pdf', half)])
    expect(await count.emails()).toBe(2)
    await expect(
      send(id, [large('a.pdf', half), large('b.pdf', half + 1)]),
    ).rejects.toThrow(
      'The files are larger than 10 MB together. Remove one or more.',
    )
    expect(await count.emails()).toBe(2)
    expect(await stored()).toBe(3)
  })

  it('is not sent when one of its files is lost', async () => {
    const id = await apply('Grace')
    await send(id, [pdf('a.pdf'), pdf('b.pdf')])
    const [row] = await getDb()
      .select()
      .from(file)
      .where(eq(file.originalName, 'b.pdf'))
    await getStorageDriver().delete(row!.storageKey)
    const [message] = inQueue('email')
    await expect(deliver('1', message!, false)).rejects.toThrow('is missing')
    expect((await find(id)).emails[0]!.status).toBe('queued')
    await expect(deliver('1', message!, true)).rejects.toThrow('is missing')
    expect((await find(id)).emails[0]!.status).toBe('failed')
    expect(driver.send).not.toHaveBeenCalled()
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
      'b.pdf',
    )
  })

  it('has one file for several people, which stays for the others', async () => {
    Object.assign(env, { BILLING_ENABLED: true, EMAIL_DAILY_CAP_TRIAL: 2 })
    const ids = [await apply('A'), await apply('B'), await apply('C')]
    await writeTo(ids, [pdf('a.pdf')])
    expect(await count.files()).toBe(1)
    expect(await stored()).toBe(1)
    expect(await delivered()).toEqual([
      ['a@example.com', 'a.pdf'],
      ['b@example.com', 'a.pdf'],
    ])
    // Also for the one above the limit.
    expect(await attachments(ids[2]!)).toEqual(['a.pdf'])
    const { candidate } = await find(ids[2]!)
    const download = await new Response(
      await exportCandidate(viewer(), candidate.id),
    ).text()
    for (const part of [
      '"status": "not_sent"',
      '"unsentReason": "daily_limit"',
      'attachments/1 a.pdf',
    ])
      expect(download).toContain(part)

    for (const [index, left] of [1, 1, 0].entries()) {
      const person = (await find(ids[index]!)).candidate.id
      await deleteForGood(orgA, ada, person)
      expect(await stored()).toBe(left)
    }
  })

  it('has its files once when it is requested again', async () => {
    const ids = [await apply('A'), await apply('B')]
    const request = (...attached: AttachmentInput[]) =>
      writeTo(ids, attached, 'form 1')
    await Promise.all([request(pdf('a.pdf')), request(pdf('a.pdf'))])
    await request(pdf('a.pdf'))
    // Another file with the same name, another name, and none.
    for (const other of [[pdf('a.pdf', 'new')], [pdf('b.pdf', 'a.pdf')], []])
      await expect(request(...other)).rejects.toThrow(
        'The first version was already saved: 2 emails queued.',
      )
    expect(await count.emails()).toBe(2)
    expect(await count.files()).toBe(1)
    expect(await stored()).toBe(1)
    expect(await delivered()).toEqual([
      ['a@example.com', 'a.pdf'],
      ['b@example.com', 'a.pdf'],
    ])
  })

  it('is in the download of the data, with its files', async () => {
    const id = await apply('Grace')
    await send(id, [pdf('a.pdf')])
    await schedule(id, [pdf('b.pdf')])
    const { candidate } = await find(id)
    const download = await new Response(
      await exportCandidate(viewer(), candidate.id),
    ).text()
    for (const part of ['attachments/1 b.pdf', 'attachments/2 a.pdf'])
      expect(download).toContain(part)
  })
})

describe('the download of the data', () => {
  it('has the type, the instructions and who was invited', async () => {
    const id = await apply('Grace')
    await feedback.saveInterview(viewer(), id, undefined, {
      date: '2099-01-05',
      time: '14:00',
      timeZone: 'UTC',
      durationMinutes: 45,
      locationType: 'phone',
      locationOrLink: '+1 555 0100',
      instructions: 'Have a pen ready',
      includeCandidate: false,
      notes: '',
      interviewerIds: [ada],
      sendEmail: false,
    })
    const { candidate } = await find(id)
    const download = await new Response(
      await exportCandidate(viewer(), candidate.id),
    ).text()
    for (const part of [
      '"locationType": "phone"',
      '"instructions": "Have a pen ready"',
      '"includeCandidate": false',
      '"candidateInvited": false',
    ])
      expect(download).toContain(part)
  })

  /** Starts the download of someone with three files. */
  async function start() {
    const id = await apply('Grace')
    await send(id, [pdf('a.pdf'), pdf('b.pdf'), pdf('c.pdf')])
    const { candidate } = await find(id)
    const get = vi.spyOn(localDriver, 'get')
    onTestFinished(() => get.mockRestore())
    const download = (await exportCandidate(viewer(), candidate.id))!
    return { get, reader: download.getReader() }
  }
  async function readAll(
    reader: ReadableStreamDefaultReader<Uint8Array>,
  ): Promise<void> {
    while (!(await reader.read()).done);
  }

  it('reads a file only when it gets to it', async () => {
    const { get, reader } = await start()
    expect(get).not.toHaveBeenCalled()
    await reader.read()
    expect(get).toHaveBeenCalledTimes(1)
    await readAll(reader)
    expect(get).toHaveBeenCalledTimes(3)
  })

  it('fails when the storage does, without private data in the log', async () => {
    const { get, reader } = await start()
    await reader.read()
    get.mockRejectedValueOnce(new Error('disk'))
    await expect(readAll(reader)).rejects.toThrow('The export failed.')
    const log = vi.mocked(console.error).mock.calls
    expect(log).toEqual([['[export]', new Error('disk')]])
  })

  it('fails when its files are deleted meanwhile', async () => {
    const { reader } = await start()
    await reader.read()
    await deleteOrganization(orgA, 'Acme')
    expect(await stored()).toBe(0)
    await expect(readAll(reader)).rejects.toThrow('The export failed.')
  })
})

describe('files that are refused', () => {
  const png = 'photo.png is not a PDF, DOC or DOCX file.'
  const many = Array.from({ length: 21 }, (_, n) => pdf(`${n}.pdf`))
  const bad: [string, AttachmentInput[], string][] = [
    ['a PNG', [upload('photo.png', 'PNG', 'image/png')], png],
    [
      'a PNG with another name',
      [upload('photo.pdf', 'PNG', resumeTypes.pdf)],
      'photo.pdf is not a valid PDF, DOC or DOCX file.',
    ],
    [
      'a PDF as DOCX',
      [upload('cv.docx', '%PDF-', resumeTypes.docx)],
      'cv.docx is not a valid PDF, DOC or DOCX file.',
    ],
    [
      'the type of something else',
      [upload('cv.pdf', '%PDF-', 'image/png')],
      'cv.pdf is not a valid PDF, DOC or DOCX file.',
    ],
    ['an empty file', [upload('photo.pdf', '')], 'photo.pdf is empty.'],
    ['a 21st file', many, 'Attach at most 20 files.'],
    [
      'too much',
      [large('a.pdf', MAX_RESUME_BYTES), pdf('b.pdf')],
      'The files are larger than 10 MB together. Remove one or more.',
    ],
  ]

  it.each(bad)('%s leaves nothing behind', async (_, files, message) => {
    Object.assign(env, { BILLING_ENABLED: true })
    const id = await apply('Grace')
    const other = await apply('Alan')
    const waiting = await schedule(id, [pdf('kept.pdf')])
    const own = await addTemplate(pdf('kept.pdf'))
    const counted = await getDb().select().from(emailCount)
    // One that is fine beside it, if there is room.
    const attached = files.length > 1 ? files : [pdf('good.pdf'), ...files]
    for (const run of [
      () => send(id, attached),
      () => edit(id, waiting.id, attached),
      () => reject([other], attached),
      () => writeTo([id, other], attached),
      () => save(own.id, attached),
      () => save(undefined, attached, 'New'),
      () =>
        withUploads(viewer(), attached, (ready) =>
          emails.sendTemplateTest(orgA, 'ada@x.com', { ...text, files: ready }),
        ),
    ])
      await expect(run()).rejects.toThrow(message)
    expect(await count.files()).toBe(2)
    expect(await count.attachments()).toBe(1)
    expect(await count.emails()).toBe(1)
    expect(await stored()).toBe(2)
    expect(await attachments(id)).toEqual(['kept.pdf'])
    expect(await template('Own')).toEqual(own)
    expect(await template('New')).toBeUndefined()
    expect((await find(other)).status).toBe('active')
    expect(await getDb().select().from(emailCount)).toEqual(counted)
    expect(inQueue('email')).toEqual([])
  })

  it.each([
    [
      'the daily limit',
      async (id: string) => {
        Object.assign(env, { BILLING_ENABLED: true, EMAIL_DAILY_CAP_TRIAL: 0 })
        return send(id, [pdf('a.pdf')])
      },
    ],
    ['the time', (id: string) => send(id, [pdf('a.pdf')], new Date(0))],
    [
      'the person it is from',
      (id: string) =>
        withUploads(viewer(), [pdf('a.pdf')], (files) =>
          emails.sendCandidateEmail(
            viewer(),
            id,
            { ...text, files },
            crypto.randomUUID(),
          ),
        ),
    ],
    [
      'a sample candidate',
      async (id: string) => {
        await getDb().update(jobTable).set({ isSample: true })
        return send(id, [pdf('a.pdf')])
      },
    ],
    [
      'one of several people of another company',
      (id: string) =>
        withUploads({ orgId: orgB, userId: ada }, [pdf('a.pdf')], (files) =>
          emails.sendBulkEmail(asOwner(orgB, ada), [id], { ...text, files }),
        ),
    ],
    [
      'the storage',
      (id: string) => {
        vi.spyOn(getStorageDriver(), 'put').mockRejectedValueOnce(
          new Error('No connection'),
        )
        return send(id, [pdf('a.pdf'), pdf('b.pdf')])
      },
    ],
  ])('nothing is left when %s refuses the email', async (_, run) => {
    const id = await apply('Grace')
    await expect(run(id)).rejects.toThrow()
    expect(await count.files()).toBe(0)
    expect(await count.emails()).toBe(0)
    expect(await stored()).toBe(0)
  })

  it('are those that the browser names and nobody may take', async () => {
    const id = await apply('Grace')
    const other = await apply('Alan')
    await send(other, [pdf('secret.pdf')])
    const waiting = await schedule(id, [pdf('own.pdf')])
    const own = await addTemplate(pdf('brochure.pdf'))
    const add = async (organizationId: string) => {
      const [row] = await getDb()
        .insert(file)
        .values({
          organizationId,
          storageKey: 'key',
          originalName: 'secret.pdf',
          mimeType: resumeTypes.pdf,
          sizeBytes: 1,
        })
        .returning()
      return row!.id
    }
    const elsewhere = await add(orgB)
    const [theirs] = await getDb()
      .insert(emailTemplate)
      .values({ ...text, organizationId: orgB, name: 'x', kind: 'custom' })
      .returning()
    await getDb().insert(emailTemplateFile).values({
      organizationId: orgB,
      templateId: theirs!.id,
      fileId: elsewhere,
      position: 0,
    })
    const inEmail = (await find(other)).emails[0]!.attachments[0]!.fileId!
    const before = await count.emails()
    // Of another email, of nothing yet, of another company, and none at all.
    for (const fileId of [
      inEmail,
      await add(orgA),
      elsewhere,
      crypto.randomUUID(),
    ]) {
      const attached = [{ id: fileId, name: 'mine.pdf' }]
      for (const run of [
        () => send(id, attached),
        () => edit(id, waiting.id, attached),
        () => reject([id], attached),
        () => save(own.id, attached),
      ])
        await expect(run()).rejects.toThrow(
          'mine.pdf is no longer there. Remove it from the list.',
        )
    }
    // An email that is edited keeps its own files, and no others.
    await expect(edit(id, waiting.id, own.files)).rejects.toThrow('no longer')
    // One that waits is no template.
    await expect(
      send(id, [{ id: waiting.attachments[0]!.fileId!, name: 'x.pdf' }]),
    ).rejects.toThrow('no longer')
    expect(await count.emails()).toBe(before)
    expect((await find(id)).status).toBe('active')
  })
})

describe('a template', () => {
  it('keeps its files, in the order of the editor', async () => {
    const own = await addTemplate(pdf('a.pdf'), docx('b.docx'))
    expect(own.files).toMatchObject([
      { name: 'a.pdf', size: 10 },
      { name: 'b.docx' },
    ])
    await save(own.id, [pdf('c.pdf'), own.files[1]!])
    expect(names((await template('Own')).files)).toEqual(['c.pdf', 'b.docx'])
    await save(own.id, [])
    expect((await template('Own')).files).toEqual([])
    // The others are as they were.
    expect((await template('Rejection')).files).toEqual([])
  })

  it('counts its files together with the own ones of an email', async () => {
    const id = await apply('Grace')
    const MB = 1024 * 1024
    const own = await addTemplate(large('a.pdf', 6 * MB))
    const attached = [large('b.pdf', 5 * MB), ...own.files]
    await expect(send(id, attached)).rejects.toThrow('larger than 10 MB')
    await send(id, [large('b.pdf', 4 * MB), ...own.files])
    expect(await attachments(id)).toEqual(['b.pdf', 'a.pdf'])
    expect(await count.files()).toBe(2)
  })

  it('changes no email that was sent or scheduled with it', async () => {
    const id = await apply('Grace')
    const own = await addTemplate(pdf('a.pdf'), pdf('b.pdf'))
    await send(id, own.files)
    const waiting = await schedule(id, own.files)
    await save(own.id, [own.files[0]!])
    await emails.deleteTemplate(orgA, own.id)
    await twoDaysPass()
    await deleteLeftoverFiles()
    expect(await stored()).toBe(2)
    await emails.sendScheduledNow(viewer(), id, waiting.id)
    expect(await delivered()).toEqual([
      ['grace@example.com', 'a.pdf', 'b.pdf'],
      ['grace@example.com', 'a.pdf', 'b.pdf'],
    ])
    for (const { attachments: list } of (await find(id)).emails)
      expect(names(list)).toEqual(['a.pdf', 'b.pdf'])
  })

  it('can lose a file while someone writes with it', async () => {
    const id = await apply('Grace')
    const own = await addTemplate(pdf('a.pdf'))
    await save(own.id, [])
    // They still get what they saw.
    await deleteLeftoverFiles()
    await send(id, own.files)
    await deleteForGood(orgA, ada, (await find(id)).candidate.id)
    await twoDaysPass()
    await deleteLeftoverFiles()
    const other = await apply('Alan')
    await expect(send(other, own.files)).rejects.toThrow(
      'a.pdf is no longer there. Remove it from the list.',
    )
    expect(await stored()).toBe(0)
  })

  it('comes back with its files, also when they were sent', async () => {
    const id = await apply('Grace')
    const own = await addTemplate(pdf('a.pdf'), pdf('b.pdf'))
    await send(id, own.files)
    await emails.deleteTemplate(orgA, own.id)
    await deleteLeftoverFiles()
    await save(undefined, own.files)
    expect((await template('Own')).files).toEqual(own.files)
    await twoDaysPass()
    await deleteLeftoverFiles()
    expect((await template('Own')).files).toEqual(own.files)
    for (const { id: fileId } of own.files)
      expect(await applications.findFileForUser(ada, fileId)).toBeDefined()
    expect(await stored()).toBe(2)
  })

  it('is tested with the files in the editor, which then go away', async () => {
    const own = await addTemplate(pdf('a.pdf'))
    await withUploads(viewer(), [...own.files, pdf('new.pdf')], (files) =>
      emails.sendTemplateTest(orgA, 'ada@x.com', { ...text, files }),
    )
    await deleteLeftoverFiles()
    expect(await delivered()).toEqual([['ada@x.com', 'a.pdf', 'new.pdf']])
    await twoDaysPass()
    await deleteLeftoverFiles()
    expect(await count.files()).toBe(1)
    expect(await stored()).toBe(1)
  })

  it('sends its files to whoever applies, or those of the own one of the job', async () => {
    const standard = (await emails.listTemplates(orgA)).find(
      ({ kind }) => kind === 'application_received',
    )!
    await save(standard.id, [pdf('standard.pdf')], standard.name)
    const receive = (name: string) =>
      receiveApplication(
        { id: orgA, name: 'Acme', slug: 'acme' },
        { id: jobId, title: 'Cook', slug: null },
        input(name),
      )
    await receive('Grace')
    const own = await addTemplate(pdf('own.pdf'))
    await jobs.updateFormSettings(viewer(), jobId, {
      confirmationTemplateId: own.id,
    })
    await receive('Alan')
    expect((await delivered()).sort()).toEqual([
      ['ada@x.com'],
      ['ada@x.com'],
      ['alan@example.com', 'own.pdf'],
      ['grace@example.com', 'standard.pdf'],
    ])
  })

  it('sends its files with an invitation, to the candidate only', async () => {
    const invitation = (await emails.listTemplates(orgA)).find(
      ({ kind }) => kind === 'interview',
    )!
    await save(invitation.id, [pdf('map.pdf')], invitation.name)
    const id = await apply('Grace')
    const meet = (time: string, interviewId?: string) =>
      feedback.saveInterview(viewer(), id, interviewId, {
        date: '2099-01-05',
        time,
        timeZone: 'UTC',
        durationMinutes: 45,
        locationType: 'video' as const,
        locationOrLink: '',
        instructions: '',
        includeCandidate: true,
        notes: '',
        interviewerIds: [ada],
        sendEmail: true,
      })
    await meet('14:00')
    const [interview] = await feedback.listInterviews(viewer(), id)
    const both = [['ada@x.com'], ['grace@example.com', 'map.pdf']]
    expect((await delivered()).sort()).toEqual(both)
    queue.mockClear()
    await meet('15:00', interview!.id)
    expect(inQueue('email').every(({ calendar }) => calendar)).toBe(true)
    expect((await delivered()).sort()).toEqual(both)
    queue.mockClear()
    await feedback.closeInterview(viewer(), id, interview!.id, 'canceled')
    expect((await delivered()).sort()).toEqual([
      ['ada@x.com'],
      ['grace@example.com'],
    ])
  })
})

it('a rejection sends its files to everyone, stored once', async () => {
  const ids = [await apply('A'), await apply('B'), await apply('C')]
  const own = await addTemplate(pdf('a.pdf'), pdf('b.pdf'))
  await reject(ids, [own.files[1]!, pdf('new.pdf')])
  expect((await delivered()).sort()).toEqual([
    ['a@example.com', 'b.pdf', 'new.pdf'],
    ['b@example.com', 'b.pdf', 'new.pdf'],
    ['c@example.com', 'b.pdf', 'new.pdf'],
  ])
  expect(await count.files()).toBe(3)
  expect(await template('Own')).toEqual(own)
})

describe('a scheduled email', () => {
  const kept = (email: {
    attachments: { name: string; fileId: string | null }[]
  }) => email.attachments.map(({ name, fileId }) => ({ name, id: fileId! }))

  it.each(['at its time', 'now'])(
    'goes %s with the files it was last saved with',
    async (when) => {
      const id = await apply('Grace')
      const first = await schedule(id, [pdf('a.pdf'), pdf('b.pdf')])
      await edit(id, first.id, kept(first))
      expect(await attachments(id)).toEqual(['a.pdf', 'b.pdf'])
      const [, second] = kept(first)
      await edit(id, first.id, [second!, pdf('c.pdf')])
      expect(await count.files()).toBe(2)
      expect(await stored()).toBe(2)
      if (when === 'now') {
        await emails.sendScheduledNow(viewer(), id, first.id)
      } else {
        await getDb()
          .update(emailMessage)
          .set({ scheduledFor: sql`now() - interval '1 second'` })
        await emails.sendDueEmail(first.id)
      }
      expect(await delivered()).toEqual([
        ['grace@example.com', 'b.pdf', 'c.pdf'],
      ])
      expect(await attachments(id)).toEqual(['b.pdf', 'c.pdf'])
    },
  )

  it('keeps all its files when a change is refused', async () => {
    const id = await apply('Grace')
    const email = await schedule(id, [pdf('a.pdf'), pdf('b.pdf')])
    await expect(
      edit(id, email.id, [pdf('c.pdf')], new Date(0)),
    ).rejects.toThrow('in the future')
    expect((await find(id)).emails[0]).toEqual(email)
    expect(await count.files()).toBe(2)
    expect(await stored()).toBe(2)
  })

  it('keeps them after it was canceled, also by a rejection', async () => {
    const id = await apply('Grace')
    const first = await schedule(id, [pdf('a.pdf')])
    await emails.cancelScheduledEmail(viewer(), id, first.id)
    await schedule(id, [pdf('b.pdf')])
    await applications.changeApplications(viewer(), [id], { action: 'reject' })
    await twoDaysPass()
    await deleteLeftoverFiles()
    const files = (await find(id)).emails.flatMap((email) => email.attachments)
    expect(names(files).sort()).toEqual(['a.pdf', 'b.pdf'])
    for (const { fileId } of files)
      expect(await applications.findFileForUser(ada, fileId!)).toBeDefined()
  })
})

describe('deleting', () => {
  const remove = {
    'by hand': async (candidateId: string) =>
      deleteForGood(orgA, ada, candidateId),
    'through the time limit': async () => {
      await getDb()
        .update(organization)
        .set({ retentionDaysWithConsent: 30, retentionDaysWithoutConsent: 30 })
      await getDb().execute(
        sql`update application set applied_at = now() - interval '99 days'`,
      )
      await getDb().execute(
        sql`update activity set created_at = now() - interval '99 days'`,
      )
      await getDb().execute(
        sql`update email_message set updated_at = now() - interval '99 days'`,
      )
      await deleteExpiredCandidates()
      await daysPass(31)
    },
  }
  it.each(Object.entries(remove))(
    'a candidate %s takes only their own files along',
    async (_, run) => {
      const [id, other] = [await apply('Grace'), await apply('Alan')]
      const own = await addTemplate(pdf('template.pdf'))
      await send(id, [pdf('sent.pdf'), ...own.files])
      await schedule(id, [pdf('waiting.pdf')])
      await reject([id, other], [pdf('both.pdf')])
      // Only Grace is out for long.
      await applications.changeApplications(viewer(), [other], {
        action: 'restore',
      })
      await run((await find(id)).candidate.id)
      expect(await applications.findApplication(viewer(), id)).toBeUndefined()
      expect(await count.attachments()).toBe(1)
      expect(
        names(
          await getDb().select({ name: file.originalName }).from(file),
        ).sort(),
      ).toEqual(['both.pdf', 'template.pdf'])
      expect(await stored()).toBe(2)
      expect(await delivered()).toContainEqual(['alan@example.com', 'both.pdf'])
      expect(await template('Own')).toEqual(own)
      // The last one who had it.
      await deleteForGood(orgA, ada, (await find(other)).candidate.id)
      expect(await stored()).toBe(1)
    },
  )

  it('a company takes the files of its templates along', async () => {
    const id = await apply('Grace')
    const own = await addTemplate(pdf('a.pdf'))
    await save(own.id, [pdf('b.pdf')])
    await send(id, [pdf('c.pdf')])
    await deleteOrganization(orgA, 'Acme')
    expect(await count.files()).toBe(0)
    expect(await stored()).toBe(0)
  })

  it('a company takes a file along that is still uploaded', async () => {
    const id = await apply('Grace')
    const { put } = localDriver
    const spy = vi
      .spyOn(localDriver, 'put')
      .mockImplementationOnce(async (...all) => {
        await deleteOrganization(orgA, 'Acme')
        // The worker is done before the file arrives.
        await stored()
        queue.mockClear()
        await put(...all)
      })
    onTestFinished(() => spy.mockRestore())
    await expect(send(id, [pdf('a.pdf')])).rejects.toThrow()
    expect(await stored()).toBe(0)
  })

  it('waits for an email that is getting the file right now', async () => {
    const id = await apply('Grace')
    const own = await addTemplate(pdf('a.pdf'))
    await getDb().delete(emailTemplateFile)
    const fileId = own.files[0]!.id
    let deleting: Promise<void> | undefined
    await getDb().transaction(async (tx) => {
      const [email] = await tx
        .insert(emailMessage)
        .values({ ...text, organizationId: orgA, applicationId: id, to: 'x' })
        .returning()
      await tx.insert(emailAttachment).values({
        organizationId: orgA,
        emailMessageId: email!.id,
        fileId,
        name: 'a.pdf',
        position: 0,
      })
      deleting = getDb().transaction((other) =>
        deleteUnusedFiles(other, [fileId]),
      )
      await vi.waitFor(async () => {
        const { rows } = await getDb().execute(
          sql`select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
        )
        expect(rows).toHaveLength(1)
      })
    })
    await deleting
    expect(await count.files()).toBe(1)
    expect(await stored()).toBe(1)
  })
})
