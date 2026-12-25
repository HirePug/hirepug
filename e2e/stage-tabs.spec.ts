import AxeBuilder from '@axe-core/playwright'
import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import {
  createBoard,
  expect,
  queryDatabase,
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

const setStatus = (board: string, name: string, status: string) =>
  queryDatabase(
    'open',
    `update application set status = $3 from candidate
     where candidate.id = candidate_id and job_id = $1 and full_name = $2`,
    [board.split('/')[3]!, name, status],
  )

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
    await expect(page.getByRole('checkbox')).toHaveCount(
      left || people.length === 0 ? 0 : people.length + 1,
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
  await page.getByLabel('Select Ann One').check()
  await page.getByLabel('Select Ben Two').check()
  await page.getByRole('button', { name: 'Reject…' }).click()
  await page.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(tab(page, 'Rejected')).toHaveText('Rejected 3')
  await expect(tab(page, 'In process')).toHaveText('In process 1')
})

test('keeps the rows and the focus while a slow tab loads', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Slow Tabs')
  const board = await createTeam(page)
  await page.goto(`${board}?view=table`)
  await page.waitForLoadState('networkidle')
  // Longer than it takes for "Loading…" to replace a page.
  await page.route('**/_serverFn/**', async (route) => {
    await new Promise((done) => setTimeout(done, 2000))
    await route.continue()
  })
  await tab(page, 'Applied').focus()
  await page.keyboard.press('Enter')
  // Marked at once.
  await expect(chosen(page)).toHaveText('Applied 2')
  await page.waitForTimeout(1500)
  await expect(names(page)).toHaveCount(3)
  await expect(names(page)).toHaveCount(2)
  await expect(chosen(page)).toHaveText('Applied 2')
  await expect(tab(page, 'Applied')).toBeFocused()
  await page.unrouteAll({ behavior: 'ignoreErrors' })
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
})
