import type { Locator, Page } from '@playwright/test'
import {
  chooseDepartment,
  chooseLocation,
  createBoard,
  createCompany,
  createDraft,
  expect,
  fillJobTitle,
  fillSignUp,
  holdScripts,
  invite,
  newVisitor,
  publishDraft,
  publishJob,
  queryDatabase,
  signIn,
  signUpWithCompany,
  test,
  uniqueEmail,
  withoutSample,
} from './fixtures.ts'

const title = (page: Page) => page.getByLabel('Job title')
const save = (page: Page) =>
  page.getByRole('button', { name: /^Save (draft|changes)$/ })
const discard = (page: Page) => page.getByRole('button', { name: 'Discard' })
const note = (page: Page) => page.getByText('You have unsaved changes.')

/** Opens a page and changes it before any of its scripts have run. */
async function openEarly(
  page: Page,
  path: string,
  change: () => Promise<void>,
) {
  const release = await holdScripts(page)
  // The page only counts as loaded once its scripts have run.
  await page.goto(path, { waitUntil: 'commit' })
  await change()
  await expect(save(page)).toBeDisabled()
  await release()
  await ready(page)
}

/** The list of zones is filled in once React is ready. */
const ready = (page: Page) =>
  expect(page.getByLabel('Time zone').getByRole('option').nth(5)).toBeAttached()

async function expectUnsaved(page: Page) {
  await expect(save(page)).toBeEnabled()
  await expect(discard(page)).toBeVisible()
  await expect(note(page)).toBeVisible()
}

async function expectNothingToSave(page: Page) {
  await expect(save(page)).toBeDisabled()
  await expect(discard(page)).toHaveCount(0)
  await expect(note(page)).toHaveCount(0)
}

test('a title typed before a new job is ready counts as a change', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Early Birds')
  const open = () =>
    openEarly(page, '/dashboard/jobs/new', () => fillJobTitle(page, 'Baker'))

  await open()
  await expect(title(page)).toHaveValue('Baker')
  await expectUnsaved(page)
  // Leaving asks first.
  const asked = page.waitForEvent('dialog')
  const leaving = page.getByRole('link', { name: 'All jobs' }).click()
  const dialog = await asked
  expect(dialog.message()).toBe(
    'You have unsaved changes. Leave without saving?',
  )
  await dialog.dismiss()
  await leaving
  await expect(page).toHaveURL('/dashboard/jobs/new')
  await discard(page).click()
  await expect(title(page)).toHaveValue('')
  await expectNothingToSave(page)

  await open()
  await save(page).click()
  await expect(page.getByRole('heading', { name: 'Baker' })).toBeVisible()
  await expect(title(page)).toHaveValue('Baker')
})

test('a change made before an existing job is ready counts too', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Early Edits')
  await createDraft(page, 'Baker', 'Bread')
  const path = new URL(page.url()).pathname

  await openEarly(page, path, () => title(page).fill('Chef'))
  await expect(title(page)).toHaveValue('Chef')
  await expectUnsaved(page)
  await title(page).fill('Baker')
  await expectNothingToSave(page)
  await title(page).fill('Chef')
  await discard(page).click()
  await expect(title(page)).toHaveValue('Baker')
  await expectNothingToSave(page)

  const employment = page.getByLabel('Employment')
  await openEarly(page, path, async () => {
    await employment.selectOption('Contract')
  })
  await expect(employment).toHaveValue('contract')
  await expectUnsaved(page)
  await employment.selectOption('Full-time')
  await expectNothingToSave(page)

  const experience = page.getByLabel('Experience level')
  await openEarly(page, path, async () => {
    await experience.selectOption('Mid level')
  })
  await expect(experience).toHaveValue('mid')
  await expectUnsaved(page)
  await experience.selectOption('Not specified')
  await expectNothingToSave(page)

  const date = page.getByLabel('Date', { exact: true })
  await openEarly(page, path, () => date.fill('2099-01-31'))
  await expect(date).toHaveValue('2099-01-31')
  await expectUnsaved(page)
  await discard(page).click()
  await expect(date).toHaveValue('')
  await expectNothingToSave(page)
})

test('early choices of salary and visibility count too', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Early Choices')
  await createDraft(page, 'Baker', 'Bread')
  const path = new URL(page.url()).pathname
  const from = page.getByLabel('From')
  const currency = page.getByLabel('Currency')
  const period = page.getByLabel('Period')
  const unlisted = page.getByRole('radio', { name: /^Unlisted/ })
  const isPublic = page.getByRole('radio', { name: /^Public/ })

  await openEarly(page, path, () => from.fill('28k'))
  await expect(from).toHaveValue('28k')
  await expect(page.getByText('From $28,000 per year')).toBeVisible()
  await expectUnsaved(page)
  await from.fill('')
  await expectNothingToSave(page)

  for (const [menu, early, before] of [
    [currency, 'EUR', 'USD'],
    [period, 'month', 'year'],
  ] as const) {
    await openEarly(page, path, async () => {
      await menu.selectOption(early)
    })
    await expect(menu).toHaveValue(early)
    await expectUnsaved(page)
    await menu.selectOption(before)
    await expectNothingToSave(page)
  }

  await openEarly(page, path, () => unlisted.check())
  await expect(unlisted).toBeChecked()
  await expectUnsaved(page)
  await isPublic.check()
  await expectNothingToSave(page)

  const all = async () => {
    await from.fill('1,500')
    await currency.selectOption('EUR')
    await period.selectOption('month')
    await unlisted.check()
  }
  await openEarly(page, path, all)
  await discard(page).click()
  await expect(from).toHaveValue('')
  await expect(currency).toHaveValue('USD')
  await expect(period).toHaveValue('year')
  await expect(isPublic).toBeChecked()
  await expectNothingToSave(page)

  await openEarly(page, path, all)
  await expect(page.getByText('From €1,500 per month')).toBeVisible()
  await save(page).click()
  await expect(page.getByText('Changes saved')).toBeVisible()
  await expectNothingToSave(page)
  await page.reload()
  await ready(page)
  await expect(from).toHaveValue('1,500')
  await expect(currency).toHaveValue('EUR')
  await expect(period).toHaveValue('month')
  await expect(unlisted).toBeChecked()
  await expectNothingToSave(page)
})

test('an early choice of the time zone counts too', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Early Zones')
  await createDraft(page, 'Baker', 'Bread')
  const path = new URL(page.url()).pathname
  await queryDatabase(
    'open',
    `update job set closes_at = '2099-01-31T18:29Z',
       closes_at_time_zone = 'America/New_York' where id = $1`,
    [path.match(/jobs\/([0-9a-f-]{36})/)![1]!],
  )
  const zone = page.getByLabel('Time zone')
  const early = async () => {
    await zone.selectOption('UTC')
  }
  await openEarly(page, path, early)
  await expect(zone).toHaveValue('UTC')
  await expectUnsaved(page)
  await zone.selectOption('America/New_York')
  await expectNothingToSave(page)

  await openEarly(page, path, early)
  await discard(page).click()
  await expect(zone).toHaveValue('America/New_York')
  await expectNothingToSave(page)
})

/** The stylesheet can come after the text, and changes the place of everything. */
const styled = (page: Page) =>
  page.waitForFunction(() => {
    const links = document.querySelectorAll<HTMLLinkElement>(
      'link[rel="stylesheet"]',
    )
    return links.length > 0 && [...links].every(({ sheet }) => sheet)
  })

const scrollTop = (page: Page) => page.evaluate(() => Math.round(scrollY))
const scrollDown = async (page: Page, to = 400) => {
  await styled(page)
  // Until the whole page has arrived there may be nothing to scroll.
  await expect(async () => {
    await page.evaluate((top) => scrollTo(0, top), to)
    await page.waitForTimeout(100)
    expect(await scrollTop(page)).toBe(to)
  }).toPass()
}

test('a page stays where someone scrolled to before it was ready', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 500 })
  await signUpWithCompany(page, 'Owner', 'Early Scroll')
  await createDraft(page, 'Baker', 'Bread')
  const path = new URL(page.url()).pathname

  await openEarly(page, path, () => scrollDown(page))
  // The router scrolls right after the page is ready.
  await page.waitForTimeout(300)
  expect(await scrollTop(page)).toBe(400)
  // That place is remembered, without scrolling again.
  await page.reload()
  await ready(page)
  await page.waitForTimeout(300)
  expect(await scrollTop(page)).toBe(400)

  // The reports are no form.
  const release = await holdScripts(page)
  await page.goto('/dashboard/reports', { waitUntil: 'commit' })
  await expect(page.getByRole('heading', { name: 'Sources' })).toBeVisible()
  await scrollDown(page)
  await release()
  await page.waitForTimeout(500)
  expect(await scrollTop(page)).toBe(400)
  // Another page starts at the top, and Back returns to the old place.
  // Playwright's own click would first scroll to the link.
  await page
    .locator('a[href="/dashboard/jobs"]')
    .first()
    .evaluate((link: HTMLElement) => link.click())
  await expect(page).toHaveURL('/dashboard/jobs')
  await expect(
    page.getByRole('heading', { name: 'Jobs', exact: true }),
  ).toBeVisible()
  await expect.poll(() => scrollTop(page)).toBe(0)
  await page.goBack()
  await expect(page.getByRole('heading', { name: 'Sources' })).toBeVisible()
  await expect.poll(() => scrollTop(page)).toBe(400)
})

for (const anchoring of ['none', 'auto']) {
  test(`an early choice of who can find a job stays in place, with scroll anchoring ${anchoring}`, async ({
    page,
  }) => {
    test.slow()
    await signUpWithCompany(page, 'Owner', `Early Places ${anchoring}`)
    await createDraft(page, 'Baker', 'Bread')
    await chooseLocation(page, 'Rome')
    await save(page).click()
    await expect(page.getByText('Changes saved')).toBeVisible()
    const path = new URL(page.url()).pathname
    const id = path.match(/jobs\/([0-9a-f-]{36})/)![1]!
    const locationNote = page.getByText('A full address improves visibility.')
    const radios = page
      .getByRole('group', { name: 'Visibility' })
      .getByRole('radio')
    /** Where both are in the window, once the page has stopped moving. */
    const places = () =>
      radios.evaluateAll(async (nodes) => {
        for (let frame = 0; frame < 3; frame++) {
          await new Promise(requestAnimationFrame)
        }
        return nodes.map((node) => node.getBoundingClientRect().top)
      })
    for (const [saved, name, notes] of [
      ['public', /^Unlisted/, 0],
      ['unlisted', /^Public/, 1],
    ] as const) {
      await queryDatabase(
        'open',
        'update job set visibility = $2 where id = $1',
        [id, saved],
      )
      const choice = page.getByRole('radio', { name })
      for (const [width, height, place] of [
        [1280, 720, 400],
        [375, 720, 400],
        // With the note in sight, Chrome holds what is above it in place.
        [1280, 1050, 720],
      ] as const) {
        await page.setViewportSize({ width, height })
        let before: number[] = []
        const choose = async () => {
          await styled(page)
          // Chrome goes by the body, not by the root.
          await page.evaluate(async (value) => {
            await document.fonts.ready
            document.body.style.setProperty('overflow-anchor', value)
          }, anchoring)
          await expect(locationNote).toHaveCount(1 - notes)
          // Until the whole page has arrived there may be nothing to scroll.
          await expect(async () => {
            await choice.evaluate((node, to) => {
              scrollBy(0, node.getBoundingClientRect().top - to)
            }, place)
            const top = await choice.evaluate(
              (node) => node.getBoundingClientRect().top,
            )
            expect(Math.abs(top - place)).toBeLessThanOrEqual(1)
          }).toPass()
          await choice.click()
          before = await places()
        }
        await openEarly(page, path, choose)
        await expect(locationNote).toHaveCount(notes)
        await expect(choice).toBeChecked()
        await expectUnsaved(page)
        // The page scrolls by whole pixels, and the note is not that high.
        for (const [index, now] of (await places()).entries()) {
          expect(Math.abs(now - before[index]!)).toBeLessThanOrEqual(1)
        }

        // Someone who is at the fields above by then stays there.
        await openEarly(page, path, async () => {
          await choose()
          await scrollDown(page, 0)
        })
        await expect(locationNote).toHaveCount(notes)
        await expectUnsaved(page)
        await places()
        expect(await scrollTop(page)).toBe(0)
      }
    }
  })
}

/** The page stays where it is once everything on it is there. */
async function expectPlace(page: Page, place: number) {
  await page.waitForTimeout(500)
  expect(Math.abs((await scrollTop(page)) - place)).toBeLessThanOrEqual(5)
}

/** Reloads twice, and goes to the Jobs page and back, from the middle and from
 * the bottom of a page. */
async function expectToReturn(page: Page, isReady: () => Promise<void>) {
  const wide = page.viewportSize()!.width
  for (const part of [0.5, 1]) {
    await page.evaluate((share) => {
      scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * share)
    }, part)
    await page.waitForTimeout(100)
    const place = await scrollTop(page)
    expect(place, `at ${wide}px`).toBeGreaterThan(300)
    for (let times = 0; times < 2; times++) {
      await page.reload()
      await isReady()
      await expectPlace(page, place)
    }
    await page
      .locator('a[href="/dashboard/jobs"]')
      .first()
      .evaluate((link: HTMLElement) => link.click())
    await expect(
      page.getByRole('heading', { name: 'Jobs', exact: true }),
    ).toBeVisible()
    await expect.poll(() => scrollTop(page)).toBe(0)
    await page.goBack()
    await isReady()
    await expectPlace(page, place)
  }
}

const sizes = [
  { width: 1280, height: 720 },
  { width: 375, height: 667 },
]

test('a long description comes back to the old place', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Long Reads')
  await createDraft(page, 'Baker', 'Bread')
  const path = new URL(page.url()).pathname
  const text = Array.from(
    { length: 25 },
    (_, n) =>
      `<h2>Part ${n}</h2><p>${'We bake bread before the sun comes up. '.repeat(6)}</p><p></p><ul><li><p>Flour</p></li><li><p><strong>Water</strong> and ${'x'.repeat(90)}</p></li></ul>`,
  ).join('')
  await queryDatabase('open', 'update job set description = $2 where id = $1', [
    path.match(/jobs\/([0-9a-f-]{36})/)![1]!,
    text,
  ])
  const editor = page.getByRole('textbox', { name: 'Description' })
  const isReady = async () => {
    await expect(editor).toBeAttached()
    await expect(editor.getByText('Part 24')).toBeAttached()
  }
  for (const size of sizes) {
    await page.setViewportSize(size)
    await page.goto(path)
    await isReady()
    await expectNothingToSave(page)
    await expectToReturn(page, isReady)

    // Nothing moves when the editor takes the place of the text.
    const release = await holdScripts(page)
    await page.goto(path, { waitUntil: 'commit' })
    await expect(page.getByText('Part 24')).toBeAttached()
    await expect(editor).toHaveCount(0)
    await scrollDown(page, 2000)
    const height = () =>
      page.evaluate(() => document.documentElement.scrollHeight)
    const before = await height()
    await release()
    await isReady()
    await expectPlace(page, 2000)
    expect(Math.abs((await height()) - before)).toBeLessThanOrEqual(5)
    await expectNothingToSave(page)
  }
})

test('the lines of a description break in the same places from the start', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Even Lines')
  await createDraft(page, 'Baker', 'Bread')
  const path = new URL(page.url()).pathname
  const words =
    'We bake bread for the whole town and start long before the sun comes up so you should like quiet mornings'.split(
      ' ',
    )
  // Paragraphs of many lengths: some of their lines are exactly full.
  const description = (space: string) =>
    Array.from({ length: 80 }, (_, n) => {
      const text = Array.from(
        { length: 12 + (n % 17) },
        (__, k) => words[(n * 5 + k * (1 + (n % 3))) % words.length],
      )
      return `<p>${text.join(space)}.</p>`
    }).join('') + '<p>The end</p>'
  const editor = page.getByRole('textbox', { name: 'Description' })
  const height = () =>
    page.evaluate(() => document.documentElement.scrollHeight)
  for (const space of [' ', '  ']) {
    await queryDatabase(
      'open',
      'update job set description = $2 where id = $1',
      [path.match(/jobs\/([0-9a-f-]{36})/)![1]!, description(space)],
    )
    for (const width of [390, 375, 1280]) {
      await page.setViewportSize({ width, height: 667 })
      const release = await holdScripts(page)
      await page.goto(path, { waitUntil: 'commit' })
      await expect(page.getByText('The end')).toBeAttached()
      await expect(editor).toHaveCount(0)
      await scrollDown(page, 1500)
      const before = await height()
      await release()
      await expect(editor.getByText('The end')).toBeAttached()
      await expectPlace(page, 1500)
      expect(
        Math.abs((await height()) - before),
        `at ${width}px`,
      ).toBeLessThanOrEqual(5)
      await expectNothingToSave(page)
    }
  }
})

test('Home comes back to the old place', async ({
  page: owner,
  browser,
  baseURL,
}) => {
  test.slow()
  await signUpWithCompany(owner, 'Owner', 'Full Weeks')
  const board = await createBoard(owner, 'Baker', {
    Interview: Array.from({ length: 24 }, (_, n) => `Person ${n + 10}`),
  })
  // Four a day, of which two are on the day before in UTC.
  await queryDatabase(
    'open',
    `with planned as (
     insert into interview (organization_id, application_id, starts_at,
       duration_minutes, time_zone, location_or_link, created_by)
     select application.organization_id, application.id,
       date_trunc('day', now(), 'UTC') + interval '2 days 22 hours'
         + (row_number() over (order by candidate.full_name) - 1) / 4
           * interval '1 day'
         + (row_number() over (order by candidate.full_name) - 1) % 4
           * interval '1 hour',
       30, 'UTC', 'Room 1', member.user_id
     from application
     join candidate on candidate.id = candidate_id
     join member on member.organization_id = application.organization_id
     join organization on organization.id = application.organization_id
     where organization.name = $1
     returning id, organization_id, created_by)
     insert into interview_interviewer (organization_id, interview_id, user_id)
     select organization_id, id, created_by from planned`,
    ['Full Weeks'],
  )
  const page = await newVisitor(browser, baseURL, 'Asia/Kolkata')
  await page.context().addCookies(await owner.context().cookies())
  const problems: string[] = []
  page.on('pageerror', (error) => problems.push(error.message))
  const later = page.getByRole('button', { name: 'Show later interviews' })
  // Not there while the days are still those in UTC, of which it shows more.
  const isReady = () => expect(later).toBeAttached()

  for (const size of sizes) {
    await page.setViewportSize(size)
    await page.goto('/dashboard')
    await isReady()
    await expectToReturn(page, isReady)

    const release = await holdScripts(page)
    await page.goto('/dashboard', { waitUntil: 'commit' })
    await scrollDown(page)
    // The times of another zone are not to be seen.
    await expect(page.getByText('Your upcoming interviews')).toBeHidden()
    await release()
    await isReady()
    await expect(page.getByText('Your upcoming interviews')).toBeVisible()
    await expectPlace(page, 400)
  }

  // Also without the first steps, which only this browser knows about.
  await page.getByRole('button', { name: 'Hide this list' }).click()
  await expectToReturn(page, isReady)

  // The last part has its room before its names are there.
  const recent = page.getByRole('region', { name: 'Recently viewed' })
  const links = recent.getByRole('link')
  const hold = { answer: Promise.resolve(), fails: false }
  await page.route(/_serverFn.*viewed/, async (route) => {
    await hold.answer
    await (hold.fails ? route.abort() : route.continue())
  })
  await page.goto(board)
  await page.getByRole('link', { name: 'Person 10' }).click()
  await expect(page.getByRole('heading', { name: 'Person 10' })).toBeVisible()
  /** Scrolls to the end of Home, and opens the last link there. */
  const leave = async () => {
    await expect(links).toHaveCount(2)
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight))
    await page.waitForTimeout(100)
    const place = await scrollTop(page)
    expect(place).toBeGreaterThan(1000)
    await links.last().click()
    await expect(page).not.toHaveURL('/dashboard')
    await expect(recent).toHaveCount(0)
    await expect.poll(() => scrollTop(page)).toBe(0)
    return place
  }
  for (const [index, size] of sizes.entries()) {
    await page.setViewportSize(size)
    await page.goto('/dashboard')
    let place = await leave()
    await page.goBack()
    await expect(links).toHaveCount(2)
    await expectPlace(page, place)
    await expect(links.last()).toBeInViewport({ ratio: 1 })

    place = await leave()
    const name = `Renamed ${index}`
    await queryDatabase(
      'open',
      `update candidate set full_name = $2 from application
       where candidate.id = candidate_id and job_id = $1
         and (full_name = 'Person 10' or full_name like 'Renamed%')`,
      [board.split('/')[3]!, name],
    )
    const slow = Promise.withResolvers<void>()
    hold.answer = slow.promise
    await page.goBack()
    await isReady()
    await expectPlace(page, place)
    await page.waitForTimeout(500)
    await expect(recent).toHaveCount(0)
    slow.resolve()
    await expect(recent).toBeVisible()
    await expect(recent).toContainText(name)
    await expectPlace(page, place)
    await expect(links.last()).toBeInViewport({ ratio: 1 })
  }

  // No empty room once it has given up.
  await leave()
  hold.fails = true
  await page.goBack()
  await isReady()
  const last = page.getByRole('main').locator('> :last-child')
  await expect(last).toBeEmpty()
  await expect(last).not.toBeEmpty({ timeout: 15_000 })
  await expect(recent).toHaveCount(0)
  expect(problems).toEqual([])
})

test('a link to a part of a page goes there', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 500 })
  await signUpWithCompany(page, 'Owner', 'Part Of Page')
  const address = await publishJob(page, 'Baker')
  const top = () =>
    page
      .locator('#apply')
      .evaluate((form) => Math.round(form.getBoundingClientRect().top))
  await page.goto(`${address}#apply`)
  await expect(
    page.getByRole('button', { name: 'Send application' }),
  ).toBeEnabled()
  await page.waitForTimeout(300)
  expect(await top()).toBeLessThan(100)
  expect(await scrollTop(page)).toBeGreaterThan(0)
})

test('a form nobody touched has nothing to save', async ({
  page: owner,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(owner, 'Owner', 'Late Risers')
  await createDraft(owner, 'Baker', 'Bread')
  const path = new URL(owner.url()).pathname
  // The same person, in a zone that the server does not know.
  const page = await newVisitor(browser, baseURL, 'Asia/Kolkata')
  await page.context().addCookies(await owner.context().cookies())

  const untouched = async (address: string) => {
    await page.goto(address)
    await ready(page)
    await expectNothingToSave(page)
  }
  await untouched('/dashboard/jobs/new')
  await untouched(path)
  await queryDatabase(
    'open',
    `update job set closes_at = '2099-01-31T18:29Z',
       closes_at_time_zone = 'America/New_York' where id = $1`,
    [path.match(/jobs\/([0-9a-f-]{36})/)![1]!],
  )
  await untouched(path)
  await expect(page.getByLabel('Date', { exact: true })).toHaveValue(
    '2099-01-31',
  )
})

test('an invitation can be accepted once the page is ready', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Early Joiners')
  const link = await invite(page, uniqueEmail('teammate'))
  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto(link)
  await visitor.getByRole('link', { name: 'Create an account' }).click()
  await fillSignUp(visitor, 'Teammate')
  const accept = visitor.getByRole('button', { name: 'Accept invitation' })
  await expect(accept).toBeEnabled()

  const release = await holdScripts(visitor)
  await visitor.goto(link, { waitUntil: 'commit' })
  await expect(accept).toBeDisabled()
  await release()
  await expect(accept).toBeEnabled()
  await accept.click()
  await expect(visitor.getByRole('heading', { name: 'Home' })).toBeVisible()
})

test('Sign out can be pressed once the page is ready', async ({
  page,
  browser,
  baseURL,
}) => {
  const signOut = (on: Page) =>
    on.getByRole('button', { name: 'Sign out', exact: true })
  const openHeld = async (on: Page, path: string) => {
    const release = await holdScripts(on)
    await on.goto(path, { waitUntil: 'commit' })
    await expect(signOut(on)).toBeDisabled()
    await release()
    await signOut(on).click()
  }

  const newcomer = await newVisitor(browser, baseURL)
  const email = uniqueEmail('newcomer')
  await newcomer.goto('/sign-up')
  await fillSignUp(newcomer, 'Newcomer', email)
  await expect(newcomer).toHaveURL('/create-organization')
  await openHeld(newcomer, '/create-organization')
  await expect(newcomer).toHaveURL('/sign-in')
  await expect(newcomer.getByRole('heading', { name: 'Sign in' })).toBeVisible()

  await signUpWithCompany(page, 'Owner', 'Early Leavers')
  const link = await invite(page, uniqueEmail('teammate'))
  await signIn(newcomer, email)
  await expect(newcomer).toHaveURL('/create-organization')
  await openHeld(newcomer, link)
  await expect(
    newcomer.getByRole('link', { name: 'Create an account' }),
  ).toBeVisible()
  await expect(newcomer).toHaveURL(link)
})

test('Search can be pressed once the page is ready', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Early Finders')
  const search = page.getByRole('button', { name: 'Search', exact: true })
  const release = await holdScripts(page)
  await page.goto('/dashboard', { waitUntil: 'commit' })
  await expect(search).toBeDisabled()
  await styled(page)
  const before = await search.boundingBox()
  await release()
  await expect(search).toBeEnabled()
  expect(await search.boundingBox()).toEqual(before)
  await search.click()
  await expect(page.getByRole('dialog', { name: 'Search' })).toBeVisible()
})

test('Show all jobs can be pressed once the page is ready', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Early Seekers')
  await publishJob(page, 'Baker')
  const showAll = page.getByRole('button', { name: 'Show all jobs' })
  for (const path of ['/jobs/early-seekers', '/embed/early-seekers']) {
    const release = await holdScripts(page)
    await page.goto(`${path}?department=Nowhere`, { waitUntil: 'commit' })
    await expect(showAll).toBeDisabled()
    await release()
    await showAll.click()
    await expect(page.getByRole('link', { name: /Baker/ })).toBeVisible()
    await expect(showAll).toHaveCount(0)
  }
})

test('filters chosen before the list of jobs is ready count', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Early Filters')
  for (const [job, department, location] of [
    ['Baker', 'Kitchen', 'Berlin'],
    ['Cook', 'Kitchen', 'Paris'],
    ['Driver', 'Transport', 'Paris'],
  ] as const) {
    await createDraft(page, job, 'Text')
    await chooseDepartment(page, department)
    await chooseLocation(page, location)
    await save(page).click()
    await expect(page.getByRole('button', { name: 'Publish' })).toBeEnabled()
    await publishDraft(page)
  }
  for (const path of ['/jobs/early-filters', '/embed/early-filters']) {
    for (const [from, chosen, search, jobs] of [
      ['', [['Location', 'Paris']], '?location=Paris', ['Cook', 'Driver']],
      [
        '',
        [
          ['Department', 'Kitchen'],
          ['Location', 'Paris'],
        ],
        '?department=Kitchen&location=Paris',
        ['Cook'],
      ],
      [
        '?department=Transport',
        [['Department', '']],
        '',
        ['Baker', 'Cook', 'Driver'],
      ],
    ] as const) {
      const release = await holdScripts(page)
      await page.goto(path + from, { waitUntil: 'commit' })
      for (const [label, value] of chosen)
        await page.getByLabel(label).selectOption(value)
      await release()
      await expect(page).toHaveURL(path + search)
      await expect(page.getByText(`${jobs.length} open job`)).toBeVisible()
      const rows = page.getByRole('listitem')
      await expect(rows).toHaveCount(jobs.length)
      for (const job of jobs)
        await expect(rows.filter({ hasText: job })).toBeVisible()
      for (const [label, value] of chosen)
        await expect(page.getByLabel(label)).toHaveValue(value)
    }
  }
})

/** The settings of the careers page. */
const look = (page: Page) => ({
  intro: page.getByLabel('Intro text'),
  code: page.getByLabel('Brand colour', { exact: true }),
  picker: page.getByLabel('Pick a brand colour'),
  policy: page.getByLabel('Privacy policy'),
  preview: page.getByRole('img', { name: 'Preview of your careers page' }),
  theme: page.getByRole('group', { name: 'Theme' }).getByRole('button'),
  opens: page
    .getByRole('group', { name: 'Where a job opens' })
    .getByRole('button'),
})

/** Opens the settings of the careers page, and changes them before any script
 * has run. */
async function openCareersEarly(page: Page, change?: () => Promise<unknown>) {
  const release = await holdScripts(page)
  await page.goto('/settings/careers', { waitUntil: 'commit' })
  await change?.()
  await expect(save(page)).toBeDisabled()
  await release()
  await careersReady(page)
}

/** The buttons in a tray stay disabled until then. */
const careersReady = (page: Page) =>
  expect(look(page).theme.first()).toBeEnabled()

async function saveCareers(page: Page) {
  await save(page).click()
  await expect(
    page.getByText('Saved. Your careers page is up to date.'),
  ).toBeVisible()
}

test('an intro typed before the careers settings are ready counts', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Early Intros')
  const { intro, policy, preview } = look(page)
  // Also without a saved text, which React treats differently.
  for (const text of ['We bake.', 'We bake bread.']) {
    await openCareersEarly(page, () => intro.fill(text))
    await expect(intro).toHaveValue(text)
    await expect(preview.getByText(text)).toBeVisible()
    await expectUnsaved(page)
    await saveCareers(page)
  }

  await openCareersEarly(page, () => intro.fill('Something else'))
  await expectUnsaved(page)
  await discard(page).click()
  await expect(intro).toHaveValue('We bake bread.')
  await expectNothingToSave(page)

  // Saved together with another field, changed later.
  await openCareersEarly(page, () => intro.fill('We bake cakes.'))
  await policy.fill('example.com/privacy')
  await saveCareers(page)
  await openCareersEarly(page)
  await expect(intro).toHaveValue('We bake cakes.')
  await expect(policy).toHaveValue('https://example.com/privacy')
  await expectNothingToSave(page)
})

/** Puts the cursor in a text area, or selects a part of it. */
const select = (field: Locator, from: number, to = from) =>
  field.evaluate(
    (element: HTMLTextAreaElement, [start, end]) => {
      element.focus()
      element.setSelectionRange(start!, end!)
    },
    [from, to],
  )

async function expectSelected(field: Locator, from: number, to = from) {
  await expect(field).toBeFocused()
  expect(
    await field.evaluate((element: HTMLTextAreaElement) => [
      element.selectionStart,
      element.selectionEnd,
    ]),
  ).toEqual([from, to])
}

const half = 'Half a thought'

/** The settings of a careers page with a saved intro: "Half a thought". */
async function saveHalfAnIntro(page: Page, company: string) {
  await signUpWithCompany(page, 'Owner', company)
  await queryDatabase(
    'open',
    `update organization set careers_intro = $2 where name = $1`,
    [company, half],
  )
  const { intro: field } = look(page)
  const expectSaved = async (text: string) => {
    await expect(field).toHaveValue(text)
    await expectUnsaved(page)
    await saveCareers(page)
    await openCareersEarly(page)
    await expect(field).toHaveValue(text)
    await expectNothingToSave(page)
  }
  return { field, expectSaved }
}

/** On the next page that loads, changes the intro while React takes over the field:
 * just before React writes to it, or right after each write. To "type" also sends
 * the event of a key, which makes React start over. To "replace" does not, as when
 * a browser extension writes, so nothing hides what React undoes. */
const duringTakeover = (
  page: Page,
  when: 'before' | 'after',
  what: 'select' | 'type' | 'replace',
) =>
  page.addInitScript(
    ([moment, change]) => {
      const { prototype } = HTMLTextAreaElement
      const written = { defaultValue: false, value: false }
      for (const name of ['defaultValue', 'value'] as const) {
        const own = Object.getOwnPropertyDescriptor(prototype, name)!
        Object.defineProperty(prototype, name, {
          ...own,
          set(this: HTMLTextAreaElement, text: string) {
            const act = () => {
              this.select()
              if (change === 'type') {
                document.execCommand('insertText', false, 'Early text')
              } else if (change === 'replace') this.setRangeText('Early text')
            }
            // React starts with `defaultValue`, and writes each at most once.
            const isReact =
              this.id === 'intro' &&
              !written[name] &&
              (name === 'defaultValue' || written.defaultValue)
            if (isReact) written[name] = true
            if (isReact && moment === 'before' && name === 'defaultValue') act()
            own.set!.call(this, text)
            if (isReact && moment === 'after') act()
          },
        })
      }
    },
    [when, what] as const,
  )

test('an intro selected right after React writes it can be replaced', async ({
  page,
}) => {
  const { field, expectSaved } = await saveHalfAnIntro(
    page,
    'Takeover Selections',
  )
  const script = await duringTakeover(page, 'after', 'select')
  await openCareersEarly(page, () => field.focus())
  await script.dispose()
  await expectSelected(field, 0, half.length)
  await page.keyboard.type('A whole thought')
  await expectSaved('A whole thought')
})

for (const [moment, change] of [
  ['before', 'type'],
  ['after', 'type'],
  ['after', 'replace'],
] as const) {
  test(`early text is saved: ${change}, right ${moment} React writes the intro`, async ({
    page,
  }) => {
    const { field, expectSaved } = await saveHalfAnIntro(
      page,
      `Takeover ${change} ${moment}`,
    )
    const script = await duringTakeover(page, moment, change)
    await openCareersEarly(page, () => field.focus())
    await script.dispose()
    await expectSaved('Early text')
  })
}

test('the cursor stays in the intro and the signature', async ({ page }) => {
  const email = await signUpWithCompany(page, 'Owner', 'Early Cursors')
  await queryDatabase(
    'open',
    `update organization set careers_intro = 'We bake bread.' where name = $1`,
    ['Early Cursors'],
  )
  await queryDatabase(
    'open',
    `update "user" set email_signature = 'Kind regards' where email = $1`,
    [email],
  )
  const { intro } = look(page)
  await openCareersEarly(page, () => select(intro, 3, 7))
  await expectSelected(intro, 3, 7)
  await expectNothingToSave(page)
  await page.keyboard.type('sell')
  await expect(intro).toHaveValue('We sell bread.')
  await saveCareers(page)
  await openCareersEarly(page, async () => {
    await select(intro, 7)
    await page.keyboard.type(' good')
  })
  await expectSelected(intro, 12)
  await page.keyboard.type(',')
  await expect(intro).toHaveValue('We sell good, bread.')
  await expectUnsaved(page)
  await saveCareers(page)

  const signature = page.getByLabel('Signature')
  const release = await holdScripts(page)
  await page.goto('/dashboard/profile', { waitUntil: 'commit' })
  await select(signature, 0, 4)
  await release()
  await expect(signature).toBeEditable()
  await expectSelected(signature, 0, 4)
  await page.keyboard.type('Best')
  await expect(signature).toHaveValue('Best regards')
})

test('an early brand colour and privacy policy count', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Early Colours')
  const { intro, code, picker, policy, preview } = look(page)
  const apply = preview.getByText('Apply', { exact: true })

  await openCareersEarly(page, () => code.fill('#2C715F'))
  await expect(code).toHaveValue('#2C715F')
  await expect(picker).toHaveValue('#2c715f')
  await expect(apply).toHaveCSS('background-color', 'rgb(44, 113, 95)')
  await expectUnsaved(page)
  await discard(page).click()
  await expect(code).toHaveValue('#1D5BD0')
  await expect(picker).toHaveValue('#1d5bd0')
  await expectNothingToSave(page)

  await openCareersEarly(page, () => picker.fill('#2c715f'))
  await expect(picker).toHaveValue('#2c715f')
  await expect(code).toHaveValue(/^#2c715f$/i)
  await expect(apply).toHaveCSS('background-color', 'rgb(44, 113, 95)')
  await expectUnsaved(page)

  // The code wins.
  await openCareersEarly(page, async () => {
    await code.fill('#14213D')
    await picker.fill('#2c715f')
  })
  await expect(code).toHaveValue('#14213D')
  await expect(picker).toHaveValue('#14213d')

  await openCareersEarly(page, () => code.fill('#12'))
  await expect(code).toHaveValue('#12')
  await expect(
    page.getByText('Enter a colour code, such as #2C715F.'),
  ).toBeVisible()
  await expect(save(page)).toBeDisabled()
  await expect(discard(page)).toBeVisible()

  await openCareersEarly(page, () => policy.fill('example.com/privacy'))
  await expect(policy).toHaveValue('example.com/privacy')
  await expectUnsaved(page)

  await openCareersEarly(page, async () => {
    await intro.fill('We paint.')
    await code.fill('#2C715F')
    await policy.fill('example.com/privacy')
  })
  await saveCareers(page)
  await openCareersEarly(page)
  await expect(intro).toHaveValue('We paint.')
  await expect(code).toHaveValue('#2C715F')
  await expect(policy).toHaveValue('https://example.com/privacy')
  await expectNothingToSave(page)
})

test('early choices for the widget count', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Early Widgets')
  for (const [job, department, location] of [
    ['Baker', 'Kitchen', 'Berlin'],
    ['Cook', 'Kitchen', 'Paris'],
    ['Driver', 'Transport', 'Paris'],
  ] as const) {
    await createDraft(page, job, 'Text')
    await chooseDepartment(page, department)
    await chooseLocation(page, location)
    await save(page).click()
    await expect(page.getByRole('button', { name: 'Publish' })).toBeEnabled()
    await publishDraft(page)
  }
  const { theme, opens } = look(page)
  const department = page.getByLabel('Show this department first')
  const location = page.getByLabel('Show this location first')
  const shownDepartment = page.getByLabel('Preview department')
  const shownLocation = page.getByLabel('Preview location')
  const jobs = page.getByRole('region', { name: 'Jobs in the preview' })
  const code = page.locator('code').filter({ hasText: 'data-org' })

  await openCareersEarly(page, async () => {
    await department.selectOption('Kitchen')
    await location.selectOption('Paris')
  })
  await expect(department).toHaveValue('Kitchen')
  await expect(location).toHaveValue('Paris')
  await expect(code).toContainText('data-department="Kitchen"')
  await expect(code).toContainText('data-location="Paris"')
  await expect(shownDepartment).toHaveValue('Kitchen')
  await expect(shownLocation).toHaveValue('Paris')
  await expect(jobs.getByText('Cook')).toBeVisible()
  await expect(jobs.getByText('Baker')).toHaveCount(0)
  await expect(jobs.getByText('Driver')).toHaveCount(0)

  // The preview's own choice wins there.
  await openCareersEarly(page, async () => {
    await department.selectOption('Kitchen')
    await shownDepartment.selectOption('Transport')
  })
  await expect(code).toContainText('data-department="Kitchen"')
  await expect(shownDepartment).toHaveValue('Transport')
  await expect(jobs.getByText('Driver')).toBeVisible()
  await expect(jobs.getByText('Cook')).toHaveCount(0)

  await openCareersEarly(page, () => shownLocation.selectOption('Berlin'))
  await expect(shownLocation).toHaveValue('Berlin')
  await expect(location).toHaveValue('')
  await expect(code).not.toContainText('data-location')
  await expect(jobs.getByText('Baker')).toBeVisible()
  await expect(jobs.getByText('Cook')).toHaveCount(0)

  // The buttons in a tray wait.
  const buttons = [theme.first(), theme.last(), opens.first(), opens.last()]
  const places = () =>
    Promise.all(
      buttons.map((button) =>
        button.evaluate((element) => {
          const { x, y, width, height } = element.getBoundingClientRect()
          return { x, y: y + scrollY, width, height }
        }),
      ),
    )
  let before: Awaited<ReturnType<typeof places>> = []
  await openCareersEarly(page, async () => {
    for (const button of buttons) await expect(button).toBeDisabled()
    await styled(page)
    await page.evaluate(() => document.fonts.ready)
    before = await places()
  })
  await expectNothingToSave(page)
  for (const button of buttons) await expect(button).toBeEnabled()
  expect(await places()).toEqual(before)
  await theme.last().click()
  await expect(code).toContainText('data-theme="dark"')
  await opens.last().click()
  await expect(
    page.getByText(/^Jobs now open on your careers page/),
  ).toBeVisible()
})

test('early social links and colours of the widget count', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Early Links')
  const field = (name: string) => page.getByLabel(name, { exact: true })
  const code = page.locator('code').filter({ hasText: 'data-org' })
  await openCareersEarly(page, async () => {
    await field('LinkedIn').fill('linkedin.com/company/acme')
    await field('Facebook').fill('facebook.com/acme')
    await field('Accent colour').fill('#2C715F')
    await field('Pick a link colour').fill('#800080')
  })
  await expect(field('LinkedIn')).toHaveValue('linkedin.com/company/acme')
  await expect(code).toContainText(
    'data-accent="#2C715F" data-link-color="#800080"',
  )
  await expectUnsaved(page)
  await saveCareers(page)
  await openCareersEarly(page)
  await expect(field('LinkedIn')).toHaveValue(
    'https://linkedin.com/company/acme',
  )
  await expect(field('X')).toHaveValue('')
  await expect(field('Facebook')).toHaveValue('https://facebook.com/acme')
  await expect(code).not.toContainText('data-accent')
  await expectNothingToSave(page)
})

test('Back does not bring an old intro back', async ({ page, context }) => {
  await signUpWithCompany(page, 'Owner', 'Newer Intros')
  const other = await context.newPage()
  const saveIntro = async (text: string) => {
    await other.goto('/settings/careers')
    await careersReady(other)
    await look(other).intro.fill(text)
    await saveCareers(other)
  }
  await saveIntro('Old')
  await page.goto('/settings/careers')
  await careersReady(page)
  await saveIntro('New')
  await page.goto('/settings/team')
  await page.goBack()
  await careersReady(page)
  await expect(look(page).intro).toHaveValue('New')
  await expectNothingToSave(page)
})

test('Back does not bring a draft into the settings of another company', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Drafts Here')
  await page.goto('/create-organization')
  const next = page.getByRole('button', { name: 'Continue', exact: true })
  await expect(next).toBeEnabled()
  await page.getByLabel('Company name').fill('Drafts There')
  await expect(page.getByText(/is available\./)).toBeVisible()
  await withoutSample(page, 'Drafts There')
  await next.click()
  const switcher = page.getByRole('button', { name: /Switch organization/ })
  await expect(switcher).toContainText('Drafts There')

  await page.goto('/settings/careers')
  await careersReady(page)
  const { intro, code, policy } = look(page)
  await intro.fill('Only for this company')
  await code.fill('#2C715F')
  await policy.fill('example.com/privacy')
  const linkedin = page.getByLabel('LinkedIn', { exact: true })
  const accent = page.getByLabel('Accent colour', { exact: true })
  await linkedin.fill('linkedin.com/company/acme')
  await accent.fill('#2C715F')
  await expectUnsaved(page)
  page.once('dialog', (dialog) => dialog.accept())
  await switcher.click()
  await page.getByRole('menuitem', { name: 'Drafts Here' }).click()
  await expect(switcher).toContainText('Drafts Here')
  await page.goBack()
  await expect(page).toHaveURL('/settings/careers')
  await careersReady(page)
  await expect(switcher).toContainText('Drafts Here')
  await expect(intro).toHaveValue('')
  await expect(linkedin).toHaveValue('')
  await expect(accent).toHaveValue('')
  await expect(code).toHaveValue('#1D5BD0')
  await expect(policy).toHaveValue('')
  await expectNothingToSave(page)
})

test('Back does not bring what was typed early into the settings of another company', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Sooner Here')
  await createCompany(page, 'Sooner There')
  const { code, policy } = look(page)
  const linkedin = page.getByLabel('LinkedIn', { exact: true })
  const fill = async (colour: string, address: string) => {
    await code.fill(colour)
    await policy.fill(address)
    await linkedin.fill(address)
  }
  const switcher = page.getByRole('button', { name: /Switch organization/ })
  const switchTo = async (company: string) => {
    await switcher.click()
    await page.getByRole('menuitem', { name: company }).click()
    await expect(switcher).toContainText(company)
  }
  await page.goto('/settings/careers')
  await careersReady(page)
  await fill('#2C715F', 'example.com/there')
  await saveCareers(page)
  await switchTo('Sooner Here')

  // Typed and left before the scripts have run.
  const release = await holdScripts(page)
  await page.goto('/settings/careers', { waitUntil: 'commit' })
  await fill('#14213D', 'example.com/here')
  await expect(save(page)).toBeDisabled()
  await page.goto('/dashboard/reports', { waitUntil: 'commit' })
  await release()
  await switchTo('Sooner There')
  // Over the home page of the company and the reports.
  await expect(async () => {
    await page.goBack()
    await expect(page).toHaveURL('/settings/careers', { timeout: 500 })
  }).toPass()
  await careersReady(page)
  await expect(switcher).toContainText('Sooner There')
  await expect(code).toHaveValue('#2C715F')
  await expect(policy).toHaveValue('https://example.com/there')
  await expect(linkedin).toHaveValue('https://example.com/there')
  await expectNothingToSave(page)
})

test('an early press on "Apply for this job" stays at the form', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Owner', 'Sooner Applied')
  const address = await publishJob(page, 'Baker', 'Bread. '.repeat(900))
  const visitor = await newVisitor(browser)
  const apply = visitor.getByRole('link', { name: 'Apply for this job' })
  const form = visitor.getByRole('heading', { name: 'Apply', exact: true })
  const isReady = () =>
    expect(
      visitor.getByRole('button', { name: 'Send application' }),
    ).toBeEnabled()
  // From the top, and from a place that the browser has to come back to.
  for (const place of [0, 300]) {
    await visitor.goto(address)
    await isReady()
    await visitor.evaluate((top) => scrollTo(0, top), place)
    await visitor.waitForTimeout(100)
    const release = await holdScripts(visitor)
    await visitor.reload({ waitUntil: 'commit' })
    await styled(visitor)
    await apply.click()
    await expect(form).toBeInViewport()
    await release()
    await isReady()
    await visitor.waitForTimeout(500)
    await expect(form, `from ${place}`).toBeInViewport()
    await visitor.goBack()
    await expect(visitor).toHaveURL(address)
    await expect(form).not.toBeInViewport()
    await visitor.goForward()
    await expect(form).toBeInViewport()
  }

  const other = await newVisitor(browser)
  const release = await holdScripts(other)
  await other.goto(address, { waitUntil: 'commit' })
  const press = other.getByRole('link', { name: 'Apply for this job' })
  /** What the router knows of this page in the history. */
  const numberThere = () =>
    other.evaluate(
      () => (history.state as { __TSR_index?: number } | null)?.__TSR_index,
    )
  await press.click()
  await expect.poll(numberThere).toBe(1)
  await other.evaluate(() => history.back())
  await expect(other).toHaveURL(address)
  await other.waitForTimeout(100)
  await other.evaluate(() => history.forward())
  await expect(other).toHaveURL(`${address}#apply`)
  await expect.poll(numberThere).toBe(1)
  await release()
  await expect(
    other.getByRole('button', { name: 'Send application' }),
  ).toBeEnabled()
  await other.goBack()
  await expect(other).toHaveURL(address)
  await expect.poll(numberThere).toBe(0)
  await other.goForward()
  await expect(other).toHaveURL(`${address}#apply`)
  await expect.poll(numberThere).toBe(1)
})
