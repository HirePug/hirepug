import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import type { Browser, Locator, Page, Route } from '@playwright/test'
import {
  addCandidate,
  addTeammate,
  comeBack,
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
    page.getByText('Without consent: enter a number of days from 1 to 3,650.'),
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
    page.getByText('Enter how many days to keep people with consent.'),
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

const withConsent = (page: Page) =>
  page.getByRole('group', { name: 'With consent', exact: true })
const chosen = (period: Locator) =>
  period.getByRole('button', { pressed: true })
const automatic = (page: Page) => page.getByLabel('Delete them automatically')
const newer = (page: Page) => page.getByText(/^Someone else changed this\./)

/** Two people who both have the settings of a new company open, with 1 year and 90
 * days saved. Rita was rejected today. */
async function openTwice(page: Page, browser: Browser, company: string) {
  await openTimeLimit(page, company)
  await saveButton(page).click()
  await expect(page.getByText('Saved. Automatic deletion is on.')).toBeVisible()
  const teammate = await addTeammate(page, browser, 'Andy Admin')
  await queryDatabase(
    'open',
    `update member set role = 'admin' from organization
     where organization.id = organization_id and name = $1 and role = 'member'`,
    [company],
  )
  for (const person of [page, teammate]) {
    await person.goto('/settings/privacy', { waitUntil: 'networkidle' })
    await expect(chosen(withoutConsent(person))).toHaveText('90 days')
  }
  return teammate
}

/** Whether these are the settings of this page. */
const areSettings = (answer: string) => answer.includes('"periods"')

/** Comes back to the page until `isDone`: it does not load its settings again within
 * a second of the last time. */
const comeBackUntil = (page: Page, isDone: () => boolean) =>
  expect
    .poll(async () => {
      await comeBack(page)
      return isDone()
    })
    .toBe(true)

/** Comes back to the page, and waits for the settings that it loads then. */
async function loadAgain(page: Page) {
  let loaded = false
  const answer = page
    .waitForResponse(
      async (response) =>
        response.request().method() === 'GET' &&
        response.url().includes('/_serverFn/') &&
        areSettings(await response.text()),
    )
    .then(() => (loaded = true))
  await comeBackUntil(page, () => loaded)
  await answer
}

/** Presses Save, and waits until it is saved. */
async function saveNow(page: Page) {
  await saveButton(page).click()
  await expect(page.getByText(/^Saved\. /)).toBeVisible()
}

/** What is saved, and how many times it was changed. */
async function savedFor(company: string) {
  const [row] = await queryDatabase<{ saved: string; changes: string }>(
    'open',
    `select concat_ws(' ', retention_days_with_consent, retention_days_without_consent) as saved,
       (select count(*) from audit_log
        where organization_id = organization.id and type = 'retention_changed') as changes
     from organization where name = $1`,
    [company],
  )
  return [row!.saved, Number(row!.changes)]
}

test('the time limits that nobody touched follow those that a teammate saved', async ({
  page,
  browser,
}) => {
  test.slow()
  const company = 'Followed Limits'
  const teammate = await openTwice(page, browser, company)
  await saveNowWith(teammate, '2 years', '6 months')

  // Nothing was changed here, so there is nothing to tell.
  await loadAgain(page)
  await expect(chosen(withConsent(page))).toHaveText('2 years')
  await expect(chosen(withoutConsent(page))).toHaveText('6 months')
  await expect(nobody(page)).toBeVisible()
  await expect(saveButton(page)).toBeDisabled()
  await expect(newer(page)).toHaveCount(0)
  await expect(page.getByText('You have unsaved changes.')).toHaveCount(0)

  // Changed, and put back: the same. Also after the other save on this page.
  await without(page, '90 days').click()
  await without(page, '6 months').click()
  await saveNowWith(teammate, '90 days', '1 year')
  await page.getByLabel('Text next to the box').fill('Keep me')
  await page.getByRole('button', { name: 'Save checkbox' }).click()
  await expect(chosen(withConsent(page))).toHaveText('90 days')
  await expect(chosen(withoutConsent(page))).toHaveText('1 year')
  await expect(saveButton(page)).toBeDisabled()
  await expect(newer(page)).toHaveCount(0)

  // Only the period without consent is changed here.
  await keepFor(page, '100')
  await saveNowWith(teammate, '6 months', '2 years')
  await loadAgain(page)
  await expect(newer(page)).toHaveText(
    'Someone else changed this. Saved now: 6 months with consent and 2 years without. Check your choice before you save.',
  )
  await expect(chosen(withConsent(page))).toHaveText('6 months')
  await expect(withoutConsent(page).getByRole('textbox')).toHaveValue('100')
  await saveNow(page)
  expect(await savedFor(company)).toEqual(['180 100', 5])

  // "Saved" goes once a teammate has saved something else.
  await loadAgain(teammate)
  await expect(withoutConsent(teammate).getByRole('textbox')).toHaveValue('100')
  await saveNowWith(teammate, '2 years', '90 days')
  await loadAgain(page)
  await expect(chosen(withoutConsent(page))).toHaveText('90 days')
  await expect(page.getByText(/^Saved\. /)).toHaveCount(0)

  // Turned off, while a period is changed here.
  await without(page, '1 year').click()
  await teammate.getByLabel('Keep them until I delete them').check()
  await saveNow(teammate)
  await loadAgain(page)
  await expect(newer(page)).toHaveText(
    'Someone else changed this. Saved now: nobody is deleted automatically. Check your choice before you save.',
  )
  await expect(automatic(page)).toBeChecked()
  await expect(chosen(withConsent(page))).toHaveText('2 years')
  await expect(chosen(withoutConsent(page))).toHaveText('1 year')
  await page.setViewportSize({ width: 375, height: 667 })
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true)
  // The next change is made with the note read.
  await without(page, '6 months').click()
  await expect(newer(page)).toHaveCount(0)
  await expect(page.getByText('You have unsaved changes.')).toBeVisible()
  await page.getByRole('button', { name: 'Discard' }).click()
  await expect(page.getByLabel('Keep them until I delete them')).toBeChecked()
  await expect(saveButton(page)).toBeDisabled()
  expect(await savedFor(company)).toEqual(['', 7])
})

/** Chooses both periods and saves them. */
async function saveNowWith(page: Page, agreed: string, others: string) {
  await withConsent(page).getByRole('button', { name: agreed }).click()
  await without(page, others).click()
  await saveNow(page)
}

test('a save does not undo time limits that a teammate saved in the meantime', async ({
  page,
  browser,
}) => {
  const company = 'Crossed Limits'
  const teammate = await openTwice(page, browser, company)
  const note = newer(page)
  await without(page, '1 year').click()
  await saveNowWith(teammate, '2 years', '6 months')
  await expect(nobody(page)).toBeVisible()
  await saveButton(page).focus()
  await page.keyboard.press('Enter')
  await expect(note).toHaveText(
    'Someone else changed this. Saved now: 2 years with consent and 6 months without. Check your choice before you save.',
  )
  expect(await savedFor(company)).toEqual(['730 180', 2])
  await expect(chosen(withConsent(page))).toHaveText('2 years')
  await expect(chosen(withoutConsent(page))).toHaveText('1 year')
  // On Save, or near it while that is off.
  await expect(page.locator(':focus')).toHaveCount(1)
  await saveNow(page)
  await expect(note).toHaveCount(0)
  expect(await savedFor(company)).toEqual(['730 365', 3])

  // The teammate has the old ones now, and chose what is saved already.
  await without(teammate, '1 year').click()
  await expect(nobody(teammate)).toBeVisible()
  await saveNow(teammate)
  await expect(newer(teammate)).toHaveCount(0)
  expect(await savedFor(company)).toEqual(['730 365', 3])
})

test('the question before a deletion closes when a teammate saves other time limits', async ({
  page,
  browser,
}) => {
  const company = 'Asked Limits'
  const teammate = await openTwice(page, browser, company)
  await page.setViewportSize({ width: 375, height: 667 })
  await keepFor(page, '1')
  await expect(saveButton(page)).toBeEnabled()
  await saveButton(page).focus()
  // At the edge of the window, so that there is no room yet for a note below it.
  await saveButton(page).evaluate((save) => save.scrollIntoView(false))
  await page.keyboard.press('Enter')
  const question = page.getByRole('alertdialog')
  await expect(question).toContainText('Delete 1 candidate tonight?')
  await saveNowWith(teammate, '2 years', '6 months')
  await loadAgain(page)
  await expect(question).toHaveCount(0)
  await expect(newer(page)).toHaveText(
    /Saved now: 2 years with consent and 6 months without\./,
  )
  await expect(newer(page)).toBeInViewport({ ratio: 1 })
  await expect(page.locator(':focus')).toHaveCount(1)
  expect(await savedFor(company)).toEqual(['730 180', 2])

  // Asked again, and answered before this page knows of the next ones.
  await saveButton(page).click()
  await expect(question).toContainText('Delete 1 candidate tonight?')
  await saveNowWith(teammate, '90 days', '1 year')
  const confirm = question.getByRole('button', {
    name: 'Save and delete tonight',
  })
  await confirm.click()
  await expect(newer(page)).toHaveText(
    /Saved now: 90 days with consent and 1 year without\./,
  )
  await expect(question).toHaveCount(0)
  await expect(withoutConsent(page).getByRole('textbox')).toHaveValue('1')
  expect(await savedFor(company)).toEqual(['90 365', 3])
  await saveButton(page).click()
  await confirm.click()
  await expect(page.getByText('Saved. Automatic deletion is on.')).toBeVisible()
  expect(await savedFor(company)).toEqual(['90 1', 4])
})

test('settings that load during a save of a time limit do not look like a teammate', async ({
  page,
}) => {
  await openTimeLimit(page, 'Overlapping Limits')
  /** Holds the next answer that `isIt` says yes to. */
  const hold = async (isIt: (route: Route, answer: string) => boolean) => {
    const released = Promise.withResolvers<void>()
    let held = false
    await page.route('**/_serverFn/**', async (route) => {
      if (held) return route.fallback()
      const response = await route.fetch()
      if (isIt(route, await response.text())) {
        held = true
        await released.promise
      }
      await route.fulfill({ response })
    })
    return { hasArrived: () => held, release: released.resolve }
  }
  const isSave = (route: Route) => route.request().method() === 'POST'
  const saved = page.getByText('Saved. Automatic deletion is on.')

  // They are read after the save, and arrive before its answer.
  const save = await hold(isSave)
  await saveButton(page).click()
  await expect.poll(save.hasArrived).toBe(true)
  await loadAgain(page)
  await without(page, '1 year').click()
  save.release()
  await expect(saveButton(page)).toBeEnabled()
  await expect(page.getByText('You have unsaved changes.')).toBeVisible()
  await expect(newer(page)).toHaveCount(0)
  await expect(chosen(withoutConsent(page))).toHaveText('1 year')

  // They are read before the save, and arrive after its answer.
  await page.unroute('**/_serverFn/**')
  const settings = await hold(
    (route, answer) => !isSave(route) && areSettings(answer),
  )
  await comeBackUntil(page, settings.hasArrived)
  await saveButton(page).click()
  await expect(saved).toBeVisible()
  const late = page.waitForEvent('requestfinished', (request) =>
    request.url().includes('/_serverFn/'),
  )
  settings.release()
  await late
  await expect(saved).toBeVisible()
  await expect(newer(page)).toHaveCount(0)
  await expect(chosen(withoutConsent(page))).toHaveText('1 year')
  await expect(saveButton(page)).toBeDisabled()
})

/** Holds the next save of the periods, before the server has it and again before
 * its answer arrives. */
async function holdPeriods(page: Page) {
  const toServer = Promise.withResolvers<'save' | 'abort' | 'fail'>()
  const toPage = Promise.withResolvers<'answer' | 'lose'>()
  const stored = Promise.withResolvers<void>()
  let caught = false
  await page.route('**/_serverFn/**', async (route) => {
    if (caught || !route.request().postData()?.includes('periods'))
      return route.fallback()
    caught = true
    const how = await toServer.promise
    if (how === 'abort') return route.abort()
    if (how === 'fail') return route.fulfill({ status: 500 })
    const response = await route.fetch()
    stored.resolve()
    if ((await toPage.promise) === 'lose') return route.abort()
    await route.fulfill({ response })
  })
  return {
    /** The server has saved or refused it, and the page does not know yet. */
    store: () => {
      toServer.resolve('save')
      return stored.promise
    },
    answer: () => {
      toServer.resolve('save')
      toPage.resolve('answer')
    },
    lose: () => {
      toServer.resolve('save')
      toPage.resolve('lose')
    },
    fail: (how: 'abort' | 'fail') => toServer.resolve(how),
  }
}

const unreachable = (page: Page) =>
  page.getByRole('status').getByText(/^HirePug could not be reached/)

/** Chooses a period without consent, and presses Save without getting an answer:
 * the server did not get it (`abort`), or the answer is lost (`lose`). */
async function failSave(page: Page, name: string, how: 'abort' | 'lose') {
  await without(page, name).click()
  const save = await holdPeriods(page)
  await saveButton(page).click()
  if (how === 'lose') save.lose()
  else save.fail(how)
  await expect(unreachable(page)).toBeVisible()
}

/** Goes to another page or back without a reload, which would forget the save. */
async function goTo(page: Page, name: 'Team' | 'Privacy') {
  await page
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('link', { name, exact: true })
    .click()
  await expect(page).toHaveTitle(new RegExp(`^${name} `))
  if (name === 'Privacy') await expect(automatic(page)).toBeVisible()
}

/** Whether a reload would ask, found out in the way the menu does. */
const asks = (page: Page) =>
  page.evaluate(
    () =>
      !window.dispatchEvent(new Event('beforeunload', { cancelable: true })),
  )

/** Messages, without one that fades out. */
const messages = (page: Page) =>
  page.locator('[data-sonner-toast][data-removed=false]')
/** The form whose save still waits for its answer. */
const saving = (page: Page) => page.locator('[data-saving]')
const unsaved = (page: Page) => page.getByText('You have unsaved changes.')
const turnedOn = (page: Page) =>
  page.getByText('Saved. Automatic deletion is on.', { exact: true })

test('someone who left during a save of a time limit reads that it was not saved', async ({
  page,
  browser,
}) => {
  test.slow()
  const company = 'Left Limits'
  const teammate = await openTwice(page, browser, company)
  const message = messages(page)
  const refused =
    'How long to keep candidates was not saved, because someone else changed it. Saved now: 2 years with consent and 6 months without. Check it in Settings, Privacy.'

  await without(page, '1 year').click()
  let save = await holdPeriods(page)
  await saveButton(page).click()
  await expect.poll(() => asks(page)).toBe(true)
  await goTo(page, 'Team')
  expect(await asks(page)).toBe(true)
  await saveNowWith(teammate, '2 years', '6 months')
  save.answer()
  await expect(message).toHaveText(refused)
  await expect.poll(() => asks(page)).toBe(false)
  // Longer than a message that goes away by itself.
  await page.waitForTimeout(4500)
  await expect(message).toHaveText(refused)
  await message.getByRole('button', { name: /close/i }).click()
  await expect(message).toHaveCount(0)

  // Back on the page before the answer.
  await goTo(page, 'Privacy')
  await expect(chosen(withConsent(page))).toHaveText('2 years')
  await without(page, '1 year').click()
  save = await holdPeriods(page)
  await saveButton(page).click()
  await goTo(page, 'Team')
  await goTo(page, 'Privacy')
  await saveNowWith(teammate, '90 days', '2 years')
  save.answer()
  await expect(message).toHaveText(
    /was not saved, because someone else changed it\. Saved now: 90 days with consent and 2 years without\./,
  )
  await expect(chosen(withoutConsent(page))).toHaveText('2 years')
  await without(page, '1 year').click()
  await saveNow(page)
  await expect(message).toHaveCount(0)
  expect(await savedFor(company)).toEqual(['90 365', 4])

  for (const [how, text] of [
    [
      'abort',
      'may not have been saved. HirePug could not be reached. Check your connection and try again.',
    ],
    ['fail', 'was not saved. Something went wrong. Please try again.'],
  ] as const) {
    await without(page, '6 months').click()
    save = await holdPeriods(page)
    await saveButton(page).click()
    await goTo(page, 'Team')
    save.fail(how)
    await expect(message).toHaveText(
      `How long to keep candidates ${text} Check it in Settings, Privacy.`,
    )
    await expect.poll(() => asks(page)).toBe(false)
    await goTo(page, 'Privacy')
    await expect(chosen(withoutConsent(page))).toHaveText('1 year')
  }

  // One that works takes the last message away, and says nothing.
  await without(page, '6 months').click()
  save = await holdPeriods(page)
  await saveButton(page).click()
  await expect(message).toHaveCount(0)
  await goTo(page, 'Team')
  save.answer()
  await expect.poll(() => asks(page)).toBe(false)
  await goTo(page, 'Privacy')
  await expect(chosen(withoutConsent(page))).toHaveText('6 months')
  await expect(message).toHaveCount(0)
  await expect(newer(page)).toHaveCount(0)
  expect(await savedFor(company)).toEqual(['90 180', 5])
})

test('a refused or failed save of a time limit is in view after a tap', async ({
  page,
  browser,
}) => {
  const teammate = await openTwice(page, browser, 'Tapped Limits')
  await page.setViewportSize({ width: 375, height: 667 })
  /** As on an iPhone, where a tap does not give a button the focus. */
  const tap = async () => {
    await expect(saveButton(page)).toBeEnabled()
    await saveButton(page).evaluate((save) => {
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur()
      save.scrollIntoView(false)
    })
    await saveButton(page).dispatchEvent('click')
  }
  await without(page, '1 year').click()
  await expect(nobody(page)).toBeVisible()
  let save = await holdPeriods(page)
  await tap()
  const wrong = page.getByRole('status').getByText(/went wrong/)
  save.fail('fail')
  await expect(wrong).toBeInViewport({ ratio: 1 })
  await expect(saveButton(page)).toBeInViewport({ ratio: 1 })
  await expect(page.locator(':focus')).toHaveCount(0)

  await saveNowWith(teammate, '2 years', '6 months')
  save = await holdPeriods(page)
  await tap()
  save.answer()
  await expect(newer(page)).toBeInViewport({ ratio: 1 })
  await expect(saveButton(page)).toBeInViewport({ ratio: 1 })
  await expect(messages(page)).toHaveCount(0)

  // One that works leaves the page where it is.
  save = await holdPeriods(page)
  await tap()
  const place = await page.evaluate(() => window.scrollY)
  save.answer()
  await expect(turnedOn(page)).toBeAttached()
  expect(await page.evaluate(() => window.scrollY)).toBe(place)
})

test("a person's own save of a time limit is not someone else's after they left and came back", async ({
  page,
  browser,
}) => {
  test.slow()
  const company = 'Own Limits'
  await openTwice(page, browser, company)
  await without(page, '1 year').click()
  let save = await holdPeriods(page)
  await saveButton(page).click()
  await goTo(page, 'Team')
  await goTo(page, 'Privacy')
  await expect(chosen(withoutConsent(page))).toHaveText('90 days')
  await withConsent(page).getByRole('button', { name: '2 years' }).click()
  save.answer()
  // What was not changed follows the save.
  await expect(chosen(withoutConsent(page))).toHaveText('1 year')
  await expect(chosen(withConsent(page))).toHaveText('2 years')
  await expect(unsaved(page)).toBeVisible()
  await expect(newer(page)).toHaveCount(0)
  await saveNow(page)
  expect(await savedFor(company)).toEqual(['730 365', 3])

  // The next choice is sent before the page knows that the first was saved.
  await without(page, '90 days').click()
  save = await holdPeriods(page)
  await saveButton(page).click()
  await goTo(page, 'Team')
  await goTo(page, 'Privacy')
  await expect(chosen(withoutConsent(page))).toHaveText('1 year')
  await without(page, '6 months').click()
  await save.store()
  expect(await savedFor(company)).toEqual(['730 90', 4])
  await saveNow(page)
  await expect(newer(page)).toHaveCount(0)
  expect(await savedFor(company)).toEqual(['730 180', 5])
  // The first answer, which comes last, changes nothing.
  expect(await asks(page)).toBe(true)
  save.answer()
  await expect.poll(() => asks(page)).toBe(false)
  await loadAgain(page)
  await expect(chosen(withoutConsent(page))).toHaveText('6 months')
  await expect(turnedOn(page)).toBeVisible()
  await expect(newer(page)).toHaveCount(0)
  await expect(messages(page)).toHaveCount(0)

  // It changes what an open question is about, so that closes.
  await withConsent(page).getByRole('button', { name: '1 year' }).click()
  save = await holdPeriods(page)
  await saveButton(page).click()
  await goTo(page, 'Team')
  await goTo(page, 'Privacy')
  await keepFor(page, '1')
  await saveButton(page).click()
  const question = page.getByRole('alertdialog')
  await expect(question).toContainText('Delete 1 candidate tonight?')
  save.answer()
  await expect(question).toHaveCount(0)
  await expect(chosen(withConsent(page))).toHaveText('1 year')
  await expect(unsaved(page)).toBeInViewport({ ratio: 1 })
  await expect(page.locator(':focus')).toHaveCount(1)
  await expect(newer(page)).toHaveCount(0)
  expect(await savedFor(company)).toEqual(['365 180', 6])
})

test('a save of a time limit whose answer is lost is still their own', async ({
  page,
  browser,
}) => {
  test.slow()
  const company = 'Lost Limits'
  const teammate = await openTwice(page, browser, company)
  const loseSave = (name: string) => failSave(page, name, 'lose')
  await loseSave('1 year')
  await loadAgain(page)
  await expect(turnedOn(page)).toBeVisible()
  await expect(unreachable(page)).toHaveCount(0)
  await expect(newer(page)).toHaveCount(0)
  await expect(saveButton(page)).toBeDisabled()

  // The page learns that it was saved while it waits for the answer.
  await without(page, '90 days').click()
  const save = await holdPeriods(page)
  await saveButton(page).click()
  await save.store()
  await loadAgain(page)
  save.lose()
  await expect(turnedOn(page)).toBeVisible()
  await expect(unreachable(page)).toHaveCount(0)

  // Changed again before the page knows.
  await loseSave('6 months')
  await withConsent(page).getByRole('button', { name: '2 years' }).click()
  await loadAgain(page)
  await expect(unsaved(page)).toBeVisible()
  await expect(newer(page)).toHaveCount(0)
  await saveNow(page)
  expect(await savedFor(company)).toEqual(['730 180', 5])

  // The same, but saved before the page knows.
  await loseSave('90 days')
  await without(page, '1 year').click()
  await saveNow(page)
  expect(await savedFor(company)).toEqual(['730 365', 7])

  // A teammate saved something else since the answer was lost.
  await loseSave('90 days')
  await loadAgain(teammate)
  await expect(chosen(withoutConsent(teammate))).toHaveText('90 days')
  await saveNowWith(teammate, '90 days', '2 years')
  await saveButton(page).click()
  await expect(newer(page)).toHaveText(
    /Saved now: 90 days with consent and 2 years without\./,
  )
  expect(await savedFor(company)).toEqual(['90 730', 9])

  // And then what was refused here, which is not their own.
  await withConsent(page).getByRole('button', { name: '6 months' }).click()
  await saveNowWith(teammate, '2 years', '90 days')
  await loadAgain(page)
  await expect(newer(page)).toHaveText(
    /Saved now: 2 years with consent and 90 days without\./,
  )
  expect(await savedFor(company)).toEqual(['730 90', 10])
})

test('time limits that a teammate saved are not their own, also when they sent the same', async ({
  page,
  browser,
}) => {
  test.slow()
  const company = 'Repeated Limits'
  const teammate = await openTwice(page, browser, company)

  // Something newer is chosen before the page knows.
  await failSave(page, '1 year', 'abort')
  await saveNowWith(teammate, '1 year', '1 year')
  await withConsent(page).getByRole('button', { name: '2 years' }).click()
  await loadAgain(page)
  await expect(newer(page)).toHaveText(
    'Someone else changed this. Saved now: 1 year with consent and 1 year without. Check your choice before you save.',
  )
  await expect(chosen(withConsent(page))).toHaveText('2 years')
  await expect(chosen(withoutConsent(page))).toHaveText('1 year')
  expect(await savedFor(company)).toEqual(['365 365', 2])
  await saveNow(page)
  expect(await savedFor(company)).toEqual(['730 365', 3])

  // And sent before the page knows.
  await failSave(page, '90 days', 'abort')
  await loadAgain(teammate)
  await saveNowWith(teammate, '2 years', '90 days')
  await without(page, '6 months').click()
  await saveButton(page).click()
  await expect(newer(page)).toHaveText(
    /Saved now: 2 years with consent and 90 days without\./,
  )
  await expect(chosen(withoutConsent(page))).toHaveText('6 months')
  expect(await savedFor(company)).toEqual(['730 90', 4])
  await saveNow(page)
  expect(await savedFor(company)).toEqual(['730 180', 5])

  // With nothing newer there is nothing to tell.
  const isQuiet = async () => {
    await expect(unreachable(page)).toHaveCount(0)
    await expect(saveButton(page)).toBeDisabled()
    await expect(newer(page)).toHaveCount(0)
    await expect(unsaved(page)).toHaveCount(0)
    await expect(turnedOn(page)).toHaveCount(0)
  }
  await failSave(page, '1 year', 'abort')
  await loadAgain(teammate)
  await saveNowWith(teammate, '2 years', '1 year')
  await loadAgain(page)
  await isQuiet()

  // The same when the page knows before the save fails.
  await without(page, '90 days').click()
  const save = await holdPeriods(page)
  await saveButton(page).click()
  await saveNowWith(teammate, '2 years', '90 days')
  await loadAgain(page)
  save.fail('abort')
  await expect(saving(page)).toHaveCount(0)
  await isQuiet()
  await expect(chosen(withoutConsent(page))).toHaveText('90 days')
  expect(await savedFor(company)).toEqual(['730 90', 7])
})

test('a discarded choice of time limits does not come back when its save did arrive', async ({
  page,
  browser,
}) => {
  test.slow()
  const company = 'Discarded Limits'
  await openTwice(page, browser, company)
  const discard = page.getByRole('button', { name: 'Discard' })

  await failSave(page, '1 year', 'lose')
  await discard.click()
  await expect(chosen(withoutConsent(page))).toHaveText('90 days')
  await loadAgain(page)
  await expect(chosen(withoutConsent(page))).toHaveText('1 year')
  await expect(turnedOn(page)).toBeVisible()
  await expect(unsaved(page)).toHaveCount(0)
  await expect(saveButton(page)).toBeDisabled()
  expect(await savedFor(company)).toEqual(['365 365', 2])

  // What is changed after that stays a change.
  await failSave(page, '6 months', 'lose')
  await discard.click()
  await withConsent(page).getByRole('button', { name: '2 years' }).click()
  await loadAgain(page)
  await expect(chosen(withoutConsent(page))).toHaveText('6 months')
  await expect(chosen(withConsent(page))).toHaveText('2 years')
  await expect(unsaved(page)).toBeVisible()
  await expect(newer(page)).toHaveCount(0)
  await saveNow(page)
  expect(await savedFor(company)).toEqual(['730 180', 4])

  // So does what is on its way when the page learns of it.
  await failSave(page, '90 days', 'lose')
  await discard.click()
  await withConsent(page).getByRole('button', { name: '90 days' }).click()
  const save = await holdPeriods(page)
  await saveButton(page).click()
  await loadAgain(page)
  save.answer()
  await expect(turnedOn(page)).toBeVisible()
  await expect(chosen(withConsent(page))).toHaveText('90 days')
  await expect(chosen(withoutConsent(page))).toHaveText('6 months')
  expect(await savedFor(company)).toEqual(['90 180', 6])

  // One that never arrived changes nothing.
  await failSave(page, '1 year', 'abort')
  await discard.click()
  await loadAgain(page)
  await expect(chosen(withoutConsent(page))).toHaveText('6 months')
  await expect(unsaved(page)).toHaveCount(0)
  await expect(saveButton(page)).toBeDisabled()
})

test('a refused save of time limits is told when the page already had those of a teammate', async ({
  page,
  browser,
}) => {
  test.slow()
  const company = 'Foreseen Limits'
  const teammate = await openTwice(page, browser, company)
  await page.setViewportSize({ width: 375, height: 667 })
  await without(page, '1 year').click()
  let save = await holdPeriods(page)
  await saveButton(page).click()
  await saveNowWith(teammate, '2 years', '6 months')
  await loadAgain(page)
  await expect(chosen(withConsent(page))).toHaveText('2 years')
  await withConsent(page).getByRole('button', { name: '90 days' }).click()
  await expect(newer(page)).toHaveCount(0)
  await page.evaluate(() => window.scrollTo(0, 0))
  await expect(saveButton(page)).not.toBeInViewport()
  save.answer()
  await expect(newer(page)).toHaveText(
    'Someone else changed this. Saved now: 2 years with consent and 6 months without. Check your choice before you save.',
  )
  await expect(newer(page)).toBeInViewport({ ratio: 1 })
  await expect(saving(page)).toHaveCount(0)
  await expect(newer(page)).toBeInViewport({ ratio: 1 })
  await expect(chosen(withConsent(page))).toHaveText('90 days')
  await expect(chosen(withoutConsent(page))).toHaveText('1 year')
  expect(await savedFor(company)).toEqual(['730 180', 2])
  // The next change is made with the note read.
  await without(page, '90 days').click()
  await expect(newer(page)).toHaveCount(0)
  await expect(unsaved(page)).toBeVisible()

  // Not when they chose what the teammate saved.
  save = await holdPeriods(page)
  await saveButton(page).click()
  await saveNowWith(teammate, '1 year', '2 years')
  await loadAgain(page)
  await expect(newer(page)).toBeVisible()
  await withConsent(page).getByRole('button', { name: '1 year' }).click()
  await without(page, '2 years').click()
  save.answer()
  await expect(saving(page)).toHaveCount(0)
  await expect(saveButton(page)).toBeDisabled()
  await expect(newer(page)).toHaveCount(0)
  await expect(page.getByText(/^Saved\. /)).toHaveCount(0)
  await expect(messages(page)).toHaveCount(0)
  expect(await savedFor(company)).toEqual(['365 730', 3])
})

test('the question before a deletion closes when a teammate saves the same time limits', async ({
  page,
  browser,
}) => {
  const company = 'Same Limits'
  const teammate = await openTwice(page, browser, company)
  await page.setViewportSize({ width: 375, height: 667 })
  const question = page.getByRole('alertdialog')
  await keepFor(page, '1')
  await expect(saveButton(page)).toBeEnabled()
  await saveButton(page).focus()
  await saveButton(page).evaluate((save) => save.scrollIntoView(false))
  await page.keyboard.press('Enter')
  await expect(question).toContainText('Delete 1 candidate tonight?')

  await keepFor(teammate, '1')
  await saveButton(teammate).click()
  await teammate
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Save and delete tonight' })
    .click()
  await expect(turnedOn(teammate)).toBeVisible()
  await loadAgain(page)
  await expect(question).toHaveCount(0)
  await expect(
    page.getByText('This is already saved. Automatic deletion is on.'),
  ).toBeInViewport({ ratio: 1 })
  await expect(saveButton(page)).toBeDisabled()
  await expect(page.locator(':focus')).toHaveCount(1)
  await expect(newer(page)).toHaveCount(0)
  expect(await savedFor(company)).toEqual(['365 1', 2])
})

test('a missing or wrong number of days names its period, and the row of the box is large enough to press', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Named Limits')
  await page.setViewportSize({ width: 375, height: 667 })
  await page.goto('/settings/privacy', { waitUntil: 'networkidle' })
  await automatic(page).check()
  for (const period of [withConsent(page), withoutConsent(page)])
    await period.getByRole('button', { name: 'Other' }).click()
  const status = page.locator('#periods-status')
  for (const [agreed, others, text] of [
    ['', '30', 'Enter how many days to keep people with consent.'],
    ['30', '', 'Enter how many days to keep people without consent.'],
    ['', '', 'Enter how many days to keep people with and without consent.'],
    ['0', '30', 'With consent: enter a number of days from 1 to 3,650.'],
    ['30', '3651', 'Without consent: enter a number of days from 1 to 3,650.'],
    ['x', '0', 'Enter a number of days from 1 to 3,650.'],
    // A wrong one comes first.
    ['', '0', 'Without consent: enter a number of days from 1 to 3,650.'],
  ] as const) {
    await withConsent(page).getByRole('textbox').fill(agreed)
    await withoutConsent(page).getByRole('textbox').fill(others)
    await expect(status).toHaveText(text)
    await expect(saveButton(page)).toBeDisabled()
  }

  const must = page.getByRole('checkbox', {
    name: 'Applicants must tick it to apply',
  })
  const row = page.locator('label').filter({ has: must })
  const { width, height } = (await row.boundingBox())!
  expect(height).toBeGreaterThanOrEqual(44)
  await row.click({ position: { x: 2, y: 2 } })
  await expect(must).toBeChecked()
  await row.click({ position: { x: width - 2, y: height - 2 } })
  await expect(must).not.toBeChecked()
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
