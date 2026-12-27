import type { Page } from '@playwright/test'
import {
  addTeammate,
  createBoard,
  expect,
  newVisitor,
  queryDatabase,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

test.use({ timezoneId: 'Asia/Kolkata' })

/** Sets when someone applied, also on their timeline. Returns the addresses of
 * their pages. */
async function applyAt(board: string, name: string, at: string) {
  const [row] = await queryDatabase<{ id: string; candidate_id: string }>(
    'open',
    `with person as (
       update application set applied_at = $3::timestamptz from candidate c
       where c.id = candidate_id and job_id = $1 and c.full_name = $2
       returning application.id, application.organization_id, candidate_id
     ), entry as (
       insert into activity (organization_id, application_id, type, created_at)
       select organization_id, id, 'applied', $3::timestamptz from person
     )
     select id, candidate_id from person`,
    [board.split('/')[3]!, name, at],
  )
  return {
    application: `/dashboard/applications/${row!.id}`,
    candidate: `/dashboard/candidates/${row!.candidate_id}`,
  }
}

/** React reports a difference with the server's page here. */
function watchErrors(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  return errors
}

const header = (page: Page) => page.getByText(/^Applied \d/)
const card = (page: Page, name: string) =>
  page.getByRole('main').getByRole('listitem').filter({ hasText: name })
const row = (page: Page, name: string) =>
  page.getByRole('row').filter({ hasText: name })

test('everyone sees the day someone applied where they are', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Applied Days')
  const behind = await addTeammate(page, browser, 'Mia Mate', 'Pacific/Niue')
  const board = await createBoard(page, 'Judge', { Applied: ['Ann One'] })
  await shareJobs('Applied Days')
  const ann = await applyAt(board, 'Ann One', '2025-12-22T23:03Z')
  const utc = await newVisitor(browser, baseURL, 'UTC')
  await utc.context().addCookies(await page.context().cookies())

  for (const [viewer, day] of [
    [page, '23 Dec 2025'],
    [behind, '22 Dec 2025'],
    [utc, '22 Dec 2025'],
  ] as const) {
    const errors = watchErrors(viewer)
    const expectHeader = async () => {
      await expect(header(viewer)).toContainText(`Applied ${day}, `)
      await expect(viewer.locator('time').first()).toContainText(day)
    }
    const expectCard = () =>
      expect(
        card(viewer, 'Ann One').getByText(/^Added \d+d ago$/),
      ).toHaveAttribute('title', day)

    await viewer.goto(ann.application)
    await expectHeader()
    await viewer.reload()
    await expectHeader()

    await viewer.goto(ann.candidate)
    await expect(row(viewer, 'Judge')).toContainText(day)
    await viewer.reload()
    await expect(row(viewer, 'Judge')).toContainText(day)

    for (const table of [`${board}?view=table`, '/dashboard/candidates']) {
      await viewer.goto(table)
      await expect(row(viewer, 'Ann One')).toContainText(day)
      await viewer.reload()
      await expect(row(viewer, 'Ann One')).toContainText(day)
    }

    await viewer.goto(board)
    await expectCard()
    await viewer.reload()
    await expectCard()
    // Without a new load.
    await viewer.getByRole('link', { name: 'Ann One' }).click()
    await expectHeader()
    expect(errors).toEqual([])
  }
})

test('nothing moves when the browser fills in the day', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Applied Heights')
  // Their day is wider and narrower than the one in UTC.
  const wider = 'Bartholomew Featherstonehaugh'
  const narrower = 'Cassandra Montgomery'
  const board = await createBoard(page, 'Product Design Lead', {
    Applied: [wider, narrower],
  })
  // Leaves so little room that the width of the date can wrap the job's title.
  await queryDatabase(
    'open',
    `update stage set name = 'Kennenlerngespraech'
     where job_id = $1 and name = 'Applied'`,
    [board.split('/')[3]!],
  )
  const people = [
    await applyAt(board, wider, '2025-12-09T23:03Z'),
    await applyAt(board, narrower, '2025-12-31T23:03Z'),
  ]
  // The page from the server, before its scripts run.
  const context = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
    storageState: await page.context().storageState(),
  })
  const plain = await context.newPage()
  const moved: string[] = []
  // At some of these, a longer day alone would give the header one more line.
  const widths = [780, 1280]
  for (let width = 340; width <= 460; width += 5) widths.push(width)
  for (const [path, selector] of [
    ...people.map((one) => [one.application, 'main h1, main h1 ~ div']),
    ...people.map((one) => [one.candidate, 'main tr']),
    [board, 'main li'],
    [`${board}?view=table`, 'main tr'],
    ['/dashboard/candidates', 'main tr'],
  ] as [string, string][]) {
    await page.goto(path)
    await plain.goto(path)
    await page.waitForLoadState('networkidle')
    for (const width of widths) {
      const heights: string[] = []
      for (const one of [plain, page]) {
        await one.setViewportSize({ width, height: 800 })
        heights.push(
          (
            await one
              .locator(selector)
              .evaluateAll((all) =>
                all.map((e) => e.getBoundingClientRect().height),
              )
          ).join(),
        )
      }
      if (heights[0] !== heights[1])
        moved.push(`${path} ${width}: ${heights.join(' / ')}`)
    }
  }
  expect(moved).toEqual([])
  await context.close()
})
