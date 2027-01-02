import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { randomInt } from 'node:crypto'
import { totp } from '../test/totp.ts'
import {
  addTeammate,
  comeBack,
  expect,
  newVisitor,
  password,
  queryDatabase,
  signIn,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const isOff = 'Two-factor sign-in is off.'
const isOn = 'Two-factor sign-in is on.'
const wrongCode = 'That code did not work. Check it and try again.'
const wrongPassword = 'That password did not work. Check it and try again.'
const changeRefused =
  'Someone else is signed in on this browser now, so nothing was changed. Reload this page.'

const section = (page: Page) =>
  page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Two-factor sign-in' }),
  })
const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const alert = (page: Page) =>
  page.locator('main').getByRole('alert').filter({ hasText: /./ })
const codeField = (page: Page) => page.getByLabel('6-digit code')
const heading = (page: Page, name: string) =>
  page.getByRole('heading', { name, level: 1 })

/** So that a test can run many times at once. */
const unique = (company: string) =>
  `${company} ${crypto.randomUUID().slice(0, 8)}`

const openProfile = (page: Page) =>
  page.goto('/dashboard/profile', { waitUntil: 'networkidle' })

/** Comes back to the tab, until the section is fetched again. It is not in the
 * first second after the last time. */
const fetchAgain = (page: Page) =>
  expect(async () => {
    const fetched = page.waitForResponse(
      async (response) =>
        response.url().includes('/_serverFn/') &&
        response.ok() &&
        (await response.text()).includes('hasPassword'),
      { timeout: 1000 },
    )
    await comeBack(page)
    await fetched
  }).toPass()

const appLink = (page: Page) =>
  page.getByRole('link', { name: 'Open in your authenticator app' })

/** Three tries in ten seconds are the limit for one address. */
const fromNewAddress = (page: Page) =>
  page.context().setExtraHTTPHeaders({
    'X-Forwarded-For': `10.3.${randomInt(256)}.${randomInt(1, 255)}`,
  })

/** Six digits that the app does not show around now. */
const otherCode = (key: string) => {
  const near = [-60_000, -30_000, 0, 30_000, 60_000].map((away) =>
    totp(key, Date.now() + away),
  )
  return ['000000', '111111', '222222', '333333', '444444', '555555'].find(
    (code) => !near.includes(code),
  )!
}

async function shownKey(page: Page) {
  await expect(
    page.getByRole('img', { name: 'QR code for your authenticator app' }),
  ).toBeVisible()
  const text = await section(page).locator('code').innerText()
  return text.replaceAll(' ', '')
}

/** From the open profile page. */
async function turnOn(page: Page) {
  await button(page, 'Turn on').click()
  const field = page.getByLabel('Your password')
  if (await field.isVisible()) {
    await field.fill(password)
    await button(page, 'Continue').click()
  }
  const key = await shownKey(page)
  await codeField(page).fill(totp(key))
  await button(page, 'Turn on').click()
  const codes = page.getByRole('list', { name: 'Backup codes' })
  await expect(codes.getByRole('listitem')).toHaveCount(10)
  return { key, codes: await codes.getByRole('listitem').allInnerTexts() }
}

const sessionCookie = async (page: Page) =>
  (await page.context().cookies()).find(({ name }) =>
    name.endsWith('session_token'),
  )?.value

/** Presses "Reports" after the server has made this change, and before its answer
 * is there. */
async function leaveMeanwhile(page: Page, path: string, press: string) {
  const changed = Promise.withResolvers<undefined>()
  const answer = Promise.withResolvers<undefined>()
  await page.route(path, async (route) => {
    const cookies = await page.context().cookies()
    const response = await route.fetch()
    // `fetch` stores the new session. A browser has it only with the answer.
    await page.context().addCookies(cookies)
    changed.resolve(undefined)
    await answer.promise
    await route.fulfill({ response })
  })
  const old = await sessionCookie(page)
  await button(page, press).click()
  await changed.promise
  await page.getByRole('link', { name: 'Reports' }).click()
  await expect(heading(page, 'Reports')).toBeVisible()
  expect(await sessionCookie(page)).toBe(old)
  return async () => {
    answer.resolve(undefined)
    await expect.poll(() => sessionCookie(page)).not.toBe(old)
  }
}

async function signOut(page: Page) {
  await page.getByRole('button', { name: /account menu$/ }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(heading(page, 'Sign in')).toBeVisible()
  await fromNewAddress(page)
}

async function expectNoProblems(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .options({ rules: { 'label-content-name-mismatch': { enabled: true } } })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(violations.map(({ id, help }) => `${id}: ${help}`)).toEqual([])
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0)
}

/** On a computer that prefers dark. HirePug's own pages stay light there. */
async function expectNoProblemsInTheDark(page: Page) {
  await page.emulateMedia({ colorScheme: 'dark' })
  await expectNoProblems(page)
  await page.emulateMedia({ colorScheme: 'light' })
}

test('is turned on, asked for at each sign-in, and turned off', async ({
  page,
}) => {
  test.slow()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const email = await signUpWithCompany(page, 'Tia Owner', 'Two Factor')
  await openProfile(page)
  await expect(section(page)).toContainText(isOff)
  const rows = page
    .getByRole('list', { name: 'Where you are signed in' })
    .getByRole('listitem')
  await expect(rows).toHaveCount(1)

  // Cancel gives the focus back.
  await button(page, 'Turn on').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('Your password')).toBeFocused()
  await button(page, 'Cancel').click()
  await expect(button(page, 'Turn on')).toBeFocused()

  // With the keyboard only. A failure changes nothing, and is gone at the next
  // try.
  await page.keyboard.press('Enter')
  await page.keyboard.type('wrong password')
  await page.keyboard.press('Enter')
  await expect(alert(page)).toHaveText(wrongPassword)
  await page.getByLabel('Your password').fill(password)
  await page.keyboard.press('Enter')
  const intro = section(page).getByText(/^Scan this QR code/)
  await expect(intro).toBeFocused()
  await expect(alert(page)).toHaveCount(0)
  const oldKey = await shownKey(page)

  // Leaving leaves it off, and the next key is a new one.
  await openProfile(page)
  await expect(section(page)).toContainText(isOff)
  await button(page, 'Turn on').click()
  await page.getByLabel('Your password').fill(password)
  await page.keyboard.press('Enter')
  const key = await shownKey(page)
  expect(key).not.toBe(oldKey)
  // Only for a finger.
  await expect(appLink(page)).toHaveCount(0)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await button(page, 'Copy key').click()
  await expect(page.getByText('Copied the key')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(key)
  await codeField(page).fill('12 34')
  await page.keyboard.press('Enter')
  await expect(
    page.getByText('Enter the 6 digits that the app shows.'),
  ).toBeVisible()
  await codeField(page).fill(otherCode(key))
  await page.keyboard.press('Enter')
  await expect(alert(page)).toHaveText(wrongCode)

  await page.setViewportSize({ width: 375, height: 700 })
  await expectNoProblems(page)
  await expectNoProblemsInTheDark(page)
  await page.setViewportSize({ width: 1280, height: 720 })

  // As the app shows it, with a space.
  await codeField(page).fill(totp(key).replace(/^.../, '$& '))
  await page.keyboard.press('Enter')
  await expect(
    section(page).getByText(/^Two-factor sign-in is on/),
  ).toBeFocused()
  const list = page.getByRole('list', { name: 'Backup codes' })
  await expect(list.getByRole('listitem')).toHaveCount(10)
  const codes = await list.getByRole('listitem').allInnerTexts()
  await button(page, 'Copy backup codes').click()
  await expect(page.getByText('Copied the backup codes')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    codes.join('\n'),
  )
  await expectNoProblems(page)
  // This browser has a new session, in place of the old one.
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('This device')
  await button(page, 'Done').click()
  await expect(section(page)).toContainText(isOn)
  await expect(button(page, 'Get new backup codes')).toBeFocused()
  await expectNoProblems(page)
  await openProfile(page)
  await expect(section(page)).toContainText(isOn)
  await expect(rows).toHaveCount(1)

  // A code, with the page that was asked for after it.
  await signOut(page)
  await page.goto('/dashboard/profile')
  await expect(page).toHaveURL('/sign-in?redirect=%2Fdashboard%2Fprofile')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await button(page, 'Sign in').click()
  await expect(heading(page, 'Enter your code')).toBeVisible()
  await expect(page).toHaveTitle('Enter your code · HirePug')
  await expect(codeField(page)).toBeFocused()
  await expect(codeField(page)).toHaveAttribute('autocomplete', 'one-time-code')
  await page.keyboard.type(otherCode(key))
  await page.keyboard.press('Enter')
  await expect(alert(page)).toHaveText(wrongCode)
  await codeField(page).fill(totp(key))
  await page.keyboard.press('Enter')
  await expect(heading(page, 'My profile')).toBeVisible()

  // A backup code, which works once.
  for (const works of [true, false]) {
    await signOut(page)
    await signIn(page, email)
    await button(page, 'Use a backup code instead').click()
    await expect(
      page.getByText('Enter one of your backup codes. Each one works once.'),
    ).toBeVisible()
    const field = page.getByLabel('Backup code')
    await expect(field).toBeFocused()
    await field.fill(` ${codes[0]} `)
    await button(page, 'Sign in').click()
    if (works) await expect(heading(page, 'Home')).toBeVisible()
  }
  await expect(alert(page)).toHaveText(
    'That backup code did not work. Each one works once.',
  )
  await button(page, 'Use a code from the app instead').click()
  await expect(alert(page)).toHaveCount(0)
  await expect(codeField(page)).toBeFocused()
  await codeField(page).fill(totp(key))
  await button(page, 'Sign in').click()
  await expect(heading(page, 'Home')).toBeVisible()

  // New codes, and then off.
  await openProfile(page)
  await button(page, 'Get new backup codes').click()
  await page.getByLabel('Your password').fill(password)
  await button(page, 'Get new backup codes').click()
  await expect(list.getByRole('listitem')).toHaveCount(10)
  expect(await list.innerText()).not.toContain(codes[1])
  await button(page, 'Done').click()
  await button(page, 'Turn off').click()
  await button(page, 'Cancel').click()
  await expect(button(page, 'Turn off')).toBeFocused()
  await page.keyboard.press('Enter')
  await page.keyboard.type(password)
  await page.keyboard.press('Enter')
  await expect(section(page)).toContainText(isOff)
  await expect(button(page, 'Turn on')).toBeFocused()
  await expect(rows).toHaveCount(1)
  await signOut(page)
  await signIn(page, email)
  await expect(heading(page, 'Home')).toBeVisible()
})

test('nothing opens before the code, and tries run out', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  const email = await signUpWithCompany(page, 'Tim Owner', 'Waiting Code')
  const asked: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/_serverFn/') && request.method() === 'GET')
      asked.push(request.url())
  })
  await openProfile(page)
  const { key } = await turnOn(page)
  await button(page, 'Done').click()
  await page.goto('/dashboard')
  await page.getByRole('link', { name: 'Jobs', exact: true }).click()
  await expect(heading(page, 'Jobs')).toBeVisible()
  // The page for a code goes on when there is nothing to ask.
  await page.goto('/two-factor?redirect=/dashboard/reports')
  await expect(heading(page, 'Reports')).toBeVisible()

  const visitor = await newVisitor(browser, baseURL)
  await visitor.emulateMedia({ reducedMotion: 'reduce' })
  await visitor.goto('/two-factor?redirect=/dashboard/jobs')
  await expect(heading(visitor, 'Sign in')).toBeVisible()
  await expect(visitor).toHaveURL('/sign-in?redirect=%2Fdashboard%2Fjobs')
  await signIn(visitor, email)
  await expect(heading(visitor, 'Enter your code')).toBeVisible()
  await expect(
    visitor.getByText(
      'No phone and no backup codes? Ask whoever runs this HirePug.',
    ),
  ).toBeVisible()
  await visitor.setViewportSize({ width: 375, height: 700 })
  await expectNoProblems(visitor)
  await expectNoProblemsInTheDark(visitor)

  // Not signed in yet.
  let refused = 0
  for (const url of new Set(asked)) {
    const { status } = await visitor.evaluate(async (address) => {
      const response = await fetch(address, {
        headers: { 'x-tsr-serverFn': 'true' },
      })
      return { status: response.status }
    }, url)
    if (status === 401) refused++
  }
  expect(refused).toBeGreaterThan(2)
  const other = await visitor.context().newPage()
  await other.goto('/dashboard')
  await expect(heading(other, 'Sign in')).toBeVisible()
  await other.close()

  // Without a connection, the page stays for another try.
  const path = '**/api/auth/two-factor/verify-totp'
  await visitor.route(path, (route) => route.abort())
  await codeField(visitor).fill(totp(key))
  await button(visitor, 'Sign in').click()
  await expect(alert(visitor)).toHaveText(
    'HirePug could not be reached. Check your connection and try again.',
  )
  await visitor.unroute(path)

  for (const text of [
    wrongCode,
    wrongCode,
    wrongCode,
    'Too many tries. Wait a few seconds and try again.',
  ]) {
    const answered = visitor.waitForResponse(path)
    await codeField(visitor).fill(otherCode(key))
    await button(visitor, 'Sign in').click()
    await answered
    await expect(alert(visitor)).toHaveText(text)
  }
  await fromNewAddress(visitor)
  await button(visitor, 'Sign in').click()
  await expect(alert(visitor)).toHaveText(wrongCode)
  await button(visitor, 'Sign in').click()
  await expect(alert(visitor)).toHaveText(
    'Please sign in again to get a new try.',
  )
  await expect(button(visitor, 'Sign in')).toBeFocused()
  await visitor.getByRole('link', { name: 'sign in again' }).click()
  await expect(heading(visitor, 'Sign in')).toBeVisible()

  // The next wrong codes end in a wait.
  await queryDatabase(
    'open',
    `update two_factor set failed_verification_count = 9 where user_id =
       (select id from "user" where email = $1)`,
    [email],
  )
  await fromNewAddress(visitor)
  await visitor.getByLabel('Email').fill(email)
  await visitor.getByLabel('Password').fill(password)
  await button(visitor, 'Sign in').click()
  await codeField(visitor).fill(otherCode(key))
  await button(visitor, 'Sign in').click()
  await expect(alert(visitor)).toHaveText(wrongCode)
  await codeField(visitor).fill(totp(key))
  await button(visitor, 'Sign in').click()
  await expect(alert(visitor)).toHaveText(
    'Too many wrong codes. Wait 15 minutes and sign in again.',
  )
  await visitor.getByRole('link', { name: 'Back to sign in' }).click()
  await expect(heading(visitor, 'Sign in')).toBeVisible()
})

test('someone without a password confirms with a code', async ({ page }) => {
  const email = await signUpWithCompany(page, 'Gia Owner', 'No Password')
  // As for someone who only uses Google.
  await queryDatabase(
    'open',
    `update account set password = null where user_id =
       (select id from "user" where email = $1)`,
    [email],
  )
  await openProfile(page)
  const { key, codes } = await turnOn(page)
  await button(page, 'Done').click()

  const field = page.getByLabel('Code from your app, or a backup code')
  await button(page, 'Get new backup codes').click()
  await expect(field).toBeFocused()
  await button(page, 'Get new backup codes').click()
  await expect(page.getByText('Enter a code.')).toBeVisible()
  await field.fill('nothing')
  await button(page, 'Get new backup codes').click()
  await expect(alert(page)).toHaveText(wrongCode)
  await field.fill(codes[0]!)
  await button(page, 'Get new backup codes').click()
  await expect(page.getByText(codes[1]!)).toHaveCount(0)
  await expect(
    page.getByRole('list', { name: 'Backup codes' }).getByRole('listitem'),
  ).toHaveCount(10)
  await button(page, 'Done').click()
  await button(page, 'Turn off').click()
  await field.fill(totp(key))
  await button(page, 'Turn off').click()
  await expect(section(page)).toContainText(isOff)
})

test('a page opens while it is being turned on', async ({ page }) => {
  await signUpWithCompany(page, 'Lena Owner', unique('Leaves While Turning On'))
  await openProfile(page)
  await button(page, 'Turn on').click()
  await page.getByLabel('Your password').fill(password)
  await button(page, 'Continue').click()
  await codeField(page).fill(totp(await shownKey(page)))

  const letThrough = await leaveMeanwhile(
    page,
    '**/api/auth/two-factor/verify-totp',
    'Turn on',
  )
  await letThrough()
  await expect(
    page.getByText('Two-factor sign-in is on, but you left'),
  ).toBeVisible()
  await expect(heading(page, 'Reports')).toBeVisible()
  await openProfile(page)
  await expect(section(page)).toContainText(isOn)
})

test('a page opens while it is being turned off, also in another tab', async ({
  page,
}) => {
  const email = await signUpWithCompany(
    page,
    'Lars Owner',
    unique('Leaves While Turning Off'),
  )
  await openProfile(page)
  await turnOn(page)
  // As if it was on for longer. Within 30 seconds the new session stays.
  await queryDatabase(
    'open',
    `update session set expires_at = now() where expires_at < now() + interval '1 minute'
       and user_id = (select id from "user" where email = $1)`,
    [email],
  )
  await button(page, 'Done').click()
  await button(page, 'Turn off').click()
  await page.getByLabel('Your password').fill(password)

  const letThrough = await leaveMeanwhile(
    page,
    '**/api/auth/two-factor/disable',
    'Turn off',
  )
  const other = await page.context().newPage()
  await openProfile(other)
  await expect(section(other)).toContainText(isOff)
  await expect(other.getByText('This device')).toHaveCount(1)
  await expect(
    other.getByText('You are not signed in anywhere else.'),
  ).toBeVisible()
  await letThrough()
  await expect(page.getByText('Two-factor sign-in is off')).toBeVisible()
  await expect(heading(page, 'Reports')).toBeVisible()
  await openProfile(page)
  await expect(section(page)).toContainText(isOff)
})

test('another tab, a lost answer and leaving show how things are', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Tara Owner', unique('Two Factor Tabs'))
  await openProfile(page)
  const other = await page.context().newPage()
  await openProfile(other)
  for (const tab of [page, other]) {
    await button(tab, 'Turn on').click()
    await tab.getByLabel('Your password').fill(password)
  }

  // On in one tab. The other one says so at its next step.
  await button(page, 'Continue').click()
  const key = await shownKey(page)
  await codeField(page).fill(totp(key))
  await button(page, 'Turn on').click()
  await button(page, 'Done').click()
  await button(other, 'Continue').click()
  await expect(section(other)).toContainText(isOn)
  await expect(other.locator('[data-sonner-toast]')).toHaveText(
    /^Two-factor sign-in is on\./,
  )
  await expect(button(other, 'Get new backup codes')).toBeFocused()

  // Off, and on another page by the time it is.
  const path = '**/api/auth/two-factor/disable'
  const answer = Promise.withResolvers<undefined>()
  await other.route(path, async (route) => {
    const response = await route.fetch()
    await answer.promise
    await route.fulfill({ response })
  })
  await button(other, 'Turn off').click()
  await other.getByLabel('Your password').fill(password)
  const sent = other.waitForRequest(path)
  await button(other, 'Turn off').click()
  await expect(button(other, 'Turn off')).toBeDisabled()
  await sent
  await other.getByRole('link', { name: 'Reports' }).click()
  await expect(heading(other, 'Reports')).toBeVisible()
  answer.resolve(undefined)
  await expect(other.getByText('Two-factor sign-in is off')).toBeVisible()
  await expect(heading(other, 'Reports')).toBeVisible()

  // It was turned on, but the answer got lost.
  await openProfile(page)
  const verify = '**/api/auth/two-factor/verify-totp'
  await page.route(verify, async (route) => {
    const response = await route.fetch()
    // The browser gets the new session, but not the codes.
    await page.context().addCookies(
      response
        .headersArray()
        .filter(({ name }) => name.toLowerCase() === 'set-cookie')
        .map(({ value }) => /^([^=]+)=([^;]*)/.exec(value)!)
        .map(([, name, value]) => ({
          name: name!,
          value: value!,
          url: page.url(),
          httpOnly: true,
          sameSite: 'Lax' as const,
        })),
    )
    await route.abort()
  })
  await button(page, 'Turn on').click()
  await page.getByLabel('Your password').fill(password)
  await button(page, 'Continue').click()
  await codeField(page).fill(totp(await shownKey(page)))
  await button(page, 'Turn on').click()
  await expect(section(page)).toContainText(isOn)
  await expect(
    page.getByText('For backup codes, press "Get new backup codes".'),
  ).toBeVisible()
})

test('the backup codes show, also when it says "on" before they are there', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Cora Owner', 'Codes On Their Way')
  await openProfile(page)
  await button(page, 'Turn on').click()
  await page.getByLabel('Your password').fill(password)
  await button(page, 'Continue').click()
  await codeField(page).fill(totp(await shownKey(page)))

  const path = '**/api/auth/two-factor/verify-totp'
  const fetched = Promise.withResolvers<undefined>()
  const answer = Promise.withResolvers<undefined>()
  await page.route(path, async (route) => {
    const response = await route.fetch()
    fetched.resolve(undefined)
    await answer.promise
    await route.fulfill({ response })
  })
  await button(page, 'Turn on').click()
  await fetched.promise
  await fetchAgain(page)
  await expect(button(page, 'Turn on')).toBeDisabled()
  answer.resolve(undefined)
  const codes = page.getByRole('list', { name: 'Backup codes' })
  await expect(codes.getByRole('listitem')).toHaveCount(10)
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
})

test('backup codes go away once they stop working in another tab', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Otto Owner', 'Old Backup Codes')
  await openProfile(page)
  await turnOn(page)
  const other = await page.context().newPage()
  await openProfile(other)
  const codes = (tab: Page) => tab.getByRole('list', { name: 'Backup codes' })
  const replaced = page.getByText(
    'Those backup codes no longer work. New ones were made in another tab.',
  )

  // New ones.
  await button(other, 'Get new backup codes').click()
  await other.getByLabel('Your password').fill(password)
  await button(other, 'Get new backup codes').click()
  await expect(codes(other).getByRole('listitem')).toHaveCount(10)
  await expect(replaced).toBeVisible()
  await expect(codes(page)).toHaveCount(0)
  await expect(section(page)).toContainText(isOn)
  await expect(button(page, 'Get new backup codes')).toBeFocused()

  // Off. The tab learns of it when someone comes back.
  await button(page, 'Get new backup codes').click()
  await page.getByLabel('Your password').fill(password)
  await button(page, 'Get new backup codes').click()
  await expect(codes(page).getByRole('listitem')).toHaveCount(10)
  await expect(replaced).toHaveCount(0)
  await expect(codes(other)).toHaveCount(0)
  await button(other, 'Turn off').click()
  await other.getByLabel('Your password').fill(password)
  await button(other, 'Turn off').click()
  await expect(section(other)).toContainText(isOff)
  await fetchAgain(page)
  await expect(section(page)).toContainText(isOff)
  await expect(codes(page)).toHaveCount(0)
  await expect(
    page.getByText('Two-factor sign-in is off', { exact: true }),
  ).toBeVisible()
  await expect(button(page, 'Turn on')).toBeFocused()

  // Off and on again, before the tab learns of it.
  await turnOn(page)
  await openProfile(other)
  await button(other, 'Turn off').click()
  await other.getByLabel('Your password').fill(password)
  await button(other, 'Turn off').click()
  await expect(section(other)).toContainText(isOff)
  await turnOn(other)
  await expect(replaced).toBeVisible()
  await expect(codes(page)).toHaveCount(0)
  await expect(section(page)).toContainText(isOn)
})

test.describe('with a finger', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true })

  test('the key opens in the authenticator app', async ({ page }) => {
    await signUpWithCompany(page, 'Fay Owner', 'Same Phone')
    await openProfile(page)
    await button(page, 'Turn on').click()
    await page.getByLabel('Your password').fill(password)
    await button(page, 'Continue').click()
    const key = await shownKey(page)
    await expect(appLink(page)).toBeVisible()
    const uri = new URL((await appLink(page).getAttribute('href'))!)
    expect(uri.protocol).toBe('otpauth:')
    expect(uri.searchParams.get('secret')).toBe(key)
    await expectNoProblems(page)

    // Back from the app.
    await fetchAgain(page)
    expect(await shownKey(page)).toBe(key)
    await codeField(page).fill(totp(key))
    await button(page, 'Turn on').click()
    await expect(
      page.getByRole('list', { name: 'Backup codes' }).getByRole('listitem'),
    ).toHaveCount(10)
  })
})

test('a page of someone who is no longer signed in here changes nothing', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Ada Owner', 'Shared Two Factor')
  const mate = await addTeammate(page, browser, 'Bea Mate')
  await openProfile(mate)
  // A plain member has it too.
  await expect(section(mate)).toContainText(isOff)
  await openProfile(page)
  await button(page, 'Turn on').click()
  await page.getByLabel('Your password').fill(password)

  // Bea signs in on Ada's browser.
  const cookies = await mate.context().cookies()
  await page.context().addCookies(cookies)
  await button(page, 'Continue').click()
  await expect(
    section(page).getByText(
      new RegExp(
        `^(${changeRefused}|Someone else is signed in on this browser now\\. Reload this page\\.)$`,
      ),
    ),
  ).toBeVisible()
  await openProfile(mate)
  await expect(section(mate)).toContainText(isOff)
  expect(
    await queryDatabase(
      'open',
      `select 1 from two_factor join member using (user_id)
       join organization on organization.id = organization_id
       where organization.name = $1`,
      ['Shared Two Factor'],
    ),
  ).toEqual([])
})

test.describe('on HirePug Cloud', () => {
  test.use({ baseURL: 'http://localhost:3105' })

  test('works in a read-only company, and says whom to write to', async ({
    page,
  }) => {
    const email = await signUpWithCompany(page, 'Cleo Owner', 'Lapsed Codes')
    await queryDatabase(
      'billing',
      `update subscription set trial_ends_at = now() - interval '1 minute'
       where organization_id = (select id from organization where name = $1)`,
      ['Lapsed Codes'],
    )
    await openProfile(page)
    await expect(page.getByText(/This account is read-only/)).toBeVisible()
    const { key } = await turnOn(page)
    await signOut(page)
    await signIn(page, email)
    await expect(
      page.getByText(
        'No phone and no backup codes? Write to mohit@hirepug.com.',
      ),
    ).toBeVisible()
    await codeField(page).fill(totp(key))
    await button(page, 'Sign in').click()
    await expect(heading(page, 'Home')).toBeVisible()
  })
})
