import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import {
  addTeammate,
  closeJob,
  createBoard,
  createDraft,
  expect,
  publishDraft,
  publishJob,
  queryDatabase,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const yourJobs = (page: Page) =>
  page.getByRole('navigation', { name: 'Your jobs', exact: true })
const jobLinks = (page: Page) => yourJobs(page).getByRole('link')
const teamButton = (page: Page) =>
  page.getByRole('button', { name: /^Hiring team of / })

/** Open jobs that the only person in the company leads. */
const addOpenJobs = (company: string, titles: string[]) =>
  queryDatabase(
    'open',
    `with jobs as (
       insert into job (organization_id, title, slug, workplace_type, employment_type,
         salary_currency, salary_period, status, published_at)
       select organization.id, title, gen_random_uuid(), 'onsite', 'full_time',
         'EUR', 'year', 'open', now()
       from organization, unnest(string_to_array($2, ',')) as title
       where name = $1
       returning id, organization_id
     )
     insert into job_member (organization_id, job_id, user_id, role)
     select organization_id, jobs.id, user_id, 'lead'
     from jobs join member using (organization_id)`,
    [company, titles.join(',')],
  )

test('the list follows what happens to a job', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Follow Along')
  await expect(page.getByText('Your jobs')).toHaveCount(0)
  await createDraft(page, 'Cook', 'Food')
  await expect(yourJobs(page)).toHaveCount(0)
  // Goes away with a reload.
  await page.evaluate(() => document.body.setAttribute('data-same-page', ''))
  await publishDraft(page)
  await expect(jobLinks(page)).toHaveText(['Cook'])

  await page.getByLabel('Job title').fill('Chef')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Changes saved')).toBeVisible()
  await expect(jobLinks(page)).toHaveText(['Chef'])

  await closeJob(page)
  await expect(page.getByText('Job closed')).toBeVisible()
  await expect(yourJobs(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Reopen job' }).click()
  await expect(jobLinks(page)).toHaveText(['Chef'])
  await page.getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Archive job' }).click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Archive job' })
    .click()
  await expect(yourJobs(page)).toHaveCount(0)
  await expect(page.locator('body[data-same-page]')).toHaveCount(1)
})

test('the list follows the hiring team', async ({ page, browser }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Come And Go')
  const member = await addTeammate(page, browser, 'Mia Mate')
  await publishJob(page, 'Cook')
  await member.reload()
  await expect(yourJobs(member)).toHaveCount(0)

  const add = async () => {
    const dialog = page.getByRole('dialog', { name: 'Hiring team' })
    await dialog
      .getByLabel('Person', { exact: true })
      .selectOption({ index: 1 })
    await dialog.getByLabel('Role', { exact: true }).selectOption('full_access')
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(dialog.getByRole('listitem')).toHaveCount(2)
  }
  const leave = async (someone: Page) => {
    await someone
      .getByRole('button', { name: 'Leave this hiring team' })
      .click()
    await someone
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Leave' })
      .click()
    await expect(
      someone.getByText('was removed from the hiring team'),
    ).toBeVisible()
  }

  await teamButton(page).click()
  await add()
  await member.reload()
  await jobLinks(member).click()
  await expect(member).toHaveURL(/\/applicants$/)
  await teamButton(member).click()
  await leave(member)
  await expect(member).toHaveURL(/\/dashboard\/jobs$/)
  await expect(yourJobs(member)).toHaveCount(0)

  await page.reload()
  await teamButton(page).click()
  await add()
  await page.getByRole('combobox', { name: 'Role of Mia Mate' }).click()
  await page.getByRole('option', { name: 'Job lead' }).click()
  await expect(page.getByText('Mia Mate is now the job lead.')).toBeVisible()
  const address = page.url()
  await leave(page)
  await page.keyboard.press('Escape')
  await expect(teamButton(page)).toBeVisible()
  expect(page.url()).toBe(address)
  await expect(yourJobs(page)).toHaveCount(0)
})

test('a link opens the applicants, and is marked on every tab', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Marked Jobs')
  await publishJob(page, 'Waiter')
  await publishJob(page, 'baker')
  await page.goto('/settings/careers')
  await expect(jobLinks(page)).toHaveText(['baker', 'Waiter'])
  const marked = page
    .getByRole('complementary')
    .locator('nav [aria-current=page]')
  await expect(marked).toHaveText(['Settings'])

  // With the keyboard.
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Settings' })
    .focus()
  await page.keyboard.press('Tab')
  await expect(jobLinks(page).first()).toBeFocused()
  // Inside the link, where the list cannot cut it off.
  await expect(jobLinks(page).first()).toHaveCSS('outline-offset', '-3px')
  await expect(jobLinks(page).first()).toHaveCSS('outline-style', 'solid')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/applicants$/)
  for (const tab of ['Details', 'Stages', 'Application form', 'Applicants']) {
    await page
      .getByRole('navigation', { name: 'Job sections' })
      .getByRole('link', { name: tab })
      .click()
    await expect(page).toHaveURL(
      new RegExp(
        `/${tab === 'Application form' ? 'form' : tab.toLowerCase()}$`,
      ),
    )
    await expect(marked).toHaveText(['Jobs', 'baker'])
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { violations } = await new AxeBuilder({ page })
    .include('aside')
    .analyze()
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([])

  await page.setViewportSize({ width: 375, height: 667 })
  await expect(page.getByText('Your jobs')).toBeHidden()
  await expect(jobLinks(page)).toHaveCount(0)
})

test('going to another job leaves the last change behind', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Job To Job')
  await publishJob(page, 'Waiter')
  await createBoard(page, 'Cook', { Offer: ['Ann One'] })
  await page.getByRole('button', { name: 'Move Ann One' }).click()
  await page.getByRole('menuitem', { name: 'Hired' }).click()
  await expect(page.getByText('Ann One is hired!')).toBeVisible()
  await jobLinks(page).click()
  await expect(page.getByRole('heading', { name: 'Waiter' })).toBeVisible()
  await expect(page.getByText('The board is empty')).toBeVisible()
  await expect(page.getByText('Ann One is hired!')).toHaveCount(0)
})

test('many jobs scroll by themselves', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Many Openings')
  await page.setViewportSize({ width: 1280, height: 720 })
  const size = () =>
    page.evaluate(() => [
      document.documentElement.scrollWidth,
      document.documentElement.scrollHeight,
    ])
  await page.goto('/dashboard/notifications')
  await expect(
    page.getByRole('main').getByRole('heading').first(),
  ).toBeVisible()
  const before = await size()
  const long = 'Long '.repeat(24).trim().padEnd(120, 'g')
  await addOpenJobs('Many Openings', [
    long,
    ...Array.from(
      { length: 29 },
      (_, n) => `Job ${String(n).padStart(2, '0')}`,
    ),
  ])
  await page.reload()
  await expect(jobLinks(page)).toHaveCount(30)
  expect(await size()).toEqual(before)

  const cut = yourJobs(page).getByRole('link', { name: long, exact: true })
  await expect(cut).toHaveAttribute('title', long)
  await cut.scrollIntoViewIfNeeded()
  await expect(cut).toBeInViewport({ ratio: 1 })
  expect((await cut.boundingBox())!.height).toBe(
    (await jobLinks(page).first().boundingBox())!.height,
  )
  // A click also proves that nothing lies on top.
  await page.getByRole('button', { name: 'Olga Owner, account menu' }).click()
  await page.keyboard.press('Escape')
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('link').first(),
  ).toBeInViewport({ ratio: 1 })
  await cut.click()
  await expect(
    page.getByRole('main').getByRole('heading', { name: long }),
  ).toBeVisible()
  await expect(cut).toBeInViewport({ ratio: 1 })

  // In a low window, nothing of the sidebar is out of reach.
  await page.setViewportSize({ width: 900, height: 420 })
  await page.getByRole('button', { name: 'Olga Owner, account menu' }).click()
  await page.keyboard.press('Escape')
  await jobLinks(page).first().click()
  await expect(page.getByRole('heading', { name: 'Job 00' })).toBeVisible()
})

test('the pages work when the list cannot be loaded', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Lost List')
  await publishJob(page, 'Cook')
  await expect(jobLinks(page)).toHaveText(['Cook'])
  let refused = 0
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'POST') return route.continue()
    const response = await route.fetch()
    const text = await response.text()
    // The only answer with a title and nothing else about the job.
    if (/Cook|Chef/.test(text) && !/status|applicants/.test(text)) {
      refused++
      await route.abort()
    } else await route.fulfill({ response })
  })
  await page.getByLabel('Job title').fill('Chef')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Changes saved')).toBeVisible()
  expect(refused).toBeGreaterThan(0)

  const open = (name: string) =>
    page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name })
      .click()
  await open('Home')
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
  await open('Jobs')
  await page.getByRole('main').getByRole('link', { name: 'Chef' }).click()
  await expect(page.getByRole('heading', { name: 'Chef' })).toBeVisible()
  // The list that was there stays.
  await expect(jobLinks(page)).toHaveText(['Cook'])
})

/** How far the list is scrolled, and whether the marked job is all inside. */
const listPlace = (page: Page) =>
  yourJobs(page)
    .getByRole('list')
    .evaluate((list) => {
      const edges = list.getBoundingClientRect()
      const link = list.querySelector('[aria-current]')?.getBoundingClientRect()
      return {
        top: list.scrollTop,
        page: scrollY,
        whole:
          link !== undefined &&
          link.top >= edges.top - 1 &&
          link.bottom <= edges.bottom + 1,
      }
    })
const manyJobs = Array.from(
  { length: 30 },
  (_, n) => `Job ${String(n).padStart(2, '0')}`,
)
const scrollList = (page: Page, top: number) =>
  yourJobs(page)
    .getByRole('list')
    .evaluate(async (list, to) => {
      list.scrollTop = to
      // The scroll event comes with the next frame.
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      )
    }, top)

test('the list scrolls to the job that opens, and only then', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Far Down')
  await page.setViewportSize({ width: 1280, height: 816 })
  await addOpenJobs('Far Down', manyJobs)
  await page.goto('/dashboard/jobs')
  const last = (await jobLinks(page).last().getAttribute('href'))!
  const heading = (name: string) =>
    page.getByRole('main').getByRole('heading', { name, exact: true })

  await page.goto(last)
  await expect(heading('Job 29')).toBeVisible()
  await expect
    .poll(() => listPlace(page))
    .toMatchObject({ whole: true, page: 0 })

  // From another page, with the list scrolled to its top. It was somewhere
  // else before, which the router remembers.
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Jobs' })
    .click()
  await expect(heading('Jobs')).toBeVisible()
  await scrollList(page, 0)
  await page.getByRole('main').getByRole('link', { name: 'Job 29' }).click()
  await expect(heading('Job 29')).toBeVisible()
  await page.waitForTimeout(300)
  expect(await listPlace(page)).toMatchObject({ whole: true, page: 0 })

  // A job in view, its tabs and Back leave the list alone.
  await scrollList(page, 203)
  const middle = yourJobs(page).getByRole('link', { name: 'Job 08' })
  await expect(middle).toBeInViewport({ ratio: 1 })
  await middle.click()
  await expect(heading('Job 08')).toBeVisible()
  const goTo = async (tab: string) => {
    await page
      .getByRole('navigation', { name: 'Job sections' })
      .getByRole('link', { name: tab })
      .click()
    await expect(page).toHaveURL(new RegExp(`/${tab.toLowerCase()}$`))
    await page.waitForTimeout(300)
  }
  for (const tab of ['Details', 'Applicants']) {
    await goTo(tab)
    expect((await listPlace(page)).top).toBe(203)
  }
  // Someone looks at the other jobs meanwhile.
  await scrollList(page, 0)
  await goTo('Details')
  expect((await listPlace(page)).top).toBe(0)
  await page.goBack()
  await expect(page).toHaveURL(/\/applicants$/)
  await page.waitForTimeout(300)
  expect((await listPlace(page)).top).toBe(0)
})

/** Takes Mia off the job, in this company only: other tests have one too. */
const takeOffCook = (company: string) =>
  queryDatabase(
    'open',
    `delete from job_member using job, "user", organization
     where job.id = job_id and "user".id = user_id
       and organization.id = job.organization_id
       and job.title = 'Cook' and "user".name = 'Mia Mate'
       and organization.name = $1`,
    [company],
  )

test('someone taken off a job soon no longer has its link', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Taken Off')
  const member = await addTeammate(page, browser, 'Mia Mate')
  await publishJob(page, 'Cook')
  await publishJob(page, 'Waiter')
  const main = (name: string) =>
    member
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name })
      .click()
  const start = async () => {
    await shareJobs('Taken Off')
    // The list changes without a reload, both ways.
    await main('Home')
    await expect(member.getByRole('heading', { name: 'Home' })).toBeVisible()
    await main('Jobs')
    await expect(jobLinks(member)).toHaveText(['Cook', 'Waiter'])
    await jobLinks(member).first().click()
    await expect(teamButton(member)).toBeVisible()
    await expect(member).toHaveURL(/\/applicants$/)
  }
  const notFound = member.getByRole('heading', { name: 'Page not found' })

  await member.reload()
  await member.evaluate(() => document.body.setAttribute('data-same-page', ''))
  await start()
  await takeOffCook('Taken Off')
  await main('Jobs')
  await expect(jobLinks(member)).toHaveText(['Waiter'])

  await start()
  await takeOffCook('Taken Off')
  await member
    .getByRole('navigation', { name: 'Job sections' })
    .getByRole('link', { name: 'Details' })
    .click()
  await expect(notFound).toBeVisible()
  await expect(jobLinks(member)).toHaveText(['Waiter'])

  await start()
  await takeOffCook('Taken Off')
  await teamButton(member).click()
  await expect(notFound).toBeVisible()
  await expect(jobLinks(member)).toHaveText(['Waiter'])
  await expect(member.locator('body[data-same-page]')).toHaveCount(1)
})

test('no page waits for the list', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Slow List')
  await publishJob(page, 'Cook')
  let held = 0
  await page.route('**/_serverFn/**', async (route) => {
    const response = await route.fetch()
    const text = await response.text()
    // As above: only the list has a title and nothing else.
    if (/Cook/.test(text) && !/status|applicants/.test(text)) held++
    else await route.fulfill({ response })
  })
  const main = page.getByRole('main')
  const menu = page.getByRole('navigation', { name: 'Main' })
  await menu.getByRole('link', { name: 'Home' }).click()
  await expect(main.getByRole('heading', { name: 'Home' })).toBeVisible()
  await menu.getByRole('link', { name: 'Jobs' }).click()
  await main.getByRole('link', { name: 'Cook' }).click()
  await expect(main.getByRole('heading', { name: 'Cook' })).toBeVisible()
  await expect(jobLinks(page)).toHaveText(['Cook'])
  expect(held).toBeGreaterThan(0)
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('the list follows the marked job to its new place', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Renamed Openings')
  await page.setViewportSize({ width: 1280, height: 816 })
  await addOpenJobs('Renamed Openings', manyJobs)
  // An open job cannot be saved without one.
  await queryDatabase(
    'open',
    `update job set description = '<p>Join us</p>' from organization
     where organization.id = organization_id and name = $1`,
    ['Renamed Openings'],
  )
  await page.goto('/dashboard/jobs')
  const tab = async (name: string) => {
    await page
      .getByRole('navigation', { name: 'Job sections' })
      .getByRole('link', { name })
      .click()
    await expect(page).toHaveURL(new RegExp(`/${name.toLowerCase()}$`))
    await page.waitForTimeout(300)
  }
  const rename = async (title: string) => {
    await page.getByLabel('Job title').fill(title)
    const button = page.getByRole('button', { name: 'Save changes' })
    await button.scrollIntoViewIfNeeded()
    const place = await page.evaluate(() => scrollY)
    await button.click()
    await expect(jobLinks(page).filter({ hasText: title })).toHaveCount(1)
    await expect(button).toBeDisabled()
    await page.waitForTimeout(300)
    expect(await page.evaluate(() => scrollY)).toBe(place)
  }

  // Still in view.
  await jobLinks(page).nth(1).click()
  await tab('Details')
  await rename('Job 03b')
  await expect(jobLinks(page).nth(3)).toHaveText('Job 03b')
  expect(await listPlace(page)).toMatchObject({ whole: true, top: 0 })
  await scrollList(page, 60)
  await rename('Job 04b')
  await expect(jobLinks(page).nth(4)).toHaveText('Job 04b')
  expect(await listPlace(page)).toMatchObject({ whole: true, top: 60 })

  await rename('Waiter')
  await expect(jobLinks(page).last()).toHaveText('Waiter')
  expect((await listPlace(page)).whole).toBe(true)
  for (const name of ['Applicants', 'Details']) {
    await tab(name)
    expect((await listPlace(page)).whole).toBe(true)
  }

  await rename('Baker')
  await expect(jobLinks(page).first()).toHaveText('Baker')
  expect((await listPlace(page)).whole).toBe(true)
})

test('the marked job is in view when the window gets wide enough for the list', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Wider Windows')
  await addOpenJobs('Wider Windows', manyJobs)
  await page.setViewportSize({ width: 700, height: 720 })
  await page.goto('/dashboard/jobs')
  await page.getByRole('main').getByRole('link', { name: 'Job 28' }).click()
  await expect(page.getByRole('heading', { name: 'Job 28' })).toBeVisible()
  await expect(yourJobs(page)).toBeHidden()
  await page.setViewportSize({ width: 1280, height: 720 })
  await expect.poll(async () => (await listPlace(page)).whole).toBe(true)
})

test('the title has the focus when the link that had it goes away', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Focus Kept')
  const member = await addTeammate(page, browser, 'Mia Mate')
  await publishJob(page, 'Cook')
  await publishJob(page, 'Waiter')
  const title = member.getByRole('heading', { name: 'Page not found' })
  const cook = jobLinks(member).filter({ hasText: 'Cook' })
  /** Opens the job they were just taken off, from another page. */
  const openLost = async (from: 'Home' | 'Waiter') => {
    await member.unrouteAll({ behavior: 'wait' })
    await shareJobs('Focus Kept')
    await member.goto('/dashboard')
    await expect(jobLinks(member)).toHaveText(['Cook', 'Waiter'])
    if (from === 'Waiter') await jobLinks(member).last().click()
    await expect(
      member.getByRole('heading', { name: from, exact: true }),
    ).toBeVisible()
    await takeOffCook('Focus Kept')
  }
  const press = async () => {
    await cook.focus()
    await member.keyboard.press('Enter')
    await expect(title).toBeVisible()
  }
  /** Holds or refuses the reload of the list. */
  const onReload = (answer: () => Promise<boolean>) =>
    member.route('**/_serverFn/**', async (route) => {
      const response = await route.fetch()
      const text = await response.text()
      // As above: only the list has a title and nothing else.
      const isList = /Waiter/.test(text) && !/status|applicants/.test(text)
      if (isList && !(await answer())) await route.abort()
      else await route.fulfill({ response })
    })

  for (const from of ['Waiter', 'Home'] as const) {
    await openLost(from)
    await press()
    await expect(jobLinks(member)).toHaveText(['Waiter'])
    await expect(title).toBeFocused()
    await member.keyboard.press('Tab')
    await expect(member.getByRole('link', { name: 'Go to Jobs' })).toBeFocused()
  }

  // The focus is on another link by the time the list has reloaded.
  await openLost('Waiter')
  const held = Promise.withResolvers<boolean>()
  await onReload(() => held.promise)
  await press()
  await expect(cook).toBeFocused()
  const home = member
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Home' })
  await home.focus()
  held.resolve(true)
  await expect(jobLinks(member)).toHaveText(['Waiter'])
  await member.waitForTimeout(300)
  await expect(home).toBeFocused()

  // The list cannot be reloaded.
  await openLost('Waiter')
  let refused = 0
  await onReload(async () => {
    refused++
    return false
  })
  await press()
  await expect.poll(() => refused).toBeGreaterThan(0)
  await member.waitForTimeout(300)
  await expect(cook).toBeFocused()
})
