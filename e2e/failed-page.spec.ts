import type { Browser, ConsoleMessage, Locator, Page } from '@playwright/test'
import {
  addTeammate,
  createDraft,
  expect,
  newVisitor,
  publishJob,
  signUpWithCompany,
  test,
  website,
} from './fixtures.ts'

// Postgres refuses this character, so the page fails like it does without a
// database, and without touching the one that the tests share.
const refused = 'a%00b'
const words = [
  'This page could not be loaded',
  'Please try again in a moment.',
  'Try again',
]

const isWide = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)

async function expectFailed(page: Page, path: string, pug: boolean) {
  const answer = await page.goto(path)
  expect(answer!.status()).toBe(500)
  await expectWords(page, pug)
}

async function expectWords(page: Page, pug: boolean) {
  const main = page.getByRole('main')
  await expect(main).toHaveCount(1)
  // Nothing else is on the page, so nothing of the error either.
  await expect(page.locator('body')).toHaveText(words.join(' '), {
    useInnerText: true,
  })
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(words[0]!)
  await expect(main.locator('img')).toHaveCount(pug ? 1 : 0)
  await expect(page).toHaveTitle('HirePug')
  expect(await isWide(page)).toBe(false)
}

const isHydrated = (main: Locator) =>
  main.evaluate((node) =>
    Object.keys(node).some((key) => key.startsWith('__react')),
  )

for (const [name, path, pug] of [
  ['a careers page', `/jobs/${refused}`, true],
  ['a job', `/jobs/a/${refused}`, true],
  ['the widget', `/embed/${refused}`, false],
] as const) {
  test(`${name} that fails says so, with and without scripts`, async ({
    page,
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 375, height: 700 },
      javaScriptEnabled: false,
    })
    const plain = await context.newPage()
    await expectFailed(plain, path, pug)
    await context.close()

    // The same before and after the scripts have run.
    const held = Promise.withResolvers<void>()
    await page.route('**/*.js', async (route) => {
      await held.promise
      await route.continue()
    })
    await page.goto(path, { waitUntil: 'commit' })
    await expectWords(page, pug)
    expect(await isHydrated(page.getByRole('main'))).toBe(false)
    held.resolve()
    await expect.poll(() => isHydrated(page.getByRole('main'))).toBe(true)
    await expectWords(page, pug)

    // Loads the same address again, with its search part.
    await page.goto(`${path}?department=x`)
    const again = page.waitForRequest(
      (request) =>
        request.isNavigationRequest() &&
        request.url().endsWith(`${path}?department=x`),
    )
    await page.getByRole('link', { name: 'Try again' }).focus()
    await page.keyboard.press('Enter')
    await again
  })
}

/** Opens a page of the dashboard that is refused or fails, without scripts, and
 * then before and after they have run. */
async function expectClosed(
  page: Page,
  browser: Browser,
  path: string,
  status: number,
  reason: string,
) {
  const expectPage = async (at: Page) => {
    // Nothing else is there: no sidebar, no menu and nothing of the error.
    await expect(at.locator('body')).toHaveText(
      `You can’t open this page ${reason} Go to the dashboard`,
      { useInnerText: true },
    )
    await expect(at.getByRole('main')).toHaveCount(1)
    await expect(at.getByRole('heading', { level: 1 })).toHaveText(
      'You can’t open this page',
    )
    expect(await isWide(at)).toBe(false)
  }

  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    viewport: { width: 375, height: 700 },
    javaScriptEnabled: false,
    storageState: await page.context().storageState(),
  })
  const plain = await context.newPage()
  const answer = await plain.goto(path)
  expect(answer!.status()).toBe(status)
  await expectPage(plain)
  await plain.getByRole('link', { name: 'Go to the dashboard' }).focus()
  await plain.keyboard.press('Enter')
  await expect(plain.getByRole('heading', { name: 'Home' })).toBeVisible()
  await context.close()

  // React says so when the server's page is not the one it makes itself.
  const problems: string[] = []
  const note = (message: ConsoleMessage) => {
    if (/react|hydrat/i.test(message.text())) problems.push(message.text())
  }
  const fail = (error: Error) => problems.push(error.message)
  page.on('console', note)
  page.on('pageerror', fail)
  const held = Promise.withResolvers<void>()
  await page.route('**/*.js', async (route) => {
    await held.promise
    await route.continue()
  })
  await page.goto(path, { waitUntil: 'commit' })
  await expectPage(page)
  const main = page.getByRole('main')
  expect(await isHydrated(main)).toBe(false)
  const before = await main.boundingBox()
  // Still the same one afterwards, not a new one in its place.
  const first = await main.elementHandle()
  held.resolve()
  await expect.poll(() => isHydrated(main)).toBe(true)
  await expectPage(page)
  expect(await main.boundingBox()).toEqual(before)
  expect(await first.evaluate((node) => node.isConnected)).toBe(true)
  await page.unroute('**/*.js')
  page.off('console', note)
  page.off('pageerror', fail)
  expect(problems).toEqual([])
}

test('a page of the dashboard that is refused or fails says so from the start', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Barred Doors')
  await createDraft(page, 'Doorman', 'Work')
  const job = page.url().match(/jobs\/([0-9a-f-]{36})/)![1]!
  const member = await addTeammate(page, browser, 'Mia Member')

  const failed = 'Something went wrong. Please try again.'
  for (const path of [
    `/dashboard/candidates?q=${refused}`,
    `/dashboard/jobs/${job}/applicants?view=table&q=${refused}`,
  ]) {
    await expectClosed(page, browser, path, 500, failed)
  }
  for (const [path, reason] of [
    ['/settings/team', 'Only owners and admins can do this.'],
    ['/settings/audit', 'Only owners can do this.'],
  ] as const) {
    await expectClosed(member, browser, path, 403, reason)
  }

  // A page that is missing is still inside the dashboard.
  const answer = await page.goto('/dashboard/jobs/abc/applicants')
  expect(answer!.status()).toBe(404)
  await expect(
    page.getByRole('heading', { name: 'Page not found' }),
  ).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
})

test('a page that does not exist keeps its own words', async ({ page }) => {
  const answer = await page.goto('/jobs/no-such-company')
  expect(answer!.status()).toBe(404)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Page not found',
  )
  await expect(page).toHaveTitle('HirePug')
})

test('a job fails in the widget, and without a connection', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Unlucky Pages')
  await publishJob(page, 'Juggler')
  await expectFailed(page, `/embed/unlucky-pages/${refused}`, false)

  // The frame is this high until the widget says otherwise.
  using site = await website(
    `<body style="background: #111"><iframe title="Open jobs" src="${new URL(`/embed/${refused}`, page.url())}" style="width: 100%; height: 300px; border: 0; color-scheme: light"></iframe>`,
  )
  const frame = page.frameLocator('iframe')
  for (const width of [375, 900]) {
    await page.setViewportSize({ width, height: 700 })
    await page.goto(site.url)
    await expect(frame.getByRole('link', { name: 'Try again' })).toBeInViewport(
      {
        ratio: 1,
      },
    )
    expect(
      await frame
        .locator('html')
        .evaluate((html) => html.scrollHeight <= window.innerHeight),
    ).toBe(true)
    // The card has a background of its own, the page around it has none.
    await expect(frame.locator('main > div')).toHaveCSS(
      'background-color',
      'rgb(255, 255, 255)',
    )
    await expect(frame.locator('body')).toHaveCSS(
      'background-color',
      'rgba(0, 0, 0, 0)',
    )
  }

  // The connection is really gone, also for scripts not loaded so far.
  // A new visitor has not seen the pug either.
  const visitor = await newVisitor(browser, baseURL)
  await visitor.setViewportSize({ width: 375, height: 700 })
  for (const list of ['/jobs/unlucky-pages', '/embed/unlucky-pages']) {
    await visitor.goto(list)
    await visitor.waitForLoadState('networkidle')
    await visitor.context().setOffline(true)
    await visitor.getByRole('link', { name: /Juggler/ }).click()
    await expect(
      visitor.getByText(
        'HirePug could not be reached. Check your connection and try again.',
      ),
    ).toBeVisible()
    // No box of an image that could not be loaded.
    await expect(visitor.locator('main img')).toBeHidden()
    await visitor.context().setOffline(false)
    await visitor.getByRole('link', { name: 'Try again' }).click()
    await expect(
      visitor.getByRole('heading', { name: 'Juggler' }),
    ).toBeVisible()
  }
})
