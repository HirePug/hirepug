import type { Locator, Page } from '@playwright/test'
import {
  addFilter,
  addCandidate,
  addTeammate,
  createBoard,
  chooseReason,
  closeStage,
  createDraft,
  drag,
  expect,
  openStage,
  openTab,
  queryDatabase,
  setStatus,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const column = (page: Page, name: string) => page.getByRole('region', { name })
const card = (page: Page, name: string) =>
  page.getByRole('main').getByRole('listitem').filter({ hasText: name })
const section = (page: Page, title: string) =>
  page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: title, exact: true }) })

test('the team moves candidates on the board and in the table', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Pipeline Works')
  await createDraft(page, 'Plumber', 'Pipes')
  await addCandidate(page, 'Ada Lovelace', true)
  await expect(page.getByTitle('Resume of Ada Lovelace')).toBeVisible()
  await expect(
    page.getByText('Olga Owner added Ada Lovelace (Added by the team)'),
  ).toBeVisible()
  const back = page.getByRole('link', { name: 'Plumber' })
  await back.click()
  await addCandidate(page, 'Alan Turing')
  await back.click()

  // With the mouse.
  await drag(page, card(page, 'Ada'), column(page, 'Interview'))
  await expect(page.getByText('Ada Lovelace moved to Interview')).toBeVisible()
  await page.reload()
  await expect(column(page, 'Interview')).toContainText('Ada Lovelace')
  await expect(column(page, 'Applied 1')).toContainText('Alan Turing')

  // With the keyboard. The focus stays on the card.
  const menu = page.getByRole('button', { name: 'Move Alan Turing' })
  await expect(async () => {
    await menu.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('menu')).toBeVisible({ timeout: 500 })
  }).toPass()
  await page.keyboard.press('Enter')
  await expect(column(page, 'Screening 1')).toContainText('Alan Turing')
  await expect(menu).toBeFocused()
  await expect(page.getByText('Alan Turing moved to Screening')).toBeVisible()

  // Without a connection, the card goes back.
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  )
  await drag(page, card(page, 'Alan'), column(page, 'Offer'))
  await expect(column(page, 'Offer 0')).toBeVisible()
  await expect(column(page, 'Screening 1')).toContainText('Alan Turing')
  await page.unroute('**/_serverFn/**')

  await page.getByRole('link', { name: 'Ada Lovelace' }).click()
  await expect(
    page.getByText('Olga Owner moved Ada Lovelace from Applied to Interview'),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Mark hired' }).click()
  await expect(page.getByText('Moved to Hired')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Mark hired' })).toHaveCount(0)
  await page.getByLabel('Stage', { exact: true }).click()
  await page.getByRole('option', { name: 'Offer' }).click()
  await expect(page.getByText('Moved to Offer')).toBeVisible()

  // Several at once.
  await back.click()
  const view = (name: string) =>
    page.getByRole('group', { name: 'View' }).getByRole('button', { name })
  await expect(view('Board')).toHaveAttribute('aria-pressed', 'true')
  await view('Table').click()
  await expect(view('Table')).toHaveAttribute('aria-pressed', 'true')
  await expect(view('Board')).toHaveAttribute('aria-pressed', 'false')
  await page.getByLabel('Select all on this page').check()
  await page.getByRole('button', { name: 'Move to…' }).click()
  await page.getByRole('menuitem', { name: 'Offer' }).click()
  await expect(
    page.getByText(/^1 of 2 candidates moved to Offer/),
  ).toBeVisible()
  await page.getByLabel('Select all on this page').check()
  await page.getByRole('button', { name: 'Reject…' }).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Reject', exact: true })
    .click()
  await expect(page.getByText('2 candidates rejected')).toBeVisible()
  await page.getByRole('link', { name: 'Rejected 2' }).click()
  await expect(page.getByRole('cell', { name: 'Rejected' })).toHaveCount(2)
  await view('Board').click()
  await expect(column(page, 'Applied 0')).toContainText(
    'New applicants show up here.',
  )
})

test('an Undo that fails can be tried again', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Second Tries')
  const board = await createBoard(page, 'Baker', {
    Applied: ['Ann One', 'Ben Two'],
  })
  const undo = page.getByRole('button', { name: 'Undo' })
  const problem = page.locator('[data-sonner-toast][data-type="error"]')
  const move = async (name: string, to: string, table = false) => {
    await page
      .getByRole('button', {
        name: table ? `stage of ${name}` : `Move ${name}`,
      })
      .click()
    await page.getByRole('menuitem', { name: to }).click()
  }
  /** Fails, then works. */
  const undoTwice = async (note: string) => {
    await expect(page.getByText(note)).toBeVisible()
    await expect(undo).toBeEnabled()
    await page.route('**/_serverFn/**', (route) => route.abort())
    await undo.click()
    await expect(problem.first()).toBeVisible()
    await expect(page.getByText(note)).toBeVisible()
    await expect(undo).toBeEnabled()
    await page.unroute('**/_serverFn/**')
    await undo.click()
    await expect(undo).toHaveCount(0)
  }
  const applied = page.getByRole('region', { name: 'Applied 2' })
  await page.waitForLoadState('networkidle')
  for (const [to, note] of [
    ['Offer', 'Ann One moved to Offer'],
    ['Reject', 'Ann One rejected'],
    ['Hired', 'Ann One is hired!'],
  ] as const) {
    await move('Ann One', to)
    await undoTwice(note)
    await expect(applied).toContainText('Ann One')
  }

  // Someone else is moved while the Undo is on its way.
  await move('Ann One', 'Offer')
  await expect(undo).toBeEnabled()
  let fail = () => {}
  const failing = new Promise<void>((resolve) => (fail = resolve))
  let posts = 0
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() !== 'POST' || ++posts > 1)
      return route.continue()
    await failing
    await route.abort()
  })
  await undo.click()
  await move('Ben Two', 'Screening')
  fail()
  await expect(page.getByText('Ben Two moved to Screening')).toBeVisible()
  await expect(page.getByText('Ann One moved to Offer')).toHaveCount(0)
  await expect(undo).toBeEnabled()
  await page.unroute('**/_serverFn/**')

  for (const [table, to] of [
    [`${board}?view=table`, 'Interview'],
    ['/dashboard/candidates', 'Interview'],
  ] as const) {
    await page.goto(table)
    await page.waitForLoadState('networkidle')
    await move('Ann One', to, true)
    await undoTwice(`Ann One moved to ${to}`)
    const stage = page.getByRole('button', { name: 'stage of Ann One' })
    await expect(stage).toHaveText('Offer')
    // Leaving the page before the Undo is saved stops it. In this order: the
    // menu can still be enabled until the old stage is shown.
    await expect(stage).toBeEnabled()
  }
})

test('an Undo that is refused for good does not come back', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Too Late')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const board = await createBoard(page, 'Baker', {
    Applied: ['Ann One', 'Ben Two'],
  })
  await createBoard(page, 'Cook', { Applied: ['Cas Three'] })
  await shareJobs('Too Late')
  const jobId = board.split('/')[3]!
  const undo = mia.getByRole('button', { name: 'Undo' })
  const problem = mia.locator('[data-sonner-toast][data-type="error"]')
  const moved = async (to: string, note: string) => {
    await mia.waitForLoadState('networkidle')
    await mia
      .getByRole('button', { name: /^Move Ann One|stage of Ann One/ })
      .click()
    await mia.getByRole('menuitem', { name: to }).click()
    await expect(mia.getByText(note)).toBeVisible()
    await expect(undo).toBeEnabled()
    await mia.waitForLoadState('networkidle')
  }
  const refused = async (note: string, reason: string) => {
    await undo.click()
    await expect(problem.getByText(reason)).toBeVisible()
    await mia.waitForLoadState('networkidle')
    await expect(mia.getByText(note)).toHaveCount(0)
    await expect(undo).toHaveCount(0)
  }

  for (const [at, to, note] of [
    [board, 'Screening', 'Ann One moved to Screening'],
    [board, 'Hired', 'Ann One is hired!'],
    [`${board}?view=table`, 'Interview', 'Ann One moved to Interview'],
    ['/dashboard/candidates', 'Offer', 'Ann One moved to Offer'],
  ] as const) {
    await mia.goto(at)
    await moved(to, note)
    await setStatus(board, 'Ann One', 'rejected')
    await refused(note, 'Someone else changed this application first.')
    await setStatus(board, 'Ann One', 'active')
  }

  // The stage to go back to is gone.
  await mia.goto(board)
  await moved('Interview', 'Ann One moved to Interview')
  await queryDatabase(
    'open',
    `delete from stage where job_id = $1 and name = 'Offer'`,
    [jobId],
  )
  await refused(
    'Ann One moved to Interview',
    'This stage does not exist. Reload the page.',
  )

  await mia.goto('/dashboard/candidates')
  await moved('Screening', 'Ann One moved to Screening')
  await queryDatabase('open', 'delete from job_member where job_id = $1', [
    jobId,
  ])
  await refused(
    'Ann One moved to Screening',
    'This application does not exist.',
  )
})

test('an Undo that fails on the board keeps the focus', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Steady Focus')
  await createBoard(page, 'Baker', { Applied: ['Ann One', 'Ben Two'] })
  await page.waitForLoadState('networkidle')
  const undo = page.getByRole('button', { name: 'Undo' })
  const problem = page.locator('[data-sonner-toast][data-type="error"]')
  const order = page.getByLabel('Order')
  /** Holds what is saved until the function it returns runs, then fails it. */
  const failSaving = async () => {
    let fail = () => {}
    const failing = new Promise<void>((resolve) => (fail = resolve))
    await page.route('**/_serverFn/**', async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      await failing
      await route.abort()
    })
    return () => fail()
  }
  for (const to of ['Offer', 'Reject', 'Hired']) {
    await page.getByRole('button', { name: 'Move Ann One' }).click()
    await page.getByRole('menuitem', { name: to }).click()
    await expect(undo).toBeEnabled()

    // Someone who has gone on is left alone.
    let fail = await failSaving()
    await undo.focus()
    await page.keyboard.press('Enter')
    await expect(undo).toHaveCount(0)
    await order.focus()
    fail()
    await expect(undo).toBeEnabled()
    await page.waitForLoadState('networkidle')
    await expect(order).toBeFocused()
    await page.unroute('**/_serverFn/**')

    fail = await failSaving()
    await undo.focus()
    await page.keyboard.press('Enter')
    await expect(undo).toHaveCount(0)
    fail()
    await expect(problem.first()).toBeVisible()
    await expect(undo).toBeFocused()
    await page.unroute('**/_serverFn/**')
    await page.keyboard.press('Enter')
    await expect(undo).toHaveCount(0)
    await expect(page.getByRole('region', { name: 'Applied 2' })).toContainText(
      'Ann One',
    )
    await page.waitForLoadState('networkidle')
  }
})

test('the board keeps the focus after a rejection and an Undo', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Found Focus')
  const people = Array.from(
    { length: 55 },
    (_, index) => `Person ${10 + index}`,
  )
  const board = await createBoard(page, 'Baker', {
    Applied: [...people.slice(0, 20).map((name) => `Early ${name}`), 'Ann One'],
    Interview: people,
  })
  await page.waitForLoadState('networkidle')
  const undo = page.getByRole('button', { name: 'Undo' })
  const note = page.getByRole('status').filter({ has: undo })
  const problem = page.locator('[data-sonner-toast][data-type="error"]')
  const order = page.getByLabel('Order')
  const ann = page.getByRole('button', { name: 'Move Ann One' })
  const item = (name: string) => page.getByRole('menuitem', { name })
  const applied = column(page, 'Applied 21')
  const scrolled = () => page.evaluate(() => window.scrollY)
  const choose = async (to: string) => {
    await ann.press('Enter')
    await item(to).press('Enter')
  }
  const hold = async (then: 'abort' | 'continue') => {
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route('**/_serverFn/**', async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      await held
      await route[then]()
    })
    return async () => {
      release()
      await page.waitForLoadState('networkidle')
      await page.unroute('**/_serverFn/**')
    }
  }

  for (const to of ['Reject', 'Screening', 'Hired']) {
    // With the keyboard.
    await choose(to)
    await expect(undo).toBeEnabled()
    await expect(to === 'Reject' ? undo : ann).toBeFocused()
    await page.waitForLoadState('networkidle')
    await expect(to === 'Reject' ? undo : ann).toBeFocused()
    await undo.press('Enter')
    await expect(applied).toContainText('Ann One')
    await expect(ann).toBeFocused()
    await expect(ann).toBeInViewport({ ratio: 0.95 })
    await page.waitForLoadState('networkidle')
    await expect(ann).toBeFocused()

    // With the mouse, the page stays where it is.
    await ann.click()
    await item(to).click()
    await expect(undo).toBeEnabled()
    await page.waitForLoadState('networkidle')
    if (to === 'Reject') await expect(undo).toBeFocused()
    // The banner is at the top.
    if (to === 'Hired') await page.evaluate(() => window.scrollTo(0, 0))
    const before = await scrolled()
    // Not click(), which can scroll first.
    const { x, y } = (await undo.boundingBox())!
    await page.mouse.click(x + 20, y + 20)
    await expect(ann).toBeFocused()
    await page.waitForLoadState('networkidle')
    expect(await scrolled()).toBe(before)

    // Someone who has gone on is left alone.
    let release = await hold('continue')
    await choose(to)
    await expect(applied).toHaveCount(0)
    await order.focus()
    await release()
    await expect(undo).toBeEnabled()
    await expect(order).toBeFocused()
    release = await hold('continue')
    await undo.press('Enter')
    await expect(undo).toHaveCount(0)
    await order.focus()
    await release()
    await expect(applied).toContainText('Ann One')
    await expect(order).toBeFocused()
  }

  // What fails puts the card back, also when it has a note already.
  await choose('Screening')
  await expect(undo).toBeEnabled()
  await page.waitForLoadState('networkidle')
  for (const to of ['Reject', 'Offer']) {
    const release = await hold('abort')
    await choose(to)
    await expect(column(page, 'Screening 0')).toBeVisible()
    await release()
    await expect(problem.first()).toBeVisible()
    await expect(column(page, 'Screening 1')).toContainText('Ann One')
    await expect(ann).toBeFocused()
  }

  // The newest are on top here, so Ann comes after "Show more".
  await page.goto(`${board}?order=newest`)
  await page.waitForLoadState('networkidle')
  await queryDatabase(
    'open',
    `update application set applied_at = now() - interval '20 days'
     where job_id = $1 and candidate_id in
       (select id from candidate where full_name = 'Ann One')`,
    [board.split('/')[3]!],
  )
  await page.reload()
  await page.waitForLoadState('networkidle')
  await choose('Interview')
  await expect(note).toContainText('Ann One moved to Interview')
  await expect(ann).toHaveCount(0)
  await expect(undo).toBeFocused()
  await undo.press('Enter')
  await expect(column(page, 'Screening 1')).toContainText('Ann One')
  await expect(ann).toBeFocused()
})

test('a card dropped on the note goes to the column behind it', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Drop Through')
  const people = Array.from(
    { length: 20 },
    (_, index) => `Person ${10 + index}`,
  )
  await createBoard(page, 'Baker', {
    Applied: people,
    Offer: ['Ann One', 'Ben Two', 'Cas Three'],
  })
  await page.setViewportSize({ width: 1280, height: 700 })
  await page.waitForLoadState('networkidle')
  const undo = page.getByRole('button', { name: 'Undo' })
  const note = page.getByRole('status').filter({ has: undo })
  await page.getByRole('button', { name: 'Move Ann One' }).click()
  await page.getByRole('menuitem', { name: 'Hired' }).click()
  await undo.click()
  await expect(column(page, 'Offer 3')).toContainText('Ann One')
  await page.getByRole('button', { name: 'Move Cas Three' }).click()
  await page.getByRole('menuitem', { name: 'Interview' }).click()
  await expect(note).toContainText('Cas Three moved to Interview')
  await expect(undo).toBeEnabled()

  const applied = column(page, 'Applied')
  /** Holds a card over the note, where that covers Applied. */
  const holdOverNote = async (name: string) => {
    const start = (await card(page, name).boundingBox())!
    const place = (await note.boundingBox())!
    const { x, width } = (await applied.boundingBox())!
    expect(place.x).toBeLessThan(x + width)
    await page.mouse.move(start.x + 20, start.y + start.height - 8)
    await page.mouse.down()
    await page.mouse.move(start.x + 40, start.y + start.height, { steps: 5 })
    await page.mouse.move(x + 40, place.y + 24, { steps: 10 })
    // Playwright says that the card is over something only from its second move.
    await page.mouse.move(x + 41, place.y + 24)
    await expect(applied).toHaveClass(/ring-2/)
    expect(await note.boundingBox()).toEqual(place)
  }
  await holdOverNote('Ann One')
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(applied).not.toHaveClass(/ring-2/)
  await expect(note).toContainText('Cas Three moved to Interview')
  await undo.click()
  await expect(column(page, 'Offer 3')).toContainText('Cas Three')

  await page.getByRole('button', { name: 'Move Cas Three' }).click()
  await page.getByRole('menuitem', { name: 'Interview' }).click()
  await expect(undo).toBeEnabled()
  await holdOverNote('Ann One')
  await page.mouse.up()
  await expect(column(page, 'Applied 21')).toContainText('Ann One')
  await expect(note).toContainText('Ann One moved to Applied')
  await undo.click()
  await expect(column(page, 'Offer 2')).toContainText('Ann One')
})

test('with the keyboard, the whole card is in view after a change and an Undo', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Whole Cards')
  const people = Array.from(
    { length: 20 },
    (_, index) => `Person ${10 + index}`,
  )
  const board = await createBoard(page, 'Baker', {
    Applied: [...people, 'Ann One'],
    Interview: people.map((name) => `Other ${name}`),
  })
  // More than fit beside each other at 1280 pixels.
  await queryDatabase(
    'open',
    `insert into stage (organization_id, job_id, name, kind, position)
     select organization_id, id, 'Extra ' || number, 'in_progress', 100 + number
     from job, generate_series(1, 5) as number where id = $1`,
    [board.split('/')[3]!],
  )
  const undo = page.getByRole('button', { name: 'Undo' })
  const note = page.getByRole('status').filter({ has: undo })
  const ann = page.getByRole('button', { name: 'Move Ann One' })
  const scroller = page.locator('div.peer.overflow-x-auto')
  /** Whether the card is within the board, the window and above the note, with
   * the focus ring of its button and some room below. */
  const whole = async () => {
    const item = (await card(page, 'Ann One').boundingBox())!
    const button = (await ann.boundingBox())!
    const box = (await scroller.boundingBox())!
    const { width, height } = page.viewportSize()!
    const low = (await note.count())
      ? (await note.boundingBox())!.y
      : Number.POSITIVE_INFINITY
    const ring = 5
    // Half a pixel, for rounding.
    return (
      item.x >= Math.max(box.x, 0) - 0.5 &&
      button.x + button.width + ring <=
        Math.min(box.x + box.width, width) + 0.5 &&
      button.y - ring >= -0.5 &&
      item.y + item.height <= Math.min(height, low) - 6
    )
  }
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 700 })
    await page.goto(board)
    await page.waitForLoadState('networkidle')
    for (const to of ['Interview', 'Reject']) {
      await ann.press('Enter')
      await page.getByRole('menuitem', { name: to }).press('Enter')
      await expect(undo).toBeEnabled()
      await page.waitForLoadState('networkidle')
      if (to === 'Interview') {
        await expect(ann).toBeFocused()
        await expect.poll(whole).toBe(true)
      }
      const end = await scroller.evaluate((element) => {
        element.scrollLeft = element.scrollWidth
        return element.scrollLeft
      })
      expect(end).toBeGreaterThan(0)
      await undo.press('Enter')
      await expect(column(page, 'Applied 21')).toContainText('Ann One')
      await expect(ann).toBeFocused()
      await page.waitForLoadState('networkidle')
      await expect(ann).toBeFocused()
      await expect.poll(whole).toBe(true)
    }

    // With the mouse, nothing scrolls.
    await ann.click()
    await page.getByRole('menuitem', { name: 'Interview' }).click()
    await expect(undo).toBeEnabled()
    await page.waitForLoadState('networkidle')
    await scroller.evaluate((element) => (element.scrollLeft = 150))
    const scrolled = async () => [
      await page.evaluate(() => window.scrollY),
      await scroller.evaluate((element) => element.scrollLeft),
    ]
    const before = await scrolled()
    // Not click(), which can scroll first.
    const { x, y } = (await undo.boundingBox())!
    // The board does not show when the Undo is saved, and leaving the page
    // before that stops it.
    const saved = page.waitForResponse(
      (response) =>
        response.url().includes('/_serverFn/') &&
        response.request().method() === 'POST',
    )
    await page.mouse.click(x + 20, y + 20)
    await expect(ann).toBeFocused()
    await saved
    await page.waitForLoadState('networkidle')
    expect(await scrolled()).toEqual(before)
  }
})

test('an Undo opens the column for a card after "Show more"', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Open Columns')
  const people = Array.from(
    { length: 54 },
    (_, index) => `Person ${10 + index}`,
  )
  await createBoard(page, 'Baker', { Applied: [...people, 'Ann One'] })
  const undo = page.getByRole('button', { name: 'Undo' })
  const ann = page.getByRole('button', { name: 'Move Ann One' })
  const more = page.getByRole('button', { name: 'Show more' })
  const order = page.getByLabel('Order')
  const view = page.getByRole('group', { name: 'View' })
  /** Changes Ann, and folds the column by a look at the table. */
  const change = async (to: string) => {
    await page.waitForLoadState('networkidle')
    // Not a click: the next one would count as its double click.
    if (await more.count()) await more.press('Enter')
    await ann.click()
    await page.getByRole('menuitem', { name: to }).click()
    await expect(undo).toBeEnabled()
    await page.waitForLoadState('networkidle')
    await view.getByRole('button', { name: 'Table' }).click()
    await expect(order).toHaveCount(0)
    await view.getByRole('button', { name: 'Board' }).click()
    await expect(more).toBeVisible()
    await expect(undo).toBeEnabled()
    await page.waitForLoadState('networkidle')
  }
  for (const to of ['Reject', 'Interview']) {
    await change(to)
    await undo.press('Enter')
    await expect(column(page, 'Applied 55')).toContainText('Ann One')
    await expect(ann).toBeFocused()
    await page.waitForLoadState('networkidle')
    await expect(ann).toBeFocused()
    await expect(card(page, 'Ann One')).toBeInViewport({ ratio: 0.99 })
    await expect(more).toHaveCount(0)

    // With the mouse, the page stays where it is.
    await change(to)
    const scrolled = () => page.evaluate(() => window.scrollY)
    const before = await scrolled()
    // Not click(), which can scroll first.
    const { x, y } = (await undo.boundingBox())!
    await page.mouse.click(x + 20, y + 20)
    await expect(ann).toBeFocused()
    await page.waitForLoadState('networkidle')
    expect(await scrolled()).toBe(before)

    // Someone who has gone on is left alone.
    await change(to)
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route('**/_serverFn/**', async (route) => {
      if (route.request().method() === 'POST') await held
      await route.continue()
    })
    await undo.press('Enter')
    await expect(undo).toHaveCount(0)
    await order.focus()
    release()
    await expect(column(page, 'Applied 55')).toContainText('Ann One')
    await page.waitForLoadState('networkidle')
    await expect(order).toBeFocused()
    await page.unroute('**/_serverFn/**')
  }
})

test('after "Show more" shows the last people, the first new one has the focus', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Every Person')
  const mate = await addTeammate(page, browser, 'Mia Mate')
  const names = (prefix: string, length: number) =>
    Array.from({ length }, (_, index) => `${prefix} ${101 + index}`)
  const board = await createBoard(page, 'Baker', {
    Applied: names('Person', 55),
    Interview: names('Other', 105),
  })
  await shareJobs('Every Person')
  // May see people, but not move them.
  await queryDatabase(
    'open',
    `update job_member set role = 'can_review'
     from "user" where "user".id = user_id and job_id = $1
       and "user".name = 'Mia Mate'`,
    [board.split('/')[3]!],
  )
  const more = (on: Page, stage: string) =>
    column(on, stage).getByRole('button', { name: 'Show more' })
  const person = (on: Page, name: string) =>
    on.getByRole('link', { name, exact: true })

  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 700 })
    await page.goto(board)
    await page.waitForLoadState('networkidle')
    await more(page, 'Applied').press('Enter')
    await expect(person(page, 'Person 151')).toBeFocused()
    await expect(more(page, 'Applied')).toHaveCount(0)
    await expect(column(page, 'Applied').getByRole('listitem')).toHaveCount(55)
    await expect(card(page, 'Person 151')).toBeInViewport({ ratio: 0.99 })
    await page.keyboard.press('Tab')
    await expect(
      page.getByRole('button', { name: 'Move Person 151' }),
    ).toBeFocused()

    // There are more than two times as many as it shows at once.
    await more(page, 'Interview').press('Space')
    await expect(column(page, 'Interview').getByRole('listitem')).toHaveCount(
      100,
    )
    await expect(more(page, 'Interview')).toBeFocused()
    await more(page, 'Interview').press('Space')
    await expect(person(page, 'Other 201')).toBeFocused()
    await expect(more(page, 'Interview')).toHaveCount(0)
    await expect(card(page, 'Other 201')).toBeInViewport({ ratio: 0.99 })

    // With the mouse, nothing scrolls.
    await page.reload()
    await page.waitForLoadState('networkidle')
    await more(page, 'Applied').scrollIntoViewIfNeeded()
    const scroller = page.locator('div.peer.overflow-x-auto')
    await scroller.evaluate((element) => (element.scrollLeft = 30))
    const scrolled = async () => [
      await page.evaluate(() => window.scrollY),
      await scroller.evaluate((element) => element.scrollLeft),
    ]
    const before = await scrolled()
    // Not click(), which can scroll first.
    const { x, y } = (await more(page, 'Applied').boundingBox())!
    await page.mouse.click(x + 60, y + 20)
    await expect(person(page, 'Person 151')).toBeFocused()
    expect(await scrolled()).toEqual(before)
  }

  await mate.goto(board)
  await mate.waitForLoadState('networkidle')
  await more(mate, 'Applied').press('Enter')
  await expect(person(mate, 'Person 151')).toBeFocused()
  await expect(mate.getByRole('button', { name: /^Move / })).toHaveCount(0)
})

test('Enter pressed twice or held on the last "Show more" opens nobody', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Quick Enters')
  const board = await createBoard(page, 'Baker', {
    Applied: Array.from({ length: 55 }, (_, index) => `Person ${101 + index}`),
  })
  const more = page.getByRole('button', { name: /^Show .*more$/ })
  await page.clock.install()

  for (const { list, name } of [
    { list: board, name: 'Person 151' },
    // The newest come first.
    { list: '/dashboard/candidates?shown=40', name: 'Person 115' },
  ]) {
    const person = page.getByRole('link', { name, exact: true })
    const heading = page.getByRole('heading', { name })
    let address = ''
    /** The last press may be half a second ago, so time stands still. */
    const showAll = async (press: () => Promise<void>) => {
      await page.clock.resume()
      await page.goto(list)
      await page.waitForLoadState('networkidle')
      await more.focus()
      await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
      await press()
      // The list on Candidates shows its rows in a timer after their answer.
      await expect(async () => {
        await page.clock.runFor(1)
        await expect(person).toBeFocused({ timeout: 100 })
      }).toPass()
      await expect(more).toHaveCount(0)
      address = page.url()
    }
    const enter = () => page.keyboard.press('Enter')
    const staysOpen = async () => {
      await page.waitForLoadState('networkidle')
      expect(page.url()).toBe(address)
      await expect(person).toBeFocused()
    }

    // A second press.
    await showAll(enter)
    await page.clock.runFor(90)
    await enter()
    await staysOpen()
    await page.clock.runFor(450)
    await enter()
    await page.clock.resume()
    await expect(heading).toBeVisible()

    // Held down, then released. Chrome never opens a link with a held key, but
    // other browsers do, unless the page prevents it.
    await showAll(() => page.keyboard.down('Enter'))
    const prevented = person.evaluate(
      (link) =>
        new Promise((resolve) =>
          window.addEventListener(
            'keydown',
            (event) => {
              if (event.target === link) resolve(event.defaultPrevented)
            },
            { once: true },
          ),
        ),
    )
    for (let repeat = 0; repeat < 15; repeat++) {
      await page.clock.runFor(100)
      await page.keyboard.down('Enter')
    }
    await page.keyboard.up('Enter')
    expect(await prevented).toBe(true)
    await staysOpen()
    await enter()
    await page.clock.resume()
    await expect(heading).toBeVisible()

    // A click, and Enter after the focus has left the name, work at once.
    await showAll(enter)
    await person.click()
    await page.clock.resume()
    await expect(heading).toBeVisible()
    await showAll(enter)
    await page.keyboard.press('Tab')
    await expect(person).not.toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(person).toBeFocused()
    await enter()
    await page.clock.resume()
    await expect(heading).toBeVisible()
  }
})

test('a double click on "Show more" opens nobody', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Double Clicks')
  const names = (prefix: string, length: number) =>
    Array.from({ length }, (_, index) => `${prefix} ${101 + index}`)
  const board = await createBoard(page, 'Baker', {
    Applied: names('Person', 55),
    Interview: names('Other', 105),
  })
  const pause = (time: number) => page.waitForTimeout(time)
  const mouse = await page.context().newCDPSession(page)

  for (const { list, stage, name } of [
    { list: board, stage: 'Applied', name: 'Person 151' },
    { list: board, stage: 'Interview', name: 'Other 151' },
    { list: '/dashboard/candidates', stage: undefined, name: undefined },
  ]) {
    const area = stage ? column(page, stage) : page.locator('main')
    const more = area.getByRole('button', { name: /^Show .*more$/ })
    const items = stage
      ? area.getByRole('listitem')
      : area.locator('tbody').getByRole('row')
    const open = async () => {
      await page.goto(list)
      await page.waitForLoadState('networkidle')
      await more.scrollIntoViewIfNeeded()
      return items.count()
    }
    // On the name, and on the button of the menu at the end of a card.
    for (const side of [0.3, 0.9]) {
      const before = await open()
      const address = new URL(page.url()).pathname
      const scrolled = await page.evaluate(() => window.scrollY)
      const { x, y, width } = (await more.boundingBox())!
      const at = { x: x + width * side, y: y + 20 }
      await page.mouse.move(at.x, at.y)
      const start = Date.now()
      // With times of their own, so a slow machine still makes a double click.
      const send = (type: 'mousePressed' | 'mouseReleased', after: number) =>
        mouse.send('Input.dispatchMouseEvent', {
          type,
          ...at,
          button: 'left',
          clickCount: 1,
          timestamp: (start + after) / 1000,
        })
      await send('mousePressed', 0)
      await send('mouseReleased', 0)
      await pause(90)
      await expect.poll(() => items.count()).toBeGreaterThan(before)
      // The press decides, however long it is held.
      await send('mousePressed', 90)
      await pause(500)
      await send('mouseReleased', 590)
      await pause(300)
      expect(new URL(page.url()).pathname).toBe(address)
      await expect(page.getByRole('menu')).toHaveCount(0)
      expect(await page.evaluate(() => window.scrollY)).toBe(scrolled)
    }

    // Later, and after the keyboard, a click works.
    for (const keyboard of [false, true]) {
      const before = await open()
      if (keyboard) await more.press('Enter')
      else await more.click()
      await expect.poll(() => items.count()).toBeGreaterThan(before)
      if (!keyboard) await pause(600)
      const person = name
        ? page.getByRole('link', { name, exact: true })
        : items.nth(before).getByRole('link').first()
      const who = await person.textContent()
      await person.click()
      await expect(page.getByRole('heading', { name: who! })).toBeVisible()
    }
  }
})

test('a drag is over once its card has gone', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Lost Drags')
  await createBoard(page, 'Baker', { Applied: ['Ann One', 'Ben Two'] })
  await page.waitForLoadState('networkidle')
  const undo = page.getByRole('button', { name: 'Undo' })
  const dragging = page.locator('[data-dragging]')
  const move = async (name: string, to: string) => {
    await page.getByRole('button', { name: `Move ${name}` }).click()
    await page.getByRole('menuitem', { name: to }).click()
  }

  // Dragged on before the move is saved, which then fails.
  let fail = () => {}
  const failing = new Promise<void>((resolve) => (fail = resolve))
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    await failing
    await route.abort()
  })
  await move('Ann One', 'Interview')
  await expect(column(page, 'Interview 1')).toContainText('Ann One')
  const { x, y, height } = (await card(page, 'Ann One').boundingBox())!
  await page.mouse.move(x + 20, y + height - 8)
  await page.mouse.down()
  await page.mouse.move(x + 40, y + height, { steps: 5 })
  await expect(dragging).toHaveCount(1)
  fail()
  await expect(column(page, 'Applied 2')).toContainText('Ann One')
  await page.mouse.up()
  await expect(dragging).toHaveCount(0)
  await page.unroute('**/_serverFn/**')
  await page.waitForLoadState('networkidle')

  // It comes back to the column where the drag began.
  await move('Ann One', 'Interview')
  await expect(undo).toBeEnabled()
  await expect(column(page, 'Interview 1')).toContainText('Ann One')
  await expect(dragging).toHaveCount(0)
  await undo.click()
  await expect(column(page, 'Applied 2')).toContainText('Ann One')

  await move('Ann One', 'Interview')
  await expect(undo).toBeEnabled()
  await drag(page, card(page, 'Ann One'), column(page, 'Offer'))
  await expect(column(page, 'Offer 1')).toContainText('Ann One')
  await expect(dragging).toHaveCount(0)
  await expect(undo).toBeEnabled()
  await undo.click()
  await expect(column(page, 'Interview 1')).toContainText('Ann One')
})

test("a long stage name stands beside the stage's dot", async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Dots Beside')
  // May look at everything, but not move people.
  const mate = await addTeammate(page, browser, 'Mia Mate')
  const board = await createBoard(page, 'Baker', {
    Applied: ['Ann One', 'Cas Three'],
    Interview: ['Ben Two', 'Dee Four'],
  })
  const names = {
    Applied: 'Conversation with everybody who works in the kitchen at nights',
    Interview: 'Kitchenconversation'.repeat(4).slice(0, 60),
  }
  for (const [name, long] of Object.entries(names)) {
    await queryDatabase(
      'open',
      'update stage set name = $3 where job_id = $1 and name = $2',
      [board.split('/')[3]!, name, long],
    )
  }
  await setStatus(board, 'Ann One', 'rejected')
  await setStatus(board, 'Ben Two', 'rejected')
  await shareJobs('Dots Beside')
  await queryDatabase(
    'open',
    `update job_member set role = 'can_review'
     where job_id = $1 and role <> 'lead'`,
    [board.split('/')[3]!],
  )
  /** Checks each dot that has a long name, and that there are so many. */
  const check = async (viewer: Page, count: number) => {
    const cells = viewer
      .getByRole('cell')
      .filter({ hasText: /Conversation with|Kitchenconv/ })
      .filter({ hasNot: viewer.getByRole('button') })
    await expect(cells).toHaveCount(count)
    const places = await cells.evaluateAll((all) =>
      all.map((cell) => {
        const dot = cell.querySelector('span[aria-hidden].rounded-full')!
        const range = document.createRange()
        range.selectNodeContents(dot.nextSibling!)
        const at = dot.getBoundingClientRect()
        const name = range.getBoundingClientRect()
        return {
          left: at.right <= name.left,
          beside: at.top >= name.top && at.bottom <= name.bottom,
          within: name.right <= cell.getBoundingClientRect().right,
        }
      }),
    )
    for (const place of places) {
      expect(place).toEqual({ left: true, beside: true, within: true })
    }
    expect(
      await viewer.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true)
  }
  for (const viewer of [page, mate]) {
    for (const width of [1280, 375]) {
      await viewer.setViewportSize({ width, height: 800 })
      await viewer.goto(`${board}?view=table&tab=rejected`)
      await check(viewer, 2)
      if (viewer === mate) {
        await viewer.goto(`${board}?view=table`)
        await check(viewer, 2)
      }
      for (const name of ['Ann One', 'Ben Two', 'Cas Three', 'Dee Four']) {
        await viewer.goto('/dashboard/candidates')
        // The owner has a menu for people in process.
        await check(viewer, viewer === mate ? 4 : 2)
        await viewer.getByRole('link', { name, exact: true }).click()
        await expect(viewer.getByRole('heading', { name })).toBeVisible()
        await check(viewer, 1)
      }
    }
  }

  // A long word in the job's title does not break an ordinary stage name.
  await queryDatabase('open', 'update job set title = $2 where id = $1', [
    board.split('/')[3]!,
    'Kitchen'.repeat(17),
  ])
  await queryDatabase(
    'open',
    "update stage set name = 'Phonescreen' where job_id = $1 and name = $2",
    [board.split('/')[3]!, names.Interview],
  )
  await page.reload()
  const stage = page.getByRole('cell').getByText('Phonescreen')
  await expect(stage).toBeVisible()
  expect((await stage.boundingBox())!.height).toBeLessThan(30)
})

test("a stage's dot has the same colour on every screen", async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Same Dots')
  // May look at everything, but not move people.
  const mate = await addTeammate(page, browser, 'Mia Mate')
  const people = {
    'Ann One': 'Call',
    'Ben Two': 'Task',
    'Cas Three': 'Portfolio',
    'Dee Four': 'Screening',
  }
  const board = await createBoard(page, 'Baker', {
    Applied: Object.keys(people),
  })
  const jobId = board.split('/')[3]!
  const colors: Record<string, string> = {
    Applied: 'rgb(29, 91, 208)',
    Screening: 'rgb(86, 148, 214)',
    Offer: 'rgb(47, 23, 14)',
    Call: 'rgb(128, 100, 162)',
    Task: 'rgb(46, 135, 148)',
    Portfolio: 'rgb(180, 71, 95)',
    Hired: 'rgb(44, 122, 83)',
  }
  /** Checks the colour of each dot, and that there is one for each stage. */
  const check = async (within: Locator, stages = Object.keys(colors)) => {
    const dots = () =>
      within
        .locator('span[aria-hidden].rounded-full.size-2\\.5')
        .evaluateAll(
          (all, names) =>
            all.map((element) => [
              names.find((name) =>
                element.nextSibling?.textContent?.includes(name),
              ),
              getComputedStyle(element).backgroundColor,
            ]),
          Object.keys(colors),
        )
    await expect
      .poll(async () => (await dots()).sort())
      .toEqual(stages.map((name) => [name, colors[name]]).sort())
  }

  // Three stages after Offer, and one less before it.
  await page.goto(`/dashboard/jobs/${jobId}/stages`)
  await page.waitForLoadState('networkidle')
  for (const name of ['Call', 'Task', 'Portfolio']) {
    await page.getByRole('button', { name: 'Add stage' }).click()
    await page.getByLabel('Name of the new stage').fill(name)
    await page.getByRole('button', { name: 'Add stage' }).click()
    await expect(page.getByText(`${name} added.`)).toBeVisible()
  }
  await page.getByRole('button', { name: 'Delete Interview' }).click()
  await expect(page.getByText('Interview deleted.')).toBeVisible()
  await check(page.getByRole('main'))
  for (const [name, stage] of Object.entries(people)) {
    await queryDatabase(
      'open',
      `update application set stage_id = stage.id from stage, candidate
       where stage.job_id = $1 and stage.name = $3 and candidate.full_name = $2
         and candidate.id = candidate_id and application.job_id = $1`,
      [jobId, name, stage],
    )
  }
  await setStatus(board, 'Ben Two', 'rejected')
  await shareJobs('Same Dots')
  await queryDatabase(
    'open',
    `update job_member set role = 'can_review'
     where job_id = $1 and role <> 'lead'`,
    [jobId],
  )

  const without = (stage: string) =>
    Object.keys(colors).filter((name) => name !== stage)
  const menu = page.getByRole('menu')
  for (const viewer of [page, mate]) {
    const main = viewer.getByRole('main')
    await viewer.goto(board)
    await check(main)
    if (viewer === page) {
      await viewer.waitForLoadState('networkidle')
      await viewer.getByRole('button', { name: 'Move Ann One' }).click()
      await check(menu, without('Call'))
    }
    for (const table of [`${board}?view=table`, '/dashboard/candidates']) {
      await viewer.goto(table)
      await check(
        main,
        table.startsWith(board)
          ? ['Call', 'Portfolio', 'Screening']
          : Object.values(people),
      )
      if (viewer === page) {
        await viewer.waitForLoadState('networkidle')
        await viewer.getByRole('button', { name: 'stage of Ann One' }).click()
        await check(menu)
      }
    }
    await viewer.goto(`${board}?view=table&tab=rejected`)
    await check(main, ['Task'])

    for (const [name, stage] of Object.entries(people)) {
      await viewer.goto('/dashboard/candidates')
      await viewer.getByRole('link', { name, exact: true }).click()
      await expect(viewer.getByRole('heading', { name })).toBeVisible()
      await check(main, [stage])
      await main.getByRole('link', { name: 'Baker', exact: true }).click()
      // The address is there first, while the candidate's page is still shown.
      await expect(
        main.getByRole('group', { name: 'Stages', exact: true }),
      ).toBeVisible()
      // Each in the row, and where they are once more in the header.
      await check(main, [...Object.keys(colors), stage])
      if (viewer === page && name === 'Ann One') {
        await viewer.waitForLoadState('networkidle')
        await viewer.getByLabel('Stage', { exact: true }).click()
        await check(viewer.getByRole('listbox'))
      }
    }
  }
})

test('the note with Undo moves nothing on the board', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Still Boards')
  const people = Array.from(
    { length: 20 },
    (_, index) => `Person ${String(index + 1).padStart(2, '0')}`,
  )
  const board = await createBoard(page, 'Baker', {
    Applied: ['Ann One', ...people, 'Zoe Last'],
    // So that the last card is far down its next column too.
    Screening: people.map((name) => `Other ${name}`),
  })
  const long = 'Interview with everyone who works in the kitchen every night'
  await queryDatabase(
    'open',
    `update stage set name = $2 where job_id = $1 and name = 'Interview'`,
    [board.split('/')[3]!, long],
  )
  const undo = page.getByRole('button', { name: 'Undo' })
  const note = page.getByRole('status').filter({ has: undo })
  const move = (name: string) =>
    page.getByRole('button', { name: `Move ${name} to another stage` })
  const items = page.getByRole('menuitem')
  /** Where the columns are in the page, wherever that is scrolled to. */
  const columns = () =>
    page.locator('main section').evaluateAll((all) =>
      all.map((element) => {
        const { x, y } = element.getBoundingClientRect()
        return [Math.round(x), Math.round(y + window.scrollY)]
      }),
    )
  for (const width of [1280, 768, 375]) {
    await page.setViewportSize({ width, height: 700 })
    await page.goto(board)
    await page.waitForLoadState('networkidle')
    // The board opens where it was left, and a click on a button that is cut
    // off there scrolls it.
    await move('Ann One').scrollIntoViewIfNeeded()
    const before = await columns()
    for (const [to, text] of [
      ['Screening', 'Ann One moved to Screening'],
      [long, `Ann One moved to ${long}`],
      ['Reject', 'Ann One rejected'],
    ] as const) {
      await move('Ann One').click()
      await items.filter({ hasText: to }).click()
      await expect(note).toContainText(text)
      await expect(undo).toBeEnabled()
      await expect(note).toBeInViewport({ ratio: 1 })
      expect(await columns()).toEqual(before)
      expect(
        await note.evaluate((element) => [
          [...element.querySelectorAll('*')].every(
            (part) =>
              part.scrollWidth <= part.clientWidth ||
              !part.clientWidth ||
              // The name of the stage, on a phone.
              getComputedStyle(part).textOverflow === 'ellipsis',
          ),
          document.documentElement.scrollWidth <= window.innerWidth,
        ]),
      ).toEqual([true, true])
      await undo.click()
      await expect(undo).toHaveCount(0)
      await expect(column(page, 'Applied 22')).toContainText('Ann One')
      expect(await columns()).toEqual(before)
    }

    // With the keyboard, the card is not behind the note.
    for (const to of ['Screening', long]) {
      await move('Zoe Last').press('Enter')
      await items.filter({ hasText: to }).press('Enter')
      await expect(note).toContainText(`Zoe Last moved to ${to}`)
      await expect(undo).toBeEnabled()
      await expect(move('Zoe Last')).toBeFocused()
      await expect(move('Zoe Last')).toBeInViewport({ ratio: 0.95 })
      const gap = async () =>
        (await note.boundingBox())!.y -
        ((await move('Zoe Last').boundingBox())!.y + 44)
      await expect.poll(gap).toBeGreaterThanOrEqual(0)
    }
    await undo.click()
    await expect(column(page, 'Screening 21')).toContainText('Zoe Last')
    await move('Zoe Last').click()
    await items.filter({ hasText: 'Applied' }).click()
    await expect(column(page, 'Applied 22')).toContainText('Zoe Last')
    await expect(undo).toBeEnabled()
  }
})

test('the page stays put when the focus goes to a button beside the note', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Level Pages')
  const people = Array.from(
    { length: 25 },
    (_, index) => `Person ${10 + index}`,
  )
  const board = await createBoard(page, 'Baker', { Applied: people })
  const undo = page.getByRole('button', { name: 'Undo' })
  const account = page.getByRole('button', { name: /account menu$/ })
  const menu = page.getByRole('menu')
  const scrolled = () => page.evaluate(() => window.scrollY)
  await page.setViewportSize({ width: 1280, height: 800 })
  for (const table of [false, true]) {
    await page.goto(table ? `${board}?view=table` : board)
    await page.waitForLoadState('networkidle')
    const person = (name: string) =>
      page.getByRole('button', {
        name: table ? `stage of ${name}` : `Move ${name} to another stage`,
      })
    const first = table ? 'Person 34' : 'Person 10'
    await person(first).click()
    await page.getByRole('menuitem', { name: 'Offer' }).click()
    await expect(undo).toBeEnabled()
    await expect(menu).toHaveCount(0)
    await page.waitForLoadState('networkidle')
    await page.evaluate(() => window.scrollTo(0, 0))

    for (const close of ['key', 'click']) {
      // Not click(), which can scroll first.
      const { x, y } = (await account.boundingBox())!
      await page.mouse.click(x + 20, y + 20)
      await expect(menu).toBeVisible()
      if (close === 'key') await page.keyboard.press('Escape')
      else await page.mouse.click(700, 60)
      await expect(menu).toHaveCount(0)
      await expect(account).toBeFocused()
      expect(await scrolled()).toBe(0)
    }

    // Without a mouse too, there and on Undo.
    await page.keyboard.press('Shift+Tab')
    await expect(account).not.toBeFocused()
    await page.keyboard.press('Tab')
    await expect(account).toBeFocused()
    expect(await scrolled()).toBe(0)
    await undo.focus()
    expect(await scrolled()).toBe(0)

    // A card or row in the strip of the note, but beside or above it.
    const low = person('Person 20')
    await low.evaluate((button) =>
      window.scrollBy(
        0,
        button.getBoundingClientRect().bottom - window.innerHeight + 70,
      ),
    )
    const before = await scrolled()
    const { x, y } = (await low.boundingBox())!
    await page.mouse.click(x + 20, y + 10)
    await expect(menu).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(low).toBeFocused()
    if (!table) expect(await scrolled()).toBe(before)
  }
})

test('a rejected candidate is found again, and can come back', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Second Chances')
  await createDraft(page, 'Baker', 'Bread')
  await addCandidate(page, 'Rosa Rye')
  await page.getByRole('link', { name: 'Baker' }).click()
  await addCandidate(page, 'Wanda Wheat')

  await page.getByRole('button', { name: 'Reject…' }).click()
  await chooseReason(page, 'Missing skills')
  await page.getByLabel('Details').fill('No sourdough')
  // Without a connection, nothing typed is lost.
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  )
  const reject = page.getByRole('button', { name: 'Reject', exact: true })
  await reject.click()
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveText(
    'HirePug could not be reached. Check your connection and try again.',
  )
  await expect(page.getByLabel('Details')).toHaveValue('No sourdough')
  await page.unroute('**/_serverFn/**')
  await reject.click()
  await expect(
    page.getByText('Owner rejected Wanda Wheat: Missing skills: No sourdough'),
  ).toBeVisible()

  await page.getByRole('link', { name: 'Candidates' }).click()
  const row = (name: string) => page.getByRole('row', { name })
  await expect(row('Rosa Rye')).toBeVisible()
  await addFilter(page, 'Status', 'Rejected')
  await expect(row('Rosa Rye')).toHaveCount(0)
  await expect(row('Wanda Wheat')).toContainText('Baker')
  await page.reload()
  await expect(row('Rosa Rye')).toHaveCount(0)
  await page.getByRole('button', { name: 'Remove Status filter' }).click()
  await addFilter(page, 'Job', 'Baker')
  await page.getByLabel('Search by name or email').fill('rosa')
  await expect(row('Wanda Wheat')).toHaveCount(0)
  await page.getByLabel('Search by name or email').fill('wanda')
  await page.getByRole('link', { name: 'Wanda Wheat' }).click()

  await page.getByRole('button', { name: 'Edit details' }).click()
  await page.getByLabel('Location').fill('Bern')
  await page.getByLabel('Website').fill('wheat.example')
  await page.getByRole('button', { name: 'Save' }).click()
  // In the header and in the details.
  await expect(
    page.getByRole('definition').filter({ hasText: 'Bern' }),
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'wheat.example' }),
  ).toHaveAttribute('href', 'https://wheat.example')
  await page.getByRole('link', { name: 'Baker' }).click()
  await page.getByRole('button', { name: 'Re-qualify' }).click()
  await expect(page.getByRole('button', { name: 'Mark hired' })).toBeVisible()
  await expect(
    page.getByText('Owner put Wanda Wheat back in the pipeline'),
  ).toBeVisible()
})

test.describe('two teammates', () => {
  // India has no clock changes, so tomorrow at 10:00 is always 04:30 UTC.
  test.use({ timezoneId: 'Asia/Kolkata' })

  test('review, write notes and share an interview', async ({
    page,
    browser,
  }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Two Opinions')
    // Their computer is in another time zone.
    const mate = await addTeammate(page, browser, 'Mia Mate', 'UTC')
    await createDraft(page, 'Judge', 'Decide')
    await shareJobs('Two Opinions')
    await addCandidate(page, 'Carla Case')
    await mate.goto(page.url())

    await openStage(page, 'Applied')
    await page.getByLabel('Strong yes').check()
    await page.getByLabel('Takeaways').fill('Fair')
    await page.getByRole('button', { name: 'Submit review' }).click()
    await closeStage(page)
    await expect(page.getByText('1 × Strong yes')).toBeVisible()
    await openTab(page, 'Notes')
    await page.getByLabel('Add a note').fill('First line\nSecond line')
    await page.getByRole('button', { name: 'Add note' }).click()
    await expect(page.getByText('First line')).toBeVisible()
    await expect(page.getByLabel('Add a note')).toHaveValue('')

    // The other person starts with an empty form, not with Olga's.
    await mate.reload()
    await openStage(mate, 'Applied')
    await expect(mate.getByRole('radio', { checked: true })).toHaveCount(0)
    await expect(mate.getByLabel('Takeaways')).toHaveValue('')
    await closeStage(mate)
    await openTab(mate, 'Notes')
    await expect(mate.getByText('First line')).toBeVisible()
    await expect(mate.getByRole('button', { name: 'Edit note' })).toHaveCount(0)
    await expect(mate.getByRole('button', { name: 'Delete note' })).toHaveCount(
      0,
    )
    const theirs = await openStage(mate, 'Applied')
    await mate.getByLabel('No', { exact: true }).check()
    await mate.getByRole('button', { name: 'Submit review' }).click()
    await expect(theirs.getByText(/^1 × /)).toHaveText([
      '1 × No',
      '1 × Strong yes',
    ])
    await expect(mate.getByText('Olga Owner: Strong yes')).toBeVisible()

    await page.getByRole('button', { name: 'Edit note' }).click()
    await page.getByRole('textbox', { name: 'Edit note' }).fill('Changed')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByText('First line')).toHaveCount(0)
    await expect(page.getByText('Changed')).toBeVisible()
    await openTab(page, 'Activity')

    const tomorrow = new Date(Date.now() + 86_400_000)
    const date = tomorrow.toISOString().slice(0, 10)
    const shown = tomorrow.toLocaleDateString('en-GB', {
      dateStyle: 'medium',
      timeZone: 'UTC',
    })
    await page.getByRole('button', { name: 'Add interview' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Date', { exact: true }).fill(date)
    await dialog.getByLabel('Start time').fill('10:00')
    await expect(dialog.getByLabel('Olga Owner')).toBeChecked()
    await dialog.getByLabel('Mia Mate').check()
    await dialog.getByLabel(/meeting link/).fill('https://meet.example/court')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(section(page, 'Timeline')).toContainText(
      `Olga Owner scheduled an interview for ${shown}, 10:00`,
    )

    await page.getByRole('link', { name: 'Home' }).click()
    await mate.goto('/dashboard')
    await expect(page.getByText(/^10:00 – /)).toBeVisible()
    await expect(mate.getByText(/^04:30 – /)).toBeVisible()
    await expect(
      mate.getByRole('link', { name: 'Join video call with Carla Case' }),
    ).toHaveAttribute('href', 'https://meet.example/court')

    // Editing starts from the time in the zone it was entered in.
    await mate.getByRole('link', { name: 'Carla Case', exact: true }).click()
    await section(mate, 'Interviews')
      .getByRole('button', { name: 'Edit' })
      .click()
    await expect(mate.getByLabel('Start time')).toHaveValue('10:00')
    await mate.getByLabel('Start time').fill('12:00')
    await mate.getByRole('button', { name: 'Save' }).click()
    await expect(section(mate, 'Interviews')).toContainText(`${shown}, 06:30`)
    await mate.getByRole('button', { name: 'Mark completed' }).click()
    await expect(section(mate, 'Interviews')).toContainText('Completed')
    await page.reload()
    await expect(page.getByText('No interviews coming up')).toBeVisible()
  })
})
