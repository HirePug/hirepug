import type { Page } from '@playwright/test'
import {
  addCandidate,
  addTeammate,
  createBoard,
  chooseReason,
  createDraft,
  drag,
  expect,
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
  await page.getByLabel('Stage').click()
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
    await expect(
      page.getByRole('button', { name: 'stage of Ann One' }),
    ).toHaveText('Offer')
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
            (part) => part.scrollWidth <= part.clientWidth || !part.clientWidth,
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
  await expect(
    page.locator('[data-sonner-toast][data-type="error"]'),
  ).toBeVisible()
  await expect(page.getByLabel('Details')).toHaveValue('No sourdough')
  await page.unroute('**/_serverFn/**')
  await reject.click()
  await expect(
    page.getByText('Owner rejected Wanda Wheat: Missing skills: No sourdough'),
  ).toBeVisible()

  await page.getByRole('link', { name: 'Candidates' }).click()
  const row = (name: string) => page.getByRole('row', { name })
  await expect(row('Rosa Rye')).toBeVisible()
  await page.getByLabel('Status').selectOption('Rejected')
  await expect(row('Rosa Rye')).toHaveCount(0)
  await expect(row('Wanda Wheat')).toContainText('Baker')
  await page.reload()
  await expect(row('Rosa Rye')).toHaveCount(0)
  await page.getByLabel('Status').selectOption('')
  await page.getByLabel('Job', { exact: true }).selectOption('Baker')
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

  test('evaluate, write notes and share an interview', async ({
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

    await page.getByLabel('Strong yes').check()
    await page.getByLabel('Comment').fill('Fair')
    await page.getByRole('button', { name: 'Save evaluation' }).click()
    await expect(page.getByText('1 × Strong yes')).toBeVisible()
    await openTab(page, 'Notes')
    await page.getByLabel('Add a note').fill('First line\nSecond line')
    await page.getByRole('button', { name: 'Add note' }).click()
    await expect(page.getByText('First line')).toBeVisible()
    await expect(page.getByLabel('Add a note')).toHaveValue('')

    // The other person starts with an empty form, not with Olga's.
    await mate.reload()
    await expect(mate.getByText('Olga Owner: Strong yes')).toBeVisible()
    await expect(mate.getByRole('radio', { checked: true })).toHaveCount(0)
    await expect(mate.getByLabel('Comment')).toHaveValue('')
    await openTab(mate, 'Notes')
    await expect(mate.getByText('First line')).toBeVisible()
    await expect(mate.getByRole('button', { name: 'Edit note' })).toHaveCount(0)
    await expect(mate.getByRole('button', { name: 'Delete note' })).toHaveCount(
      0,
    )
    await mate.getByRole('button', { name: 'Save evaluation' }).click()
    await expect(mate.getByText('Choose a rating.')).toBeVisible()
    await mate.getByLabel('No', { exact: true }).check()
    await mate.getByRole('button', { name: 'Save evaluation' }).click()
    await expect(mate.getByText('1 × No, 1 × Strong yes')).toBeVisible()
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
