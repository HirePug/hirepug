import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig, devices } from '@playwright/test'
import { databaseUrl } from './test/database.ts'

// E2E_IMAGE=hirepug:test runs every server from that Docker image instead of
// the build in .output, as the release workflow does. Linux only: it uses the
// host's network.
const image = process.env.E2E_IMAGE

/** Starts the production build with its own empty database. */
function server(
  name: string,
  port: number,
  extra: Record<string, string> = {},
) {
  const url = `http://localhost:${port}`
  const env = {
    APP_URL: url,
    PORT: String(port),
    DATABASE_URL: databaseUrl(`hirepug_e2e_${name}`),
    STORAGE_LOCAL_PATH: join(tmpdir(), `hirepug-e2e-${name}`),
    EMAIL_DRIVER: 'console',
    SIGNUP_MODE: 'open',
    GOOGLE_CLIENT_ID: '',
    GOOGLE_CLIENT_SECRET: '',
    MICROSOFT_CLIENT_ID: '',
    MICROSOFT_CLIENT_SECRET: '',
    INBOUND_DOMAIN: '',
    RESEND_API_KEY: '',
    CAPTCHA_DRIVER: 'none',
    CUSTOM_DOMAINS_ENABLED: 'false',
    DNS_DRIVER: 'system',
    ...extra,
  }
  const start = image
    ? [
        `mkdir -p ${env.STORAGE_LOCAL_PATH} && docker run --rm --network host`,
        // As this user, so the tests can read and clean up the files.
        `--user ${process.getuid?.()}:${process.getgid?.()}`,
        `-v ${env.STORAGE_LOCAL_PATH}:${env.STORAGE_LOCAL_PATH}`,
        // Bun reads .env by itself outside Docker, so the container gets it too.
        '--env-file .env',
        // `-e NAME` passes the value Playwright sets below.
        ...Object.keys(env).map((key) => `-e ${key}`),
        image,
      ].join(' ')
    : 'bun .output/server/index.mjs'
  return {
    command: `bun e2e/reset-database.ts && ${start}`,
    url: `${url}/api/health`,
    env,
  }
}

// Tests run against the production build: run `bun run build` first, or
// set E2E_IMAGE (see above).
export default defineConfig({
  testDir: 'e2e',
  forbidOnly: !!process.env.CI,
  // GitHub's machines are slow enough to fail a test that passes the second
  // time. The run lists such a test as flaky.
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: 'http://localhost:3100',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: devices['Desktop Chrome'] }],
  webServer: [
    server('open', 3100),
    server('single', 3101, { SIGNUP_MODE: 'single' }),
    // An address without HTTPS that is not localhost, as on an office network.
    server('http', 3103, {
      APP_URL: 'http://hirepug.test:3103',
      AUTH_SECRET: 'only-for-tests-only-for-tests-only-for-tests',
    }),
    // Careers pages on their own hostname, answers from candidates, and the
    // check against spam, as on HirePug Cloud. Nothing here ever reaches Resend: the fake driver asks
    // nobody, there is no key, and requests to other sites end at a closed port.
    server('careers', 3104, {
      CAREERS_URL: 'http://jobs.localhost:3104',
      SHOW_POWERED_BY: 'false',
      CAPTCHA_DRIVER: 'altcha',
      ALTCHA_HMAC_KEY: 'only-for-tests-only-for-tests-only-for-tests',
      INBOUND_DOMAIN: 'reply.example.com',
      INBOUND_DRIVER: 'fake',
      HTTP_PROXY: 'http://127.0.0.1:9',
      HTTPS_PROXY: 'http://127.0.0.1:9',
      RESEND_WEBHOOK_SECRET: 'whsec_plJ3nmyCDGBKInavdOK15jsl',
      // Without Google, to see its button alone.
      MICROSOFT_CLIENT_ID: 'id',
      MICROSOFT_CLIENT_SECRET: 'secret',
    }),
    // HirePug Cloud's plans, with the fake payment driver, and careers domains,
    // with records from a file that the tests write.
    server('billing', 3105, {
      BILLING_ENABLED: 'true',
      BILLING_DRIVER: 'fake',
      CREEM_WEBHOOK_SECRET: 'whsec_e2e',
      EMAIL_DAILY_CAP_TRIAL: '2',
      CUSTOM_DOMAINS_ENABLED: 'true',
      CUSTOM_DOMAIN_CNAME_TARGET: 'sites.hirepug.example',
      DNS_DRIVER: 'fake',
      GOOGLE_CLIENT_ID: 'id',
      GOOGLE_CLIENT_SECRET: 'secret',
      MICROSOFT_CLIENT_ID: 'id',
      MICROSOFT_CLIENT_SECRET: 'secret',
      ...Object.fromEntries(
        ['STARTER', 'GROWTH', 'SCALE', 'UNLIMITED'].flatMap((plan) =>
          ['MONTHLY', 'ANNUAL'].map((interval) => [
            `CREEM_PRODUCT_${plan}_${interval}`,
            `prod_e2e_${plan}_${interval}`.toLowerCase(),
          ]),
        ),
      ),
    }),
    // Requires email verification. Nothing listens on this mail server, so
    // emails stay in the queue, where the tests read them. One test in
    // email.spec.ts listens for a moment.
    server('verify', 3102, {
      EMAIL_DRIVER: 'smtp',
      EMAIL_FROM: 'hirepug@example.com',
      SMTP_HOST: 'localhost',
      SMTP_PORT: '3106',
      SMTP_USER: 'user',
      SMTP_PASSWORD: 'password',
      GOOGLE_CLIENT_ID: 'id',
      GOOGLE_CLIENT_SECRET: 'secret',
      MICROSOFT_CLIENT_ID: 'id',
      MICROSOFT_CLIENT_SECRET: 'secret',
    }),
  ],
})
