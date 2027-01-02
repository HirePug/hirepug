import { setTimeout } from 'node:timers/promises'
import type {
  Browser,
  ConsoleMessage,
  FrameLocator,
  Locator,
  Page,
} from '@playwright/test'
import {
  addTeammate,
  comeBack,
  createBoard,
  createDraft,
  expect,
  holdScripts,
  newVisitor,
  publishJob,
  queryDatabase,
  signIn as enter,
  signUpWithCompany,
  test,
  website,
} from './fixtures.ts'

// Postgres refuses this character, so the page fails like it does without a
// database, and without touching the one that the tests share.
const refused = 'a%00b'
const embedded = `/embed/${refused}`
const words = [
  'This page could not be loaded',
  'Please try again in a moment.',
  'Try again',
]
const unreachable =
  'HirePug could not be reached. Check your connection and try again.'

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

/** Holds what "Try again" asks HirePug first, until the function it returns runs. */
async function holdCheck(page: Page) {
  const held = Promise.withResolvers<void>()
  const asked = Promise.withResolvers<void>()
  await page.route('**/pug.svg', async (route) => {
    if (route.request().resourceType() !== 'fetch') return route.fallback()
    asked.resolve()
    await held.promise
    await route.continue()
  })
  return { asked: asked.promise, release: () => held.resolve() }
}

/** Presses "Try again" twice without a connection, on a page that failed. */
async function expectToStay(page: Page, at: Page | FrameLocator = page) {
  await page.context().setOffline(true)
  const address = page.url()
  const title = at.getByRole('heading', { level: 1 })
  const again = at.getByRole('link', { name: 'Try again', exact: true })
  const trying = at.getByRole('link', { name: 'Trying again…' })
  const alert = at.getByRole('alert')
  const old = alert.locator('[data-old]')
  const mark = () =>
    alert.locator('span').evaluate((node) => (node.dataset.old = ''))
  const before = await alert.innerText()

  const check = await holdCheck(page)
  await mark()
  await again.focus()
  await page.keyboard.press('Enter')
  await check.asked
  await expect(trying).toBeFocused()
  await expect(title).toHaveText(words[0]!)
  // Not said again yet, and another press does nothing.
  await expect(old).toHaveText(before)
  await page.keyboard.press('Enter')
  await expect(trying).toBeFocused()
  expect(await isWide(page)).toBe(false)
  check.release()
  await expect(old).toHaveCount(0)
  await expect(alert).toHaveText(unreachable)
  await expect(again).toBeFocused()
  await page.unroute('**/pug.svg')

  // The same words are put there anew, and not before someone can see that
  // something happened.
  await mark()
  const pressed = Date.now()
  await page.keyboard.press('Enter')
  await expect(old).toHaveCount(0)
  expect(Date.now() - pressed).toBeGreaterThanOrEqual(500)
  await expect(alert).toHaveText(unreachable)
  await expect(again).toBeFocused()
  await expect(title).toHaveText(words[0]!)
  expect(await isWide(page)).toBe(false)
  expect(page.url()).toBe(address)
}

/** Opens a job from its list without a connection, and again with one. */
async function expectJobAgain(visitor: Page, list: string, title: string) {
  await visitor.goto(list)
  await visitor.waitForLoadState('networkidle')
  await visitor.context().setOffline(true)
  await visitor.getByRole('link', { name: title }).click()
  await expect(visitor.getByText(unreachable)).toBeVisible()
  // No box of an image that could not be loaded.
  await expect(visitor.locator('main img')).toBeHidden()
  await expectToStay(visitor)
  const address = visitor.url()
  await visitor.context().setOffline(false)
  await visitor.getByRole('link', { name: 'Try again' }).click()
  await expect(visitor.getByRole('heading', { name: title })).toBeVisible()
  expect(visitor.url()).toBe(address)
}

const isHydrated = (part: Locator) =>
  part.evaluate((node) =>
    Object.keys(node).some((key) => key.startsWith('__react')),
  )

for (const [name, path, pug] of [
  ['a careers page', `/jobs/${refused}`, true],
  ['a job', `/jobs/a/${refused}`, true],
  ['the widget', embedded, false],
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
    const search = `${path}?department=x`
    const pressAgain = async (at: Page) => {
      const again = at.waitForRequest(
        (request) =>
          request.isNavigationRequest() && request.url().endsWith(search),
      )
      await at.getByRole('link', { name: 'Try again' }).focus()
      await at.keyboard.press('Enter')
      await again
      await expectWords(at, pug)
    }
    await expectFailed(plain, search, pug)
    await pressAgain(plain)
    await context.close()

    // The same before and after the scripts have run.
    const held = Promise.withResolvers<void>()
    await page.route('**/*.js', async (route) => {
      await held.promise
      await route.continue()
    })
    await page.goto(search, { waitUntil: 'commit' })
    await expectWords(page, pug)
    expect(await isHydrated(page.getByRole('main'))).toBe(false)
    await pressAgain(page)
    expect(await isHydrated(page.getByRole('main'))).toBe(false)
    held.resolve()
    await expect.poll(() => isHydrated(page.getByRole('main'))).toBe(true)
    await expectWords(page, pug)

    // Loads the same address again, with its search part.
    await pressAgain(page)
    // In a new tab, this one stays as it is.
    await expect.poll(() => isHydrated(page.getByRole('main'))).toBe(true)
    const tab = page.context().waitForEvent('page')
    await page
      .getByRole('link', { name: 'Try again' })
      .click({ modifiers: ['ControlOrMeta'] })
    await expectWords(await tab, pug)
    expect((await tab).url()).toBe(page.url())
    await expectWords(page, pug)
  })
}

test('"Try again" keeps the focus when the scripts run', async ({ page }) => {
  const again = page.getByRole('link', { name: 'Try again' })
  const isReady = () => expect.poll(() => isHydrated(again)).toBe(true)
  for (const path of [`/jobs/${refused}`, `/jobs/a/${refused}`, embedded]) {
    for (const hasFocus of [true, false]) {
      const release = await holdScripts(page)
      await page.goto(path, { waitUntil: 'commit' })
      await expect(again).toBeVisible()
      if (hasFocus) await again.focus()
      expect(await isHydrated(again)).toBe(false)
      await release()
      await isReady()
      if (!hasFocus) {
        await expect(page.locator('body')).toBeFocused()
        continue
      }
      await expect(again).toBeFocused()
      const loads = page.waitForRequest(
        (request) =>
          request.isNavigationRequest() && request.url().endsWith(path),
      )
      await page.keyboard.press('Enter')
      await loads
      await isReady()
    }
  }
})

test('a widget that fails leaves the focus to the website around it', async ({
  page,
  baseURL,
}) => {
  using site = await website(
    `<input aria-label="Search"><iframe title="Open jobs" src="${new URL(embedded, baseURL)}"></iframe>`,
  )
  const search = page.getByLabel('Search')
  const frame = page.frameLocator('iframe')
  const again = frame.getByRole('link', { name: 'Try again' })
  for (const place of ['website', 'widget, then website', 'widget']) {
    const release = await holdScripts(page)
    await page.goto(site.url, { waitUntil: 'commit' })
    await expect(again).toBeVisible()
    if (place.startsWith('widget')) await again.focus()
    if (place.endsWith('website')) await search.focus()
    expect(await isHydrated(again)).toBe(false)
    await release()
    await expect.poll(() => isHydrated(again)).toBe(true)
    if (place === 'widget') {
      await expect(again).toBeFocused()
      await expect(page.locator('iframe')).toBeFocused()
    } else {
      await expect(search).toBeFocused()
      await page.keyboard.type('Cook')
      await expect(search).toHaveValue('Cook')
    }
  }
})

/** "Try again" loads the same address again, with its search part. */
async function expectSameAddress(page: Page) {
  const again = page.waitForRequest(
    (request) => request.isNavigationRequest() && request.url() === page.url(),
  )
  await page.getByRole('link', { name: 'Try again' }).focus()
  await page.keyboard.press('Enter')
  await (await (await again).response())!.finished()
}

/** Opens a page of the dashboard that is refused or fails, without scripts, and
 * then before and after they have run. */
async function expectClosed(
  page: Page,
  browser: Browser,
  path: string,
  status: number,
  [title, ...others]: readonly string[],
) {
  const expectPage = async (at: Page) => {
    // Nothing else is there: no sidebar, no menu and nothing of the error.
    await expect(at.locator('body')).toHaveText(
      [title, ...others, 'Go to the dashboard'].join(' '),
      { useInnerText: true },
    )
    await expect(at.getByRole('main')).toHaveCount(1)
    await expect(at.getByRole('heading', { level: 1 })).toHaveText(title!)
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
  if (status === 500) {
    await expectSameAddress(plain)
    await expectPage(plain)
  }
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
  if (status === 500) {
    await expectSameAddress(page)
    await expectPage(page)
  }
}

test('a page of the dashboard that is refused or fails says so from the start', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Barred Doors')
  await createDraft(page, 'Doorman', 'Work')
  const job = page.url().match(/jobs\/([0-9a-f-]{36})/)![1]!
  const member = await addTeammate(page, browser, 'Mia Member')

  for (const path of [
    `/dashboard/candidates?q=${refused}`,
    `/dashboard/jobs/${job}/applicants?view=table&q=${refused}`,
  ]) {
    await expectClosed(page, browser, path, 500, words)
  }
  for (const [path, reason] of [
    ['/settings/team', 'Only owners and admins can do this.'],
    ['/settings/audit', 'Only owners can do this.'],
  ] as const) {
    await expectClosed(member, browser, path, 403, [
      'You can’t open this page',
      reason,
    ])
  }

  // A page that is missing is still inside the dashboard.
  const answer = await page.goto('/dashboard/jobs/abc/applicants')
  expect(answer!.status()).toBe(404)
  await expect(
    page.getByRole('heading', { name: 'Page not found' }),
  ).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
})

test('a page of the dashboard that cannot be reached opens with "Try again"', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Offline Doors')
  const board = await createBoard(page, 'Doorman', { Applied: ['Ann One'] })
  await page.setViewportSize({ width: 375, height: 700 })
  const home = page.getByRole('link', { name: 'Go to the dashboard' })
  const main = page.getByRole('navigation', { name: 'Main' })
  for (const [from, to] of [
    ['/dashboard', 'Candidates'],
    ['/dashboard/candidates', 'Home'],
    ['/dashboard', 'Jobs'],
    ['/dashboard', 'Settings'],
    ['/dashboard/jobs?status=draft', 'Doorman'],
    [board, 'Ann One'],
  ] as const) {
    await page.goto('about:blank')
    await page.goto(from)
    await page.waitForLoadState('networkidle')
    // The connection is really gone, also for the scripts of the next page.
    await page.context().setOffline(true)
    await (to === 'Doorman' || to === 'Ann One' ? page.getByRole('main') : main)
      .getByRole('link', { name: to })
      .first()
      .click()
    await expectUnreachable(page)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(words[0]!)
    await expect(home).toHaveCount(to === 'Home' ? 0 : 1)
    await expect(main).toHaveCount(0)
    await expectToStay(page)
    const address = page.url()
    // Also once the connection is back.
    await page.context().setOffline(false)
    await comeBack(page)
    await page.waitForLoadState('networkidle')
    await expect(page.getByText(unreachable)).toBeVisible()
    await page.getByRole('link', { name: 'Try again' }).click()
    await expect(page.getByRole('heading', { name: to }).first()).toBeVisible()
    // The address of a job leads to its first tab.
    if (to !== 'Doorman') expect(page.url()).toBe(address)
  }
})

test('a page whose lists may be missing opens without a connection, or says so', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Scriptless Doors')
  const board = await createBoard(page, 'Doorman', {})
  const failed = page.getByText(unreachable)
  const pages = [
    ['/dashboard/jobs', 'New job', 'Job title'],
    [board, 'Stages', 'Add stage'],
    [board, 'Application form', 'Add question'],
  ] as const
  for (const how of ['offline', 'no answer', 'no script'] as const) {
    for (const [from, to, part] of pages) {
      // Nothing of the page that opens is there yet, whatever was open before.
      await page.goto('about:blank')
      const browser = await page.context().newCDPSession(page)
      await browser.send('Network.clearBrowserCache')
      // Pointing at a link loads its page ahead.
      await page.mouse.move(0, 0)
      await page.goto(from)
      await page.waitForLoadState('networkidle')
      if (how === 'offline') await page.context().setOffline(true)
      else {
        await page.route(how === 'no script' ? '**/*.js' : '**/*', (route) =>
          how === 'no script' ? route.fulfill({ status: 404 }) : route.abort(),
        )
      }
      const link = page.getByRole('link', { name: to, exact: true })
      if (how === 'no script') {
        // As after an update of HirePug: it has the page, but no longer this
        // script. The router loads the address then.
        const loads = page.waitForRequest((request) =>
          request.isNavigationRequest(),
        )
        await link.click()
        await loads
        await page.unrouteAll({ behavior: 'ignoreErrors' })
        await page.goto(page.url())
      } else {
        await link.click()
        await expectUnreachable(page)
        const address = page.url()
        await page.unrouteAll({ behavior: 'ignoreErrors' })
        await page.context().setOffline(false)
        await page.getByRole('link', { name: 'Try again' }).click()
        await expect(failed).toHaveCount(0)
        expect(page.url()).toBe(address)
      }
      await expect(
        page
          .getByRole('button', { name: part })
          .or(page.getByLabel(part))
          .first(),
      ).toBeVisible()
    }
  }
})

const menuLink = (page: Page, name: string, menu = 'Main') =>
  page
    .getByRole('navigation', { name: menu, exact: true })
    .getByRole('link', { name, exact: true })

/** Takes the scripts away that the open page has not loaded yet, as an update
 * does, until the browser loads a page anew. That load waits for `release`. */
async function update(page: Page) {
  await page.waitForLoadState('networkidle')
  const held = Promise.withResolvers<void>()
  const loads: string[] = []
  await page.route('**/*', async (route) => {
    const request = route.request()
    if (request.isNavigationRequest()) {
      loads.push(new URL(request.url()).pathname)
      await held.promise
    } else if (request.url().endsWith('.js') && loads.length === 0) {
      return route.fulfill({ status: 404 })
    }
    return route.fallback()
  })
  // Playwright waits for a load that is under way, so the page itself notes what it
  // says, and what it said last before the new one came.
  await page.evaluate(() => {
    sessionStorage.removeItem('said')
    const note = () => {
      const text = document.body.innerText
      sessionStorage.setItem('last', text)
      sessionStorage.setItem(
        'said',
        `${sessionStorage.getItem('said') ?? ''}${text}`,
      )
    }
    new MutationObserver(note).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    })
  })
  return { loads, release: () => held.resolve() }
}

test('after an update, a page says "Loading…" until it loads by itself', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Updated Doors')
  for (const [name, menu, from] of [
    ['Reports', 'Main', '/dashboard'],
    ['Candidates', 'Main', '/dashboard'],
    ['Team', 'Settings', '/settings/organization'],
    // The same page again: each update loads it anew.
    ['Reports', 'Main', '/dashboard'],
  ] as const) {
    await page.goto('about:blank')
    await page.goto(from)
    // HirePug answers at once, and the new load is slow.
    const { loads, release } = await update(page)
    await menuLink(page, name, menu).click()
    await expect.poll(() => loads.length).toBe(1)
    // Time for what else the page loads, which can show it anew.
    await setTimeout(1500)
    release()
    await expect(page.getByText('Loading…')).toHaveCount(0)
    await expect(menuLink(page, name, menu)).toHaveAttribute(
      'aria-current',
      'page',
    )
    const [said, last] = await page.evaluate(() =>
      ['said', 'last'].map((key) => sessionStorage.getItem(key)),
    )
    expect(said).not.toContain('could not be')
    // With the menu beside it.
    expect(last).toMatch(/Home[^]*Loading…/)
    expect(loads).toHaveLength(1)
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  }
})

test('who goes on while a page loads by itself gets the page they chose', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Hurried Doors')
  const { loads, release } = await update(page)
  await page.evaluate(() =>
    window.setTimeout(
      () =>
        document
          .querySelector<HTMLElement>('nav[aria-label=Main] a[href$="/jobs"]')!
          .click(),
      1500,
    ),
  )
  await menuLink(page, 'Reports').click()
  await expect.poll(() => loads).toEqual(['/dashboard/reports'])
  await expect.poll(() => loads.at(-1)).toBe('/dashboard/jobs')
  release()
  await expect(page.getByRole('heading', { name: 'Jobs' })).toBeVisible()
  await expect(page).toHaveURL('/dashboard/jobs')
  const said = await page.evaluate(() => sessionStorage.getItem('said'))
  expect(said).not.toContain('could not be')
})

test('a page does not load by itself while a save is under way', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Saving Doors')
  await page.goto('/settings/organization')
  const { loads, release } = await update(page)
  release()
  const asked: string[] = []
  page.on('dialog', (dialog) => {
    asked.push(dialog.type())
    return dialog.accept()
  })
  const saving = Promise.withResolvers<void>()
  const sent = page.waitForRequest('**/organization/update')
  await page.route('**/organization/update', async (route) => {
    await saving.promise
    return route.continue()
  })
  await page.getByLabel('Company name').fill('Saved Doors')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await sent
  await menuLink(page, 'Reports').click()
  await expect(page.getByText('Loading…')).toBeVisible()
  // Longer than the second after which a page counts as lost.
  await setTimeout(1500)
  await expect(page.getByText('Loading…')).toBeVisible()
  expect(loads).toEqual([])
  saving.resolve()
  await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible()
  await expect(
    page.getByRole('complementary').getByText('Saved Doors'),
  ).toBeVisible()
  expect(asked).toEqual([])
})

test('a script that stays gone ends on the failed page', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Scriptless For Good')
  await page.waitForLoadState('networkidle')
  const loads: string[] = []
  await page.route('**/assets/reports-*.js', (route) =>
    route.fulfill({ status: 404 }),
  )
  page.on('request', (request) => {
    if (request.isNavigationRequest()) loads.push(request.url())
  })
  await menuLink(page, 'Reports').click()
  await expect(page.getByText(words[1]!)).toBeVisible()
  const count = loads.length
  await setTimeout(2500)
  await expect(page.getByText(words[1]!)).toBeVisible()
  expect(loads).toHaveLength(count)
  expect(count).toBeLessThanOrEqual(2)
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await page.getByRole('link', { name: 'Try again' }).click()
  await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible()
})

test('a check without an answer shows the failed page after a second', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Silent Doors')
  const { release } = await update(page)
  release()
  const check = await holdCheck(page)
  await menuLink(page, 'Reports').click()
  await expect(page.getByText('Loading…')).toBeVisible()
  await expect(menuLink(page, 'Home')).toBeVisible()
  await expect(page.getByText(unreachable)).toBeVisible({ timeout: 2000 })
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(words[0]!)
  await expect(menuLink(page, 'Home')).toHaveCount(0)
  // An answer that comes later still counts.
  check.release()
  await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible()
})

test('a page that is open stays without a connection, and is up to date after it', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Stubborn Doors')
  await createBoard(page, 'Doorman', { Applied: ['Ann One'] })
  const main = page.getByRole('main')
  const rename = (from: string, to: string) =>
    queryDatabase(
      'open',
      `update candidate set full_name = $2 from organization
       where organization.id = organization_id and organization.name = $3
         and full_name = $1`,
      [from, to, 'Stubborn Doors'],
    )
  const lose = async () => {
    await page.context().setOffline(true)
    const fails = page.waitForEvent('requestfailed')
    await comeBack(page)
    await fails
    // Time for what failed to replace the page.
    await setTimeout(1000)
  }
  await page.waitForLoadState('networkidle')
  await lose()
  await expect(main.getByRole('link', { name: 'Ann One' })).toBeVisible()
  await rename('Ann One', 'Ann Two')
  await page.context().setOffline(false)
  await expect(main.getByRole('link', { name: 'Ann Two' })).toBeVisible()

  // A table that was not open before has nothing to show.
  await page.context().setOffline(true)
  await page.getByRole('button', { name: 'Table', exact: true }).click()
  await expectUnreachable(page)
  await page.context().setOffline(false)
  await page.getByRole('link', { name: 'Try again' }).click()
  const person = main.getByRole('link', { name: 'Ann Two' })
  await expect(person).toBeVisible()
  await page.waitForLoadState('networkidle')
  await lose()
  // Its rows wait for the connection, and another page does not wait with them.
  await page.getByRole('link', { name: /^Rejected/ }).click()
  await expect(page).toHaveURL(/tab=rejected/)
  await setTimeout(1000)
  await expect(page.getByText(unreachable)).toHaveCount(0)
  await page.getByRole('link', { name: 'Stages', exact: true }).click()
  await expectUnreachable(page)
  await page.goBack()
  await expect(page).toHaveURL(/tab=rejected/)
  await expectUnreachable(page)
  await page.goBack()
  await expect(person).toBeVisible()
  await page.getByRole('link', { name: /^Rejected/ }).click()
  await expect(page).toHaveURL(/tab=rejected/)
  await page.context().setOffline(false)
  await expect(person).toHaveCount(0)
  await expect(page.getByRole('link', { name: /^Rejected/ })).toBeVisible()

  await page.goto('/dashboard')
  await page.waitForLoadState('networkidle')
  await lose()
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
})

test('a press on the link of the open page leaves it there without a connection', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Same Doors')
  const board = await createBoard(page, 'Doorman', {})
  const open = async (path: string) => {
    await page.goto('about:blank')
    await page.goto(path)
    await page.waitForLoadState('networkidle')
  }
  const failed = page.getByText(words[0]!)
  const title = page.getByLabel('Job title')
  for (const isOffline of [true, false]) {
    await open(board.replace('applicants', 'details'))
    await title.fill('Typed by me')
    const details = page.getByRole('link', { name: 'Details', exact: true })
    if (isOffline) await page.context().setOffline(true)
    // The browser thinks that it is online.
    else await page.route('**/_serverFn/**', (route) => route.abort())
    const fails = page.waitForEvent('requestfailed')
    await details.click()
    await fails
    // Time for what failed to replace the page.
    await setTimeout(1000)
    await expect(failed).toHaveCount(0)
    await expect(title).toHaveValue('Typed by me')
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await page.context().setOffline(false)
    page.once('dialog', (dialog) => dialog.accept())
  }

  await open('/settings/organization')
  // "networkidle" is only about the page that the browser opened. What the next
  // one still loads would not fail, and the press would ask for nothing more.
  let loading = 0
  page.on('request', () => loading++)
  page.on('requestfinished', () => loading--)
  page.on('requestfailed', () => loading--)
  const settings = page.getByRole('navigation', { name: 'Settings' })
  const count = await settings.getByRole('link').count()
  expect(count).toBeGreaterThan(8)
  for (let index = 0; index < count; index++) {
    const link = settings.getByRole('link').nth(index)
    await link.click()
    await expect(link).toHaveAttribute('aria-current', 'page')
    await expect(async () => {
      expect(loading).toBe(0)
      await setTimeout(100)
      expect(loading).toBe(0)
    }).toPass()
    await page.context().setOffline(true)
    const fails = page.waitForEvent('requestfailed')
    await link.click()
    await fails
    await setTimeout(500)
    await expect(failed).toHaveCount(0)
    await expect(link).toHaveAttribute('aria-current', 'page')
    await page.context().setOffline(false)
  }
})

test('"Go to the dashboard" stays without a connection', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Homeless Doors')
  await page.setViewportSize({ width: 375, height: 700 })
  const home = page.getByRole('link', { name: 'Go to the dashboard' })
  const alert = page.getByRole('alert')
  const old = alert.locator('[data-old]')
  const path = `/dashboard/candidates?q=${refused}`
  await page.goto(path)
  await expect.poll(() => isHydrated(home)).toBe(true)
  await expect(alert).toHaveText(words[1]!)
  await page.context().setOffline(true)
  const address = page.url()
  for (const press of [
    () => home.press('Enter'),
    () => home.press('Enter'),
    () => home.click(),
  ]) {
    const check = await holdCheck(page)
    await alert.locator('span').evaluate((node) => (node.dataset.old = ''))
    await press()
    await check.asked
    await expect(home).toHaveAttribute('aria-disabled', 'true')
    await expect(home).toBeFocused()
    // Another press does nothing, on either of them.
    await home.press('Enter')
    await page.getByRole('link', { name: 'Try again' }).click({ force: true })
    await home.focus()
    await expect(old).toHaveCount(1)
    check.release()
    // Put there anew each time, so that it is read out again.
    await expect(old).toHaveCount(0)
    await expect(alert).toHaveText(unreachable)
    await expect(home).not.toHaveAttribute('aria-disabled')
    await expect(home).toBeFocused()
    expect(page.url()).toBe(address)
    expect(await isWide(page)).toBe(false)
    await page.unroute('**/pug.svg')
  }

  await page.context().setOffline(false)
  const tab = page.context().waitForEvent('page')
  await home.click({ modifiers: ['ControlOrMeta'] })
  await expect((await tab).getByRole('heading', { name: 'Home' })).toBeVisible()
  expect(page.url()).toBe(address)
  const loads = page.waitForRequest(
    (request) =>
      request.isNavigationRequest() && request.url().endsWith('/dashboard'),
  )
  await home.press('Enter')
  await loads
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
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
    `<body style="background: #111"><iframe title="Open jobs" src="${new URL(embedded, page.url())}" style="width: 100%; height: 300px; border: 0; color-scheme: light"></iframe>`,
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
    // The words about the connection take the place of the ones above.
    await expect(frame.getByRole('alert')).toHaveText(words[1]!)
    // Until its scripts have run, "Try again" needs a connection.
    await expect
      .poll(() => isHydrated(frame.getByRole('link', { name: 'Try again' })))
      .toBe(true)
    await expectToStay(page, frame)
    await expect(frame.getByRole('link', { name: 'Try again' })).toBeInViewport(
      { ratio: 1 },
    )
    await page.context().setOffline(false)
  }

  // The connection is really gone, also for scripts not loaded so far.
  // A new visitor has not seen the pug either.
  const visitor = await newVisitor(browser, baseURL)
  await visitor.setViewportSize({ width: 375, height: 700 })
  await expectJobAgain(visitor, '/jobs/unlucky-pages', 'Juggler')
  await expectJobAgain(visitor, '/embed/unlucky-pages?theme=dark', 'Juggler')
  await expect(visitor).toHaveURL(/theme=dark/)

  // One view for each time that the job opened.
  const views = async () => {
    const [row] = await queryDatabase<{ views: number }>(
      'open',
      `select coalesce(sum(count), 0)::int as views
       from job_view_daily join organization on organization.id = organization_id
       where organization.name = $1`,
      ['Unlucky Pages'],
    )
    return row!.views
  }
  await expect.poll(views).toBe(2)
  await visitor.waitForLoadState('networkidle')
  expect(await views()).toBe(2)
})

test.describe('with a hostname for careers pages', () => {
  test.use({ baseURL: 'http://localhost:3104' })

  test('"Try again" works there too', async ({ page, browser }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Distant Doors')
    const address = await publishJob(page, 'Fire Eater')
    expect(new URL(address).host).toBe('jobs.localhost:3104')
    const visitor = await newVisitor(browser)
    await visitor.setViewportSize({ width: 375, height: 700 })
    await expectJobAgain(visitor, new URL('.', address).href, 'Fire Eater')
  })
})

test('going to Sign in without a connection says so', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 700 })
  const back = page.getByRole('link', { name: 'Back to sign in' })
  const signIn = page.getByRole('button', { name: 'Sign in', exact: true })
  await page.goto('/forgot-password')
  await page.waitForLoadState('networkidle')
  await page.context().setOffline(true)
  await back.click()
  await expect(page.getByText(unreachable)).toBeVisible()
  await expect(page.getByText('Loading…')).toHaveCount(0)
  await expect(page).toHaveURL('/sign-in')
  await expectToStay(page)

  // Someone who leaves before the answer stays where they went.
  await page.context().setOffline(false)
  const check = await holdCheck(page)
  await page.getByRole('link', { name: 'Try again' }).click()
  await check.asked
  await page.goBack()
  await page.getByLabel('Email').fill('typed@example.com')
  const answer = page.waitForResponse('**/pug.svg')
  check.release()
  await (await answer).finished()
  await page.evaluate(
    () => new Promise((resolve) => window.setTimeout(resolve)),
  )
  await expect(page.getByLabel('Email')).toHaveValue('typed@example.com')
  await page.unroute('**/pug.svg')

  // No answer at all counts as no connection, after ten seconds.
  test.slow()
  await page.context().setOffline(true)
  await back.click()
  await expect(page.getByText(unreachable)).toBeVisible()
  await page.context().setOffline(false)
  await holdCheck(page)
  await page.getByRole('link', { name: 'Try again' }).click()
  await expect(page.getByRole('link', { name: 'Trying again…' })).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Try again', exact: true }),
  ).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText(unreachable)).toBeVisible()
  await page.unroute('**/pug.svg')

  await page.getByRole('link', { name: 'Try again' }).click()
  await expect(signIn).toBeEnabled()
  await expect(page).toHaveURL('/sign-in')

  await page.goto('/forgot-password')
  await back.click()
  await expect(signIn).toBeEnabled()
})

/** The card about the connection is there soon, and not "Loading…". */
async function expectUnreachable(page: Page) {
  await expect(page.getByText(unreachable)).toBeVisible({ timeout: 2000 })
  await expect(page.getByText('Loading…')).toHaveCount(0)
  expect(await isWide(page)).toBe(false)
}

test('going to Sign up without a connection says so, and so does Back', async ({
  page,
}) => {
  const email = await signUpWithCompany(page, 'Olga Owner', 'Sliding Doors')
  await page.context().clearCookies()
  await page.setViewportSize({ width: 375, height: 700 })
  const heading = (name: string) => page.getByRole('heading', { name })
  const create = page.getByRole('link', { name: 'Create an account' })

  // Who is signed in is forgotten after five minutes.
  await page.clock.install()
  await page.goto('/sign-in')
  await page.waitForLoadState('networkidle')
  await page.clock.fastForward('06:00')
  await page.context().setOffline(true)
  await create.click()
  await expectUnreachable(page)
  await expect(page).toHaveURL('/sign-up')
  await page.goBack()
  await expect(page).toHaveURL('/sign-in')
  await expectUnreachable(page)
  await page.context().setOffline(false)
  await page.getByRole('link', { name: 'Try again' }).click()
  await expect(heading('Sign in')).toBeVisible()

  // And once someone is signed in.
  await page.route('**/dashboard', () => {}) // Never answers.
  const asked = page.waitForRequest('**/dashboard')
  await enter(page, email)
  await asked
  const browser = await page.context().newCDPSession(page)
  await browser.send('Page.stopLoading')
  await expect(page.getByRole('link', { name: 'Go on' })).toBeVisible()
  await page.unroute('**/dashboard')
  await page.context().setOffline(true)
  await create.click()
  await expectUnreachable(page)
  await page.goBack()
  await expectUnreachable(page)
  await page.context().setOffline(false)
  await page.getByRole('link', { name: 'Try again' }).click()
  await expect(heading('Home')).toBeVisible()
})

test('the dashboard stays without a connection, and asks again after it', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Steady Doors')
  await page.clock.install()
  await page.goto('/dashboard/reports')
  await page.waitForLoadState('networkidle')
  const heading = page.getByRole('heading', { name: 'Reports' })
  await expect(heading).toBeVisible()
  await page.clock.fastForward('02:00')
  await page.context().setOffline(true)
  let failures = 0
  page.on('requestfailed', () => failures++)
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  )
  await expect.poll(() => failures).toBeGreaterThan(0)
  // Until it has given up trying again.
  let before
  do {
    before = failures
    await page.clock.runFor(10_000)
    await setTimeout(300)
  } while (failures > before)
  await expect(heading).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()

  // Signed out meanwhile, which only that question can tell.
  await page.context().clearCookies()
  await page.context().setOffline(false)
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
})

test('someone who is signed in goes from Sign in to the dashboard', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Revolving Doors')
  await page.goto('/sign-in')
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
  await expect(page).toHaveURL('/dashboard')
})

test('the name above Sign in is in the centre when the pug cannot be loaded', async ({
  page,
}) => {
  const held = Promise.withResolvers<void>()
  await page.route('**/pug.svg', async (route) => {
    await held.promise
    await route.abort()
  })
  await page.goto('/sign-in', { waitUntil: 'commit' })
  const main = page.getByRole('main')
  await expect.poll(() => isHydrated(main)).toBe(true)
  const logo = main.locator(':scope > span')
  await expect(logo.locator('img')).toBeVisible()
  held.resolve()
  await expect(logo.locator('img')).toBeHidden()
  const offCentre = await logo.evaluate((node) => {
    const text = document.createRange()
    text.selectNodeContents(node.lastChild!)
    const { left, right } = text.getBoundingClientRect()
    return Math.abs((left + right - document.documentElement.clientWidth) / 2)
  })
  expect(offCentre).toBeLessThan(1)
})
