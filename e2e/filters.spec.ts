import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import {
  addFilter,
  addTeammate,
  createBoard,
  expect,
  filterChip,
  holdReload,
  holdScripts,
  holdSending,
  newVisitor,
  openNewFilter,
  personId,
  queryDatabase,
  resetButton,
  setStatus,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const add = (page: Page) => page.getByRole('button', { name: 'Add filter' })
const names = (page: Page) => page.getByRole('rowheader').getByRole('link')
const choice = (page: Page, name: string) =>
  page.getByRole('menuitemcheckbox', { name, exact: true })
const chips = (page: Page) =>
  page
    .getByRole('group', { name: 'Filters' })
    .getByRole('button', { name: /^Remove .* filter$/ })
const ticked = (page: Page) => page.locator('tbody input:checked')
const jobOf = (board: string) => board.split('/')[3]!
const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
const address = (page: Page) => new URL(page.url())

async function expectAccessible(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(violations).toEqual([])
}

const onBoth = [
  'Tags',
  'Source',
  'Origin',
  'Applied date',
  'Rejection reason',
  'Review',
  'Interview',
]

test('a filtered list is the same in a sent link and after Back', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Filter Links')
  const cook = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two'],
    Interview: ['Cas Three'],
  })
  await createBoard(page, 'Baker', { Applied: ['Dee Four'] })
  await setStatus(cook, 'Ben Two', 'rejected')
  const member = await addTeammate(page, browser, 'Mia Mate')
  await queryDatabase(
    'open',
    `insert into job_member (organization_id, job_id, user_id, role)
     select job.organization_id, job.id, member.user_id, 'can_review'
     from job join member using (organization_id)
     where job.id = $1 and member.role = 'member'`,
    [jobOf(cook)],
  )

  await page.goto('/dashboard/candidates')
  await expect(names(page)).toHaveCount(4)
  await add(page).click()
  await expect(page.getByRole('menuitem')).toHaveText([
    'Job',
    'Stage',
    'Status',
    ...onBoth,
  ])
  await page.keyboard.press('Escape')
  await addFilter(page, 'Status', 'Active', 'Hired')
  await expect(filterChip(page, 'Status')).toHaveText('Status: Active, Hired')
  await expect(names(page)).toHaveCount(3)
  await addFilter(page, 'Stage', 'Applied')
  await expect(names(page)).toHaveText(['Dee Four', 'Ann One'])
  await page.getByRole('button', { name: 'Name', exact: true }).click()
  await expect(names(page)).toHaveText(['Ann One', 'Dee Four'])
  const link = page.url()

  // Each filter is one step, however many of its values were chosen.
  await page.goBack()
  await page.goBack()
  await expect(filterChip(page, 'Stage')).toHaveCount(0)
  await expect(filterChip(page, 'Status')).toHaveText('Status: Active, Hired')
  await expect(names(page)).toHaveCount(3)
  await page.goBack()
  await expect(chips(page)).toHaveCount(0)
  await expect(names(page)).toHaveCount(4)

  // Someone else sees the same, of the people they may see.
  await member.goto(link)
  await expect(filterChip(member, 'Status')).toHaveText('Status: Active, Hired')
  await expect(filterChip(member, 'Stage')).toHaveText('Stage: Applied')
  await expect(names(member)).toHaveText(['Ann One'])
  await expect(
    member.getByRole('columnheader', { name: 'Name' }),
  ).toHaveAttribute('aria-sort', 'ascending')

  // Also after signing in first.
  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto(link)
  await expect(visitor.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  expect(address(visitor).searchParams.get('redirect')).toBe(
    link.replace(address(page).origin, ''),
  )
  await visitor.context().close()

  // A job, a tag and so on that they cannot see have no name, and find nobody.
  const id = crypto.randomUUID()
  await member.goto(
    `/dashboard/candidates?job=${jobOf(cook)}&tag=${id}&source=${id}&reason=${id}&status=bogus&from=never`,
  )
  await expect(chips(member)).toHaveCount(4)
  await expect(filterChip(member, 'Job')).toHaveText('Job: Cook')
  await expect(filterChip(member, 'Tags')).toHaveText('Tags: Deleted tag')
  await expect(filterChip(member, 'Source')).toHaveText(
    'Source: Deleted source',
  )
  await expect(filterChip(member, 'Rejection reason')).toHaveText(
    'Rejection reason: Deleted reason',
  )
  await expect(member.getByText('No candidates match')).toBeVisible()
  const baker = (
    await queryDatabase<{ id: string }>(
      'open',
      `select id from job where title = 'Baker' and organization_id =
       (select organization_id from job where id = $1)`,
      [jobOf(cook)],
    )
  )[0]!.id
  await member.goto(`/dashboard/candidates?job=${baker}`)
  await expect(filterChip(member, 'Job')).toHaveText('Job: Unknown job')
  await expect(member.getByText('No candidates match')).toBeVisible()
  await expect(member.getByText('Baker')).toHaveCount(0)
})

test("a job's table keeps its filters and ticked rows in the address", async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Filter Ticks')
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two', 'Cas Three'],
    Offer: ['Dee Four'],
  })
  await queryDatabase(
    'open',
    `update application set origin = 'applied' from candidate
     where candidate.id = candidate_id and job_id = $1 and full_name = 'Ben Two'`,
    [jobOf(board)],
  )
  const tab = (name: string) =>
    page
      .getByRole('navigation', { name: 'Candidates by stage' })
      .getByRole('link', { name })
  const selected = page.getByText(/ selected$/)

  await page.goto(`${board}?view=table`)
  await page.getByLabel('Select Ann One').check()
  await page.getByLabel('Select Cas Three').check()
  await expect(selected).toHaveText('2 candidates selected')
  await page.reload()
  await expect(selected).toHaveText('2 candidates selected')
  await expect(ticked(page)).toHaveCount(2)
  await expect(page.getByLabel('Select Ann One')).toBeChecked()
  await expect(page.getByRole('button', { name: 'Reject…' })).toBeEnabled()

  await add(page).click()
  await expect(page.getByRole('menuitem')).toHaveText(onBoth)
  await page.keyboard.press('Escape')
  await addFilter(page, 'Origin', 'Sourced')
  await expect(names(page)).toHaveCount(3)
  await expect(selected).toHaveText('Nobody selected')
  await expect(tab('In process')).toHaveText('In process 3')
  await expect(tab('Applied')).toHaveText('Applied 2')
  await page.getByLabel('Select Dee Four').check()
  await tab('Applied').click()
  await expect(names(page)).toHaveText(['Cas Three', 'Ann One'])
  await expect(ticked(page)).toHaveCount(0)

  // Stepping through goes through the filtered ones.
  await names(page).first().click()
  const steps = page.getByRole('group', { name: 'Step through candidates' })
  await expect(steps).toHaveText('1 of 2')
  await page.getByRole('button', { name: 'Next candidate' }).click()
  await expect(
    page.getByRole('heading', { name: 'Ann One', level: 1 }),
  ).toBeVisible()
  await page.goBack()
  await page.goBack()
  await expect(names(page)).toHaveCount(2)

  // The board shows everyone. The filters wait for the table.
  await page.getByRole('button', { name: 'Board' }).click()
  await expect(page.getByRole('link', { name: 'Ben Two' })).toBeVisible()
  await expect(filterChip(page, 'Origin')).toHaveCount(0)
  await page.getByRole('button', { name: 'Table' }).click()
  await expect(names(page)).toHaveText(['Cas Three', 'Ann One'])
  await expect(filterChip(page, 'Origin')).toHaveText('Origin: Sourced')

  await tab('Offer').click()
  await page.getByLabel('Search by name or email').fill('ann')
  await expect(
    page.getByText('Nobody in this tab matches your search and filters.'),
  ).toBeVisible()
  await expect(tab('Applied')).toHaveText('Applied 1')
  await page
    .getByRole('main')
    .getByRole('button', { name: 'Reset' })
    .last()
    .click()
  await expect(names(page)).toHaveText(['Dee Four'])
  await expect(add(page)).toBeFocused()
  await expect(chips(page)).toHaveCount(0)
  expect([...address(page).searchParams.keys()].sort()).toEqual(['tab', 'view'])

  // Ticking adds no step, so Back leaves the tab.
  await page.getByLabel('Select Dee Four').check()
  await page.getByLabel('Select Dee Four').uncheck()
  await page.goBack()
  await expect(filterChip(page, 'Origin')).toHaveCount(1)
})

test('an answer after leaving the table moves nobody', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Filter Late')
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two'],
  })
  await page.goto(`${board}?view=table`)
  await page.getByLabel('Select Ann One').check()
  const sending = await holdSending(page)
  await page.getByRole('button', { name: 'Add to talent pool' }).click()
  await page.getByRole('link', { name: 'Details', exact: true }).click()
  await expect(page.getByLabel('Job title')).toBeVisible()
  const { href } = address(page)
  sending.release()
  await expect(page.getByText('1 candidate added')).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(page.url()).toBe(href)

  // Who stayed has nobody selected any more.
  await page.goto(`${board}?view=table`)
  await page.getByLabel('Select Ben Two').check()
  await page.getByRole('button', { name: 'Add to talent pool' }).click()
  await expect(page.getByText('Nobody selected')).toBeVisible()
  await expect(ticked(page)).toHaveCount(0)
  expect(address(page).searchParams.has('rows')).toBe(false)
})

test('the days are those that the table shows, and the file has the same people', async ({
  browser,
  baseURL,
}) => {
  const page = await newVisitor(browser, baseURL, 'Asia/Tokyo')
  await signUpWithCompany(page, 'Olga Owner', 'Filter Days')
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two', 'Cas Three'],
  })
  // Midnight in Tokyo is 15:00 in UTC.
  for (const [name, at] of [
    ['Ann One', '2026-12-01T14:59:59Z'],
    ['Ben Two', '2026-12-01T15:00:00Z'],
    ['Cas Three', '2026-12-02T15:00:00Z'],
  ] as const)
    await queryDatabase(
      'open',
      `update application set applied_at = $3 from candidate
       where candidate.id = candidate_id and job_id = $1 and full_name = $2`,
      [jobOf(board), name, at],
    )
  for (const path of ['/dashboard/candidates?', `${board}?view=table&`]) {
    await page.goto(path)
    await expect(names(page)).toHaveCount(3)
    await openNewFilter(page, 'Applied date')
    await expect(page.getByLabel('From')).toBeFocused()
    await page.getByLabel('From').fill('2026-12-02')
    await expect(names(page)).toHaveText(['Cas Three', 'Ben Two'])
    await page.getByLabel('To', { exact: true }).fill('2026-12-02')
    await expect(names(page)).toHaveText(['Ben Two'])
    await page.keyboard.press('Escape')
    await expect(filterChip(page, 'Applied date')).toBeFocused()
    await expect(filterChip(page, 'Applied date')).toHaveText(
      'Applied date: 2 Dec – 2 Dec 2026',
    )
    await expect(page.getByRole('row', { name: 'Ben Two' })).toContainText(
      '2 Dec 2026',
    )
    // The server does not know the zone when it makes the page.
    await page.reload()
    await expect(names(page)).toHaveText(['Ben Two'])

    await page.getByRole('button', { name: /^Export/ }).click()
    for (const item of await page.getByRole('menuitem').all()) {
      const file = await page.request.get((await item.getAttribute('href'))!, {
        headers: { 'sec-fetch-site': 'same-origin' },
      })
      const lines = (await file.text()).trim().split('\r\n')
      expect(lines).toHaveLength(2)
      expect(lines[1]).toContain('Ben Two')
    }
    await page.keyboard.press('Escape')
  }
  const person = await personId(page)
  for (const wrong of [
    'status=["active","bogus"]',
    'from=2026-02-30',
    'source=["x"]',
    'from=2026-12-02&timeZone=Nowhere',
  ]) {
    const answer = await page.request.get(
      `/api/export/applications?person=${person}&${wrong}`,
      { headers: { 'sec-fetch-site': 'same-origin' } },
    )
    expect(answer.status(), wrong).toBe(400)
    expect(await answer.text()).toBe('These filters are not valid.')
  }
  await page.context().close()
})

test('filters work with the keyboard, and the focus is never lost', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Filter Keys')
  await createBoard(page, 'Cook', { Applied: ['Ann One', 'Ben Two'] })
  await page.goto('/dashboard/candidates')
  await page.waitForLoadState('networkidle')

  await add(page).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menuitem', { name: 'Job' })).toBeFocused()
  await page.keyboard.type('orig')
  await expect(page.getByRole('menuitem', { name: 'Origin' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menu', { name: 'Origin' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(choice(page, 'Applied')).toBeFocused()
  await page.keyboard.press('Space')
  await expect(choice(page, 'Applied')).toBeChecked()
  await page.keyboard.press('ArrowDown')
  await expect(choice(page, 'Sourced')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(choice(page, 'Sourced')).toBeChecked()
  await page.keyboard.press('Escape')
  await expect(filterChip(page, 'Origin')).toBeFocused()
  await expect(filterChip(page, 'Origin')).toHaveText(
    'Origin: Applied, Sourced',
  )
  await page.keyboard.press('Tab')
  await expect(chips(page)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(add(page)).toBeFocused()
  await expect(chips(page)).toHaveCount(0)

  // Without a choice, nothing stays.
  for (const name of ['Review', 'Applied date']) {
    await openNewFilter(page, name)
    await page.keyboard.press('Escape')
    await expect(chips(page)).toHaveCount(0)
    await expect(add(page)).toBeFocused()
  }
  expect(address(page).search).toBe('')
})

test('the choices stay for more while a slow list loads', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Filter Slow')
  await createBoard(page, 'Cook', { Applied: ['Ann One', 'Ben Two'] })
  await page.goto('/dashboard/candidates')
  await page.waitForLoadState('networkidle')
  await openNewFilter(page, 'Status')
  let release = await holdReload(page)
  await choice(page, 'Active').click()
  await expect(choice(page, 'Active')).toBeChecked()
  await choice(page, 'Hired').click()
  await expect(filterChip(page, 'Status')).toHaveText('Status: Active, Hired')
  // After a second, "Loading…" takes the place of the page.
  await expect(add(page)).toBeHidden()
  release()
  await expect(choice(page, 'Hired')).toBeChecked()
  await expect(page.getByText('2 candidates match')).toBeVisible()
  await page.unroute('**/_serverFn/**')
  await page.keyboard.press('Escape')
  await expect(filterChip(page, 'Status')).toBeFocused()

  release = await holdReload(page)
  await page.getByRole('button', { name: 'Remove Status filter' }).click()
  await expect(add(page)).toBeFocused()
  release()
  await expect(page.getByText(/across/)).toBeVisible()
  await page.unroute('**/_serverFn/**')
  await expect(add(page)).toBeFocused()

  // The choices can fail.
  await page.route('**/_serverFn/**', (route) => route.abort())
  await openNewFilter(page, 'Source')
  await expect(page.getByRole('menu').getByText('Loading…')).toBeVisible()
  await expect(page.getByText('Could not load.')).toBeVisible()
  await page.unroute('**/_serverFn/**')
  await page.getByRole('menuitem', { name: 'Try again' }).click()
  await expect(choice(page, 'Added by the team')).toBeVisible()
  await expect(page.getByRole('menu')).toBeFocused()
  await choice(page, 'Added by the team').click()
  await expect(page.getByText('2 candidates match')).toBeVisible()
})

test('nothing takes a press before the page is ready', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Filter Early')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  const release = await holdScripts(page)
  await page.goto(`${board}?view=table&origin=sourced`, { waitUntil: 'commit' })
  // Nothing takes a press that would do nothing.
  for (const control of [
    add(page),
    chips(page),
    filterChip(page, 'Origin'),
    resetButton(page),
    page.getByLabel('Select Ann One'),
    page.getByLabel('Select all on this page'),
  ])
    await expect(control).toBeDisabled()
  await release()
  await page.getByLabel('Select Ann One').check()
  await expect(page.getByText('1 candidate selected')).toBeVisible()
})

test('all filters fit a phone, also with long names', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Filter Widths')
  const title = 'Hauptverwaltungsangestelltenleitung '.repeat(4).slice(0, 120)
  const tag = 'Donaudampfschifffahrtsgesellschaftskap'
  const board = await createBoard(page, title.trim(), { Applied: ['Ann One'] })
  await queryDatabase(
    'open',
    `with added as (
       insert into tag (organization_id, name, position)
       select organization_id, $2, 0 from job where id = $1
       returning id, organization_id
     )
     insert into candidate_tag (organization_id, candidate_id, tag_id)
     select organization_id, candidate.id, added.id
     from added join candidate using (organization_id)`,
    [jobOf(board), tag],
  )
  const lists: [string, string][] = [
    ['Tags', tag],
    ['Source', 'Added by the team'],
    ['Origin', 'Sourced'],
    ['Rejection reason', 'Not enough experience'],
    ['Review', 'Waiting for your review'],
    ['Interview', 'None'],
  ]
  await page.setViewportSize({ width: 375, height: 800 })
  for (const [path, filters] of [
    [
      '/dashboard/candidates',
      [
        ['Job', title.trim()],
        ['Stage', 'Applied'],
        ['Status', 'Active'],
        ...lists,
      ],
    ],
    [`${board}?view=table`, lists],
  ] as [string, [string, string][]][]) {
    await page.goto(path)
    await expect(names(page)).toHaveCount(1)
    for (const [name, value] of filters) {
      await openNewFilter(page, name)
      // Its choices stay where they are while the chip gets wider.
      await expect(page.getByRole('menu')).toHaveCSS('opacity', '1')
      await choice(page, value).click()
      await expect(filterChip(page, name)).toContainText(value)
      expect(await sideways(page), name).toBeLessThanOrEqual(0)
      if (name === 'Tags') {
        await expectAccessible(page)
      }
      await page.keyboard.press('Escape')
      await expect(page.getByRole('menu')).toHaveCount(0)
      expect(await sideways(page), name).toBeLessThanOrEqual(0)
    }
    await openNewFilter(page, 'Applied date')
    await page.getByLabel('From').fill('2026-01-02')
    await page.getByLabel('To', { exact: true }).fill('2027-02-03')
    await expectAccessible(page)
    await page.keyboard.press('Escape')
    await expect(chips(page)).toHaveCount(filters.length + 1)
    expect(await sideways(page)).toBeLessThanOrEqual(0)
    for (const chip of await chips(page).all()) {
      const box = (await chip.boundingBox())!
      expect(box.x + box.width).toBeLessThanOrEqual(375)
    }
    await add(page).click()
    await expect(page.getByRole('menu')).toHaveText('All filters are in use.')
    await page.keyboard.press('Escape')
  }
})
