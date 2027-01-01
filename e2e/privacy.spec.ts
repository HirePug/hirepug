import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import type { Locator, Page, Route } from '@playwright/test'
import {
  addCandidate,
  addTeammate,
  createDraft,
  expect,
  holdScripts,
  keepFor,
  personId,
  queryDatabase,
  shareJobs,
  signUpWithCompany,
  test,
  withoutConsent,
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
  const other = withoutConsent(page).getByRole('button', { name: 'Other' })
  const days = withoutConsent(page).getByRole('textbox')
  const save = page.getByRole('button', { name: 'Save changes' })
  for (const text of [
    'The days start at the last contact with a person: when their last application was closed, or when you last emailed them or they emailed you. Adding them to the talent pool or restoring them starts the days again.',
    "Every night, once a person's period has passed.",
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
    'They have no active application, and their last contact was longer ago than the period for them. They move to Recently deleted, where you can restore them for 30 days. After that their details and files are deleted for good.',
  )
  await warning.getByRole('button', { name: 'Go back' }).click()
  await page.reload()
  await expect(page.getByLabel('Keep them until I delete them')).toBeChecked()

  await automatic.check()
  await without(page, '90 days').click()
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
  await without(page, '90 days').click()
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

const without = (page: Page, name: string) =>
  withoutConsent(page).getByRole('button', { name })

/** Handles only the counting, which is all this page loads by itself. */
const onCount = (page: Page, handle: (route: Route) => unknown) =>
  page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'GET' ? handle(route) : route.continue(),
  )

test('the two periods are saved together, and counted for who they are for', async ({
  page,
}) => {
  await openTimeLimit(page, 'Two Periods')
  const withConsent = page.getByRole('group', { name: 'With consent' })
  const chosen = (period: Locator) =>
    period.getByRole('button', { pressed: true })
  await expect(chosen(withConsent)).toHaveText('1 year')
  await expect(page.getByText(/^Someone rejected today/).first()).toHaveText(
    /^Someone rejected today would be deleted on \d+ \w+ \d{4} with consent, and on \d+ \w+ \d{4} without, unless there is contact again\. Nobody would be deleted tonight\. Nobody in the next 30 days, including tonight\.$/,
  )
  await keepFor(page, '20')
  const soon = page.getByText(
    /Nobody would be deleted tonight\. 1 candidate in the next 30 days, including tonight\.$/,
  )
  await expect(soon).toBeVisible()

  // Rita gets the other period once she agrees.
  await queryDatabase(
    'open',
    `update candidate set retention_consent_at = now() from organization
     where organization.id = organization_id and name = $1`,
    ['Two Periods'],
  )
  await without(page, '90 days').click()
  await expect(nobody(page)).toBeVisible()
  await expect(soon).toHaveCount(0)
  await withConsent.getByRole('button', { name: 'Other' }).click()
  await expect(saveButton(page)).toBeDisabled()
  await expect(
    page.getByText('Enter how many days to keep them.'),
  ).toBeVisible()
  await withConsent.getByRole('textbox').fill('20')
  await expect(soon).toBeVisible()
  await saveButton(page).click()
  await expect(page.getByText('Saved. Automatic deletion is on.')).toBeVisible()
  await page.reload()
  await expect(withConsent.getByRole('textbox')).toHaveValue('20')
  await expect(chosen(withoutConsent(page))).toHaveText('90 days')

  await page.goto('/settings/audit')
  await expect(page.getByRole('row').nth(1)).toContainText(
    'Changed the time limits for candidates from no limit to 20 days with consent and 90 days without',
  )
})

test('the box to be kept for longer is saved on its own, by owners and admins', async ({
  page,
  browser,
}) => {
  await openTimeLimit(page, 'Kept Longer')
  const member = await addTeammate(page, browser, 'Mia Member')
  await page.goto('/settings/privacy', { waitUntil: 'networkidle' })
  const usual = 'Keep my details for future openings'
  const text = page.getByLabel('Text next to the box')
  const must = page.getByRole('checkbox', {
    name: 'Applicants must tick it to apply',
  })
  const save = page.getByRole('button', { name: 'Save checkbox' })
  const saved = page.getByText('Saved.', { exact: true })
  await expect(text).toHaveValue(usual)
  await expect(must).not.toBeChecked()

  // The owner's request, stopped on its way and sent by the member instead.
  await text.fill('  Keep me\non your list ')
  await page.route('**/_serverFn/**', (route) => route.abort(), { times: 1 })
  const stopped = page.waitForRequest(
    (request) =>
      request.url().includes('/_serverFn/') && request.method() === 'POST',
  )
  await save.click()
  const original = await stopped
  const { cookie: _, 'x-page-person': __, ...headers } = original.headers()
  const attempt = await member.request.post(original.url(), {
    data: original.postDataBuffer() ?? undefined,
    headers: { ...headers, 'sec-fetch-site': 'same-origin' },
  })
  expect(attempt.status()).toBe(403)
  await expect(page.getByText('HirePug could not be reached.')).toBeVisible()
  await expect(text).toHaveValue('  Keep me\non your list ')

  // Nobody is asked, also with a period above that was not saved.
  await page.getByLabel('Delete them automatically').check()
  await keepFor(page, '1')
  await expect(
    page.getByText(/1 candidate would be deleted tonight/),
  ).toBeVisible()
  await must.check()
  await save.click()
  await expect(saved).toBeVisible()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await expect(text).toHaveValue('Keep me on your list')
  await expect(withoutConsent(page).getByRole('textbox')).toHaveValue('1')
  await page.reload({ waitUntil: 'networkidle' })
  await expect(page.getByLabel('Keep them until I delete them')).toBeChecked()
  await expect(text).toHaveValue('Keep me on your list')
  await expect(must).toBeChecked()

  await text.fill('a'.repeat(301))
  await expect(page.getByText('Use at most 300 characters.')).toBeVisible()
  await expect(save).toBeDisabled()
  await text.fill('a'.repeat(300))
  await save.click()
  await expect(saved).toBeVisible()
  await page.setViewportSize({ width: 375, height: 667 })
  await page.getByLabel('Delete them automatically').check()
  await keepFor(page, '3650')
  await expect(nobody(page)).toBeVisible()
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true)

  await text.fill(' ')
  await save.click()
  await expect(saved).toBeVisible()
  await expect(text).toHaveValue(usual)
  // Emptied again, there is nothing to save.
  await text.fill('')
  await text.blur()
  await expect(text).toHaveValue(usual)
  await expect(save).toBeDisabled()

  // Changed before the page is ready.
  await must.uncheck()
  await save.click()
  await expect(saved).toBeVisible()
  const release = await holdScripts(page)
  await page.goto('/settings/privacy', { waitUntil: 'commit' })
  await text.fill('Typed early')
  await must.check()
  await release()
  await expect(save).toBeEnabled()
  await expect(text).toHaveValue('Typed early')
  await expect(must).toBeChecked()
  await save.click()
  await expect(saved).toBeVisible()
  await page.reload()
  await expect(text).toHaveValue('Typed early')
  await expect(must).toBeChecked()
})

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
  await keepFor(page, '1')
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
  await without(page, '1 year').click()
  await expect(nobody(page)).toBeVisible()
  await expect(saveButton(page)).toBeDisabled()
  resolve()
  await expect(saveButton(page)).toBeEnabled()
  await expect(page.getByText('You have unsaved changes.')).toBeVisible()
  await expect(page.getByText(/^Saved\./)).toHaveCount(0)
  await page.reload()
  await expect(without(page, '90 days')).toHaveAttribute('aria-pressed', 'true')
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
  await keepFor(page, '1')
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
  await keepFor(page, '1')
  // After a few more attempts.
  await expect(notCounted(page)).toBeVisible({ timeout: 15_000 })
  await expect(nobody(page)).toHaveCount(0)
  await expect(saveButton(page)).toBeDisabled()

  // It was counted before, but that number is old.
  await without(page, '90 days').click()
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
  await without(page, '90 days').click()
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
  await keepFor(page, '1')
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
  await keepFor(page, '2')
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

test('a quick "Show older" in the audit log gives the focus back to the filter', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Hasty Filters')
  // Sixty entries of nobody, and sixty older ones of the owner.
  await queryDatabase(
    'open',
    `insert into audit_log (organization_id, type, actor_id, data, created_at)
     select organization.id, entry.type, member.user_id, '{"kind":"candidates"}',
       now() - entry.age * interval '1 minute'
     from organization
     cross join (
       select 'sign_in_failed' as type, generate_series(1, 60) as age
       union all select 'csv_exported', generate_series(61, 120)
     ) as entry
     left join member on member.organization_id = organization.id
       and entry.type = 'csv_exported'
     where organization.name = $1`,
    ['Hasty Filters'],
  )
  const rows = page.getByRole('row')
  const older = page.getByRole('button', { name: 'Show older' })
  const type = (name: string) =>
    page
      .getByRole('group', { name: 'Show' })
      .getByRole('button', { name, exact: true })
  const person = page.getByLabel('Person')
  const scrolled = () => page.evaluate(() => window.scrollY)

  /** Presses "Show older" of the list of everything after a choice, and lets
   * the chosen list come after that. */
  const hurry = async (choose: () => Promise<unknown>) => {
    await page.goto('/settings/audit', { waitUntil: 'networkidle' })
    await expect(rows).toHaveCount(51)
    const held = Promise.withResolvers<void>()
    await page.route('**/_serverFn/**', async (route) => {
      const response = await route.fetch()
      if ((await response.text()).includes('"people"')) await held.promise
      await route.fulfill({ response })
    })
    await choose()
    await older.focus()
    await page.keyboard.press('Enter')
    await expect(older).toBeFocused()
    await expect(rows.nth(1)).toContainText('Unknown person')
    const before = await scrolled()
    expect(before).toBeGreaterThan(0)
    held.resolve()
    await expect(older).toHaveCount(0)
    return before
  }

  let before = await hurry(() => type('Exports').press('Enter'))
  await expect(rows).toHaveCount(61)
  await expect(type('Exports')).toBeFocused()
  expect(await scrolled()).toBe(before)

  before = await hurry(() => person.selectOption('Olga Owner'))
  await expect(rows.nth(60)).toBeVisible()
  await expect(person).toBeFocused()
  expect(await scrolled()).toBe(before)

  await hurry(() => type('Role changes').press('Enter'))
  await expect(page.getByText('Nothing matches')).toBeVisible()
  await expect(type('Role changes')).toBeFocused()
  await page.unrouteAll({ behavior: 'wait' })

  // On a list that has come, also after a press on the type that is on.
  await page.goto('/settings/audit', { waitUntil: 'networkidle' })
  await type('Exports').press('Enter')
  await expect(rows.nth(1)).toContainText('Olga Owner')
  await type('Exports').press('Enter')
  await older.press('Enter')
  await expect(older).toHaveCount(0)
  await expect(rows.nth(51)).toBeFocused()
})
