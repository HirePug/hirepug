import type { Page } from '@playwright/test'
import {
  expect,
  fillSignUp,
  invite,
  signUpWithCompany,
  test,
  uniqueEmail,
} from './fixtures.ts'

const unreachable =
  'You are not signed out yet. HirePug could not be reached. Check your connection and try again.'
const endpoint = '**/api/auth/sign-out'

const signOutButton = (page: Page) =>
  page.getByRole('button', { name: 'Sign out', exact: true })
const toasts = (page: Page) => page.locator('[data-sonner-toast]')
const accountMenu = (page: Page) =>
  page.getByRole('button', { name: /account menu$/ })

/** Opens a page once React is ready. */
const open = (page: Page, path: string) =>
  page.goto(path, { waitUntil: 'networkidle' })

async function signOutInMenu(page: Page) {
  await accountMenu(page).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
}

const noWiderThanWindow = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  )

test('the account menu says when signing out did not work', async ({
  page,
}) => {
  // A long name, which has to be cut off on a phone.
  await signUpWithCompany(page, 'Christopher Montgomery', 'Not Yet Out')
  await page.clock.install()
  await open(page, '/dashboard/jobs')
  const address = page.url()
  const close = toasts(page).getByRole('button', { name: 'Close message' })

  await page.route(endpoint, (route) => route.abort())
  for (let times = 0; times < 3; times++) await signOutInMenu(page)
  await expect(toasts(page)).toHaveText([unreachable])
  await page.clock.runFor(15_000)
  await expect(toasts(page)).toHaveText([unreachable])
  expect(page.url()).toBe(address)
  await expect(page.getByRole('heading', { name: 'Jobs' })).toBeVisible()

  await close.click()
  await expect(toasts(page)).toHaveCount(0)

  await page.setViewportSize({ width: 375, height: 667 })
  await signOutInMenu(page)
  await expect(toasts(page)).toHaveText([unreachable])
  await noWiderThanWindow(page)
  await expect
    .poll(async () => {
      const box = (await toasts(page).boundingBox())!
      return box.x >= 0 && box.y >= 0 && box.x + box.width <= 375
    })
    .toBe(true)
  // The message leaves the menu free, to try again.
  const button = (await accountMenu(page).boundingBox())!
  // It slides in from the top.
  await expect
    .poll(async () => (await toasts(page).boundingBox())!.y)
    .toBeGreaterThanOrEqual(button.y + button.height)
  await accountMenu(page).click()
  await page.keyboard.press('Escape')
  // The menu gives the focus back first. This shortcut goes to the messages.
  await expect(accountMenu(page)).toBeFocused()
  await page.keyboard.press('Alt+KeyT')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(toasts(page)).toHaveCount(0)
  await expect(accountMenu(page)).toBeFocused()

  for (const { status, json, why } of [
    {
      status: 500,
      json: undefined,
      why: 'Something went wrong. Please try again.',
    },
    {
      status: 429,
      json: { message: 'Too many requests. Please try again later.' },
      why: 'Too many requests. Please try again later.',
    },
  ]) {
    await page.unroute(endpoint)
    await page.route(endpoint, (route) => route.fulfill({ status, json }))
    await signOutInMenu(page)
    await expect(toasts(page)).toHaveText([
      `You are not signed out yet. ${why}`,
    ])
    expect(page.url()).toBe(address)
  }

  await page.unroute(endpoint)
  await signOutInMenu(page)
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await page.goto('/dashboard')
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
})

test('a sign-out whose answer was lost works the second time', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Lost Goodbye')
  await open(page, '/dashboard/jobs')
  await page.route(
    endpoint,
    async (route) => {
      await route.fetch()
      await route.abort()
    },
    { times: 1 },
  )
  await signOutInMenu(page)
  await expect(toasts(page)).toHaveText([unreachable])
  await signOutInMenu(page)
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
})

test('the pages before the dashboard say when signing out did not work', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 667 })
  const alert = page.getByRole('alert').filter({ hasText: unreachable })

  await page.goto('/sign-up')
  await fillSignUp(page, 'Nora New', uniqueEmail('nora'))
  await expect(page.getByRole('button', { name: 'Continue' })).toBeEnabled()
  await page.getByLabel('Company name').fill('Half Typed')
  await page.route(endpoint, (route) => route.abort())
  await signOutButton(page).click()
  await expect(alert).toBeVisible()
  await expect(page.getByLabel('Company name')).toHaveValue('Half Typed')
  await noWiderThanWindow(page)
  await page.unroute(endpoint)
  await signOutButton(page).click()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()

  await signUpWithCompany(page, 'Olga Owner', 'Wrong Address')
  const link = await invite(page, uniqueEmail('teammate'))
  await open(page, link)
  await page.route(endpoint, (route) => route.abort())
  await signOutButton(page).click()
  await expect(alert).toBeVisible()
  await noWiderThanWindow(page)
  await page.unroute(endpoint)
  await signOutButton(page).click()
  await expect(
    page.getByRole('link', { name: 'Create an account' }),
  ).toBeVisible()
  expect(page.url()).toBe(link)
})
