import type { Browser, Page } from '@playwright/test'
import {
  addTeammate,
  composer,
  createBoard,
  expect,
  newVisitor,
  openTab,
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

const addInterview = (application: string, at: string) =>
  queryDatabase(
    'open',
    `insert into interview (organization_id, application_id, starts_at,
       duration_minutes, time_zone, status)
     select organization_id, id, $2::timestamptz, 30, 'UTC', 'scheduled'
     from application where id = $1`,
    [application.split('/')[3]!, at],
  )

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

/** Shows pages as the server sends them, before their scripts run. */
async function withoutScripts(
  page: Page,
  browser: Browser,
  baseURL: string | undefined,
) {
  const context = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
    storageState: await page.context().storageState(),
  })
  return context.newPage()
}

/** Compares the server's page, before its scripts run, with the loaded one.
 * Returns where something in it has another place or height, or a column another
 * width. */
async function whatGrows(
  page: Page,
  browser: Browser,
  baseURL: string | undefined,
  parts: [path: string, selector: string][],
) {
  const plain = await withoutScripts(page, browser, baseURL)
  const moved: string[] = []
  // At some of these, a longer day alone would give the header one more line.
  const widths = [780, 1280, 1366, 1440, 1600]
  for (let width = 340; width <= 460; width += 5) widths.push(width)
  for (const [path, selector] of parts) {
    // First, as the loaded page marks emails as read, and the next one to open
    // folds those away.
    await plain.goto(path)
    await page.goto(path, { waitUntil: 'networkidle' })
    for (const width of widths) {
      const heights: string[] = []
      for (const one of [plain, page]) {
        await one.setViewportSize({ width, height: 800 })
        const all = await one.locator(selector).evaluateAll((found) =>
          found.map((e) => {
            const box = e.getBoundingClientRect()
            const column = e.tagName === 'TH' ? ` ${box.left}+${box.width}` : ''
            return `${Math.round((box.top + scrollY) * 10) / 10}+${box.height}${column}`
          }),
        )
        expect(all, `${selector} on ${path}`).not.toEqual([])
        heights.push(all.join())
      }
      if (heights[0] !== heights[1])
        moved.push(`${path} ${width}: ${heights.join(' / ')}`)
    }
  }
  await plain.context().close()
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
    page.getByText('completed the interview of 27 Dec 2025, 23:50'),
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

test('an entry says who completed an interview', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Completed Talks')
  const board = await createBoard(page, 'Judge', { Applied: ['Ann One'] })
  const ann = await applyAt(board, 'Ann One', '2025-12-22T23:03Z')
  await addInterview(ann.application, '2027-01-10T21:30Z')
  const errors = watchErrors(page)
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto(ann.application)
  await page.getByRole('button', { name: 'Mark completed' }).click()
  const entry = page
    .getByRole('tabpanel', { name: 'Activity' })
    .getByText('Olga Owner completed the interview of 11 Jan 2027, 03:00')
  await expect(entry).toBeVisible()
  await expect(page.getByText('as completed')).toHaveCount(0)
  // Either the word before "of" or the time after it is on the same line.
  const alone = await entry.evaluate((element) => {
    const text = [...element.childNodes].find((node) =>
      node.textContent?.includes(' interview of '),
    )!
    const middleOf = (word: string) => {
      const start = text.textContent!.indexOf(word)
      const range = document.createRange()
      range.setStart(text, start)
      range.setEnd(text, start + word.length)
      const { top, height } = range.getBoundingClientRect()
      return top + height / 2
    }
    const time = element.querySelector('time')!.getBoundingClientRect()
    const of = middleOf('of')
    return (
      Math.abs(of - middleOf('interview')) > 5 &&
      Math.abs(of - time.top - time.height / 2) > 5
    )
  })
  expect(alone).toBe(false)
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375)
  expect(errors).toEqual([])
})

test('nothing moves when the browser fills in a long time zone', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Long Zones')
  const board = await createBoard(page, 'Judge', { Applied: ['Ann One'] })
  const ann = await applyAt(board, 'Ann One', '2025-12-22T23:03Z')
  await addInterview(ann.application, '2027-01-10T21:30Z')
  for (const zone of [
    'America/Santo_Domingo',
    'America/North_Dakota/New_Salem',
  ]) {
    const viewer = await newVisitor(browser, baseURL, zone)
    await viewer.context().addCookies(await page.context().cookies())
    const errors = watchErrors(viewer)
    expect(
      await whatGrows(viewer, browser, baseURL, [
        [ann.application, '#interviews p:has(+ ul), #interviews li'],
      ]),
    ).toEqual([])
    const note = viewer.locator('#interviews p:has(+ ul)')
    await expect(note).toContainText(`(${zone.replaceAll('_', ' ')}).`)
    for (const width of [768, 1024, 1600]) {
      await viewer.setViewportSize({ width, height: 800 })
      expect((await note.boundingBox())!.height, `at ${width}`).toBe(20)
    }
    expect(errors).toEqual([])
    await viewer.context().close()
  }
})

test('the form for an email stays in its place on a server without email', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'No Mail Server')
  const board = await createBoard(page, 'Judge', { Applied: ['Ann One'] })
  const ann = await applyAt(board, 'Ann One', '2025-12-22T23:03Z')
  const path = `${ann.application}?tab=emails`
  const errors = watchErrors(page)
  const plain = await withoutScripts(page, browser, baseURL)
  await plain.goto(path)
  await expect(composer(plain)).toContainText(
    'Email is not set up on this server. Messages only appear in its log.',
  )
  // The server fills in its templates, but a choice would be lost.
  await expect(composer(plain).getByLabel('Template')).toBeDisabled()
  await plain.context().close()
  expect(
    await whatGrows(page, browser, baseURL, [
      [path, 'form[aria-label="New email"], [name=sendAs]'],
    ]),
  ).toEqual([])
  expect(errors).toEqual([])
})

test('an application opens when nobody knows whether email is set up', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Unknown Mail Server')
  await createBoard(page, 'Judge', { Applied: ['Ann One', 'Ben Two'] })
  let asked = 0
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    if (!(await response.text()).includes('"templates"'))
      return route.fulfill({ response })
    asked++
    // The first one fails. Those after it get no answer at all.
    if (asked === 1) await route.abort()
  })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  await expect.poll(() => asked).toBeGreaterThan(1)
  await page.getByRole('button', { name: 'Next candidate' }).click()
  await expect(page.getByRole('heading', { name: 'Ben Two' })).toBeVisible()
  await openTab(page, 'Emails')
  await expect(page.getByText('Email is not set up')).toHaveCount(0)
  await composer(page).getByLabel('Subject').fill('Our talk')
  await composer(page).getByLabel('Message').fill('Hello Ben')
  await composer(page).getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Email queued')).toBeVisible()
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('an application opens when nobody answers whether email is set up', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Silent Mail Server')
  await createBoard(page, 'Judge', { Applied: ['Ann One'] })
  const errors = watchErrors(page)
  let answer = () => {}
  const answered = new Promise<void>((resolve) => (answer = resolve))
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    if ((await response.text()).includes('"templates"')) await answered
    await route.fulfill({ response })
  })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible({
    timeout: 5000,
  })
  await openTab(page, 'Emails')
  await expect(page.getByText('Email is not set up')).toHaveCount(0)
  const subject = composer(page).getByLabel('Subject')
  await subject.fill('Our talk')
  await composer(page).getByLabel('Message').fill('Hello Ann')
  await composer(page).getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Email queued')).toBeVisible()
  // Late, and nothing that someone writes is lost.
  await subject.fill('One more thing')
  answer()
  await expect(composer(page)).toContainText('Email is not set up')
  await expect(subject).toHaveValue('One more thing')
  expect(errors).toEqual([])
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

/** Entries for the audit log of a company, one for each of these ages. */
const addAuditEntries = (company: string, ages: string[]) =>
  queryDatabase(
    'open',
    `insert into audit_log (organization_id, type, created_at)
     select id, 'sign_in_failed', now() - age::interval
     from organization, unnest(string_to_array($2, ',')) as age
     where name = $1`,
    [company, ages.join()],
  )
const minutes = (count: number) =>
  Array.from({ length: count }, (_, index) => `${index + 1} minutes`)

test('the rows of the audit log keep their size when the browser fills in the times', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Audit Heights')
  await addAuditEntries('Audit Heights', [
    '1 minute',
    '1 day',
    '45 days',
    '400 days',
    '1500 days',
  ])
  const errors = watchErrors(page)
  expect(
    await whatGrows(page, browser, baseURL, [
      ['/settings/audit', 'main tr, main th'],
    ]),
  ).toEqual([])
  await expect(row(page, '1500 days ago')).toBeVisible()
  expect(errors).toEqual([])
})

test('the last "Show older" of the audit log hands the focus to the first new entry', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Audit Focus')
  await addAuditEntries('Audit Focus', minutes(70))
  const errors = watchErrors(page)
  const rows = page.getByRole('row')
  const older = page.getByRole('button', { name: 'Show older' })
  await page.goto('/settings/audit', { waitUntil: 'networkidle' })
  // The first row has the names of the columns.
  await expect(rows).toHaveCount(51)
  await older.focus()
  const place = (await rows.nth(50).boundingBox())!.y
  await page.keyboard.press('Enter')
  await expect(older).toHaveCount(0)
  await expect(rows.nth(51)).toBeFocused()
  await expect(rows.nth(51)).toBeInViewport({ ratio: 0.5 })
  await expect(rows.nth(51)).toHaveCSS('outline-style', 'solid')
  expect((await rows.nth(50).boundingBox())!.y).toBe(place)
  // The keyboard goes on from there, not from the top of the page.
  await page.keyboard.press('Shift+Tab')
  await expect(page.getByLabel('Person')).toBeFocused()

  await addAuditEntries('Audit Focus', minutes(50))
  await page.reload({ waitUntil: 'networkidle' })
  await older.focus()
  await page.keyboard.press('Enter')
  await expect(rows).toHaveCount(101)
  await expect(older).toBeFocused()

  let answer = () => {}
  const answered = new Promise<void>((resolve) => (answer = resolve))
  await page.route('**/_serverFn/**', async (route) => {
    const response = await route.fetch()
    if ((await response.text()).includes('"people"')) await answered
    await route.fulfill({ response })
  })
  await page.keyboard.press('Enter')
  await page.getByLabel('Person').focus()
  answer()
  await expect(older).toHaveCount(0)
  await expect(page.getByLabel('Person')).toBeFocused()
  expect(errors).toEqual([])
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('the audit log names the time zone as Home does', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Audit Zones')
  // Enough for "Show older", beside the note.
  await queryDatabase(
    'open',
    `insert into audit_log (organization_id, type)
     select id, 'sign_in_failed' from organization, generate_series(1, 60)
     where name = $1`,
    ['Audit Zones'],
  )
  const plain = await withoutScripts(page, browser, baseURL)
  await plain.goto('/settings/audit')
  /** The size of the note, and its place beside the button. */
  const measure = async (one: Page) => {
    const note = await one
      .locator('p')
      .filter({ hasText: 'Times are in your time zone' })
      .boundingBox()
    const button = await one
      .getByRole('button', { name: 'Show older' })
      .boundingBox()
    return {
      height: note!.height,
      x: note!.x,
      below: Math.round((note!.y - button!.y) * 10) / 10,
    }
  }
  for (const [zone, name] of [
    ['America/New_York', 'America/New York'],
    ['America/Argentina/Buenos_Aires', 'Buenos Aires'],
    ['America/North_Dakota/New_Salem', 'America/North Dakota/New Salem'],
  ] as const) {
    const viewer = await newVisitor(browser, baseURL, zone)
    await viewer.context().addCookies(await page.context().cookies())
    const errors = watchErrors(viewer)
    await viewer.goto('/settings/audit')
    const note = viewer.getByText('Times are in your time zone (')
    await expect(note).toContainText(`${name}).`)
    await expect(note).toHaveCSS('font-size', '14px')
    for (const width of [340, 375, 500, 1280]) {
      for (const one of [plain, viewer])
        await one.setViewportSize({ width, height: 800 })
      expect(await measure(viewer), `${zone} at ${width}`).toEqual(
        await measure(plain),
      )
    }
    expect(errors).toEqual([])
    await viewer.context().close()
  }
  await plain.context().close()
})
