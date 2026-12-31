import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import {
  addTeammate,
  createBoard,
  expect,
  holdReload,
  queryDatabase,
  setStatus,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const row = (page: Page, name: string) => page.getByRole('row', { name })
const menu = (page: Page, name: string) =>
  page.getByRole('button', { name: `stage of ${name}` })
/** A tab of a job's table. */
const tab = (page: Page, name: string) =>
  page
    .getByRole('navigation', { name: 'Candidates by stage' })
    .getByRole('link', { name })
const undo = (page: Page) => page.getByRole('button', { name: 'Undo' })

/** Opens the menu once React is ready. */
async function openMenu(page: Page, name: string) {
  await expect(async () => {
    await menu(page, name).click()
    await expect(page.getByRole('menu')).toBeVisible({ timeout: 500 })
  }).toPass()
}

async function choose(page: Page, name: string, stage: string) {
  await openMenu(page, name)
  await page.getByRole('menuitem', { name: stage }).click()
  // While it fades out, a click on the same button only closes it.
  await expect(page.getByRole('menu')).toHaveCount(0)
}

/** Waits until a change is saved, because leaving the page before that stops
 * it. Only once the new stage is shown: until then the menu can still be enabled. */
const expectSaved = (page: Page, name: string) =>
  expect(menu(page, name)).toBeEnabled()

/** The id of the job in a board's address. */
const jobOf = (board: string) => board.split('/')[3]!

test('moves and undoes in both tables', async ({ page }) => {
  test.setTimeout(90_000)
  await signUpWithCompany(page, 'Olga Owner', 'Inline Works')
  const board = await createBoard(page, 'Plumber', {
    Applied: ['Ann One', 'Ben Two', 'Cas Three', 'Dee Four'],
  })
  await setStatus(board, 'Cas Three', 'rejected')
  await setStatus(board, 'Dee Four', 'withdrawn')

  for (const table of [`${board}?view=table`, '/dashboard/candidates']) {
    const inJob = table.startsWith(board)
    await page.goto(table)
    await choose(page, 'Ann One', 'Interview')
    await expect(menu(page, 'Ann One')).toHaveText('Interview')
    await expect(page.getByRole('status')).toContainText(
      'Ann One moved to Interview',
    )
    await expect(menu(page, 'Ann One')).toBeFocused()
    await page.reload()
    await expect(menu(page, 'Ann One')).toHaveText('Interview')
    await choose(page, 'Ann One', 'Applied')
    await expect(page.getByText('Ann One moved to Applied')).toBeVisible()

    // Only the latest of two moves is undone.
    await choose(page, 'Ann One', 'Screening')
    await expect(page.getByText('Ann One moved to Screening')).toBeVisible()
    await choose(page, 'Ben Two', 'Hired')
    await expect(page.getByText('Ben Two moved to Hired')).toBeVisible()
    await expect(page.getByText('is hired!')).toHaveCount(0)
    if (inJob) {
      // Nobody in process any more.
      await expect(row(page, 'Ben Two')).toHaveCount(0)
      await expect(undo(page)).toBeFocused()
    } else {
      await expect(
        row(page, 'Ben Two').getByRole('cell', { name: 'Hired' }),
      ).toContainText('HiredHired')
    }
    await undo(page).click()
    await expect(undo(page)).toHaveCount(0)
    await expect(menu(page, 'Ben Two')).toHaveText('Applied')
    await expect(menu(page, 'Ben Two')).toBeFocused()
    await expectSaved(page, 'Ben Two')
    await page.reload()
    await expect(menu(page, 'Ben Two')).toHaveText('Applied')
    await expect(row(page, 'Ben Two')).not.toContainText('Hired')
    await expect(menu(page, 'Ann One')).toHaveText('Screening')

    // Without a mouse.
    await expect(async () => {
      await menu(page, 'Ann One').focus()
      await page.keyboard.press('Enter')
      await expect(page.getByRole('menu')).toBeVisible({ timeout: 500 })
    }).toPass()
    await expect(
      page.getByRole('menuitem', { name: 'Screening Current' }),
    ).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Applied' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByText('Ann One moved to Applied')).toBeVisible()
    await expect(menu(page, 'Ann One')).toBeFocused()

    // Choosing the same stage, or none, changes nothing.
    await undo(page).click()
    await expect(undo(page)).toHaveCount(0)
    await choose(page, 'Ann One', 'Screening')
    await menu(page, 'Ann One').click()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(undo(page)).toHaveCount(0)
    await choose(page, 'Ann One', 'Applied')
    await expect(undo(page)).toBeVisible()

    // The click that closes the menu does not open the row under it.
    await openMenu(page, 'Ann One')
    await expect(page.getByRole('menu')).toHaveAccessibleName(
      (await menu(page, 'Ann One').getAttribute('aria-label'))!,
    )
    const other = (await row(page, 'Ben Two').boundingBox())!
    await page.mouse.click(other.x + 60, other.y + other.height / 2)
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(menu(page, 'Ann One')).toBeFocused()
    await page.waitForLoadState('networkidle')
    expect(new URL(page.url()).pathname).toBe(table.split('?')[0])
    await expect(undo(page)).toBeVisible()

    if (inJob) await tab(page, 'Rejected').click()
    await expect(row(page, 'Cas Three')).toContainText('AppliedRejected')
    await expect(menu(page, 'Cas Three')).toHaveCount(0)
    if (inJob) await tab(page, 'Withdrawn').click()
    await expect(row(page, 'Dee Four')).toContainText('AppliedWithdrawn')
    await expect(menu(page, 'Dee Four')).toHaveCount(0)
    expect(new URL(page.url()).pathname).toBe(table.split('?')[0])
  }

  // Forced, because the link covers the cell.
  await row(page, 'Ben Two').getByText('Plumber').click({ force: true })
  await expect(page.getByRole('heading', { name: 'Ben Two' })).toBeVisible()
  await page.getByRole('link', { name: 'Plumber' }).click()
  await expect(
    page.getByText('Olga Owner moved Ben Two from Applied to Hired').first(),
  ).toBeVisible()
  await expect(
    page.getByText('Olga Owner moved Ben Two from Hired to Applied').first(),
  ).toBeVisible()
})

test('keeps the note when the row leaves a filtered or long table', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Long Lists')
  const board = await createBoard(page, 'Cook', {
    Applied: Array.from(
      { length: 25 },
      (_, index) => `Person ${String(index + 1).padStart(2, '0')}`,
    ),
    Offer: ['Zoe Offer'],
  })
  for (const table of [`${board}?view=table&`, '/dashboard/candidates?']) {
    await page.goto(`${table}stage=Offer`)
    if (table.startsWith(board)) await tab(page, 'Offer').click()
    await choose(page, 'Zoe Offer', 'Interview')
    await expect(row(page, 'Zoe Offer')).toHaveCount(0)
    await expect(
      page.getByText(/^(No candidates match|Nobody is in Offer)$/),
    ).toBeVisible()
    await expect(page.getByText('Zoe Offer moved to Interview')).toBeVisible()
    await expect(undo(page)).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(menu(page, 'Zoe Offer')).toHaveText('Offer')
    await expect(menu(page, 'Zoe Offer')).toBeFocused()
    await expect(undo(page)).toHaveCount(0)
    await expectSaved(page, 'Zoe Offer')
  }

  // The page stays where it is when a row leaves a long list.
  for (const table of [`${board}?view=table&`, '/dashboard/candidates?']) {
    await page.goto(`${table}stage=Applied`)
    if (table.startsWith(board)) {
      await tab(page, 'Applied').click()
      await expect(row(page, 'Zoe Offer')).toHaveCount(0)
    }
    await openMenu(page, 'Person 24')
    const scrolled = await page.evaluate(() => window.scrollY)
    await page.getByRole('menuitem', { name: 'Interview' }).click()
    await expect(row(page, 'Person 24')).toHaveCount(0)
    await expect(undo(page)).toBeFocused()
    expect(await page.evaluate(() => window.scrollY)).toBe(scrolled)
    await undo(page).click()
    await expect(menu(page, 'Person 24')).toHaveText('Applied')
    await expectSaved(page, 'Person 24')
  }

  await page.goto(`${board}?view=table`)
  await page.getByLabel('Select Person 02').check()
  // The last row.
  await choose(page, 'Person 01', 'Screening')
  await expect(undo(page)).toBeInViewport({ ratio: 1 })
  await page.evaluate(() => window.scrollTo(0, 0))
  await expect(undo(page)).toBeInViewport({ ratio: 1 })
  await expect(page.getByLabel('Select Person 02')).toBeChecked()

  // A bulk move could change the same person.
  await page.getByRole('button', { name: 'Move to…' }).click()
  await page.getByRole('menuitem', { name: 'Interview' }).click()
  await expect(page.getByText('1 candidate moved to Interview')).toBeVisible()
  await expect(undo(page)).toHaveCount(0)

  await choose(page, 'Person 03', 'Screening')
  await expect(undo(page)).toBeVisible()
  await page.getByLabel('Select Person 03').check()
  await page.getByRole('button', { name: 'Reject…' }).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Reject', exact: true })
    .click()
  await expect(page.getByText('1 candidate rejected')).toBeVisible()
  await expect(undo(page)).toHaveCount(0)

  // Nothing with the focus is under the note.
  for (const table of [`${board}?view=table`, '/dashboard/candidates']) {
    await page.goto(table)
    await choose(page, 'Person 25', 'Interview')
    await expect(undo(page)).toBeEnabled()
    await expect(menu(page, 'Person 25')).toBeFocused()
    const steps = await page
      .getByRole('table')
      .locator('a, button, input')
      .count()
    let reached = 0
    for (let step = 0; step < steps; step++) {
      await page.keyboard.press('Tab')
      const [inTable, hidden] = await page.evaluate(() => {
        const focused = document.activeElement!
        const note = document.querySelector('[data-table-note]')!
        return [
          focused.closest('table') !== null,
          focused.getBoundingClientRect().bottom >
            note.getBoundingClientRect().top &&
            focused.getBoundingClientRect().top <
              note.getBoundingClientRect().bottom,
        ]
      })
      if (!inTable) break
      expect(hidden).toBe(false)
      reached++
    }
    // Far past the fold.
    expect(reached).toBeGreaterThan(35)
    await undo(page).click()
    await expect(undo(page)).toHaveCount(0)
    await expect(menu(page, 'Person 25')).toHaveText('Applied')
    await expectSaved(page, 'Person 25')
  }

  // The focus follows a row to its new place.
  await page.goto('/dashboard/candidates?sort=stage&dir=asc&shown=40')
  await choose(page, 'Person 25', 'Offer')
  await expect(page.getByRole('row').nth(1)).not.toContainText('Person 25')
  await expect(menu(page, 'Person 25')).toBeFocused()
  await expect(undo(page)).toBeInViewport({ ratio: 1 })
})

test('after the last "Show more", the first new name has the focus', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Last Rows')
  // The newest come first, so Person 111 is in row 21.
  const list = async (job: string, prefix: string, length: number) => {
    const board = await createBoard(page, job, {
      Applied: Array.from({ length }, (_, index) => `${prefix} ${101 + index}`),
    })
    return `/dashboard/candidates?job=${jobOf(board)}`
  }
  const short = await list('Cook', 'Person', 31)
  const long = await list('Baker', 'Other', 45)
  const more = (count: number) =>
    page.getByRole('button', { name: `Show ${count} more`, exact: true })
  const person = (name: string) => page.getByRole('link', { name, exact: true })
  const people = page.locator('tbody').getByRole('row')
  const table = page.locator('[data-slot=table-container]')
  const open = async (path: string) => {
    await page.goto(path)
    await page.waitForLoadState('networkidle')
  }

  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 700 })
    for (const key of ['Enter', 'Space']) {
      await open(short)
      await table.evaluate((element) => (element.scrollLeft = 400))
      await more(11).press(key)
      await expect(person('Person 111')).toBeFocused()
      await expect(people).toHaveCount(31)
      await expect(people.nth(20)).toContainText('Person 111')
      await expect(more(11)).toHaveCount(0)
      await expect(person('Person 111')).toBeInViewport({ ratio: 1 })
      // With room for the focus ring.
      const left = (await person('Person 111').boundingBox())!.x
      expect(left - (await table.boundingBox())!.x).toBeGreaterThanOrEqual(5)
      await page.keyboard.press('Tab')
      await expect(
        page.getByRole('button', { name: 'Tags of Person 111' }),
      ).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(menu(page, 'Person 111')).toBeFocused()
    }

    await open(long)
    await more(20).press('Enter')
    await expect(people).toHaveCount(40)
    await expect(more(5)).toBeFocused()
    await more(5).press('Enter')
    await expect(person('Other 105')).toBeFocused()
    await expect(people.nth(40)).toContainText('Other 105')

    // With the mouse, nothing scrolls.
    await open(short)
    await more(11).scrollIntoViewIfNeeded()
    await table.evaluate((element) => (element.scrollLeft = 200))
    const scrolled = async () => [
      await page.evaluate(() => window.scrollY),
      await table.evaluate((element) => element.scrollLeft),
    ]
    const before = await scrolled()
    // Not click(), which can scroll first.
    const { x, y } = (await more(11).boundingBox())!
    await page.mouse.click(x + 20, y + 20)
    await expect(person('Person 111')).toBeFocused()
    expect(await scrolled()).toEqual(before)
  }

  // Someone who has gone on is left alone.
  await open(short)
  const search = page.getByLabel('Search by name or email')
  let release = await holdReload(page)
  await more(11).press('Enter')
  await expect(page).toHaveURL(/shown=40/)
  await expect(more(11)).toBeFocused()
  await search.focus()
  release()
  await expect(people).toHaveCount(31)
  await expect(search).toBeFocused()
  await page.unroute('**/_serverFn/**')

  // Also after "Loading…" beside the button.
  await open(short)
  release = await holdReload(page)
  await more(11).press('Enter')
  await expect(page.getByText('Loading…')).toBeVisible()
  await expect(people).toHaveCount(20)
  release()
  await expect(person('Person 111')).toBeFocused()
  await expect(person('Person 111')).toBeInViewport({ ratio: 1 })
})

/** Longer than it takes for "Loading…" to replace a page. */
const SLOW = 2000

test('the page stays while more people load slowly', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Slow Rows')
  // The newest come first, so Person 126 is in row 20.
  await createBoard(page, 'Cook', {
    Applied: Array.from({ length: 45 }, (_, index) => `Person ${101 + index}`),
  })
  const more = page.getByRole('button', { name: /^Show \d+ more$/ })
  const people = page.locator('tbody').getByRole('row')
  const search = page.getByLabel('Search by name or email')
  const loading = page.getByText('Loading…')
  const open = async (path = '/dashboard/candidates') => {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await page.goto(path)
    await page.waitForLoadState('networkidle')
    await more.scrollIntoViewIfNeeded()
  }
  /** Where the page and the button are. */
  const place = async () => [
    await page.evaluate(() => window.scrollY),
    await page.evaluate(() => document.documentElement.scrollHeight),
    await more.boundingBox(),
  ]
  const scrolled = () => page.evaluate(() => window.scrollY)

  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 700 })
    await open()
    await more.focus()
    const before = await place()
    let release = await holdReload(page)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(SLOW)
    await expect(people).toHaveCount(20)
    await expect(search).toHaveCount(1)
    await expect(more).toHaveText('Show 20 more')
    await expect(more).toBeFocused()
    await expect(more).toHaveCSS('opacity', '0.5')
    await expect(loading).toHaveCount(1)
    await expect(loading).toBeVisible()
    await expect(page.getByText(/^Showing/)).toBeHidden()
    expect(await place()).toEqual(before)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    release()
    await expect(people).toHaveCount(40)
    await expect(more).toHaveText('Show 5 more')
    await expect(more).toBeFocused()
    await expect(page.getByText('Showing 40 of 45 applications')).toBeVisible()
    await expect(loading).toHaveCount(0)
    await expect(more).toHaveCSS('opacity', '1')
    expect(await scrolled()).toBe(before[0])
    await page.waitForLoadState('networkidle')
    await expect(people).toHaveCount(40)

    // Someone who has gone on is left alone, also when they are on nothing.
    for (const leaves of [false, true]) {
      await open('/dashboard/candidates?shown=40')
      release = await holdReload(page)
      await more.click()
      await search.click()
      const top = await scrolled()
      await page.waitForTimeout(SLOW)
      await expect(search).toBeFocused()
      if (leaves) await search.blur()
      release()
      await expect(people).toHaveCount(45)
      if (leaves) await expect(page.locator('body')).toBeFocused()
      else await expect(search).toBeFocused()
      expect(await scrolled()).toBe(top)
    }
  }

  // The rows can still be used.
  await open()
  let release = await holdReload(page)
  await more.click()
  await expect(loading).toBeVisible()
  await choose(page, 'Person 145', 'Interview')
  await expect(menu(page, 'Person 145')).toHaveText('Interview')
  await expect(page.getByText('Person 145 moved to Interview')).toBeVisible()
  release()
  await expect(people).toHaveCount(40)
  await expect(menu(page, 'Person 145')).toHaveText('Interview')
  await page.waitForLoadState('networkidle')
  await expect(menu(page, 'Person 145')).toHaveText('Interview')

  // Also a change that is still being saved at the click, when the list is read
  // before it is saved and arrives after it.
  await open()
  let save = () => {}
  const saving = new Promise<void>((resolve) => (save = resolve))
  let answer = () => {}
  const answered = new Promise<void>((resolve) => (answer = resolve))
  let first = true
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() !== 'GET') {
      await saving
      return route.continue()
    }
    // Only the list of 40 rows, not the other requests of the page.
    const list = /\b40\b/.test(decodeURIComponent(route.request().url()))
    if (!first || !list) return route.continue()
    first = false
    const response = await route.fetch()
    save()
    await answered
    // The page can have given up on it.
    await route.fulfill({ response }).catch(() => {})
  })
  await choose(page, 'Person 144', 'Interview')
  await more.click()
  await expect(page.getByText('Person 144 moved to Interview')).toBeVisible()
  expect(first).toBe(false)
  answer()
  await expect(people).toHaveCount(40)
  await page.waitForLoadState('networkidle')
  await expect(menu(page, 'Person 144')).toHaveText('Interview')

  // Another choice wins.
  await open()
  release = await holdReload(page)
  await more.click()
  await expect(loading).toBeVisible()
  await page.getByRole('button', { name: 'Name' }).click()
  await page.waitForTimeout(SLOW)
  release()
  await expect(people.first()).toContainText('Person 101')
  await page.waitForLoadState('networkidle')
  await expect(people).toHaveCount(20)
  await expect(page.locator('tbody a:focus')).toHaveCount(0)

  // Rows that never come are not "Loading…" for ever.
  await open()
  await page.route('**/_serverFn/**', (route) => route.abort())
  await more.click()
  await expect(
    page.getByRole('heading', { name: 'This page could not be loaded' }),
  ).toBeVisible({ timeout: 15_000 })
})

test('the filters on Candidates stay on one line', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Filter Line')
  const title = 'Senior international hospitality manager '.repeat(3).trim()
  const board = await createBoard(page, title.slice(0, 120), {
    Applied: ['Ann One', 'Ben Two'],
  })
  await queryDatabase(
    'open',
    `update stage set name = $2 where job_id = $1 and name = 'Applied'`,
    [jobOf(board), 'First conversation with the whole team and the owners'],
  )
  const filter = (label: string) => page.getByLabel(label, { exact: true })
  const clear = page.getByRole('button', { name: 'Clear filters' })
  const search = page.getByLabel('Search by name or email')
  const top = async () =>
    (await page.locator('[data-slot=table-container]').boundingBox())!.y

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/dashboard/candidates')
  await page.waitForLoadState('networkidle')
  const before = await top()
  for (const filterBy of [
    () => filter('Job').selectOption({ index: 1 }),
    () => filter('Stage').selectOption({ index: 1 }),
    () => filter('Status').selectOption('active'),
    () => search.fill('ann'),
  ]) {
    await filterBy()
    await expect(clear).toBeVisible()
    await page.waitForLoadState('networkidle')
    expect(await top()).toBe(before)
    // Still wide enough to read.
    for (const label of ['Job', 'Stage', 'Status']) {
      expect((await filter(label).boundingBox())!.width).toBeGreaterThan(110)
    }
    await clear.click()
    await expect(clear).toHaveCount(0)
    await page.waitForLoadState('networkidle')
    expect(await top()).toBe(before)
  }

  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    await filter('Job').selectOption({ index: 1 })
    await expect(filter('Job')).toHaveCSS('text-overflow', 'ellipsis')
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(0)
  }
})

test('the filters on Candidates keep their places', async ({ page }) => {
  test.setTimeout(120_000)
  await signUpWithCompany(page, 'Olga Owner', 'Filter Places')
  const cook = jobOf(await createBoard(page, 'Cook', { Applied: ['Ann One'] }))
  const waiter = jobOf(
    await createBoard(page, 'Waiter', { Applied: ['Ben Two'] }),
  )
  const filter = (label: string) => page.getByLabel(label, { exact: true })
  const clear = page.getByRole('button', { name: 'Clear filters' })
  const search = page.getByLabel('Search by name or email')
  await queryDatabase(
    'open',
    `with added as (
       insert into tag (organization_id, name, position)
       select organization_id, 'Speaks Dutch', 0 from job where id = $1
       returning id, organization_id
     )
     insert into candidate_tag (organization_id, candidate_id, tag_id)
     select organization_id, candidate.id, added.id
     from added join candidate using (organization_id)`,
    [cook],
  )
  const menus = ['Job', 'Tag', 'Stage', 'Status'].map(filter)
  const boxOf = async (place: Locator) => (await place.boundingBox())!
  const places = async () => {
    const from = await boxOf(search)
    const boxes = await Promise.all(menus.map(boxOf))
    const list = await boxOf(page.locator('[data-slot=table-container]'))
    return {
      search: [from.x, from.y, from.width],
      menus: boxes.map(({ x, y, width }) => [x, y, width]),
      list: list.y,
    }
  }

  for (const long of [false, true]) {
    if (long) {
      await queryDatabase('open', `update job set title = $2 where id = $1`, [
        waiter,
        'Senior international hospitality manager '.repeat(3).slice(0, 120),
      ])
      // Only the job that is not chosen below has it.
      await queryDatabase(
        'open',
        `update stage set name = $2 where job_id = $1 and name = 'Applied'`,
        [waiter, 'First conversation with the whole team and the owners'],
      )
      await queryDatabase(
        'open',
        `update tag set name = $2 from job
         where job.id = $1 and tag.organization_id = job.organization_id`,
        [waiter, 'Would like to come back after the parental leave'],
      )
    }
    await page.goto('/dashboard/candidates')
    await page.waitForLoadState('networkidle')
    for (const width of [
      360, 375, 640, 768, 1024, 1180, 1279, 1280, 1366, 1440, 1920,
    ]) {
      await test.step(`${long ? 'long' : 'short'} names at ${width}`, async () => {
        await page.setViewportSize({ width, height: 800 })
        const before = await places()
        for (const filterBy of [
          () => filter('Job').selectOption(cook),
          () => filter('Tag').selectOption({ index: 1 }),
          () => filter('Stage').selectOption({ index: 1 }),
          () => filter('Status').selectOption('active'),
          () => search.fill('one'),
        ]) {
          await expect(clear).toHaveCount(0)
          await filterBy()
          await expect(clear).toBeVisible()
          expect(await places()).toEqual(before)
          const button = await boxOf(clear)
          const status = await boxOf(filter('Status'))
          expect(button.x).toBeGreaterThanOrEqual(status.x + status.width)
          if (width >= 1280) {
            const table = await boxOf(page.locator('[data-slot=table]'))
            expect(button.x + button.width).toBeLessThanOrEqual(
              table.x + table.width + 0.5,
            )
          }
          expect(button.y + button.height / 2).toBeCloseTo(
            status.y + status.height / 2,
            0,
          )
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth - window.innerWidth,
            ),
          ).toBeLessThanOrEqual(0)
          await clear.click()
          await expect(clear).toHaveCount(0)
          for (const select of menus) await expect(select).toHaveValue('')
          await expect(search).toHaveValue('')
          expect(await places()).toEqual(before)
        }
        const lines = new Set(before.menus.map(([, y]) => y))
        // The search has the first of the four lines on a phone.
        if (width <= 375) expect(lines.size).toBeLessThanOrEqual(3)
        if (width >= 1280) {
          expect(lines.size).toBe(1)
          expect((await boxOf(search.locator('..'))).width).toBeGreaterThan(
            189.5,
          )
          for (const [, , menuWidth] of before.menus) {
            expect(menuWidth).toBeGreaterThan(110)
          }
        }
      })
    }
  }

  // The room for the button is not a stop for the keyboard.
  await filter('Status').focus()
  await page.keyboard.press('Tab')
  await expect(page.locator('[data-slot=table-container] :focus')).toHaveCount(
    1,
  )

  // Someone who goes for the next menu at once does not press the button.
  await page.setViewportSize({ width: 1280, height: 800 })
  const status = await boxOf(filter('Status'))
  await filter('Job').selectOption(cook)
  await expect(clear).toBeVisible()
  await page.mouse.click(
    status.x + status.width / 2,
    status.y + status.height / 2,
  )
  await expect(filter('Status')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(filter('Job')).toHaveValue(cook)

  await clear.press('Enter')
  await expect(clear).toHaveCount(0)
  await expect(filter('Job')).toHaveValue('')
})

/** Emails to review, each from another person on the job. */
const addEmails = (job: string, count: number) =>
  queryDatabase(
    'open',
    `insert into email_message
       (organization_id, candidate_id, direction, "to", status, from_address,
        subject, body)
     select organization_id, candidate_id, 'in', '', 'sent', 'a@example.com',
       'Hello', 'Hi'
     from application where job_id = $1 limit $2::int`,
    [job, String(count)],
  )
/** All emails of the job's company. */
const removeEmails = (job: string) =>
  queryDatabase(
    'open',
    `delete from email_message using job
     where job.id = $1 and email_message.organization_id = job.organization_id`,
    [job],
  )

test('the header of Candidates keeps its height', async ({ page, browser }) => {
  test.setTimeout(180_000)
  await signUpWithCompany(page, 'Olga Owner', 'Steady Header')
  const people = (name: string, count: number) =>
    Array.from({ length: count }, (_, index) => `${name} ${1001 + index}`)
  const cook = jobOf(
    await createBoard(page, 'Cook', {
      Applied: people('Ann', 260),
      Screening: people('Ben', 306),
    }),
  )

  let total = '566'
  let openJobs = 0
  const check = async (at: Page, widths: number[], emails = 0) => {
    const linked = emails > 0
    const everyone = `${total} candidates across ${openJobs} open jobs`
    const filter = (label: string) => at.getByLabel(label, { exact: true })
    const search = at.getByLabel('Search by name or email')
    const clear = at.getByRole('button', { name: 'Clear filters' })
    const list = at.locator('[data-slot=table-container]')
    const exportButton = at.getByRole('button', { name: /^Export/ })
    const link = at.getByRole('link', { name: `${emails} emails need review` })
    const sentence = at.getByRole('main').locator('p[aria-live]')
    const top = (place: Locator) =>
      place.evaluate(
        (element) => element.getBoundingClientRect().top + window.scrollY,
      )
    /** The room the text takes, not that of its block. */
    const textBox = (place: Locator) =>
      place.evaluate((element) => {
        const range = document.createRange()
        range.selectNodeContents(element)
        const { left, right, top: from, bottom } = range.getBoundingClientRect()
        return { left, right, top: from, bottom }
      })
    const expectButtonToFit = async () => {
      expect(
        await at.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        ),
      ).toBeLessThanOrEqual(0)
      if (!(await exportButton.count())) return
      const button = (await exportButton.boundingBox())!
      const column = await at.getByRole('main').evaluate((main) => {
        const { left, right } = main.getBoundingClientRect()
        const { paddingLeft, paddingRight } = getComputedStyle(main)
        return [
          left + parseFloat(paddingLeft),
          right - parseFloat(paddingRight),
        ]
      })
      expect(button.x).toBeGreaterThanOrEqual(column[0]! - 0.5)
      expect(button.x + button.width).toBeLessThanOrEqual(column[1]! + 0.5)
      for (const place of [
        at.getByRole('heading', { name: 'Candidates', exact: true }),
        sentence,
        ...(linked ? [link] : []),
      ]) {
        const text = await textBox(place)
        expect(
          button.x >= text.right ||
            button.x + button.width <= text.left ||
            button.y >= text.bottom ||
            button.y + button.height <= text.top,
        ).toBe(true)
      }
    }

    await at.goto('/dashboard/candidates')
    await at.waitForLoadState('networkidle')
    await expect(link).toHaveCount(linked ? 1 : 0)
    for (const width of widths) {
      await test.step(`${linked ? 'with the link' : 'without a link'} at ${width}`, async () => {
        await at.setViewportSize({ width, height: 800 })
        await expect(sentence).toHaveText(everyone)
        const before = [await top(search), await top(list)]
        for (const [filterBy, text] of [
          [() => filter('Job').selectOption(cook), `${total} candidates match`],
          [
            () => filter('Stage').selectOption('Applied'),
            '260 candidates match',
          ],
          [
            () => filter('Status').selectOption('active'),
            `${total} candidates match`,
          ],
          [() => search.fill('ann 1001'), '1 candidate matches'],
          [() => search.fill('nobody'), '0 candidates match'],
        ] as const) {
          await filterBy()
          await expect(sentence).toHaveText(text)
          expect(await top(search)).toBe(before[0])
          if (text !== '0 candidates match') {
            expect(await top(list)).toBe(before[1])
          }
          await expectButtonToFit()
          await clear.click()
          await expect(sentence).toHaveText(everyone)
          expect([await top(search), await top(list)]).toEqual(before)
        }
        const height =
          // The switch comes right below it.
          (await top(at.getByRole('group', { name: 'View' }))) -
          24 -
          (await top(
            at.getByRole('heading', { name: 'Candidates', exact: true }),
          ))
        const heights: Record<number, number> = {
          360: 154,
          375: 154,
          640: 76,
          768: 76,
          1024: 76,
          1280: 76,
        }
        if (!linked && at === page && heights[width]) {
          expect(height).toBeCloseTo(heights[width], 0)
        }
      })
    }
  }

  const widths = [320, 375, 480, 560, 640, 768, 820, 860, 1024, 1280]
  await check(page, widths)
  await addEmails(cook, 3)
  await check(page, widths, 3)

  // Nobody else has the button or the link.
  const member = await addTeammate(page, browser, 'Mia Mate')
  await shareJobs('Steady Header')
  await check(member, [320, 768])

  // Long numbers.
  await queryDatabase(
    'open',
    `with people as (
       insert into candidate (organization_id, full_name, email)
       select organization_id, 'Cas ' || n, 'cas.' || n || '@example.com'
       from job, generate_series(1, 668) as n where id = $1
       returning id, organization_id
     )
     insert into application
       (organization_id, job_id, candidate_id, stage_id, origin)
     select people.organization_id, stage.job_id, people.id, stage.id, 'sourced'
     from people join stage on stage.job_id = $1 and stage.name = 'Screening'`,
    [cook],
  )
  await queryDatabase(
    'open',
    `with added as (
       insert into job (organization_id, title, workplace_type, employment_type,
         salary_currency, salary_period, status)
       select organization_id, 'Job ' || n, workplace_type, employment_type,
         salary_currency, salary_period, 'open'
       from job, generate_series(1, 10) as n where id = $1
       returning id, organization_id
     )
     insert into stage (organization_id, job_id, name, position, kind)
     select added.organization_id, added.id, stage.name, position, kind
     from added, stage where stage.job_id = $1`,
    [cook],
  )
  await shareJobs('Steady Header')
  total = '1,234'
  openJobs = 10
  await addEmails(cook, 97)
  await check(page, [320, 335, 336], 100)
  await removeEmails(cook)
  await check(page, [336, 344, 355, 360])
  await check(member, [344])
})

test('the link to the emails to review never moves the list', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Waiting Link')
  const cook = jobOf(
    await createBoard(page, 'Cook', { Applied: ['Ann One', 'Ben Two'] }),
  )
  const link = page.getByRole('link', { name: /emails? needs? review$/ })
  const search = page.getByLabel('Search by name or email')
  // Not the box around it, which has room for the focus ring.
  const list = page.locator('[data-slot=table]')
  const exportButton = page.getByRole('button', { name: /^Export/ })
  const status = page.getByLabel('Status', { exact: true })
  const sentence = page.getByRole('main').locator('p[aria-live]')
  const sidebar = page.getByRole('complementary')
  const everyone = '2 candidates across 0 open jobs'
  /** The page shows a new filter only once the emails are counted again. */
  const filterBy = async (value: string, text: string) => {
    await status.selectOption(value)
    await expect(sentence).toHaveText(text)
  }
  const place = async (of: Locator) => {
    const { x, y } = (await of.boundingBox())!
    return [x, y]
  }
  const leave = async () => {
    await sidebar.getByRole('link', { name: 'Home', exact: true }).click()
    await expect(search).toHaveCount(0)
  }
  const comeBack = async () => {
    await sidebar.getByRole('link', { name: 'Candidates' }).click()
    await expect(sentence).toHaveText(everyone)
  }
  /** On one row, the button at the edge that the list has on that side. */
  const expectOrder = async (wide: boolean) => {
    const [button, review, table] = await Promise.all(
      [exportButton, link, list].map(async (of) => (await of.boundingBox())!),
    )
    if (wide) {
      expect(button!.x + button!.width).toBeCloseTo(table!.x + table!.width, 0)
      expect(review!.x + review!.width).toBeLessThanOrEqual(button!.x)
    } else {
      expect(button!.x).toBeCloseTo((await place(search.locator('..')))[0]!, 0)
      expect(review!.x).toBeGreaterThanOrEqual(button!.x + button!.width)
    }
    expect(review!.y).toBeLessThan(button!.y + button!.height)
    expect(button!.y).toBeLessThan(review!.y + review!.height)
  }

  for (const width of [375, 640, 768, 1280]) {
    const wide = width === 1280
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/dashboard/candidates')
    await page.waitForLoadState('networkidle')
    await expect(link).toHaveCount(0)
    const without = await place(search)

    await addEmails(cook, 1)
    await filterBy('active', '2 candidates match')
    await expect(link).toHaveCount(0)
    expect(await place(search)).toEqual(without)
    await filterBy('', everyone)
    await leave()
    await comeBack()
    await expect(link).toHaveText('1 email needs review')
    await expectOrder(wide)
    // With a longer text in the button.
    await filterBy('active', '2 candidates match')
    await expect(exportButton).toHaveText('Export 2 applications as CSV')
    await expectOrder(wide)
    await filterBy('', everyone)

    const before = await place(search)
    const button = await place(exportButton)
    const rows = await place(list)
    await removeEmails(cook)
    await filterBy('active', '2 candidates match')
    await expect(link).toHaveCount(0)
    expect(await place(search)).toEqual(before)
    await filterBy('', everyone)
    expect(await place(search)).toEqual(before)
    expect(await place(exportButton)).toEqual(button)
    expect(await place(list)).toEqual(rows)
    await addEmails(cook, 2)
    await filterBy('rejected', '0 candidates match')
    await expect(link).toHaveText('2 emails need review')
    expect(await place(search)).toEqual(before)
    await filterBy('', everyone)
    expect(await place(exportButton)).toEqual(button)
    expect(await place(list)).toEqual(rows)

    // The last one is dealt with while someone is on another page.
    await leave()
    await removeEmails(cook)
    await comeBack()
    await expect(link).toHaveCount(0)
    expect(await place(search)).toEqual(without)

    // One arrives while someone looks at a candidate.
    await page.getByRole('link', { name: 'Ann One' }).click()
    await expect(
      page.getByRole('heading', { name: 'Ann One', level: 1 }),
    ).toBeVisible()
    await addEmails(cook, 1)
    await page.goBack()
    await expect(sentence).toHaveText(everyone)
    // At once, not after the list was there without it.
    expect(await link.count()).toBe(1)
    expect(await place(search)).toEqual(before)

    // Without a connection, the page still opens, without the old number.
    await leave()
    await page.context().setOffline(true)
    await page.goBack()
    await expect(sentence).toHaveText(everyone)
    await expect(link).toHaveCount(0)
    await page.context().setOffline(false)
    await removeEmails(cook)
  }
})

test('Candidates soon shows that it loads, but only as it opens', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Slow Way Back')
  const cook = jobOf(
    await createBoard(page, 'Cook', {
      Applied: Array.from(
        { length: 20 },
        (_, index) => `Person ${101 + index}`,
      ),
    }),
  )
  await addEmails(cook, 1)
  const link = page.getByRole('link', { name: '1 email needs review' })
  const search = page.getByLabel('Search by name or email')
  const status = page.getByLabel('Status', { exact: true })
  const clear = page.getByRole('button', { name: 'Clear filters' })
  const everyone = '20 candidates across 0 open jobs'
  const loading = page.getByText('Loading…')
  const sidebar = page.getByRole('complementary')
  const heading = (name: string) =>
    page.getByRole('heading', { name, exact: true, level: 1 })
  const sentence = page.getByRole('main').locator('p[aria-live]')
  /** Where the search is, also after scrolling. */
  const top = () =>
    search.evaluate(
      (element) => element.getBoundingClientRect().top + window.scrollY,
    )
  /** Runs it and waits until the page asks for data, which does not come. */
  const hold = async (action: () => Promise<unknown>) => {
    await page.unroute('**/_serverFn/**')
    const release = await holdReload(page)
    const asked = page.waitForRequest(
      (request) =>
        request.url().includes('/_serverFn/') && request.method() === 'GET',
    )
    await action()
    await asked
    return release
  }
  /** Time stands still, except where the test moves it on. */
  const opensSlowly = async (from: string, open: () => Promise<unknown>) => {
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
    const release = await hold(open)
    await page.clock.runFor(250)
    await expect(heading(from)).toBeVisible()
    await expect(loading).toHaveCount(0)
    await page.clock.runFor(100)
    await expect(loading).toBeVisible()
    await expect(heading(from)).toHaveCount(0)
    await expect(sidebar).toBeVisible()
    release()
    // Without any more time.
    await expect(search).toBeVisible()
    expect(await link.count()).toBe(1)
    await expect(loading).toHaveCount(0)
    await page.clock.resume()
    expect(await top()).toBe(before)
  }
  /** The page and the focus, until almost a second has passed. */
  const staysInPlace = async (
    control: Locator,
    change: () => Promise<unknown>,
    text: string,
  ) => {
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
    await control.focus()
    const release = await hold(async () => {
      await change()
      // The search starts a moment after the last letter.
      await page.clock.runFor(250)
    })
    await page.clock.runFor(700)
    await expect(loading).toHaveCount(0)
    await expect(search).toBeVisible()
    await expect(control).toBeFocused()
    release()
    await page.clock.resume()
    await expect(sentence).toHaveText(text)
  }
  const filterBy = async (name: string) => {
    await staysInPlace(search, () => search.fill(name), '1 candidate matches')
    await staysInPlace(
      status,
      () => status.selectOption('rejected'),
      '0 candidates match',
    )
  }
  const goHome = async () => {
    await sidebar.getByRole('link', { name: 'Home', exact: true }).click()
    await expect(heading('Home')).toBeVisible()
  }

  await page.setViewportSize({ width: 1280, height: 700 })
  await page.clock.install()
  await page.goto('/dashboard/candidates?q=person+103')
  await page.waitForLoadState('networkidle')
  await expect(link).toHaveCount(1)
  const before = await top()
  await staysInPlace(clear, () => clear.click(), everyone)
  await filterBy('person 101')

  await goHome()
  await opensSlowly('Home', () =>
    sidebar.getByRole('link', { name: 'Candidates' }).click(),
  )
  await filterBy('person 102')
  await clear.click()
  await expect(sentence).toHaveText(everyone)
  await goHome()
  await opensSlowly('Home', () => page.goBack())

  // Back to the same place in the list.
  const last = page.getByRole('link', { name: 'Person 101' })
  await last.scrollIntoViewIfNeeded()
  const scrolled = () => page.evaluate(() => window.scrollY)
  const place = await scrolled()
  expect(place).toBeGreaterThan(0)
  await last.click()
  await expect(heading('Person 101')).toBeVisible()
  await opensSlowly('Person 101', () => page.goBack())
  expect(await scrolled()).toBe(place)

  // Also for someone who was not there before.
  await page.goto('/dashboard')
  await page.waitForLoadState('networkidle')
  await opensSlowly('Home', () =>
    sidebar.getByRole('link', { name: 'Candidates' }).click(),
  )
})

test('Back while a page loads keeps the place', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Kept Places')
  const board = await createBoard(page, 'Cook', {
    Applied: Array.from({ length: 20 }, (_, index) => `Person ${101 + index}`),
  })
  const sidebar = page.getByRole('complementary')
  const heading = (name: string) =>
    page.getByRole('heading', { name, exact: true, level: 1 })
  const scrolled = () => page.evaluate(() => Math.round(window.scrollY))
  const go = (name: string) =>
    sidebar.getByRole('link', { name, exact: true }).click()
  const hold = async () => {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    return holdReload(page)
  }
  const loading = page.getByText('Loading…')
  const comeBack = async () => {
    await page.goBack()
    await expect(heading('Cook')).toBeVisible()
    await expect.poll(scrolled).toBe(400)
  }

  /** With nothing in memory, or most pages would open at once. */
  const open = async () => {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    // From elsewhere, or it is a reload, which keeps the place.
    await page.goto('about:blank')
    await page.goto(`${board}?view=table`)
    await page.waitForLoadState('networkidle')
    await page.mouse.move(700, 300)
    await page.mouse.wheel(0, 400)
    await expect.poll(scrolled).toBe(400)
  }

  await page.setViewportSize({ width: 1280, height: 500 })
  for (const [name, isReturn] of [
    ['Candidates', false],
    ['Candidates', true],
    ['Reports', false],
    // Shows grey rows instead of "Loading…".
    ['Jobs', false],
  ] as const) {
    for (const wait of [0, 1500]) {
      await test.step(`${name}, ${isReturn ? 'again' : 'first'}, ${wait}`, async () => {
        await open()
        if (isReturn) {
          // A link opens the page at the top.
          await go(name)
          await expect(heading(name)).toBeVisible()
          await page.waitForLoadState('networkidle')
          expect(await scrolled()).toBe(0)
          await comeBack()
          await page.waitForLoadState('networkidle')
        }
        const release = await hold()
        await go(name)
        await expect(name === 'Jobs' ? heading(name) : loading).toBeVisible()
        // Too short to stay there.
        await expect.poll(scrolled).toBeLessThan(400)
        await page.waitForTimeout(wait)
        await page.goBack()
        release()
        await expect(heading('Cook')).toBeVisible()
        await expect.poll(scrolled).toBe(400)
      })
    }
  }

  // Before there is a sign of loading.
  await open()
  let release = await hold()
  await go('Candidates')
  await comeBack()
  release()

  // Several pages, one after another.
  await open()
  release = await hold()
  await go('Candidates')
  await expect(loading).toBeVisible()
  await go('Reports')
  await page.waitForTimeout(SLOW)
  await expect(loading).toBeVisible()
  release()
  await expect(heading('Reports')).toBeVisible()
  await page.goBack()
  await expect(heading('Candidates')).toBeVisible()
  await comeBack()

  // A search leaves the window where it is, but not on the page before.
  await go('Candidates')
  await expect(heading('Candidates')).toBeVisible()
  await page.waitForLoadState('networkidle')
  release = await hold()
  await page.getByLabel('Search by name or email').fill('person 101')
  await expect(loading).toBeVisible()
  await expect(heading('Candidates')).toHaveCount(0)
  await comeBack()
  release()
})

test('the export menu opens where there is room', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Roomy Menus')
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two'],
  })
  await addEmails(jobOf(board), 1)
  const button = page.getByRole('button', { name: 'Export CSV' })
  const exportMenu = page.getByRole('menu')
  for (const [path, width, side] of [
    // As wide as the window.
    ['/dashboard/candidates', 320, 'both'],
    ['/dashboard/candidates', 375, 'left'],
    ['/dashboard/candidates', 768, 'left'],
    ['/dashboard/candidates', 1280, 'right'],
    [`${board}?view=table`, 375, 'left'],
    [`${board}?view=table`, 768, 'right'],
    [`${board}?view=table`, 1280, 'right'],
  ] as const) {
    await test.step(`${path} at ${width}`, async () => {
      await page.setViewportSize({ width, height: 800 })
      await page.goto(path)
      await page.waitForLoadState('networkidle')
      const from = (await button.boundingBox())!
      const sidebar = await page.getByRole('complementary').boundingBox()
      await button.click()
      await expect(exportMenu).toBeVisible()
      // It grows as it opens.
      await exportMenu.evaluate((element) =>
        Promise.all(element.getAnimations().map(({ finished }) => finished)),
      )
      const opened = (await exportMenu.boundingBox())!
      const right = opened.x + opened.width
      if (side === 'left') expect(opened.x).toBeCloseTo(from.x, 0)
      if (side === 'right') expect(right).toBeCloseTo(from.x + from.width, 0)
      expect(opened.x).toBeGreaterThanOrEqual(0)
      expect(right).toBeLessThanOrEqual(width)
      if (width > 375) {
        expect(opened.x).toBeGreaterThanOrEqual(sidebar!.x + sidebar!.width)
      }
    })
  }
})

test('the search gets the focus of a button that clears the filters', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Focus After Clear')
  const cook = jobOf(
    await createBoard(page, 'Cook', { Applied: ['Ann One', 'Ben Two'] }),
  )
  const filter = (label: string) => page.getByLabel(label, { exact: true })
  const search = page.getByLabel('Search by name or email')
  const clear = page.getByRole('button', { name: 'Clear filters' })
  const all = page.getByRole('button', { name: 'Show all candidates' })
  const rows = page.getByRole('row', { name: /Ann One|Ben Two/ })

  await page.goto('/dashboard/candidates')
  await page.waitForLoadState('networkidle')
  for (const key of ['Enter', 'Space']) {
    await filter('Job').selectOption(cook)
    await filter('Status').selectOption('active')
    await expect(page).toHaveURL(/job=.*status=active/)
    await clear.press(key)
    await expect(search).toBeFocused()
    await expect(clear).toHaveCount(0)
    await page.waitForLoadState('networkidle')
    await expect(rows).toHaveCount(2)
    await expect(search).toBeFocused()
    await expect(search).toHaveValue('')
    for (const label of ['Job', 'Stage', 'Status']) {
      await expect(filter(label)).toHaveValue('')
    }
    await page.keyboard.press('Tab')
    await expect(filter('Job')).toBeFocused()
  }

  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 600 })
    await search.fill('nobody')
    await all.press('Enter')
    await expect(rows).toHaveCount(2)
    await expect(search).toBeFocused()
    await expect(search).toHaveValue('')
    await expect(search).toBeInViewport({ ratio: 1 })
  }

  // So slow that "Loading…" hides the page, and the button with it.
  const home = page.getByRole('link', { name: 'Home', exact: true })
  for (const elsewhere of [false, true]) {
    await page.goto('/dashboard/candidates?q=ann')
    await page.waitForLoadState('networkidle')
    const release = await holdReload(page)
    await clear.press('Enter')
    if (elsewhere) await home.focus()
    await expect(search).toBeHidden()
    release()
    await expect(rows).toHaveCount(2)
    await expect(elsewhere ? home : search).toBeFocused()
    await page.unroute('**/_serverFn/**')
  }
})

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 700 } })

  test('a tap that clears the filters does not open the keyboard', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Tap To Clear')
    await createBoard(page, 'Cook', { Applied: ['Ann One', 'Ben Two'] })
    const search = page.getByLabel('Search by name or email')
    const rows = page.getByRole('row', { name: /Ann One|Ben Two/ })
    for (const [text, name] of [
      ['ann', 'Clear filters'],
      ['nobody', 'Show all candidates'],
    ] as const) {
      await page.goto(`/dashboard/candidates?q=${text}`)
      await page.waitForLoadState('networkidle')
      await page.getByRole('button', { name }).tap()
      await expect(rows).toHaveCount(2)
      await page.waitForLoadState('networkidle')
      await expect(search).toHaveValue('')
      await expect(search).not.toBeFocused()
    }
  })
})

for (const touch of [false, true]) {
  test.describe(touch ? 'low rows on a phone' : 'low rows', () => {
    test.use({
      hasTouch: touch,
      viewport: { width: touch ? 375 : 1280, height: 700 },
    })

    test('the page stays where it is', async ({ page }) => {
      await signUpWithCompany(page, 'Olga Owner', `Low Rows ${touch}`)
      const board = await createBoard(page, 'Cook', {
        Applied: Array.from(
          { length: 25 },
          (_, index) => `Person ${String(index + 1).padStart(2, '0')}`,
        ),
      })
      const scrolled = () => page.evaluate(() => window.scrollY)
      const settle = async (name: string, stage: string) => {
        await expect(page.getByText(`${name} moved to ${stage}`)).toBeVisible()
        await expect(undo(page)).toBeEnabled()
        await expect(menu(page, name)).toBeFocused()
        await page.waitForLoadState('networkidle')
      }
      for (const [table, stage] of [
        [`${board}?view=table`, 'Screening'],
        ['/dashboard/candidates', 'Interview'],
      ] as const) {
        const open = async () => {
          await page.goto(table)
          await page.waitForLoadState('networkidle')
          // The menu of this row is just in view, with others below it.
          await menu(page, 'Person 09').evaluate((button) => {
            const { left, bottom } = button.getBoundingClientRect()
            button.closest('[data-slot=table-container]')!.scrollLeft +=
              left - 60
            window.scrollBy(0, bottom - window.innerHeight + 15)
          })
          return scrolled()
        }
        let before = await open()
        expect(before).toBeGreaterThan(100)
        // The note then covers the first, so the second is the one above it.
        for (const name of ['Person 09', 'Person 10']) {
          const option = page.getByRole('menuitem', { name: stage })
          // Not click(), which can scroll first.
          const { x, y } = (await menu(page, name).boundingBox())!
          if (touch) {
            await page.touchscreen.tap(x + 20, y + 20)
            await option.tap()
          } else {
            await page.mouse.click(x + 20, y + 20)
            await option.click()
          }
          await settle(name, stage)
          expect(Math.abs((await scrolled()) - before)).toBeLessThanOrEqual(2)
        }

        before = await open()
        for (const next of ['Offer', 'Applied']) {
          await menu(page, 'Person 09').press('Enter')
          await page.getByRole('menuitem', { name: next }).press('Enter')
          await settle('Person 09', next)
          const gap = () =>
            page.evaluate(
              () =>
                document
                  .querySelector('[data-table-note]')!
                  .getBoundingClientRect().top -
                document.activeElement!.getBoundingClientRect().bottom,
            )
          await expect.poll(gap).toBeGreaterThanOrEqual(0)
          expect(Math.abs((await scrolled()) - before)).toBeLessThanOrEqual(130)
        }
      }
    })
  })
}

test('puts the row back when the change fails', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Bad Lines')
  const board = await createBoard(page, 'Driver', {
    Applied: ['Ann One', 'Ben Two'],
  })
  const problem = page.locator('[data-sonner-toast][data-type="error"]')
  for (const table of [`${board}?view=table`, '/dashboard/candidates']) {
    await page.goto(table)
    await expect(menu(page, 'Ann One')).toHaveText('Applied')
    let fail = () => {}
    const failing = new Promise<void>((resolve) => (fail = resolve))
    await page.route('**/_serverFn/**', async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      await failing
      await route.abort()
    })
    await choose(page, 'Ann One', 'Offer')
    // At once, before the server answers.
    await expect(menu(page, 'Ann One')).toHaveText('Offer')
    fail()
    await expect(menu(page, 'Ann One')).toHaveText('Applied')
    await expect(problem).toBeVisible()
    await expect(undo(page)).toHaveCount(0)
    await page.unroute('**/_serverFn/**')

    await page.reload()
    await openMenu(page, 'Ben Two')
    // The menu is open, so this is news to the page.
    await page.waitForLoadState('networkidle')
    await setStatus(board, 'Ben Two', 'rejected')
    await page.getByRole('menuitem', { name: 'Offer' }).click()
    await expect(
      page.getByText('Someone else changed this application first.'),
    ).toBeVisible()
    if (table.startsWith(board)) {
      await expect(row(page, 'Ben Two')).toHaveCount(0)
    } else {
      await expect(row(page, 'Ben Two')).toContainText('AppliedRejected')
    }
    await expect(menu(page, 'Ben Two')).toHaveCount(0)
    await expect(undo(page)).toHaveCount(0)
    await setStatus(board, 'Ben Two', 'active')
  }
})

test('offers each job its own stages, also with equal names', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Two Jobs')
  const cook = await createBoard(page, 'Cook', { Interview: ['Ann One'] })
  const baker = await createBoard(page, 'Baker', {})
  await queryDatabase(
    'open',
    `update stage set name = 'Interview' where job_id = $1 and name = 'Screening'`,
    [jobOf(cook)],
  )
  await queryDatabase(
    'open',
    `insert into application
       (organization_id, job_id, candidate_id, stage_id, origin)
     select stage.organization_id, stage.job_id, candidate_id, stage.id, 'sourced'
     from application join stage on stage.job_id = $2 and stage.kind = 'applied'
     where application.job_id = $1`,
    [jobOf(cook), jobOf(baker)],
  )
  await page.goto('/dashboard/candidates')
  const inCook = menu(page, 'Ann One, Cook')
  const inBaker = menu(page, 'Ann One, Baker')
  const options = page.getByRole('menuitem')
  const current = (option: Locator) => option.getByLabel('Current')

  await choose(page, 'Ann One, Baker', 'Screening')
  await expect(inBaker).toHaveText('Screening')
  await expect(inCook).toHaveText('Interview')
  await inBaker.click()
  await expect(options).toHaveText([
    'Applied',
    'Screening',
    'Interview',
    'Offer',
    'Hired',
  ])
  await page.keyboard.press('Escape')

  await inCook.click()
  await expect(options).toHaveText([
    'Applied',
    'Interview',
    'Interview',
    'Offer',
    'Hired',
  ])
  await expect(current(options.nth(2))).toBeVisible()
  await expect(current(options)).toHaveCount(1)
  await options.nth(1).click()
  await expect(page.getByText('Ann One moved to Interview')).toBeVisible()
  await inCook.click()
  await expect(current(options.nth(1))).toBeVisible()
  await page.keyboard.press('Escape')
  await undo(page).click()
  await expect(undo(page)).toHaveCount(0)
  await expect(inCook).toBeFocused()
  await inCook.click()
  await expect(current(options.nth(2))).toBeVisible()
  await page.keyboard.press('Escape')

  // The page counts people, the export applications.
  const exportButton = page.getByRole('button', { name: /^Export/ })
  const search = page.getByLabel('Search by name or email')
  await expect(exportButton).toHaveText('Export CSV')
  await search.fill('ann')
  await expect(page.getByText('1 candidate matches')).toBeVisible()
  await expect(exportButton).toHaveText('Export 2 applications as CSV')
  for (const width of [375, 320]) {
    await page.setViewportSize({ width, height: 700 })
    for (const count of ['256', '1,290']) {
      await exportButton.evaluate((button, text) => {
        button.lastChild!.textContent = text
      }, `Export ${count} applications as CSV`)
      // In its column, with nothing cut off, on a page as wide as the window.
      expect(
        await exportButton.evaluate((button) => {
          const column = button.closest('main')!
          const style = getComputedStyle(column)
          const end =
            column.getBoundingClientRect().right -
            parseFloat(style.paddingRight)
          return [
            button.getBoundingClientRect().right <= end,
            button.scrollWidth <= button.clientWidth,
            document.documentElement.scrollWidth <= window.innerWidth,
          ]
        }),
      ).toEqual([true, true, true])
    }
  }
  await page.reload()
  await page.getByLabel('Job', { exact: true }).selectOption('Baker')
  await expect(exportButton).toHaveText('Export 1 application as CSV')
  await search.fill('nobody')
  await expect(page.getByText('No candidates match')).toBeVisible()
  await expect(exportButton).toHaveText('Export CSV')
})

test('the filters stay in place on a phone when the export changes', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Steady Filters')
  await createBoard(page, 'Cook', {
    Applied: Array.from({ length: 1200 }, (_, index) => `Ann ${1001 + index}`),
  })
  const exportButton = page.getByRole('button', { name: /^Export/ })
  const search = page.getByLabel('Search by name or email')
  for (const width of [360, 375, 390]) {
    await page.setViewportSize({ width, height: 700 })
    await page.goto('/dashboard/candidates')
    await page.waitForLoadState('networkidle')
    const { y } = (await search.boundingBox())!
    for (const [text, label] of [
      ['ann', 'Export 1,200 applications as CSV'],
      ['ann 1001', 'Export 1 application as CSV'],
      ['nobody', 'Export CSV'],
    ] as const) {
      await search.fill(text)
      await expect(exportButton).toHaveText(label)
      expect((await search.boundingBox())!.y).toBe(y)
      // The first takes two lines. At 390px that differs by computer.
      if (text === 'ann' && width === 390) continue
      expect((await exportButton.boundingBox())!.height).toBe(
        text === 'ann' ? 62 : 48,
      )
    }
  }
})

test('nobody exports the filter before while the next one loads', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Late Counts')
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ann Two', 'Ben Three'],
  })
  await setStatus(board, 'Ben Three', 'rejected')
  const exportButton = page.getByRole('button', { name: /^Export/ })
  const search = page.getByLabel('Search by name or email')
  const items = page.getByRole('menuitem')

  await page.clock.install()
  await page.goto('/dashboard/candidates?status=active')
  await expect(exportButton).toHaveText('Export 2 applications as CSV')
  await page.waitForLoadState('networkidle')

  const cannotExport = async () => {
    await expect(exportButton).toHaveAttribute('aria-disabled', 'true')
    // Forced, because Playwright waits until a button can be used.
    await exportButton.click({ force: true })
    await expect(items).toHaveCount(0)
  }
  const exportsFilter = async (label: string, filter: string) => {
    await expect(exportButton).toHaveText(label)
    await expect(exportButton).toHaveAttribute('aria-disabled', 'false')
    await exportButton.click()
    await expect(items).toHaveCount(2)
    for (const item of await items.all()) {
      await expect(item).toHaveAttribute('href', new RegExp(filter))
    }
    await page.keyboard.press('Escape')
    await expect(items).toHaveCount(0)
  }

  // Time stands still, or "Loading…" would replace the page after a second.
  await page.clock.pauseAt(Date.now() + 1000)
  let release = await holdReload(page)
  await page.getByLabel('Status', { exact: true }).selectOption('rejected')
  await expect(page).toHaveURL(/status=rejected/)
  await cannotExport()
  await exportButton.focus()
  for (const key of ['Enter', 'Space', 'ArrowDown']) {
    await page.keyboard.press(key)
    await expect(items).toHaveCount(0)
  }
  release()
  await page.clock.resume()
  await expect(exportButton).toHaveText('Export 1 application as CSV')
  await expect(exportButton).toBeFocused()
  await exportsFilter('Export 1 application as CSV', 'status=rejected')

  await page.goBack()
  await expect(exportButton).toHaveText('Export 2 applications as CSV')
  await expect(exportButton).toBeFocused()

  await page.clock.pauseAt(Date.now() + 60_000)
  release = await holdReload(page)
  await search.pressSequentially('two')
  // The search starts a moment after the last letter.
  await page.clock.runFor(250)
  await expect(page).toHaveURL(/q=two/)
  await cannotExport()
  await expect(search).toBeFocused()
  await search.pressSequentially('!')
  release()
  await expect(exportButton).toHaveText('Export 1 application as CSV')
  await expect(search).toHaveValue('two!')
  await expect(search).toBeFocused()
  await search.press('Backspace')
  await page.clock.resume()
  await exportsFilter('Export 1 application as CSV', 'q=two&')
})

test('an open export menu closes when the next filter loads', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Early Exports')
  await createBoard(page, 'Cook', { Applied: ['Ann One', 'Ben Two'] })
  const exportButton = page.getByRole('button', { name: /^Export/ })
  const search = page.getByLabel('Search by name or email')
  const items = page.getByRole('menuitem')
  const downloads: string[] = []
  page.on('download', (file) => downloads.push(file.url()))

  await page.clock.install()
  await page.goto('/dashboard/candidates?status=active')
  await expect(exportButton).toHaveText('Export 2 applications as CSV')
  await page.waitForLoadState('networkidle')

  for (const [text, elsewhere] of [
    ['two', false],
    ['one', true],
  ] as const) {
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    // Only the rows are late, not the check of the viewer before a download.
    await page.route('**/_serverFn/**', async (route) => {
      if (route.request().url().includes('payload')) await held
      await route.continue()
    })
    const fade = await page.addStyleTag({
      content: '[role=menu][data-state=closed] { animation-duration: 60s }',
    })
    // The search starts a moment after the last letter.
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 60_000)
    await search.fill(text)
    await exportButton.click()
    await expect(items).toHaveCount(2)
    await page.clock.runFor(250)
    await expect(page).toHaveURL(new RegExp(`q=${text}`))
    await expect(page.getByRole('menu')).toHaveAttribute('data-state', 'closed')
    // Forced, because Playwright waits until the menu stands still.
    await items.first().click({ force: true })
    await items.first().focus()
    await page.keyboard.press('Enter')
    if (elsewhere) await search.focus()
    await fade.evaluate((style: HTMLStyleElement) => style.remove())
    await expect(items).toHaveCount(0)
    // Radix gives the focus back in a timer.
    await page.clock.runFor(1)
    await expect(elsewhere ? search : exportButton).toBeFocused()

    release()
    await page.clock.resume()
    await expect(exportButton).toHaveText('Export 1 application as CSV')
    await expect(exportButton).toHaveAttribute('aria-disabled', 'false')
    await expect(items).toHaveCount(0)
    await expect(elsewhere ? search : exportButton).toBeFocused()
    await exportButton.click()
    const download = page.waitForEvent('download')
    await items.first().click()
    await download
    await expect(items).toHaveCount(0)
    // The first one since the search.
    expect(downloads.splice(0)).toEqual([expect.stringContaining(`q=${text}&`)])
    await page.unroute('**/_serverFn/**')
  }
})

test('fits a phone, and has no accessibility problems axe can find', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signUpWithCompany(page, 'Olga Owner', 'Small Tables')
  const board = await createBoard(page, 'Senior Cook', {
    Interview: ['Ann One'],
    Applied: ['Ben Two'],
  })
  const long = 'Interview with everyone who works in the kitchen at night'
  await queryDatabase(
    'open',
    `update stage set name = $2 where job_id = $1 and name = 'Interview'`,
    [jobOf(board), long],
  )
  const problems = async () =>
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
    ).violations.map(({ id, nodes }) => [id, nodes.map((n) => n.html)])

  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 700 })
    for (const table of [`${board}?view=table`, '/dashboard/candidates']) {
      await page.goto(table)
      await choose(page, 'Ben Two', 'Offer')
      await expect(undo(page)).toBeInViewport({ ratio: 1 })
      const box = (await menu(page, 'Ann One').boundingBox())!
      const applied = (await row(page, 'Ann One')
        .getByRole('cell', { name: /ago|today|yesterday/i })
        .boundingBox())!
      expect(box.height).toBeGreaterThanOrEqual(44)
      expect(box.x + box.width).toBeLessThanOrEqual(applied.x)
      expect(await problems()).toEqual([])

      await menu(page, 'Ann One').click()
      const option = page.getByRole('menuitem', { name: long })
      await expect(option).toBeInViewport({ ratio: 1 })
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true)
      expect(await problems()).toEqual([])
      await page.keyboard.press('Escape')
      await undo(page).click()
      await expect(menu(page, 'Ben Two')).toHaveText('Applied')
      await expect(undo(page)).toHaveCount(0)
      await expectSaved(page, 'Ben Two')
    }
  }
})

test('a note of several lines has space around its text', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Roomy Notes')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  const long = 'Interview with everyone who works in the kitchen every night'
  await queryDatabase(
    'open',
    `update stage set name = $2 where job_id = $1 and name = 'Interview'`,
    [jobOf(board), long],
  )
  const note = page.getByRole('status').filter({ has: undo(page) })
  const change = page.getByRole('button', {
    name: /^Move Ann One|stage of Ann One/,
  })
  /** The height of the note, and the space above and below its text. */
  const measure = () =>
    note.evaluate((element) => {
      const text = document.createRange()
      text.selectNodeContents(element.querySelector('span')!)
      const lines = text.getBoundingClientRect()
      const box = element.getBoundingClientRect()
      return {
        height: box.height,
        lines: new Set([...text.getClientRects()].map(({ y }) => y)).size,
        space: Math.min(lines.top - box.top, box.bottom - lines.bottom),
        fits: document.documentElement.scrollWidth <= window.innerWidth,
      }
    })
  for (const table of [board, `${board}?view=table`, '/dashboard/candidates']) {
    await page.setViewportSize({ width: 375, height: 700 })
    await page.goto(table)
    await page.waitForLoadState('networkidle')
    await change.click()
    await page.getByRole('menuitem', { name: long }).click()
    await expect(note).toContainText(long)
    const several = await measure()
    expect(several.lines).toBeGreaterThanOrEqual(3)
    expect(several.space).toBeGreaterThanOrEqual(8)
    expect(several.fits).toBe(true)

    await expect(undo(page)).toBeEnabled()
    await expect(page.getByRole('menu')).toHaveCount(0)
    await change.click()
    await page.getByRole('menuitem', { name: 'Offer' }).click()
    await expect(note).toContainText('Ann One moved to Offer')
    expect(await measure()).toMatchObject({ lines: 1, height: 48, fits: true })
  }
})

test.describe('on a phone', () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 700 } })

  test('a tap opens the menu, and a tap outside only closes it', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Touch Screens')
    const board = await createBoard(page, 'Plumber', {
      Applied: ['Ann One', 'Ben Two'],
    })
    for (const table of [`${board}?view=table`, '/dashboard/candidates']) {
      await page.goto(table)
      await page.waitForLoadState('networkidle')
      await menu(page, 'Ann One').tap()
      await page.getByRole('menuitem', { name: 'Interview' }).tap()
      await expect(page.getByText('Ann One moved to Interview')).toBeVisible()
      await expect(page.getByRole('menu')).toHaveCount(0)

      await menu(page, 'Ann One').tap()
      const items = page.getByRole('menuitem')
      // Waits until the menu has stopped moving.
      await items.first().tap({ trial: true })
      const name = page.getByRole('link', { name: 'Ben Two' })
      // Beside the menu, the table can be scrolled to the names.
      await name.evaluate((link) => {
        link.closest('[data-slot=table-container]')!.scrollLeft = 0
      })
      const { x, y } = (await name.boundingBox())!
      await page.touchscreen.tap(x + 5, y + 5)
      await expect(items).toHaveCount(0)
      await page.waitForLoadState('networkidle')
      expect(new URL(page.url()).pathname).toBe(table.split('?')[0])
      await undo(page).tap()
      await expect(menu(page, 'Ann One')).toHaveText('Applied')
      await expectSaved(page, 'Ann One')
    }
  })
})
