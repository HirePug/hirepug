import type { Locator, Page } from '@playwright/test'
import {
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
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true)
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
