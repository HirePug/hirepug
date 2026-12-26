import type { Page } from '@playwright/test'
import {
  createDraft,
  expect,
  fillJobTitle,
  newVisitor,
  publishJob,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const title = (page: Page) => page.getByLabel('Job title')
const save = (page: Page) =>
  page.getByRole('button', { name: /^Save (draft|changes)$/ })
const discard = (page: Page) => page.getByRole('button', { name: 'Discard' })
const note = (page: Page) => page.getByText('You have unsaved changes.')

/** Opens a page and changes it before any of its scripts have run. */
async function openEarly(
  page: Page,
  path: string,
  change: () => Promise<void>,
) {
  const release = await holdScripts(page)
  // The page only counts as loaded once its scripts have run.
  await page.goto(path, { waitUntil: 'commit' })
  await change()
  await expect(save(page)).toBeDisabled()
  await release()
  await ready(page)
}

/** Lets no script load until the function that it returns is called. */
async function holdScripts(page: Page) {
  const held = Promise.withResolvers<void>()
  await page.route('**/*.js', async (route) => {
    await held.promise
    await route.continue()
  })
  return async () => {
    held.resolve()
    await page.waitForLoadState()
    await page.unroute('**/*.js')
  }
}

/** The list of zones is filled in once React is ready. */
const ready = (page: Page) =>
  expect(page.getByLabel('Time zone').getByRole('option').nth(5)).toBeAttached()

async function expectUnsaved(page: Page) {
  await expect(save(page)).toBeEnabled()
  await expect(discard(page)).toBeVisible()
  await expect(note(page)).toBeVisible()
}

async function expectNothingToSave(page: Page) {
  await expect(save(page)).toBeDisabled()
  await expect(discard(page)).toHaveCount(0)
  await expect(note(page)).toHaveCount(0)
}

test('a title typed before a new job is ready counts as a change', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Early Birds')
  const open = () =>
    openEarly(page, '/dashboard/jobs/new', () => fillJobTitle(page, 'Baker'))

  await open()
  await expect(title(page)).toHaveValue('Baker')
  await expectUnsaved(page)
  // Leaving asks first.
  const asked = page.waitForEvent('dialog')
  const leaving = page.getByRole('link', { name: 'All jobs' }).click()
  const dialog = await asked
  expect(dialog.message()).toBe(
    'You have unsaved changes. Leave without saving?',
  )
  await dialog.dismiss()
  await leaving
  await expect(page).toHaveURL('/dashboard/jobs/new')
  await discard(page).click()
  await expect(title(page)).toHaveValue('')
  await expectNothingToSave(page)

  await open()
  await save(page).click()
  await expect(page.getByRole('heading', { name: 'Baker' })).toBeVisible()
  await expect(title(page)).toHaveValue('Baker')
})

test('a change made before an existing job is ready counts too', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Early Edits')
  await createDraft(page, 'Baker', 'Bread')
  const path = new URL(page.url()).pathname

  await openEarly(page, path, () => title(page).fill('Chef'))
  await expect(title(page)).toHaveValue('Chef')
  await expectUnsaved(page)
  await title(page).fill('Baker')
  await expectNothingToSave(page)
  await title(page).fill('Chef')
  await discard(page).click()
  await expect(title(page)).toHaveValue('Baker')
  await expectNothingToSave(page)

  const employment = page.getByLabel('Employment')
  await openEarly(page, path, async () => {
    await employment.selectOption('Contract')
  })
  await expect(employment).toHaveValue('contract')
  await expectUnsaved(page)
  await employment.selectOption('Full-time')
  await expectNothingToSave(page)

  const date = page.getByLabel('Date', { exact: true })
  await openEarly(page, path, () => date.fill('2099-01-31'))
  await expect(date).toHaveValue('2099-01-31')
  await expectUnsaved(page)
  await discard(page).click()
  await expect(date).toHaveValue('')
  await expectNothingToSave(page)
})

test('early choices of salary and visibility count too', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Early Choices')
  await createDraft(page, 'Baker', 'Bread')
  const path = new URL(page.url()).pathname
  const from = page.getByLabel('From')
  const currency = page.getByLabel('Currency')
  const period = page.getByLabel('Period')
  const unlisted = page.getByRole('radio', { name: /^Unlisted/ })
  const isPublic = page.getByRole('radio', { name: /^Public/ })

  await openEarly(page, path, () => from.fill('28k'))
  await expect(from).toHaveValue('28k')
  await expect(page.getByText('From $28,000 per year')).toBeVisible()
  await expectUnsaved(page)
  await from.fill('')
  await expectNothingToSave(page)

  for (const [menu, early, before] of [
    [currency, 'EUR', 'USD'],
    [period, 'month', 'year'],
  ] as const) {
    await openEarly(page, path, async () => {
      await menu.selectOption(early)
    })
    await expect(menu).toHaveValue(early)
    await expectUnsaved(page)
    await menu.selectOption(before)
    await expectNothingToSave(page)
  }

  await openEarly(page, path, () => unlisted.check())
  await expect(unlisted).toBeChecked()
  await expectUnsaved(page)
  await isPublic.check()
  await expectNothingToSave(page)

  const all = async () => {
    await from.fill('1,500')
    await currency.selectOption('EUR')
    await period.selectOption('month')
    await unlisted.check()
  }
  await openEarly(page, path, all)
  await discard(page).click()
  await expect(from).toHaveValue('')
  await expect(currency).toHaveValue('USD')
  await expect(period).toHaveValue('year')
  await expect(isPublic).toBeChecked()
  await expectNothingToSave(page)

  await openEarly(page, path, all)
  await expect(page.getByText('From €1,500 per month')).toBeVisible()
  await save(page).click()
  await expect(page.getByText('Changes saved')).toBeVisible()
  await expectNothingToSave(page)
  await page.reload()
  await ready(page)
  await expect(from).toHaveValue('1,500')
  await expect(currency).toHaveValue('EUR')
  await expect(period).toHaveValue('month')
  await expect(unlisted).toBeChecked()
  await expectNothingToSave(page)
})

test('an early choice of the time zone counts too', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Early Zones')
  await createDraft(page, 'Baker', 'Bread')
  const path = new URL(page.url()).pathname
  await queryDatabase(
    'open',
    `update job set closes_at = '2099-01-31T18:29Z',
       closes_at_time_zone = 'America/New_York' where id = $1`,
    [path.match(/jobs\/([0-9a-f-]{36})/)![1]!],
  )
  const zone = page.getByLabel('Time zone')
  const early = async () => {
    await zone.selectOption('UTC')
  }
  await openEarly(page, path, early)
  await expect(zone).toHaveValue('UTC')
  await expectUnsaved(page)
  await zone.selectOption('America/New_York')
  await expectNothingToSave(page)

  await openEarly(page, path, early)
  await discard(page).click()
  await expect(zone).toHaveValue('America/New_York')
  await expectNothingToSave(page)
})

const scrollTop = (page: Page) => page.evaluate(() => Math.round(scrollY))
const scrollDown = async (page: Page) => {
  // Until the whole page has arrived there may be nothing to scroll.
  await expect(async () => {
    await page.evaluate(() => scrollTo(0, 400))
    await page.waitForTimeout(100)
    expect(await scrollTop(page)).toBe(400)
  }).toPass()
}

test('a page stays where someone scrolled to before it was ready', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 500 })
  await signUpWithCompany(page, 'Owner', 'Early Scroll')
  await createDraft(page, 'Baker', 'Bread')
  const path = new URL(page.url()).pathname

  await openEarly(page, path, () => scrollDown(page))
  // The router scrolls right after the page is ready.
  await page.waitForTimeout(300)
  expect(await scrollTop(page)).toBe(400)
  // That place is remembered, without scrolling again.
  await page.reload()
  await ready(page)
  await page.waitForTimeout(300)
  expect(await scrollTop(page)).toBe(400)

  // The reports are no form.
  const release = await holdScripts(page)
  await page.goto('/dashboard/reports', { waitUntil: 'commit' })
  await expect(page.getByRole('heading', { name: 'Sources' })).toBeVisible()
  await scrollDown(page)
  await release()
  await page.waitForTimeout(500)
  expect(await scrollTop(page)).toBe(400)
  // Another page starts at the top, and Back returns to the old place.
  // Playwright's own click would first scroll to the link.
  await page
    .locator('a[href="/dashboard/jobs"]')
    .first()
    .evaluate((link: HTMLElement) => link.click())
  await expect(page).toHaveURL('/dashboard/jobs')
  await expect(
    page.getByRole('heading', { name: 'Jobs', exact: true }),
  ).toBeVisible()
  await expect.poll(() => scrollTop(page)).toBe(0)
  await page.goBack()
  await expect(page.getByRole('heading', { name: 'Sources' })).toBeVisible()
  await expect.poll(() => scrollTop(page)).toBe(400)
})

test('a link to a part of a page goes there', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 500 })
  await signUpWithCompany(page, 'Owner', 'Part Of Page')
  const address = await publishJob(page, 'Baker')
  const top = () =>
    page
      .locator('#apply')
      .evaluate((form) => Math.round(form.getBoundingClientRect().top))
  await page.goto(`${address}#apply`)
  await expect(
    page.getByRole('button', { name: 'Send application' }),
  ).toBeEnabled()
  await page.waitForTimeout(300)
  expect(await top()).toBeLessThan(100)
  expect(await scrollTop(page)).toBeGreaterThan(0)
})

test('a form nobody touched has nothing to save', async ({
  page: owner,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(owner, 'Owner', 'Late Risers')
  await createDraft(owner, 'Baker', 'Bread')
  const path = new URL(owner.url()).pathname
  // The same person, in a zone that the server does not know.
  const page = await newVisitor(browser, baseURL, 'Asia/Kolkata')
  await page.context().addCookies(await owner.context().cookies())

  const untouched = async (address: string) => {
    await page.goto(address)
    await ready(page)
    await expectNothingToSave(page)
  }
  await untouched('/dashboard/jobs/new')
  await untouched(path)
  await queryDatabase(
    'open',
    `update job set closes_at = '2099-01-31T18:29Z',
       closes_at_time_zone = 'America/New_York' where id = $1`,
    [path.match(/jobs\/([0-9a-f-]{36})/)![1]!],
  )
  await untouched(path)
  await expect(page.getByLabel('Date', { exact: true })).toHaveValue(
    '2099-01-31',
  )
})
