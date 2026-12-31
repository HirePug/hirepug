import type { Page } from '@playwright/test'
import {
  expect,
  fillSignUp,
  invite,
  newVisitor,
  password,
  signUpWithCompany,
  test,
  uniqueEmail,
} from './fixtures.ts'

const cloud = 'http://localhost:3105'
const verify = 'http://localhost:3102'
// Has Microsoft, but not Google.
const alone = 'http://localhost:3104'

const socialPath = '**/api/auth/sign-in/social'
const refused =
  'Invalid email or password. If you just signed up, open the link that we sent you first. If that does not help, reset your password.'
const couldNotOpen = 'Could not open Microsoft. Please try again.'
const providers = ['Google', 'Microsoft'] as const

const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const message = (page: Page) => page.getByRole('alert').filter({ hasText: /./ })

test('the buttons stand above one line, also when there is only one', async ({
  page,
}) => {
  for (const [server, names] of [
    [verify, ['Continue with Google', 'Continue with Microsoft']],
    [cloud, ['Continue with Google', 'Continue with Microsoft']],
    [alone, ['Continue with Microsoft']],
  ] as const) {
    for (const path of ['/sign-in', '/sign-up']) {
      await page.goto(server + path)
      const buttons = page.getByRole('button', { name: /^Continue with/ })
      await expect(buttons).toHaveText([...names])
      const line = page.getByText('or', { exact: true })
      await expect(line).toHaveCount(1)
      expect((await line.boundingBox())!.y).toBeGreaterThan(
        (await buttons.last().boundingBox())!.y,
      )
    }
  }
})

for (const [where, baseURL] of [
  ['on HirePug Cloud', cloud],
  ['self-hosted', verify],
] as const) {
  test.describe(where, () => {
    test.use({ baseURL })

    for (const path of ['/sign-in', '/sign-up']) {
      const hasTerms = baseURL === cloud && path === '/sign-up'

      test(`${path}: while one opens, neither can be pressed`, async ({
        page,
      }) => {
        await page.goto(path)
        await expect(button(page, 'Continue with Microsoft')).toBeEnabled()
        await page.getByLabel('Password').fill(password)
        if (hasTerms) await page.getByRole('checkbox').check()

        for (const [name, other] of [providers, [...providers].reverse()]) {
          const answer = Promise.withResolvers<void>()
          await page.route(socialPath, async (route) => {
            await answer.promise
            await route.abort()
          })
          await button(page, `Continue with ${name}`).click()
          await expect(button(page, `Opening ${name}…`)).toBeDisabled()
          await expect(button(page, `Continue with ${other}`)).toBeDisabled()
          // Also the error of the other one is gone.
          await expect(message(page)).toHaveCount(0)
          answer.resolve()
          await expect(message(page)).toHaveText(
            `Could not open ${name}. Please try again.`,
          )
          expect((await message(page).boundingBox())!.y).toBeGreaterThan(
            (await button(page, 'Continue with Microsoft').boundingBox())!.y,
          )
          for (const each of providers) {
            await expect(button(page, `Continue with ${each}`)).toBeEnabled()
          }
          await expect(page.getByLabel('Password')).toHaveValue(password)
          if (hasTerms) await expect(page.getByRole('checkbox')).toBeChecked()
          await page.unroute(socialPath)
        }
      })

      test(`${path}: opens Microsoft, and Back returns to the page`, async ({
        page,
      }) => {
        await page.route('https://login.microsoftonline.com/**', (route) =>
          route.fulfill({ contentType: 'text/html', body: 'At Microsoft' }),
        )
        await page.goto(path)
        await expect(button(page, 'Continue with Microsoft')).toBeEnabled()
        if (hasTerms) await page.getByRole('checkbox').check()
        await button(page, 'Continue with Microsoft').click()
        await expect(page.getByText('At Microsoft')).toBeVisible()
        const address = new URL(page.url())
        expect(address.host).toBe('login.microsoftonline.com')
        expect(address.searchParams.get('scope')!.split(' ').sort()).toEqual([
          'email',
          'openid',
          'profile',
        ])
        expect(address.searchParams.get('redirect_uri')).toBe(
          `${baseURL}/api/auth/callback/microsoft`,
        )

        await page.goBack()
        for (const each of providers) {
          await expect(button(page, `Continue with ${each}`)).toBeEnabled()
        }

        // Browsers that keep the page in memory restore it like this.
        await page.route(socialPath, (route) =>
          route.fulfill({ json: { redirect: false } }),
        )
        if (hasTerms) await page.getByRole('checkbox').check()
        await button(page, 'Continue with Microsoft').click()
        await expect(button(page, 'Opening Microsoft…')).toBeDisabled()
        await page.evaluate(() =>
          window.dispatchEvent(
            new PageTransitionEvent('pageshow', { persisted: true }),
          ),
        )
        for (const each of providers) {
          await expect(button(page, `Continue with ${each}`)).toBeEnabled()
        }
      })
    }
  })
}

test.describe('errors', () => {
  test.use({ baseURL: verify })

  test('a press clears the errors of the form and of the address', async ({
    page,
  }) => {
    await page.route(socialPath, (route) => route.abort())
    await page.goto('/sign-in?error=email_not_found')
    await expect(message(page)).toHaveText(
      'That account has no email address. Use your email and a password instead.',
    )
    await button(page, 'Continue with Microsoft').click()
    await expect(message(page)).toHaveText(couldNotOpen)

    await page.goto('/sign-in')
    await page.getByLabel('Email').fill(uniqueEmail('nobody'))
    await page.getByLabel('Password').fill(password)
    await button(page, 'Sign in').click()
    await expect(message(page)).toHaveText(refused)
    await button(page, 'Continue with Microsoft').click()
    await expect(message(page)).toHaveText(couldNotOpen)
  })

  test('sending the form clears what the page said before', async ({
    page,
  }) => {
    await page.route(socialPath, (route) => route.abort())
    for (const [path, name] of [
      ['/sign-in', 'Sign in'],
      ['/sign-up', 'Create account'],
    ] as const) {
      const invalid = async () => {
        await page.getByLabel(/email/i).fill('nonsense')
        await button(page, name).click()
        await expect(page.getByText('Enter a valid email')).toBeVisible()
        await expect(message(page)).toHaveCount(0)
      }
      await page.goto(path)
      await button(page, 'Continue with Microsoft').click()
      await expect(message(page)).toHaveText(couldNotOpen)
      await invalid()
      await page.goto(`${path}?error=email_not_verified`)
      await expect(message(page)).toContainText('We sent a link')
      await invalid()
    }

    await page.goto('/sign-in?error=email_not_verified')
    await page.getByLabel('Email').fill(uniqueEmail('nobody'))
    await page.getByLabel('Password').fill(password)
    for (const again of [false, true]) {
      if (again) {
        await button(page, 'Continue with Microsoft').click()
        await expect(message(page)).toHaveText(couldNotOpen)
      }
      await button(page, 'Sign in').click()
      await expect(message(page)).toHaveText(refused)
    }
  })

  test('an email that could not be sent is an error', async ({ page }) => {
    const color = () =>
      message(page).evaluate((line) => getComputedStyle(line).color)
    for (const path of ['/sign-in', '/sign-up']) {
      await page.goto(`${path}?error=access_denied`)
      const red = await color()
      await page.goto(`${path}?error=email_not_sent`)
      await expect(message(page)).toHaveText(
        'We could not send an email to your address. Please try again.',
      )
      expect(await color()).toBe(red)
    }
  })

  test('both pages fit on a phone, also with the longest errors', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    for (const path of ['/sign-in', '/sign-up']) {
      for (const error of [
        'account_not_linked',
        'INVITE_ONLY',
        'email_not_verified',
        'email_not_sent',
        'email_not_found',
      ]) {
        await page.goto(`${path}?error=${error}`)
        await expect(message(page)).toHaveCount(1)
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBe(375)
      }
    }
  })
})

test.describe('with the terms', () => {
  test.use({ baseURL: cloud })

  test('what people came back with is in view on Sign in', async ({ page }) => {
    for (const error of ['email_not_verified', 'signup_disabled']) {
      await page.setViewportSize({ width: 375, height: 560 })
      await page.goto(`/sign-in?error=${error}`)
      await expect(message(page)).toBeInViewport({ ratio: 0.95 })
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
      expect((await message(page).boundingBox())!.y).toBeGreaterThan(
        (await button(page, 'Sign in').boundingBox())!.y,
      )
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(375)

      await page.setViewportSize({ width: 1280, height: 900 })
      await page.goto(`/sign-in?error=${error}`)
      await expect(button(page, 'Sign in')).toBeEnabled()
      await expect(message(page)).toBeInViewport({ ratio: 1 })
      expect(await page.evaluate(() => [scrollX, scrollY])).toEqual([0, 0])
    }
  })

  test('an account that exists has links that keep the invitation', async ({
    page,
    browser,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    const email = uniqueEmail('linked')
    const visitor = await newVisitor(browser, cloud)
    await visitor.goto('/sign-up')
    await fillSignUp(visitor, 'Linked', email)
    await expect(visitor).toHaveURL('/create-organization')
    await visitor.context().clearCookies()
    await signUpWithCompany(page, 'Owner', 'Linked Invite')
    const { pathname } = new URL(await invite(page, email))
    const redirect = `?redirect=${encodeURIComponent(pathname)}`
    const text =
      'An account with this email already exists. Sign in with your password, or reset it.'

    await visitor.setViewportSize({ width: 375, height: 812 })
    const link = (name: string) => message(visitor).getByRole('link', { name })
    for (const [invited, search] of [
      ['', ''],
      [`invite=${pathname.split('/').pop()}&`, redirect],
    ]) {
      await visitor.goto(`/sign-up?${invited}error=account_not_linked`)
      await expect(message(visitor)).toHaveText(text)
      await expect(link('Sign in')).toHaveAttribute('href', `/sign-in${search}`)
      await expect(link('reset it')).toHaveAttribute(
        'href',
        `/forgot-password${search}`,
      )
      expect(
        await visitor.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(375)
    }
    await link('Sign in').click()
    await expect(
      visitor.getByRole('heading', { name: 'Sign in' }),
    ).toBeVisible()
    await visitor.getByLabel('Email').fill(email)
    await visitor.getByLabel('Password').fill(password)
    await button(visitor, 'Sign in').click()
    await expect(visitor).toHaveURL(pathname)
  })

  test('a press without them moves nothing', async ({ page }) => {
    let requests = 0
    await page.route(socialPath, (route) => {
      requests++
      return route.abort()
    })
    const terms = page.getByRole('checkbox')
    const outline = () =>
      terms.evaluate((box) => {
        const { outlineStyle, outlineWidth, outlineColor } = getComputedStyle(
          box.parentElement!,
        )
        return outlineStyle === 'none' ? '' : `${outlineWidth} ${outlineColor}`
      })
    const text = 'Agree to the Terms of Service to create an account.'
    for (const size of [
      { width: 375, height: 812 },
      { width: 1280, height: 900 },
    ]) {
      await page.setViewportSize(size)
      for (const name of providers) {
        await page.goto('/sign-up')
        const tops = () =>
          Promise.all(
            providers.map(
              async (each) =>
                (await button(page, `Continue with ${each}`).boundingBox())!.y,
            ),
          )
        await expect(button(page, `Continue with ${name}`)).toBeEnabled()
        const before = await tops()
        expect(await outline()).toBe('')
        await button(page, `Continue with ${name}`).click()
        await expect(message(page)).toHaveText(text)
        expect(await tops()).toEqual(before)
        expect((await message(page).boundingBox())!.y).toBeGreaterThan(
          before[1]!,
        )
        await expect(terms).toBeFocused()
        await expect(terms).toHaveAttribute('aria-invalid', 'true')
        expect(await outline()).toBe('2px rgb(168, 56, 15)')
        await expect(terms).toHaveAccessibleDescription(text)
        await terms.check()
        await expect(message(page)).toHaveCount(0)
        await expect(terms).not.toHaveAttribute('aria-invalid')
        expect(await outline()).toBe('')

        // Sending the form says it below the checkbox, and only there.
        await terms.uncheck()
        await button(page, `Continue with ${name}`).click()
        await button(page, 'Create account').click()
        await expect(message(page)).toHaveText(text)
        expect((await message(page).boundingBox())!.y).toBeLessThan(
          (await tops())[0]!,
        )
        await expect(terms).toHaveAccessibleDescription(text)
      }
    }
    expect(requests).toBe(0)
  })

  test('they have to be agreed to first', async ({ page }) => {
    const sent: unknown[] = []
    await page.route(socialPath, async (route) => {
      sent.push(route.request().postDataJSON())
      await route.fulfill({ json: { redirect: false } })
    })
    await page.goto('/sign-up')
    await button(page, 'Continue with Microsoft').click()
    await expect(message(page)).toHaveText(
      'Agree to the Terms of Service to create an account.',
    )
    await expect(page.getByRole('checkbox')).toBeFocused()
    expect(sent).toEqual([])

    await page.getByRole('checkbox').check()
    await button(page, 'Continue with Microsoft').click()
    await expect
      .poll(() => sent)
      .toMatchObject([
        {
          provider: 'microsoft',
          requestSignUp: true,
          additionalData: { agreeToTerms: true },
        },
      ])
  })

  test('someone without an account keeps the invitation', async ({
    page,
    browser,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Microsoft Team')
    const link = await invite(page, uniqueEmail('invited'))
    const visitor = await newVisitor(browser, cloud)
    await visitor.route(socialPath, (route) =>
      route.fulfill({ json: { redirect: false } }),
    )
    await visitor.goto(link)
    await visitor
      .getByRole('link', { name: 'I already have an account' })
      .click()
    const request = visitor.waitForRequest(socialPath)
    await button(visitor, 'Continue with Microsoft').click()
    const body = (await request).postDataJSON() as {
      requestSignUp?: boolean
      errorCallbackURL: string
    }
    expect(body.requestSignUp).toBeUndefined()

    await visitor.goto(`${body.errorCallbackURL}&error=signup_disabled`)
    await expect(message(visitor)).toHaveText(
      'There is no account for this email address yet. Create an account',
    )
    await visitor.getByRole('link', { name: 'Create an account' }).click()
    await expect(
      visitor.getByText('You are joining Microsoft Team.'),
    ).toBeVisible()
  })
})
