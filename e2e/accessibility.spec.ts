import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import {
  addCandidate,
  createDraft,
  departmentField,
  expect,
  locationField,
  newVisitor,
  openTab,
  shareDialog,
  signUpWithCompany,
  test,
} from './fixtures.ts'

// WCAG 2.1 A and AA, as far as axe can check them automatically. Keyboard use
// and focus are covered by the other tests, which use roles and labels.
const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']

/** The page's violations, one line each. */
async function problems(page: Page, label: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(tags).analyze()
  return violations.map(
    (v) =>
      `${label}: ${v.id} (${v.impact}) ${v.help}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  )
}

test('the main pages have no accessibility problems axe can find', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000)
  const found: string[] = []

  const visitor = await newVisitor(browser, baseURL)
  // No colours halfway through a fade: buttons fade in once React is ready.
  for (const tab of [page, visitor]) {
    await tab.emulateMedia({ reducedMotion: 'reduce' })
  }
  await visitor.goto('/sign-in')
  await expect(visitor.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await expect(visitor.getByRole('button', { name: 'Sign in' })).toBeEnabled()
  found.push(...(await problems(visitor, 'sign in')))

  await signUpWithCompany(page, 'Owner', 'Accessible Co')
  found.push(...(await problems(page, 'home')))

  await createDraft(page, 'Gardener', 'Join us')
  await page.getByRole('button', { name: 'Publish' }).click()
  await expect(shareDialog(page)).toBeVisible()
  found.push(...(await problems(page, 'share dialog')))
  await page.keyboard.press('Escape')
  const jobUrl = (await page
    .getByRole('link', { name: 'View job post' })
    .getAttribute('href'))!
  const jobPage = page.url()
  found.push(...(await problems(page, 'job details')))
  await departmentField(page).fill('Garden')
  const add = page.getByRole('option', { name: 'Add "Garden"' })
  await expect(add).toBeVisible()
  found.push(...(await problems(page, 'the department menu')))
  await add.click()
  await expect(departmentField(page)).toHaveValue('Garden')
  found.push(...(await problems(page, 'a new department')))
  await locationField(page).fill('Greenhouse')
  const addLocation = page.getByRole('option', { name: 'Add "Greenhouse"' })
  await expect(addLocation).toBeVisible()
  found.push(...(await problems(page, 'the location menu')))
  await addLocation.click()
  await expect(locationField(page)).toHaveValue('Greenhouse')
  await page.getByRole('button', { name: 'Discard' }).click()
  await page.getByRole('link', { name: 'Applicants', exact: true }).click()
  await expect(page.getByText('The board is empty')).toBeVisible()
  found.push(...(await problems(page, 'an empty board')))
  await addCandidate(page, 'Ada Lovelace', true)
  await expect(
    page.getByRole('link', { name: 'Download cv.pdf' }),
  ).toBeVisible()
  found.push(...(await problems(page, 'application')))
  for (const tab of ['Notes', 'Emails'] as const) {
    await openTab(page, tab)
    found.push(...(await problems(page, `application, ${tab}`)))
  }
  await page.getByRole('button', { name: 'Send email' }).click()
  await page.getByRole('textbox', { name: 'Message' }).pressSequentially('[')
  await expect(page.getByRole('listbox')).toBeVisible()
  found.push(...(await problems(page, 'placeholders in a dialog')))
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.getByRole('link', { name: /see all applications/ }).click()
  await expect(
    page.getByRole('button', { name: 'Copy email address' }),
  ).toBeVisible()
  found.push(...(await problems(page, 'candidate')))

  const pages = [
    ['/dashboard/jobs', 'Jobs'],
    [
      `${new URL(jobPage).pathname.replace(/\/[a-z]+$/, '')}/applicants`,
      'Gardener',
    ],
    ['/dashboard/candidates', 'Candidates'],
    ['/dashboard/reports', 'Reports'],
    ['/settings/organization', 'Settings'],
    ['/settings/careers', 'Settings'],
    ['/settings/team', 'Settings'],
    ['/settings/stages', 'Settings'],
    ['/settings/templates', 'Settings'],
    ['/settings/departments', 'Settings'],
    ['/settings/locations', 'Settings'],
    ['/settings/rejection-reasons', 'Settings'],
    ['/settings/sources', 'Settings'],
    ['/settings/privacy', 'Settings'],
    ['/settings/audit', 'Settings'],
  ] as const
  for (const [path, heading] of pages) {
    await page.goto(path)
    await expect(
      page.getByRole('heading', { name: heading, level: 1 }),
    ).toBeVisible()
    found.push(...(await problems(page, path)))
  }

  await page.goto(new URL(jobPage).pathname.replace(/[a-z]+$/, 'stages'))
  const stages = page.getByRole('heading', { name: 'Pipeline stages' })
  await expect(stages).toBeVisible()
  found.push(...(await problems(page, 'stages')))
  await page.getByRole('link', { name: 'Applicants', exact: true }).click()
  await page.getByRole('link', { name: 'Edit Interview' }).click()
  await expect(
    page.getByRole('button', { name: 'Rename Interview' }),
  ).toBeFocused()
  found.push(...(await problems(page, 'a highlighted stage')))

  await page.goto('/settings/locations')
  await page.getByRole('button', { name: 'Edit address of Greenhouse' }).click()
  await expect(page.getByLabel('Street and number')).toBeFocused()
  await page.getByLabel('Postal code').fill('1'.repeat(21))
  await page.keyboard.press('Enter')
  await expect(page.getByText('Use at most 20 characters.')).toBeVisible()
  found.push(...(await problems(page, 'the address of a location')))

  await page.goto('/settings/templates')
  await page.getByRole('link', { name: 'Edit Rejection' }).click()
  await page.getByRole('textbox', { name: 'Message' }).pressSequentially('[')
  await expect(page.getByRole('listbox')).toBeVisible()
  found.push(...(await problems(page, 'placeholders in a template')))

  await page.setViewportSize({ width: 375, height: 667 })
  await page.goto('/settings/organization')
  await page
    .getByRole('button', { name: 'Organization, settings menu' })
    .click()
  await expect(page.getByRole('menu')).toBeVisible()
  found.push(...(await problems(page, 'the settings menu on a phone')))

  await visitor.goto(jobUrl)
  await expect(visitor.getByRole('heading', { name: 'Gardener' })).toBeVisible()
  found.push(...(await problems(visitor, 'job page')))
  await visitor.goto('/jobs/accessible-co')
  found.push(...(await problems(visitor, 'careers page')))

  expect(found).toEqual([])
})

test.describe('with billing on', () => {
  test.use({ baseURL: 'http://localhost:3105' })

  test('the plans have no accessibility problems axe can find', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await signUpWithCompany(page, 'Owner', 'Accessible Plans')
    await page.goto('/settings/billing')
    await expect(page.getByRole('heading', { name: 'Plans' })).toBeVisible()
    expect(await problems(page, 'billing')).toEqual([])
  })
})
