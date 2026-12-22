import { beforeEach, describe, expect, it } from 'vitest'
import { describeAudit } from '#/lib/audit.ts'
import { auditFailedSignIn, listAuditLog } from '#/server/db/audit.ts'
import { getDb } from '#/server/db/client.ts'
import { member, organization, user } from '#/server/db/schema.ts'

let orgA: string
let orgB: string

beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  const orgs = await getDb()
    .insert(organization)
    .values([
      { name: 'Acme', slug: 'acme' },
      { name: 'Other', slug: 'other' },
    ])
    .returning()
  orgA = orgs[0]!.id
  orgB = orgs[1]!.id
  const [ana] = await getDb()
    .insert(user)
    .values({ name: 'Ana Costa', email: 'ana@example.com' })
    .returning()
  await getDb()
    .insert(member)
    .values({ organizationId: orgA, userId: ana!.id, role: 'member' })
})

describe('auditFailedSignIn', () => {
  it('counts tries on one entry, in the teams of that person only', async () => {
    await auditFailedSignIn('Ana@Example.com ')
    await auditFailedSignIn('ana@example.com')
    await auditFailedSignIn('ana@example.com')

    const { rows } = await listAuditLog(orgA)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.actor).toBeNull()
    expect(describeAudit(rows[0]!.type, rows[0]!.data)).toBe(
      'Failed to sign in as Ana Costa, 3 times',
    )
    expect((await listAuditLog(orgB)).rows).toHaveLength(0)
  })

  it('ignores addresses without an account', async () => {
    await auditFailedSignIn('nobody@example.com')
    expect((await listAuditLog(orgA)).rows).toHaveLength(0)
  })

  it('is not shown as something HirePug did', async () => {
    await auditFailedSignIn('ana@example.com')
    const { rows } = await listAuditLog(orgA, { actor: 'hirepug' })
    expect(rows).toHaveLength(0)
  })
})
