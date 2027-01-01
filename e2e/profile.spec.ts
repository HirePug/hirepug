import type { Browser, Page, Request } from '@playwright/test'
import {
  addTeammate,
  expect,
  newVisitor,
  queryDatabase,
  signIn,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const everywhere = 'Sign out everywhere else'
const alone = 'You are not signed in anywhere else.'

const list = (page: Page) =>
  page.getByRole('list', { name: 'Where you are signed in' })
const rows = (page: Page) => list(page).getByRole('listitem')
const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const toasts = (page: Page) => page.locator('[data-sonner-toast]')
/** In the dialog that is open. */
const answer = (page: Page, name: string) =>
  page.getByRole('alertdialog').getByRole('button', { name, exact: true })

/** Opens the profile once React is ready. */
const open = (page: Page) =>
  page.goto('/dashboard/profile', { waitUntil: 'networkidle' })

/** The same person in a browser of their own. */
async function signInElsewhere(
  browser: Browser,
  baseURL: string | undefined,
  email: string,
) {
  const other = await newVisitor(browser, baseURL)
  await signIn(other, email)
  await expect(other.getByRole('heading', { name: 'Home' })).toBeVisible()
  return other
}

async function expectSignedIn(page: Page, signedIn: boolean) {
  await page.goto('/dashboard/profile')
  await expect(
    page.getByRole('heading', {
      name: signedIn ? 'My profile' : 'Sign in',
      level: 1,
    }),
  ).toBeVisible()
}

test('signing out everywhere else signs out the other browser', async ({
  page,
  browser,
  baseURL,
}) => {
  const email = await signUpWithCompany(page, 'Olga Owner', 'Two Browsers')
  const asked: { request: Request; text: Promise<string> }[] = []
  page.on('response', (response) => {
    if (!response.url().includes('/_serverFn/')) return
    // Read at once: it is gone when the next page opens.
    const text = response.text().catch(() => '')
    asked.push({ request: response.request(), text })
  })
  await page.getByRole('button', { name: /account menu$/ }).click()
  await page.getByRole('menuitem', { name: 'My profile' }).click()
  await expect(page).toHaveURL('/dashboard/profile')
  await expect(page).toHaveTitle('My profile · HirePug')
  await expect(rows(page)).toHaveCount(1)
  await expect(rows(page)).toContainText(
    /^Chrome on \w+This deviceIP address10\.0\.\d+\.\d+Signed in\d+ \w+ \d{4}, \d\d:\d\dLast used\d+ \w+ \d{4}, \d\d:\d\d$/,
  )
  await expect(rows(page).getByRole('button')).toHaveCount(0)
  await expect(page.getByText(alone)).toBeVisible()
  await expect(button(page, everywhere)).toHaveCount(0)

  const other = await signInElsewhere(browser, baseURL, email)
  for (const tab of [page, other]) {
    await open(tab)
    await expect(rows(tab)).toHaveCount(2)
    await expect(rows(tab).first()).toContainText('This device')
    await expect(tab.getByText('This device')).toHaveCount(1)
    await expect(rows(tab).first().getByRole('button')).toHaveCount(0)
  }

  // Cancel ends nothing, and gives the focus back.
  for (const name of [everywhere, /^Sign out Chrome on \w+, 2 of 2$/]) {
    const opener = page.getByRole('button', { name, exact: true })
    await opener.focus()
    await page.keyboard.press('Enter')
    await expect(answer(page, 'Cancel')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await expect(opener).toBeFocused()
  }
  await expectSignedIn(other, true)

  // Also one that began after the page was opened.
  const late = await signInElsewhere(browser, baseURL, email)
  await button(page, everywhere).click()
  await answer(page, everywhere).click()
  await expect(toasts(page)).toHaveText(['Signed out everywhere else'])
  await expect(rows(page)).toHaveCount(1)
  await expect(page.getByText(alone)).toBeVisible()
  await expect(list(page)).toBeFocused()
  await expectSignedIn(other, false)
  await expectSignedIn(late, false)
  await expectSignedIn(page, true)
  await expect(rows(page)).toHaveCount(1)

  // No tokens in the page or in an answer, and no answer without signing in.
  const [{ token }] = (await queryDatabase<{ token: string }>(
    'open',
    `select token from session join "user" on "user".id = user_id
     where email = $1`,
    [email],
  )) as [{ token: string }]
  expect(await page.content()).not.toContain(token)
  const answers = await Promise.all(
    asked.map(async ({ request, text }) => ({ request, text: await text })),
  )
  for (const { text } of answers) expect(text).not.toContain(token)
  const behindPage = answers.filter(
    ({ request, text }) =>
      text.includes('ipAddress') || request.method() === 'POST',
  )
  expect(new Set(behindPage.map(({ request }) => request.method()))).toEqual(
    new Set(['GET', 'POST']),
  )
  for (const { request } of behindPage) {
    const { cookie: _, ...headers } = await request.allHeaders()
    const refused = await other.request.fetch(request.url(), {
      method: request.method(),
      headers: Object.fromEntries(
        Object.entries(headers).filter(([name]) => !name.startsWith(':')),
      ),
      data: request.postData() ?? undefined,
    })
    expect(refused.status()).toBe(401)
  }
})

test('signing out one browser leaves the others, also after a failure', async ({
  page,
  browser,
  baseURL,
}) => {
  const email = await signUpWithCompany(page, 'Olga Owner', 'Three Browsers')
  const second = await signInElsewhere(browser, baseURL, email)
  const third = await signInElsewhere(browser, baseURL, email)
  const ip = '2001:db8:85a3:1234::/64'
  // The third was used last, so it stands above the second.
  await queryDatabase(
    'open',
    `update session set ip_address = $2, updated_at = now() - interval '2 hours'
     where id = (
       select session.id from session join "user" on "user".id = user_id
       where email = $1 order by session.created_at offset 1 limit 1
     )`,
    [email, '2001:0db8:85a3:1234:0000:0000:0000:0000'],
  )
  await page.setViewportSize({ width: 375, height: 667 })
  await open(page)
  await expect(rows(page)).toHaveCount(3)
  await expect(rows(page).last()).toContainText(ip)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  )

  const signOut = page.getByRole('button', { name: /^Sign out .*, 3 of 3$/ })
  const confirm = async () => {
    await signOut.click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toContainText(ip)
    // The address stays inside the dialog.
    expect(
      await dialog.evaluate((box) => box.scrollWidth - box.clientWidth),
    ).toBe(0)
    await answer(page, 'Sign out').click()
  }
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.fallback(),
  )
  await confirm()
  await expect(toasts(page)).toHaveText([
    'HirePug could not be reached. Check your connection and try again.',
  ])
  await expect(rows(page)).toHaveCount(3)
  await expect(signOut).toBeFocused()
  await page.unroute('**/_serverFn/**')
  await confirm()
  await expect(toasts(page)).toHaveText(['Signed out'])
  // Not only a moment later.
  expect(await rows(page).count()).toBe(2)
  await expect(list(page)).toBeFocused()
  await expectSignedIn(second, false)
  await expectSignedIn(third, true)

  // It ends by itself before the click.
  await open(page)
  await third.getByRole('button', { name: /account menu$/ }).click()
  await third.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(third.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await page.getByRole('button', { name: /^Sign out .*, 2 of 2$/ }).click()
  await answer(page, 'Sign out').click()
  await expect(toasts(page)).toHaveText(['Signed out'])
  await expect(rows(page)).toHaveCount(1)
  await expect(page.getByText(alone)).toBeVisible()
})

const sessionsOf = async (email: string) =>
  (
    await queryDatabase<{ id: string }>(
      'open',
      `select session.id from session join "user" on "user".id = user_id
       where email = $1 order by session.id`,
      [email],
    )
  ).map(({ id }) => id)

const signatureOf = async (email: string) =>
  (
    await queryDatabase<{ email_signature: string }>(
      'open',
      'select email_signature from "user" where email = $1',
      [email],
    )
  )[0]!.email_signature

test('a page of someone who is no longer signed in here changes nothing', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  const loadRefused =
    'Someone else is signed in on this browser now. Reload this page.'
  const changeRefused =
    'Someone else is signed in on this browser now, so nothing was changed. Reload this page.'
  const ada = await signUpWithCompany(page, 'Ada Owner', 'Shared Browser')
  await addTeammate(page, browser, 'Bea Mate')
  const [{ email: bea }] = (await queryDatabase<{ email: string }>(
    'open',
    `select email from "user" join member on user_id = "user".id
     join organization on organization.id = organization_id
     where organization.name = $1 and role = 'member'`,
    ['Shared Browser'],
  )) as [{ email: string }]
  await queryDatabase(
    'open',
    `update "user" set email_signature = name where email in ($1, $2)`,
    [ada, bea],
  )
  await signInElsewhere(browser, baseURL, ada)
  // Its address tells the rows of the two apart.
  await queryDatabase(
    'open',
    `update session set ip_address = '9.9.9.9' from "user"
     where "user".id = user_id and email = $1`,
    [bea],
  )

  /** Where the list was. The other parts of the page can say it too. */
  const refusal = (tab: Page) =>
    tab
      .locator('section')
      .filter({ hasText: 'Where you are signed in' })
      .getByText(loadRefused)
  const signature = (tab: Page) => tab.getByLabel('Signature')
  const openTab = async (path = '/dashboard/profile') => {
    const tab = await page.context().newPage()
    await tab.goto(path, { waitUntil: 'networkidle' })
    return tab
  }
  const openFromMenu = async (tab: Page) => {
    await tab.getByRole('button', { name: /account menu$/ }).click()
    await tab.getByRole('menuitem', { name: 'My profile' }).click()
  }
  /** Comes back to a tab. Playwright's are always visible, so tell it. */
  const comeBack = (tab: Page) =>
    tab.evaluate(() =>
      window.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
    )
  const other = await openTab('/dashboard')
  const signInHere = async (email: string) => {
    await other.getByRole('button', { name: /account menu$/ }).click()
    await other.getByRole('menuitem', { name: 'Sign out' }).click()
    await expect(other.getByRole('heading', { name: 'Sign in' })).toBeVisible()
    await signIn(other, email)
    await expect(other.getByRole('heading', { name: 'Home' })).toBeVisible()
  }
  /** Presses a button, which the server must refuse. */
  const refusedPress = async (tab: Page, name: string) => {
    const answered = tab.waitForResponse(
      (response) => response.request().method() === 'POST',
    )
    if (name === 'Save') await button(tab, name).click()
    else await answer(tab, name).click()
    expect((await answered).status()).toBe(409)
  }

  const oneRow = await openTab()
  const allRows = await openTab()
  const typed = await openTab()
  const back = await openTab()
  const home = await openTab('/dashboard')
  // This one has the profile in memory.
  const visited = await openTab()
  await visited.getByRole('link', { name: 'Home', exact: true }).click()
  await expect(visited.getByRole('heading', { name: 'Home' })).toBeVisible()
  await signature(typed).fill('Typed by Ada')
  await button(back, everywhere).focus()

  await signInHere(bea)
  const before = [await sessionsOf(ada), await sessionsOf(bea)]
  expect(before.map(({ length }) => length)).toEqual([1, 2])

  await oneRow.getByRole('button', { name: /^Sign out .*, 2 of 2$/ }).click()
  await refusedPress(oneRow, 'Sign out')
  await expect(toasts(oneRow)).toHaveText([changeRefused])
  await button(allRows, everywhere).click()
  await refusedPress(allRows, everywhere)
  await expect(toasts(allRows)).toHaveText([changeRefused])
  await refusedPress(typed, 'Save')
  await expect(typed.getByRole('alert').getByText(changeRefused)).toBeVisible()
  await expect(signature(typed)).toHaveValue('Typed by Ada')
  expect([await sessionsOf(ada), await sessionsOf(bea)]).toEqual(before)
  expect(await signatureOf(ada)).toBe('Ada Owner')
  expect(await signatureOf(bea)).toBe('Bea Mate')

  await comeBack(back)
  for (const tab of [oneRow, allRows, back]) {
    await expect(refusal(tab)).toBeVisible({ timeout: 2000 })
    await expect(list(tab)).toHaveCount(0)
    await expect(button(tab, everywhere)).toHaveCount(0)
    await expect(tab.getByText('9.9.9.9')).toHaveCount(0)
    await expect(signature(tab)).toHaveValue('Ada Owner')
  }
  await expect(refusal(back)).toBeFocused()

  for (const tab of [home, visited]) {
    await openFromMenu(tab)
    await expect(
      tab.getByRole('heading', { name: 'You can’t open this page' }),
    ).toBeVisible()
    await expect(tab.getByText(loadRefused)).toBeVisible()
    await expect(tab.getByText(/9\.9\.9\.9|Bea Mate/)).toHaveCount(0)
  }

  // Ada is back, so her old tabs work again.
  await signInHere(ada)
  await button(typed, 'Save').click()
  await expect(typed.getByText('Signature saved')).toBeVisible()
  expect(await signatureOf(ada)).toBe('Typed by Ada')
  await comeBack(back)
  await expect(rows(back)).toHaveCount(2)
  await expect(list(back)).toBeFocused()
  await comeBack(oneRow)
  await signInElsewhere(browser, baseURL, ada)
  await comeBack(allRows)
  await expect(rows(allRows)).toHaveCount(3)
  await oneRow.getByRole('button', { name: /^Sign out .*, 2 of \d$/ }).click()
  await answer(oneRow, 'Sign out').click()
  await expect(toasts(oneRow).last()).toHaveText('Signed out')
  expect(await sessionsOf(ada)).toHaveLength(2)
  await button(allRows, everywhere).click()
  await answer(allRows, everywhere).click()
  await expect(toasts(allRows).last()).toHaveText('Signed out everywhere else')
  expect(await sessionsOf(ada)).toHaveLength(1)

  // After a reload, it is the page of whoever is signed in.
  await signInHere(bea)
  await signInElsewhere(browser, baseURL, bea)
  await back.reload({ waitUntil: 'networkidle' })
  await expect(rows(back)).toHaveCount(3)
  await expect(signature(back)).toHaveValue('Bea Mate')
  await signature(back).fill('Typed by Bea')
  await button(back, 'Save').click()
  await expect(back.getByText('Signature saved')).toBeVisible()
  await back.getByRole('button', { name: /^Sign out .*, 3 of 3$/ }).click()
  await answer(back, 'Sign out').click()
  await expect(rows(back)).toHaveCount(2)
  await button(back, everywhere).click()
  await answer(back, everywhere).click()
  await expect(rows(back)).toHaveCount(1)
  expect(await signatureOf(bea)).toBe('Typed by Bea')
})

test('an action that fails says so at once', async ({
  page,
  browser,
  baseURL,
}) => {
  const email = await signUpWithCompany(page, 'Olga Owner', 'Ended Session')
  await signInElsewhere(browser, baseURL, email)
  await open(page)
  const settings = await page.context().newPage()
  await settings.goto('/dashboard/notifications', { waitUntil: 'networkidle' })
  await queryDatabase(
    'open',
    `delete from session using "user" where "user".id = user_id and email = $1`,
    [email],
  )
  const expectRefusal = async (tab: Page, press: () => Promise<void>) => {
    const refused = tab.waitForResponse((response) => response.status() === 401)
    await press()
    await refused
    await expect(toasts(tab)).toHaveText(['Sign in to continue.'], {
      timeout: 1000,
    })
  }
  await page.getByRole('button', { name: /^Sign out .*, 2 of 2$/ }).click()
  await expectRefusal(page, () => answer(page, 'Sign out').click())
  await expectRefusal(settings, () =>
    settings.getByRole('switch').first().click(),
  )
})

test('an action that works says when the page could not be updated', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  const email = await signUpWithCompany(page, 'Olga Owner', 'Lost Updates')
  await addTeammate(page, browser, 'Mia Mate')
  await queryDatabase(
    'open',
    `update member set role = 'admin' from organization
     where organization.id = organization_id and name = $1 and role = 'member'`,
    ['Lost Updates'],
  )
  await signInElsewhere(browser, baseURL, email)
  const team = await page.context().newPage()
  await team.goto('/settings/team', { waitUntil: 'networkidle' })
  await open(page)
  for (const tab of [page, team]) {
    await tab.route('**/_serverFn/**', (route) =>
      route.request().method() === 'GET' ? route.abort() : route.fallback(),
    )
  }
  await page.getByRole('button', { name: /^Sign out .*, 2 of 2$/ }).click()
  await answer(page, 'Sign out').click()
  await team.getByRole('combobox', { name: 'Role of Mia Mate' }).click()
  await team.getByRole('option', { name: 'Member' }).click()
  // The page asks a few times first.
  await expect(toasts(page)).toHaveText(
    [
      'Signed out. This page could not be updated. Reload it to see the change.',
    ],
    { timeout: 15_000 },
  )
  await expect(rows(page)).toHaveCount(2)
  await expect(toasts(team)).toHaveText(
    [
      'Mia Mate is now Member. They now see only the jobs they are on. This page could not be updated. Reload it to see the change.',
    ],
    { timeout: 15_000 },
  )
  expect(await sessionsOf(email)).toHaveLength(1)
})

test('a device and an address that nobody knows have a small letter in a sentence', async ({
  page,
  browser,
  baseURL,
}) => {
  const email = await signUpWithCompany(page, 'Olga Owner', 'Nameless Device')
  await signInElsewhere(browser, baseURL, email)
  await queryDatabase(
    'open',
    `update session set user_agent = '', ip_address = null
     where id = (
       select session.id from session join "user" on "user".id = user_id
       where email = $1 order by session.created_at desc limit 1
     )`,
    [email],
  )
  await open(page)
  await expect(rows(page).last()).toContainText(
    /^Unknown deviceSign outIP addressUnknown/,
  )
  await button(page, 'Sign out unknown device, 2 of 2').click()
  const dialog = page.getByRole('alertdialog')
  await expect(
    dialog.getByRole('heading', { name: 'Sign out unknown device?' }),
  ).toBeVisible()
  await expect(dialog).toContainText('IP address unknown.')
})

test.describe('with billing on', () => {
  test.use({ baseURL: 'http://localhost:3105' })

  test('members can sign out elsewhere in a read-only company', async ({
    page,
    browser,
    baseURL,
  }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Lapsed Profile')
    const mate = await addTeammate(page, browser, 'Mia Mate')
    const [{ email }] = (await queryDatabase<{ email: string }>(
      'billing',
      `select email from "user" join member on user_id = "user".id
       join organization on organization.id = organization_id
       where organization.name = $1 and role = 'member'`,
      ['Lapsed Profile'],
    )) as [{ email: string }]
    await queryDatabase(
      'billing',
      `update subscription set trial_ends_at = now() - interval '1 minute'
       where organization_id = (select id from organization where name = $1)`,
      ['Lapsed Profile'],
    )
    const other = await signInElsewhere(browser, baseURL, email)
    await mate.goto('/dashboard')
    await mate.getByRole('button', { name: /account menu$/ }).click()
    await mate.getByRole('menuitem', { name: 'My profile' }).click()
    await expect(mate.getByText(/This account is read-only/)).toBeVisible()
    await button(mate, everywhere).click()
    await answer(mate, everywhere).click()
    await expect(rows(mate)).toHaveCount(1)
    await expectSignedIn(other, false)
  })
})
