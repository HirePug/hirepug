import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { initialStages } from '#/lib/jobs.ts'
import { getAuth } from '#/server/auth.ts'
import { listAuditLog } from '#/server/db/audit.ts'
import { getDb } from '#/server/db/client.ts'
import { createJob } from '#/server/db/jobs.ts'
import {
  findMembership,
  findOrganization,
  listMembers,
  listPendingInvitations,
  listUserOrganizations,
  setLogoKey,
} from '#/server/db/organizations.ts'
import {
  invitation,
  jobMember,
  member,
  organization,
  user,
} from '#/server/db/schema.ts'
import { getEnv } from '#/server/env.ts'
import type { sendEmail } from '#/server/jobs/email.ts'

const sent = vi.hoisted(
  (): { to: string; subject: string; text: string }[] => [],
)
vi.mock('#/server/jobs/email.ts', () => ({
  sendEmail: vi.fn<typeof sendEmail>(async (message) => {
    sent.push(message)
  }),
}))

const api = () => getAuth().api

async function signUp(name: string) {
  const email = `${name}@example.com`
  const { headers, response } = await api().signUpEmail({
    body: { name, email, password: 'correct horse' },
    returnHeaders: true,
  })
  const cookie = headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
  return { id: response.user.id, email, headers: new Headers({ cookie }) }
}

async function createTeam(slug: string) {
  const owner = await signUp(`${slug}-owner`)
  const org = await api().createOrganization({
    body: { name: slug, slug },
    headers: owner.headers,
  })
  return { owner, orgId: org.id }
}

async function join(
  team: Awaited<ReturnType<typeof createTeam>>,
  name: string,
  role: 'admin' | 'member',
) {
  const person = await signUp(name)
  const invite = await api().createInvitation({
    body: { email: person.email, role, organizationId: team.orgId },
    headers: team.owner.headers,
  })
  await api().acceptInvitation({
    body: { invitationId: invite.id },
    headers: person.headers,
  })
  return person
}

beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  sent.length = 0
  getEnv().SIGNUP_MODE = 'open'
})

describe('tenant isolation', () => {
  async function twoTeams() {
    const a = await createTeam('org-a')
    const b = await createTeam('org-b')
    const bMember = await join(b, 'b-member', 'member')
    const bInvite = await api().createInvitation({
      body: { email: 'new@b.com', role: 'member', organizationId: b.orgId },
      headers: b.owner.headers,
    })
    return { a, b, bMember, bInvite }
  }

  it('the data-access layer only returns rows of the given organization', async () => {
    const { a, b } = await twoTeams()

    expect((await listMembers(a.orgId)).map((m) => m.email)).toEqual([
      'org-a-owner@example.com',
    ])
    expect(await listMembers(b.orgId)).toHaveLength(2)
    expect(await listPendingInvitations(a.orgId, 'owner')).toEqual([])
    expect(await listPendingInvitations(b.orgId, 'owner')).toHaveLength(1)
    expect(await listUserOrganizations(a.owner.id)).toEqual([
      { id: a.orgId, name: 'org-a' },
    ])

    await setLogoKey(a.orgId, 'a.png')
    expect((await findMembership(b.owner.id))?.logoKey).toBeNull()
  })

  it('asking for another organization falls back to your own', async () => {
    const { a, b } = await twoTeams()
    const membership = await findMembership(a.owner.id, b.orgId)
    expect(membership?.orgId).toBe(a.orgId)
  })

  it('an owner cannot read or change another organization', async () => {
    const { a, b, bMember, bInvite } = await twoTeams()
    const headers = a.owner.headers
    const [target] = await getDb()
      .select({ id: member.id })
      .from(member)
      .where(eq(member.userId, bMember.id))
    const before = await getDb()
      .select()
      .from(organization)
      .where(eq(organization.id, b.orgId))

    const attempts = [
      () =>
        api().updateOrganization({
          body: { organizationId: b.orgId, data: { name: 'hacked' } },
          headers,
        }),
      () =>
        api().createInvitation({
          body: {
            email: 'spy@a.com',
            role: 'admin',
            organizationId: b.orgId,
          },
          headers,
        }),
      () =>
        api().cancelInvitation({
          body: { invitationId: bInvite.id },
          headers,
        }),
      () =>
        api().acceptInvitation({
          body: { invitationId: bInvite.id },
          headers,
        }),
      () =>
        api().updateMemberRole({
          body: {
            memberId: target!.id,
            role: 'admin',
            organizationId: a.orgId,
          },
          headers,
        }),
      () =>
        api().removeMember({
          body: { memberIdOrEmail: target!.id, organizationId: a.orgId },
          headers,
        }),
      () =>
        api().setActiveOrganization({
          body: { organizationId: b.orgId },
          headers,
        }),
      () => api().listMembers({ query: { organizationId: b.orgId }, headers }),
      () =>
        api().getFullOrganization({
          query: { organizationId: b.orgId },
          headers,
        }),
    ]
    for (const attempt of attempts) {
      // A refusal, not a crash.
      await expect(attempt(), attempt.toString()).rejects.toSatisfy(
        (error: { statusCode?: number }) =>
          error.statusCode !== undefined && error.statusCode < 500,
      )
    }

    expect(await listMembers(b.orgId)).toHaveLength(2)
    expect(await listPendingInvitations(b.orgId, 'owner')).toHaveLength(1)
    expect(
      await getDb()
        .select()
        .from(organization)
        .where(eq(organization.id, b.orgId)),
    ).toEqual(before)
  })

  it('access ends as soon as a member is removed', async () => {
    const team = await createTeam('org-a')
    const person = await join(team, 'leaver', 'member')
    expect((await findMembership(person.id, team.orgId))?.role).toBe('member')

    await api().removeMember({
      body: { memberIdOrEmail: person.email, organizationId: team.orgId },
      headers: team.owner.headers,
    })
    expect(await findMembership(person.id, team.orgId)).toBeUndefined()
  })
})

it('the organization endpoints cannot set the default stages', async () => {
  const owner = await signUp('sneaky')
  const defaultStages = [{ name: 'Mine', kind: 'hired' }]
  const extra = { defaultStages, default_stages: defaultStages }
  const created = await api().createOrganization({
    body: { name: 'Sneaky', slug: 'sneaky', ...extra },
    headers: owner.headers,
  })
  await api().updateOrganization({
    body: { organizationId: created.id, data: { name: 'Renamed', ...extra } },
    headers: owner.headers,
  })
  expect(await findOrganization(created.id)).toMatchObject({
    name: 'Renamed',
    defaultStages: initialStages,
  })
})

describe('roles', () => {
  it('members cannot manage the team or the organization', async () => {
    const team = await createTeam('org-a')
    const { headers } = await join(team, 'plain', 'member')
    const organizationId = team.orgId

    await expect(
      api().createInvitation({
        body: { email: 'x@x.com', role: 'member', organizationId },
        headers,
      }),
    ).rejects.toMatchObject({ statusCode: 403 })
    await expect(
      api().updateOrganization({
        body: { organizationId, data: { name: 'mine' } },
        headers,
      }),
    ).rejects.toMatchObject({ statusCode: 403 })
  })

  it('admins cannot create, change or remove owners', async () => {
    const team = await createTeam('org-a')
    const admin = await join(team, 'boss', 'admin')
    const ownerRow = (await listMembers(team.orgId)).find(
      (m) => m.role === 'owner',
    )!
    const adminRow = (await listMembers(team.orgId)).find(
      (m) => m.role === 'admin',
    )!
    const organizationId = team.orgId
    const { headers } = admin

    await expect(
      api().updateMemberRole({
        body: { memberId: adminRow.id, role: 'owner', organizationId },
        headers,
      }),
    ).rejects.toThrow()
    await expect(
      api().updateMemberRole({
        body: { memberId: ownerRow.id, role: 'member', organizationId },
        headers,
      }),
    ).rejects.toThrow()
    await expect(
      api().removeMember({
        body: { memberIdOrEmail: ownerRow.id, organizationId },
        headers,
      }),
    ).rejects.toThrow()
    await expect(
      api().createInvitation({
        body: { email: 'x@x.com', role: 'owner', organizationId },
        headers,
      }),
    ).rejects.toThrow()
  })
})

it('an owner can remove another owner, but not the last one', async () => {
  const team = await createTeam('org-a')
  const second = await join(team, 'second-owner', 'member')
  await getDb()
    .update(member)
    .set({ role: 'owner' })
    .where(eq(member.userId, second.id))
  const remove = (memberIdOrEmail: string) =>
    api().removeMember({
      body: { memberIdOrEmail, organizationId: team.orgId },
      headers: team.owner.headers,
    })

  await remove(second.email)
  expect(await listMembers(team.orgId)).toHaveLength(1)
  await expect(remove(team.owner.email)).rejects.toMatchObject({
    statusCode: 400,
  })
})

it('removing someone hands their jobs in this company to an owner', async () => {
  const team = await createTeam('org-a')
  const other = await createTeam('org-b')
  const person = await join(team, 'leaver', 'member')
  const elsewhere = await join(other, 'helper', 'admin')
  // The same person is on both teams.
  await getDb()
    .insert(member)
    .values({ organizationId: other.orgId, userId: person.id })
  const lead = async (orgId: string) =>
    createJob({ orgId, userId: person.id, role: 'member' }, newJob)
  const jobId = await lead(team.orgId)
  const otherJobId = await lead(other.orgId)

  // Leaving by themselves is switched off.
  const left = await getAuth().handler(
    new Request(`${getEnv().APP_URL}/api/auth/organization/leave`, {
      method: 'POST',
      headers: {
        cookie: person.headers.get('cookie')!,
        origin: getEnv().APP_URL,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ organizationId: team.orgId }),
    }),
  )
  expect(left.status).toBe(404)
  // Someone from another company cannot take them off the jobs either.
  await expect(
    api().removeMember({
      body: { memberIdOrEmail: person.email, organizationId: team.orgId },
      headers: elsewhere.headers,
    }),
  ).rejects.toThrow()

  await api().removeMember({
    body: { memberIdOrEmail: person.email, organizationId: team.orgId },
    headers: team.owner.headers,
  })
  expect(await findMembership(person.id)).toMatchObject({ orgId: other.orgId })
  expect(
    await getDb()
      .select({
        jobId: jobMember.jobId,
        userId: jobMember.userId,
        role: jobMember.role,
      })
      .from(jobMember)
      .orderBy(jobMember.createdAt),
  ).toEqual([
    { jobId: otherJobId, userId: person.id, role: 'lead' },
    { jobId, userId: team.owner.id, role: 'lead' },
  ])
})

it('the audit log has sign-ins, role changes and removals', async () => {
  const team = await createTeam('org-a')
  const other = await createTeam('org-b')
  const person = await join(team, 'climber', 'member')
  const [row] = await getDb()
    .select({ id: member.id })
    .from(member)
    .where(eq(member.userId, person.id))
  await api().signInEmail({
    body: { email: person.email, password: 'correct horse' },
  })
  await api().updateMemberRole({
    body: { memberId: row!.id, role: 'admin', organizationId: team.orgId },
    headers: team.owner.headers,
  })
  await api().removeMember({
    body: { memberIdOrEmail: row!.id, organizationId: team.orgId },
    headers: team.owner.headers,
  })

  expect((await listAuditLog(team.orgId)).rows).toMatchObject([
    {
      type: 'member_removed',
      actor: 'org-a-owner',
      data: { member: 'climber' },
    },
    {
      type: 'role_changed',
      actor: 'org-a-owner',
      data: { member: 'climber', from: 'member', to: 'admin' },
    },
    { type: 'signed_in', actor: 'climber' },
  ])
  expect((await listAuditLog(other.orgId)).rows).toEqual([])
})

it('cookies are only sent over HTTPS when the app uses it', async () => {
  vi.resetModules()
  vi.stubEnv('APP_URL', 'https://hire.example.com')
  const { getAuth: getSecureAuth } = await import('#/server/auth.ts')
  const { headers } = await getSecureAuth().api.signUpEmail({
    body: {
      name: 'x',
      email: 'secure@example.com',
      password: 'correct horse',
    },
    returnHeaders: true,
  })
  vi.unstubAllEnvs()
  const cookies = headers.getSetCookie()
  expect(cookies).not.toEqual([])
  for (const cookie of cookies) {
    expect(cookie).toMatch(/^__Secure-/)
    expect(cookie).toMatch(/; HttpOnly/)
    expect(cookie).toMatch(/; Secure/)
    expect(cookie).toMatch(/; SameSite=Lax/)
  }
})

describe('invitations', () => {
  it('for the owner role are hidden from admins, who could use the link', async () => {
    const team = await createTeam('org-a')
    for (const role of ['owner', 'admin', 'member'] as const) {
      await api().createInvitation({
        body: { email: `${role}@x.com`, role, organizationId: team.orgId },
        headers: team.owner.headers,
      })
    }
    const roles = async (viewer: string) =>
      (await listPendingInvitations(team.orgId, viewer))
        .map((row) => row.role)
        .sort()
    expect(await roles('owner')).toEqual(['admin', 'member', 'owner'])
    expect(await roles('admin')).toEqual(['admin', 'member'])
  })

  it('are limited to ten a minute over HTTP', async () => {
    const statuses: number[] = []
    for (let i = 0; i < 11; i++) {
      const response = await getAuth().handler(
        new Request(
          'http://localhost:3000/api/auth/organization/invite-member',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: 'http://localhost:3000',
              'X-Forwarded-For': '10.9.9.9',
            },
            body: '{}',
          },
        ),
      )
      statuses.push(response.status)
    }
    expect(statuses.slice(0, 10)).not.toContain(429)
    expect(statuses[10]).toBe(429)
  })

  it('only work for the invited email', async () => {
    const team = await createTeam('org-a')
    const invite = await api().createInvitation({
      body: {
        email: 'right@example.com',
        role: 'member',
        organizationId: team.orgId,
      },
      headers: team.owner.headers,
    })
    const wrong = await signUp('wrong')
    await expect(
      api().acceptInvitation({
        body: { invitationId: invite.id },
        headers: wrong.headers,
      }),
    ).rejects.toMatchObject({ statusCode: 403 })
    expect(sent.at(-1)).toMatchObject({
      to: 'right@example.com',
      text: expect.stringContaining(`/invite/${invite.id}`),
    })
  })

  it('an organization can have more than 100 members', async () => {
    const team = await createTeam('org-a')
    const rows = await getDb()
      .insert(user)
      .values(
        Array.from({ length: 105 }, (_, i) => ({
          name: `u${i}`,
          email: `u${i}@x.com`,
        })),
      )
      .returning({ userId: user.id })
    await getDb()
      .insert(member)
      .values(rows.map((row) => ({ ...row, organizationId: team.orgId })))

    await join(team, 'one-more', 'member')
    expect(await listMembers(team.orgId)).toHaveLength(107)
  })
})

it("cuts long names, so emails cannot carry a stranger's text", async () => {
  const { response } = await api().signUpEmail({
    body: {
      name: 'x'.repeat(5000),
      email: 'long@example.com',
      password: 'correct horse',
    },
    returnHeaders: true,
  })
  const [row] = await getDb()
    .select({ name: user.name })
    .from(user)
    .where(eq(user.id, response.user.id))
  expect(row?.name).toHaveLength(80)
})

describe('organization details', () => {
  it.each([
    [{ name: 'Jobs', slug: 'jobs' }, 'reserved'],
    [{ name: 'Bad', slug: 'Not OK' }, 'lowercase'],
  ])('rejects %j', async (body, message) => {
    const { headers } = await signUp('founder')
    await expect(api().createOrganization({ body, headers })).rejects.toThrow(
      message,
    )
  })

  it('rejects a website that is not http', async () => {
    const team = await createTeam('org-a')
    await expect(
      api().updateOrganization({
        body: {
          organizationId: team.orgId,
          data: { website: 'javascript:alert(1)' },
        },
        headers: team.owner.headers,
      }),
    ).rejects.toThrow('full address')
  })
})

describe('SIGNUP_MODE=single', () => {
  beforeEach(() => {
    getEnv().SIGNUP_MODE = 'single'
  })

  it('closes sign-up after the first organization, except for invited people', async () => {
    const early = await signUp('early')
    const team = await createTeam('org-a')

    await expect(signUp('stranger')).rejects.toThrow('invite-only')
    await expect(
      api().createOrganization({
        body: { name: 'Second', slug: 'second' },
        headers: early.headers,
      }),
    ).rejects.toMatchObject({ statusCode: 403 })

    const invite = await api().createInvitation({
      body: {
        email: 'Invited@example.com',
        role: 'member',
        organizationId: team.orgId,
      },
      headers: team.owner.headers,
    })
    const invited = await signUp('invited')
    await api().acceptInvitation({
      body: { invitationId: invite.id },
      headers: invited.headers,
    })
    expect(await listMembers(team.orgId)).toHaveLength(2)
  })

  it('an expired invitation does not open sign-up', async () => {
    const team = await createTeam('org-a')
    await api().createInvitation({
      body: {
        email: 'late@example.com',
        role: 'member',
        organizationId: team.orgId,
      },
      headers: team.owner.headers,
    })
    await getDb()
      .update(invitation)
      .set({ expiresAt: new Date(Date.now() - 1000) })
    await expect(signUp('late')).rejects.toThrow('invite-only')
  })
})
