import { and, asc, desc, eq, gt, inArray, notLike, sql } from 'drizzle-orm'
import type { Column } from 'drizzle-orm'
import type { z } from 'zod'
import type { DefaultStages } from '#/lib/jobs.ts'
import type { RetentionConsent, careersSettingsSchema } from '#/lib/schemas.ts'
import { getDb } from '#/server/db/client.ts'
import {
  candidate,
  invitation,
  job,
  member,
  organization,
  scorecard,
  session,
  user,
} from '#/server/db/schema.ts'

// Data access for organizations. `orgId` must always come from the caller's
// verified membership (see lib/middleware.ts), never from client input.

/** Whether someone is on the team: a user's id, or a column with ids. */
export const isMember = (orgId: string, userId: string | Column) =>
  and(eq(member.organizationId, orgId), eq(member.userId, userId))

/** The organization the user is working in: the preferred one if they belong to it, else their first. */
export async function findMembership(userId: string, preferredId?: string) {
  const [row] = await getDb()
    .select({
      orgId: organization.id,
      userId: member.userId,
      name: organization.name,
      slug: organization.slug,
      logoKey: organization.logoKey,
      website: organization.website,
      role: member.role,
    })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(eq(member.userId, userId))
    .orderBy(
      ...(preferredId ? [desc(eq(organization.id, preferredId))] : []),
      asc(member.createdAt),
    )
    .limit(1)
  return row
}

/** Where a new session of theirs starts. Undefined for the one they joined first. */
export async function findLastOrganization(userId: string) {
  const [row] = await getDb()
    .select({ orgId: member.organizationId })
    .from(user)
    .innerJoin(
      member,
      and(
        eq(member.userId, user.id),
        eq(member.organizationId, user.lastOrganizationId),
      ),
    )
    .where(eq(user.id, userId))
  return row?.orgId
}

/** Makes one of their organizations the current one of a browser. It has more than
 * one session just after one was replaced, all with the same time of signing in. */
export const switchOrganization = (
  userId: string,
  sessionId: string,
  orgId: string,
) =>
  getDb().transaction(async (tx) => {
    // First, so that it waits for a session that is being replaced.
    await tx
      .update(user)
      .set({ lastOrganizationId: orgId })
      .where(eq(user.id, userId))
    await tx
      .update(session)
      .set({ activeOrganizationId: orgId })
      .where(
        and(
          eq(session.userId, userId),
          inArray(
            session.createdAt,
            tx
              .select({ createdAt: session.createdAt })
              .from(session)
              .where(eq(session.id, sessionId)),
          ),
        ),
      )
  })

export function listUserOrganizations(userId: string) {
  return getDb()
    .select({ id: organization.id, name: organization.name })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(eq(member.userId, userId))
    .orderBy(asc(organization.name))
}

export function listMembers(orgId: string) {
  return getDb()
    .select({
      id: member.id,
      userId: user.id,
      name: user.name,
      email: user.email,
      role: member.role,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.organizationId, orgId))
    .orderBy(asc(member.createdAt))
}

/**
 * The pending invitations of a company, or only those for one of its jobs.
 * Only owners may see invitations for the owner role: the link alone lets
 * someone join when this instance does not verify email addresses.
 */
export function listPendingInvitations(
  orgId: string,
  viewerRole: string,
  jobId?: string,
) {
  return getDb()
    .select({
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      jobId: invitation.jobId,
      jobTitle: job.title,
      jobRole: invitation.jobRole,
      expired: sql<boolean>`${invitation.expiresAt} < now()`,
    })
    .from(invitation)
    .leftJoin(job, eq(job.id, invitation.jobId))
    .where(
      and(
        eq(invitation.organizationId, orgId),
        eq(invitation.status, 'pending'),
        viewerRole === 'owner'
          ? undefined
          : notLike(invitation.role, '%owner%'),
        jobId ? eq(invitation.jobId, jobId) : undefined,
      ),
    )
    .orderBy(desc(invitation.createdAt))
}

export async function setLogoKey(orgId: string, logoKey: string | null) {
  await getDb()
    .update(organization)
    .set({ logoKey })
    .where(eq(organization.id, orgId))
}

export async function updateCareersSettings(
  orgId: string,
  {
    defaultBrandColor,
    ...settings
  }: Partial<z.output<typeof careersSettingsSchema>> & {
    defaultBrandColor?: string
  },
) {
  await getDb()
    .update(organization)
    .set({
      ...(defaultBrandColor && {
        brandColor: sql`coalesce(${organization.brandColor}, ${defaultBrandColor})`,
      }),
      ...settings,
    })
    .where(eq(organization.id, orgId))
}

export async function setEmbedOpen(
  orgId: string,
  embedOpen: 'widget' | 'page',
) {
  await getDb()
    .update(organization)
    .set({ embedOpen })
    .where(eq(organization.id, orgId))
}

/** Changes the box on the apply form that lets people be kept for longer. */
export async function setRetentionConsent(
  orgId: string,
  { text, required }: Partial<RetentionConsent>,
) {
  await getDb()
    .update(organization)
    .set({ retentionConsentText: text, retentionConsentRequired: required })
    .where(eq(organization.id, orgId))
}

/**
 * Replaces the default stages. `original` is the list that the change was made
 * to: if another one is stored, someone else saved first. A scorecard that a
 * stage gets must still be offered, or with `isUndo` only exist.
 */
export async function updateDefaultStages(
  orgId: string,
  stages: DefaultStages,
  original: DefaultStages,
  isUndo = false,
) {
  await getDb().transaction(async (tx) => {
    // From here on, changes to the scorecards wait.
    const rows = await tx
      .update(organization)
      .set({ defaultStages: stages })
      .where(
        and(
          eq(organization.id, orgId),
          eq(organization.defaultStages, original),
        ),
      )
      .returning({ id: organization.id })
    if (rows.length === 0) {
      throw new Error(
        'Someone else changed these stages, so your change was not saved. The list now shows theirs.',
      )
    }
    const had = original.map((stage) => stage.scorecardId)
    const added = new Set(
      stages.flatMap(({ scorecardId }) =>
        scorecardId && !had.includes(scorecardId) ? scorecardId : [],
      ),
    )
    const found = await tx.$count(
      scorecard,
      and(
        eq(scorecard.organizationId, orgId),
        inArray(scorecard.id, [...added]),
        isUndo ? undefined : eq(scorecard.archived, false),
      ),
    )
    if (found < added.size) {
      throw new Error(
        'This scorecard is no longer in the list. Choose another one.',
      )
    }
  })
}

/** How many jobs and candidates an organization has. */
export async function countOrganizationData(orgId: string) {
  const [jobs, candidates] = await Promise.all([
    getDb().$count(job, eq(job.organizationId, orgId)),
    getDb().$count(candidate, eq(candidate.organizationId, orgId)),
  ])
  return { jobs, candidates }
}

export async function findOrganization(orgId: string) {
  const [row] = await getDb()
    .select()
    .from(organization)
    .where(eq(organization.id, orgId))
  return row
}

// The functions below answer public or pre-membership questions and take no
// orgId from a session.

const usableInvitation = () =>
  and(eq(invitation.status, 'pending'), gt(invitation.expiresAt, new Date()))

/** For the invite page. Knowing the invitation's id is the proof of access. */
export async function findInvitation(id: string) {
  const [row] = await getDb()
    .select({
      id: invitation.id,
      email: invitation.email,
      organizationName: organization.name,
      inviterName: user.name,
    })
    .from(invitation)
    .innerJoin(organization, eq(organization.id, invitation.organizationId))
    .innerJoin(user, eq(user.id, invitation.inviterId))
    .where(and(eq(invitation.id, id), usableInvitation()))
  return row
}

export async function hasUsableInvitation(email: string): Promise<boolean> {
  const rows = await getDb()
    .select({ id: invitation.id })
    .from(invitation)
    .where(
      and(
        eq(sql`lower(${invitation.email})`, email.toLowerCase()),
        usableInvitation(),
      ),
    )
    .limit(1)
  return rows.length > 0
}

export async function organizationExists(): Promise<boolean> {
  const rows = await getDb()
    .select({ id: organization.id })
    .from(organization)
    .limit(1)
  return rows.length > 0
}

export async function isSlugTaken(slug: string): Promise<boolean> {
  const rows = await getDb()
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.slug, slug))
  return rows.length > 0
}

/** Logos are public: they appear on careers pages. */
export async function findLogoKey(orgId: string): Promise<string | null> {
  const [row] = await getDb()
    .select({ logoKey: organization.logoKey })
    .from(organization)
    .where(eq(organization.id, orgId))
  return row?.logoKey ?? null
}

/** For the public careers page. */
export async function findOrganizationBySlug(slug: string) {
  const [row] = await getDb()
    .select()
    .from(organization)
    .where(eq(organization.slug, slug))
  return row
}
