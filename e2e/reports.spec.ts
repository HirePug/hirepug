import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import {
  addCandidate,
  addTeammate,
  createBoard,
  createDraft,
  expect,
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
  for (const kind of ['candidates', 'applications']) {
    const refused = await member.request.get(`/api/export/${kind}`)
    expect(refused.status()).toBe(403)
  }
  // A wrong filter must not export everyone.
  for (const filter of ['job=all', 'status=Hired', `q=${'x'.repeat(201)}`]) {
    const wrong = await page.request.get(`/api/export/applications?${filter}`)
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
       case title when 'Florist' then 2 else 40 end
     from job where organization_id = ${company}`,
  )
  await page.goto('/dashboard/reports')
  await page.waitForLoadState('networkidle')
  const section = page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Job views' }),
  })
  await expect(section.getByRole('listitem')).toHaveText([
    /^Butcher401 applied, 3% of views$/,
    /^Florist23 applied$/,
  ])
  await section
    .getByRole('button', { name: /between chart and table$/ })
    .click()
  await expect(section.getByRole('row')).toHaveText([
    'JobViewsAppliedRate',
    'Butcher4013%',
    'Florist23–',
  ])
})

test('exports need a session', async ({ request }) => {
  expect((await request.get('/api/export/candidates')).status()).toBe(401)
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
      .getByRole('columnheader')
      .evaluateAll((all) =>
        all
          .filter((cell) => cell.scrollWidth > cell.clientWidth)
          .map((cell) => cell.textContent),
      )
    expect(cut).toEqual([])
  }
})
