import type { Browser, Page } from '@playwright/test'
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

/** Sets when someone applied, also on their timeline, or was added. Returns the
 * addresses of their pages. */
async function applyAt(
  board: string,
  name: string,
  at: string,
  origin = 'applied',
) {
  const [row] = await queryDatabase<{ id: string; candidate_id: string }>(
    'open',
    `with person as (
       update application set applied_at = $3::timestamptz from candidate c
       where c.id = candidate_id and job_id = $1 and c.full_name = $2
       returning application.id, application.organization_id, candidate_id
     ), entry as (
       insert into activity (organization_id, application_id, type, created_at, data)
       select organization_id, id, 'applied', $3::timestamptz,
         jsonb_build_object('origin', $4::text, 'source', 'Added by the team')
       from person
     )
     select id, candidate_id from person`,
    [board.split('/')[3]!, name, at, origin],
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

/** Compares the server's page, before its scripts run, with the loaded one.
 * Returns where something in it has another place or height. */
async function whatGrows(
  page: Page,
  browser: Browser,
  baseURL: string | undefined,
  parts: [path: string, selector: string][],
) {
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
  for (const [path, selector] of parts) {
    await page.goto(path)
    await plain.goto(path)
    await page.waitForLoadState('networkidle')
    for (const width of widths) {
      const heights: string[] = []
      for (const one of [plain, page]) {
        await one.setViewportSize({ width, height: 800 })
        const all = await one.locator(selector).evaluateAll((found) =>
          found.map((e) => {
            const { top, height } = e.getBoundingClientRect()
            return `${Math.round((top + scrollY) * 10) / 10}+${height}`
          }),
        )
        expect(all, `${selector} on ${path}`).not.toEqual([])
        heights.push(all.join())
      }
      if (heights[0] !== heights[1])
        moved.push(`${path} ${width}: ${heights.join(' / ')}`)
    }
  }
  await context.close()
  return moved
}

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
    await applyAt(board, narrower, '2025-12-31T23:03Z', 'sourced'),
  ]
  expect(
    await whatGrows(page, browser, baseURL, [
      ...people.map((one): [string, string] => [
        one.application,
        'main h1, main h1 ~ div',
      ]),
      ...people.map((one): [string, string] => [one.candidate, 'main tr']),
      [board, 'main li'],
      [`${board}?view=table`, 'main tr'],
      ['/dashboard/candidates', 'main tr'],
    ]),
  ).toEqual([])
})

test('nothing moves when the browser fills in the times', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Timeline Heights')
  const board = await createBoard(page, 'Judge', { Applied: ['Ann One'] })
  const ann = await applyAt(board, 'Ann One', '2025-12-22T23:03Z', 'sourced')
  // Their day is the same, wider and narrower than the one in UTC. Browsers say
  // "Sept".
  const times = [
    '2025-12-27T18:20Z',
    '2025-12-09T23:03Z',
    '2025-12-31T23:03Z',
    '2025-09-30T12:00Z',
  ]
  const id = ann.application.split('/')[3]!
  await queryDatabase(
    'open',
    `with moment as (
       select application.organization_id, application.id, at::timestamptz as at
       from application, unnest(string_to_array($2, ',')) as at where application.id = $1
     ), talks as (
       insert into interview (organization_id, application_id, starts_at,
         duration_minutes, time_zone, status)
       select organization_id, id, at, 30, 'UTC', status
       from moment, unnest(array['scheduled', 'completed', 'canceled']) as status
     ), mails as (
       insert into email_message (organization_id, application_id, direction,
         to_candidate, "to", status, from_address, subject, body, created_at)
       select organization_id, id, direction, direction = 'out', '', 'sent',
         'ann@example.com', 'Our talk', 'Hello', at
       from moment, unnest(array['in', 'out']) as direction
     ), notes as (
       insert into note (organization_id, application_id, body, is_private,
         created_at)
       select organization_id, id, 'Fair', false, at from moment
     )
     insert into activity (organization_id, application_id, type, data,
       created_at)
     select organization_id, id, 'interview_' || what,
       jsonb_build_object('startsAt', at), at
     from moment,
       unnest(array['scheduled', 'changed', 'completed', 'canceled']) as what`,
    [id, times.join()],
  )
  expect(
    await whatGrows(page, browser, baseURL, [
      [ann.application, '#timeline ol > li'],
      [ann.application, '#interviews li'],
      [`${ann.application}?tab=emails`, '#timeline li:visible'],
    ]),
  ).toEqual([])

  const errors = watchErrors(page)
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto(ann.application)
  await expect(
    page.getByText('interview of 27 Dec 2025, 23:50 as completed'),
  ).toBeVisible()
  await expect(
    page.getByText('interview for 30 Sept 2025, 17:30'),
  ).toBeVisible()
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375)
  await page.getByRole('tab', { name: 'Notes' }).click()
  await expect(
    page.getByRole('tabpanel').getByText('27 Dec 2025, 23:50'),
  ).toBeVisible()
  expect(errors).toEqual([])
})

test('the tables say "Yesterday" when midnight passes while they load', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Midnight Tables')
  const board = await createBoard(page, 'Judge', { Applied: ['Ann One'] })
  const utc = await newVisitor(browser, baseURL, 'UTC')
  await utc.context().addCookies(await page.context().cookies())
  const day = 86_400_000
  const now = Date.now()
  await applyAt(board, 'Ann One', new Date(now).toISOString())
  // For both viewers, this is on the day after.
  const midnight = Math.floor(now / day + 1) * day
  for (const [viewer, clock] of [
    [utc, midnight + 5000],
    [page, now + day],
  ] as const) {
    const errors = watchErrors(viewer)
    await viewer.clock.setFixedTime(clock)
    for (const table of [`${board}?view=table`, '/dashboard/candidates']) {
      await viewer.goto(table)
      await expect(row(viewer, 'Ann One')).toContainText('Yesterday')
    }
    expect(errors).toEqual([])
  }
})

test('the audit log names the time zone as Home does', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Audit Zones')
  const viewer = await newVisitor(browser, baseURL, 'America/New_York')
  await viewer.context().addCookies(await page.context().cookies())
  // The note is there only when the log has something.
  await queryDatabase(
    'open',
    `insert into audit_log (organization_id, type)
     select id, 'sign_in_failed' from organization where name = $1`,
    ['Audit Zones'],
  )
  await viewer.goto('/settings/audit')
  await expect(
    viewer.getByText('Times are in your time zone (America/New York).'),
  ).toBeVisible()
})
