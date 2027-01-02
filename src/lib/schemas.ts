import { z } from 'zod'
import { defaultRetentionConsent } from '#/lib/application.ts'

// Paths and words that must not become a company's public address.
const RESERVED_SLUGS = new Set([
  'about',
  'admin',
  'api',
  'app',
  'assets',
  'auth',
  'billing',
  'blog',
  'candidates',
  'careers',
  'create-organization',
  'dashboard',
  'docs',
  'embed',
  'forgot-password',
  'help',
  'hirepug',
  'invite',
  'jobs',
  'login',
  'logout',
  'pricing',
  'public',
  'reset-password',
  'settings',
  'sign-in',
  'sign-up',
  'signin',
  'signup',
  'static',
  'status',
  'support',
  'www',
])

export const slugSchema = z
  .string()
  .min(2, 'Use at least 2 characters.')
  .max(48, 'Use at most 48 characters.')
  .regex(
    /^[a-z0-9]+(-[a-z0-9]+)*$/,
    'Use lowercase letters, numbers and single hyphens.',
  )
  .refine((slug) => !RESERVED_SLUGS.has(slug), 'This address is reserved.')

/** Suggests an address from a company name. May still be too short or taken. */
export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 48)
    .replace(/^-+|-+$/g, '')
}

export const createOrganizationSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Enter a company name.')
    .max(80, 'Use at most 80 characters.'),
  slug: slugSchema,
})

const optionalUrl = z.union([
  z.literal(''),
  z
    .url({
      protocol: /^https?$/,
      error: 'Enter a full address, such as https://example.com.',
    })
    .max(200, 'Use at most 200 characters.'),
])

export const updateOrganizationSchema = createOrganizationSchema.extend({
  website: optionalUrl,
})

const email = z.email('Enter a valid email address.')

export const careersSettingsSchema = z.object({
  careersIntro: z.string().trim().max(2000, 'Use at most 2,000 characters.'),
  brandColor: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i, 'Choose a colour.')
    .toLowerCase(),
  privacyPolicyUrl: optionalUrl,
  linkedinUrl: optionalUrl,
  xUrl: optionalUrl,
  instagramUrl: optionalUrl,
  facebookUrl: optionalUrl,
  jobBoardEmail: z
    .string()
    .trim()
    .pipe(
      z.union([z.literal(''), email.max(200, 'Use at most 200 characters.')]),
    ),
})

const days = z
  .int('Enter a number of days from 1 to 3650.')
  .min(1, 'Enter a number of days from 1 to 3650.')
  .max(3650, 'Enter a number of days from 1 to 3650.')

/** For how many days candidates are kept after the last contact, when they agreed
 * to be kept for future openings and when they did not. Null: for good. */
export const retentionSchema = z
  .object({ withConsent: days, withoutConsent: days })
  .nullable()
export type RetentionPeriods = NonNullable<z.output<typeof retentionSchema>>

/** The box on the apply form that gives this consent. */
export const retentionConsentSchema = z.object({
  text: z
    .string()
    .transform(
      (text) => text.trim().replace(/\s+/g, ' ') || defaultRetentionConsent,
    )
    .pipe(z.string().max(300, 'Use at most 300 characters.')),
  required: z.boolean(),
})
export type RetentionConsent = z.output<typeof retentionConsentSchema>

const newPassword = z
  .string()
  .min(8, 'Use at least 8 characters.')
  .max(128, 'Use at most 128 characters.')

export const signInSchema = z.object({
  email,
  password: z.string().min(1, 'Enter your password.'),
})

/** Better Auth's client does not know that turning it on answers with these. */
export const backupCodesSchema = z.object({ backupCodes: z.array(z.string()) })

/** To turn two-factor on or off, or for new backup codes. */
export const passwordSchema = signInSchema.pick({ password: true })

const code = z.string().transform((value) => value.replace(/\s/g, ''))
export const appCodeSchema = z.object({
  code: code.pipe(
    z.string().regex(/^\d{6}$/, 'Enter the 6 digits that the app shows.'),
  ),
})
export const backupCodeSchema = z.object({
  code: code.pipe(z.string().min(1, 'Enter one of your backup codes.')),
})

export const signUpSchema = z.object({
  name: z.string().trim().min(1, 'Enter your name.').max(80),
  email,
  password: newPassword,
})

export const termsMessage =
  'Agree to the Terms of Service to create an account.'

/** Sign-up on HirePug Cloud. The checkbox is first on the page, so also here. */
export const cloudSignUpSchema = z.object({
  agreeToTerms: z.literal('on', termsMessage).transform(() => true),
  ...signUpSchema.shape,
})

export const forgotPasswordSchema = z.object({ email })

export const resetPasswordSchema = z.object({ password: newPassword })

export const roles = ['owner', 'admin', 'member'] as const
export type Role = (typeof roles)[number]

/** Who may change settings and the team, and take data out. */
export const canManage = (role: string) => role === 'owner' || role === 'admin'

export const inviteSchema = z.object({ email, role: z.enum(roles) })

/**
 * A path on this site, safe to redirect to. Rejects `//host`, and tabs and line
 * breaks, which browsers drop: `/<tab>/host` would become `//host`.
 */
export const localPathSchema = z.string().regex(/^\/(?![/\\])[\x21-\x7e]*$/)

export const isUuid = (value: string) => z.uuid().safeParse(value).success
