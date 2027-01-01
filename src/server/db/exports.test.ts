import { beforeEach, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { createApplication } from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import { deleteOrganization } from '#/server/db/deletion.ts'
import { exportApplications, exportCandidates } from '#/server/db/exports.ts'
import * as jobs from '#/server/db/jobs.ts'
import {
  candidateTable as candidate,
  organization,
  user,
} from '#/server/db/schema.ts'
import { createQueueTables } from '../../../test/queue.ts'
import { asOwner, joinAsOwner } from '../../../test/viewer.ts'

const everything = { q: '' } as const
const exports = { exportCandidates, exportApplications }

let orgId: string
let jobId: string
beforeEach(async () => {
  await createQueueTables()
  await getDb().delete(organization)
  await getDb().delete(user)
  const [org] = await getDb()
    .insert(organization)
    .values({ name: 'Acme', slug: 'acme' })
    .returning()
  const [owner] = await getDb()
    .insert(user)
    .values({ name: 'Olga', email: 'olga@x.com' })
    .returning()
  orgId = org!.id
  await joinAsOwner(owner!.id, orgId)
  const viewer = asOwner(orgId, owner!.id)
  jobId = await jobs.createJob(viewer, { ...newJob, title: 'Cook' })
  await createApplication(orgId, jobId, {
    fullName: 'Ann One',
    email: 'ann@x.com',
    phone: null,
    linkedinUrl: null,
    coverLetter: null,
    source: {},
    consentGivenAt: null,
    answers: [],
    resume: null,
  })
})

async function readRest(parts: AsyncGenerator<string>) {
  let text = ''
  for await (const part of parts) text += part
  return text.trim().split('\r\n')
}

for (const [name, read] of Object.entries(exports)) {
  it(`${name} fails when the organization is deleted before its rows are read`, async () => {
    for (const filter of [everything, { ...everything, jobId }]) {
      const whole = read(asOwner(orgId), filter)
      await whole.next()
      expect(await readRest(whole)).toEqual([expect.stringMatching(/^Ann One/)])
    }
    const parts = read(asOwner(orgId), everything)
    expect((await parts.next()).value).toMatch(/^Name,Email/)
    await deleteOrganization(orgId, 'Acme')
    await expect(readRest(parts)).rejects.toThrow('deleted during an export')
  })
}

it('fails when the organization is deleted between two batches', async () => {
  await getDb()
    .insert(candidate)
    .values(
      Array.from({ length: 600 }, (_, n) => ({
        organizationId: orgId,
        fullName: `Person ${n}`,
        email: `${n}@x.com`,
      })),
    )
  const whole = exportCandidates(asOwner(orgId), everything)
  await whole.next()
  expect(await readRest(whole)).toHaveLength(601)
  const parts = exportCandidates(asOwner(orgId), everything)
  await parts.next()
  expect((await parts.next()).value).toContain('Person ')
  await deleteOrganization(orgId, 'Acme')
  await expect(readRest(parts)).rejects.toThrow('deleted during an export')
})

it('exports the contact details of candidates', async () => {
  await getDb().update(candidate).set({
    phone: '1',
    pronouns: 'she/her',
    birthDate: '1990-03-04',
    location: 'Berlin',
    address: 'Main Street 1\nBerlin',
    linkedinUrl: 'https://linkedin.com/in/ann',
    githubUrl: 'https://github.com/ann',
    xUrl: 'https://x.com/ann',
    websiteUrl: 'https://ann.example.com',
  })
  const lines = await readRest(exportCandidates(asOwner(orgId), everything))
  expect(lines).toEqual([
    'Name,Email,Phone,Pronouns,Date of birth,Location,Address,LinkedIn,GitHub,X,Website,Applications,Added at (UTC)',
    expect.stringContaining(
      'Ann One,ann@x.com,1,she/her,1990-03-04,Berlin,"Main Street 1\nBerlin",https://linkedin.com/in/ann,https://github.com/ann,https://x.com/ann,https://ann.example.com,1,',
    ),
  ])
})
