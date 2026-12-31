import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import {
  createBoard,
  expect,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const exports = '**/api/export/**'
const toasts = (page: Page) => page.locator('[data-sonner-toast]')
const all = (page: Page) =>
  page.getByRole('link', { name: 'Export them as CSV' })
const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const waiting = (page: Page) => page.getByText('Waiting for your file…')
const late = 'Nothing was downloaded. Check your connection and try again.'

/** Holds the answers to exports until they are let go. */
async function hold(page: Page) {
  const held = Promise.withResolvers<void>()
  await page.route(exports, async (route) => {
    await held.promise
    // The page may have given up on it.
    await route.continue().catch(() => {})
  })
  return held.resolve
}

const openPanel = async (page: Page, company: string) => {
  await button(page, 'Delete organization').click()
  await page.getByLabel(`Type "${company}" to confirm`).fill(company)
}

/** Counts the files that this page gets from now on. */
function countFiles(page: Page) {
  const files: string[] = []
  page.on('download', (file) => files.push(file.suggestedFilename()))
  return files
}

test('an organization is not deleted while its export has not started', async ({
  page,
}) => {
  const company = 'Safe Exports'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Cook', { Applied: ['Ann One', 'Ben Two'] })
  await page.goto('/settings/organization', { waitUntil: 'networkidle' })
  await openPanel(page, company)
  const remove = button(page, 'Delete for good')
  await expect(remove).toBeEnabled()

  const letGo = await hold(page)
  const place = await remove.boundingBox()
  await all(page).click()
  await expect(waiting(page)).toBeVisible()
  await expect(remove).toBeDisabled()
  expect(await remove.boundingBox()).toEqual(place)
  await button(page, 'Keep organization').click()
  await expect(waiting(page)).toHaveCount(0)
  await openPanel(page, company)
  await expect(waiting(page)).toBeVisible()
  await expect(remove).toBeDisabled()
  // Also after another page.
  await page.getByRole('link', { name: 'Privacy' }).click()
  await expect(page.getByLabel('Delete them automatically')).toBeVisible()
  await page.getByRole('link', { name: 'Organization', exact: true }).click()
  await openPanel(page, company)
  await expect(remove).toBeDisabled()

  const started = page.waitForEvent('download')
  letGo()
  const file = await started
  await expect(waiting(page)).toHaveCount(0)
  await expect(remove).toBeEnabled()
  await expect(toasts(page)).toHaveCount(0)
  await remove.click()
  await expect(page).toHaveURL(/\/create-organization/)
  const text = await readFile(await file.path(), 'utf8')
  expect(text.trim().split('\r\n')).toHaveLength(3)
  expect(await page.evaluate(() => document.cookie)).not.toContain('download-')
})

test('a download that does not start is given up after a minute', async ({
  page,
}) => {
  const company = 'Late Exports'
  await signUpWithCompany(page, 'Olga Owner', company)
  const files = countFiles(page)
  await page.clock.install()
  await page.goto('/settings/organization', { waitUntil: 'networkidle' })
  await openPanel(page, company)
  const remove = button(page, 'Delete for good')

  await page.route(exports, (route) => route.fulfill({ status: 500 }))
  await all(page).click()
  await expect(toasts(page)).toHaveText([
    'Nothing was downloaded. Reload this page and try again.',
  ])
  await expect(waiting(page)).toHaveCount(0)
  await expect(remove).toBeEnabled()
  await page.unroute(exports)

  const letGo = await hold(page)
  await all(page).click()
  await expect(remove).toBeDisabled()
  await expect(toasts(page)).toHaveCount(0)
  await page.clock.fastForward(50_000)
  await expect(remove).toBeDisabled()
  await expect(toasts(page)).toHaveCount(0)
  await page.clock.fastForward(11_000)
  await expect(toasts(page)).toHaveText([late])
  await expect(waiting(page)).toHaveCount(0)
  await expect(remove).toBeEnabled()
  letGo()
  // It stays, and no file comes after all.
  await page.clock.fastForward(20_000)
  await page.waitForTimeout(1000)
  await expect(toasts(page)).toHaveText([late])
  expect(files).toEqual([])
  await page.unroute(exports)

  // The check before the download can be what never answers.
  const checks = '**/_serverFn/**'
  const check = Promise.withResolvers<void>()
  await page.route(checks, async (route) => {
    await check.promise
    await route.continue()
  })
  await all(page).click()
  await expect(remove).toBeDisabled()
  await page.clock.fastForward(61_000)
  await expect(remove).toBeEnabled()
  check.resolve()
  await page.waitForTimeout(1000)
  await expect(toasts(page)).toHaveText([late])
  expect(files).toEqual([])
  await page.unroute(checks)

  const started = page.waitForEvent('download')
  await all(page).click()
  await started
  await expect(toasts(page)).toHaveCount(0)
})

test('a download that works says nothing, also a minute later', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Quiet Exports')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  const [person] = await queryDatabase<{ id: string }>(
    'open',
    `select candidate.id from candidate
     join organization on organization.id = organization_id
     where name = 'Quiet Exports' and full_name = 'Ann One'`,
    [],
  )
  // So that a limit on the privacy page would delete them.
  await queryDatabase(
    'open',
    `update application
       set status = 'rejected', applied_at = now() - interval '1 year'
       where candidate_id = $1`,
    [person!.id],
  )
  const files = countFiles(page)
  await page.clock.install()
  const item = (name: RegExp) => async () => {
    await page.getByRole('button', { name: /^Export .*CSV$/ }).click()
    await page.getByRole('menuitem', { name }).click()
  }
  const candidates = /^candidates-[\d-]+\.csv$/
  const applications = /^applications-[\d-]+\.csv$/
  for (const [path, open, click, name] of [
    [
      `/dashboard/candidates/${person!.id}`,
      undefined,
      () => page.getByRole('link', { name: 'Download data' }).click(),
      /^candidate-[\d-]+\.zip$/,
    ],
    ['/dashboard/candidates', undefined, item(/^Applications/), applications],
    [`${board}?view=table`, undefined, item(/^Candidates/), candidates],
    [
      '/settings/organization',
      () => button(page, 'Delete organization').click(),
      () => all(page).click(),
      candidates,
    ],
    [
      '/settings/privacy',
      async () => {
        await page.getByLabel('Delete them automatically').check()
        await button(page, 'Other').click()
        await page.getByRole('textbox', { name: 'Delete after' }).fill('1')
        await expect(
          page.getByText(/1 candidate would be deleted/),
        ).toBeVisible()
        await button(page, 'Save changes').click()
        await expect(page.getByRole('alertdialog')).toBeVisible()
      },
      () => all(page).click(),
      candidates,
    ],
  ] as const) {
    await page.goto(path, { waitUntil: 'networkidle' })
    await open?.()
    const started = page.waitForEvent('download')
    await click()
    expect(await (await started).failure()).toBeNull()
    expect(files.splice(0)).toEqual([expect.stringMatching(name)])
    await expect(toasts(page)).toHaveCount(0)
    await page.clock.fastForward(61_000)
    await page.waitForTimeout(300)
    await expect(toasts(page)).toHaveCount(0)
    expect(files).toEqual([])
  }
})
