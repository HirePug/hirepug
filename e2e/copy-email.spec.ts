import type { Page } from '@playwright/test'
import {
  addCandidate,
  createDraft,
  expect,
  signUpWithCompany,
  test,
  uniqueEmail,
} from './fixtures.ts'

const copyButton = (page: Page) =>
  page.getByRole('button', { name: 'Copy email address', exact: true })
const copied = (page: Page) => page.getByText('Copied the email address')
const clipboard = (page: Page) =>
  page.evaluate(() => navigator.clipboard.readText())

/** Ends on the page of a new candidate. Returns their address. */
async function openCandidate(page: Page, company: string) {
  await signUpWithCompany(page, 'Owner', company)
  await createDraft(page, 'Baker', 'Bread')
  const email = await addCandidate(page, 'Rosa Rye')
  // The application page shares the header, but has no such button.
  await expect(copyButton(page)).toHaveCount(0)
  await page.getByRole('link', { name: /see all applications/ }).click()
  await expect(copyButton(page)).toHaveCount(1)
  return email
}

async function changeEmail(page: Page, email: string) {
  await page.getByRole('button', { name: 'Edit details' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Email').fill(email)
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0)
}

test('a candidate’s address is copied, also after it changes', async ({
  page,
}) => {
  const email = await openCandidate(page, 'Copy Shop')
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  // Right after the address in the header.
  await expect(
    page
      .getByText(email, { exact: true })
      .first()
      .locator('xpath=./following-sibling::*[1]'),
  ).toHaveText('Copy email address')
  await copyButton(page).click()
  await expect(copied(page)).toBeVisible()
  expect(await clipboard(page)).toBe(email)

  const changed = uniqueEmail('changed')
  await changeEmail(page, changed)
  await copyButton(page).click()
  await expect.poll(() => clipboard(page)).toBe(changed)
})

test('the address can be copied with the keyboard', async ({ page }) => {
  const email = await openCandidate(page, 'Keyboard Copy')
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.getByRole('link', { name: 'All candidates' }).focus()
  await page.keyboard.press('Tab')
  await expect(copyButton(page)).toBeFocused()
  await expect(copyButton(page)).toHaveCSS('outline-style', 'solid')
  await expect(copyButton(page)).toHaveCSS('outline-width', '3px')
  for (const key of ['Enter', 'Space']) {
    await page.evaluate(() => navigator.clipboard.writeText('nothing yet'))
    await page.keyboard.press(key)
    await expect.poll(() => clipboard(page)).toBe(email)
  }
})

test('a refused copy shows an error', async ({ page }) => {
  await openCandidate(page, 'Refused Copy')
  await page.evaluate(() => {
    navigator.clipboard.writeText = () =>
      Promise.reject(new DOMException('Write denied', 'NotAllowedError'))
  })
  await copyButton(page).click()
  await expect(
    page.locator('[data-sonner-toast][data-type="error"]'),
  ).toBeVisible()
  // Checked at once: retrying would wait until a wrong message is gone.
  expect(await copied(page).count()).toBe(0)
})

test('a long address and its button fit on a phone', async ({ page }) => {
  await openCandidate(page, 'Long Address')
  await changeEmail(
    page,
    `${'rosa.rye'.repeat(7)}@${'long-company-name'.repeat(3)}.example.com`,
  )
  await page.setViewportSize({ width: 375, height: 800 })
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(375)
  await expect(copyButton(page)).toBeInViewport({ ratio: 1 })
})
