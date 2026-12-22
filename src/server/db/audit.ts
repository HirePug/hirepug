import { and, desc, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm'
import { auditGroups } from '#/lib/audit.ts'
import type { AuditData, AuditGroup, AuditType } from '#/lib/audit.ts'
import { isUuid } from '#/lib/schemas.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { auditLog, member, user } from '#/server/db/schema.ts'

/** `actorId` is empty when HirePug did it by itself. */
export async function addAuditEntry(
  db: Tx | ReturnType<typeof getDb>,
  organizationId: string,
  actorId: string | null,
  type: AuditType,
  data: AuditData = {},
) {
  await db.insert(auditLog).values({ organizationId, actorId, type, data })
}

/** Signing in gives access to every organization that someone belongs to. */
export async function auditSignIn(userId: string) {
  const teams = await getDb()
    .select({ organizationId: member.organizationId })
    .from(member)
    .where(eq(member.userId, userId))
  if (teams.length === 0) return
  await getDb()
    .insert(auditLog)
    .values(
      teams.map((team) => ({
        ...team,
        actorId: userId,
        type: 'signed_in' as const,
      })),
    )
}

/** A wrong password for a team member's address. Tries within an hour add
 * up on one entry, so guessing doesn't bury the rest of the log. Addresses
 * without an account are left out: there is no team to tell. */
export async function auditFailedSignIn(email: string) {
  const [account] = await getDb()
    .select({ id: user.id, name: user.name })
    .from(user)
    .where(eq(user.email, email.trim().toLowerCase()))
  if (!account) return
  const teams = await getDb()
    .select({ organizationId: member.organizationId })
    .from(member)
    .where(eq(member.userId, account.id))
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000)
  for (const { organizationId } of teams) {
    // shortcut: two failures in the same instant can make two entries. Lock
    // the row if exact counts ever matter.
    const [recent] = await getDb()
      .select({ id: auditLog.id, data: auditLog.data })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.organizationId, organizationId),
          eq(auditLog.type, 'sign_in_failed'),
          sql`${auditLog.data}->>'memberId' = ${account.id}`,
          gt(auditLog.createdAt, hourAgo),
        ),
      )
      .orderBy(desc(auditLog.createdAt))
      .limit(1)
    if (recent) {
      await getDb()
        .update(auditLog)
        .set({
          data: { ...recent.data, count: (recent.data.count ?? 1) + 1 },
          createdAt: new Date(),
        })
        .where(eq(auditLog.id, recent.id))
    } else {
      await addAuditEntry(getDb(), organizationId, null, 'sign_in_failed', {
        member: account.name,
        memberId: account.id,
        count: 1,
      })
    }
  }
}

/** Who an entry is by: a user's id, or "hirepug" for what HirePug did itself. */
export type AuditFilters = {
  group?: AuditGroup
  actor?: string
  limit?: number
}

/** The newest entries of the audit log, and who appears in it. */
export async function listAuditLog(
  orgId: string,
  { group, actor, limit = 50 }: AuditFilters = {},
) {
  const inOrg = eq(auditLog.organizationId, orgId)
  const rows = await getDb()
    .select({
      id: auditLog.id,
      actor: user.name,
      type: auditLog.type,
      data: auditLog.data,
      createdAt: auditLog.createdAt,
    })
    .from(auditLog)
    .leftJoin(user, eq(user.id, auditLog.actorId))
    .where(
      and(
        inOrg,
        group && inArray(auditLog.type, auditGroups[group]),
        actor === 'hirepug'
          ? and(isNull(auditLog.actorId), ne(auditLog.type, 'sign_in_failed'))
          : actor && isUuid(actor)
            ? eq(auditLog.actorId, actor)
            : undefined,
      ),
    )
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    // One more, to know whether there are older ones.
    .limit(limit + 1)
  const people = await getDb()
    .selectDistinct({ id: auditLog.actorId, name: user.name })
    .from(auditLog)
    .leftJoin(user, eq(user.id, auditLog.actorId))
    .where(inOrg)
  return {
    rows: rows.slice(0, limit),
    more: rows.length > limit,
    people: people
      .map(({ id, name }) => ({ id: id ?? 'hirepug', name: name ?? 'HirePug' }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  }
}
