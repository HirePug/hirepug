import AxeBuilder from '@axe-core/playwright'
import { readFile } from 'node:fs/promises'
import type { Locator, Page } from '@playwright/test'
import {
  createBoard,
  expect,
  holdReload,
  queryDatabase,
  setStatus,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const tabs = (page: Page) =>
  page
    .getByRole('navigation', { name: 'Candidates by stage' })
    .getByRole('link')
const tab = (page: Page, name: string) => tabs(page).filter({ hasText: name })
const chosen = (page: Page) =>
  page
    .getByRole('navigation', { name: 'Candidates by stage' })
    .locator('[aria-current=page]')
const names = (page: Page) => page.getByRole('rowheader').getByRole('link')
const view = (page: Page, name: string) =>
  page.getByRole('group', { name: 'View' }).getByRole('button', { name })
const search = (page: Page) => page.getByLabel('Search by name or email')

/** One of everything. The newest of a stage is the last one. */
async function createTeam(page: Page) {
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two'],
    Interview: ['Cas Three', 'Rob Reject'],
    Hired: ['Han Hired'],
    Offer: ['Will Withdrew'],
  })
  await setStatus(board, 'Han Hired', 'hired')
  await setStatus(board, 'Rob Reject', 'rejected')
  await setStatus(board, 'Will Withdrew', 'withdrawn')
  return board
}

test('rejecting on the board fills the Rejected tab, and Re-qualify empties it', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Round Trips')
  const board = await createTeam(page)
  const column = page.getByRole('region', { name: 'Interview' })
  await expect(column).toContainText('Cas Three')
  await view(page, 'Table').click()
  await expect(tab(page, 'Rejected')).toHaveText('Rejected 1')
  await view(page, 'Board').click()
  await page.getByRole('button', { name: 'Move Cas Three' }).click()
  await page.getByRole('menuitem', { name: 'Reject' }).click()
  await expect(page.getByText('Cas Three rejected')).toBeVisible()
  await expect(column).not.toContainText('Cas Three')

  await view(page, 'Table').click()
  await expect(tab(page, 'Rejected')).toHaveText('Rejected 2')
  await tab(page, 'Rejected').click()
  await names(page).filter({ hasText: 'Cas Three' }).click()
  await page.getByRole('button', { name: 'Re-qualify' }).click()
  await expect(page.getByRole('button', { name: 'Reject…' })).toBeVisible()
  await page.goto(board)
  await expect(column).toContainText('Cas Three')
  await view(page, 'Table').click()
  await expect(tab(page, 'Rejected')).toHaveText('Rejected 1')
})

test('each tab has its people, its count and its place in the address', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tidy Tables')
  const board = await createTeam(page)
  await page.goto(`${board}?view=table`)
  await expect(tabs(page)).toHaveText([
    'In process 3',
    'Applied 2',
    'Screening 0',
    'Interview 1',
    'Offer 0',
    'Hired 1',
    'Rejected 1',
    'Withdrawn 1',
  ])
  await expect(chosen(page)).toHaveText('In process 3')
  await expect(page.getByLabel('Status')).toHaveCount(0)
  await expect(page.getByRole('combobox')).toHaveCount(0)
  await expect(names(page)).toHaveText(['Ben Two', 'Cas Three', 'Ann One'])

  for (const [name, people, empty] of [
    ['Applied', ['Ben Two', 'Ann One']],
    ['Screening', [], 'Nobody is in Screening'],
    ['Interview', ['Cas Three']],
    ['Hired', ['Han Hired']],
    ['Rejected', ['Rob Reject']],
    ['Withdrawn', ['Will Withdrew']],
  ] as const) {
    await tab(page, name).click()
    await expect(chosen(page)).toHaveText(`${name} ${people.length}`)
    await expect(names(page)).toHaveText([...people])
    if (empty) {
      await expect(page.getByText(empty)).toBeVisible()
      await expect(page.getByRole('table')).toHaveCount(0)
    }
    const left = name === 'Rejected' || name === 'Withdrawn'
    await expect(page.getByText('Nobody selected')).toHaveCount(
      people.length === 0 ? 0 : 1,
    )
    await expect(page.getByRole('checkbox')).toHaveCount(
      people.length === 0 ? 0 : people.length + 1,
    )
    // People who left can only get a tag or an email, or join the talent pool.
    await expect(
      page
        .getByRole('group', { name: 'Selected candidates' })
        .getByRole('button'),
    ).toHaveText(
      people.length === 0
        ? []
        : left
          ? ['Add tag…', 'Send email…', 'Add to talent pool']
          : [
              'Move to…',
              'Add tag…',
              'Send email…',
              'Add to talent pool',
              'Reject…',
            ],
    )
    await expect(page.getByRole('button', { name: /, stage of/ })).toHaveCount(
      left ? 0 : people.length,
    )
  }
  await tab(page, 'Rejected').click()
  await expect(page.getByRole('row', { name: 'Rob Reject' })).toContainText(
    'InterviewRejected',
  )

  // The export holds the same people.
  await page.getByRole('button', { name: 'Export CSV' }).click()
  const download = page.waitForEvent('download')
  await page
    .getByRole('menuitem', { name: 'Applications', exact: true })
    .click()
  const csv = await readFile(await (await download).path(), 'utf8')
  expect(csv).toContain('Rob Reject')
  expect(csv).not.toMatch(/Cas|Ann|Ben|Han|Will/)

  await page.reload()
  await expect(chosen(page)).toHaveText('Rejected 1')
  await view(page, 'Board').click()
  await expect(page.getByRole('region', { name: 'Interview' })).toBeVisible()
  await view(page, 'Table').click()
  await expect(chosen(page)).toHaveText('Rejected 1')
  await tab(page, 'Interview').click()
  await expect(chosen(page)).toHaveText('Interview 1')
  await names(page).click()
  await expect(
    page.getByRole('group', { name: 'Step through candidates' }),
  ).toHaveText('1 of 1')
  await page.goBack()
  await expect(chosen(page)).toHaveText('Interview 1')
  await page.goBack()
  await expect(chosen(page)).toHaveText('Rejected 1')

  // The search works in the tab, and shows where the others are.
  await search(page).fill('three')
  await expect(page.getByText('No matches')).toBeVisible()
  await expect(tab(page, 'Rejected')).toHaveText('Rejected 0')
  await expect(tab(page, 'Interview')).toHaveText('Interview 1')
  await expect(tab(page, 'In process')).toHaveText('In process 1')
  await tab(page, 'Interview').click()
  await expect(names(page)).toHaveText(['Cas Three'])
  await expect(search(page)).toHaveValue('three')
  await search(page).fill('')
  await expect(tab(page, 'In process')).toHaveText('In process 3')
  await expect(chosen(page)).toHaveText('Interview 1')

  for (const unknown of ['nonsense', crypto.randomUUID()]) {
    await page.goto(`${board}?view=table&tab=${unknown}`)
    await expect(chosen(page)).toHaveText('In process 3')
    await expect(names(page)).toHaveCount(3)
  }

  await tab(page, 'Interview').click()
  await expect(chosen(page)).toHaveText('Interview 1')
  await queryDatabase(
    'open',
    `update stage set name = 'Meeting', position = 1 - position
     where job_id = $1 and name = 'Interview'`,
    [board.split('/')[3]!],
  )
  await page.reload()
  await expect(chosen(page)).toHaveText('Meeting 1')
  await expect(tabs(page).nth(1)).toHaveText('Meeting 1')

  // A new stage.
  await page.goto(board.replace('applicants', 'stages'))
  await expect(async () => {
    await page.getByRole('button', { name: 'Add stage' }).click()
    await page.getByLabel(/new stage/i).fill('Trial day', { timeout: 500 })
  }).toPass()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Trial day').first()).toBeVisible()
  await page.goto(`${board}?view=table`)
  await expect(tab(page, 'Trial day')).toHaveText('Trial day 0')
})

test('every change in the table updates the counts', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Live Counts')
  const board = await createTeam(page)
  await page.goto(`${board}?view=table`)
  await expect(tab(page, 'In process')).toHaveText('In process 3')
  await expect(async () => {
    await page.getByRole('button', { name: 'stage of Ann One' }).click()
    await expect(page.getByRole('menu')).toBeVisible({ timeout: 500 })
  }).toPass()
  await page.getByRole('menuitem', { name: 'Hired' }).click()
  await expect(tab(page, 'Hired')).toHaveText('Hired 2')
  await expect(tab(page, 'In process')).toHaveText('In process 2')
  await expect(names(page)).toHaveText(['Ben Two', 'Cas Three'])
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(tab(page, 'Hired')).toHaveText('Hired 1')
  await expect(tab(page, 'In process')).toHaveText('In process 3')

  await page.getByLabel('Select all on this page').check()
  await page.getByRole('button', { name: 'Move to…' }).click()
  await page.getByRole('menuitem', { name: 'Offer' }).click()
  await expect(tab(page, 'Offer')).toHaveText('Offer 3')
  await expect(tab(page, 'Applied')).toHaveText('Applied 0')
  await expect(page.getByText('Nobody selected')).toBeVisible()
  await page.getByLabel('Select Ann One').check()
  await page.getByLabel('Select Ben Two').check()
  await page.getByRole('button', { name: 'Reject…' }).click()
  await page.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(tab(page, 'Rejected')).toHaveText('Rejected 3')
  await expect(tab(page, 'In process')).toHaveText('In process 1')
})

/** Longer than it takes for "Loading…" to replace a page. */
const slowDown = (page: Page) =>
  page.route('**/_serverFn/**', async (route) => {
    await new Promise((done) => setTimeout(done, 2500))
    await route.continue()
  })
const loading = (page: Page) => page.getByText('Loading…')

test('keeps the rows and the focus while a slow tab loads', async ({
  page,
}) => {
  test.setTimeout(90_000)
  await signUpWithCompany(page, 'Olga Owner', 'Slow Tabs')
  const board = await createTeam(page)
  await page.goto(`${board}?view=table`)
  await page.waitForLoadState('networkidle')
  await slowDown(page)
  await tab(page, 'Applied').focus()
  await page.keyboard.press('Enter')
  // Marked at once. The old rows are dimmed, and cannot be used.
  await expect(chosen(page)).toHaveText('Applied 2', { timeout: 1000 })
  const rows = page.locator('[aria-busy]')
  await expect(rows).toHaveAttribute('aria-busy', 'true')
  await expect(rows).toHaveAttribute('inert')
  await expect(rows).toHaveCSS('opacity', '0.5', { timeout: 1500 })
  await expect(loading(page)).toHaveCount(1)
  await expect(rows.getByText('Cas Three')).toBeVisible()
  await expect(tab(page, 'Applied')).toBeFocused()
  await expect(names(page)).toHaveText(['Ben Two', 'Ann One'])
  await expect(rows).toHaveCSS('opacity', '1')
  await expect(loading(page)).toHaveCount(0)
  await expect(tab(page, 'Applied')).toBeFocused()

  await search(page).fill('ann')
  await expect(rows).toHaveAttribute('aria-busy', 'true')
  await expect(names(page)).toHaveText(['Ann One'])
  await expect(search(page)).toBeFocused()
  await expect(search(page)).toHaveValue('ann')

  // The checkboxes stay as long as the rows they belong to.
  await tab(page, 'Rejected').click()
  await expect(rows).toHaveAttribute('aria-busy', 'true')
  await expect(rows.locator('input[type=checkbox]')).toHaveCount(2)
  await expect(page.getByText('No matches')).toBeVisible()
  // From a tab without people, "Loading…" is not dimmed.
  await tab(page, 'Withdrawn').click()
  await expect(rows.getByText('Loading…')).toBeVisible()
  await page.waitForTimeout(700)
  await expect(rows).toHaveCSS('opacity', '1')
  await expect(rows).toHaveAttribute('aria-busy', 'true')
  await expect(page.getByText('No matches')).toBeVisible()
  await page.unrouteAll({ behavior: 'ignoreErrors' })

  // Rows that never come are not "Loading…" for ever.
  await page.route('**/_serverFn/**', (route) => route.abort())
  await tab(page, 'Interview').click()
  await expect(
    page.getByRole('heading', { name: 'This page could not be loaded' }),
  ).toBeVisible({ timeout: 15_000 })
})

// Resting on a link loads its rows early, which the click then joins.
for (const [how, wait] of [
  ['mouse', 0],
  ['mouse', 200],
  ['mouse', 600],
  ['keyboard', 300],
] as const) {
  test(`does not lose a slow tab chosen with the ${how} after ${wait} ms`, async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Olga Owner', `Resting ${how} ${wait}`)
    const board = await createTeam(page)
    await page.goto(`${board}?view=table`)
    await page.waitForLoadState('networkidle')
    await slowDown(page)
    const rows = page.locator('[aria-busy]')
    const applied = tab(page, 'Applied')
    // Its own section too, which leads to the same page.
    const section = page.getByRole('link', { name: 'Applicants', exact: true })
    const choose = async (link: Locator) => {
      if (how === 'mouse') await link.hover()
      else await link.focus()
      await page.waitForTimeout(wait)
      if (how === 'mouse') await page.mouse.down()
      if (how === 'mouse') await page.mouse.up()
      else await page.keyboard.press('Enter')
    }

    await choose(applied)
    await expect(chosen(page)).toHaveText('Applied 2', { timeout: 500 })
    await expect(rows).toHaveAttribute('aria-busy', 'true', { timeout: 500 })
    await expect(applied).toBeFocused()
    // Longer than it takes for "Loading…" to replace a page.
    await page.waitForTimeout(1300)
    await expect(rows.getByText('Cas Three')).toBeVisible()
    await expect(applied).toBeFocused()
    await expect(names(page)).toHaveText(['Ben Two', 'Ann One'])
    await expect(applied).toBeFocused()

    await choose(section)
    await expect(view(page, 'Board')).toHaveAttribute('aria-pressed', 'true', {
      timeout: 500,
    })
    await page.waitForTimeout(1300)
    await expect(view(page, 'Board')).toBeVisible()
    await expect(section).toBeFocused()
    await expect(page.getByRole('region', { name: 'Offer' })).toBeVisible()
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  })
}

test('says that a slow view loads, and keeps the note about a change', async ({
  page,
}) => {
  test.setTimeout(90_000)
  await signUpWithCompany(page, 'Olga Owner', 'Slow Views')
  await createTeam(page)
  await page.getByRole('button', { name: 'Move Ann One' }).click()
  await page.getByRole('menuitem', { name: 'Offer' }).click()
  const undo = page.getByRole('button', { name: 'Undo' })
  await expect(undo).toBeEnabled()
  await page.waitForLoadState('networkidle')
  await slowDown(page)
  await view(page, 'Table').focus()
  await page.keyboard.press('Enter')
  await expect(view(page, 'Table')).toHaveAttribute('aria-pressed', 'true', {
    timeout: 1000,
  })
  await expect(loading(page)).toBeVisible()
  // The tabs are there already, their counts are not.
  await expect(chosen(page)).toHaveText('In process')
  await expect(names(page)).toHaveCount(3)
  await expect(chosen(page)).toHaveText('In process 3')
  await expect(view(page, 'Table')).toBeFocused()
  await expect(undo).toBeVisible()

  // From another part of the job.
  await page.getByRole('link', { name: 'Details', exact: true }).click()
  await expect(page.getByLabel('Job title')).toBeVisible({ timeout: 15_000 })
  await page.reload()
  await page.waitForLoadState('networkidle')
  await page.getByRole('link', { name: 'Applicants', exact: true }).click()
  await expect(loading(page)).toBeVisible()
  await expect(page.getByRole('region', { name: 'Offer' })).toContainText(
    'Ann One',
  )

  // The board, after opening the table by its address.
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await view(page, 'Table').click()
  await expect(names(page)).toHaveCount(3)
  await page.reload()
  await page.waitForLoadState('networkidle')
  await slowDown(page)
  await view(page, 'Board').click()
  await expect(view(page, 'Board')).toHaveAttribute('aria-pressed', 'true', {
    timeout: 1000,
  })
  await expect(loading(page)).toBeVisible()
  await expect(page.getByRole('region', { name: 'Offer' })).toBeVisible()
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('a view that could not load is tried again the next time', async ({
  page,
}) => {
  test.setTimeout(90_000)
  await signUpWithCompany(page, 'Olga Owner', 'Lost Lines')
  const board = await createTeam(page)
  const failed = page.getByRole('heading', {
    name: 'This page could not be loaded',
  })
  const column = page.getByRole('region', { name: 'Offer' })
  for (const [from, to, there, back] of [
    ['board', 'Table', names(page).first(), column],
    ['table', 'Board', column, names(page).first()],
  ] as const) {
    await page.goto(`${board}?view=${from}`)
    await page.waitForLoadState('networkidle')
    await page.route('**/_serverFn/**', (route) => route.abort())
    await view(page, to).click()
    await expect(failed).toBeVisible({ timeout: 15_000 })
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await page.goBack()
    await expect(back).toBeVisible()
    await view(page, to).click()
    await expect(there).toBeVisible()
  }
})

const many = (name: string) =>
  Array.from({ length: 60 }, (_, index) => `${name} ${index + 11}`)

test('Next waits for the new tab, and typing does not scroll', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Many Pages')
  const board = await createBoard(page, 'Cook', {
    Applied: many('Ann'),
    Interview: many('Ben'),
  })
  await page.goto(`${board}?view=table`)
  await page.waitForLoadState('networkidle')
  const release = await holdReload(page)
  const next = page.getByRole('button', { name: 'Next' })
  await expect(page.getByText('1–50 of 120')).toBeVisible()
  await tab(page, 'Applied').click()
  await expect(chosen(page)).toContainText('Applied')
  await next.focus()
  await page.keyboard.press('Enter')
  await next.click({ force: true })
  await expect(next).toHaveAttribute('aria-disabled', 'true')
  await expect(next).toBeFocused()
  await expect(page.getByText('1–50 of 120')).toBeVisible()
  expect(new URL(page.url()).searchParams.has('page')).toBe(false)
  release()
  await expect(page.getByText('1–50 of 60')).toBeVisible()
  await expect(next).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByText('51–60 of 60')).toBeVisible()
  expect(new URL(page.url()).searchParams.get('page')).toBe('2')
  await page.unroute('**/_serverFn/**')

  await page.setViewportSize({ width: 375, height: 700 })
  for (const table of [`${board}?view=table`, '/dashboard/candidates']) {
    await page.goto(table)
    await page.waitForLoadState('networkidle')
    await search(page).evaluate((field) =>
      window.scrollBy(0, field.getBoundingClientRect().top - 30),
    )
    const scrolled = await page.evaluate(() => window.scrollY)
    expect(scrolled).toBeGreaterThan(50)
    await search(page).pressSequentially('ann')
    await expect(names(page).filter({ hasText: 'Ben' })).toHaveCount(0)
    await page.waitForLoadState('networkidle')
    expect(await page.evaluate(() => window.scrollY)).toBe(scrolled)
  }
})

test('ticking people moves no row, and lasts through a reload', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signUpWithCompany(page, 'Olga Owner', 'Steady Rows')
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two', 'Cas Three', 'Dee Four'],
  })
  const box = (name: string) => page.getByLabel(`Select ${name}`)
  const bar = page.getByRole('group', { name: 'Selected candidates' })
  const press = (name: string) => bar.getByRole('button', { name })
  const place = (name: string) => box(name).boundingBox()
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 700 })
    await page.goto(`${board}?view=table`)
    await page.waitForLoadState('networkidle')
    await expect(bar).toContainText('Nobody selected')
    for (const name of ['Move to…', 'Reject…']) {
      await expect(press(name)).toBeDisabled()
      await press(name).press('Enter')
    }
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const axe = async () =>
      (
        await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
          .analyze()
      ).violations
    expect(await axe()).toEqual([])
    // The last row, below the fold on a phone.
    await box('Ann One').scrollIntoViewIfNeeded()
    const ann = (await place('Ann One'))!
    const ben = (await place('Ben Two'))!
    for (const { x, y } of [ann, ben]) await page.mouse.click(x + 8, y + 8)
    await expect(box('Ann One')).toBeChecked()
    await expect(box('Ben Two')).toBeChecked()
    await expect(bar).toContainText('2 candidates selected')
    expect(await place('Ann One')).toEqual(ann)
    expect(await axe()).toEqual([])
    await box('Ann One').uncheck()
    await box('Ben Two').uncheck()
    await expect(bar).toContainText('Nobody selected')
    expect(await place('Ann One')).toEqual(ann)
  }

  await box('Ann One').check()
  let release = await holdReload(page)
  await press('Move to…').focus()
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: 'Offer' }).press('Enter')
  await expect(press('Reject…')).toBeDisabled()
  await expect(press('Move to…')).toBeFocused()
  await box('Ben Two').check()
  release()
  await expect(page.getByText('1 candidate moved to Offer')).toBeVisible()
  await expect(bar).toContainText('1 candidate selected')
  await expect(box('Ben Two')).toBeChecked()
  await expect(box('Ann One')).not.toBeChecked()
  await page.unroute('**/_serverFn/**')

  release = await holdReload(page)
  await press('Reject…').click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Reject', exact: true })
    .click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await box('Cas Three').check()
  release()
  await expect(page.getByText('1 candidate rejected')).toBeVisible()
  await expect(box('Ben Two')).toHaveCount(0)
  await expect(box('Cas Three')).toBeChecked()
  await expect(bar).toContainText('1 candidate selected')
})

test('moves nobody when the ticked person has left', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Gone People')
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two'],
  })
  await page.goto(`${board}?view=table`)
  await page.waitForLoadState('networkidle')
  await page.getByLabel('Select Ann One').check()
  const move = page.getByRole('button', { name: 'Move to…' })
  await move.click()
  const offer = page.getByRole('menuitem', { name: 'Offer' })
  await expect(offer).toBeVisible()
  await setStatus(board, 'Ann One', 'rejected')
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
  await expect(page.getByText('Nobody selected')).toBeVisible()
  await page.waitForLoadState('networkidle')
  let posts = 0
  page.on('request', (request) => {
    if (request.method() === 'POST') posts++
  })
  await offer.click()
  await expect(page.getByRole('menu')).toHaveCount(0)
  await page.waitForLoadState('networkidle')
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
  expect(posts).toBe(0)
  await expect(tab(page, 'Offer')).toHaveText('Offer 0')

  await page.getByLabel('Select Ben Two').check()
  await move.click()
  await offer.click()
  await expect(page.getByText('1 candidate moved to Offer')).toBeVisible()
  await expect(tab(page, 'Offer')).toHaveText('Offer 1')
})

test('the menu for several people fits a phone', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 375, height: 700 })
  await signUpWithCompany(page, 'Olga Owner', 'Wide Menus')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  let before = 'Offer'
  for (const long of [
    'A long talk with everyone who works in the kitchen at night.',
    'Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauverein'.slice(
      0,
      60,
    ),
  ]) {
    await queryDatabase(
      'open',
      'update stage set name = $2 where job_id = $1 and name = $3',
      [board.split('/')[3]!, long, before],
    )
    before = long
    await page.goto(`${board}?view=table`)
    await page.waitForLoadState('networkidle')
    await page.getByLabel('Select Ann One').check()
    await page.getByRole('button', { name: 'Move to…' }).click()
    const option = page.getByRole('menuitem', { name: long })
    await expect(option).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('menu')).toBeInViewport({ ratio: 1 })
    expect(await option.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(
      true,
    )
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true)
  }
})

test('the chosen tab is in view on a phone, and the page does not jump', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 900 })
  await signUpWithCompany(page, 'Olga Owner', 'Far Tabs')
  const board = await createTeam(page)
  const seen = async (name: string) => {
    await expect(chosen(page)).toContainText(name)
    // Not 1, as widths have fractions of a pixel.
    await expect(chosen(page)).toBeInViewport({ ratio: 0.99 })
  }
  await page.goto(`${board}?view=table&tab=withdrawn`)
  await seen('Withdrawn')
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
  await view(page, 'Board').click()
  await expect(page.getByRole('region', { name: 'Interview' })).toBeVisible()
  await view(page, 'Table').click()
  await seen('Withdrawn')
  await names(page).click()
  await expect(
    page.getByRole('button', { name: 'Undo withdrawal' }),
  ).toBeVisible()
  await page.goBack()
  await seen('Withdrawn')
  await tab(page, 'In process').click()
  await seen('In process')
  await page.goBack()
  await seen('Withdrawn')
})

test('the chosen tab of a job is in view on a phone, and the page stays', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Hidden Tabs')
  const board = await createBoard(page, 'Cook', {})
  const row = page.getByRole('navigation', { name: 'Job sections' })
  const current = row.locator('[aria-current=page]')
  const seen = async (name: string) => {
    await expect(current).toHaveText(name)
    await expect
      .poll(() =>
        current.evaluate((link) => {
          const { left, right } = link.getBoundingClientRect()
          const edges = link.parentElement!.getBoundingClientRect()
          // Widths have fractions of a pixel.
          return left >= edges.left - 1 && right <= edges.right + 1
        }),
      )
      .toBe(true)
    expect(
      await page.evaluate(() => [
        window.scrollX,
        document.documentElement.scrollWidth <= window.innerWidth,
      ]),
    ).toEqual([0, true])
  }
  const labels = [
    'Applicants',
    'Details',
    'Stages',
    'Application form',
    'Page sections',
  ]

  await page.setViewportSize({ width: 375, height: 667 })
  // The fonts arrive when the tabs are there, and make them wider.
  const fonts = Promise.withResolvers<void>()
  await page.route('**/*.woff2', async (route) => {
    await fonts.promise
    await route.continue()
  })
  await page.goto(board.replace(/applicants$/, 'form'), { waitUntil: 'commit' })
  await seen('Application form')
  fonts.resolve()
  await page.evaluate(() => document.fonts.ready)
  await seen('Application form')
  expect(await page.evaluate(() => window.scrollY)).toBe(0)

  await page.goto(board)
  for (const name of labels) {
    await row.getByRole('link', { name, exact: true }).click()
    await seen(name)
  }
  for (const name of labels.slice(0, -1).reverse()) {
    await page.goBack()
    await seen(name)
  }
  await page.goForward()
  await seen('Details')

  await page.setViewportSize({ width: 1280, height: 720 })
  for (const name of labels) {
    await row.getByRole('link', { name, exact: true }).click()
    await seen(name)
    expect(await row.evaluate((element) => element.scrollLeft)).toBe(0)
  }
})

test('fits a phone, and has no accessibility problems axe can find', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signUpWithCompany(page, 'Olga Owner', 'Narrow Tabs')
  const board = await createTeam(page)
  const long = 'Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbau'
  await queryDatabase(
    'open',
    `update stage set name = $2 where job_id = $1 and name = 'Screening'`,
    [board.split('/')[3]!, long],
  )
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 700 })
    await page.goto(`${board}?view=table`)
    for (const name of ['In process', long, 'Rejected']) {
      await tab(page, name).click()
      await expect(chosen(page)).toContainText(name)
      await page.waitForLoadState('networkidle')
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true)
      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
      expect(violations).toEqual([])
    }
  }
  // With the keyboard, a name that is longer than the row shows its start.
  await tab(page, 'Applied').focus()
  await page.keyboard.press('Tab')
  await expect(tab(page, long)).toBeFocused()
  const start = await tab(page, long).evaluate(
    (link) =>
      link.getBoundingClientRect().left -
      link.parentElement!.getBoundingClientRect().left,
  )
  expect(Math.abs(start)).toBeLessThan(1)
})
