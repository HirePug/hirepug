import type { Locator, Page } from '@playwright/test'
import {
  addFilter,
  filterChip,
  openNewFilter,
  resetButton,
  addTeammate,
  createBoard,
  drag,
  expect,
  holdReload,
  holdSending,
  personId,
  queryDatabase,
  setStatus,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const button = (at: Page | Locator, name: string) =>
  at.getByRole('button', { name: `Tags of ${name}` })
const picker = (page: Page, name: string) =>
  page.getByRole('dialog', { name: `Tags of ${name}` })
const field = (page: Page) =>
  page.getByRole('combobox', { name: 'Search or add a tag' })
/** Of the open list, not of the filters. */
const options = (page: Page) => page.getByRole('listbox').getByRole('option')
const option = (page: Page, name: string, selected?: boolean) =>
  page.getByRole('listbox').getByRole('option', { name, exact: true, selected })
const tagsIn = (place: Locator | Page) =>
  place.getByRole('list', { name: 'Tags' }).getByRole('listitem')
const row = (page: Page, name: string) => page.getByRole('row', { name })
const card = (page: Page, name: string) =>
  page.getByRole('listitem').filter({
    has: page.getByRole('link', { name, exact: true }),
  })
/** The menu of the talent pool. */
const poolFilter = (page: Page) => page.getByLabel('Tag', { exact: true })

/** Opens someone's tags. The button works once React is ready. */
async function openTags(page: Page, name: string, at: Page | Locator = page) {
  await button(at, name).click()
  await expect(field(page)).toBeFocused()
}

/** Makes tags in the company of a board, and gives them to people there. */
async function giveTags(board: string, name: string, ...tags: string[]) {
  for (const tag of tags) {
    await queryDatabase(
      'open',
      `with company as (select organization_id id from job where id = $1),
       added as (
         insert into tag (organization_id, name, position)
         select id, $3, (select count(*) from tag where organization_id = company.id)
         from company
         on conflict (organization_id, lower(name)) do update set name = excluded.name
         returning id
       )
       insert into candidate_tag (organization_id, candidate_id, tag_id)
       select company.id, candidate.id, added.id from company, added, candidate
       where candidate.organization_id = company.id and full_name = $2`,
      [board.split('/')[3]!, name, tag],
    )
  }
}

const saved = (page: Page) => page.waitForLoadState('networkidle')
const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)

test('tags two people in bulk with a new tag, and finds them by it', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Bulk Tags')
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two', 'Cas Three'],
  })
  await page.goto('/settings/tags')
  await expect(page.getByText('No tags yet')).toBeVisible()
  await page.goto('/dashboard/candidates')
  await expect(row(page, 'Ann One')).toBeVisible()
  await openNewFilter(page, 'Tags')
  await expect(page.getByRole('menu')).toHaveText(
    'There is nothing to choose yet.',
  )
  await page.keyboard.press('Escape')
  await expect(filterChip(page, 'Tags')).toHaveCount(0)

  await page.goto(`${board}?view=table`)
  await page.getByLabel('Select Ann One').check()
  await page.getByLabel('Select Ben Two').check()
  const add = page.getByRole('button', { name: 'Add tag…' })
  await add.click()
  await field(page).fill('x'.repeat(61))
  await field(page).press('Enter')
  await expect(page.getByText('Use at most 60 characters.')).toBeVisible()
  await expect(field(page)).toHaveValue('x'.repeat(61))
  await field(page).fill('Silver medalist')
  await page.getByRole('option', { name: 'Add "Silver medalist"' }).click()
  await expect(
    page.getByText('2 candidates tagged Silver medalist'),
  ).toBeVisible()
  await expect(field(page)).toHaveCount(0)
  await expect(page.getByText('Nobody selected')).toBeVisible()
  await expect(add).toBeFocused()
  await expect(tagsIn(row(page, 'Ann One'))).toHaveText(['Silver medalist'])

  await page.getByLabel('Select all on this page').check()
  await add.click()
  await option(page, 'Silver medalist').click()
  await expect(
    page.getByText(
      '1 of 3 candidates tagged Silver medalist. The others had it already.',
    ),
  ).toBeVisible()
  // When nobody gets it, it does not count them.
  for (const [who, text] of [
    ['Select all on this page', 'All 3 candidates have'],
    ['Select Ann One', '1 candidate has'],
  ] as const) {
    await expect(page.getByText('Nobody selected')).toBeVisible()
    await page.getByLabel(who).check()
    await add.click()
    await option(page, 'Silver medalist').click()
    await expect(
      page.getByText(`${text} the tag Silver medalist already`),
    ).toBeVisible()
  }
  await expect(page.getByText('0 of')).toHaveCount(0)
  await expect(page.getByText('Nobody selected')).toBeVisible()
  await openTags(page, 'Cas Three')
  await option(page, 'Silver medalist', true).click()
  await expect(option(page, 'Silver medalist', false)).toBeVisible()
  await page.keyboard.press('Escape')
  await saved(page)

  // Refused: nobody is tagged, and the selection stays.
  await page.getByLabel('Select Ann One').check()
  const sending = await holdSending(page)
  sending.fail()
  await add.click()
  await field(page).fill('Lost')
  await field(page).press('Enter')
  await expect(page.locator('[data-sonner-toast]').first()).toBeVisible()
  await expect(page.getByText('1 candidate selected')).toBeVisible()
  await page.unrouteAll()

  await page.goto('/settings/tags')
  await expect(
    page.getByRole('listitem').filter({ hasText: 'Silver medalist' }),
  ).toContainText('In use: 2')
  await expect(page.getByText('Lost')).toHaveCount(0)

  await page.goto('/dashboard/candidates')
  await addFilter(page, 'Tags', 'Silver medalist')
  await expect(page.getByText('2 candidates match')).toBeVisible()
  await expect(page.getByRole('rowheader')).toHaveCount(2)
  await expect(row(page, 'Cas Three')).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: 'Export 2 applications as CSV' }),
  ).toBeVisible()
  // The files have the same people.
  const tag = new URL(page.url()).searchParams.get('tag')!
  const person = await personId(page)
  const csv = await page.request.get(
    `/api/export/candidates?person=${person}&tag=${encodeURIComponent(tag)}`,
    {
      headers: { 'sec-fetch-site': 'same-origin' },
    },
  )
  expect((await csv.text()).trim().split('\r\n')).toHaveLength(3)
  const wrong = await page.request.get(
    `/api/export/candidates?person=${person}&tag=x`,
    {
      headers: { 'sec-fetch-site': 'same-origin' },
    },
  )
  expect(wrong.status()).toBe(400)

  await page.goBack()
  await expect(page.getByRole('rowheader')).toHaveCount(3)
  await expect(filterChip(page, 'Tags')).toHaveCount(0)
  await page.goForward()
  await expect(page.getByRole('rowheader')).toHaveCount(2)
  await expect(filterChip(page, 'Tags')).toHaveText('Tags: Silver medalist')
  await resetButton(page).click()
  await expect(page.getByRole('rowheader')).toHaveCount(3)
  await expect(filterChip(page, 'Tags')).toHaveCount(0)

  await page.goto(`/dashboard/candidates?tag=${crypto.randomUUID()}`)
  await expect(page.getByText('No candidates match')).toBeVisible()
  await expect(filterChip(page, 'Tags')).toHaveText('Tags: Deleted tag')
  await page.getByRole('button', { name: 'Show all candidates' }).click()
  await expect(page.getByRole('rowheader')).toHaveCount(3)
})

test('adds and removes a tag in every place', async ({ page }) => {
  test.setTimeout(90_000)
  await signUpWithCompany(page, 'Olga Owner', 'Tag Places')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  const application = new URL(page.url()).pathname
  await page.getByRole('link', { name: /see all applications/ }).click()
  await expect(page.getByText('Personal data')).toBeVisible()
  const candidate = new URL(page.url()).pathname

  for (const [path, place, tag] of [
    [application, page.locator('main'), 'From application'],
    [candidate, page.locator('main'), 'From candidate'],
    ['/dashboard/candidates', row(page, 'Ann One'), 'From all'],
    [`${board}?view=table`, row(page, 'Ann One'), 'From table'],
    [board, card(page, 'Ann One'), 'From card'],
  ] as const) {
    await test.step(tag, async () => {
      await page.goto(path)
      await expect(tagsIn(place)).toHaveCount(0)
      await openTags(page, 'Ann One')
      await field(page).fill(tag)
      await page.getByRole('option', { name: `Add "${tag}"` }).click()
      await expect(option(page, tag, true)).toBeVisible()
      // Ready for the next one.
      await expect(field(page)).toHaveValue('')
      await expect(field(page)).toBeFocused()
      await expect(tagsIn(place)).toHaveText([tag])
      // It opened neither the person nor the card.
      expect(new URL(page.url()).pathname).toBe(path.split('?')[0])
      // A click beside it only closes it.
      await page.getByRole('link', { name: 'Reports' }).click()
      await expect(field(page)).toHaveCount(0)
      await expect(button(page, 'Ann One')).toBeFocused()
      expect(new URL(page.url()).pathname).toBe(path.split('?')[0])
      await saved(page)
      await page.reload()
      await expect(tagsIn(place)).toHaveText([tag])

      await openTags(page, 'Ann One')
      await option(page, tag, true).click()
      await expect(option(page, tag, false)).toBeVisible()
      await expect(tagsIn(place)).toHaveCount(0)
      await page.keyboard.press('Escape')
      await saved(page)
      await page.reload()
      await expect(button(page, 'Ann One')).toBeEnabled()
      await expect(tagsIn(place)).toHaveCount(0)
    })
  }
})

test('works with only the keyboard', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tag Keys')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await giveTags(board, 'Nobody', 'Dutch', 'Danish', 'Greek')
  await page.reload()
  await expect(button(page, 'Ann One')).toBeEnabled()
  await button(page, 'Ann One').focus()
  await page.keyboard.press('Enter')
  await expect(field(page)).toBeFocused()
  await expect(options(page)).toHaveText(['Dutch', 'Danish', 'Greek'])
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(option(page, 'Danish', true)).toBeVisible()
  await page.keyboard.type('GREEK')
  await expect(options(page)).toHaveText(['Greek'])
  await page.keyboard.press('Enter')
  await expect(option(page, 'Greek', true)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(field(page)).toHaveCount(0)
  await expect(button(page, 'Ann One')).toBeFocused()
  await expect(tagsIn(card(page, 'Ann One'))).toHaveText(['Danish', 'Greek'])
})

test('text dragged in the open list does not drag the card', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tag Drags')
  await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await openTags(page, 'Ann One')
  await field(page).fill('Speaks Dutch and Danish')
  await field(page).selectText()
  await drag(page, field(page), page.getByRole('region', { name: 'Offer' }))
  await expect(page.locator('[data-dragging]')).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Applied' })).toContainText(
    'Ann One',
  )
})

test('people who were rejected can be selected and tagged', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tag Rejected')
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two'],
  })
  await setStatus(board, 'Ann One', 'rejected')
  await setStatus(board, 'Ben Two', 'rejected')
  await page.goto(`${board}?view=table&tab=rejected`)
  await page.getByLabel('Select all on this page').check()
  await expect(
    page
      .getByRole('group', { name: 'Selected candidates' })
      .getByRole('button'),
  ).toHaveText(['Add tag…', 'Send email…', 'Add to talent pool'])
  await page.getByRole('button', { name: 'Add tag…' }).click()
  await field(page).fill('Next time')
  await field(page).press('Enter')
  const message = page.getByText('2 candidates tagged Next time')
  await expect(message).toBeVisible()
  await expect(tagsIn(row(page, 'Ben Two'))).toHaveText(['Next time'])

  // A change of one person leaves other messages alone. The pointer keeps this
  // one there.
  await message.hover()
  await button(page, 'Ben Two').press('Enter')
  await expect(option(page, 'Next time', true)).toBeVisible()
  await field(page).press('ArrowDown')
  await field(page).press('Enter')
  await expect(tagsIn(row(page, 'Ben Two'))).toHaveCount(0)
  // Not one that is on its way out.
  await expect(
    page.locator('[data-sonner-toast][data-removed="false"]'),
  ).toHaveText('2 candidates tagged Next time')
})

test('the row of a filtered list stays until the tags close', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tag Leaves')
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two'],
  })
  await giveTags(board, 'Ann One', 'Dutch')
  await giveTags(board, 'Ben Two', 'Dutch')
  await page.goto('/dashboard/candidates')
  await addFilter(page, 'Tags', 'Dutch')
  await expect(page.getByText('2 candidates match')).toBeVisible()

  for (const [name, next] of [
    ['Ben Two', page.getByRole('link', { name: 'Ann One' })],
    ['Ann One', page.getByRole('button', { name: 'Show all candidates' })],
  ] as const) {
    await openTags(page, name)
    await option(page, 'Dutch', true).click()
    await expect(option(page, 'Dutch', false)).toBeVisible()
    await saved(page)
    await expect(row(page, name)).toBeVisible()
    await expect(picker(page, name)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(row(page, name)).toHaveCount(0)
    await expect(next).toBeFocused()
  }
  await expect(page.getByText('No candidates match')).toBeVisible()
})

test('a change that is not saved goes back, and says so', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tag Fails')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await giveTags(board, 'Ann One', 'Dutch')
  await giveTags(board, 'Nobody', 'Greek')
  await page.reload()
  const tags = tagsIn(card(page, 'Ann One'))
  let sending = await holdSending(page)
  await openTags(page, 'Ann One')
  const message = picker(page, 'Ann One').getByRole('alert')

  await option(page, 'Dutch', true).click()
  await expect(tags).toHaveCount(0)
  sending.fail()
  await expect(tags).toHaveText(['Dutch'])
  await expect(message).toBeVisible()

  // Also with a new tag. What was typed stays.
  await field(page).fill('Danish')
  await expect(message).toHaveCount(0)
  await field(page).press('Enter')
  await expect(message).toBeVisible()
  await expect(field(page)).toHaveValue('Danish')
  await expect(tags).toHaveText(['Dutch'])

  // On the page, for someone who has closed the list.
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  sending = await holdSending(page)
  await field(page).fill('')
  await option(page, 'Greek').click()
  await expect(tags).toHaveText(['Dutch', 'Greek'])
  await page.keyboard.press('Escape')
  sending.fail()
  const toast = page.locator('[data-sonner-toast]')
  await expect(toast).toBeVisible()
  await expect(tags).toHaveText(['Dutch'])

  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await openTags(page, 'Ann One')
  await option(page, 'Greek').click()
  await expect(toast).toHaveCount(0)
  await expect(option(page, 'Greek', true)).toBeVisible()
  await expect(message).toHaveCount(0)
  await page.keyboard.press('Escape')
  await saved(page)
  await page.reload()
  await expect(tags).toHaveText(['Dutch', 'Greek'])
})

test('after saves that failed, the tags are those that are saved', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tag Presses')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await giveTags(board, 'Ann One', 'Greek')
  await giveTags(board, 'Nobody', 'Dutch')
  await page.reload()
  const tags = tagsIn(card(page, 'Ann One'))
  await openTags(page, 'Ann One')
  const message = picker(page, 'Ann One').getByRole('alert')
  /** Presses a tag again and again, before the first save has failed. */
  const press = async (tag: string, has: boolean, times: number) => {
    const sending = await holdSending(page)
    for (let time = 1; time <= times; time++) {
      await option(page, tag).click()
      await expect(option(page, tag, time % 2 ? !has : has)).toBeVisible()
    }
    const failed: string[] = []
    page.on('requestfailed', (request) => {
      if (request.method() === 'POST') failed.push(request.url())
    })
    sending.fail()
    await expect.poll(() => failed.length).toBe(times)
    page.removeAllListeners('requestfailed')
    await expect(message).toBeVisible()
    await expect(option(page, tag, has)).toBeVisible()
    await expect(tags).toHaveText(['Greek'])
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  }
  await press('Dutch', false, 2)
  await press('Greek', true, 2)
  await press('Dutch', false, 3)
  await press('Greek', true, 3)

  // The first is saved, and the second is not.
  const release = Promise.withResolvers<void>()
  let sent = 0
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'GET') return route.continue()
    if (++sent === 2) return route.abort()
    await release.promise
    await route.continue()
  })
  await option(page, 'Dutch', false).click()
  await option(page, 'Dutch', true).click()
  await expect(option(page, 'Dutch', false)).toBeVisible()
  release.resolve()
  await expect(message).toBeVisible()
  await expect(option(page, 'Dutch', true)).toBeVisible()
  await expect(tags).toHaveText(['Greek', 'Dutch'])
  await page.keyboard.press('Escape')
  await saved(page)
  await page.reload()
  await expect(tags).toHaveText(['Greek', 'Dutch'])
})

/** How much of the last tag in view shows, and the room below it. */
const endOfList = (page: Page) =>
  page.getByRole('listbox').evaluate((list) => {
    const { bottom } = list.getBoundingClientRect()
    const rows = [...list.children].map((child) =>
      child.getBoundingClientRect(),
    )
    const last = rows.filter(({ top }) => top < bottom).at(-1)!
    return {
      hidden: rows.length - rows.indexOf(last) - 1,
      shows: Math.min(1, (bottom - last.top) / last.height),
      below: bottom - last.bottom,
    }
  })
const expectCut = (page: Page) =>
  expect(async () => {
    const { shows } = await endOfList(page)
    expect(shows).toBeGreaterThan(0.25)
    expect(shows).toBeLessThan(0.75)
  }).toPass({ timeout: 5000 })
/** With only the space at the end of the list. */
const expectWhole = (page: Page) =>
  expect(async () => {
    const { hidden, shows, below } = await endOfList(page)
    expect([hidden, shows]).toEqual([0, 1])
    expect(below).toBeCloseTo(6, 0)
  }).toPass({ timeout: 5000 })

test('a list with more tags than it shows ends halfway a tag', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tag Halves')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  const add = (from: number, to: number) =>
    giveTags(
      board,
      'Nobody',
      ...Array.from({ length: to - from }, (_, at) => `Tag ${from + at + 1}`),
    )

  // On a page with the button near the top, so that the window limits the list.
  await page.getByRole('link', { name: 'Ann One', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Ann One', level: 1 }),
  ).toBeVisible()
  await add(0, 2)
  await page.reload()
  await openTags(page, 'Ann One')
  await expect(options(page)).toHaveCount(2)
  await expectWhole(page)

  await add(2, 5)
  await page.reload()
  await openTags(page, 'Ann One')
  await expect(options(page)).toHaveCount(5)
  const list = (await picker(page, 'Ann One').boundingBox())!
  // Just enough room for all of them, and just not.
  const low = Math.ceil(list.y + list.height + 8)
  await page.setViewportSize({ width: 1280, height: low })
  await expectWhole(page)
  await page.setViewportSize({ width: 1280, height: low - 4 })
  await expectCut(page)

  await add(5, 12)
  for (const [width, height] of [
    [1280, 800],
    [375, 812],
    [375, 560],
    [1280, low],
    [1280, low + 20],
    [1280, low + 40],
  ] as const) {
    await test.step(`${width}x${height}`, async () => {
      await page.setViewportSize({ width, height })
      await page.reload()
      await openTags(page, 'Ann One')
      await expect(options(page)).toHaveCount(12)
      await expectCut(page)
      expect(
        (await picker(page, 'Ann One').boundingBox())!.height,
      ).toBeLessThanOrEqual(392)
    })
  }

  // Also below an error.
  const sending = await holdSending(page)
  sending.fail()
  await option(page, 'Tag 1').click()
  await expect(picker(page, 'Ann One').getByRole('alert')).toBeVisible()
  await expectCut(page)
})

test('a list with long names ends in the middle of a tag too', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tag Lines')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  const long = (from: number, to: number) =>
    Array.from(
      { length: to - from },
      (_, at) => `Knows how to run a busy kitchen alone ${from + at + 1}`,
    )
  /** Opens the list again, with this many tags. */
  const open = async (count: number) => {
    await page.reload()
    await openTags(page, 'Ann One')
    await expect(options(page)).toHaveCount(count)
  }
  /** Of a tag that takes two lines. */
  const expectTwoLines = async () =>
    expect((await options(page).nth(1).boundingBox())!.height).toBe(60)
  await page.getByRole('link', { name: 'Ann One', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Ann One', level: 1 }),
  ).toBeVisible()

  await giveTags(board, 'Nobody', 'Dutch', ...long(0, 1))
  await open(2)
  await expectTwoLines()
  await expectWhole(page)

  // Few enough for the room if each took one line.
  await giveTags(board, 'Nobody', ...long(1, 6))
  await open(7)
  const { y } = (await picker(page, 'Ann One').boundingBox())!
  const low = Math.round(y + 385)
  await page.setViewportSize({ width: 1280, height: low })
  await expectCut(page)
  await open(7)
  await expectCut(page)

  await giveTags(board, 'Nobody', 'Greek', 'Danish', ...long(6, 9))
  for (const [width, height] of [
    [1280, 800],
    [375, 812],
    [1280, low],
  ] as const) {
    await test.step(`${width}x${height}`, async () => {
      await page.setViewportSize({ width, height })
      await open(12)
      await expectTwoLines()
      await expectCut(page)
    })
  }
  // While it is open, lower and higher again.
  for (const less of [20, 40, 60, 80, 100, 50, 0]) {
    await test.step(`${less} lower`, async () => {
      await page.setViewportSize({ width: 1280, height: low - less })
      await expect
        .poll(async () => {
          const box = (await picker(page, 'Ann One').boundingBox())!
          const room = low - less - 8 - (box.y + box.height)
          // No more room is left than half a tag takes.
          return room >= 0 && room < 44
        })
        .toBe(true)
      await expectCut(page)
    })
  }

  // An error that takes fewer lines in a wider window.
  const taken = 'a busy kitchen alone'
  await giveTags(board, 'Nobody', taken)
  await queryDatabase(
    'open',
    `update tag set archived = true from job
     where tag.organization_id = job.organization_id and job.id = $1
       and tag.name = $2`,
    [board.split('/')[3]!, taken],
  )
  await page.setViewportSize({ width: 320, height: 700 })
  await open(12)
  await field(page).fill(taken)
  await option(page, `Add "${taken}"`).click()
  const error = picker(page, 'Ann One').getByRole('alert')
  await expect(error).toBeVisible()
  await page.getByRole('listbox').evaluate((list) => list.scrollTo(0, 0))
  await expectCut(page)
  const errorHeight = async () => (await error.boundingBox())!.height
  const high = await errorHeight()
  await page.setViewportSize({ width: 640, height: 700 })
  await expect.poll(errorHeight).toBeLessThan(high)
  await expectCut(page)
  await page.setViewportSize({ width: 320, height: 700 })
  await expect.poll(errorHeight).toBe(high)
  await expectCut(page)
})

test('the list opens where it has room, and keeps that side', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tag Room')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  const tags = Array.from({ length: 9 }, (_, index) => `Tag ${index + 1}`)
  await giveTags(board, 'Nobody', ...tags)
  // Little room below the button, and more above.
  await page.reload()
  const { y, height } = (await button(page, 'Ann One').boundingBox())!
  await page.setViewportSize({
    width: 1280,
    height: Math.round(y + height + 200),
  })
  await saved(page)
  /** With all its height in the window. The place follows the size a moment
   * later. */
  const expectAbove = (atLeast = 0) =>
    expect(async () => {
      const list = (await picker(page, 'Ann One').boundingBox())!
      const at = (await button(page, 'Ann One').boundingBox())!
      expect(list.y).toBeGreaterThanOrEqual(0)
      expect(list.y + list.height).toBeLessThanOrEqual(at.y)
      expect(list.height).toBeGreaterThan(atLeast)
    }).toPass({ timeout: 5000 })

  // The answer comes when the list is open already.
  const release = await holdReload(page)
  await openTags(page, 'Ann One')
  await expect(picker(page, 'Ann One')).toContainText('Loading…')
  await expectAbove()
  release()
  await expect(options(page)).toHaveCount(9)
  await expectAbove(300)

  await field(page).fill('Tag 9')
  await expect(options(page)).toHaveCount(1)
  await expectAbove()
  await field(page).fill('')
  await expect(options(page)).toHaveCount(9)
  await expectAbove(300)
})

test('a message does not cover the open list', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tag Messages')
  const board = await createBoard(page, 'Cook', {
    // Ann is at the top of a page that is longer than the window.
    Applied: [...'BCDEFGHIJKLMNOPQRST', 'Ann One'],
  })
  const tags = Array.from({ length: 9 }, (_, index) => `Tag ${index + 1}`)
  await giveTags(board, 'Nobody', ...tags)
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto(`${board}?view=table`)
  await page.getByLabel('Select Ann One').check()
  await page.getByRole('button', { name: 'Add tag…' }).click()
  await option(page, 'Tag 1').click()
  const message = page.locator('[data-sonner-toast]')
  await expect(message).toContainText('1 candidate tagged Tag 1')
  // It stays while the pointer is on it.
  await message.hover()
  // Little room above it, or the list opens there. Playwright leaves it low in the
  // window when the page was not ready for the first press.
  await button(page, 'Ann One').evaluate((node) =>
    node.scrollIntoView({ block: 'center' }),
  )
  // Just enough room for the list below the button, down to the message.
  const { y: from, height } = (await button(page, 'Ann One').boundingBox())!
  await page.setViewportSize({
    width: 375,
    height: Math.round(from + height + 404),
  })
  await button(page, 'Ann One').press('Enter')
  await expect(field(page)).toBeFocused()
  await expect(options(page)).toHaveCount(9)
  const over = (await message.boundingBox())!
  const [x, y] = [over.x + over.width / 2, over.y + 5]
  const list = (await page.getByRole('listbox').boundingBox())!
  expect(list.y).toBeLessThan(y)
  expect(list.y + list.height).toBeGreaterThan(y)
  // A press there chooses a tag.
  await page.mouse.click(x, y)
  await expect(field(page)).toBeFocused()
  await expect(
    page.getByRole('listbox').getByRole('option', { selected: true }),
  ).toHaveCount(2)
})

test('says when the tags cannot be loaded, and tries again', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tag Offline')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await giveTags(board, 'Nobody', 'Dutch')
  await page.reload()
  await expect(button(page, 'Ann One')).toBeEnabled()
  await page.context().setOffline(true)
  await openTags(page, 'Ann One')
  await expect(page.getByText('The tags could not be loaded.')).toBeVisible()
  await page.context().setOffline(false)
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(option(page, 'Dutch')).toBeVisible()
  await expect(field(page)).toBeFocused()
})

test('an answer from before a change does not bring the old tags back', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tag Races')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await giveTags(board, 'Ann One', 'Dutch')
  await page.reload()
  await openTags(page, 'Ann One')
  const sending = await holdSending(page)
  await option(page, 'Dutch', true).click()
  await expect(tagsIn(card(page, 'Ann One'))).toHaveCount(0)
  await page.keyboard.press('Escape')

  // The next page asks before the change is saved, and gets its answer after.
  const answered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let caught = false
  await page.route('**/_serverFn/**', async (route) => {
    if (caught || route.request().method() !== 'GET') return route.fallback()
    caught = true
    const response = await route.fetch()
    answered.resolve()
    await release.promise
    await route.fulfill({ response })
  })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await answered.promise
  const done = page.waitForResponse(
    (response) => response.request().method() === 'POST',
  )
  sending.release()
  await done
  release.resolve()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  await expect(tagsIn(page)).toHaveCount(0)
})

test('an archived tag stays on who has it, and a new name shows', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tag Archive')
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two'],
  })
  await giveTags(board, 'Ann One', 'Dutch', 'Greek')
  await page.goto('/settings/tags')
  await page.getByRole('button', { name: 'Rename Greek' }).click()
  await page.getByLabel('New name for Greek').fill('Speaks Greek')
  await page.keyboard.press('Enter')
  await expect(
    page.getByText('Greek is now called Speaks Greek.'),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Archive Dutch' }).click()
  await expect(page.getByText('Dutch archived.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Delete Dutch' })).toHaveCount(
    0,
  )

  await page.goto('/dashboard/candidates')
  await openNewFilter(page, 'Tags')
  await expect(page.getByRole('menuitemcheckbox')).toHaveText([
    'Speaks Greek',
    'Dutch (archived)',
  ])
  await page.keyboard.press('Escape')
  await openTags(page, 'Ben Two')
  await expect(options(page)).toHaveText(['Speaks Greek'])
  await field(page).fill('dutch')
  await field(page).press('Enter')
  await expect(
    page.getByText(
      'There is already an archived tag called "Dutch". An owner or admin can restore it in Settings.',
    ),
  ).toBeVisible()
  await expect(field(page)).toHaveValue('dutch')
  await page.keyboard.press('Escape')

  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByText('Personal data')).toBeVisible()
  await expect(tagsIn(page)).toHaveText(['Speaks Greek', 'Dutch'])
  await openTags(page, 'Ann One')
  await option(page, 'Dutch', true).click()
  await expect(option(page, 'Dutch')).toHaveCount(0)
  await expect(tagsIn(page)).toHaveText(['Speaks Greek'])
})

test('Can review sees the tags, and no button to change them', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tag Readers')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await giveTags(board, 'Ann One', 'Dutch')
  await shareJobs('Tag Readers')
  const setRole = (role: string) =>
    queryDatabase(
      'open',
      `update job_member set role = $2 from member
       where job_id = $1 and member.user_id = job_member.user_id
         and member.role = 'member'`,
      [board.split('/')[3]!, role],
    )
  await setRole('can_review')
  for (const path of [board, `${board}?view=table`, '/dashboard/candidates']) {
    await mia.goto(path)
    await expect(tagsIn(mia)).toHaveText(['Dutch'])
    await expect(button(mia, 'Ann One')).toHaveCount(0)
    await expect(mia.getByRole('button', { name: 'Add tag…' })).toHaveCount(0)
  }
  await mia.goto(board)
  await mia.getByRole('link', { name: 'Ann One' }).click()
  await expect(mia.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  await expect(tagsIn(mia)).toHaveText(['Dutch'])
  await expect(button(mia, 'Ann One')).toHaveCount(0)

  // Their role changes while the page is open.
  await setRole('can_hire')
  await mia.reload()
  await openTags(mia, 'Ann One')
  await setRole('can_review')
  await option(mia, 'Dutch', true).click()
  await expect(
    mia.getByText('Your role on this job does not allow this.'),
  ).toBeVisible()
  await expect(tagsIn(mia)).toHaveText(['Dutch'])
  await mia.keyboard.press('Escape')
  await expect(button(mia, 'Ann One')).toHaveCount(0)
  await expect(mia.getByRole('heading', { name: 'Ann One' })).toBeFocused()
})

test('Next closes the list, and shows the tags of the next person', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tag Steps')
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two'],
  })
  await giveTags(board, 'Ann One', 'Dutch')
  await giveTags(board, 'Ben Two', 'Greek')
  await page.reload()
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(tagsIn(page)).toHaveText(['Dutch'])
  await openTags(page, 'Ann One')
  await page
    .getByRole('button', { name: 'Next candidate' })
    .evaluate((next: HTMLElement) => next.click())
  await expect(page.getByRole('heading', { name: 'Ben Two' })).toBeVisible()
  await expect(field(page)).toHaveCount(0)
  await expect(tagsIn(page)).toHaveText(['Greek'])
})

test('long names and many tags fit a phone', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tag Widths')
  const long = 'Wolfeschlegelsteinhausenbergerdorffxyz'
  const board = await createBoard(page, 'Cook', { Applied: [long] })
  const word = 'x'.repeat(60)
  await giveTags(board, long, word, 'Dutch', 'Greek', 'Danish', 'French')
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto(board)
  // The hidden names are there for a screen reader.
  await expect(tagsIn(card(page, long))).toHaveText([
    word,
    'Dutch',
    'Greek',
    '+2Danish, French',
  ])
  expect(
    await card(page, long).evaluate((e) => e.scrollWidth - e.clientWidth),
  ).toBeLessThanOrEqual(0)
  expect(await sideways(page)).toBeLessThanOrEqual(0)
  await page.getByRole('link', { name: long }).click()
  await expect(tagsIn(page)).toHaveCount(5)
  expect(await sideways(page)).toBeLessThanOrEqual(0)
  await openTags(page, long)
  expect(await sideways(page)).toBeLessThanOrEqual(0)
  const box = (await picker(page, long).boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(375)
  await page.keyboard.press('Escape')
  await page.getByRole('link', { name: /see all applications/ }).click()
  await expect(page.getByText('Personal data')).toBeVisible()
  await expect(tagsIn(page)).toHaveCount(5)
  for (const path of [
    undefined,
    '/settings/tags',
    '/dashboard/candidates',
    `${board}?view=table`,
  ]) {
    if (path) await page.goto(path)
    await expect(page.getByText(word).first()).toBeAttached()
    expect(await sideways(page), path).toBeLessThanOrEqual(0)
  }
})

test('the menu of the pool shows which of two similar tags is chosen', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tag Alike')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await giveTags(board, 'Ann One', 'Speaks German', 'Speaks Dutch')
  const long = 'Open to relocation'
  await giveTags(board, 'Ann One', long)
  await queryDatabase(
    'open',
    `update candidate set pooled_at = now() from application
     where candidate_id = candidate.id and job_id = $1`,
    [board.split('/')[3]!],
  )
  /** Whether the menu has room for a text. */
  const fits = (text: string) =>
    poolFilter(page).evaluate((menu, content) => {
      const { font, paddingLeft, paddingRight } = getComputedStyle(menu)
      const context = document.createElement('canvas').getContext('2d')!
      context.font = font
      return (
        context.measureText(content).width <=
        menu.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight)
      )
    }, text)
  await page.goto('/dashboard/candidates?view=pool')
  await saved(page)
  await expect(poolFilter(page)).not.toHaveAttribute('title')
  for (const [width, atLeast] of [
    [360, 140],
    [375, 140],
    [768, 240],
    [1024, 240],
    [1280, 240],
    [1920, 240],
  ] as const) {
    await page.setViewportSize({ width, height: 800 })
    for (const name of ['Speaks German', 'Speaks Dutch']) {
      await poolFilter(page).selectOption(name)
      await expect(poolFilter(page)).toHaveAttribute('title', name)
      const box = (await poolFilter(page).boundingBox())!
      expect(box.width).toBeGreaterThanOrEqual(atLeast)
      // The first letter that differs is in view.
      expect(await fits(atLeast === 240 ? name : `${name.slice(0, 8)}…`)).toBe(
        true,
      )
    }
    if (atLeast === 240) {
      await poolFilter(page).selectOption(long)
      expect(await fits(long)).toBe(true)
    }
    expect(await sideways(page)).toBeLessThanOrEqual(0)
  }
})

test('"Rename" stays clear of the number of people', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tag Numbers')
  const names = Array.from({ length: 12 }, (_, at) => `Person ${at + 1}`)
  const board = await createBoard(page, 'Cook', { Applied: names })
  for (const name of names) await giveTags(board, name, 'Dutch')
  await page.goto('/settings/tags')
  const rename = page.getByRole('button', { name: 'Rename Dutch' })
  await expect(rename).toBeEnabled()
  for (const width of [360, 375, 390, 639, 640, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    // With the keyboard, for its outline.
    await rename.focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(rename).toBeFocused()
    await expect(rename).toHaveCSS('outline-style', 'solid')
    const used = (await page.getByText('In use: 12').boundingBox())!
    const { outline, ...box } = await rename.evaluate((element) => {
      const { outlineOffset, outlineWidth } = getComputedStyle(element)
      const { x, y } = element.getBoundingClientRect()
      return {
        x,
        y,
        outline: parseFloat(outlineOffset) + parseFloat(outlineWidth),
      }
    })
    expect(outline).toBe(5)
    if (box.y - outline < used.y + used.height) {
      expect(box.x - outline).toBeGreaterThanOrEqual(used.x + used.width)
    }
  }
})

test('the search finds the settings page', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tag Search')
  await page.getByRole('button', { name: /^Search/ }).click()
  await page.keyboard.type('tags')
  await page.getByRole('option', { name: /Tags/ }).click()
  await expect(page).toHaveURL('/settings/tags')
})
