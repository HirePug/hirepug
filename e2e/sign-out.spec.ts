import type { Locator, Page } from '@playwright/test'
import {
  expect,
  fillSignUp,
  invite,
  password,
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

/** Presses a button that fails, twice. It stays where it is and keeps the focus,
 * with the error below it, when there is room for that in the window. */
async function failsInPlace(button: Locator) {
  const page = button.page()
  const alert = page.getByRole('alert').filter({ hasText: /./ })
  const before = (await button.boundingBox())!
  for (let times = 0; times < 2; times++) {
    await button.click()
    await expect(alert).toBeVisible()
    await expect(button).toBeEnabled()
    await expect(button).toBeFocused()
    expect((await button.boundingBox())!.y).toBe(before.y)
    expect((await alert.boundingBox())!.y).toBeGreaterThanOrEqual(
      before.y + before.height,
    )
  }
}

/** Presses a button that fails at the bottom edge of a low window, twice. The
 * error comes into view, also when Enter in a field did it. */
async function errorComesIntoView(button: Locator, field?: Locator) {
  const page = button.page()
  const alert = page.getByRole('alert').filter({ hasText: /./ })
  await page.setViewportSize({ width: 375, height: 350 })
  for (let times = 0; times < 2; times++) {
    await button.evaluate((element) =>
      window.scrollBy(
        0,
        element.getBoundingClientRect().bottom - window.innerHeight,
      ),
    )
    await button.click()
    await expect(alert).toBeInViewport({ ratio: 0.95 })
    await expect(button).toBeEnabled()
  }
  if (!field) return
  await page.evaluate(() => window.scrollTo(0, 0))
  await field.press('Enter')
  await expect(alert).toBeInViewport({ ratio: 0.95 })
}

const sizes = [
  { width: 1280, height: 900 },
  { width: 375, height: 812 },
]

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

  // A new try takes the old message away, so the same one is news again.
  const held = Promise.withResolvers<void>()
  await page.route(endpoint, async (route) => {
    await held.promise
    await route.abort()
  })
  await signOutInMenu(page)
  await expect(toasts(page)).toHaveCount(0)
  held.resolve()
  await expect(toasts(page)).toHaveText([unreachable])
  await page.clock.runFor(15_000)
  await expect(toasts(page)).toHaveText([unreachable])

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
  const next = page.getByRole('button', { name: 'Continue' })
  for (const size of sizes) {
    // The answer about the address moves nothing either.
    await page.setViewportSize(size)
    const checked = Promise.withResolvers<void>()
    await page.route('**/_serverFn/**', async (route) => {
      await checked.promise
      await route.continue()
    })
    await page.getByLabel('Company name').fill(`Half Typed ${size.width}`)
    await expect(page.getByText(/^Candidates will find/)).toBeVisible()
    const { y } = (await next.boundingBox())!
    checked.resolve()
    await expect(page.getByText(/is available\./)).toBeVisible()
    expect((await next.boundingBox())!.y).toBe(y)
    await page.unroute('**/_serverFn/**')
  }
  await page.getByLabel('Company name').fill('Half Typed')
  await page.route(endpoint, (route) => route.abort())
  for (const size of sizes) {
    await page.setViewportSize(size)
    await failsInPlace(signOutButton(page))
  }
  await errorComesIntoView(signOutButton(page))
  await expect(page.getByLabel('Company name')).toHaveValue('Half Typed')
  await noWiderThanWindow(page)
  await page.unroute(endpoint)
  await open(page, '/create-organization')
  await page.getByLabel('Company name').fill('Half Typed')
  await expect(page.getByText(/is available\./)).toBeVisible()
  await page.route('**/organization/create', (route) => route.abort())
  for (const size of sizes) {
    await page.setViewportSize(size)
    await failsInPlace(next)
  }
  await page.unroute('**/organization/create')
  await signOutButton(page).click()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()

  await signUpWithCompany(page, 'Olga Owner', 'Wrong Address')
  const link = await invite(page, uniqueEmail('teammate'))
  await open(page, link)
  await page.route(endpoint, (route) => route.abort())
  for (const size of sizes) {
    await page.setViewportSize(size)
    await failsInPlace(signOutButton(page))
  }
  await expect(alert).toBeVisible()
  await noWiderThanWindow(page)
  await page.unroute(endpoint)
  await signOutButton(page).click()
  await expect(
    page.getByRole('link', { name: 'Create an account' }),
  ).toBeVisible()
  expect(page.url()).toBe(link)

  await page.getByRole('link', { name: 'Create an account' }).click()
  await fillSignUp(page, 'Tom Mate')
  await page.route('**/accept-invitation', (route) => route.abort())
  for (const size of sizes) {
    await page.setViewportSize(size)
    await failsInPlace(page.getByRole('button', { name: 'Accept invitation' }))
  }
  await errorComesIntoView(
    page.getByRole('button', { name: 'Accept invitation' }),
  )
})

test.describe('with Google and Microsoft', () => {
  // The server that has them.
  test.use({ baseURL: 'http://localhost:3102' })

  test('a button that fails before signing in stays where it is', async ({
    page,
  }) => {
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true })
    for (const size of sizes) {
      await page.setViewportSize(size)
      const tops: (number | undefined)[] = []
      const measure = async () => {
        for (const part of [page.getByText('HirePug'), page.locator('h1')]) {
          tops.push((await part.first().boundingBox())?.y)
        }
      }

      await open(page, '/sign-in')
      await measure()
      await page.getByLabel('Email').fill(uniqueEmail('nobody'))
      await page.getByLabel('Password').fill(password)
      await failsInPlace(button('Sign in'))

      await page.route('**/api/auth/**', (route) => route.abort())
      await open(page, '/sign-in')
      await failsInPlace(button('Continue with Google'))
      await failsInPlace(button('Continue with Microsoft'))

      await open(page, '/sign-up')
      await page.getByLabel('Your name').fill('Nora New')
      await page.getByLabel('Work email').fill(uniqueEmail('nora'))
      await page.getByLabel('Password').fill(password)
      await failsInPlace(button('Create account'))

      await open(page, '/forgot-password')
      await measure()
      expect(tops.slice(0, 2)).toEqual(tops.slice(2))
      await page.getByLabel('Email').fill(uniqueEmail('nora'))
      await failsInPlace(button('Send link'))
      await page.unroute('**/api/auth/**')

      await open(page, '/reset-password?token=used')
      await page.getByLabel('New password').fill(password)
      await failsInPlace(button('Change password'))

      // What comes with the address stands in the same place.
      for (const [error, text] of [
        ['signup_disabled', 'There is no account for this email address yet.'],
        ['email_not_verified', 'We sent a link to your email address.'],
        ['invalid_token', 'This link is not valid.'],
      ]) {
        await open(page, `/sign-in?error=${error}`)
        const alert = page.getByRole('alert').filter({ hasText: text })
        expect((await alert.boundingBox())!.y).toBeGreaterThan(
          (await button('Sign in').boundingBox())!.y,
        )
      }
    }
  })

  test('on a low window, the error of a button comes into view', async ({
    page,
  }) => {
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true })
    await page.route('**/api/auth/**', (route) => route.abort())

    await open(page, '/sign-in')
    await page.getByLabel('Email').fill(uniqueEmail('nobody'))
    await page.getByLabel('Password').fill(password)
    await errorComesIntoView(button('Sign in'), page.getByLabel('Password'))

    await open(page, '/sign-up')
    await errorComesIntoView(button('Continue with Google'))
    await open(page, '/sign-up')
    await errorComesIntoView(button('Continue with Microsoft'))
    await open(page, '/sign-up')
    await page.getByLabel('Your name').fill('Nora New')
    await page.getByLabel('Work email').fill(uniqueEmail('nora'))
    await page.getByLabel('Password').fill(password)
    await errorComesIntoView(
      button('Create account'),
      page.getByLabel('Password'),
    )
  })
})
