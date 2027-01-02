import { z } from 'zod'
import { isHostname } from '#/lib/custom-domain.ts'

// The value shipped in .env.example. Public, so only acceptable on localhost.
const EXAMPLE_AUTH_SECRET = 'change-me-generate-with-openssl-rand-base64-32'

const isLocal = (url: string) =>
  ['localhost', '127.0.0.1'].includes(new URL(url).hostname)

/** Whether browsers offer cryptography to a page at this address. */
const isSecure = (url: string) => {
  const { protocol, hostname } = new URL(url)
  return protocol === 'https:' || /(^|\.)localhost$/.test(hostname)
}

// The Creem product for each plan and way of paying, see billing/plans.ts.
const productIds = {
  CREEM_PRODUCT_STARTER_MONTHLY: z.string().optional(),
  CREEM_PRODUCT_STARTER_ANNUAL: z.string().optional(),
  CREEM_PRODUCT_GROWTH_MONTHLY: z.string().optional(),
  CREEM_PRODUCT_GROWTH_ANNUAL: z.string().optional(),
  CREEM_PRODUCT_SCALE_MONTHLY: z.string().optional(),
  CREEM_PRODUCT_SCALE_ANNUAL: z.string().optional(),
  CREEM_PRODUCT_UNLIMITED_MONTHLY: z.string().optional(),
  CREEM_PRODUCT_UNLIMITED_ANNUAL: z.string().optional(),
}

const dailyLimit = z.coerce.number().int().min(1)

const schema = z
  .object({
    APP_URL: z
      .url()
      .transform((url) => url.replace(/\/+$/, ''))
      .default('http://localhost:3000'),
    CAREERS_URL: z
      .url({ protocol: /^https?$/ })
      .refine(
        (url) => /^https?:\/\/[^/]+\/?$/.test(url),
        'must be a hostname without a path',
      )
      .transform((url) => new URL(url).origin)
      .optional(),
    SHOW_POWERED_BY: z.stringbool().default(true),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    AUTH_SECRET: z.string().min(32),
    WORKER_MODE: z.enum(['inline', 'off', 'only']).default('inline'),
    SIGNUP_MODE: z.enum(['open', 'single']).default('open'),
    TRUSTED_PROXIES: z.coerce.number().int().min(0).max(10).default(1),
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    MICROSOFT_CLIENT_ID: z.string().optional(),
    MICROSOFT_CLIENT_SECRET: z.string().optional(),
    STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    STORAGE_LOCAL_PATH: z.string().default('/data/uploads'),
    S3_ENDPOINT: z.url().optional(),
    S3_REGION: z.string().optional(),
    S3_BUCKET: z.string().optional(),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
    EMAIL_DRIVER: z.enum(['console', 'smtp', 'resend']).default('console'),
    EMAIL_FROM: z.string().optional(),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().positive().optional(),
    SMTP_USER: z.string().optional(),
    SMTP_PASSWORD: z.string().optional(),
    RESEND_API_KEY: z.string().optional(),
    // Where candidates' answers go: reply+<token>@<this domain>.
    INBOUND_DOMAIN: z
      .hostname('must be a hostname, such as reply.example.com')
      .regex(/[^.]$/, 'must not end with a dot')
      .optional(),
    RESEND_WEBHOOK_SECRET: z
      .string()
      .regex(
        /^whsec_[A-Za-z0-9+/]{16,}={0,2}$/,
        'must be the signing secret of the webhook in Resend, which starts with whsec_',
      )
      .optional(),
    // `fake` never asks Resend for an email and works only on localhost, for
    // tests.
    INBOUND_DRIVER: z.enum(['resend', 'fake']).default('resend'),
    CUSTOM_DOMAINS_ENABLED: z.stringbool().default(false),
    CUSTOM_DOMAIN_CNAME_TARGET: z
      .string()
      .toLowerCase()
      .refine(isHostname, 'must be a hostname, such as sites.example.com')
      .optional(),
    // `fake` never asks DNS and works only on localhost, for tests.
    DNS_DRIVER: z.enum(['system', 'fake']).default('system'),
    CAPTCHA_DRIVER: z.enum(['none', 'altcha']).default('none'),
    ALTCHA_HMAC_KEY: z.string().min(32).optional(),
    BILLING_ENABLED: z.stringbool().default(false),
    // `fake` charges nobody and works only on localhost, for tests.
    BILLING_DRIVER: z.enum(['creem', 'fake']).default('creem'),
    CREEM_API_KEY: z.string().optional(),
    CREEM_WEBHOOK_SECRET: z.string().optional(),
    ...productIds,
    TRIAL_DAYS: z.coerce.number().int().min(1).max(365).default(14),
    // Emails to candidates that one company can send per UTC day.
    EMAIL_DAILY_CAP_TRIAL: dailyLimit.default(50),
    EMAIL_DAILY_CAP_PAID: dailyLimit.default(500),
  })
  .superRefine((env, ctx) => {
    const requireAll = (reason: string, keys: (keyof typeof env)[]) => {
      for (const key of keys) {
        if (env[key] === undefined) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `is required ${reason}`,
          })
        }
      }
    }
    if (env.EMAIL_DRIVER === 'smtp') {
      requireAll('when EMAIL_DRIVER=smtp', [
        'EMAIL_FROM',
        'SMTP_HOST',
        'SMTP_PORT',
        'SMTP_USER',
        'SMTP_PASSWORD',
      ])
    }
    if (env.EMAIL_DRIVER === 'resend') {
      requireAll('when EMAIL_DRIVER=resend', ['EMAIL_FROM', 'RESEND_API_KEY'])
    }
    if (env.INBOUND_DOMAIN) {
      requireAll('when INBOUND_DOMAIN is set', [
        ...(env.INBOUND_DRIVER === 'resend'
          ? (['RESEND_API_KEY'] as const)
          : []),
        'RESEND_WEBHOOK_SECRET',
      ])
    }
    if (env.CUSTOM_DOMAINS_ENABLED) {
      requireAll('when CUSTOM_DOMAINS_ENABLED=true', [
        'CUSTOM_DOMAIN_CNAME_TARGET',
      ])
    }
    if (env.CAPTCHA_DRIVER === 'altcha') {
      requireAll('when CAPTCHA_DRIVER=altcha', ['ALTCHA_HMAC_KEY'])
      for (const key of ['APP_URL', 'CAREERS_URL'] as const) {
        if (env[key] && !isSecure(env[key])) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message:
              'must start with https:// when CAPTCHA_DRIVER=altcha, or be on localhost',
          })
        }
      }
    }
    if (env.STORAGE_DRIVER === 's3') {
      requireAll('when STORAGE_DRIVER=s3', [
        'S3_ENDPOINT',
        'S3_REGION',
        'S3_BUCKET',
        'S3_ACCESS_KEY_ID',
        'S3_SECRET_ACCESS_KEY',
      ])
    }
    if (env.BILLING_ENABLED) {
      requireAll('when BILLING_ENABLED=true', [
        'CREEM_WEBHOOK_SECRET',
        ...(Object.keys(productIds) as (keyof typeof productIds)[]),
        ...(env.BILLING_DRIVER === 'creem' ? (['CREEM_API_KEY'] as const) : []),
      ])
    }
    for (const driver of [
      'BILLING_DRIVER',
      'INBOUND_DRIVER',
      'DNS_DRIVER',
    ] as const) {
      if (env[driver] === 'fake' && !isLocal(env.APP_URL)) {
        ctx.addIssue({
          code: 'custom',
          path: [driver],
          message: 'fake is only for tests, with APP_URL on localhost',
        })
      }
    }
    if (env.GOOGLE_CLIENT_ID || env.GOOGLE_CLIENT_SECRET) {
      requireAll('for Google sign-in', [
        'GOOGLE_CLIENT_ID',
        'GOOGLE_CLIENT_SECRET',
      ])
    }
    if (env.MICROSOFT_CLIENT_ID || env.MICROSOFT_CLIENT_SECRET) {
      requireAll('for Microsoft sign-in', [
        'MICROSOFT_CLIENT_ID',
        'MICROSOFT_CLIENT_SECRET',
      ])
    }
    if (env.CAREERS_URL === new URL(env.APP_URL).origin) {
      ctx.addIssue({
        code: 'custom',
        path: ['CAREERS_URL'],
        message: 'must be a different hostname than APP_URL',
      })
    }
    if (env.AUTH_SECRET === EXAMPLE_AUTH_SECRET && !isLocal(env.APP_URL)) {
      ctx.addIssue({
        code: 'custom',
        path: ['AUTH_SECRET'],
        message:
          'still has the example value. Generate one with: openssl rand -base64 32',
      })
    }
  })

export type Env = z.infer<typeof schema>

export function parseEnv(source: Record<string, string | undefined>): Env {
  // `KEY=` in a .env file means "not set".
  const set = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== ''),
  )
  const result = schema.safeParse(set)
  if (result.success) return result.data

  const problems = result.error.issues.map((issue) => {
    const key = issue.path.join('.')
    const missing = !(key in set) && issue.code !== 'custom'
    return `  ${key}: ${missing ? 'is required but not set' : issue.message}`
  })
  throw new Error(
    `Invalid configuration:\n${problems.join('\n')}\nSee docs/configuration.md.`,
  )
}

let cached: Env | undefined

export function getEnv(): Env {
  if (cached) return cached
  try {
    return (cached = parseEnv(process.env))
  } catch (error) {
    console.error((error as Error).message)
    process.exit(1)
  }
}
