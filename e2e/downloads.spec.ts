import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import {
  addFilter,
  keepFor,
  createBoard,
  expect,
  filterChip,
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
const late =
  'Nothing was downloaded. It took too long, or the connection broke. Try again.'
const phone = { width: 375, height: 667 }
const wide = { width: 1280, height: 900 }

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

/** Holds each answer to an export until it is let go by itself, in the order in
 * which they were asked for. */
async function holdEach(page: Page) {
  const held: (() => void)[] = []
  await page.route(exports, async (route) => {
    await new Promise<void>((resolve) => held.push(resolve))
    // The page may have given up on it.
    await route.continue().catch(() => {})
  })
  return held
}

const menuButton = (page: Page) =>
  page.getByRole('button', { name: /^Export .*CSV$/ })
async function choose(page: Page, name: RegExp) {
  await menuButton(page).click()
  await page.getByRole('menuitem', { name }).click()
  await expect(page.getByRole('menu')).toHaveCount(0)
}

async function idOf(company: string, name: string) {
  const [person] = await queryDatabase<{ id: string }>(
    'open',
    `select candidate.id from candidate
     join organization on organization.id = organization_id
     where name = $1 and full_name = $2`,
    [company, name],
  )
  return person!.id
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

test('an export that does not start is given up after ten minutes', async ({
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
  for (const time of [61_000, 530_000]) {
    await page.clock.fastForward(time)
    await page.waitForTimeout(300)
    await expect(waiting(page)).toBeVisible()
    await expect(remove).toBeDisabled()
    await expect(toasts(page)).toHaveCount(0)
  }
  await page.clock.fastForward(10_000)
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
  await page.clock.fastForward(601_000)
  await expect(remove).toBeEnabled()
  check.resolve()
  await page.waitForTimeout(1000)
  await expect(toasts(page)).toHaveText([late])
  expect(files).toEqual([])
  await page.unroute(checks)

  // One that takes over a minute arrives.
  const letGoLater = await hold(page)
  const started = page.waitForEvent('download')
  await all(page).click()
  await expect(waiting(page)).toBeVisible()
  await expect(toasts(page)).toHaveCount(0)
  await page.clock.fastForward(61_000)
  await page.waitForTimeout(300)
  await expect(waiting(page)).toBeVisible()
  letGoLater()
  expect(await (await started).failure()).toBeNull()
  await expect(waiting(page)).toHaveCount(0)
  await expect(toasts(page)).toHaveCount(0)
})

test("a person's data that does not start is given up after a minute", async ({
  page,
}) => {
  const company = 'Late Person'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await page.clock.install()
  await page.goto(`/dashboard/candidates/${await idOf(company, 'Ann One')}`, {
    waitUntil: 'networkidle',
  })
  const files = countFiles(page)
  const letGo = await hold(page)
  const link = page.getByRole('link', { name: 'Download data' })
  await link.click()
  await page.clock.fastForward(50_000)
  await page.waitForTimeout(300)
  await expect(link.locator('.animate-spin')).toBeVisible()
  await expect(toasts(page)).toHaveCount(0)
  await page.clock.fastForward(11_000)
  await expect(toasts(page)).toHaveText([
    'Nothing was downloaded. Check your connection and try again.',
  ])
  await expect(link.locator('.animate-spin')).toHaveCount(0)
  letGo()
  await page.waitForTimeout(1000)
  expect(files).toEqual([])
})

test('a button shows that its file is on its way', async ({ page }) => {
  test.slow()
  const company = 'Shown Exports'
  await signUpWithCompany(page, 'Olga Owner', company)
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two'],
  })
  const link = page.getByRole('link', { name: 'Download data' })
  for (const [path, at, click] of [
    [
      '/dashboard/candidates',
      menuButton(page),
      () => choose(page, /^Applications/),
    ],
    [
      `${board}?view=table`,
      menuButton(page),
      () => choose(page, /^Candidates/),
    ],
    [
      `/dashboard/candidates/${await idOf(company, 'Ann One')}`,
      link,
      () => link.click(),
    ],
  ] as const) {
    const spinner = at.locator('.animate-spin')
    const said = page.getByText('Preparing your file…')
    for (const size of [wide, phone]) {
      await page.setViewportSize(size)
      await page.goto(path, { waitUntil: 'networkidle' })
      await at.scrollIntoViewIfNeeded()
      const place = await at.boundingBox()
      const expectWaiting = async () => {
        await expect(spinner).toBeVisible()
        await expect(at.locator('svg')).toHaveCount(1)
        await expect(said).toHaveCount(1)
        expect(await at.boundingBox()).toEqual(place)
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBe(size.width)
      }
      const expectDone = async () => {
        await expect(spinner).toHaveCount(0)
        await expect(at.locator('svg')).toHaveCount(1)
        await expect(said).toHaveCount(0)
      }

      const letGo = await hold(page)
      const started = page.waitForEvent('download')
      await click()
      await expectWaiting()
      letGo()
      await started
      await expectDone()
      await expect(toasts(page)).toHaveCount(0)
      await page.unroute(exports)

      const refuse = Promise.withResolvers<void>()
      await page.route(exports, async (route) => {
        await refuse.promise
        await route.fulfill({ status: 403 })
      })
      await click()
      await expectWaiting()
      refuse.resolve()
      await expect(toasts(page)).toHaveCount(1)
      await expectDone()
      await page.unroute(exports)
    }
  }
})

test('the sign that a file is on its way belongs to its list', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Own Signs')
  await createBoard(page, 'Cook', { Applied: ['Ann One', 'Ben Two'] })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/dashboard/candidates', { waitUntil: 'networkidle' })
  const spinner = menuButton(page).locator('.animate-spin')
  const letGo = await hold(page)
  await choose(page, /^Applications/)
  await expect(spinner).toBeVisible()
  await expect(spinner).toHaveCSS('animation-name', 'none')
  // The menu still works.
  await menuButton(page).click()
  await expect(page.getByRole('menuitem')).toHaveCount(2)
  await page.keyboard.press('Escape')

  const search = page.getByLabel('Search by name or email')
  await search.fill('Ann')
  await expect(menuButton(page)).toHaveText('Export 1 application as CSV')
  await expect(spinner).toHaveCount(0)
  await search.fill('')
  await expect(menuButton(page)).toHaveText('Export CSV')
  await expect(spinner).toBeVisible()

  const nav = page.getByRole('navigation', { name: 'Main' })
  await nav.getByRole('link', { name: 'Jobs' }).click()
  await expect(page).toHaveTitle('Jobs · HirePug')
  await nav.getByRole('link', { name: 'Candidates' }).click()
  await expect(spinner).toBeVisible()
  const started = page.waitForEvent('download')
  letGo()
  await started
  await expect(spinner).toHaveCount(0)
})

test('a second press takes the place of the first, but not of another file', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Pressed Twice')
  await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await page.clock.install()
  await page.goto('/dashboard/candidates', { waitUntil: 'networkidle' })
  const files = countFiles(page)
  const spinner = menuButton(page).locator('.animate-spin')
  const held = await holdEach(page)
  await choose(page, /^Applications/)
  await expect.poll(() => held.length).toBe(1)
  await page.clock.fastForward(30_000)
  await choose(page, /^Applications/)
  await expect.poll(() => held.length).toBe(2)
  // The first one would be given up now.
  await page.clock.fastForward(580_000)
  await page.waitForTimeout(300)
  await expect(spinner).toBeVisible()
  await expect(toasts(page)).toHaveCount(0)
  held[1]!()
  await expect.poll(() => files.length).toBe(1)
  await expect(spinner).toHaveCount(0)
  held[0]!()
  await page.clock.fastForward(601_000)
  await page.waitForTimeout(1000)
  await expect(toasts(page)).toHaveCount(0)
  expect(files).toHaveLength(1)

  await choose(page, /^Applications/)
  await choose(page, /^Candidates, without their applications/)
  await expect.poll(() => held.length).toBe(4)
  held[2]!()
  await expect.poll(() => files.length).toBe(2)
  // The other one is still on its way.
  await expect(spinner).toBeVisible()
  held[3]!()
  await expect.poll(() => files.length).toBe(3)
  await expect(spinner).toHaveCount(0)
  expect(files.slice(1)).toEqual([
    expect.stringMatching(/^applications-/),
    expect.stringMatching(/^candidates-/),
  ])
  await expect(toasts(page)).toHaveCount(0)
})

test('the same filters in another order are the same file', async ({
  page,
}) => {
  test.slow()
  const company = 'Other Order'
  await signUpWithCompany(page, 'Olga Owner', company)
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await queryDatabase(
    'open',
    `with added as (
       insert into tag (organization_id, name, position)
       select id, tag_name, 0
       from organization, unnest(array['Baker', 'Night', 'Sushi']) as tag_name
       where name = $1
       returning id, organization_id
     )
     insert into candidate_tag (organization_id, candidate_id, tag_id)
     select organization_id, candidate.id, added.id
     from added join candidate using (organization_id)`,
    [company],
  )
  const files = countFiles(page)
  await page.clock.install()
  const spinner = menuButton(page).locator('.animate-spin')
  const chip = filterChip(page, 'Tags')
  const toggle = async (...names: string[]) => {
    await chip.click()
    for (const name of names)
      await page.getByRole('menuitemcheckbox', { name, exact: true }).click()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
  }
  /** The chosen tags, in their order. */
  const order = () => new URL(page.url()).searchParams.get('tag')
  for (const path of ['/dashboard/candidates', `${board}?view=table`]) {
    await page.goto(path, { waitUntil: 'networkidle' })
    const held = await holdEach(page)
    await addFilter(page, 'Tags', 'Baker', 'Night')
    const before = order()
    await choose(page, /^Applications/)
    await expect.poll(() => held.length).toBe(1)
    await expect(spinner).toBeVisible()

    // Another set of tags is another file.
    await toggle('Sushi')
    await expect(spinner).toHaveCount(0)
    await choose(page, /^Applications/)
    await expect.poll(() => held.length).toBe(2)
    held[1]!()
    await expect.poll(() => files.length).toBe(1)
    await expect(spinner).toHaveCount(0)
    await toggle('Sushi')
    // So the earlier press was not given up.
    await expect(spinner).toBeVisible()

    await page.clock.fastForward(30_000)
    await toggle('Baker', 'Baker')
    await expect.poll(order).not.toBe(before)
    expect(order()).toHaveLength(before!.length)
    await expect(spinner).toBeVisible()
    await choose(page, /^Applications/)
    await expect.poll(() => held.length).toBe(3)
    held[2]!()
    await expect.poll(() => files.length).toBe(2)
    await expect(spinner).toHaveCount(0)
    await expect(toasts(page)).toHaveCount(0)
    held[0]!()
    await page.clock.fastForward(601_000)
    await page.waitForTimeout(1000)
    await expect(toasts(page)).toHaveCount(0)
    expect(files.splice(0)).toHaveLength(2)
    await page.unroute(exports)
  }
})

test('a download that works says nothing, also ten minutes later', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Quiet Exports')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  const person = await idOf('Quiet Exports', 'Ann One')
  // So that a limit on the privacy page would delete them.
  await queryDatabase(
    'open',
    `update application
       set status = 'rejected', applied_at = now() - interval '1 year'
       where candidate_id = $1`,
    [person],
  )
  const files = countFiles(page)
  await page.clock.install()
  const item = (name: RegExp) => () => choose(page, name)
  const candidates = /^candidates-[\d-]+\.csv$/
  const applications = /^applications-[\d-]+\.csv$/
  for (const [path, open, click, name] of [
    [
      `/dashboard/candidates/${person}`,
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
        await keepFor(page, '1')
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
    await page.clock.fastForward(601_000)
    await page.waitForTimeout(300)
    await expect(toasts(page)).toHaveCount(0)
    expect(files).toEqual([])
  }
})
