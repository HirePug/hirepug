// Takes the screenshots in docs/screenshots from the demo company.
// Run `bun run build` first, with Postgres from docker compose running.
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { databaseUrl, resetDatabase } from '../test/database.ts'

const port = 3300
const url = `http://localhost:${port}`
const env = {
  ...process.env,
  APP_URL: url,
  PORT: String(port),
  DATABASE_URL: databaseUrl('hirepug_e2e_screenshots'),
  STORAGE_LOCAL_PATH: join(tmpdir(), 'hirepug-screenshots'),
  EMAIL_DRIVER: 'console',
  BILLING_ENABLED: 'false',
}

await resetDatabase(env.DATABASE_URL)
const seed = spawn('bun', ['src/server/db/seed.ts'], { env, stdio: 'inherit' })
await new Promise((resolve) => seed.on('exit', resolve))

const server = spawn('bun', ['.output/server/index.mjs'], { env })
try {
  for (let i = 0; ; i++) {
    const ok = await fetch(`${url}/api/health`).then(
      (r) => r.ok,
      () => false,
    )
    if (ok) break
    if (i > 60) throw new Error('The server did not start.')
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  const browser = await chromium.launch()
  // Not the time zone of whoever runs this.
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    timezoneId: 'Europe/Amsterdam',
    locale: 'en-GB',
  })
  const shot = (name: string) =>
    page.screenshot({ path: `docs/screenshots/${name}.png` })

  await page.goto(`${url}/sign-in`)
  await page.getByLabel('Email').fill('demo@example.com')
  await page.getByLabel('Password').fill('demo-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('heading', { name: 'Home' }).waitFor()
  // The demo company has no logo, so Home shows the first steps.
  await page.getByRole('button', { name: 'Hide this list' }).click()
  await shot('home')

  await page.goto(`${url}/dashboard/jobs`)
  await page.getByRole('heading', { name: 'Jobs', exact: true }).waitFor()
  await shot('jobs')

  const job = await page
    .locator('a[href^="/dashboard/jobs/"]', { hasText: 'Product Designer' })
    .first()
    .getAttribute('href')
  await page.goto(`${url}${job!.replace(/\/[a-z]+$/, '')}/applicants`)
  await page.getByRole('group', { name: 'View' }).waitFor()
  await shot('pipeline')

  await page.goto(`${url}/jobs/copperleaf-studio`)
  await page.getByRole('heading', { level: 1 }).waitFor()
  await shot('careers')
  await browser.close()
} finally {
  server.kill()
}
