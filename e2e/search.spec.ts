import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import {
  addTeammate,
  createBoard,
  createDraft,
  expect,
  publishJob,
  queryDatabase,
  shareJobs,
  signIn,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const button = (page: Page) =>
  page.getByRole('button', { name: 'Search', exact: true })
const dialog = (page: Page) =>
  page.getByRole('dialog', { name: 'Search', exact: true })
const field = (page: Page) => dialog(page).getByRole('combobox')
const options = (page: Page) => dialog(page).getByRole('option')
const option = (page: Page, name: string | RegExp) =>
  dialog(page).getByRole('option', { name })
const group = (page: Page, name: string) =>
  dialog(page).getByRole('group', { name, exact: true })
const marked = (page: Page) =>
  dialog(page).locator('[role=option][aria-selected=true]')
const heading = (page: Page, name: string) =>
  page.getByRole('main').getByRole('heading', { name, exact: true })
const recent = (page: Page) =>
  page.getByRole('region', { name: 'Recently viewed' })
const recentLinks = (page: Page) => recent(page).getByRole('link')

async function openSearch(page: Page, text = '') {
  await button(page).click()
  await expect(field(page)).toBeFocused()
  await field(page).fill(text)
}

/** For the pages that open after this. */
const useComputer = (page: Page, platform: 'MacIntel' | 'Win32') =>
  page.addInitScript((value) => {
    Object.defineProperty(navigator, 'platform', { get: () => value })
  }, platform)

/** Opens Home and waits until what loads after it is there. */
async function goHome(page: Page) {
  await page.goto('/dashboard', { waitUntil: 'networkidle' })
  await expect(heading(page, 'Home')).toBeVisible()
}

const axe = async (page: Page) =>
  (
    await new AxeBuilder({ page })
      .options({ rules: { 'label-content-name-mismatch': { enabled: true } } })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
  ).violations.map(({ id, nodes }) => `${id}: ${nodes[0]!.target.join(' ')}`)

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - innerWidth)

/** The largest difference in colour, 0 to 255, between two pictures. */
const difference = (page: Page, ...pictures: [Buffer, Buffer]) =>
  page.evaluate(
    async (images) => {
      const [one, other] = await Promise.all(
        images.map(async (bytes) => {
          const bitmap = await createImageBitmap(
            new Blob([new Uint8Array(bytes)]),
          )
          const { width, height } = bitmap
          const context = new OffscreenCanvas(width, height).getContext('2d')!
          context.drawImage(bitmap, 0, 0)
          return context.getImageData(0, 0, width, height).data
        }),
      )
      return one!.reduce(
        (most, value, at) => Math.max(most, Math.abs(value - other![at]!)),
        0,
      )
    },
    pictures.map((picture) => [...picture]),
  )

test('the search opens from the sidebar and with the shortcut', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Quick Finders')
  const member = await addTeammate(page, browser, 'Mia Mate')
  for (const [who, platform, shortcut, other, label] of [
    [page, 'MacIntel', 'Meta+k', 'Control+k', '⌘K'],
    [member, 'Win32', 'Control+k', 'Meta+k', 'Ctrl+K'],
  ] as const) {
    await useComputer(who, platform)
    for (const width of [1280, 375]) {
      await who.setViewportSize({ width, height: 667 })
      await who.goto('/dashboard/notifications')
      const hint = button(who).getByText(label)
      if (width === 1280) await expect(hint).toBeVisible()
      else {
        await expect(hint).toBeAttached()
        await expect(hint).toBeHidden()
        // These are still on the screen beside it.
        for (const name of ['Home', 'Notifications', 'Jobs']) {
          await expect(
            who
              .getByRole('navigation', { name: 'Main' })
              .getByRole('link', { name }),
          ).toBeInViewport({ ratio: 1 })
        }
      }
      await button(who).click()
      await expect(field(who)).toBeFocused()
      await expect(
        dialog(who).getByText('Find candidates, jobs and settings.'),
      ).toBeVisible()
      await field(who).fill('x')
      await who.keyboard.press('Escape')
      await expect(dialog(who)).toHaveCount(0)
      await expect(button(who)).toBeFocused()

      await who.keyboard.press(other)
      await expect(dialog(who)).toHaveCount(0)
      await who.keyboard.press(shortcut)
      await expect(field(who)).toBeFocused()
      await expect(field(who)).toHaveValue('')
      await who.keyboard.press(shortcut)
      await expect(dialog(who)).toHaveCount(0)
      await button(who).click()
      await dialog(who).getByRole('button', { name: 'Close' }).click()
      await expect(dialog(who)).toHaveCount(0)
      await expect(button(who)).toBeFocused()
      await button(who).click()
      await expect(dialog(who)).toBeVisible()
      // Radix listens for clicks beside a dialog a moment after it is there. No
      // person is that quick.
      await dialog(who).evaluate((element) =>
        Promise.all(element.getAnimations().map(({ finished }) => finished)),
      )
      await who.mouse.click(5, 660)
      await expect(dialog(who)).toHaveCount(0)
      await expect(button(who)).toBeFocused()
    }
  }
})

test('the first click after a key closed the search works at once', async ({
  page,
}) => {
  await useComputer(page, 'Win32')
  await signUpWithCompany(page, 'Olga Owner', 'Quick Clickers')
  const menu = page.getByRole('navigation', { name: 'Main' })
  const overlay = page.locator('[data-slot=dialog-overlay]')
  // So that it is still there, however slow this computer is.
  await page.addStyleTag({
    content: '[data-slot=dialog-overlay] { animation-duration: 5s !important }',
  })
  for (const [key, name] of [
    ['Escape', 'Jobs'],
    ['Control+k', 'Reports'],
  ] as const) {
    const box = (await menu.getByRole('link', { name }).boundingBox())!
    await button(page).click()
    await expect(field(page)).toBeFocused()
    await page.keyboard.press(key)
    await expect(dialog(page)).toHaveCount(0)
    await expect(overlay).toHaveAttribute('data-state', 'closed')
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect(heading(page, name)).toBeVisible()
    await expect(overlay).toHaveCount(0, { timeout: 10_000 })
  }

  // The rest of a double click still opens nothing, beside it and on "Close".
  const address = page.url()
  const box = (await menu.getByRole('link', { name: 'Jobs' }).boundingBox())!
  await button(page).click()
  await expect(field(page)).toBeFocused()
  await page.waitForTimeout(600)
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
  await expect(dialog(page)).toHaveCount(0)
  await expect(overlay).toHaveCount(0, { timeout: 10_000 })
  await button(page).click()
  await expect(field(page)).toBeFocused()
  await page.waitForTimeout(600)
  await dialog(page).getByRole('button', { name: 'Close' }).dblclick()
  await expect(dialog(page)).toHaveCount(0)
  await page.waitForTimeout(300)
  expect(page.url()).toBe(address)
})

test('the shortcut works while typing, but not over another dialog or menu', async ({
  page,
}) => {
  await useComputer(page, 'Win32')
  await signUpWithCompany(page, 'Olga Owner', 'Busy Typists')
  await createDraft(page, 'Cook', 'Work')
  const title = page.getByLabel('Job title')
  await title.fill('Cook and baker')
  await page.keyboard.press('Control+k')
  await expect(field(page)).toBeFocused()
  await field(page).fill('waiter')
  await page.keyboard.press('Escape')
  await expect(title).toBeFocused()
  await expect(title).toHaveValue('Cook and baker')

  // In the text editor, what is typed goes on where it was.
  const text = page.getByRole('textbox', { name: 'Description' })
  await text.press('End')
  await page.keyboard.type(' hard')
  await page.keyboard.press('Control+k')
  await expect(field(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(text).toBeFocused()
  await page.keyboard.type(' always')
  await expect(text).toHaveText('Work hard always')
  await page.getByRole('button', { name: 'Discard' }).click()

  await page.getByRole('button', { name: 'More' }).click()
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('Control+k')
  await expect(page.getByRole('menu')).toBeVisible()
  await expect(dialog(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /^Hiring team of / }).click()
  await expect(page.getByRole('dialog', { name: 'Hiring team' })).toBeVisible()
  await page.keyboard.press('Control+k')
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await expect(dialog(page)).toHaveCount(0)
})

test('Back and Forward close the search', async ({ page }) => {
  await useComputer(page, 'Win32')
  await signUpWithCompany(page, 'Olga Owner', 'Went Back')
  await publishJob(page, 'Cook')
  const menu = page.getByRole('navigation', { name: 'Main' })
  const jobs = heading(page, 'Jobs')
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 667 })
    await goHome(page)
    await menu.getByRole('link', { name: 'Jobs' }).click()
    await expect(jobs).toBeVisible()
    for (const [go, place] of [
      [() => page.goBack(), heading(page, 'Home')],
      [() => page.goForward(), jobs],
    ] as const) {
      // From something that goes away with the page.
      await page.getByRole('main').getByRole('link').first().focus()
      await page.keyboard.press('Control+k')
      await expect(field(page)).toBeFocused()
      await field(page).fill('cook')
      await go()
      await expect(place).toBeVisible()
      await expect(dialog(page)).toHaveCount(0)
      await expect(button(page)).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(menu.getByRole('link', { name: 'Home' })).toBeFocused()
    }
  }

  // The list changes the address by itself a moment later. Until then, time
  // stands still.
  await page.clock.install()
  await page.goto('/dashboard/jobs', { waitUntil: 'networkidle' })
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 60_000)
  await page.getByLabel('Search title or location').fill('waiter')
  await page.keyboard.press('Control+k')
  await expect(field(page)).toBeFocused()
  expect(page.url()).not.toContain('waiter')
  await page.clock.resume()
  await expect(page).toHaveURL(/waiter/)
  await page.waitForTimeout(300)
  await expect(field(page)).toBeFocused()
})

test('closing a message leaves the cursor in the search where it was', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Kept Cursors')
  await goHome(page)
  await page.route('**/api/auth/sign-out', (route) => route.abort())
  const message = page.locator('[data-sonner-toast]')
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 667 })
    for (const { keys, selected, typed, result } of [
      { keys: [], selected: '', typed: ' Co', result: 'Sara Co' },
      {
        keys: ['ArrowLeft', 'ArrowLeft'],
        selected: '',
        typed: 'x',
        result: 'Saxra',
      },
      {
        keys: ['ArrowLeft', 'Shift+ArrowLeft', 'Shift+ArrowLeft'],
        selected: 'ar',
        typed: 'x',
        result: 'Sxa',
      },
    ]) {
      await page.getByRole('button', { name: /account menu$/ }).click()
      await page.getByRole('menuitem', { name: 'Sign out' }).click()
      await expect(message).toHaveText(/^You are not signed out yet\./)
      await openSearch(page)
      await page.keyboard.type('Sara')
      for (const key of keys) await page.keyboard.press(key)
      await message.getByRole('button', { name: 'Close message' }).click()
      await expect(message).toHaveCount(0)
      await expect(field(page)).toBeFocused()
      expect(await page.evaluate(() => getSelection()?.toString())).toBe(
        selected,
      )
      await page.keyboard.type(typed)
      await expect(field(page)).toHaveValue(result)
      await page.keyboard.press('Escape')
      await expect(dialog(page)).toHaveCount(0)
    }
  }
})

test('the focus ring in the main menu is whole on a phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 667 })
  await signUpWithCompany(page, 'Olga Owner', 'Whole Rings')
  await goHome(page)
  const menu = page.getByRole('navigation', { name: 'Main' })
  const entries = menu.locator('a, button')
  await expect(entries).toHaveCount(8)
  /** How far the ring is inside the menu, on the side with the least room. */
  const room = () =>
    menu.evaluate((nav) => {
      const entry = document.activeElement!
      const { outlineStyle, outlineWidth, outlineOffset } =
        getComputedStyle(entry)
      if (outlineStyle !== 'solid') return -Infinity
      const ring = parseFloat(outlineWidth) + parseFloat(outlineOffset)
      const box = entry.getBoundingClientRect()
      const edge = nav.getBoundingClientRect()
      return Math.min(
        box.left - ring - Math.max(edge.left, 0),
        box.top - ring - edge.top,
        Math.min(edge.right, innerWidth) - box.right - ring,
        edge.bottom - box.bottom - ring,
      )
    })
  await button(page).focus()
  const order = [0, 1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2, 1, 0]
  for (const [step, index] of order.entries()) {
    if (step > 0) await page.keyboard.press(step > 7 ? 'Shift+Tab' : 'Tab')
    await expect(entries.nth(index)).toBeFocused()
    await expect
      .poll(room, { message: `step ${step}` })
      .toBeGreaterThanOrEqual(0)
  }
  expect(await overflow(page)).toBeLessThanOrEqual(0)
})

test('the current entry of the main menu does not cover the focus ring beside it', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Rings On Top')
  const menu = page.getByRole('navigation', { name: 'Main' })
  const entries = menu.locator('a, button')
  const places = () =>
    entries.evaluateAll((all) =>
      all.map((entry) => JSON.stringify(entry.getBoundingClientRect())),
    )
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 667 })
    // The entry before the current one gets the focus from either side.
    for (const [path, index, from, key] of [
      ['/dashboard', 0, 1, 'Shift+Tab'],
      ['/dashboard/jobs', 1, 0, 'Tab'],
      ['/dashboard/jobs', 1, 2, 'Shift+Tab'],
    ] as const) {
      await page.goto(path, { waitUntil: 'networkidle' })
      const before = await places()
      await entries.nth(from).focus()
      await page.keyboard.press(key)
      const entry = entries.nth(index)
      await expect(entry).toBeFocused()
      expect(await places()).toEqual(before)

      // The ring looks the same as when nothing can lie on top of it.
      const { x, y, width: wide, height } = (await entry.boundingBox())!
      const clip = { x: x - 6, y: y - 6, width: wide + 12, height: height + 12 }
      const ring = await page.screenshot({ clip })
      await entry.evaluate((focused) => {
        focused.style.position = 'relative'
        focused.style.zIndex = '1'
      })
      // Chrome may draw the same thing with a tiny difference in colour.
      expect(
        await difference(page, ring, await page.screenshot({ clip })),
      ).toBeLessThan(10)
    }
  }
  expect(await overflow(page)).toBeLessThanOrEqual(0)
})

test('finds people, jobs of every status and settings, with the keyboard', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Found Things')
  const board = await createBoard(page, 'Team cook', {
    Applied: ['Teama One', 'Steam Two'],
  })
  await createDraft(page, 'Team waiter', 'Work')
  await publishJob(page, 'Team host')
  await queryDatabase(
    'open',
    `update job set status = 'archived' where id = $1`,
    [board.split('/')[3]!],
  )
  await openSearch(page, ' team ')
  await expect(options(page)).toHaveText([
    'Teama OneTeama.One@example.com · Team cook',
    'Steam TwoSteam.Two@example.com · Team cook',
    'Team host',
    'Team waiterDraft',
    'Team cookArchived',
    'Team',
  ])
  for (const [name, count] of [
    ['Candidates', 2],
    ['Jobs', 3],
    ['Settings', 1],
  ] as const) {
    await expect(group(page, name).getByRole('option')).toHaveCount(count)
  }
  await expect(dialog(page).getByRole('status')).toHaveText('6 results')
  await expect(marked(page)).toHaveText(/^Teama One/)
  await expect(field(page)).toHaveAttribute(
    'aria-activedescendant',
    (await marked(page).getAttribute('id'))!,
  )
  for (let n = 0; n < 3; n++) await page.keyboard.press('ArrowDown')
  await expect(marked(page)).toHaveText('Team waiterDraft')
  await page.keyboard.press('ArrowUp')
  await expect(marked(page)).toHaveText('Team host')
  await page.keyboard.press('Enter')
  await expect(heading(page, 'Team host')).toBeVisible()
  await expect(page).toHaveURL(/\/details$/)
  await expect(dialog(page)).toHaveCount(0)

  // From the first to the last, and a candidate opens the application.
  await openSearch(page, 'team')
  await expect(options(page)).toHaveCount(6)
  await page.keyboard.press('ArrowUp')
  await expect(marked(page)).toHaveText('Team')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/settings\/team$/)
  await openSearch(page, 'steam.two@')
  await option(page, /Steam Two/).click()
  await expect(heading(page, 'Steam Two')).toBeVisible()
  await expect(page).toHaveURL(/\/applications\//)

  // In a new tab.
  await openSearch(page, 'teama')
  const opened = page.context().waitForEvent('page')
  await option(page, /Teama One/).click({ modifiers: ['ControlOrMeta'] })
  await expect(heading(await opened, 'Teama One')).toBeVisible()
  await expect(dialog(page)).toHaveCount(0)
  await expect(heading(page, 'Steam Two')).toBeVisible()

  // Texts that are no search, or hold signs with a meaning elsewhere.
  await openSearch(page, '   ')
  await expect(
    dialog(page).getByText('Find candidates, jobs and settings.'),
  ).toBeVisible()
  for (const sign of ['%', '_', '\\']) {
    await field(page).fill(sign)
    await expect(
      dialog(page).getByText(`Nothing matches "${sign}".`),
    ).toBeVisible()
  }
  await field(page).fill('')
  await page.keyboard.insertText('x'.repeat(250))
  await expect(field(page)).toHaveValue('x'.repeat(200))
  await page.keyboard.press('Escape')

  // A member finds no settings but their own.
  const member = await addTeammate(page, browser, 'Mia Mate')
  await openSearch(member, 'team')
  await expect(
    dialog(member).getByText('Nothing matches "team".'),
  ).toBeVisible()
  for (const text of ['notifications', 'notification settings', 'email']) {
    await field(member).fill(text)
    await expect(options(member)).toHaveText(['Notification settings'])
  }
  await member.keyboard.press('Enter')
  await expect(member).toHaveURL(/\/dashboard\/notifications$/)
  await expect(member).toHaveTitle('Notification settings · HirePug')
})

/** The text that a request searches for, if it does. */
const searchedText = (url: string) =>
  /"q"|%22q%22/.test(url)
    ? (['ann', 'bob'].find((text) => url.includes(text)) ?? '')
    : undefined

test('only the results for the text in the field show', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Slow Answers')
  await createBoard(page, 'Cook', { Applied: ['Ann One', 'Bob Two'] })
  const address = page.url()
  const slow = Promise.withResolvers<void>()
  let asked = 0
  await page.route('**/_serverFn/**', async (route) => {
    if (searchedText(route.request().url()) === 'ann') {
      asked++
      await slow.promise
    }
    // The page may have cancelled it.
    await route.continue().catch(() => {})
  })
  await openSearch(page, 'ann')
  await expect.poll(() => asked).toBe(1)
  await page.keyboard.press('Enter')
  await expect(dialog(page).getByText('Searching…')).toBeVisible()
  await expect(options(page)).toHaveCount(0)
  await field(page).fill('bob')
  await expect(options(page)).toHaveText([/^Bob Two/])
  slow.resolve()
  await page.waitForTimeout(500)
  await expect(options(page)).toHaveText([/^Bob Two/])
  expect(page.url()).toBe(address)
  // Nothing of the text before, also not for a moment.
  await field(page).fill('ann')
  expect(await options(page).count()).toBe(0)
  await expect(options(page)).toHaveText([/^Ann One/])
})

test('typing on or closing the search cancels the request that waits', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Cancelled Searches')
  await createBoard(page, 'Cook', { Applied: ['Ann One', 'Bob Two'] })
  const cancelled: Array<string | undefined> = []
  page.on('requestfailed', (request) => {
    if (request.failure()?.errorText === 'net::ERR_ABORTED')
      cancelled.push(searchedText(request.url()))
  })
  let asked = 0
  // The first two searches never get an answer.
  await page.route('**/_serverFn/**', async (route) => {
    if (searchedText(route.request().url()) === 'ann' && ++asked <= 2) return
    await route.continue()
  })
  await openSearch(page, 'ann')
  await expect.poll(() => asked).toBe(1)
  expect(cancelled).toEqual([])
  await field(page).fill('bob')
  await expect.poll(() => cancelled).toEqual(['ann'])
  await expect(options(page)).toHaveText([/^Bob Two/])

  await field(page).fill('ann')
  await expect.poll(() => asked).toBe(2)
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toBeHidden()
  await expect.poll(() => cancelled).toEqual(['ann', 'ann'])
  await openSearch(page, 'ann')
  await expect(options(page)).toHaveText([/^Ann One/])
  await expect(dialog(page).getByRole('alert')).toHaveCount(0)
})

test('says why a search failed, and tries again', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Lost Searches')
  await createBoard(page, 'Team cook', { Applied: ['Ann One'] })
  await openSearch(page)
  await page.context().setOffline(true)
  await field(page).fill('team')
  const error = dialog(page).getByText(
    'HirePug could not be reached. Check your connection and try again.',
  )
  await expect(error).toBeVisible()
  await expect(options(page)).toHaveText(['Team'])
  await field(page).fill('ann')
  await expect(error).toBeHidden()
  await expect(error).toBeVisible()
  await expect(options(page)).toHaveCount(0)
  await page.context().setOffline(false)
  await dialog(page).getByRole('button', { name: 'Try again' }).click()
  await expect(options(page)).toHaveText([/^Ann One/])
  await expect(error).toBeHidden()
  await expect(field(page)).toBeFocused()
})

test('opening a result asks about unsaved changes first', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Unsaved Finds')
  await createDraft(page, 'Cook', 'Work')
  const title = page.getByLabel('Job title')
  await title.fill('Chef')
  const address = page.url()
  const asked: string[] = []
  page.once('dialog', async (question) => {
    asked.push(question.message())
    await question.dismiss()
  })
  await openSearch(page, 'default stages')
  await expect(options(page)).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect.poll(() => asked).toHaveLength(1)
  await expect(dialog(page)).toHaveCount(0)
  await expect(title).toHaveValue('Chef')
  expect(page.url()).toBe(address)
  page.once('dialog', (question) => question.accept())
  await openSearch(page, 'default stages')
  await expect(options(page)).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/settings\/stages$/)
})

test('Home shows what was viewed last', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Looked At')
  await expect(recent(page)).toHaveCount(0)
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await goHome(page)
  await expect(recentLinks(page)).toHaveText(['CookDraft'])
  await page.goto(board)
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(heading(page, 'Ann One')).toBeVisible()
  const application = page.url()
  // Without a reload, too.
  const home = page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Home' })
  await home.click()
  await expect(recentLinks(page)).toHaveText(['Ann OneCook', 'CookDraft'])
  await recentLinks(page).last().click()
  // The tab that was open.
  await expect(page).toHaveURL(new RegExp(`${board}$`))
  await expect(heading(page, 'Cook')).toBeVisible()
  await home.click()
  await expect(recentLinks(page)).toHaveText(['CookDraft', 'Ann OneCook'])
  await page.reload()
  await expect(recentLinks(page)).toHaveText(['CookDraft', 'Ann OneCook'])
  await recentLinks(page).last().click()
  await expect(page).toHaveURL(application)

  // The same person on another page, and one that does not exist.
  await page.getByRole('link', { name: /see all applications/ }).click()
  await expect(page.getByText('Personal data')).toBeVisible()
  await page.goto(`/dashboard/jobs/${crypto.randomUUID()}`)
  await expect(
    page.getByRole('heading', { name: 'Page not found' }),
  ).toBeVisible()
  await goHome(page)
  await expect(recentLinks(page)).toHaveText([
    'Ann OneAll applications',
    'CookDraft',
  ])

  // Ids only, and the current names.
  const kept = await page.evaluate(() => JSON.stringify({ ...localStorage }))
  expect(kept).toContain(board.split('/')[3]!)
  expect(kept).not.toMatch(/Ann|Cook|example\.com/i)
  await queryDatabase(
    'open',
    `update candidate set full_name = 'Ann Married' from organization
     where organization.id = organization_id and name = $1`,
    ['Looked At'],
  )
  await goHome(page)
  await expect(recentLinks(page).first()).toHaveText(
    'Ann MarriedAll applications',
  )
  await queryDatabase(
    'open',
    `delete from candidate using organization
     where organization.id = organization_id and name = $1`,
    ['Looked At'],
  )
  await goHome(page)
  await expect(recentLinks(page)).toHaveText(['CookDraft'])
})

test('nobody else sees what someone viewed', async ({ page, browser }) => {
  test.slow()
  const owner = await signUpWithCompany(page, 'Olga Owner', 'Own Views')
  const member = await addTeammate(page, browser, 'Mia Mate')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await shareJobs('Own Views')
  await member.goto(board)
  await member.getByRole('link', { name: 'Ann One' }).click()
  await expect(heading(member, 'Ann One')).toBeVisible()
  await goHome(member)
  await expect(recentLinks(member)).toHaveText(['Ann OneCook', 'CookDraft'])

  // Taken off the job.
  await queryDatabase(
    'open',
    `delete from job_member using "user", organization
     where "user".id = user_id and "user".name = 'Mia Mate'
       and organization.id = organization_id and organization.name = $1`,
    ['Own Views'],
  )
  await goHome(member)
  await expect(recent(member)).toHaveCount(0)
  await shareJobs('Own Views')
  await goHome(member)
  await expect(recentLinks(member)).toHaveCount(2)
  await openSearch(member, 'ann')
  await expect(options(member)).toHaveCount(1)
  await member.keyboard.press('Escape')

  await member.getByRole('button', { name: /account menu$/ }).click()
  await member.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(member.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await member.goBack()
  await expect(member.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await expect(member.getByText('Ann One')).toHaveCount(0)

  // Someone else in the same browser, and then in another organization.
  await signIn(member, owner)
  await expect(heading(member, 'Home')).toBeVisible()
  await goHome(member)
  await expect(recent(member)).toHaveCount(0)
  await goHome(page)
  await expect(recentLinks(page)).toHaveText(['CookDraft'])
  await page.goto('/create-organization')
  const next = page.getByRole('button', { name: 'Continue', exact: true })
  await expect(next).toBeEnabled()
  await page.getByLabel('Company name').fill('Other Views')
  await expect(page.getByText(/is available\./)).toBeVisible()
  await next.click()
  await expect(heading(page, 'Home')).toBeVisible()
  await goHome(page)
  await expect(recent(page)).toHaveCount(0)
})

/** Someone comes back to a tab that was open, after more than a minute. Then it
 * asks again who is signed in, which is someone else by now. */
async function returnTo(page: Page, name: string) {
  await page.clock.fastForward('02:00')
  const refused = page.waitForResponse((response) => response.status() === 409)
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  )
  await refused
  await expect(
    page.getByRole('button', { name: `${name}, account menu` }),
  ).toBeVisible()
}

test('a tab that was open stays with who opened it', async ({
  page,
  browser,
}) => {
  test.slow()
  const owner = await signUpWithCompany(page, 'Olga Owner', 'Shared Desk')
  const home = await addTeammate(page, browser, 'Mia Mate')
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two'],
  })
  await shareJobs('Shared Desk')
  const context = home.context()
  await context.clock.install()
  const [candidate, visited, other] = [
    await context.newPage(),
    await context.newPage(),
    await context.newPage(),
  ]
  const stored = () =>
    other.evaluate(() =>
      Object.entries(localStorage).filter(([key]) =>
        key.startsWith('hirepug:recently-viewed:'),
      ),
    )
  const refused = (tab: Page) =>
    expect(
      tab.getByRole('heading', { name: 'You can’t open this page' }),
    ).toBeVisible()

  // This one keeps Ann's page in memory, below the board in the list.
  await visited.goto(board)
  await visited.getByRole('link', { name: 'Ann One' }).click()
  await expect(heading(visited, 'Ann One')).toBeVisible()
  await visited.goBack()
  await expect(visited.getByRole('link', { name: 'Ben Two' })).toBeVisible()
  await candidate.goto(board, { waitUntil: 'networkidle' })
  await goHome(home)
  await expect(recentLinks(home)).toHaveText(['CookDraft', 'Ann OneCook'])
  await other.goto('/sign-in')
  const before = await stored()
  expect(before).toHaveLength(1)

  await context.clearCookies()
  await signIn(other, owner)
  await expect(heading(other, 'Home')).toBeVisible()
  await returnTo(home, 'Mia Mate')
  await expect(recentLinks(home)).toHaveText(['CookDraft', 'Ann OneCook'])
  await expect(home.getByText('Olga Owner')).toHaveCount(0)

  // Neither a page in memory nor a new one counts as viewed, for either.
  await visited.goForward()
  await refused(visited)
  await candidate.getByRole('link', { name: 'Ben Two' }).click()
  await refused(candidate)
  expect(await stored()).toEqual(before)

  await goHome(home)
  await expect(
    home.getByRole('button', { name: 'Olga Owner, account menu' }),
  ).toBeVisible()
  await expect(recent(home)).toHaveCount(0)
  await other.goto(board)
  await other.getByRole('link', { name: 'Ben Two' }).click()
  await expect(heading(other, 'Ben Two')).toBeVisible()
  await goHome(home)
  await expect(recentLinks(home)).toHaveText(['Ben TwoCook', 'CookDraft'])
  expect(await stored()).toEqual(expect.arrayContaining(before))
})

test('long names fit on a phone, and the marked result stays in view', async ({
  page,
}) => {
  test.slow()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signUpWithCompany(page, 'Olga Owner', 'Long Finds')
  const title = 'Cook'.padEnd(120, 'k')
  const name = 'Cook'.padEnd(38, 'n')
  const board = await createBoard(page, title, {
    Applied: [name, ...[1, 2, 3, 4, 5].map((n) => `Cook ${n}`)],
  })
  await page.setViewportSize({ width: 375, height: 667 })
  await page.getByRole('link', { name }).click()
  await expect(heading(page, name)).toBeVisible()
  await goHome(page)
  await expect(recentLinks(page)).toHaveCount(2)
  expect(await overflow(page)).toBeLessThanOrEqual(0)
  expect(await axe(page)).toEqual([])
  for (const link of await recentLinks(page).all()) {
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  }

  await openSearch(page, 'cook')
  await expect(options(page)).toHaveCount(6)
  await expect(
    group(page, 'Candidates').getByText(
      'More match. Type more to narrow it down.',
    ),
  ).toBeAttached()
  expect(await overflow(page)).toBeLessThanOrEqual(0)
  await expect(dialog(page).getByRole('status')).toHaveText(
    '6 results. More match. Type more to narrow it down.',
  )
  const list = dialog(page).getByRole('listbox')
  expect(
    await list.evaluate((box) => [
      box.scrollWidth - box.clientWidth,
      box.scrollHeight > box.clientHeight,
    ]),
  ).toEqual([0, true])
  for (const result of await options(page).all()) {
    expect((await result.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  }
  expect(await axe(page)).toEqual([])
  for (let n = 0; n < 6; n++) {
    await page.keyboard.press('ArrowDown')
    await expect(marked(page)).toBeInViewport({ ratio: 0.95 })
  }
  await expect(marked(page)).toHaveText(/^Cook/)
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(board.replace(/applicants$/, '')))
})

test.describe('with billing on', () => {
  test.use({ baseURL: 'http://localhost:3105' })

  test('the search and "Recently viewed" work in a read-only company', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Lapsed Finds')
    await createDraft(page, 'Cook', 'Work')
    await queryDatabase(
      'billing',
      `update subscription set trial_ends_at = now() - interval '1 minute'
       from organization where organization.id = organization_id and name = $1`,
      ['Lapsed Finds'],
    )
    await goHome(page)
    await expect(page.getByText(/read-only until a plan/)).toBeVisible()
    await expect(recentLinks(page)).toHaveText(['CookDraft'])
    await openSearch(page, 'cook')
    await expect(options(page)).toHaveText(['CookDraft'])
    await field(page).fill('billing')
    await expect(options(page)).toHaveText(['Billing'])
  })
})
