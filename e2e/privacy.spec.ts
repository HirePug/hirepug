import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import type { Page, Route } from '@playwright/test'
import {
  addCandidate,
  addTeammate,
  createDraft,
  expect,
  personId,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

test('an owner downloads and deletes a candidate, a member cannot', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Forget Me')
  await createDraft(page, 'Gardener', 'Plants')
  const email = await addCandidate(page, 'Flora Field', true)
  const resume = (await page
    .getByRole('link', { name: 'Download cv.pdf' })
    .getAttribute('href'))!
  await page.getByRole('link', { name: /see all applications/ }).click()
  await expect(page.getByText('Personal data')).toBeVisible()
  const candidate = page.url()
  const message = page.locator('[data-sonner-toast]')
  await expect(message).toHaveCount(0)
  const started = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Download data' }).click()
  const file = await started
  expect(file.suggestedFilename()).toMatch(/^candidate-[\d-]+\.zip$/)
  // Stored without compression, so the text can be found in it.
  const zip = (await readFile(await file.path())).toString('latin1')
  expect(zip).toContain(`"email": "${email}"`)
  expect(zip).toContain('resumes/1 cv.pdf%PDF-1.7')
  execFileSync('unzip', ['-tq', await file.path()])
  await expect(message).toHaveCount(0)

  const teammate = await addTeammate(page, browser, 'Mia Member')
  await shareJobs('Forget Me')
  await teammate.goto(candidate)
  await expect(
    teammate.getByRole('heading', { name: 'Flora Field' }),
  ).toBeVisible()
  await expect(teammate.getByText('Personal data')).toHaveCount(0)
  const id = candidate.split('/').at(-1)!
  const refused = await teammate.request.get(
    `/api/export/candidates/${id}?person=${await personId(teammate)}`,
    {
      headers: { 'sec-fetch-site': 'same-origin' },
    },
  )
  expect(refused.status()).toBe(403)
  expect(await refused.text()).toBe('Only owners and admins can do this.')
  for (const path of ['/settings/privacy', '/settings/audit']) {
    await teammate.goto(path)
    await expect(teammate.getByText('You can’t open this page')).toBeVisible()
  }

  await page.goto(candidate)
  await page
    .getByRole('button', { name: 'Delete candidate Flora Field' })
    .click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Delete candidate' })
    .click()
  await expect(page.getByText('Flora Field was deleted')).toBeVisible()
  await expect(page.getByText('No candidates yet')).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'Candidates', exact: true }),
  ).toBeFocused()
  expect((await page.request.get(resume)).status()).toBe(404)

  await page.goto('/settings/audit')
  const rows = page.getByRole('row')
  await expect(rows.nth(1)).toContainText('Olga OwnerDeleted 1 candidate')
  await expect(rows.nth(2)).toContainText(
    'Olga OwnerDownloaded the data of a candidate',
  )
  await expect(
    rows.filter({ hasText: 'Downloaded the data of a candidate' }),
  ).toHaveCount(1)
  await expect(page.getByText('Flora')).toHaveCount(0)
})

test('a time limit warns before it deletes anyone', async ({ page }, {
  repeatEachIndex,
}) => {
  // Another company each time with --repeat-each.
  await signUpWithCompany(page, 'Olga Owner', `Short Memory ${repeatEachIndex}`)
  await createDraft(page, 'Archivist', 'Files')
  await addCandidate(page, 'Rita Record')
  await page.getByRole('button', { name: 'Reject…' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Reject' }).click()
  await expect(page.getByText('Olga Owner rejected Rita')).toBeVisible()

  await page.goto('/settings/privacy')
  const automatic = page.getByLabel('Delete them automatically')
  const other = page.getByRole('button', { name: 'Other' })
  const days = page.getByRole('textbox', { name: 'Delete after' })
  const save = page.getByRole('button', { name: 'Save changes' })
  for (const text of [
    "The days start when a person's last application is closed, or when they were added to the talent pool, if that is later.",
    'Only people without an active application, also when they are in the talent pool.',
  ]) {
    await expect(page.getByText(text)).toBeVisible()
  }
  await automatic.check()
  await other.click()
  await days.fill('0')
  await expect(
    page.getByText('Enter a number of days from 1 to 3,650.'),
  ).toBeVisible()
  await expect(save).toBeDisabled()
  await days.fill('1')
  await expect(
    page.getByText(/1 candidate would be deleted tonight/),
  ).toBeVisible()
  await save.click()
  const warning = page.getByRole('alertdialog')
  await expect(warning).toContainText('Delete 1 candidate tonight?')
  await expect(warning).toContainText(
    'They have no active application, and it is 1 or more days since their last one was closed or they were added to the talent pool. They move to Recently deleted, where you can restore them for 30 days. After that their details and files are deleted for good.',
  )
  await warning.getByRole('button', { name: 'Go back' }).click()
  await page.reload()
  await expect(page.getByLabel('Keep them until I delete them')).toBeChecked()

  await automatic.check()
  await page.getByRole('button', { name: '90 days' }).click()
  await expect(page.getByText(/Nobody would be deleted tonight/)).toBeVisible()
  await save.click()
  await expect(page.getByText('Saved. Automatic deletion is on.')).toBeVisible()
  await other.click()
  await days.fill('1')
  await save.click()
  await warning.getByRole('button', { name: 'Save and delete tonight' }).click()
  await expect(page.getByText('Saved. Automatic deletion is on.')).toBeVisible()
  await page.reload()
  await expect(days).toHaveValue('1')
})

/** Opens the settings of a new company with someone who was rejected today. */
async function openTimeLimit(page: Page, company: string) {
  await signUpWithCompany(page, 'Olga Owner', company)
  await createDraft(page, 'Archivist', 'Files')
  await addCandidate(page, 'Rita Record')
  await page.getByRole('button', { name: 'Reject…' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Reject' }).click()
  await expect(page.getByText('Olga Owner rejected Rita')).toBeVisible()
  await page.goto('/settings/privacy')
  await page.getByLabel('Delete them automatically').check()
  await page.getByRole('button', { name: '90 days' }).click()
  await expect(nobody(page)).toBeVisible()
}

const nobody = (page: Page) => page.getByText(/Nobody would be deleted tonight/)
const counting = (page: Page) =>
  page.getByText(/Counting who would be deleted tonight…/)
const notCounted = (page: Page) =>
  page.getByText(
    'Could not count who would be deleted tonight, so this cannot be saved yet.',
  )
const saveButton = (page: Page) =>
  page.getByRole('button', { name: 'Save changes' })

async function choose(page: Page, days: string) {
  await page.getByRole('button', { name: 'Other' }).click()
  await page.getByRole('textbox', { name: 'Delete after' }).fill(days)
}

/** Handles only the counting, which is all this page loads by itself. */
const onCount = (page: Page, handle: (route: Route) => unknown) =>
  page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'GET' ? handle(route) : route.continue(),
  )

test('a time limit cannot be saved while it is being counted', async ({
  page,
}) => {
  await openTimeLimit(page, 'Slow Count')
  let saves = 0
  page.on('request', (request) => {
    if (request.method() === 'POST') saves++
  })
  const { promise, resolve } = Promise.withResolvers<void>()
  await onCount(page, async (route) => {
    await promise
    await route.continue()
  })
  await choose(page, '1')
  await expect(counting(page)).toBeVisible()
  await expect(nobody(page)).toHaveCount(0)
  await expect(saveButton(page)).toBeDisabled()
  resolve()
  await saveButton(page).click()
  await expect(page.getByRole('alertdialog')).toContainText(
    'Delete 1 candidate tonight?',
  )
  expect(saves).toBe(0)
})

test('a choice made during a save does not count as saved', async ({
  page,
}) => {
  await openTimeLimit(page, 'Swift Switch')
  const { promise, resolve } = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'POST') await promise
    await route.continue()
  })
  await saveButton(page).click()
  await page.getByRole('button', { name: '1 year' }).click()
  await expect(nobody(page)).toBeVisible()
  await expect(saveButton(page)).toBeDisabled()
  resolve()
  await expect(saveButton(page)).toBeEnabled()
  await expect(page.getByText('You have unsaved changes.')).toBeVisible()
  await expect(page.getByText(/^Saved\./)).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('button', { name: '90 days' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
})

test('after a failed save of a time limit, the focus is back on Save', async ({
  page,
}) => {
  await openTimeLimit(page, 'Failed Save')
  const save = saveButton(page)
  const warning = page.getByRole('alertdialog')
  const wrong = page.getByRole('status').getByText(/went wrong/)
  const requests = '**/_serverFn/**'
  const failSaves = (until?: Promise<void>) =>
    page.route(requests, async (route) => {
      if (route.request().method() === 'GET') return route.fallback()
      await until
      await route.fulfill({ status: 500 })
    })
  await failSaves()
  await save.focus()
  await page.keyboard.press('Enter')
  await expect(wrong).toBeVisible()
  await expect(save).toBeFocused()

  // Through the question, with an answer at once and one after it has closed.
  await choose(page, '1')
  await expect(save).toBeEnabled()
  const { promise, resolve } = Promise.withResolvers<void>()
  for (const until of [undefined, promise]) {
    await page.unroute(requests)
    await failSaves(until)
    await save.focus()
    await page.keyboard.press('Enter')
    await expect(warning).toBeVisible()
    await warning
      .getByRole('button', { name: 'Save and delete tonight' })
      .focus()
    await page.keyboard.press('Enter')
    await expect(warning).toHaveCount(0)
    if (until) {
      await expect(save).toBeDisabled()
      resolve()
    }
    await expect(wrong).toBeVisible()
    await expect(save).toBeFocused()
  }

  await page.keyboard.press('Enter')
  await warning.getByRole('button', { name: 'Go back' }).click()
  await expect(warning).toHaveCount(0)
  await expect(save).toBeFocused()
})

test('a time limit cannot be saved when the count fails', async ({ page }) => {
  test.slow()
  await openTimeLimit(page, 'Failed Count')
  const again = page.getByRole('button', { name: 'Try again' })
  const fail = () => onCount(page, (route) => route.abort())
  await fail()
  await choose(page, '1')
  // After a few more attempts.
  await expect(notCounted(page)).toBeVisible({ timeout: 15_000 })
  await expect(nobody(page)).toHaveCount(0)
  await expect(saveButton(page)).toBeDisabled()

  // It was counted before, but that number is old.
  await page.getByRole('button', { name: '90 days' }).click()
  await expect(counting(page)).toBeVisible()
  await expect(saveButton(page)).toBeDisabled()
  await expect(notCounted(page)).toBeVisible({ timeout: 15_000 })
  await expect(nobody(page)).toHaveCount(0)
  await expect(saveButton(page)).toBeDisabled()

  await page.getByRole('button', { name: 'Discard' }).click()
  const keep = page.getByLabel('Keep them until I delete them')
  await expect(keep).toBeChecked()
  await page.reload()
  await expect(keep).toBeChecked()

  await page.unroute('**/_serverFn/**')
  await page.getByLabel('Delete them automatically').check()
  await page.getByRole('button', { name: '90 days' }).click()
  await saveButton(page).click()
  await expect(page.getByText('Saved. Automatic deletion is on.')).toBeVisible()
  await fail()
  // Nothing is changed yet, so there is nothing to save.
  await page.reload()
  await expect(
    page.getByText('Could not count who would be deleted tonight.', {
      exact: true,
    }),
  ).toBeVisible({ timeout: 15_000 })
  await choose(page, '1')
  await expect(notCounted(page)).toBeVisible({ timeout: 15_000 })
  await page.unroute('**/_serverFn/**')
  await again.click()
  await expect(again).toHaveCount(0)
  await saveButton(page).click()
  const warning = page.getByRole('alertdialog')
  await expect(warning).toContainText('Delete 1 candidate tonight?')
  await warning.getByRole('button', { name: 'Go back' }).click()

  // Keeping everyone needs no count.
  await fail()
  await choose(page, '2')
  await expect(notCounted(page)).toBeVisible({ timeout: 15_000 })
  await keep.check()
  await expect(saveButton(page)).toBeEnabled()
  // The page loads its settings again after saving.
  await page.unroute('**/_serverFn/**')
  await saveButton(page).click()
  await expect(
    page.getByText('Saved. Nobody will be deleted automatically.'),
  ).toBeVisible()
})

test('an owner deletes the organization after typing its name, an admin cannot', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Closing Time')
  const admin = await addTeammate(page, browser, 'Andy Admin')
  await page.goto('/settings/team')
  await page.getByLabel('Role of Andy Admin').click()
  await page.getByRole('option', { name: 'Admin' }).click()
  await expect(page.getByText('Andy Admin is now Admin')).toBeVisible()
  await page.goto('/settings/organization')
  await page.getByRole('button', { name: 'Delete organization' }).click()
  const name = page.getByLabel('Type "Closing Time" to confirm')
  const button = page.getByRole('button', { name: 'Delete for good' })
  await name.fill('Closing')
  await expect(button).toBeDisabled()
  await name.fill('closing time')

  // The owner's request, stopped on its way and sent by the admin instead.
  await page.route('**/_serverFn/**', (route) => route.abort(), { times: 1 })
  const stopped = page.waitForRequest(
    (request) =>
      request.url().includes('/_serverFn/') && request.method() === 'POST',
  )
  await button.click()
  const original = await stopped
  const { cookie: _, 'x-page-person': __, ...headers } = original.headers()
  const attempt = await admin.request.post(original.url(), {
    data: original.postDataBuffer() ?? undefined,
    headers: { ...headers, 'sec-fetch-site': 'same-origin' },
  })
  expect(attempt.status()).toBe(403)
  expect(await attempt.text()).toContain('Only owners can do this.')
  await admin.goto('/settings/organization')
  await expect(
    admin.getByRole('heading', { name: 'Company details' }),
  ).toBeVisible()
  await expect(
    admin.getByRole('heading', { name: 'Delete organization' }),
  ).toHaveCount(0)
  await expect(admin.getByRole('link', { name: 'Audit log' })).toHaveCount(0)
  await admin.goto('/settings/audit')
  await expect(admin.getByText('You can’t open this page')).toBeVisible()

  await button.click()
  await expect(page).toHaveURL(/\/create-organization$/)
  expect((await page.request.get('/jobs/closing-time')).status()).toBe(404)
})
