import type { Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import {
  expect,
  fillSignUp,
  invite,
  newVisitor,
  password,
  queryDatabase,
  signUpWithCompany,
  test,
  uniqueEmail,
} from './fixtures.ts'

const message = 'Agree to the Terms of Service to create an account.'

const checkbox = (page: Page) =>
  page.getByRole('checkbox', { name: 'I agree to the Terms of Service.' })

const recordOf = (email: string) =>
  queryDatabase<{ version: string | null; recent: boolean | null }>(
    'billing',
    `select terms_version as version,
       terms_accepted_at > now() - interval '1 minute' as recent
     from "user" where email = $1`,
    [email],
  )

/** React is ready once this button is enabled. */
const ready = (page: Page) =>
  expect(page.getByRole('button', { name: 'Create account' })).toBeEnabled()

test.describe('on HirePug Cloud', () => {
  const baseURL = 'http://localhost:3105'
  test.use({ baseURL })

  test('an account needs agreement to the terms', async ({ page }) => {
    // No colours halfway through a fade: the button fades in once React is ready.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/sign-up')
    await ready(page)
    await expect(checkbox(page)).not.toBeChecked()
    for (const [name, href] of [
      ['Terms of Service', 'https://hirepug.com/terms'],
      ['privacy policy', 'https://hirepug.com/privacy'],
    ] as const) {
      const link = page.getByRole('link', { name })
      await expect(link).toHaveAttribute('href', href)
      await expect(link).toHaveAttribute('target', '_blank')
    }

    const email = uniqueEmail('terms')
    await page.getByLabel('Your name').fill('Ada')
    await page.getByLabel('Work email').fill(email)
    await page.getByLabel('Password').fill(password)
    await page.getByRole('button', { name: 'Create account' }).click()
    await expect(
      page.getByRole('alert').filter({ hasText: message }),
    ).toBeVisible()
    await expect(checkbox(page)).toBeFocused()
    await expect(checkbox(page)).toHaveAccessibleDescription(message)
    await expect(page.getByLabel('Your name')).toHaveValue('Ada')
    await expect(page.getByLabel('Work email')).toHaveValue(email)
    await expect(page.getByLabel('Password')).toHaveValue(password)
    expect(await recordOf(email)).toEqual([])
    const { violations } = await new AxeBuilder({ page }).analyze()
    expect(violations).toEqual([])

    await page.keyboard.press('Space')
    await expect(checkbox(page)).toBeChecked()
    await expect(page.getByText(message)).toHaveCount(0)
    await expect(checkbox(page)).not.toHaveAttribute('aria-invalid')
    await page.getByLabel('Password').press('Enter')
    await expect(page).toHaveURL('/create-organization')
    expect(await recordOf(email)).toEqual([
      { version: '2026-12-24', recent: true },
    ])
  })

  test('Google sign-up needs it too', async ({ page }) => {
    const sent: unknown[] = []
    await page.route('**/api/auth/sign-in/social', async (route) => {
      sent.push(route.request().postDataJSON())
      await route.fulfill({ json: { redirect: false } })
    })
    await page.goto('/sign-up')
    await ready(page)
    await page.getByLabel('Your name').fill('Ada')
    const google = page.getByRole('button', { name: 'Continue with Google' })
    await google.click()
    await expect(page.getByText(message)).toBeVisible()
    await expect(checkbox(page)).toBeFocused()
    await expect(page.getByLabel('Your name')).toHaveValue('Ada')
    await expect(google).toBeEnabled()
    expect(sent).toEqual([])

    await checkbox(page).check()
    await google.click()
    await expect
      .poll(() => sent)
      .toMatchObject([
        { requestSignUp: true, additionalData: { agreeToTerms: true } },
      ])
  })

  test('an invited person agrees, also after trying Google at sign-in', async ({
    page,
    browser,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Terms Team')
    const email = uniqueEmail('invited')
    const link = await invite(page, email)
    const visitor = await newVisitor(browser, baseURL)
    await visitor.goto(link)
    await visitor
      .getByRole('link', { name: 'I already have an account' })
      .click()
    await expect(visitor.getByRole('button', { name: 'Sign in' })).toBeEnabled()

    // The server sends the browser back here when Google's address is unknown.
    const request = visitor.waitForRequest('**/api/auth/sign-in/social')
    await visitor.route('**/api/auth/sign-in/social', (route) =>
      route.fulfill({ json: { redirect: false } }),
    )
    await visitor.getByRole('button', { name: 'Continue with Google' }).click()
    const body = (await request).postDataJSON()
    expect(body.requestSignUp).toBeUndefined()
    await visitor.goto(`${body.errorCallbackURL}&error=signup_disabled`)
    await expect(
      visitor.getByText('There is no account for this Google address yet.'),
    ).toBeVisible()
    // A failed password must not take the way to sign up away.
    await visitor.getByLabel('Email').fill(email)
    await visitor.getByLabel('Password').fill(password)
    await visitor.getByRole('button', { name: 'Sign in' }).click()
    await expect(visitor.getByText('Invalid email or password')).toBeVisible()
    await visitor.getByRole('link', { name: 'Create an account' }).click()

    await expect(visitor.getByText('You are joining Terms Team.')).toBeVisible()
    await expect(checkbox(visitor)).not.toBeChecked()
    await fillSignUp(visitor, 'Invited')
    await visitor.getByRole('button', { name: 'Accept invitation' }).click()
    await expect(visitor.getByRole('heading', { name: 'Home' })).toBeVisible()
    expect(await recordOf(email)).toEqual([
      { version: '2026-12-24', recent: true },
    ])
  })
})

test('a self-hosted instance does not mention the terms', async ({ page }) => {
  for (const baseURL of ['http://localhost:3100', 'http://localhost:3102']) {
    for (const path of ['/sign-up', '/sign-in']) {
      await page.goto(`${baseURL}${path}`)
      await expect(page.getByLabel('Password')).toBeVisible()
      await expect(page.getByRole('checkbox')).toHaveCount(0)
      await expect(page.getByText(/terms|privacy/i)).toHaveCount(0)
    }
  }
})
