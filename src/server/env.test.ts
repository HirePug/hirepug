import { describe, expect, it } from 'vitest'
import { parseEnv } from './env.ts'

const valid = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  AUTH_SECRET: 'x'.repeat(32),
}
const webhookSecret = 'whsec_plJ3nmyCDGBKInavdOK15jsl'
const exampleSecret = 'change-me-generate-with-openssl-rand-base64-32'

describe('parseEnv', () => {
  it('applies defaults, treating empty values as not set', () => {
    expect(parseEnv({ ...valid, APP_URL: '', WORKER_MODE: '' })).toMatchObject({
      APP_URL: 'http://localhost:3000',
      WORKER_MODE: 'inline',
    })
  })

  it('names every missing variable', () => {
    expect(() => parseEnv({})).toThrow(
      /DATABASE_URL: is required but not set\n.*AUTH_SECRET: is required but not set/,
    )
  })

  it('rejects an unknown WORKER_MODE', () => {
    expect(() => parseEnv({ ...valid, WORKER_MODE: 'sometimes' })).toThrow(
      /WORKER_MODE/,
    )
  })

  it('accepts the example AUTH_SECRET on localhost only', () => {
    const env = { ...valid, AUTH_SECRET: exampleSecret }
    expect(() => parseEnv(env)).not.toThrow()
    expect(() =>
      parseEnv({ ...env, APP_URL: 'https://hire.example.com' }),
    ).toThrow(/AUTH_SECRET: still has the example value/)
  })

  it('requires the SMTP settings only for the smtp driver', () => {
    expect(() => parseEnv({ ...valid, EMAIL_DRIVER: 'smtp' })).toThrow(
      /EMAIL_FROM: is required when EMAIL_DRIVER=smtp\n.*SMTP_HOST/,
    )
  })

  it('requires the Resend settings only for the resend driver', () => {
    expect(() => parseEnv({ ...valid, EMAIL_DRIVER: 'resend' })).toThrow(
      /EMAIL_FROM: is required when EMAIL_DRIVER=resend\n.*RESEND_API_KEY/,
    )
  })

  it('requires the Resend settings with INBOUND_DOMAIN, with any driver', () => {
    const env = { ...valid, INBOUND_DOMAIN: 'reply.example.com' }
    const settings = {
      RESEND_API_KEY: 'x',
      RESEND_WEBHOOK_SECRET: webhookSecret,
    }
    const resend = { EMAIL_DRIVER: 'resend', EMAIL_FROM: 'a@x.com' }
    const smtp = {
      EMAIL_DRIVER: 'smtp',
      EMAIL_FROM: 'a@x.com',
      SMTP_HOST: 'x',
      SMTP_PORT: '25',
      SMTP_USER: 'x',
      SMTP_PASSWORD: 'x',
    }
    for (const driver of [{ EMAIL_DRIVER: 'console' }, smtp, resend]) {
      expect(() => parseEnv({ ...env, ...driver })).toThrow(
        /RESEND_WEBHOOK_SECRET: is required when INBOUND_DOMAIN is set/,
      )
      expect(() =>
        parseEnv({ ...env, ...driver, RESEND_WEBHOOK_SECRET: webhookSecret }),
      ).toThrow(/RESEND_API_KEY: is required/)
      expect(parseEnv({ ...env, ...driver, ...settings }).INBOUND_DOMAIN).toBe(
        'reply.example.com',
      )
    }
  })

  it('accepts only a signing secret as RESEND_WEBHOOK_SECRET', () => {
    for (const secret of [
      'whsec_',
      'whsec_short',
      webhookSecret.replace('whsec_', ''),
      `${webhookSecret} x`,
      `whsec_${'!'.repeat(32)}`,
    ]) {
      expect(() =>
        parseEnv({ ...valid, RESEND_WEBHOOK_SECRET: secret }),
      ).toThrow(/RESEND_WEBHOOK_SECRET: must be the signing secret/)
    }
  })

  it('accepts only a bare hostname as INBOUND_DOMAIN', () => {
    for (const domain of [
      'https://reply.example.com',
      'reply.example.com/x',
      'a@reply.example.com',
      'reply.example.com:25',
      'reply.example.com.',
      'reply example.com',
    ]) {
      expect(() =>
        parseEnv({ ...valid, RESEND_API_KEY: 'x', INBOUND_DOMAIN: domain }),
      ).toThrow(/INBOUND_DOMAIN: must/)
    }
  })

  it('needs a hostname as the target of custom domains, once they are on', () => {
    expect(parseEnv(valid).CUSTOM_DOMAINS_ENABLED).toBe(false)
    const on = { ...valid, CUSTOM_DOMAINS_ENABLED: 'true' }
    expect(() => parseEnv(on)).toThrow(
      /CUSTOM_DOMAIN_CNAME_TARGET: is required when CUSTOM_DOMAINS_ENABLED=true/,
    )
    for (const target of [
      'https://sites.example.com',
      'sites.example.com/x',
      'sites.example.com.',
      'sites.example.com:443',
      '192.0.2.1',
      'sites',
    ]) {
      expect(
        () => parseEnv({ ...on, CUSTOM_DOMAIN_CNAME_TARGET: target }),
        target,
      ).toThrow(/CUSTOM_DOMAIN_CNAME_TARGET: must be a hostname/)
    }
    expect(
      parseEnv({ ...on, CUSTOM_DOMAIN_CNAME_TARGET: 'Sites.Example.com' }),
    ).toMatchObject({
      CUSTOM_DOMAINS_ENABLED: true,
      CUSTOM_DOMAIN_CNAME_TARGET: 'sites.example.com',
    })
  })

  it('requires both Google settings or neither', () => {
    expect(() => parseEnv({ ...valid, GOOGLE_CLIENT_ID: 'id' })).toThrow(
      /GOOGLE_CLIENT_SECRET: is required for Google sign-in/,
    )
  })

  it.each([
    ['MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET'],
    ['MICROSOFT_CLIENT_SECRET', 'MICROSOFT_CLIENT_ID'],
  ])('refuses %s without %s', (given, missing) => {
    expect(() => parseEnv({ ...valid, [given]: 'x', [missing]: '' })).toThrow(
      `${missing}: is required for Microsoft sign-in`,
    )
  })

  describe('CAPTCHA_DRIVER', () => {
    const key = 'k'.repeat(32)
    const altcha = {
      ...valid,
      CAPTCHA_DRIVER: 'altcha',
      ALTCHA_HMAC_KEY: key,
    }

    it('is off by default, and then needs no key and no HTTPS', () => {
      const env = {
        ...valid,
        APP_URL: 'http://hire.example.com',
        CAREERS_URL: 'http://jobs.example.com',
      }
      expect(parseEnv(env).CAPTCHA_DRIVER).toBe('none')
      expect(() => parseEnv({ ...env, CAPTCHA_DRIVER: 'none' })).not.toThrow()
      expect(() => parseEnv({ ...valid, CAPTCHA_DRIVER: 'other' })).toThrow(
        /CAPTCHA_DRIVER/,
      )
    })

    it('requires a key of 32 characters with altcha', () => {
      expect(parseEnv(altcha).ALTCHA_HMAC_KEY).toBe(key)
      expect(() => parseEnv({ ...altcha, ALTCHA_HMAC_KEY: '' })).toThrow(
        /ALTCHA_HMAC_KEY: is required when CAPTCHA_DRIVER=altcha/,
      )
      expect(() =>
        parseEnv({ ...altcha, ALTCHA_HMAC_KEY: key.slice(1) }),
      ).toThrow(/ALTCHA_HMAC_KEY/)
    })

    it.each(['APP_URL', 'CAREERS_URL'])(
      'requires HTTPS in %s with altcha, except on localhost',
      (name) => {
        for (const url of [
          'https://hire.example.com',
          'http://localhost:3001',
          'http://jobs.localhost:3001',
        ]) {
          expect(() => parseEnv({ ...altcha, [name]: url }), url).not.toThrow()
        }
        for (const url of [
          'http://hire.example.com',
          'http://localhost.example.com',
          'http://notlocalhost',
          'http://192.168.1.10:3000',
        ]) {
          expect(() => parseEnv({ ...altcha, [name]: url }), url).toThrow(
            `${name}: must start with https:// when CAPTCHA_DRIVER=altcha`,
          )
        }
      },
    )
  })

  it('requires the S3 settings only for the s3 driver', () => {
    expect(() => parseEnv({ ...valid, STORAGE_DRIVER: 's3' })).toThrow(
      /S3_ENDPOINT: is required when STORAGE_DRIVER=s3\n.*S3_REGION/,
    )
  })

  it('accepts a separate hostname for careers pages, and nothing else', () => {
    const careers = (url: string) =>
      parseEnv({ ...valid, CAREERS_URL: url }).CAREERS_URL
    expect(careers('https://jobs.example.com/')).toBe(
      'https://jobs.example.com',
    )
    expect(() => careers('https://example.com/jobs')).toThrow(/without a path/)
    expect(() => careers('http://localhost:3000')).toThrow(/different hostname/)
  })

  it('removes a slash at the end of APP_URL', () => {
    expect(
      parseEnv({ ...valid, APP_URL: 'http://localhost:3000/' }).APP_URL,
    ).toBe('http://localhost:3000')
  })

  it('reads SHOW_POWERED_BY as a switch that is on by default', () => {
    expect(parseEnv(valid).SHOW_POWERED_BY).toBe(true)
    expect(
      parseEnv({ ...valid, SHOW_POWERED_BY: 'false' }).SHOW_POWERED_BY,
    ).toBe(false)
  })

  it('needs the Creem settings only with billing on', () => {
    expect(parseEnv(valid).BILLING_ENABLED).toBe(false)
    expect(() => parseEnv({ ...valid, BILLING_ENABLED: 'true' })).toThrow(
      /CREEM_WEBHOOK_SECRET: is required when BILLING_ENABLED=true[\s\S]*CREEM_PRODUCT_UNLIMITED_ANNUAL[\s\S]*CREEM_API_KEY/,
    )
  })

  it.each([
    ['EMAIL_DAILY_CAP_TRIAL', 50],
    ['EMAIL_DAILY_CAP_PAID', 500],
  ] as const)('accepts only whole numbers from 1 as %s', (name, usual) => {
    expect(parseEnv(valid)[name]).toBe(usual)
    expect(parseEnv({ ...valid, [name]: '' })[name]).toBe(usual)
    expect(parseEnv({ ...valid, [name]: '1' })[name]).toBe(1)
    for (const value of ['0', '-1', '2.5', 'abc']) {
      expect(() => parseEnv({ ...valid, [name]: value }), value).toThrow(name)
    }
  })

  it.each(['BILLING_DRIVER', 'INBOUND_DRIVER', 'DNS_DRIVER'])(
    'allows the fake %s on localhost only',
    (driver) => {
      const fake = { ...valid, [driver]: 'fake' }
      expect(() => parseEnv(fake)).not.toThrow()
      for (const APP_URL of [
        'https://hire.example.com',
        'https://localhost.example.com',
        'http://192.168.1.10:3000',
      ]) {
        expect(() => parseEnv({ ...fake, APP_URL })).toThrow(
          `${driver}: fake is only for tests`,
        )
      }
    },
  )

  it('receives emails through Resend unless told otherwise', () => {
    expect(parseEnv(valid).INBOUND_DRIVER).toBe('resend')
    const env = {
      ...valid,
      INBOUND_DOMAIN: 'reply.example.com',
      INBOUND_DRIVER: 'fake',
    }
    // Still checks the signature, but has no use for a key.
    expect(() => parseEnv(env)).toThrow(/RESEND_WEBHOOK_SECRET: is required/)
    expect(() =>
      parseEnv({ ...env, RESEND_WEBHOOK_SECRET: webhookSecret }),
    ).not.toThrow()
  })
})
