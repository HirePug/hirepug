import { readFile } from 'node:fs/promises'
import type { Locator, Page } from '@playwright/test'
import {
  addCandidate,
  addTeammate,
  createBoard,
  createDraft,
  expect,
  holdScripts,
  personId,
  queryDatabase,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

/** Downloads an export from the open page. Returns its lines. */
async function download(page: Page, name: string) {
  // "Export 3 applications as CSV" while filtered.
  await page.getByRole('button', { name: /^Export .*CSV$/ }).click()
  const started = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: new RegExp(`^${name}`) }).click()
  const file = await started
  expect(file.suggestedFilename()).toMatch(/^\w+-\d{4}-\d\d-\d\d\.csv$/)
  const text = await readFile(await file.path(), 'utf8')
  expect(text.startsWith('\uFEFF')).toBe(true)
  return text.slice(1).trim().split('\r\n')
}

test('dates in September are the same on the server and in the browser', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Autumn Leaves')
  // React only reports a difference in the browser's console.
  const problems: string[] = []
  page.on('pageerror', (error) => problems.push(error.message))
  await page.goto(
    '/dashboard/reports?period=custom&from=2026-09-01&to=2026-09-30',
  )
  await expect(
    page.getByRole('img', { name: /^Applications per day/ }),
  ).toBeVisible()
  await expect(
    page.getByText('from 1 Sep to 30 Sep 2026').first(),
  ).toBeVisible()
  expect(problems).toEqual([])

  // The chart follows when the window gets narrower.
  await page.setViewportSize({ width: 400, height: 800 })
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(400)
})

test('reports and exports show what the filters choose', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Number Crunch')
  await createDraft(page, 'Counter', 'One, two')
  await addCandidate(page, '=HYPERLINK("http://evil.example")')
  await page.getByRole('link', { name: 'Counter' }).click()
  await addCandidate(page, 'Ada Adder')
  await page.getByRole('button', { name: 'Mark hired' }).click()
  await expect(page.getByText('Moved to Hired')).toBeVisible()
  await createDraft(page, 'Painter', 'Colours')
  await addCandidate(page, 'Pia Painter')

  // Exactly the rows of the chosen job.
  await page.getByRole('link', { name: 'Candidates' }).click()
  await page.getByLabel('Job', { exact: true }).selectOption('Counter')
  await expect(page.getByRole('row', { name: 'Pia Painter' })).toHaveCount(0)
  const people = await download(page, 'Candidates')
  expect(people).toHaveLength(3)
  expect(people.join()).not.toContain('Pia')
  expect(people.join()).toContain('"\'=HYPERLINK(""http://evil.example"")"')
  await page.getByLabel('Status').selectOption('Hired')
  await expect(page.getByRole('row')).toHaveCount(2)
  const hired = await download(page, 'Applications')
  expect(hired).toHaveLength(2)
  expect(hired[1]).toMatch(/^Ada Adder,.*,Counter,Hired,Hired,/)

  await page.getByRole('link', { name: 'Reports' }).click()
  const tile = (label: string) =>
    page.locator('dl > div').filter({ hasText: label })
  await expect(tile('Applications')).toContainText('3')
  await expect(tile('Hires')).toContainText('1')
  await expect(
    page.getByText(
      '3 applications in the last 30 days. All were added by your team. You hired 1. Nobody was rejected.',
      { exact: true },
    ),
  ).toBeVisible()
  await page.getByLabel('Job', { exact: true }).selectOption('Painter')
  await expect(
    page.getByText('1 application in the last 30 days.'),
  ).toBeVisible()
  await expect(tile('Applications')).toContainText('1')
  await expect(tile('Hires')).toContainText('0')
  const funnel = page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Candidates per stage' }),
  })
  await funnel.getByRole('button', { name: /between chart and table$/ }).click()
  await expect(
    funnel.getByRole('row', { name: 'Applied 1 100%' }),
  ).toBeVisible()

  // A period before anyone applied. The address keeps it.
  await page.getByLabel('Period', { exact: true }).selectOption('Custom')
  await page.getByLabel('From').fill('2020-01-01')
  await page.getByLabel('To', { exact: true }).fill('2020-03-01')
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(tile('Applications')).toContainText('0')
  await expect(
    page.getByText('No applications from 1 Jan to 1 Mar 2020.'),
  ).toBeVisible()
  await page.reload()
  await expect(page.getByText('from 1 Jan to 1 Mar 2020').first()).toBeVisible()
  // A day that has not come yet becomes today, also in the field.
  await page.getByLabel('To', { exact: true }).fill('2999-01-01')
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('To', { exact: true })).toHaveValue(
    new Date().toISOString().slice(0, 10),
  )

  // The same day in both fields, and then another one.
  const today = new Date().toISOString().slice(0, 10)
  const problems: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text())
  })
  const [from, to] = [
    page.getByLabel('From'),
    page.getByLabel('To', { exact: true }),
  ]
  for (const day of ['2026-03-01', '2026-03-02', '2999-01-01']) {
    await from.fill(day)
    await to.fill(day)
    await page.getByRole('button', { name: 'Apply' }).click()
    const shown = day === '2999-01-01' ? today : day
    // The fields are only replaced once the report of that day is there.
    const name = `${Number(shown.slice(8))} ${new Date(shown).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })}`
    await expect(
      page.getByText(`from ${name} to ${name} ${shown.slice(0, 4)}.`).first(),
    ).toBeVisible()
    await expect(from).toHaveValue(shown)
    await expect(to).toHaveValue(shown)
    await expect(page.locator('main input[type=date]')).toHaveCount(2)
  }
  expect(problems).toEqual([])
  await expect(
    page.getByText('How far the applications in this period have got.'),
  ).toBeVisible()
  await expect(
    page.getByText('For applications in this period that have left the stage.'),
  ).toBeVisible()

  // Members see reports, but cannot take the data out.
  const member = await addTeammate(page, browser, 'Mia Member')
  await shareJobs('Number Crunch')
  await member.getByRole('link', { name: 'Reports' }).click()
  await expect(member.getByText('Average time to hire')).toBeVisible()
  await member.getByRole('link', { name: 'Candidates' }).click()
  await expect(member.getByRole('row', { name: 'Pia Painter' })).toBeVisible()
  await expect(member.getByRole('button', { name: 'Export CSV' })).toHaveCount(
    0,
  )
  const mia = await personId(member)
  for (const kind of ['candidates', 'applications']) {
    const refused = await member.request.get(
      `/api/export/${kind}?person=${mia}`,
      {
        headers: { 'sec-fetch-site': 'same-origin' },
      },
    )
    expect(refused.status()).toBe(403)
    expect(await refused.text()).toBe('Only owners and admins can do this.')
  }
  const olga = await personId(page)
  // A wrong filter must not export everyone.
  for (const filter of ['job=all', 'status=Hired', `q=${'x'.repeat(201)}`]) {
    const wrong = await page.request.get(
      `/api/export/applications?person=${olga}&${filter}`,
      {
        headers: { 'sec-fetch-site': 'same-origin' },
      },
    )
    expect(wrong.status(), filter).toBe(400)
  }
})

test('the text on reports follows hires and rejections', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Second Thoughts')
  await createDraft(page, 'Baker', 'Bread')
  await addCandidate(page, 'Rosa Rye')
  const candidate = page.url()
  const says = async (outcome: string) => {
    await page.getByRole('link', { name: 'Reports' }).click()
    await expect(
      page.getByText(`1 application in the last 30 days. ${outcome}`, {
        exact: true,
      }),
    ).toBeVisible()
  }
  const nothing = 'Nobody was hired or rejected.'
  await says(nothing)

  await page.goto(candidate)
  await page.getByRole('button', { name: 'Mark hired' }).click()
  await expect(page.getByText('Moved to Hired')).toBeVisible()
  await says('You hired 1. Nobody was rejected.')
  await page.goto(candidate)
  await page.getByRole('combobox', { name: 'Stage' }).click()
  await page.getByRole('option', { name: 'Applied' }).click()
  await expect(page.getByText('Moved to Applied')).toBeVisible()
  await says(nothing)

  await page.goto(candidate)
  await page.getByRole('button', { name: 'Reject…' }).click()
  await page.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(page.getByText(/^Owner rejected Rosa Rye/)).toBeVisible()
  await says('Nobody was hired. You rejected 1.')
  await page.goto(candidate)
  await page.getByRole('button', { name: 'Re-qualify' }).click()
  await expect(page.getByRole('button', { name: 'Mark hired' })).toBeVisible()
  await says(nothing)

  // A long text wraps beside the menus on a desktop, and on a phone.
  const text = page.getByText(nothing)
  await text.evaluate((element) => {
    element.textContent =
      '1,200 applications in the last 30 days. More than half came from the widget on your website. You hired 1,200. You rejected 1,200.'
  })
  await page.setViewportSize({ width: 1280, height: 800 })
  const box = async (name: string) =>
    (await page.getByLabel(name, { exact: true }).boundingBox())!
  const title = (await page
    .getByRole('heading', { name: 'Reports', exact: true })
    .boundingBox())!
  for (const menu of [await box('Period'), await box('Job')]) {
    expect(menu.x).toBeGreaterThan(title.x + title.width)
    expect(menu.y).toBeLessThan(title.y + title.height)
  }
  await page.setViewportSize({ width: 400, height: 800 })
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(400)
})

test('job views stand beside how many people applied', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Shop Fronts')
  await createBoard(page, 'Florist', { Applied: ['Fay', 'Finn', 'Flo'] })
  await createBoard(page, 'Butcher', { Applied: ['Ben', 'Bo'] })
  await createBoard(page, 'Courier', { Applied: ['Cas', 'Cleo', 'Cy'] })
  await createBoard(page, 'Diver', {})
  const change = (text: string) => queryDatabase('open', text, ['Shop Fronts'])
  const company = '(select id from organization where name = $1)'
  // Bo was added by the team.
  await change(
    `update application set origin = 'applied' from candidate
     where candidate.id = candidate_id and full_name <> 'Bo'
       and application.organization_id = ${company}`,
  )
  await change(
    `insert into job_view_daily (organization_id, job_id, day, count)
     select organization_id, id, (now() at time zone 'UTC')::date,
       case title when 'Florist' then 2 when 'Butcher' then 40 else 1240 end
     from job where organization_id = ${company}`,
  )
  await page.goto('/dashboard/reports')
  await page.waitForLoadState('networkidle')
  const section = page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Job views' }),
  })
  await expect(section.getByRole('listitem')).toHaveText([
    /^Courier1,2403 applied, < 1% of views$/,
    /^Diver1,2400 applied, 0% of views$/,
    /^Butcher401 applied, 3% of views$/,
    /^Florist23 applied$/,
  ])
  await section
    .getByRole('button', { name: /between chart and table$/ })
    .click()
  await expect(section.getByRole('row')).toHaveText([
    'JobViewsAppliedRate',
    'Courier1,2403< 1%',
    'Diver1,24000%',
    'Butcher4013%',
    'Florist23–',
  ])

  await page.setViewportSize({ width: 375, height: 800 })
  const gaps = await section.getByRole('row').evaluateAll((rows) =>
    rows.slice(1).map((row) => {
      const [applied, rate] = [...row.children].slice(2).map((cell) => {
        const text = document.createRange()
        text.selectNodeContents(cell)
        return text.getBoundingClientRect()
      })
      return rate!.left - applied!.right
    }),
  )
  expect(gaps).toHaveLength(4)
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(20)
  const lines = await section
    .getByRole('cell', { name: '< 1%' })
    .evaluate((cell) => {
      const text = document.createRange()
      text.selectNodeContents(cell)
      return text.getClientRects().length
    })
  expect(lines).toBe(1)
  const cut = await section
    .getByRole('columnheader')
    .evaluateAll((all) =>
      all
        .filter((cell) => cell.scrollWidth > cell.clientWidth)
        .map((cell) => cell.textContent),
    )
  expect(cut).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  )
})

test('job views show ten jobs, and all of them when asked', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Busy Windows')
  // Twelve jobs were viewed two months ago, ten of them also three weeks ago,
  // and nine also today. Job 7 and job 8 have as many views.
  await queryDatabase(
    'open',
    `with added as (
       insert into job (organization_id, title, slug, status, published_at,
         workplace_type, employment_type, salary_currency, salary_period)
       select id, 'Job ' || n, 'job-' || n, 'open', now(), 'remote',
         'full_time', 'USD', 'year'
       from organization, generate_series(1, 12) n where name = $1
       returning id, organization_id, substr(title, 5)::int as n
     ), staged as (
       insert into stage (organization_id, job_id, name, position, kind)
       select organization_id, id, 'Applied', 0, 'applied' from added
     )
     insert into job_view_daily (organization_id, job_id, day, count)
     select organization_id, id, (now() at time zone 'UTC')::date - ago,
       case n when 7 then 8 else n end * 10
     from added, (values (60, 1), (20, 3), (0, 4)) as days (ago, first)
     where n >= first`,
    ['Busy Windows'],
  )
  const names = (...numbers: number[]) => numbers.map((n) => `Job ${n}`)
  const ten = names(12, 11, 10, 9, 7, 8, 6, 5, 4, 3)
  const twelve = [...ten, ...names(2, 1)]
  const section = page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Job views' }),
  })
  const bars = section.getByRole('listitem')
  const all = section.getByRole('button', { name: 'Show all 12 jobs' })
  const less = section.getByRole('button', { name: 'Show less' })
  const either = section.getByRole('button', { name: /^Show / })
  const swap = section.getByRole('button', { name: /between chart and table$/ })
  const expectBars = async (jobs: string[]) => {
    await expect(bars.locator('span:first-child')).toHaveText(jobs)
    await expect(section.getByRole('row')).toHaveCount(0)
  }
  const expectRows = async (jobs: string[]) => {
    await expect(section.getByRole('rowheader')).toHaveText(jobs)
    await expect(section.getByRole('row')).toHaveCount(jobs.length + 1)
    await expect(bars).toHaveCount(0)
  }
  const expectNoSideways = async () =>
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(page.viewportSize()!.width)

  const release = await holdScripts(page)
  await page.goto('/dashboard/reports?period=90d', { waitUntil: 'commit' })
  await expect(all).toBeDisabled()
  await release()
  await all.click()
  await expectBars(twelve)
  await less.click()
  await expectBars(ten)
  // The other sections have no such button.
  await expect(page.getByRole('button', { name: /^Show / })).toHaveCount(1)

  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    await expectBars(ten)
    await expectNoSideways()
    const texts = await bars.allTextContents()
    const places = () =>
      bars.evaluateAll((items) =>
        items.slice(0, 10).map((item) => {
          const bar = item.querySelector('[style]')!.getBoundingClientRect()
          return [bar.top, bar.left, bar.width].map(Math.round)
        }),
      )
    await all.scrollIntoViewIfNeeded()
    await all.focus()
    const before = await places()
    await expect(all).toHaveAttribute('aria-expanded', 'false')
    await page.keyboard.press('Enter')
    await expectBars(twelve)
    await expect(less).toBeFocused()
    await expect(less).toHaveAttribute('aria-expanded', 'true')
    expect(await places()).toEqual(before)
    expect((await bars.allTextContents()).slice(0, 10)).toEqual(texts)
    await expectNoSideways()
    await less.scrollIntoViewIfNeeded()
    await page.keyboard.press('Enter')
    await expectBars(ten)
    await expect(all).toBeFocused()
    await expect(all).toHaveAttribute('aria-expanded', 'false')
    await expect(all).toBeInViewport({ ratio: 1 })

    // The chart and the table share the choice.
    await all.click()
    await swap.click()
    await expectRows(twelve)
    await expectNoSideways()
    await less.click()
    await expectRows(ten)
    await expect(all).toBeInViewport({ ratio: 1 })
    await expectNoSideways()
    await all.click()
    await expectRows(twelve)
    await less.click()
    await swap.click()
    await expectBars(ten)
  }

  // The choice stays while the period and the job change.
  await all.click()
  const job = page.getByLabel('Job', { exact: true })
  await job.selectOption('Job 2')
  await expectBars(names(2))
  await expect(either).toHaveCount(0)
  await job.selectOption('All jobs')
  await expectBars(twelve)
  const period = page.getByLabel('Period', { exact: true })
  await period.selectOption('Last 30 days')
  await expectBars(ten)
  await expect(either).toHaveCount(0)
  await period.selectOption('Custom')
  await page.getByLabel('From').fill(new Date().toISOString().slice(0, 10))
  await page.getByRole('button', { name: 'Apply' }).click()
  await expectBars(ten.slice(0, 9))
  await expect(either).toHaveCount(0)
  await period.selectOption('Last 90 days')
  await expectBars(twelve)
  // It ends with the visit.
  await page.getByRole('link', { name: 'Candidates' }).click()
  // The address changes while Reports is still there.
  await expect(section).toHaveCount(0)
  await page.goBack()
  await expectBars(ten)
  await all.click()
  await expectBars(twelve)
  await page.reload()
  await expectBars(ten)
})

test('one of many is not 0%, and the label of the chart covers no text', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Tiny Shares')
  // 499 on one day is almost at the top of the scale, which is 500.
  await createBoard(page, 'Usher', {
    Applied: Array.from({ length: 498 }, (_, index) => `Person ${index}`),
    Interview: ['Ida'],
  })
  await queryDatabase(
    'open',
    `update application set
       applied_at = date_trunc('day', now(), 'UTC') - interval '9 days',
       origin = case full_name when 'Ida' then 'applied' else 'sourced' end,
       source_id = case full_name when 'Ida' then (
         select id from source
         where source.organization_id = organization.id
           and source.name = 'LinkedIn') end
     from candidate, organization
     where candidate.id = candidate_id and organization.name = $1
       and application.organization_id = organization.id`,
    ['Tiny Shares'],
  )
  await page.goto('/dashboard/reports')
  // The chart does not follow the pointer before the page is ready.
  await page.waitForLoadState('networkidle')
  const section = (name: string) =>
    page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name, exact: true }) })

  const over = section('Applications over time')
  const chart = over.getByRole('img')
  const label = chart.getByText(/^[\d,]+ applications? on /)
  const top = async (locator: Locator) => (await locator.boundingBox())!.y
  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await chart.scrollIntoViewIfNeeded()
    const expectFree = async () => {
      const { y, height } = (await label.boundingBox())!
      for (const above of [
        over.getByRole('heading'),
        over.getByText(/^Per day/),
        over.getByRole('button'),
      ]) {
        const box = (await above.boundingBox())!
        expect(y).toBeGreaterThanOrEqual(box.y + box.height)
      }
      return y + height
    }
    await expect(label).toHaveText(/^499 /)
    await expectFree()
    const before = [await top(chart), await top(section('Sources'))]
    const box = (await chart.boundingBox())!
    // The first day, the highest and the last: 29 days, without today.
    for (const [day, text] of [
      [0, /^0 /],
      [20, /^499 /],
      [28, /^0 /],
    ] as const) {
      await page.mouse.move(
        box.x + Math.min((day / 28) * box.width, box.width - 1),
        box.y + 100,
      )
      await expect(label).toHaveText(text)
      const bottom = await expectFree()
      const count = day === 20 ? 499 : 0
      const point = box.y + box.height * (1 - count / 500)
      // The dot reaches 7 pixels above its point.
      expect(bottom).toBeLessThanOrEqual(point - 7)
      expect([await top(chart), await top(section('Sources'))]).toEqual(before)
    }
    await page.mouse.move(0, 0)
    await expect(label).toHaveText(/^499 /)
    expect([await top(chart), await top(section('Sources'))]).toEqual(before)
  }

  // The longest label, near the right edge: week 11 of 13.
  await page.goto('/dashboard/reports?period=90d')
  await page.waitForLoadState('networkidle')
  for (const width of [375, 640, 768]) {
    await page.setViewportSize({ width, height: 900 })
    await chart.scrollIntoViewIfNeeded()
    const box = (await chart.boundingBox())!
    await page.mouse.move(box.x + (10 / 12) * box.width, box.y + 100)
    await expect(chart.getByText(/^0 applications, week from/)).toBeVisible()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width)
  }

  // The first weeks, in a period that has two years.
  await page.goto(
    '/dashboard/reports?period=custom&from=2025-10-10&to=2026-01-07',
  )
  await page.waitForLoadState('networkidle')
  await page.setViewportSize({ width: 375, height: 900 })
  await chart.scrollIntoViewIfNeeded()
  const narrow = (await chart.boundingBox())!
  for (const [week, day] of [
    [0, '10 Oct'],
    [3, '31 Oct'],
  ] as const) {
    await page.mouse.move(narrow.x + (week / 12) * narrow.width, narrow.y + 100)
    await expect(
      chart.getByText(`0 applications, week from ${day}`, {
        exact: true,
      }),
    ).toBeVisible()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375)
  }

  // From 29 days to 13 weeks, while the pointer rests on the last day.
  const problems: string[] = []
  page.on('pageerror', (error) => problems.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text())
  })
  // Tall enough that nothing scrolls away from the pointer.
  await page.setViewportSize({ width: 1280, height: 1200 })
  await page.goto('/dashboard/reports')
  await page.waitForLoadState('networkidle')
  const wide = (await chart.boundingBox())!
  await page.mouse.move(wide.x + wide.width - 1, wide.y + 100)
  await expect(label).toHaveText(/^0 /)
  const period = page.getByLabel('Period', { exact: true })
  await period.focus()
  await period.selectOption('Last 90 days')
  await expect(chart.getByText(/^0 applications, week from/)).toBeVisible()
  await expect(period).toBeFocused()
  expect(problems).toEqual([])

  const expected = [
    ['Candidates per stage', '< 1% of those who applied', /^In progress1< 1%$/],
    ['Applied or sourced', '< 1% of applications', /^Applied1< 1%$/],
    ['Sources', '< 1% of applications', /^LinkedIn1< 1%$/],
  ] as const
  for (const [name, note, row] of expected) {
    await expect(section(name).getByText(note, { exact: true })).toBeVisible()
    await section(name)
      .getByRole('button', { name: /between chart and table$/ })
      .click()
    await expect(
      section(name).getByRole('row').filter({ hasText: row }),
    ).toHaveCount(1)
  }
})

test('the dates under the chart stand apart, with the first and the last', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Turning Years')
  const chart = page.getByRole('img', { name: /^Applications per/ })
  const dates = chart
    .locator('span')
    .filter({ hasText: /[A-Z]/, visible: true })
  const expectApart = async () => {
    const boxes = await dates.evaluateAll((all) =>
      all.map((date) => date.getBoundingClientRect()),
    )
    for (const [index, box] of boxes.slice(1).entries())
      expect(box.left - boxes[index]!.right).toBeGreaterThanOrEqual(16)
  }
  await page.setViewportSize({ width: 375, height: 900 })
  for (const [from, to, shown] of [
    ['2025-10-10', '2026-01-07', ['10 Oct 2025', '2 Jan 2026']],
    ['2025-12-20', '2026-01-10', ['20 Dec 2025', '10 Jan 2026']],
    ['2025-12-31', '2026-01-01', ['31 Dec 2025', '1 Jan 2026']],
    ['2025-12-31', '2026-01-02', ['31 Dec 2025', '2 Jan 2026']],
    ['2025-11-03', '2025-11-04', ['3 Nov', '4 Nov']],
    ['2025-11-03', '2025-11-05', ['3 Nov', '4 Nov', '5 Nov']],
    ['2025-11-03', '2025-11-09', ['3 Nov', '6 Nov', '9 Nov']],
    ['2025-03-01', '2025-05-29', ['1 Mar', '12 Apr', '24 May']],
  ] as const) {
    await page.goto(`/dashboard/reports?period=custom&from=${from}&to=${to}`)
    await expect(dates).toHaveText([...shown])
    await expectApart()
  }
  await page.goto('/dashboard/reports?period=12m')
  await expect(dates).toHaveText(Array(3).fill(/^[A-Z][a-z]{2} \d{4}$/))
  await expectApart()

  await page.goto(
    '/dashboard/reports?period=custom&from=2025-10-10&to=2026-01-07',
  )
  await page.setViewportSize({ width: 640, height: 900 })
  await expect(dates).toHaveText([
    '10 Oct 2025',
    '31 Oct 2025',
    '21 Nov 2025',
    '12 Dec 2025',
    '2 Jan 2026',
  ])
})

test('a first week with a thousand applications fits on a phone', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Thousand Letters')
  await createBoard(page, 'Usher', {
    Applied: Array.from({ length: 1002 }, (_, index) => `Person ${index}`),
  })
  // Two of them in the second week.
  await queryDatabase(
    'open',
    `update application set applied_at = case
       when full_name in ('Person 0', 'Person 1') then timestamptz '2025-10-18Z'
       else timestamptz '2025-10-11Z' end
     from candidate, organization
     where candidate.id = candidate_id and organization.name = $1
       and application.organization_id = organization.id`,
    ['Thousand Letters'],
  )
  await page.setViewportSize({ width: 375, height: 900 })
  await page.goto(
    '/dashboard/reports?period=custom&from=2025-10-10&to=2026-01-07',
  )
  await page.waitForLoadState('networkidle')
  const chart = page.getByRole('img', {
    name: 'The highest: 1,000 applications, week from 10 Oct, then 2 applications, week from 17 Oct.',
  })
  const label = chart.getByText('1,000 applications, week from 10 Oct', {
    exact: true,
  })
  const expectToFit = async () => {
    await expect(label).toBeVisible()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375)
  }
  await expectToFit()
  await chart.scrollIntoViewIfNeeded()
  const box = (await chart.boundingBox())!
  await page.mouse.move(box.x + box.width - 1, box.y + 100)
  await expect(label).toHaveCount(0)
  await page.mouse.move(box.x + 1, box.y + 100)
  await expectToFit()
})

test('the figures stand in even rows, also with long values', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Even Rows')
  await page.goto('/dashboard/reports')
  await page.waitForLoadState('networkidle')
  const figures = page.locator('dl > div')
  await expect(figures).toHaveCount(6)
  await page.locator('dd').evaluateAll((all) => {
    for (const value of all) value.textContent = '999.9 days'
  })
  for (const [width, columns] of [
    [375, 1],
    [640, 2],
    [768, 2],
    [1023, 2],
    [1024, 3],
    [1280, 3],
  ] as const) {
    await page.setViewportSize({ width, height: 900 })
    // Where the text of each value and label is, not the box around it.
    const boxes = await figures.evaluateAll((all) =>
      all.map((figure) => {
        const text = document.createRange()
        const { left, right, top } = figure.getBoundingClientRect()
        const ends = [...figure.children].map((child) => {
          text.selectNodeContents(child)
          return text.getBoundingClientRect().right
        })
        return {
          left: Math.round(left),
          top: Math.round(top),
          fits: Math.max(...ends) <= right,
        }
      }),
    )
    expect(boxes.every(({ fits }) => fits)).toBe(true)
    const starts = boxes.map(({ left }) => left)
    expect(new Set(starts).size).toBe(columns)
    expect(starts).toEqual(starts.map((_, index) => starts[index % columns]))
    expect(new Set(boxes.map(({ top }) => top)).size).toBe(6 / columns)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width)
  }
})

test('exports need a session', async ({ request }) => {
  const refused = await request.get('/api/export/candidates?person=x', {
    headers: { 'sec-fetch-site': 'same-origin' },
  })
  expect(refused.status()).toBe(401)
})

test('a long job title fits, and so do the names of the columns', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Long Titles')
  const titles = ['Short', 'Long '.repeat(24).trim(), 'x'.repeat(120)]
  const menu = page.getByLabel('Job', { exact: true })
  const heading = page.getByRole('heading', { name: 'Reports', exact: true })
  const expectToFit = async () => {
    for (const width of [375, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
        .toBe(width)
      const { x, width: wide } = (await menu.boundingBox())!
      expect(x + wide).toBeLessThanOrEqual(width - 12)
    }
  }
  for (const title of titles) {
    await createDraft(page, title, 'Work')
    if (title === 'Short') await addCandidate(page, 'Ada Adder')
    await page.goto('/dashboard/reports')
    await expectToFit()
    if (title === 'Short') {
      const box = (await menu.boundingBox())!
      const beside = (await heading.boundingBox())!
      expect(box.x).toBeGreaterThan(beside.x + beside.width)
      expect(box.y).toBeLessThan(beside.y + beside.height)
    }
    await menu.selectOption(title)
    await expect(page).toHaveURL(/job=/)
    await expectToFit()
  }

  await queryDatabase(
    'open',
    `insert into job_view_daily (organization_id, job_id, day, count)
     select organization_id, job.id, (now() at time zone 'UTC')::date, 1240
     from job join organization on organization.id = organization_id
     where organization.name = $1`,
    ['Long Titles'],
  )
  await page.goto('/dashboard/reports')
  await expect(page.getByText('0 applied, 0% of views')).toHaveCount(3)
  await expectToFit()
  // Enabled buttons do nothing before the page is ready.
  await page.waitForLoadState('networkidle')
  for (const name of [
    'Candidates per stage',
    'Applied or sourced',
    'Sources',
    'Job views',
  ])
    await page
      .getByRole('button', { name: `Switch ${name} between chart and table` })
      .click()
  await expect(
    page.getByRole('columnheader', { name: 'Applications', exact: true }),
  ).toHaveCount(3)
  await expect(page.getByRole('columnheader', { name: 'People' })).toHaveCount(
    0,
  )
  await expectToFit()
  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    const cut = await page
      .locator('th, td')
      .evaluateAll((all) =>
        all
          .filter((cell) => cell.scrollWidth > cell.clientWidth)
          .map((cell) => cell.textContent),
      )
    expect(cut).toEqual([])
    const lines = await page.getByRole('cell').evaluateAll((all) =>
      all.map((cell) => {
        const text = document.createRange()
        text.selectNodeContents(cell)
        return text.getClientRects().length
      }),
    )
    expect(new Set(lines)).toEqual(new Set([1]))
  }
})
