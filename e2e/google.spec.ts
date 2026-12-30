import type { Page } from '@playwright/test'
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

const servers = [
  { where: 'on HirePug Cloud', server: 'billing', port: 3105 },
  { where: 'self-hosted', server: 'verify', port: 3102 },
] as const
const cloud = 'http://localhost:3105'

const socialPath = '**/api/auth/sign-in/social'
const couldNotOpen = 'Could not open Google. Please try again.'
const didNotWork = 'That did not work. Please try again.'
const notInvited =
  'This instance is invite-only, and that email address was not invited.'

const google = (page: Page) =>
  page.getByRole('button', { name: 'Continue with Google' })
const opening = (page: Page) =>
  page.getByRole('button', { name: 'Opening Google…' })

/** Presses the button, and returns where the server would send a failure. */
async function errorAddress(page: Page) {
  await page.route(socialPath, (route) =>
    route.fulfill({ json: { redirect: false } }),
  )
  const request = page.waitForRequest(socialPath)
  await google(page).click()
  const body = (await request).postDataJSON() as { errorCallbackURL: string }
  return body.errorCallbackURL
}

for (const { where, server, port } of servers) {
  test.describe(where, () => {
    test.use({ baseURL: `http://localhost:${port}` })

    for (const path of ['/sign-up', '/sign-in']) {
      test(`the button on ${path} shows that it works, and when it does not`, async ({
        page,
      }) => {
        let requests = 0
        let answer = Promise.withResolvers<'offline' | 500 | 200>()
        // Playwright cannot look at a page that is being left, so first the
        // answer comes without the browser going anywhere.
        let leaves = false
        await page.route(socialPath, async (route) => {
          requests++
          const result = await answer.promise
          if (result === 'offline') return route.abort()
          return route.fulfill({
            status: result,
            json:
              result === 200
                ? { url: 'https://accounts.google.com/', redirect: leaves }
                : { message: 'Secret detail' },
          })
        })
        await page.route('https://accounts.google.com/', (route) =>
          route.fulfill({ contentType: 'text/html', body: 'At Google' }),
        )

        await page.goto(path)
        await expect(google(page)).toBeEnabled()
        await page.getByLabel('Password').fill(password)
        const terms = page.getByRole('checkbox')
        const hasTerms = server === 'billing' && path === '/sign-up'
        if (hasTerms) await terms.check()

        const message = page.getByRole('alert').filter({ hasText: /./ })
        for (const [index, result] of (['offline', 500] as const).entries()) {
          await google(page).dblclick()
          await expect(opening(page)).toBeDisabled()
          await expect(message).toHaveCount(0)
          answer.resolve(result)
          await expect(message).toHaveText(couldNotOpen)
          await expect(google(page)).toBeEnabled()
          await expect(page.getByLabel('Password')).toHaveValue(password)
          if (hasTerms) await expect(terms).toBeChecked()
          expect(requests).toBe(index + 1)
          answer = Promise.withResolvers()
        }

        // It keeps waiting after the answer.
        const answered = page.waitForResponse(socialPath)
        await google(page).click()
        answer.resolve(200)
        await (await answered).finished()
        await expect(opening(page)).toBeDisabled()

        // Browsers that keep the page in memory restore it like this.
        await page.evaluate(() =>
          window.dispatchEvent(
            new PageTransitionEvent('pageshow', { persisted: true }),
          ),
        )
        await expect(google(page)).toBeEnabled()

        leaves = true
        await google(page).click()
        await expect(page.getByText('At Google')).toBeVisible()
        await page.goBack()
        await expect(google(page)).toBeEnabled()
      })
    }

    test('a new attempt at sign-in clears the old errors', async ({ page }) => {
      const message = page.getByRole('alert').filter({ hasText: /./ })
      const attempt = async () => {
        const answer = Promise.withResolvers<void>()
        await page.route(socialPath, async (route) => {
          await answer.promise
          await route.abort()
        })
        await google(page).click()
        await expect(opening(page)).toBeDisabled()
        await expect(message).toHaveCount(0)
        answer.resolve()
        await expect(message).toHaveText(couldNotOpen)
        await page.unroute(socialPath)
      }
      const create = page.getByRole('link', { name: 'Create an account' })

      await page.goto('/sign-in?error=access_denied')
      await expect(message).toHaveText(
        'That did not work. Please sign in again.',
      )
      await attempt()

      const wrongPassword = async () => {
        await page.getByLabel('Email').fill(uniqueEmail('nobody'))
        await page.getByLabel('Password').fill(password)
        await page.getByRole('button', { name: 'Sign in' }).click()
      }
      await page.goto('/sign-in?error=signup_disabled')
      await expect(message).toContainText('There is no account')
      await wrongPassword()
      await expect(message).toHaveCount(2)
      await expect(create).toHaveCount(1)
      await attempt()
      await expect(create).toHaveCount(1)
      await expect(page.getByText('New to HirePug?')).toBeVisible()
    })

    test('failing at sign-in keeps the invitation', async ({ page }) => {
      const email = uniqueEmail('member')
      const signUp = await page.request.post('/api/auth/sign-up/email', {
        headers: { Origin: `http://localhost:${port}` },
        data: { name: 'Ada', email, password, agreeToTerms: true },
      })
      expect(signUp.status()).toBe(200)
      await queryDatabase(
        server,
        'update "user" set email_verified = true where email = $1',
        [email],
      )
      await page.context().clearCookies()

      const id = crypto.randomUUID()
      const signIn = `/sign-in?redirect=${encodeURIComponent(`/invite/${id}`)}`
      await page.goto(signIn)
      expect(await errorAddress(page)).toBe(signIn)

      await page.goto(`${signIn}&error=INVITE_ONLY`)
      await expect(page.getByText(notInvited)).toBeVisible()
      await page.goto(`${signIn}&error=access_denied`)
      await expect(
        page.getByText('That did not work. Please sign in again.'),
      ).toBeVisible()
      await page.getByRole('link', { name: 'Create an account' }).click()
      await expect(page).toHaveURL(`/sign-up?invite=${id}`)

      await page.goBack()
      await page.getByLabel('Email').fill(email)
      await page.getByLabel('Password').fill(password)
      await page.getByRole('button', { name: 'Sign in' }).click()
      await expect(page).toHaveURL(`/invite/${id}`)
    })
  })
}

test.describe('failing at sign-up', () => {
  test.use({ baseURL: cloud })

  test('an invited person can still join', async ({ page, browser }) => {
    await signUpWithCompany(page, 'Owner', 'Google Team')
    const email = uniqueEmail('invited')
    const link = await invite(page, email)
    const visitor = await newVisitor(browser, cloud)
    await visitor.goto(link)
    await visitor.getByRole('link', { name: 'Create an account' }).click()
    await visitor.getByRole('checkbox').check()
    const address = await errorAddress(visitor)
    expect(address).toBe(`/sign-up?invite=${link.split('/').pop()}`)

    await visitor.goto(`${address}&error=access_denied`)
    await expect(visitor.getByText(didNotWork)).toBeVisible()
    await expect(
      visitor.getByText('You are joining Google Team.'),
    ).toBeVisible()
    await expect(visitor.getByLabel('Work email')).toHaveValue(email)
    await expect(visitor.getByRole('checkbox')).not.toBeChecked()
    await fillSignUp(visitor, 'Invited')
    await visitor.getByRole('button', { name: 'Accept invitation' }).click()
    await expect(visitor.getByRole('heading', { name: 'Home' })).toBeVisible()
  })

  test('without the terms, only the message about them shows', async ({
    page,
  }) => {
    const message = page.getByRole('alert').filter({ hasText: /./ })
    await page.goto('/sign-up?error=access_denied')
    await expect(message).toHaveText(didNotWork)
    await google(page).click()
    await expect(message).toHaveText(
      'Agree to the Terms of Service to create an account.',
    )
    await expect(page.getByRole('checkbox')).toBeFocused()
  })

  test('a link in the inbox is not an error, and fits on a phone', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    const message = page.getByRole('alert').filter({ hasText: /./ })
    const color = () => message.evaluate((line) => getComputedStyle(line).color)
    for (const path of ['/sign-in', '/sign-up']) {
      await page.goto(`${path}?error=access_denied`)
      const red = await color()
      await page.goto(`${path}?error=email_not_verified`)
      await expect(message).toHaveText(
        'We sent a link to your email address. Open it to go on.',
      )
      expect(await color()).not.toBe(red)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(375)
    }
  })

  test('says what went wrong, never in words from the address', async ({
    page,
  }) => {
    await page.goto('/sign-up')
    await page.getByRole('checkbox').check()
    expect(await errorAddress(page)).toBe('/sign-up')

    for (const [error, text] of [
      [
        'account_not_linked',
        'An account with this email already exists. Sign in with your password, or reset it.',
      ],
      ['INVITE_ONLY', notInvited],
      [
        'email_not_verified',
        'We sent a link to your email address. Open it to go on.',
      ],
      [
        'email_not_found',
        'That account has no email address. Use your email and a password instead.',
      ],
      ['access_denied', didNotWork],
      ['Call+us+now', didNotWork],
      ['__proto__', didNotWork],
    ] as const) {
      await page.goto(`/sign-up?error=${error}&error_description=Call+us+now`)
      await expect(page.getByRole('alert').filter({ hasText: /./ })).toHaveText(
        text,
      )
      await expect(page.getByText('Call us now')).toHaveCount(0)
    }
  })
})
