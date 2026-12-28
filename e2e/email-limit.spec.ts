import type { Page } from '@playwright/test'
import {
  addCandidate,
  composer,
  createDraft,
  expect,
  openTab,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

// The limit on emails to candidates of HirePug Cloud. A trial has 2 a day here,
// see playwright.config.ts.

const usedUp =
  'Your company has used its 2 emails to candidates for today. It can send more after midnight UTC.'
const refusal = `Nothing was sent or saved. ${usedUp}`

const message = (page: Page) =>
  composer(page).getByRole('textbox', { name: 'Message' })
const send = (page: Page) =>
  composer(page).getByRole('button', { name: 'Send' })
const line = (page: Page, text: string) =>
  composer(page).getByText(text, { exact: true })

/** As if teammates had sent this many today. */
const setCount = (company: string, count: number) =>
  queryDatabase(
    'billing',
    `insert into email_count (organization_id, day, count)
     select id, (now() at time zone 'utc')::date, $2::int
     from organization where name = $1
     on conflict (organization_id, day) do update set count = excluded.count`,
    [company, String(count)],
  )

async function openCandidate(page: Page, company: string) {
  await signUpWithCompany(page, 'Olga Owner', company)
  await createDraft(page, 'Baker', 'Bread')
  await addCandidate(page, 'Rosa Rye')
}

async function expectNoSidewaysScroll(page: Page) {
  await page.setViewportSize({ width: 375, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  )
}

test('there is no number with billing off', async ({ page }) => {
  await openCandidate(page, 'Limitless Letters')
  await openTab(page, 'Emails')
  await expect(send(page)).toBeVisible()
  await expect(composer(page)).not.toContainText('emails to candidates')
})

test.describe('with billing on', () => {
  test.use({ baseURL: 'http://localhost:3105' })

  test('the composer shows what is left, and keeps what is refused', async ({
    page,
  }) => {
    await openCandidate(page, 'Capped Composer')
    await openTab(page, 'Emails')
    await expect(
      line(
        page,
        '2 of 2 emails to candidates left today, for your whole company.',
      ),
    ).toBeVisible()
    await composer(page).getByLabel('Subject').fill('Hello')
    await message(page).fill('First')
    await send(page).click()
    await expect(
      line(
        page,
        '1 of 2 emails to candidates left today, for your whole company.',
      ),
    ).toBeVisible()

    // A teammate sends the last one while this page is open.
    await setCount('Capped Composer', 2)
    await composer(page).getByLabel('Subject').fill('Again')
    await message(page).fill('Second')
    await send(page).click()
    await expect(composer(page).getByRole('alert')).toHaveText(refusal)
    await expect(line(page, usedUp)).toBeVisible()
    await expect(composer(page).getByLabel('Subject')).toHaveValue('Again')
    await expect(message(page)).toHaveValue('Second')
    await expect(send(page)).toBeFocused()
    await expectNoSidewaysScroll(page)

    // The next day, on the same page.
    await setCount('Capped Composer', 0)
    await send(page).click()
    await expect(message(page)).toHaveValue('')
    await expect(composer(page).getByRole('alert')).toHaveCount(0)
  })

  test('at the limit, people can be rejected and invited without an email', async ({
    page,
  }) => {
    await openCandidate(page, 'Capped Kitchen')
    await setCount('Capped Kitchen', 2)
    await page.reload()
    await openTab(page, 'Emails')
    await expect(line(page, usedUp)).toBeVisible()

    const dialog = page.getByRole('dialog')
    await page.getByRole('button', { name: 'Add interview' }).click()
    await dialog.getByLabel('Date', { exact: true }).fill('2099-01-05')
    await dialog.getByLabel('Start time').fill('14:00')
    const invite = dialog.getByRole('checkbox', { name: /Email the candidate/ })
    await invite.check()
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog.getByRole('alert')).toHaveText(refusal)
    await expect(dialog.getByLabel('Date', { exact: true })).toHaveValue(
      '2099-01-05',
    )
    await expectNoSidewaysScroll(page)
    await invite.uncheck()
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('Interview saved')).toBeVisible()
    await expect(dialog).toHaveCount(0)

    await page.getByRole('button', { name: 'Reject…' }).click()
    await dialog.getByLabel('Send rejection email').check()
    await dialog.getByRole('button', { name: 'Next: write email' }).click()
    const text = dialog.getByRole('textbox', { name: 'Message' })
    await text.fill('No thanks')
    await dialog.getByRole('button', { name: 'Reject and send' }).click()
    await expect(page.getByText(refusal)).toBeVisible()
    await expect(text).toHaveValue('No thanks')
    await expectNoSidewaysScroll(page)
    await dialog.getByRole('button', { name: 'Back' }).click()
    await dialog.getByLabel('Send rejection email').uncheck()
    await dialog.getByRole('button', { name: 'Reject', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByText('Rejected', { exact: true })).not.toHaveCount(0)
  })
})
