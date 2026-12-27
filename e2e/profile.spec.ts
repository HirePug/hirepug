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
  const ip = '2001:0db8:85a3:1234:5678:8a2e:0370:7334'
  // The third was used last, so it stands above the second.
  await queryDatabase(
    'open',
    `update session set ip_address = $2, updated_at = now() - interval '2 hours'
     where id = (
       select session.id from session join "user" on "user".id = user_id
       where email = $1 order by session.created_at offset 1 limit 1
     )`,
    [email, ip],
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
  await expect(rows(page)).toHaveCount(2)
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
