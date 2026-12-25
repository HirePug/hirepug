import type { Page } from '@playwright/test'
import {
  createDraft,
  expect,
  fillJobTitle,
  newVisitor,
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
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/*.js', async (route) => {
    await held
    await route.continue()
  })
  // The page only counts as loaded once its scripts have run.
  await page.goto(path, { waitUntil: 'commit' })
  await change()
  await expect(save(page)).toBeDisabled()
  release()
  await ready(page)
  await page.unroute('**/*.js')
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
