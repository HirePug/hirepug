import type { GenericEndpointContext } from '@better-auth/core'
import {
  defineRequestState,
  getCurrentAuthEndpointContext,
} from '@better-auth/core/context'
import type { MicrosoftEntraIDProfile } from '@better-auth/core/social-providers'
import { appendQueryParams } from '@better-auth/core/utils/url'
import { betterAuth } from 'better-auth'
import type { Session } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import {
  APIError,
  createAuthMiddleware,
  getOAuthState,
  getSessionFromCtx,
  isAPIError,
} from 'better-auth/api'
import { parseCookies } from 'better-auth/cookies'
import {
  TWO_FACTOR_ERROR_CODES,
  organization,
  twoFactor,
} from 'better-auth/plugins'
import { tanstackStartCookies } from 'better-auth/tanstack-start'
import {
  and,
  desc,
  eq,
  gt,
  isNotNull,
  isNull,
  like,
  lte,
  notExists,
  notInArray,
  or,
  sql,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { z } from 'zod'
import { deviceName } from '#/lib/device.ts'
import { invitedJobSchema } from '#/lib/jobs.ts'
import {
  createOrganizationSchema,
  isUuid,
  termsMessage,
  updateOrganizationSchema,
} from '#/lib/schemas.ts'
import { blockedMessage, isOver } from '#/lib/two-factor-policy.ts'
import { shownIp } from '#/server/client-ip.ts'
import {
  addAuditEntry,
  auditFailedSignIn,
  auditSignIn,
} from '#/server/db/audit.ts'
import { isReadOnly } from '#/server/db/billing.ts'
import { getDb } from '#/server/db/client.ts'
import {
  jobExists,
  joinInvitedJob,
  removeMember,
} from '#/server/db/job-access.ts'
import {
  findLastOrganization,
  findMembership,
  hasUsableInvitation,
  listTwoFactorRequirements,
  organizationExists,
  switchOrganization,
} from '#/server/db/organizations.ts'
import { createSampleJob } from '#/server/db/sample-job.ts'
import * as schema from '#/server/db/schema.ts'
import { emailWithoutTwoFactor } from '#/server/db/two-factor-policy.ts'
import { renderEmail } from '#/server/email-layout.ts'
import { getEnv } from '#/server/env.ts'
import { sendEmail } from '#/server/jobs/email.ts'
import { logError, withoutQuery } from '#/server/log-error.ts'

// The "Last updated" date of https://hirepug.com/terms. Change it whenever that
// date changes, or new accounts are recorded with the wrong version.
const TERMS_VERSION = '2026-12-27'

/** False on a single-organization instance once that organization exists. */
export async function canCreateOrganization(): Promise<boolean> {
  // shortcut: two people creating the first organization in the same instant
  // both succeed. Take a lock if that ever matters on a new instance.
  return getEnv().SIGNUP_MODE === 'open' || !(await organizationExists())
}

function assertValid(check: z.ZodSafeParseResult<unknown>) {
  if (check.success) return
  throw new APIError('BAD_REQUEST', { message: check.error.issues[0]!.message })
}

async function refuseIfReadOnly(orgId: string) {
  if (await isReadOnly(orgId)) {
    throw new APIError('FORBIDDEN', {
      message: 'This account is read-only until an owner chooses a plan.',
    })
  }
}

/** An invitation has a job of its company with a role on it, or neither. */
async function checkInvitedJob(
  orgId: string,
  invitation: { role: string; jobId?: unknown; jobRole?: unknown },
) {
  if (invitation.jobId == null && invitation.jobRole == null) return
  const { data } = invitedJobSchema.safeParse(invitation)
  if (
    !data ||
    // Owners and admins have every right on every job.
    invitation.role !== 'member' ||
    !(await jobExists(orgId, data.jobId))
  ) {
    throw new APIError('BAD_REQUEST', {
      message: 'This invitation needs a job of your company and a role on it.',
    })
  }
}

/** Who sent the current request. Better Auth does not tell its hooks. */
async function currentUserId(): Promise<string> {
  const { headers } = await getCurrentAuthEndpointContext()
  const session = await getAuth().api.getSession({
    headers: new Headers(headers),
  })
  return session!.user.id
}

/** What works on every page: these are about the person, or about another
 * organization than the current one. */
const openToAll = [
  'set-active',
  'create',
  'check-slug',
  'get-invitation',
  'accept-invitation',
  'reject-invitation',
].map((name) => `/organization/${name}`)

/** Better Auth's own addresses for an organization, for someone who still has to
 * set up two-factor sign-in for one. Most of them can name any organization, in
 * several ways. So then they only work for the current one, without naming
 * another. HirePug's own pages do nothing else. */
async function refuseWithoutTwoFactor({
  path,
  headers,
  body,
  query,
}: Pick<GenericEndpointContext, 'path' | 'headers' | 'body' | 'query'>) {
  if (!path.startsWith('/organization/') || openToAll.includes(path)) return
  const found = await getAuth().api.getSession({
    headers: new Headers(headers),
    query: { disableRefresh: true },
  })
  if (!found || found.user.twoFactorEnabled) return
  const { user, session } = found
  const blocked = (await listTwoFactorRequirements(user.id)).filter(
    ({ deadline }) => isOver(deadline),
  )
  if (blocked.length === 0) return
  const current = await findMembership(
    user.id,
    session.activeOrganizationId ?? undefined,
  )
  const named = { ...query, ...body }
  const { invitation } = schema
  const isForCurrent =
    current &&
    !isOver(current.twoFactorDue) &&
    // Names all of them.
    path !== '/organization/list' &&
    named.organizationSlug === undefined &&
    [body, query].every(
      (sent) => (sent?.organizationId ?? current.orgId) === current.orgId,
    ) &&
    (named.invitationId === undefined ||
      (isUuid(String(named.invitationId)) &&
        (await getDb().$count(
          invitation,
          and(
            eq(invitation.id, String(named.invitationId)),
            eq(invitation.organizationId, current.orgId),
          ),
        )) > 0))
  if (isForCurrent) return
  const { name } =
    blocked.find(({ id }) => id === current?.orgId) ?? blocked[0]!
  throw new APIError('FORBIDDEN', { message: blockedMessage(name, 'POST') })
}

function signUpAgain(body: {
  name: string
  email: string
  password: string
}): Promise<Response> {
  return getAuth().api.signUpEmail({ body, asResponse: true })
}

/** Whether Microsoft vouches for the address. Any company's administrator can
 * set `email`, and `email_verified` too. */
function isMicrosoftVerified(profile: MicrosoftEntraIDProfile) {
  const email = profile.email?.toLowerCase()
  if (!email) return false
  // Both are missing unless the app is set up to get them.
  const verified: (string | undefined)[] = [
    profile.verified_primary_email,
    profile.verified_secondary_email,
  ].flat()
  return verified.some((address) => address?.toLowerCase() === email)
}

/** The address in the current answer of Microsoft, if it did not confirm it. */
const unconfirmedAddress = defineRequestState<string | undefined>(
  () => undefined,
)

/** Whether "Verify your email" could not be queued. Better Auth only logs it. */
const verifyEmailFailed = defineRequestState(() => false)

/** Whether this request has made a person. */
const personMade = defineRequestState(() => false)

/** Who is signing in with Microsoft in this request. */
const currentMicrosoftId = defineRequestState<string | undefined>(
  () => undefined,
)

/** Who connected this Microsoft account. */
async function findConnected(microsoftId: string) {
  const { account, user } = schema
  const [connected] = await getDb()
    .select({
      accountId: account.id,
      userId: user.id,
      email: user.email,
      verified: user.emailVerified,
    })
    .from(account)
    .innerJoin(user, eq(user.id, account.userId))
    .where(
      and(
        eq(account.providerId, 'microsoft'),
        eq(account.accountId, microsoftId),
      ),
    )
  return connected
}

function logMicrosoft(error: unknown): undefined {
  logError('[auth] could not sign in with Microsoft:', error)
}

/** Ends a sign-in with Microsoft on the page where it started, which then says
 * that it did not work. */
async function backToStart() {
  const state = await getOAuthState()
  return new APIError('FOUND', undefined, {
    location: appendQueryParams(
      state?.errorURL ?? '/sign-in',
      new URLSearchParams({ error: 'internal_server_error' }),
    ),
  })
}

/** Better Auth answers with an empty page when `map` fails. */
function orBackToStart<T>(
  map: (profile: MicrosoftEntraIDProfile) => Promise<T>,
) {
  return async (profile: MicrosoftEntraIDProfile) => {
    try {
      return await map(profile)
    } catch (error) {
      logMicrosoft(error)
      throw await backToStart()
    }
  }
}

/** A whole password reset can run between Better Auth's last look at the
 * connection and the new session, which that reset then did not end. One that
 * removes the connection after this look ends the session itself. */
async function endIfDisconnected(session: { id: string; userId: string }) {
  const microsoftId = await currentMicrosoftId.get()
  if (!microsoftId) return
  const connected = await findConnected(microsoftId).catch(logMicrosoft)
  if (connected?.userId === session.userId) return
  await endSession(session.userId, session.id).catch(logMicrosoft)
  throw await backToStart()
}

/** The name to store. The same again when it is given its own result. */
function cleanName(name: string, email: string) {
  return (
    (name.trim() || email.split('@')[0]!)
      .slice(0, 80)
      // Half an emoji, which Postgres would replace.
      .replace(/\p{Cs}/gu, '')
      .trimEnd()
  )
}

const ifInvited =
  'If you were invited to a team, open the link in your invitation instead.'

/** What to write to such an address, by the reason why nobody was signed in.
 * The links never come from the request, because a stranger can choose those. */
function refusalEmails(appUrl: string) {
  const someone =
    'Someone tried to sign in to HirePug with Microsoft, using this email address'
  const noAccount = 'There is no HirePug account for this email address'
  const ignore = 'If this was not you, you can ignore this email.'
  const invited = `${ifInvited} ${ignore}`
  return new Map([
    [
      'account_not_linked',
      {
        subject: 'You already have a HirePug account',
        ...renderEmail({
          body: `${someone}. It already has an account, but Microsoft did not confirm that the address is theirs, so they were not signed in. If it was you, sign in with your password instead.`,
          action: { label: 'Sign in', url: `${appUrl}/sign-in` },
          footer: `If you have no password or forgot it, you can reset it there. ${invited}`,
        }),
      },
    ],
    [
      'signup_disabled',
      {
        subject: noAccount,
        ...renderEmail({
          body: `${someone}, which has no account yet. If it was you, create an account first.`,
          action: { label: 'Create an account', url: `${appUrl}/sign-up` },
          footer: invited,
        }),
      },
    ],
    [
      'INVITE_ONLY',
      {
        subject: noAccount,
        ...renderEmail({
          body: `${someone}, which has no account yet. This HirePug is invite-only. If it was you, ask an owner or admin of your team to invite you.`,
          footer: ignore,
        }),
      },
    ],
    [
      'unable_to_create_user',
      {
        subject: 'We could not create your HirePug account',
        ...renderEmail({
          body: 'Someone tried to create a HirePug account with Microsoft, using this email address, but something went wrong. No account was made. If it was you, please try again.',
          action: { label: 'Try again', url: `${appUrl}/sign-up` },
          footer: invited,
        }),
      },
    ],
  ])
}

/** Whether another request has just saved this person, without a password. Their
 * Microsoft account does not count: it can be saved at any moment until here. */
async function isBeingMade(email: string) {
  const { account, user } = schema
  const db = getDb()
  const count = await db.$count(
    user,
    and(
      eq(user.email, email),
      eq(user.emailVerified, false),
      gt(user.createdAt, new Date(Date.now() - 60_000)),
      notExists(
        db
          .select()
          .from(account)
          .where(and(eq(account.userId, user.id), isNotNull(account.password))),
      ),
    ),
  )
  return count > 0
}

/** Where to go instead when the answer would tell whether an address that
 * Microsoft did not confirm has an account. An email to the address tells. */
async function hideRefusal(location: string, appUrl: string) {
  const to = await unconfirmedAddress.get()
  const state = await getOAuthState()
  if (!to || !state?.errorURL) return
  // The page to return to can have an `error` of its own, before this one.
  let error = new URL(location, appUrl).searchParams.getAll('error').at(-1)
  const madeHere = await personMade.get()
  // The person is saved, but their Microsoft account is not.
  if (error === 'unable_to_create_user' && madeHere) {
    error = 'account_not_linked'
  }
  const email = refusalEmails(appUrl).get(error ?? '')
  // Better Auth has sent "Verify your email" itself.
  if (!email && error !== 'email_not_verified') return
  let failed = await verifyEmailFailed.get()
  try {
    // Of two attempts at once, the one that makes the account sends the email.
    // The other could not make it too, or found it without a password.
    const made =
      (error === 'unable_to_create_user' &&
        (await getDb().$count(schema.user, eq(schema.user.email, to))) > 0) ||
      (error === 'account_not_linked' && !madeHere && (await isBeingMade(to)))
    if (email && !made) await sendEmail({ to, ...email })
  } catch (cause) {
    logError('[auth] could not queue an email:', cause)
    failed = true
  }
  // The same for everyone, and as Better Auth answers after "Verify your email".
  return appendQueryParams(
    state.errorURL,
    new URLSearchParams({
      error: failed ? 'email_not_sent' : 'email_not_verified',
    }),
  )
}

/** Whether this request has signed someone in, perhaps up to their code. */
const signedIn = defineRequestState(() => false)

/** Whether it turned two-factor on or off, which replaces the session. */
const replacedSession = defineRequestState(() => false)

/** How long the old session then still works. The browser sends it until it has the
 * answer with the new one, so a page opened meanwhile would be refused. */
const replacedFor = 30_000

/** The end of a session that is replaced now. One that ends before it was replaced
 * already, or is about to end by itself. */
const replacedBy = () => new Date(Date.now() + replacedFor)

/** The session that a change of two-factor in this request replaces, if any. */
const findReplaced = (ctx: GenericEndpointContext | null) =>
  isTwoFactorPath(ctx?.path) ? ctx?.context.session?.session : undefined

/** Lets the new session take the place of the old one, or of the one that did so
 * just before. Returns the one to go on with, or nothing when it ended meanwhile.
 * All sessions of one browser have the time of signing in of the first. */
function takePlace(oldId: string, made: Session, expiresAt: Date) {
  const { session, user } = schema
  return getDb().transaction(async (tx) => {
    // One at a time, and not during `switchOrganization`.
    await tx
      .select({ id: user.id })
      .from(user)
      .where(eq(user.id, made.userId))
      .for('no key update')
    const working = await tx
      .select()
      .from(session)
      .where(
        and(
          eq(session.userId, made.userId),
          eq(session.createdAt, made.createdAt),
          gt(session.expiresAt, new Date()),
        ),
      )
    const end = replacedBy()
    const lasting = working.find((row) => row.expiresAt > end)
    // One was replaced within the last 30 seconds. Answers with the lasting one can
    // still be on their way, and the last to arrive decides which cookie the browser
    // keeps. So they all have the same.
    if (lasting && working.length > 1) {
      await tx.delete(session).where(eq(session.id, made.id))
      return lasting
    }
    if (lasting) {
      await tx
        .update(session)
        .set({ expiresAt: end })
        .where(eq(session.id, lasting.id))
    }
    const old = working.find(({ id }) => id === oldId)
    const [started] = await tx
      .update(session)
      .set({
        expiresAt,
        // Another tab can have switched since Better Auth read the old one.
        ...(old && { activeOrganizationId: old.activeOrganizationId }),
      })
      .where(eq(session.id, made.id))
      .returning()
    return started
  })
}

/** How long a browser keeps the cookie of a session, in seconds: 400 days, the most
 * that browsers allow. The server decides when the session itself ends. */
const keptFor = 400 * 24 * 60 * 60

/** Better Auth sets the cookie of a session again each time it writes to it. That
 * answer could reach the browser after the one that replaced the session, and bring
 * the old cookie back. So only a new cookie is set, and it has to last. */
function setOnlyNewCookie(ctx: GenericEndpointContext, headers?: Headers) {
  if (!headers) return
  const { name } = ctx.context.authCookies.sessionToken
  const sent = ctx.getCookie(name)
  const same = sent && `${name}=${encodeURIComponent(sent)};`
  const cookies = headers.getSetCookie()
  headers.delete('set-cookie')
  for (const cookie of cookies) {
    if (same && cookie.startsWith(same)) continue
    headers.append(
      'set-cookie',
      cookie.startsWith(`${name}=`)
        ? // Not the 0 that removes it.
          cookie.replace(/(?<=; Max-Age=)[1-9]\d*/, String(keptFor))
        : cookie,
    )
  }
}

/** Wrong codes that end one sign-in. Better Auth has no setting for it. */
const triesPerSignIn = 5

/** Whose try of a code this request has counted, until it is known how it went. */
const countedTry = defineRequestState<string | undefined>(() => undefined)

/** Two-factor sign-in. Better Auth itself asks for the code only after a
 * password. This asks for it after every way of signing in. */
function twoFactorEverywhere() {
  const plugin = twoFactor({
    // Better Auth then asks people without a password for nothing at all, so see
    // `confirmWithCode`.
    allowPasswordless: true,
    // No device is ever remembered, also when a request asks for it.
    trustDeviceMaxAge: 0,
    // See `countTry`.
    accountLockout: { enabled: false },
  })
  const askForCode = plugin.hooks.after.map(({ handler }) => ({
    matcher: ({ path }: { path?: string }) => !isTwoFactorPath(path),
    handler: Object.assign(
      async (ctx: Parameters<typeof handler>[0]) =>
        (await signedIn.get()) ? handler(ctx) : {},
      { options: handler.options },
    ),
  }))
  return {
    ...plugin,
    hooks: {
      after: [
        ...askForCode,
        {
          matcher: () => true,
          handler: createAuthMiddleware(async (ctx) => {
            const { newSession, returned, responseHeaders } = ctx.context
            await settleTry(returned)
            if (await signedIn.get()) {
              if (newSession) {
                await auditSignIn(newSession.user.id)
              } else if (ctx.request?.method === 'GET') {
                // Google, Microsoft and a link in an email open a page.
                const redirect = responseHeaders?.get('location')
                throw ctx.redirect(
                  appendQueryParams(
                    '/two-factor',
                    new URLSearchParams(redirect ? { redirect } : {}),
                  ),
                )
              }
            } else if (
              ctx.path === '/two-factor/verify-totp' &&
              newSession &&
              // A session that is only extended is a `newSession` too.
              (await replacedSession.get())
            ) {
              // It is on now. The codes that came with the key can be of an older
              // key, when it was set up in two tabs at once.
              return ctx.json({
                backupCodes: await findBackupCodes(newSession.user.id),
              })
            } else if (isWrongCode(returned)) {
              await failSignIn(ctx)
            }
          }),
        },
      ],
    },
  }
}

async function findBackupCodes(userId: string): Promise<string[]> {
  const found = await getAuth().api.viewBackupCodes({ body: { userId } })
  return found.backupCodes
}

const isTwoFactorPath = (path = '') => path.startsWith('/two-factor/')

/** The name of the cookie of a sign-in that waits for its code. */
const waitingCookie = 'two_factor'

/** The sign-in of this request that waits for its code, and whose it is. */
async function findWaiting(ctx: GenericEndpointContext) {
  const { createAuthCookie, internalAdapter, secret } = ctx.context
  const { name } = createAuthCookie(waitingCookie)
  const id = await ctx.getSignedCookie(name, secret)
  const signIn = id && (await internalAdapter.findVerificationValue(id))
  const person = signIn && (await internalAdapter.findUserById(signIn.value))
  return person ? { id, person } : undefined
}

const isWrongCode = (returned: unknown) =>
  isAPIError(returned) &&
  ['INVALID_CODE', 'INVALID_BACKUP_CODE'].includes(returned.body?.code ?? '')

/** Before a code is checked, also for `confirmWithCode`. Better Auth counts only
 * while signing in, and only after the check, so that many tries at once get past
 * the limit. */
async function countTry(ctx: GenericEndpointContext) {
  const session = await getSessionFromCtx(ctx)
  const person = session?.user ?? (await findWaiting(ctx))?.person
  // Not while setting it up.
  if (!person || !('twoFactorEnabled' in person && person.twoFactorEnabled)) {
    return
  }
  const table = schema.twoFactor
  const count = table.failedVerificationCount
  const now = new Date()
  const end = new Date(now.getTime() + 15 * 60 * 1000).toISOString()
  const counted = await getDb()
    .update(table)
    .set({
      failedVerificationCount: sql`case when ${table.lockedUntil} is null then ${count} + 1 else 1 end`,
      lockedUntil: sql`case when ${table.lockedUntil} is null and ${count} >= 9 then ${end}::timestamptz end`,
    })
    .where(
      and(
        eq(table.userId, person.id),
        or(isNull(table.lockedUntil), lte(table.lockedUntil, now)),
      ),
    )
  if (!counted.rowCount) {
    throw APIError.from(
      'TOO_MANY_REQUESTS',
      TWO_FACTOR_ERROR_CODES.ACCOUNT_TEMPORARILY_LOCKED,
    )
  }
  await countedTry.set(person.id)
}

/** After `countTry`: a right code starts the count again, and a try whose code was
 * not checked, such as for a sign-in that has ended, does not count. */
async function settleTry(returned: unknown) {
  const userId = await countedTry.get()
  if (!userId || isWrongCode(returned)) return
  await countedTry.set(undefined)
  const table = schema.twoFactor
  await getDb()
    .update(table)
    .set({
      failedVerificationCount: isAPIError(returned)
        ? sql`greatest(${table.failedVerificationCount} - 1, 0)`
        : 0,
      lockedUntil: null,
    })
    .where(eq(table.userId, userId))
}

/** A wrong code after a right password counts as a failed sign-in: it can mean
 * that the password is known. */
async function failSignIn(ctx: GenericEndpointContext) {
  // Not when turning it on or off.
  if (await getSessionFromCtx(ctx)) return
  const waiting = await findWaiting(ctx)
  if (!waiting) return
  await auditFailedSignIn(waiting.person.email)
  const tries = await ctx.context.internalAdapter.findVerificationValue(
    `2fa-attempts-${waiting.id}`,
  )
  // Better Auth says so only at the next try, which it then refuses.
  if (Number(tries?.value) >= triesPerSignIn) {
    throw APIError.from(
      'BAD_REQUEST',
      TWO_FACTOR_ERROR_CODES.TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE,
    )
  }
}

/** Before turning two-factor off, or new backup codes. Better Auth asks for the
 * password. Who has none sends a code from the app, or a backup code, in its
 * place. */
async function confirmWithCode(ctx: GenericEndpointContext) {
  const session = await getSessionFromCtx(ctx)
  // Better Auth refuses it.
  if (!session) return
  const { id, twoFactorEnabled } = session.user
  // Such as turned off in another tab.
  if (!twoFactorEnabled) {
    throw APIError.from(
      'BAD_REQUEST',
      TWO_FACTOR_ERROR_CODES.TWO_FACTOR_NOT_ENABLED,
    )
  }
  if (await hasPassword(id)) return
  const code = String(ctx.body?.password ?? '').replace(/\s/g, '')
  const { api } = getAuth()
  const headers = new Headers(ctx.headers)
  // With a session, these only check the code.
  if (/^\d{6}$/.test(code)) await api.verifyTOTP({ body: { code }, headers })
  else await api.verifyBackupCode({ body: { code }, headers })
}

/** Better Auth's own messages. It passes on failed queries, with values such as
 * the token of a session. */
function logAuth(level: string, message: string, ...args: unknown[]) {
  const details = args.filter(
    // The values of a query that failed. The error itself is logged after it.
    (arg) =>
      arg instanceof Error ||
      !(typeof arg === 'object' && arg !== null && 'where' in arg),
  )
  if (level === 'error') logError('[auth]', message, ...details)
  else console.warn('[auth]', ...[message, ...details].map(withoutQuery))
}

function createAuth() {
  const env = getEnv()
  // The console driver delivers nothing, so there is no inbox to verify.
  const verifyEmail = env.EMAIL_DRIVER !== 'console'

  return betterAuth({
    appName: 'HirePug',
    baseURL: env.APP_URL,
    secret: env.AUTH_SECRET,
    telemetry: { enabled: false },
    logger: { log: logAuth },
    database: drizzleAdapter(getDb(), { provider: 'pg', schema }),
    advanced: { database: { generateId: 'uuid' } },
    onAPIError: { errorURL: '/sign-in' },
    rateLimit: {
      // Off outside NODE_ENV=production by default.
      enabled: true,
      // Anyone can sign up, so this keeps strangers from mailing in bulk.
      customRules: { '/organization/invite-member': { window: 60, max: 10 } },
    },
    disabledPaths: [
      // Invitations are opened by their secret link only.
      '/organization/list-user-invitations',
      // Unused. Names are checked at sign-up only.
      '/update-user',
      // Unused. Their jobs would lose their lead, see `removeMember`.
      '/organization/leave',
      // Files and queued emails have to go too, see db/deletion.ts.
      '/organization/delete',
      // Tells the key again.
      '/two-factor/get-totp-uri',
      // Unused. Codes come from an app only.
      '/two-factor/send-otp',
      '/two-factor/verify-otp',
    ],
    // How often "Last used" on the profile page is written, in seconds.
    session: { updateAge: 60 * 60 },
    user: {
      additionalFields: {
        // The default makes Better Auth ignore values from the browser.
        termsAcceptedAt: {
          type: 'date',
          required: false,
          input: false,
          returned: false,
          defaultValue: null,
        },
        termsVersion: {
          type: 'string',
          required: false,
          input: false,
          returned: false,
          defaultValue: null,
        },
      },
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: verifyEmail,
      revokeSessionsOnPasswordReset: true,
      // A stranger can have signed up with this address at Microsoft, also when
      // its owner opened the link in the email since. If Microsoft confirms the
      // address, the next sign-in there adds it again.
      onPasswordReset: async ({ user }) => {
        const { account, session, verification } = schema
        try {
          // Sign-ins that wait for their code, also with the old password.
          await getDb()
            .delete(verification)
            .where(
              and(
                eq(verification.value, user.id),
                like(verification.identifier, '2fa-%'),
              ),
            )
          await getDb()
            .delete(account)
            .where(
              and(
                eq(account.userId, user.id),
                eq(account.providerId, 'microsoft'),
              ),
            )
          // Again: someone can have signed in with Microsoft until now.
          await getDb().delete(session).where(eq(session.userId, user.id))
        } catch (error) {
          logError('[auth] could not finish a password reset:', error)
          throw new APIError('INTERNAL_SERVER_ERROR', {
            // The link is used by now, so the page cannot try again.
            code: 'PASSWORD_CHANGED',
            message: 'Your password is changed, but something went wrong.',
          })
        }
      },
      sendResetPassword: ({ user, url }) =>
        sendEmail({
          to: user.email,
          subject: 'Reset your HirePug password',
          ...renderEmail({
            body: 'Use this link to choose a new password. It works for one hour.',
            action: { label: 'Reset password', url },
            footer: 'If you did not ask for this, you can ignore this email.',
          }),
        }),
      // The sign-up page cannot say that an account exists, so the email does.
      onExistingUserSignUp: ({ user }) =>
        sendEmail({
          to: user.email,
          subject: 'You already have a HirePug account',
          ...renderEmail({
            body: 'Someone tried to sign up with this email address, which already has an account. If it was you, sign in instead.',
            action: { label: 'Sign in', url: `${env.APP_URL}/sign-in` },
            footer: `If you forgot your password, you can reset it there. ${ifInvited} If this was not you, you can ignore this email.`,
          }),
        }),
    },
    emailVerification: {
      sendOnSignUp: verifyEmail,
      sendOnSignIn: verifyEmail,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        try {
          await sendEmail({
            to: user.email,
            subject: 'Verify your email for HirePug',
            ...renderEmail({
              body: 'Confirm this is your email address to finish signing up.',
              action: { label: 'Verify email', url },
              footer: 'If you did not sign up, you can ignore this email.',
            }),
          })
        } catch (error) {
          await verifyEmailFailed.set(true)
          throw error
        }
      },
    },
    // On HirePug Cloud only the sign-up page, which asks people to agree to the
    // terms, creates accounts.
    socialProviders: {
      ...(env.GOOGLE_CLIENT_ID &&
        env.GOOGLE_CLIENT_SECRET && {
          google: {
            clientId: env.GOOGLE_CLIENT_ID,
            clientSecret: env.GOOGLE_CLIENT_SECRET,
            disableImplicitSignUp: env.BILLING_ENABLED,
          },
        }),
      ...(env.MICROSOFT_CLIENT_ID &&
        env.MICROSOFT_CLIENT_SECRET && {
          microsoft: {
            clientId: env.MICROSOFT_CLIENT_ID,
            clientSecret: env.MICROSOFT_CLIENT_SECRET,
            disableImplicitSignUp: env.BILLING_ENABLED,
            prompt: 'select_account',
            // The default adds User.Read and offline_access.
            disableDefaultScope: true,
            scope: ['openid', 'profile', 'email'],
            disableProfilePhoto: true,
            requireEmailVerification: verifyEmail,
            // Unused. Its answers would tell who has an account.
            disableIdTokenSignIn: true,
            mapProfileToUser: orBackToStart(async (profile) => {
              await currentMicrosoftId.set(profile.oid)
              const emailVerified = isMicrosoftVerified(profile)
              const given = profile.email?.toLowerCase()
              let connected = await findConnected(profile.oid)
              if (verifyEmail && connected && !connected.verified) {
                const { accountId, userId } = connected
                if (connected.email !== given) {
                  // Anyone can have typed that address, so this must go on as
                  // if it had an account already, or it tells that it had none.
                  connected = undefined
                  if (given) {
                    await getDb()
                      .delete(schema.account)
                      .where(eq(schema.account.id, accountId))
                  }
                } else if (emailVerified) {
                  // Better Auth does this too, but signs in only the next time.
                  await getDb()
                    .update(schema.user)
                    .set({ emailVerified })
                    .where(eq(schema.user.id, userId))
                }
              }
              // Better Auth refuses everyone without an address, also who is
              // connected already.
              const email = profile.email || connected?.email
              // Without email there is no other way to tell people.
              if (verifyEmail && !emailVerified) {
                await unconfirmedAddress.set(email?.toLowerCase())
              }
              return { email, image: undefined, emailVerified }
            }),
          },
        }),
    },
    hooks: {
      // Both ways to create an account pass here first. Checked before
      // looking up the email, so the answer does not tell who has an account.
      before: createAuthMiddleware(async (ctx) => {
        const signUp = ctx.path === '/sign-up/email'
        const agreed = signUp
          ? ctx.body?.agreeToTerms
          : ctx.path === '/sign-in/social' && ctx.body?.requestSignUp
            ? ctx.body.additionalData?.agreeToTerms
            : true
        if (getEnv().BILLING_ENABLED && agreed !== true) {
          throw new APIError('BAD_REQUEST', { message: termsMessage })
        }
        await refuseWithoutTwoFactor(ctx)
        if (
          ctx.path === '/two-factor/disable' ||
          ctx.path === '/two-factor/generate-backup-codes'
        ) {
          await confirmWithCode(ctx)
        }
        if (
          ctx.path === '/two-factor/verify-totp' ||
          ctx.path === '/two-factor/verify-backup-code'
        ) {
          await countTry(ctx)
        }
        if (!signUp && ctx.path !== '/sign-in/email') return
        const { name, email, image, callbackURL } = ctx.body ?? {}
        // Postgres cannot save the first, and a link cannot have the second,
        // half a character. Both would fail for some addresses only.
        if (
          [name, image, callbackURL].some(
            (text) => typeof text === 'string' && /[\0\p{Cs}]/u.test(text),
          )
        ) {
          throw new APIError('BAD_REQUEST', {
            message: 'That has a character that cannot be saved.',
          })
        }
        if (signUp && typeof name === 'string' && typeof email === 'string') {
          // Better Auth repeats it for an address that has an account.
          return { context: { body: { name: cleanName(name, email) } } }
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        setOnlyNewCookie(ctx, ctx.context.responseHeaders)
        // Better Auth answers with the whole team, also to who may not open it yet.
        if (
          ctx.path === '/organization/set-active' &&
          !isAPIError(ctx.context.returned)
        ) {
          return ctx.json({})
        }
        if (
          ctx.path === '/sign-in/email' &&
          isAPIError(ctx.context.returned) &&
          ctx.context.returned.status === 'UNAUTHORIZED' &&
          typeof ctx.body?.email === 'string'
        ) {
          await auditFailedSignIn(ctx.body.email)
        }
        // Otherwise a stranger who signs up with someone's address and then
        // signs in reads whether it had an account.
        if (
          verifyEmail &&
          ctx.path === '/sign-in/email' &&
          isAPIError(ctx.context.returned) &&
          ['INVALID_EMAIL_OR_PASSWORD', 'EMAIL_NOT_VERIFIED'].includes(
            ctx.context.returned.body?.code ?? '',
          )
        ) {
          // Not an `APIError`, which would keep the status 403.
          return Response.json(
            {
              code: 'INVALID_EMAIL_OR_PASSWORD',
              message:
                'Invalid email or password. If you just signed up, open the link that we sent you first. If that does not help, reset your password.',
            },
            { status: 401 },
          )
        }
        // Of two attempts at once for a new address, one fails. Now that there
        // is an account, it gets the answer for an address that has one.
        if (
          verifyEmail &&
          ctx.path === '/sign-up/email' &&
          isAPIError(ctx.context.returned) &&
          ctx.context.returned.body?.code === 'FAILED_TO_CREATE_USER' &&
          (await ctx.context.internalAdapter.findUserByEmail(ctx.body.email))
        ) {
          return signUpAgain(ctx.body)
        }
        // The session was deleted while Better Auth extended it, so there is
        // none. Its other failures to read one have status 500.
        if (
          ctx.path === '/get-session' &&
          isAPIError(ctx.context.returned) &&
          ctx.context.returned.status === 'UNAUTHORIZED'
        ) {
          return ctx.json(null)
        }
        const location = ctx.context.responseHeaders?.get('location')
        if (ctx.path === '/verify-email' && isAPIError(ctx.context.returned)) {
          const next: unknown = ctx.query?.callbackURL
          // Better Auth adds the error to the page that the link was for, which
          // does not show it. Without that page, it answers with JSON.
          if (!location || location !== next) {
            const error =
              location &&
              new URL(location, env.APP_URL).searchParams.getAll('error').at(-1)
            const search = new URLSearchParams({
              ...(typeof next === 'string' && { redirect: next }),
              error: error || 'invalid_link',
            })
            ctx.setHeader('Location', `/sign-in?${search}`)
            // Not `ctx.redirect`, which keeps the status of the JSON.
            return new Response(null, { status: 302 })
          }
        }
        if (
          ctx.path === '/callback/:id' &&
          location &&
          !ctx.context.newSession
        ) {
          const instead = await hideRefusal(location, env.APP_URL)
          if (instead) throw ctx.redirect(instead)
        }
      }),
    },
    databaseHooks: {
      session: {
        create: {
          before: async ({ userId, activeOrganizationId }, ctx) => ({
            data: {
              activeOrganizationId:
                activeOrganizationId ?? (await findLastOrganization(userId)),
              // It starts in `takePlace`. Until then it counts as none.
              ...(findReplaced(ctx) && { expiresAt: new Date(0) }),
            },
          }),
          after: async (session, ctx) => {
            await endIfDisconnected(session)
            const replaced = findReplaced(ctx)
            await (replaced ? replacedSession : signedIn).set(true)
            if (!ctx || !replaced) return
            const { expiresIn } = ctx.context.sessionConfig
            const end = new Date(Date.now() + expiresIn * 1000)
            // Better Auth sets the cookie from this object.
            Object.assign(session, await takePlace(replaced.id, session, end))
          },
        },
        update: {
          // Covers the menu, a new organization and an invitation. Not `after`,
          // which cannot tell a switch from a session that is only extended.
          before: async ({ activeOrganizationId, expiresAt }, ctx) => {
            const { user: person, session } = ctx?.context.session ?? {}
            if (!person || !session) return
            if (typeof activeOrganizationId === 'string') {
              await switchOrganization(
                person.id,
                session.id,
                activeOrganizationId,
              )
            }
            if (!expiresAt) return
            // Or using a session that was replaced makes it last, also when that
            // happened after Better Auth read it: its end is another one then.
            if (session.expiresAt > replacedBy()) {
              const table = schema.session
              await getDb()
                .update(table)
                .set({ expiresAt })
                .where(
                  and(
                    eq(table.id, session.id),
                    eq(table.expiresAt, session.expiresAt),
                  ),
                )
            }
            // Better Auth then leaves it as it is.
            return { data: { expiresAt: undefined } }
          },
        },
        delete: {
          // `takePlace` has set its end.
          before: async () => !(await replacedSession.get()),
        },
      },
      user: {
        create: {
          // Covers every way to sign up.
          before: async (user) => {
            if (
              !(await canCreateOrganization()) &&
              !(await hasUsableInvitation(user.email))
            ) {
              throw new APIError('FORBIDDEN', {
                // With a code, Google and Microsoft go back to the page they started
                // from. Without one, the browser stays on this error as JSON.
                code: 'INVITE_ONLY',
                message: 'This instance is invite-only.',
              })
            }
            // Names appear in invitation emails. Cut rather than refuse, so a
            // long name at Google or Microsoft does not block signing up. They
            // can also give none, and nobody can change their name later.
            return {
              data: {
                name: cleanName(user.name, user.email),
                // `hooks.before` made sure that they agreed.
                ...(getEnv().BILLING_ENABLED && {
                  termsAcceptedAt: new Date(),
                  termsVersion: TERMS_VERSION,
                }),
              },
            }
          },
          after: () => personMade.set(true),
        },
      },
    },
    plugins: [
      organization({
        allowUserToCreateOrganization: canCreateOrganization,
        // Better Auth caps this at 100 by default. HirePug never limits users.
        // Not Infinity: Better Auth also uses it as a LIMIT in SQL.
        membershipLimit: 1_000_000,
        invitationExpiresIn: 60 * 60 * 24 * 7,
        schema: {
          organization: {
            additionalFields: { website: { type: 'string', required: false } },
          },
          // See `checkInvitedJob`.
          invitation: {
            additionalFields: {
              jobId: { type: 'string', required: false },
              jobRole: { type: 'string', required: false },
            },
          },
        },
        organizationHooks: {
          beforeCreateOrganization: async ({ organization: input }) =>
            assertValid(createOrganizationSchema.safeParse(input)),
          afterCreateOrganization: async ({ organization: org, user }) => {
            try {
              await createSampleJob(org.id, user.id)
            } catch (error) {
              // The company works without it.
              logError('[sample] could not make the sample job:', error)
            }
          },
          beforeUpdateOrganization: async ({ organization: input, member }) => {
            await refuseIfReadOnly(member.organizationId)
            return assertValid(
              updateOrganizationSchema.partial().safeParse(input),
            )
          },
          // A lapsed plan makes the team read-only too. Removing people stays
          // possible, like deleting data.
          beforeCreateInvitation: async ({ invitation, organization: org }) => {
            await refuseIfReadOnly(org.id)
            await checkInvitedJob(org.id, invitation)
          },
          // The stored invitation, so nobody chooses the job when they accept.
          afterAcceptInvitation: async ({
            invitation,
            user,
            organization: org,
          }) => {
            try {
              await getDb().transaction((tx) =>
                emailWithoutTwoFactor(tx, org.id, user.id),
              )
            } catch (error) {
              // HirePug itself tells them too.
              logError('[invitation] could not queue an email:', error)
            }
            const { data } = invitedJobSchema.safeParse(invitation)
            if (!data) return
            try {
              await joinInvitedJob(org.id, user.id, data.jobId, data.jobRole)
            } catch (error) {
              logError('[invitation] could not add to the job:', error)
              throw new APIError('INTERNAL_SERVER_ERROR', {
                // They are in the company by now, so the page cannot try again.
                code: 'JOINED_WITHOUT_JOB',
                message: `You joined ${org.name}, but could not be added to the job. Ask an owner or admin to add you.`,
              })
            }
          },
          beforeUpdateMemberRole: async ({ organization: org }) =>
            refuseIfReadOnly(org.id),
          afterUpdateMemberRole: async ({
            member,
            previousRole,
            user,
            organization: org,
          }) =>
            addAuditEntry(
              getDb(),
              org.id,
              await currentUserId(),
              'role_changed',
              { member: user.name, from: previousRole, to: member.role },
            ),
          // Better Auth then finds nothing left to delete.
          beforeRemoveMember: ({ user, organization: org }) =>
            removeMember(org.id, user.id),
          afterRemoveMember: async ({ user, organization: org }) =>
            addAuditEntry(
              getDb(),
              org.id,
              await currentUserId(),
              'member_removed',
              { member: user.name },
            ),
        },
        sendInvitationEmail: ({ id, email, organization: org, inviter }) =>
          sendEmail({
            to: email,
            subject: `Join ${org.name} on HirePug`,
            ...renderEmail({
              body: `${inviter.user.name} invited you to join ${org.name} on HirePug, where the team manages its hiring.`,
              action: {
                label: 'Accept invitation',
                url: `${env.APP_URL}/invite/${id}`,
              },
              footer: 'This invitation works for seven days.',
            }),
          }),
      }),
      twoFactorEverywhere(),
      // Must be last: passes the cookies of an answer on to server functions.
      tanstackStartCookies(),
    ],
  })
}

let instance: ReturnType<typeof createAuth> | undefined

export function getAuth() {
  return (instance ??= createAuth())
}

/** People who only use Google or Microsoft have none. */
export async function hasPassword(userId: string) {
  const { internalAdapter } = await getAuth().$context
  const account = await internalAdapter.findCredentialAccount(userId)
  return Boolean(account?.password)
}

/** Whether these are the cookies of a sign-in that waits for its code. It can have
 * ended since: then the next code is refused. */
export async function isWaitingForCode(headers: Headers) {
  const { createAuthCookie } = await getAuth().$context
  const { name } = createAuthCookie(waitingCookie)
  return parseCookies(headers.get('cookie') ?? '').has(name)
}

// Better Auth's own endpoints for this name a session by its token, refuse the
// list a day after signing in, and look at 100 sessions at most, also when they
// have to end all of them.

/** The session of this browser. When it was replaced and the browser does not have
 * the new one yet, that is the new one. It keeps the time of signing in. */
async function findCurrent(userId: string, id: string) {
  const { session } = schema
  const old = alias(session, 'old')
  const [replacement] = await getDb()
    .select({ id: session.id })
    .from(session)
    .innerJoin(
      old,
      and(
        eq(old.id, id),
        lte(old.expiresAt, replacedBy()),
        eq(old.userId, session.userId),
        eq(old.createdAt, session.createdAt),
      ),
    )
    .where(and(eq(session.userId, userId), gt(session.expiresAt, replacedBy())))
    .orderBy(desc(session.updatedAt))
    .limit(1)
  return replacement?.id ?? id
}

/** Where someone is signed in, the current session first. Without tokens, and
 * without sessions that were replaced. */
export async function listSessions(userId: string, sessionId: string) {
  const { session } = schema
  const currentId = await findCurrent(userId, sessionId)
  const rows = await getDb()
    .select({
      id: session.id,
      ipAddress: session.ipAddress,
      userAgent: session.userAgent,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    })
    .from(session)
    .where(and(eq(session.userId, userId), gt(session.expiresAt, replacedBy())))
    .orderBy(desc(eq(session.id, currentId)), desc(session.updatedAt))
  return rows.map(({ userAgent, ipAddress, ...row }) => ({
    ...row,
    ipAddress: shownIp(ipAddress),
    device: deviceName(userAgent),
    current: row.id === currentId,
  }))
}

/** Does nothing when the session has ended already. */
export async function endSession(userId: string, id: string) {
  const { session } = schema
  await getDb()
    .delete(session)
    .where(and(eq(session.userId, userId), eq(session.id, id)))
}

export async function endOtherSessions(userId: string, sessionId: string) {
  const { session } = schema
  const currentId = await findCurrent(userId, sessionId)
  await getDb()
    .delete(session)
    .where(
      and(
        eq(session.userId, userId),
        notInArray(session.id, [sessionId, currentId]),
      ),
    )
}
