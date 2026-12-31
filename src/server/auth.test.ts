import { inspect } from 'node:util'
import { eq, inArray, ne, sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { initialStages } from '#/lib/jobs.ts'
import {
  endOtherSessions,
  endSession,
  getAuth,
  listSessions,
} from '#/server/auth.ts'
import { listAuditLog } from '#/server/db/audit.ts'
import { getDb, getPool } from '#/server/db/client.ts'
import { getHiringTeam } from '#/server/db/job-access.ts'
import { createJob } from '#/server/db/jobs.ts'
import {
  findMembership,
  findOrganization,
  listMembers,
  listPendingInvitations,
  listUserOrganizations,
  setLogoKey,
  switchOrganization,
} from '#/server/db/organizations.ts'
import {
  invitation,
  job,
  jobMember,
  member,
  organization,
  session,
  subscription,
  user,
} from '#/server/db/schema.ts'
import { getEnv } from '#/server/env.ts'
import type { sendEmail } from '#/server/jobs/email.ts'
import { forBrowser } from '#/server/log-error.ts'
import { filterErrors } from '#/server/startup.ts'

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

const current = async (headers: Headers) =>
  (await api().getSession({ headers }))?.session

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

describe('where a new session starts', () => {
  const signInAgain = async (email: string) => {
    const { headers } = await api().signInEmail({
      body: { email, password: 'correct horse' },
      returnHeaders: true,
    })
    const cookie = headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')
    return new Headers({ cookie })
  }
  /** The company that a session works in. */
  const worksIn = async (headers: Headers) => {
    const { userId, activeOrganizationId } = (await current(headers))!
    return (await findMembership(userId, activeOrganizationId ?? undefined))
      ?.orgId
  }
  const startsIn = async (email: string) => worksIn(await signInAgain(email))
  const switchTo = (headers: Headers, organizationId: string) =>
    api().setActiveOrganization({ body: { organizationId }, headers })

  it('is the company used last, in whatever way they switched', async () => {
    const a = await createTeam('org-a')
    const { id, email, headers } = a.owner
    expect(await startsIn(email)).toBe(a.orgId)
    const second = await api().createOrganization({
      body: { name: 'Second', slug: 'second' },
      headers,
    })
    expect(await startsIn(email)).toBe(second.id)

    await switchTo(headers, a.orgId)
    expect(await startsIn(email)).toBe(a.orgId)

    const b = await createTeam('org-b')
    const invite = await api().createInvitation({
      body: { email, role: 'member', organizationId: b.orgId },
      headers: b.owner.headers,
    })
    await api().acceptInvitation({ body: { invitationId: invite.id }, headers })
    expect(await startsIn(email)).toBe(b.orgId)

    // As a link does.
    await switchOrganization(id, (await current(headers))!.id, second.id)
    expect(await worksIn(headers)).toBe(second.id)
    expect(await startsIn(email)).toBe(second.id)
  })

  it('leaves a session on another device where it is', async () => {
    const a = await createTeam('org-a')
    const { email, headers } = a.owner
    const phone = await signInAgain(email)
    await switchTo(phone, a.orgId)
    const b = await api().createOrganization({
      body: { name: 'Second', slug: 'second' },
      headers,
    })
    expect(await worksIn(phone)).toBe(a.orgId)

    // Using the phone extends its session, which is no switch.
    const { id, expiresAt } = (await current(phone))!
    const day = 24 * 60 * 60 * 1000
    await getDb()
      .update(session)
      .set({ expiresAt: new Date(expiresAt.getTime() - day) })
      .where(eq(session.id, id))
    await current(phone)
    const [extended] = await getDb()
      .select({ expiresAt: session.expiresAt })
      .from(session)
      .where(eq(session.id, id))
    expect(extended!.expiresAt.getTime()).toBeGreaterThanOrEqual(
      expiresAt.getTime(),
    )
    expect(await worksIn(phone)).toBe(a.orgId)
    expect(await startsIn(email)).toBe(b.id)
  })

  it('is the first company after leaving the last one, or its end', async () => {
    const a = await createTeam('org-a')
    const b = await createTeam('org-b')
    const person = await join(a, 'mover', 'member')
    // Never switched: as for accounts from before this was kept.
    await getDb().insert(member).values({
      organizationId: b.orgId,
      userId: person.id,
    })
    await getDb()
      .update(user)
      .set({ lastOrganizationId: null })
      .where(eq(user.id, person.id))
    expect(await startsIn(person.email)).toBe(a.orgId)

    await switchTo(person.headers, b.orgId)
    expect(await startsIn(person.email)).toBe(b.orgId)
    await api().removeMember({
      body: { memberIdOrEmail: person.email, organizationId: b.orgId },
      headers: b.owner.headers,
    })
    expect(await startsIn(person.email)).toBe(a.orgId)

    await getDb().insert(member).values({
      organizationId: b.orgId,
      userId: person.id,
    })
    await switchTo(person.headers, b.orgId)
    await getDb().delete(organization).where(eq(organization.id, b.orgId))
    expect(await startsIn(person.email)).toBe(a.orgId)
  })

  it('is never what the browser sends, and in no answer', async () => {
    const a = await createTeam('org-a')
    const b = await createTeam('org-b')
    const { email, headers } = a.owner
    await getDb().insert(member).values({
      organizationId: b.orgId,
      userId: a.owner.id,
    })
    const extra = {
      lastOrganizationId: b.orgId,
      last_organization_id: b.orgId,
      activeOrganizationId: b.orgId,
    }
    const signedIn = await api().signInEmail({
      body: { email, password: 'correct horse', ...extra },
    })
    const signedUp = await api().signUpEmail({
      body: {
        name: 'New',
        email: 'new@example.com',
        password: 'correct horse',
        ...extra,
      },
    })
    expect(
      await getDb()
        .select({ last: user.lastOrganizationId })
        .from(user)
        .where(inArray(user.email, [email, 'new@example.com']))
        .orderBy(user.createdAt),
    ).toEqual([{ last: a.orgId }, { last: null }])
    expect(await startsIn(email)).toBe(a.orgId)
    const answers = [signedIn, signedUp, await api().getSession({ headers })]
    expect(JSON.stringify(answers)).not.toMatch(/last_?organization/i)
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
      // Without the sample jobs.
      .where(inArray(jobMember.jobId, [jobId, otherJobId]))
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

describe('invitations to a job', () => {
  type Team = Awaited<ReturnType<typeof createTeam>>

  const newJobIn = ({ orgId, owner }: Team) =>
    createJob({ orgId, userId: owner.id, role: 'owner' }, newJob)

  const inviteTo = (
    { orgId, owner }: Team,
    email: string,
    onJob: { jobId?: string; jobRole?: string },
    headers = owner.headers,
    more: { role?: 'admin' | 'member' | 'owner'; resend?: boolean } = {},
  ) =>
    api().createInvitation({
      body: { email, role: 'member', organizationId: orgId, ...onJob, ...more },
      headers,
    })

  /** Whom the jobs have besides their leads. */
  const added = () =>
    getDb()
      .select({
        jobId: jobMember.jobId,
        userId: jobMember.userId,
        role: jobMember.role,
      })
      .from(jobMember)
      .where(ne(jobMember.role, 'lead'))

  const accept = (
    { headers }: { headers: Headers },
    invitationId: string,
    more = {},
  ) => api().acceptInvitation({ body: { invitationId, ...more }, headers })

  it.each(['full_access', 'can_hire', 'can_review', 'can_create'] as const)(
    'put someone on that job as %s, and on no other',
    async (jobRole) => {
      const team = await createTeam('org-a')
      const admin = await join(team, 'boss', 'admin')
      const jobId = await newJobIn(team)
      await newJobIn(team)
      // They have an account and a company already.
      const { owner: ivy, orgId: elsewhere } = await createTeam('ivy')
      const invite = await inviteTo(
        team,
        ivy.email,
        { jobId, jobRole },
        admin.headers,
      )
      expect(await getDb().select().from(invitation)).toContainEqual(
        expect.objectContaining({ id: invite.id, jobId, jobRole }),
      )
      expect(await added()).toEqual([])

      await accept(ivy, invite.id)
      expect((await findMembership(ivy.id, team.orgId))?.role).toBe('member')
      expect((await findMembership(ivy.id, elsewhere))?.role).toBe('owner')
      expect(await added()).toEqual([{ jobId, userId: ivy.id, role: jobRole }])
    },
  )

  it('are refused without a job of the company and a role on it', async () => {
    const team = await createTeam('org-a')
    const jobId = await newJobIn(team)
    const theirs = await newJobIn(await createTeam('org-b'))
    const jobRole = 'can_review'
    for (const onJob of [
      { jobId: theirs, jobRole },
      { jobId: crypto.randomUUID(), jobRole },
      { jobId: 'nonsense', jobRole },
      { jobId: '', jobRole: '' },
      { jobId, jobRole: 'lead' },
      { jobId, jobRole: 'boss' },
      { jobId },
      { jobRole },
    ]) {
      await expect(
        inviteTo(team, 'ivy@example.com', onJob),
        JSON.stringify(onJob),
      ).rejects.toMatchObject({ statusCode: 400 })
    }
    for (const role of ['admin', 'owner'] as const) {
      await expect(
        inviteTo(
          team,
          'ivy@example.com',
          { jobId, jobRole },
          team.owner.headers,
          { role },
        ),
        role,
      ).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(await getDb().select().from(invitation)).toEqual([])
    expect(sent).toEqual([])
  })

  it('cannot be sent by members, also not by who leads the job', async () => {
    const team = await createTeam('org-a')
    const person = await join(team, 'plain', 'member')
    const jobId = await createJob(
      { orgId: team.orgId, userId: person.id, role: 'member' },
      newJob,
    )
    const onJob = { jobId, jobRole: 'can_review' }
    sent.length = 0
    for (const role of ['lead', 'full_access'] as const) {
      await getDb().update(jobMember).set({ role })
      await expect(
        inviteTo(team, 'ivy@example.com', onJob, person.headers),
        role,
      ).rejects.toMatchObject({ statusCode: 403 })
    }
    expect(await listPendingInvitations(team.orgId, 'owner')).toEqual([])
    expect(sent).toEqual([])
  })

  it('cannot be sent by a read-only account', async () => {
    const team = await createTeam('org-a')
    const jobId = await newJobIn(team)
    await getDb()
      .insert(subscription)
      .values({
        organizationId: team.orgId,
        plan: 'starter',
        trialEndsAt: new Date(0),
      })
    getEnv().BILLING_ENABLED = true
    try {
      await expect(
        inviteTo(team, 'ivy@example.com', { jobId, jobRole: 'can_review' }),
      ).rejects.toMatchObject({ statusCode: 403 })
    } finally {
      getEnv().BILLING_ENABLED = false
    }
    expect(await listPendingInvitations(team.orgId, 'owner')).toEqual([])
    expect(sent).toEqual([])
  })

  it('are limited to ten a minute over HTTP', async () => {
    const team = await createTeam('org-a')
    const jobId = await newJobIn(team)
    const statuses: number[] = []
    for (let i = 0; i < 11; i++) {
      const response = await getAuth().handler(
        new Request(`${getEnv().APP_URL}/api/auth/organization/invite-member`, {
          method: 'POST',
          headers: {
            cookie: team.owner.headers.get('cookie')!,
            'Content-Type': 'application/json',
            Origin: getEnv().APP_URL,
            'X-Forwarded-For': '10.9.9.8',
          },
          body: JSON.stringify({
            email: `ivy${i}@example.com`,
            role: 'member',
            organizationId: team.orgId,
            jobId,
            jobRole: 'can_review',
          }),
        }),
      )
      statuses.push(response.status)
    }
    expect(statuses).toEqual([...Array.from({ length: 10 }, () => 200), 429])
    expect(await listPendingInvitations(team.orgId, 'owner')).toHaveLength(10)
  })

  it('give nothing when revoked, expired, used or for someone else', async () => {
    const team = await createTeam('org-a')
    const onJob = { jobId: await newJobIn(team), jobRole: 'can_review' }
    const ivy = await signUp('ivy')
    const wrong = await signUp('wrong')

    const revoked = await inviteTo(team, ivy.email, onJob)
    await expect(accept(wrong, revoked.id)).rejects.toMatchObject({
      statusCode: 403,
    })
    await api().cancelInvitation({
      body: { invitationId: revoked.id },
      headers: team.owner.headers,
    })
    const expired = await inviteTo(team, ivy.email, onJob)
    await getDb()
      .update(invitation)
      .set({ expiresAt: new Date(0) })
      .where(eq(invitation.id, expired.id))
    for (const { id } of [revoked, expired]) {
      await expect(accept(ivy, id)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(await findMembership(ivy.id)).toBeUndefined()
    expect(await added()).toEqual([])

    const used = await inviteTo(team, ivy.email, onJob)
    await accept(ivy, used.id)
    expect(await added()).toHaveLength(1)
    await api().removeMember({
      body: { memberIdOrEmail: ivy.email, organizationId: team.orgId },
      headers: team.owner.headers,
    })
    await expect(accept(ivy, used.id)).rejects.toMatchObject({
      statusCode: 400,
    })
    expect(await added()).toEqual([])
  })

  it('do not let someone choose the job or role when accepting', async () => {
    const team = await createTeam('org-a')
    const [jobId, otherId] = [await newJobIn(team), await newJobIn(team)]
    const ivy = await signUp('ivy')
    const max = await signUp('max')
    const more = { jobId: otherId, jobRole: 'full_access', role: 'admin' }
    const toJob = await inviteTo(team, ivy.email, {
      jobId,
      jobRole: 'can_review',
    })
    await accept(ivy, toJob.id, more)
    // One without a job puts nobody on a job.
    await accept(max, (await inviteTo(team, max.email, {})).id, more)
    expect(await added()).toEqual([
      { jobId, userId: ivy.id, role: 'can_review' },
    ])
    for (const { id } of [ivy, max]) {
      expect((await findMembership(id))?.role).toBe('member')
    }
  })

  it('keep the job when they are sent again', async () => {
    const team = await createTeam('org-a')
    const jobId = await newJobIn(team)
    const ivy = await signUp('ivy')
    const invite = await inviteTo(team, ivy.email, {
      jobId,
      jobRole: 'can_hire',
    })
    await inviteTo(team, ivy.email, {}, team.owner.headers, { resend: true })
    await accept(ivy, invite.id)
    expect(await added()).toEqual([{ jobId, userId: ivy.id, role: 'can_hire' }])
  })

  it('are only sent again after expiring when there is no newer one', async () => {
    const team = await createTeam('org-a')
    const [a, b] = [await newJobIn(team), await newJobIn(team)]
    const email = 'ivy@example.com'
    const old = await inviteTo(team, email, { jobId: a, jobRole: 'can_hire' })
    await getDb()
      .update(invitation)
      .set({ expiresAt: new Date(0) })
      .where(eq(invitation.id, old.id))
    const newer = await inviteTo(team, email, {
      jobId: b,
      jobRole: 'can_review',
    })
    const stored = () =>
      getDb().select().from(invitation).orderBy(invitation.createdAt)
    const before = await stored()
    expect(before).toHaveLength(2)
    sent.length = 0
    // As Settings does it.
    const sendAgain = () =>
      inviteTo(
        team,
        email,
        { jobId: a, jobRole: 'can_hire' },
        team.owner.headers,
        { resend: false },
      )
    await expect(sendAgain()).rejects.toMatchObject({
      body: { code: 'USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION' },
    })
    expect(await stored()).toEqual(before)
    expect(sent).toEqual([])

    await api().cancelInvitation({
      body: { invitationId: newer.id },
      headers: team.owner.headers,
    })
    const again = await sendAgain()
    expect(sent).toMatchObject([{ to: email }])
    const ivy = await signUp('ivy')
    await accept(ivy, again.id)
    expect(await added()).toEqual([
      { jobId: a, userId: ivy.id, role: 'can_hire' },
    ])
  })

  it('say so when someone joined but could not be put on the job', async () => {
    const team = await createTeam('org-a')
    const jobId = await newJobIn(team)
    const ivy = await signUp('ivy')
    const invite = await inviteTo(team, ivy.email, {
      jobId,
      jobRole: 'can_hire',
    })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await getDb().execute(
      sql`alter table job_member add constraint nobody_new check (role <> 'can_hire')`,
    )
    try {
      await expect(accept(ivy, invite.id)).rejects.toMatchObject({
        body: {
          code: 'JOINED_WITHOUT_JOB',
          message:
            'You joined org-a, but could not be added to the job. Ask an owner or admin to add you.',
        },
      })
      const logged = log.mock.calls.flat().join(' ')
      expect(logged).toContain('[invitation] could not add to the job:')
      expect(logged).toContain('nobody_new')
      expect(logged).not.toMatch(/ivy|@/i)
    } finally {
      log.mockRestore()
      await getDb().execute(
        sql`alter table job_member drop constraint nobody_new`,
      )
    }
    expect(await findMembership(ivy.id)).toMatchObject({
      orgId: team.orgId,
      role: 'member',
    })
    expect(await added()).toEqual([])
    await expect(accept(ivy, invite.id)).rejects.toMatchObject({
      statusCode: 400,
    })
  })

  it('still work without the job when it was deleted', async () => {
    const team = await createTeam('org-a')
    const jobId = await newJobIn(team)
    const ivy = await signUp('ivy')
    const invite = await inviteTo(team, ivy.email, {
      jobId,
      jobRole: 'can_review',
    })
    await getDb().delete(job).where(eq(job.id, jobId))
    await accept(ivy, invite.id)
    expect((await findMembership(ivy.id))?.orgId).toBe(team.orgId)
    expect(await added()).toEqual([])
  })

  it('are listed for owners and admins of the company only', async () => {
    const team = await createTeam('org-a')
    const other = await createTeam('org-b')
    const person = await join(team, 'plain', 'member')
    const jobId = await newJobIn(team)
    await getDb().insert(jobMember).values({
      organizationId: team.orgId,
      jobId,
      userId: person.id,
      role: 'full_access',
    })
    const onOther = { jobId: await newJobIn(team), jobRole: 'can_hire' }
    await inviteTo(team, 'max@example.com', onOther)
    await inviteTo(team, 'zoe@example.com', {})
    await inviteTo(team, 'ivy@example.com', { jobId, jobRole: 'can_review' })
    const seenBy = async (role: string, userId = team.owner.id) =>
      (await getHiringTeam({ orgId: team.orgId, userId, role }, jobId))
        .invitations
    for (const role of ['owner', 'admin']) {
      expect(await seenBy(role)).toMatchObject([
        { email: 'ivy@example.com', jobRole: 'can_review', expired: false },
      ])
    }
    expect(await seenBy('member', person.id)).toEqual([])
    await expect(
      getHiringTeam(
        { orgId: other.orgId, userId: other.owner.id, role: 'owner' },
        jobId,
      ),
    ).rejects.toThrow('This job does not exist.')
    // The endpoints of Better Auth hold them too.
    const query = { organizationId: team.orgId }
    await expect(
      api().listInvitations({ query, headers: person.headers }),
    ).rejects.toMatchObject({ statusCode: 403 })
    expect(
      (await api().getFullOrganization({ query, headers: person.headers }))
        ?.invitations,
    ).toEqual([])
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

describe('sessions', () => {
  const day = 86_400_000

  /** Signs in once more. */
  async function signInAgain(email: string) {
    const { headers } = await api().signInEmail({
      body: { email, password: 'correct horse' },
      returnHeaders: true,
    })
    const [cookie] = headers.getSetCookie()
    return new Headers({ cookie: cookie!.split(';')[0]! })
  }
  it('tells the browser nothing of a failure without the database', async () => {
    const ann = await signUp('ann')
    const log = vi.spyOn(console, 'error').mockReturnValue()
    const query = vi
      .spyOn(getPool(), 'query')
      .mockImplementation(() => Promise.reject(new Error('no connections')))
    const internal: unknown = await current(ann.headers).catch(
      (error: unknown) => error,
    )
    const listed: unknown = await listSessions(ann.id, ann.id).catch(
      (error: unknown) => error,
    )
    query.mockRestore()
    expect(internal).toHaveProperty('message', 'Failed to get session')
    expect(listed).toHaveProperty('message', expect.stringContaining('select'))
    for (const error of [internal, listed]) {
      expect(forBrowser(error)).toEqual(
        new Error('Something went wrong. Please try again.'),
      )
    }
    log.mockRestore()

    // What HirePug wrote for people stays, also when Better Auth passes it on.
    const refused: unknown = await api()
      .createOrganization({
        body: { name: 'Org', slug: 'Not a slug' },
        headers: ann.headers,
      })
      .catch((error: unknown) => error)
    expect(refused).toHaveProperty('statusCode', 400)
    for (const error of [refused, new Error('Only owners can do this.')]) {
      expect(forBrowser(error)).toBe(error)
    }
  })

  it('counts as signed out when the session is deleted while it is extended', async () => {
    const ann = await signUp('ann')
    const { id, expiresAt } = (await current(ann.headers))!
    // Two hours after it was last extended.
    await getDb()
      .update(session)
      .set({ expiresAt: new Date(expiresAt.getTime() - day / 12) })
      .where(eq(session.id, id))
    const { reading } = await getDb().transaction(async (tx) => {
      await tx.delete(session).where(eq(session.id, id))
      // Still finds the session, and then waits here to extend it.
      const read = api().getSession({ headers: ann.headers })
      await vi.waitFor(async () => {
        const { rows } = await getPool().query(
          `select from pg_stat_activity
           where datname = current_database() and wait_event_type = 'Lock'
             and query like 'update "session"%'`,
        )
        expect(rows).toHaveLength(1)
      })
      return { reading: read }
    })
    expect(await reading).toBeNull()
  })

  it('lists the sessions that still work, the current one first, without tokens', async () => {
    const ann = await signUp('ann')
    await signUp('ben')
    const second = await current(await signInAgain(ann.email))
    const expired = await current(await signInAgain(ann.email))
    await getDb()
      .update(session)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(session.id, expired!.id))
    // Also long after signing in, when Better Auth's own list is refused.
    const first = (await current(ann.headers))!
    await getDb()
      .update(session)
      .set({ createdAt: new Date(Date.now() - 3 * day) })
      .where(eq(session.id, first.id))
    await expect(api().listSessions({ headers: ann.headers })).rejects.toThrow()

    const rows = await listSessions(ann.id, first.id)
    expect(rows.map((row) => [row.id, row.current])).toEqual([
      [first.id, true],
      [second!.id, false],
    ])
    expect(Object.keys(rows[0]!).sort()).toEqual([
      'createdAt',
      'current',
      'device',
      'id',
      'ipAddress',
      'updatedAt',
    ])
  })

  it('ends one session, or all others', async () => {
    const ann = await signUp('ann')
    const others = [
      await signInAgain(ann.email),
      await signInAgain(ann.email),
      await signInAgain(ann.email),
    ]
    const { id } = (await current(others[0]!))!
    await endSession(ann.id, id)
    // Ended already.
    await endSession(ann.id, id)
    expect(await current(others[0]!)).toBeUndefined()
    expect(await current(others[1]!)).toBeDefined()

    await endOtherSessions(ann.id, (await current(ann.headers))!.id)
    expect(await current(others[1]!)).toBeUndefined()
    expect(await current(others[2]!)).toBeUndefined()
    expect(await current(ann.headers)).toBeDefined()
  })

  it('nobody sees or ends a session of someone else, also not an owner', async () => {
    const team = await createTeam('org-a')
    const mate = await join(team, 'mate', 'member')
    const own = (await current(team.owner.headers))!
    const { id } = (await current(mate.headers))!

    expect(
      (await listSessions(team.owner.id, own.id)).map((row) => row.id),
    ).toEqual([own.id])
    await endSession(team.owner.id, id)
    await endOtherSessions(team.owner.id, own.id)
    expect(await current(mate.headers)).toBeDefined()
  })

  it('writes when a session was last used once an hour', async () => {
    const ann = await signUp('ann')
    const { id } = (await current(ann.headers))!
    const usedAfter = async (minutes: number) => {
      const before = new Date(Date.now() - minutes * 60_000)
      await getDb()
        .update(session)
        .set({
          updatedAt: before,
          expiresAt: new Date(before.getTime() + 7 * day),
        })
        .where(eq(session.id, id))
      await current(ann.headers)
      const [row] = await listSessions(ann.id, id)
      return row!.updatedAt.getTime() > before.getTime()
    }
    expect(await usedAfter(59)).toBe(false)
    expect(await usedAfter(61)).toBe(true)
  })
})

describe('the log', () => {
  /** Everything written to the console meanwhile, with the filter that the
   * server starts with. */
  async function logOf(action: () => Promise<unknown>) {
    const methods = ['error', 'warn', 'info', 'log', 'debug'] as const
    const lines: string[] = []
    const spies = methods.map((method) =>
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        const values = args.map((arg) => inspect(arg, { depth: null }))
        lines.push(`${method}: ${values.join(' ')}`)
      }),
    )
    const consoleError = console.error
    filterErrors()
    try {
      await action()
    } finally {
      console.error = consoleError
      for (const spy of spies) spy.mockRestore()
    }
    return lines.join('\n')
  }

  /** The same, while every query fails, or only those with this text. */
  async function logOfFailure(
    action: () => Promise<unknown>,
    reason = 'no connections',
    only = '',
  ) {
    const pool = getPool()
    const run = pool.query.bind(pool)
    const query = vi
      .spyOn(pool, 'query')
      .mockImplementation((...args: Parameters<typeof run>) =>
        inspect(args[0]).includes(only)
          ? Promise.reject(new Error(reason))
          : run(...args),
      )
    try {
      return await logOf(action)
    } finally {
      query.mockRestore()
    }
  }

  const post = (path: string, body: object) =>
    getAuth().handler(
      new Request(`http://localhost:3000/api/auth${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:3000',
          'X-Forwarded-For': '10.8.8.8',
        },
        body: JSON.stringify(body),
      }),
    )

  async function expectEmptyFailure(response: Promise<Response>) {
    const answer = await response
    expect(answer.status).toBe(500)
    expect(await answer.text()).toBe('')
  }

  it('has no token when the session cannot be read', async () => {
    const ann = await signUp('ann')
    const { token } = (await current(ann.headers))!
    const read = () => expect(current(ann.headers)).rejects.toThrow()

    const log = await logOfFailure(read)
    expect(log).toContain('[auth]')
    expect(log).toContain('no connections')
    expect(log).not.toContain(token)

    expect(await logOfFailure(read, '')).toContain('a query failed')
  })

  it('has no values when only the person of a session cannot be read', async () => {
    const ann = await signUp('ann')
    const log = await logOfFailure(
      () => expect(current(ann.headers)).rejects.toThrow(),
      'no connections',
      'from "user"',
    )
    expect(log).toContain('no connections')
    expect(log).not.toContain(ann.id)
  })

  // Better Auth logs only the text of an error with "table" in it.
  it.each(['ann@example.com', 'ann@stable.com'])(
    'has no address when %s cannot sign in',
    async (email) => {
      const log = await logOfFailure(() =>
        expectEmptyFailure(
          post('/sign-in/email', { email, password: 'correct horse' }),
        ),
      )
      expect(log).toContain('[auth]')
      expect(log).toContain('no connections')
      expect(log).not.toContain(email)
    },
  )

  it('has no token of a link when a password cannot be reset', async () => {
    const token = 'secret-of-the-link'
    const log = await logOfFailure(() =>
      expectEmptyFailure(
        post('/reset-password', { token, newPassword: 'correct horse' }),
      ),
    )
    expect(log).toContain('[auth]')
    expect(log).toContain('no connections')
    expect(log).not.toContain(token)
  })

  it('keeps warnings, and the details of other errors', async () => {
    const { logger } = await getAuth().$context
    const log = await logOf(async () => {
      logger.info('not logged')
      logger.warn('Invalid id token', { provider: 'google' })
      logger.error('Failed to get user', new Error('Google said no'))
    })
    expect(log).toContain(
      "warn: '[auth]' 'Invalid id token' { provider: 'google' }",
    )
    expect(log).toContain("error: '[auth]' 'Failed to get user' Error: Google")
    expect(log).not.toContain('not logged')
  })

  // `pg` gives its errors a `where`, and a transaction that cannot begin fails
  // with one that is no failed query.
  it('keeps an error of the database itself', async () => {
    const { logger } = await getAuth().$context
    const error = Object.assign(new Error('too many clients'), {
      where: undefined,
    })
    const log = await logOf(async () => logger.error('error', error))
    expect(log).toContain('too many clients')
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
