import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import {
  addCandidate,
  composer,
  createBoard,
  createDraft,
  departmentField,
  expect,
  locationField,
  openTab,
  publishDraft,
  queryDatabase,
  reasonField,
  recordedEmails,
  setStatus,
  signUpWithCompany,
  test,
  withoutSample,
} from './fixtures.ts'

const menu = (page: Page) => page.getByRole('menu')
const options = (page: Page) => page.getByRole('listbox').getByRole('option')
const cardMenu = (page: Page, name: string) =>
  page.getByRole('button', { name: `Move ${name} to another stage` })
const button = (page: Page, name: string) =>
  // A select hides the rest of the page from screen readers.
  page.getByRole('button', { name, exact: true, includeHidden: true })

/** Whether an open menu or list is in front at a point. Fails for a point outside
 * the window, where nobody can click. */
async function isOnMenu(page: Page, at: readonly [number, number]) {
  const found = await page.evaluate(([x, y]) => {
    const front = document.elementFromPoint(x, y)
    return front && front.closest('[role=menu], [role=listbox]') !== null
  }, at)
  expect(
    found,
    `The point ${at.join(', ')} is outside the window`,
  ).not.toBeNull()
  return found
}

/** Clicks where something is, whatever is in front of it. */
async function clickAt(page: Page, target: Locator, touch = false) {
  const box = (await target.boundingBox())!
  const at = [box.x + 8, box.y + box.height / 2] as const
  // A click on the open menu itself would test something else.
  expect(await isOnMenu(page, at)).toBe(false)
  if (touch) await page.touchscreen.tap(...at)
  else await page.mouse.click(...at)
}

/** Opens a menu, once React is ready. */
const open = (page: Page, trigger: Locator) =>
  expect(async () => {
    await trigger.click()
    await expect(menu(page)).toBeVisible({ timeout: 1000 })
  }).toPass()

/** Presses a menu's button once on each page that loads, at the first moment that
 * it is enabled. From inside the page: a press from outside comes later. */
const pressWhenEnabled = (page: Page, label: string, how: 'click' | 'key') =>
  page.addInitScript(
    ([name, by]) => {
      const observer = new MutationObserver(() => {
        const trigger = document.querySelector<HTMLElement>(
          `[aria-label="${name}"]:enabled`,
        )
        if (!trigger) return
        observer.disconnect()
        trigger.focus()
        const init = { bubbles: true, cancelable: true }
        trigger.dispatchEvent(
          by === 'key'
            ? new KeyboardEvent('keydown', { ...init, key: 'Enter' })
            : new PointerEvent('pointerdown', init),
        )
        if (by === 'click') trigger.click()
      })
      observer.observe(document, {
        attributes: true,
        childList: true,
        subtree: true,
      })
    },
    [label, how] as const,
  )

const axeProblems = async (page: Page, ...without: string[]) =>
  (
    await new AxeBuilder({ page })
      .disableRules(without)
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
  ).violations.map(({ id, nodes }) => [id, nodes.map((node) => node.html)])

/** The line around each item that has one, such as "Offer rgb(29, 91, 208)". */
const marked = (items: Locator) =>
  items.evaluateAll((all) =>
    all
      .map((item) => ({ item, style: getComputedStyle(item) }))
      .filter(({ style }) => style.outlineStyle !== 'none')
      .map(
        ({ item, style }) =>
          `${item.textContent} ${style.outlineWidth} ${style.outlineColor}`,
      ),
  )
const blue = '2px rgb(29, 91, 208)'
const red = '2px rgb(168, 56, 15)'

for (const touch of [false, true]) {
  test.describe(touch ? 'on a phone' : 'on a computer', () => {
    if (touch) {
      test.use({ viewport: { width: 375, height: 667 }, hasTouch: true })
    }

    test('a click beside the menu of a card opens no other card', async ({
      page,
    }, { repeatEachIndex }) => {
      // Another company each time with --repeat-each.
      const company = `Beside ${touch} ${repeatEachIndex}`
      await signUpWithCompany(page, 'Olga Owner', company)
      const board = await createBoard(page, 'Baker', {
        // Wanda is below the menu of Rosa. Cards are higher for a finger.
        Applied: ['Rosa Rye', ...(touch ? 'BCDE' : 'BCDEFG'), 'Wanda Wheat'],
      })
      const other = page.getByRole('link', { name: 'Wanda Wheat' })
      // Until the page is ready, a click on the menu scrolls it elsewhere.
      await expect(cardMenu(page, 'Rosa Rye')).toBeEnabled()
      await cardMenu(page, 'Rosa Rye').evaluate((element) =>
        element.scrollIntoView(),
      )
      await open(page, cardMenu(page, 'Rosa Rye'))
      // Another card's own menu does not open either.
      for (const beside of [cardMenu(page, 'Wanda Wheat'), other]) {
        if ((await menu(page).count()) === 0) {
          await open(page, cardMenu(page, 'Rosa Rye'))
        }
        await clickAt(page, beside, touch)
        await expect(menu(page)).toHaveCount(0)
        await expect(cardMenu(page, 'Rosa Rye')).toBeFocused()
        expect(new URL(page.url()).pathname).toBe(board)
      }
      await clickAt(page, other, touch)
      await expect(
        page.getByRole('heading', { name: 'Wanda Wheat' }),
      ).toBeVisible()
    })
  })
}

test('the first click beside a button menu only closes it', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Beside Buttons')
  const board = await createBoard(page, 'Baker', {
    Applied: ['Rosa Rye', 'Wanda Wheat'],
  })
  const more = button(page, 'More')
  await open(page, more)
  await clickAt(page, button(page, 'Publish job'))
  await expect(menu(page)).toHaveCount(0)
  await expect(more).toBeFocused()
  await expect(page.getByText('Draft', { exact: true })).toBeVisible()
  // Its own button closes it too.
  await open(page, more)
  await clickAt(page, more)
  await expect(menu(page)).toHaveCount(0)
  // A key works right after a press that is no click.
  await open(page, more)
  const publish = (await button(page, 'Publish job').boundingBox())!
  await page.mouse.move(publish.x + 9, publish.y + 9)
  await page.mouse.down()
  await expect(menu(page)).toHaveCount(0)
  await page.keyboard.press('Enter')
  await expect(menu(page)).toBeVisible()
  await page.mouse.up()
  await expect(menu(page)).toBeVisible()
  await page.keyboard.press('Escape')

  // The stage of a person, a select.
  await page.getByRole('link', { name: 'Wanda Wheat' }).click()
  const stage = page.getByRole('combobox', { name: 'Stage' })
  await stage.click()
  await expect(options(page).first()).toBeFocused()
  // Radix listens for clicks a moment after it opens.
  await expect(async () => {
    await clickAt(page, button(page, 'Mark withdrawn'))
    await expect(options(page)).toHaveCount(0, { timeout: 500 })
  }).toPass()
  await expect(stage).toBeFocused()
  await expect(button(page, 'Mark withdrawn')).toBeEnabled()
  // Someone can go on writing after closing "Mention". High enough to show the
  // button at the top of the page as well.
  await page.setViewportSize({ width: 1280, height: 1400 })
  await openTab(page, 'Notes')
  await open(page, button(page, 'Mention'))
  await clickAt(page, button(page, 'Mark withdrawn'))
  await expect(menu(page)).toHaveCount(0)
  await expect(page.getByLabel('Add a note')).toBeFocused()
  await expect(button(page, 'Mark withdrawn')).toBeEnabled()

  await setStatus(board, 'Rosa Rye', 'rejected')
  await page.goto(`${board}?view=table&tab=rejected`)
  await page.getByRole('link', { name: 'Rosa Rye' }).click()
  await open(page, button(page, 'Add reason'))
  await clickAt(page, button(page, 'Re-qualify'))
  await expect(menu(page)).toHaveCount(0)
  await expect(button(page, 'Add reason')).toBeFocused()
  await expect(button(page, 'Re-qualify')).toBeVisible()

  await page.setViewportSize({ width: 800, height: 900 })
  await page.goto('/settings/departments')
  const settings = page.getByRole('button', { name: /, settings menu$/ })
  await open(page, settings)
  // Not "Add department": the menu lies over it.
  await clickAt(page, page.getByRole('link', { name: 'Candidates' }))
  await expect(menu(page)).toHaveCount(0)
  await expect(settings).toBeFocused()
  await expect(page).toHaveURL('/settings/departments')
})

test('a menu opens again while it is still fading out', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Quick Clicks')
  await createBoard(page, 'Baker', { Applied: ['Rosa Rye'] })
  // Longer than any click or change here takes.
  const slow = '[role=menu][data-state=closed] { animation-duration: 10s }'
  await page.addStyleTag({ content: slow })
  const more = button(page, 'More')
  await open(page, more)
  await page.keyboard.press('Escape')
  await expect(menu(page)).toHaveAttribute('data-state', 'closed')
  await more.click()
  await expect(menu(page)).toHaveAttribute('data-state', 'open')

  await page.goto('/dashboard/candidates')
  await page.addStyleTag({ content: slow })
  const stage = page.getByRole('button', { name: 'stage of Rosa Rye' })
  await open(page, stage)
  await page.getByRole('menuitem', { name: 'Screening' }).click()
  // The button does nothing while the change is saved.
  await expect(stage).toHaveAttribute('aria-disabled', 'false')
  await expect(menu(page)).toHaveAttribute('data-state', 'closed')
  await stage.click()
  await expect(
    page.getByRole('menuitem', { name: 'Screening Current' }),
  ).toBeVisible()
  await expect(menu(page)).toHaveAttribute('data-state', 'open')
})

test('a menu that fades out does nothing any more', async ({ page }) => {
  // So that the menu opens downwards, over the other cards.
  await page.setViewportSize({ width: 1280, height: 1000 })
  await signUpWithCompany(page, 'Olga Owner', 'Faded Menus')
  const board = await createBoard(page, 'Baker', {
    Applied: ['Rosa Rye', 'Bea Barley', 'Cas Corn', 'Dee Durum'],
  })
  let sent = 0
  page.on('request', (request) => {
    if (request.method() === 'POST') sent++
  })
  const downloads: string[] = []
  page.on('download', (file) => downloads.push(file.url()))
  const items = page.getByRole('menuitem')
  const state = (value: string) =>
    expect(menu(page)).toHaveAttribute('data-state', value)
  /** Clicks on the menu itself, where something else can be behind it. */
  const clickOnMenu = async (target: Locator) => {
    const { x, y, width, height } = (await target.boundingBox())!
    const at = [x + width / 2, y + height / 2] as const
    expect(await isOnMenu(page, at)).toBe(true)
    await page.mouse.click(...at)
  }
  /** Neither a click nor a key on an item does anything. */
  const isDead = async (item: Locator) => {
    await state('closed')
    await clickOnMenu(item)
    await item.focus()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Space')
    await state('closed')
  }
  const slow = () =>
    page.addStyleTag({
      content: '[role=menu][data-state=closed] { animation-duration: 60s }',
    })

  await slow()
  const rosa = cardMenu(page, 'Rosa Rye')
  for (const close of ['key', 'click']) {
    if (close === 'key') await open(page, rosa)
    else await rosa.click()
    await state('open')
    // Until it has stopped moving.
    await items.first().click({ trial: true })
    if (close === 'key') await page.keyboard.press('Escape')
    else await clickAt(page, page.getByRole('heading', { name: 'Offer' }))
    await isDead(items.filter({ hasText: 'Offer' }))
    // What is behind it.
    await clickOnMenu(cardMenu(page, 'Bea Barley'))
    await clickOnMenu(page.getByRole('link', { name: 'Cas Corn' }))
    await state('closed')
  }
  await page.waitForLoadState('networkidle')
  expect(new URL(page.url()).pathname).toBe(board)
  expect(sent).toBe(0)

  // A finger that is lifted when the menu is gone.
  const link = (await page
    .getByRole('link', { name: 'Cas Corn' })
    .boundingBox())!
  const finger = await page.context().newCDPSession(page)
  await finger.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: link.x + 20, y: link.y + 8 }],
  })
  await page.addStyleTag({
    content:
      '[role=menu][data-state=closed] { animation-duration: 0s !important }',
  })
  await expect(menu(page)).toHaveCount(0)
  await finger.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  })
  await page.waitForLoadState('networkidle')
  expect(new URL(page.url()).pathname).toBe(board)

  // The first choice is the only one.
  await page.goto(`${board}?view=table`)
  await slow()
  const stage = page.getByRole('button', { name: 'stage of Rosa Rye' })
  await open(page, stage)
  await items.filter({ hasText: 'Interview' }).click()
  await isDead(items.filter({ hasText: 'Offer' }))
  await expect(page.getByText('Rosa Rye moved to Interview')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await expect(stage).toHaveText('Interview')
  expect(sent).toBe(1)
  // A click beside it works at once.
  await button(page, 'Board').click()
  await expect(page).not.toHaveURL(/view=table/)

  // Links.
  await page.goto('/dashboard/candidates')
  await slow()
  await open(page, page.getByRole('button', { name: /account menu$/ }))
  await page.keyboard.press('Escape')
  await isDead(items.filter({ hasText: 'Notification settings' }))
  await page.reload()
  await slow()
  await open(page, button(page, 'Export CSV'))
  await page.keyboard.press('Escape')
  await isDead(items.first())
  await page.waitForLoadState('networkidle')
  await expect(page).toHaveURL('/dashboard/candidates')
  expect(downloads).toEqual([])
})

test('a click beside a list in a dialog or a form only closes the list', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signUpWithCompany(page, 'Olga Owner', 'Beside Lists')
  await createDraft(page, 'Baker', 'Bread')
  const details = page.url()
  const save = button(page, 'Save changes')
  await page.getByLabel('Job title').fill('Head baker')
  await departmentField(page).fill('Kit')
  await expect(options(page)).toHaveCount(1)
  await clickAt(page, save)
  await expect(options(page)).toHaveCount(0)
  await expect(departmentField(page)).toBeFocused()
  await expect(departmentField(page)).toHaveValue('No department')
  await expect(page.getByText('You have unsaved changes.')).toBeVisible()
  await clickAt(page, save)
  await expect(page.getByText('Changes saved')).toBeVisible()
  expect(page.url()).toBe(details)

  const email = await addCandidate(page, 'Rosa Rye')
  const dialog = page.getByRole('dialog')
  await button(page, 'Reject…').click()
  await page.getByLabel('Details (optional)').fill('No sourdough')
  for (const outside of [false, true]) {
    await reasonField(page).click()
    await expect(options(page)).toHaveCount(8)
    const reject = (await button(page, 'Reject').boundingBox())!
    // The list covers the rest of the button.
    const at: [number, number] = outside
      ? [8, 300]
      : [reject.x + reject.width / 2, reject.y + reject.height - 3]
    expect(await isOnMenu(page, at)).toBe(false)
    await page.mouse.click(...at)
    await expect(options(page)).toHaveCount(0)
    await expect(reasonField(page)).toBeFocused()
    await expect(reasonField(page)).toHaveValue('No reason')
    await expect(page.getByLabel('Details (optional)')).toHaveValue(
      'No sourdough',
    )
  }
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(button(page, 'Mark withdrawn')).toBeEnabled()

  // High enough to show the end of a long message and the button below it.
  await page.setViewportSize({ width: 1280, height: 1200 })
  // "Candidate added" would float over Send.
  await page.addStyleTag({ content: '[data-sonner-toaster] { display: none }' })
  await button(page, 'Send email').click()
  const message = page.getByRole('textbox', { name: 'Message' })
  const send = composer(page).getByRole('button', { name: 'Send' })
  await page.getByRole('textbox', { name: 'Subject' }).fill('Hello')
  await message.fill('A long line of text. '.repeat(90))
  await send.scrollIntoViewIfNeeded()
  // The version, below the menu of the app, is only text.
  for (const target of [send, page.getByText(/^HirePug \d/)]) {
    await message.pressSequentially('[')
    await expect(options(page)).toHaveCount(4)
    // A long message still scrolls.
    const top = await page.evaluate(() => window.scrollY)
    expect(top).toBeGreaterThan(0)
    // Not with hover(), which scrolls the page itself.
    const { x } = (await message.boundingBox())!
    await page.mouse.move(x + 8, 300)
    await page.mouse.wheel(0, -40)
    await expect
      .poll(() => page.evaluate(() => window.scrollY))
      .toBeLessThan(top)
    await clickAt(page, target)
    await expect(options(page)).toHaveCount(0)
    await expect(message).toBeFocused()
    await expect(message).toHaveValue(/\[$/)
  }
  await message.fill('Bye')
  expect(await recordedEmails(email)).toEqual([])
  await clickAt(page, send)
  await expect(message).toHaveValue('')
  await expect
    .poll(() => recordedEmails(email))
    .toMatchObject([{ subject: 'Hello', body: 'Bye' }])
})

test('one item in a menu is clearly marked', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signUpWithCompany(page, 'Olga Owner', 'Clear Marks')
  await createBoard(page, 'Baker', { Applied: ['Rosa Rye'] })
  const items = page.getByRole('menuitem')
  await open(page, cardMenu(page, 'Rosa Rye'))
  await page.keyboard.press('ArrowDown')
  // It is also the next stage.
  await expect.poll(() => marked(items)).toEqual([`ScreeningNext ${blue}`])
  await items.filter({ hasText: 'Offer' }).hover()
  await expect.poll(() => marked(items)).toEqual([`Offer ${blue}`])
  await page.keyboard.press('End')
  await expect.poll(() => marked(items)).toEqual([`Reject ${red}`])
  expect(await axeProblems(page)).toEqual([])
  await page.keyboard.press('Escape')

  await page.getByRole('link', { name: 'Rosa Rye' }).click()
  await page.getByRole('combobox', { name: 'Stage' }).click()
  await expect.poll(() => marked(options(page))).toEqual([`Applied ${blue}`])
  await page.keyboard.press('ArrowDown')
  await expect.poll(() => marked(options(page))).toEqual([`Screening ${blue}`])
  // Radix hides the page behind a select, but keeps the focus in the select.
  expect(await axeProblems(page, 'aria-hidden-focus')).toEqual([])
  await page.keyboard.press('Escape')

  await button(page, 'Reject…').click()
  await reasonField(page).click()
  // Once the reasons are there.
  await expect(options(page)).toHaveCount(8)
  await page.keyboard.press('ArrowDown')
  await expect
    .poll(() => marked(options(page)))
    .toEqual([`Not enough experience ${blue}`])
  expect(await axeProblems(page)).toEqual([])
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')

  await button(page, 'Send email').click()
  await page.getByRole('textbox', { name: 'Message' }).pressSequentially('[')
  await expect(options(page)).toHaveCount(4)
  await expect.poll(() => marked(options(page))).toEqual([`First name ${blue}`])
  expect(await axeProblems(page)).toEqual([])
})

test('the menu of a card shows long names in full', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signUpWithCompany(page, 'Olga Owner', 'Wordy Stages')
  const board = await createBoard(page, 'Baker', { Applied: ['Rosa Rye'] })
  const words = 'Interview with everyone who works in the kitchen every night'
  const word = 'Probearbeitstagvorstellungsgespraechsterminvereinbarungsrund'
  for (const [from, to] of [
    ['Screening', word],
    ['Interview', words],
  ] as const) {
    await queryDatabase(
      'open',
      'update stage set name = $3 where job_id = $1 and name = $2',
      [board.split('/')[3]!, from, to],
    )
  }
  const items = page.getByRole('menuitem')
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 700 })
    await page.goto(board)
    await open(page, cardMenu(page, 'Rosa Rye'))
    await expect(menu(page)).toHaveAccessibleName(
      'Move Rosa Rye to another stage',
    )
    await expect(items.filter({ hasText: word })).toHaveText(`${word}Next`)
    await expect(items.filter({ hasText: words })).toBeInViewport({ ratio: 1 })
    expect(
      await menu(page).evaluate((element) => {
        const { left, right } = element.getBoundingClientRect()
        return {
          inside: left >= 8 && right <= window.innerWidth - 8,
          cutOff: [element, ...element.querySelectorAll('*')]
            .filter((part) => part.scrollWidth > part.clientWidth)
            // Inline parts have no width of their own.
            .filter((part) => part.clientWidth > 0)
            .map((part) => part.textContent),
          sideways: document.documentElement.scrollWidth > window.innerWidth,
        }
      }),
    ).toEqual({ inside: true, cutOff: [], sideways: false })
    // Space around a name of several lines, and none added to the others.
    for (const name of [word, words]) {
      const item = items.filter({ hasText: name })
      const text = (await item.getByText(name).boundingBox())!
      expect(text.height).toBeGreaterThan(30)
      expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(
        text.height + 10,
      )
    }
    expect((await items.last().boundingBox())!.height).toBe(44)
    // "Next" stays on one line.
    const next = (await menu(page)
      .getByText('Next', { exact: true })
      .boundingBox())!
    expect(next.height).toBeLessThan(30)
    await page.keyboard.press('Escape')
    await expect(menu(page)).toHaveCount(0)
  }

  await open(page, cardMenu(page, 'Rosa Rye'))
  await items.filter({ hasText: words }).click()
  await expect(page.getByRole('region', { name: words })).toContainText(
    'Rosa Rye',
  )
  // Without a mouse. The first of the others is Applied.
  await expect(cardMenu(page, 'Rosa Rye')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(items.first()).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(items.filter({ hasText: word })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('region', { name: word })).toContainText(
    'Rosa Rye',
  )
  await expect(menu(page)).toHaveCount(0)
  await open(page, cardMenu(page, 'Rosa Rye'))
  await items.filter({ hasText: 'Reject' }).click()
  await expect(page.getByText('Rosa Rye rejected')).toBeVisible()
})

test('a menu cannot be clicked before the page is ready', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Early Menus')
  // The menu of companies is only there for someone with two.
  await page.goto('/create-organization')
  await expect(button(page, 'Continue')).toBeEnabled()
  await page.getByLabel('Company name').fill('Early Menus Two')
  await expect(page.getByText(/is available\./)).toBeVisible()
  await withoutSample(page, 'Early Menus Two')
  await button(page, 'Continue').click()
  const companies = page.getByRole('button', { name: /Switch organization$/ })
  await expect(companies).toContainText('Early Menus Two')
  const board = await createBoard(page, 'Baker', { Applied: ['Rosa Rye'] })

  await pressWhenEnabled(page, 'Early Menus Two. Switch organization', 'click')
  const held = Promise.withResolvers<void>()
  await page.route('**/*.js', async (route) => {
    await held.promise
    await route.continue()
  })
  // The page only counts as loaded once its scripts have run.
  await page.goto(board, { waitUntil: 'commit' })
  for (const trigger of [
    companies,
    page.getByRole('button', { name: /account menu$/ }),
    cardMenu(page, 'Rosa Rye'),
  ]) {
    await expect(trigger).toBeDisabled()
  }
  held.resolve()
  await expect(
    page.getByRole('menuitem', { name: 'Early Menus Two' }),
  ).toBeVisible()
})

test('a click on a stage before the page is ready does not open the row', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Early Rows')
  const board = await createBoard(page, 'Baker', { Applied: ['Rosa Rye'] })
  // The page never gets ready.
  await page.route('**/*.js', (route) => route.abort())
  const stage = page.getByRole('button', { name: 'stage of Rosa Rye' })
  for (const path of ['/dashboard/candidates', `${board}?view=table`]) {
    await page.goto(path, { waitUntil: 'commit' })
    await expect(stage).toBeDisabled()
    const links = await page.evaluateHandle(() => {
      const clicked: string[] = []
      document.addEventListener('click', ({ target }) => {
        const link = target instanceof Element && target.closest('a')
        if (link) clicked.push(link.href)
      })
      return clicked
    })
    await clickAt(page, stage)
    expect(await links.jsonValue()).toEqual([])
    await expect(page).toHaveURL(path)
  }
})

test('the first key on a menu of a page that just loaded works', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'First Keys')
  const board = await createBoard(page, 'Baker', { Applied: ['Rosa Rye'] })
  await pressWhenEnabled(page, 'Move Rosa Rye to another stage', 'key')
  await page.goto(board)
  const first = page.getByRole('menuitem').first()
  await expect(first).toBeFocused()
  await expect(first).toContainText('Screening')
  await page.keyboard.press('Enter')
  await expect(page.getByText('Rosa Rye moved to Screening')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Screening' })).toContainText(
    'Rosa Rye',
  )
})

test('menus are enabled at once on the next page', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Next Pages')
  const board = await createBoard(page, 'Baker', { Applied: ['Rosa Rye'] })
  await page.getByRole('link', { name: 'Rosa Rye' }).click()
  await expect(button(page, 'Mark withdrawn')).toBeEnabled()
  const disabled = await page.evaluateHandle(() => {
    const seen: (string | null)[] = []
    new MutationObserver(() => {
      for (const trigger of document.querySelectorAll(
        '[data-slot=dropdown-menu-trigger]:disabled',
      )) {
        seen.push(trigger.textContent)
      }
    }).observe(document, { attributes: true, childList: true, subtree: true })
    return seen
  })
  await page.getByRole('link', { name: 'Baker' }).click()
  await expect(cardMenu(page, 'Rosa Rye')).toBeEnabled()
  expect(new URL(page.url()).pathname).toBe(board)
  // Also fails after a full load, which would have taken the list away.
  expect(await disabled.jsonValue()).toEqual([])
})

test('a letter on the closed menu of stages moves nobody', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Stray Letters')
  await createBoard(page, 'Baker', { Applied: ['Rosa Rye'] })
  await page.getByRole('link', { name: 'Rosa Rye' }).click()
  const stage = page.getByRole('combobox', { name: 'Stage' })
  await stage.focus()
  let sent = 0
  page.on('request', (request) => {
    if (request.method() === 'POST') sent++
  })
  await page.keyboard.press('s')
  await page.waitForTimeout(300)
  await expect(stage).toHaveText('Applied')
  expect(sent).toBe(0)
  await page.keyboard.press('ArrowDown')
  await expect(options(page).first()).toBeFocused()
  await page.keyboard.press('s')
  await expect(options(page).filter({ hasText: 'Screening' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Moved to Screening')).toBeVisible()
})

test('typing after adding a department or location starts a new search', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'New Names')
  await createDraft(page, 'Cook', 'Food')
  for (const [field, name] of [
    [departmentField(page), 'Kitchen'],
    [locationField(page), 'Rome'],
  ] as const) {
    await field.focus()
    await page.keyboard.type(name)
    await expect(options(page)).toHaveText([`Add "${name}"`])
    await page.keyboard.press('Enter')
    await expect(field).toHaveValue(name)
    await page.keyboard.type('Sup')
    await expect(field).toHaveValue('Sup')
    await expect(options(page)).toHaveText(['Add "Sup"'])
    await page.keyboard.press('Escape')
    await expect(field).toHaveValue(name)
  }

  // Not when someone goes on before it is added.
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'POST') await held
    await route.continue()
  })
  const title = page.getByLabel('Job title')
  await departmentField(page).fill('Bar')
  await page.keyboard.press('Enter')
  await title.focus()
  await page.keyboard.press('End')
  release()
  await expect(departmentField(page)).toHaveValue('Bar')
  await page.keyboard.type('s')
  await expect(title).toHaveValue('Cooks')
})

test('the focus goes back after not closing a job', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Kept Open')
  await createBoard(page, 'Baker', { Offer: ['Rosa Rye'] })
  await publishDraft(page)
  await open(page, cardMenu(page, 'Rosa Rye'))
  await page.getByRole('menuitem', { name: 'Hired' }).click()
  const close = page.getByRole('main').getByRole('button', {
    name: 'Close job',
    exact: true,
  })
  const dialog = page.getByRole('alertdialog')
  await close.click()
  await dialog.getByRole('button', { name: 'Keep it open' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(close).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(close).toBeFocused()

  // The same from the menu, with the button and with Escape.
  const more = button(page, 'More')
  for (const action of ['Close job', 'Archive job']) {
    for (const cancel of ['button', 'key']) {
      await open(page, more)
      await page.getByRole('menuitem', { name: action }).click()
      await expect(dialog).toBeVisible()
      if (cancel === 'key') await page.keyboard.press('Escape')
      else await dialog.getByRole('button', { name: 'Keep it open' }).click()
      await expect(dialog).toHaveCount(0)
      await expect(more).toBeFocused()
    }
  }
})
