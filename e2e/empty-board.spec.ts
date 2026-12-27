import type { Page } from '@playwright/test'
import {
  closeJob,
  createBoard,
  createDraft,
  expect,
  publishDraft,
  publishJob,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const title = (page: Page) => page.getByText('The board is empty')
const applicants = (page: Page) =>
  page.getByRole('link', { name: 'Applicants', exact: true }).click()
/** The one in the header, then the one in the panel. */
const add = (page: Page) => page.getByRole('button', { name: 'Add candidate' })
const fits = (page: Page) =>
  expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(375)

test('the empty board of an open job copies its link', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Lonely Boards')
  const address = await publishJob(page, 'Plumber')
  await applicants(page)
  await expect(title(page)).toBeVisible()
  await expect(
    page.getByText(
      'People who apply appear here. Share the job link to reach more people.',
    ),
  ).toBeVisible()
  await expect(add(page)).toHaveCount(1)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.getByRole('button', { name: 'Copy job link' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Copied the job link')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    address,
  )
  await page.setViewportSize({ width: 375, height: 800 })
  await fits(page)
  await page.setViewportSize({ width: 1280, height: 720 })

  await closeJob(page)
  const over = page.getByText('This job takes no new applications.')
  await expect(over).toBeVisible()
  await expect(add(page)).toHaveCount(2)
  await expect(page.getByText(/once the job is published/)).toHaveCount(0)
  await page.getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Archive job' }).click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Archive job' })
    .click()
  await expect(
    page.locator('[data-slot=badge]', { hasText: 'Archived' }),
  ).toBeVisible()
  await expect(over).toBeVisible()
  await expect(add(page)).toHaveCount(2)

  await page.getByRole('button', { name: 'Table', exact: true }).click()
  await expect(title(page)).toHaveCount(0)
})

test('the empty board of a draft adds someone', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Early Boards')
  await createDraft(page, 'Baker', 'Bread')
  await applicants(page)
  await expect(page.getByText(/once the job is published/)).toBeVisible()
  await page.setViewportSize({ width: 375, height: 800 })
  await fits(page)
  await page.setViewportSize({ width: 1280, height: 720 })

  // The focus goes back to the button that opened the dialog.
  const dialog = page.getByRole('dialog', { name: 'Add candidate' })
  for (const button of [add(page).first(), add(page).last()]) {
    await button.focus()
    await page.keyboard.press('Enter')
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(button).toBeFocused()
    await button.click()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(button).toBeFocused()
  }

  await add(page).last().click()
  await dialog.getByLabel('Full name').fill('Rosa Rye')
  await dialog.getByLabel('Email').fill('rosa@example.com')
  await dialog.getByLabel('Source', { exact: true }).selectOption('LinkedIn')
  await dialog.getByRole('button', { name: 'Add candidate' }).click()
  await expect(page.getByRole('heading', { name: 'Rosa Rye' })).toBeVisible()
  await page.getByRole('link', { name: 'Baker' }).click()
  await expect(page.getByRole('link', { name: 'Rosa Rye' })).toBeVisible()
  await expect(title(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Table', exact: true }).click()
  const row = page.getByRole('row', { name: 'Rosa Rye' })
  await expect(row).toContainText('LinkedIn')
  await expect(row.locator('[data-slot=candidate-avatar]')).toBeVisible()
})

test('rejecting the last person empties the board, and Undo fills it', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Last Person')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await publishDraft(page)
  await page.goto(board)
  const card = page.getByRole('link', { name: 'Ann One' })
  await expect(card).toBeVisible()
  await expect(title(page)).toHaveCount(0)
  await expect(async () => {
    await page.getByRole('button', { name: 'Move Ann One' }).click()
    await page.getByRole('menuitem', { name: 'Reject' }).click({ timeout: 500 })
  }).toPass()
  await expect(title(page)).toBeVisible()
  await expect(
    page.getByText('Share the job link to reach more people.'),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Copy job link' }),
  ).toBeVisible()
  await expect(card).toHaveCount(0)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(card).toBeVisible()
  await expect(title(page)).toHaveCount(0)
})
