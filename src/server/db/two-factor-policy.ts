import { and, eq, isNotNull } from 'drizzle-orm'
import { formatDay } from '#/lib/two-factor-policy.ts'
import { addAuditEntry } from '#/server/db/audit.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { twoFactorDue } from '#/server/db/organizations.ts'
import { member, organization, user } from '#/server/db/schema.ts'
import { renderEmail } from '#/server/email-layout.ts'
import { getEnv } from '#/server/env.ts'
import { sendEmail } from '#/server/jobs/email.ts'

/** Requires two-factor sign-in of everyone in an organization, or no longer.
 * Returns since when it is required now. Does nothing when someone else has done
 * the same already: the 7 days and the emails are those of the first time. */
export const setTwoFactorRequired = (
  orgId: string,
  actorId: string,
  required: boolean,
) =>
  getDb().transaction(async (tx) => {
    const here = eq(organization.id, orgId)
    const [before] = await tx
      .select({ since: organization.twoFactorRequiredSince })
      .from(organization)
      .where(here)
      .for('no key update')
    if (!before || (before.since !== null) === required) {
      return before?.since ?? null
    }
    const since = required ? new Date() : null
    await tx
      .update(organization)
      .set({ twoFactorRequiredSince: since })
      .where(here)
    await addAuditEntry(
      tx,
      orgId,
      actorId,
      required ? 'two_factor_required' : 'two_factor_not_required',
    )
    await emailWithoutTwoFactor(tx, orgId)
    return since
  })

/** Tells the members who have to set up two-factor sign-in until when they can, or
 * only this one. */
export async function emailWithoutTwoFactor(
  tx: Tx,
  orgId: string,
  userId?: string,
) {
  const people = await tx
    .select({
      email: user.email,
      name: organization.name,
      due: twoFactorDue.mapWith(member.createdAt),
    })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, orgId),
        userId ? eq(member.userId, userId) : undefined,
        isNotNull(twoFactorDue),
      ),
    )
  for (const { email, name, due } of people) {
    await sendEmail(
      {
        to: email,
        subject: `${name} requires two-factor sign-in`,
        ...renderEmail({
          // Nobody knows the time zone of who reads it.
          body: `${name} now asks everyone on its team for a code from an authenticator app when they sign in. Set it up by ${formatDay(due, 'UTC', true)}. After that you cannot open ${name} in HirePug until you do.`,
          action: {
            label: 'Set up two-factor sign-in',
            url: `${getEnv().APP_URL}/dashboard/profile`,
          },
          footer:
            'Two-factor sign-in is a setting of your account, so once it is on, every sign-in asks for a code.',
        }),
      },
      tx,
    )
  }
}
