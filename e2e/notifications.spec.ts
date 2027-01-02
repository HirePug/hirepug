import type { Locator, Page, Route } from '@playwright/test'
import {
  agreeBox,
  addTeammate,
  createBoard,
  createDraft,
  expect,
  newVisitor,
  openTab,
  publishJob,
  queryDatabase,
  shareJobs,
  signIn,
  signUpWithCompany,
  test,
  uniqueEmail,
} from './fixtures.ts'

const feed = '/dashboard/feed'
const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' })
const entry = (page: Page) =>
  menu(page).getByRole('link', { name: /^Notifications/ })
const items = (page: Page) =>
  page.getByRole('list', { name: 'Notifications' }).getByRole('listitem')
const unreadItems = (page: Page) =>
  items(page).filter({ has: page.getByText('Unread', { exact: true }) })
const markAll = (page: Page) =>
  page.getByRole('button', { name: 'Mark all as read' })
const showMore = (page: Page) => page.getByRole('button', { name: 'Show more' })
const showNew = (page: Page, count: string | number) =>
  page.getByRole('button', { name: `Show ${count} new`, exact: true })
const anyNew = (page: Page) =>
  page.getByRole('button', { name: /^Show .* new$/ })
const settings = (page: Page) =>
  page.getByRole('main').getByRole('link', { name: 'Notification settings' })
/** Without one that fades out. */
const toasts = (page: Page) =>
  page.locator('[data-sonner-toast][data-removed=false]')
const heading = (page: Page, name: string) =>
  page.getByRole('main').getByRole('heading', { name, exact: true })
const link = (page: Page, name: string) =>
  page.getByRole('link', { name, exact: true })

/** The number is in the menu and in the title, or in neither. */
async function expectNumber(page: Page, number: string, title: string) {
  await expect(entry(page)).toHaveAccessibleName(
    number ? `Notifications ${number} unread` : 'Notifications',
  )
  await expect(page).toHaveTitle(
    `${number ? `(${number}) ` : ''}${title} · HirePug`,
  )
}

type Server = 'open' | 'billing'

/** Tells everyone in the company, or one person, of someone's application this
 * many times, the latest a minute ago. */
const tell = (
  company: string,
  candidate: string,
  times = 1,
  person = '%',
  server: Server = 'open',
) =>
  queryDatabase(
    server,
    `insert into notification
       (organization_id, user_id, application_id, type, created_at)
     select o.id, member.user_id, application.id, 'application',
       now() - n * interval '1 minute'
     from organization o
     join member on member.organization_id = o.id
     join "user" on "user".id = member.user_id and "user".name like $4
     join candidate on candidate.organization_id = o.id and full_name = $2
     join application on candidate_id = candidate.id,
     generate_series(1, $3::int) n
     where o.name = $1`,
    [company, candidate, String(times), person],
  )

/** How many are unread, by person. */
const unreadOf = async (company: string) =>
  Object.fromEntries(
    (
      await queryDatabase<{ name: string; unread: number }>(
        'open',
        `select "user".name, count(*)::int as unread from notification
         join "user" on "user".id = user_id
         join organization o on o.id = organization_id
         where o.name = $1 and read_at is null group by 1`,
        [company],
      )
    ).map(({ name, unread }) => [name, unread]),
  )

/** Lets the next minute pass, in a page with its own clock. */
const nextMinute = (page: Page) => page.clock.fastForward(61_000)

/** Someone comes back to the tab, and it has asked for what changed. */
async function comeBack(page: Page) {
  const asked = ['newest', 'downTo'].map((what) =>
    page.waitForResponse((response) => isAbout(response.url(), what)),
  )
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  )
  await Promise.all(asked)
}

/** Whether a request sends this: `newest` counts, `downTo` loads the list again
 * and `after` loads older ones. */
const isAbout = (url: string, what: string) =>
  url.includes('/_serverFn/') && decodeURIComponent(url).includes(`"${what}"`)

/** Holds the first answer to such a request, as the server gave it, until it is
 * let go. */
async function hold(page: Page, isMeant: (route: Route) => boolean) {
  const held = Promise.withResolvers<void>()
  const answered = Promise.withResolvers<void>()
  let found = false
  await page.route('**/_serverFn/**', async (route) => {
    if (found || !isMeant(route)) return route.fallback()
    found = true
    const response = await route.fetch()
    answered.resolve()
    await held.promise
    // The page may have given up on it.
    await route.fulfill({ response }).catch(() => {})
  })
  return { answered: answered.promise, letGo: held.resolve }
}

/** Where things are, exactly. */
const places = (page: Page) =>
  Promise.all(
    [items(page).first(), settings(page)].map((one) => one.boundingBox()),
  )

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - innerWidth)

/** Fails what is asked with this method. */
const cutOff = (page: Page, method: 'GET' | 'POST') =>
  page.route('**/_serverFn/**', (route) =>
    route.request().method() === method ? route.abort() : route.fallback(),
  )

test('a mention shows by itself, also in the title, until its item is opened', async ({
  page,
  browser,
}) => {
  test.slow()
  const company = 'Mention Mill'
  await signUpWithCompany(page, 'Olga Owner', company)
  const mate = await addTeammate(page, browser, 'Mia Mate')
  const board = await createBoard(page, 'Miller', { Applied: ['Ann One'] })
  await shareJobs(company)

  await page.clock.install()
  await page.goto('/dashboard/candidates')
  await expectNumber(page, '', 'Candidates')
  // As in a tab behind another one.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { get: () => 'hidden' })
    window.dispatchEvent(new Event('visibilitychange'))
  })

  await mate.goto(board)
  await mate.getByRole('link', { name: 'Ann One' }).click()
  await openTab(mate, 'Notes')
  await mate.getByLabel('Add a note').fill('@Olga Owner, a secret')
  await mate.getByRole('button', { name: 'Add note' }).click()
  await expect(mate.getByRole('tabpanel', { name: 'Notes' })).toContainText(
    'a secret',
  )
  await nextMinute(page)
  await expectNumber(page, '1', 'Candidates')

  await entry(page).click()
  await expect(heading(page, 'Notifications')).toBeVisible()
  await expectNumber(page, '1', 'Notifications')
  await expect(items(page)).toHaveCount(1)
  await expect(unreadItems(page)).toContainText(
    'Mia Mate mentioned you in a note about Ann One',
  )
  await expect(items(page)).toContainText('Miller')
  await expect(items(page)).not.toContainText('secret')
  await items(page).getByRole('link').click()
  await expect(page.getByRole('tab', { name: 'Notes' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(page.getByText('@Olga Owner, a secret')).toBeInViewport()
  await expectNumber(page, '', 'Ann One, Miller')
  await page.goBack()
  await expect(items(page)).toHaveCount(1)
  await expect(unreadItems(page)).toHaveCount(0)
  await expect(markAll(page)).toHaveCount(0)
})

test('someone who applies shows for the team, whatever emails they want', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Told Bakers')
  await page.goto(feed)
  await expect(page.getByText('No notifications yet')).toBeVisible()
  await expect(
    page.getByText(
      'New applications, answers from candidates, mentions and accepted or declined interviews show up here. You choose which under "Notification settings".',
    ),
  ).toBeVisible()
  await expect(markAll(page)).toHaveCount(0)
  await expectNumber(page, '', 'Notifications')
  await link(page, 'Notification settings').click()
  await expect(heading(page, 'Notification settings')).toBeVisible()
  await expectNumber(page, '', 'Notification settings')
  await page.getByRole('combobox').click()
  await page.getByRole('option', { name: 'Never' }).click()
  await expect(page.getByRole('combobox')).toHaveText('Never')
  await expect(toasts(page)).toBeVisible()

  const post = await publishJob(page, 'Baker')
  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto(post)
  await visitor.getByLabel('Full name').fill('Vera Visitor')
  await visitor.getByLabel('Email').fill(uniqueEmail('vera'))
  await visitor.getByLabel(/Resume/).setInputFiles({
    name: 'cv.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7'),
  })
  await agreeBox(visitor).check()
  // Faster than any person, the form counts as spam.
  await visitor.waitForTimeout(3000)
  await visitor.getByRole('button', { name: 'Send application' }).click()
  await expect(
    visitor.getByRole('heading', { name: 'Thank you for applying' }),
  ).toBeVisible()
  await expect.poll(() => unreadOf('Told Bakers')).toEqual({ 'Olga Owner': 1 })
  // Careers pages never have a number, also for who is signed in.
  await page.goto(post)
  await expect(page).toHaveTitle(/^Baker/)

  await page.goto(feed)
  await expectNumber(page, '1', 'Notifications')
  await expect(items(page)).toContainText('New application from Vera Visitor')
  await items(page).getByRole('link').click()
  await expect(heading(page, 'Vera Visitor')).toBeVisible()
  await expectNumber(page, '', 'Vera Visitor, Baker')
})

test('opening an application reads what is about it, for one person', async ({
  page,
  browser,
}) => {
  const company = 'Seen Boards'
  await signUpWithCompany(page, 'Olga Owner', company)
  await addTeammate(page, browser, 'Mia Mate')
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two'],
  })
  await tell(company, 'Ann One', 2)
  await tell(company, 'Ben Two')
  await page.goto(board, { waitUntil: 'networkidle' })
  await expectNumber(page, '3', 'Cook')

  // Only pointing at a link loads the page behind it.
  const card = page.getByRole('link', { name: 'Ann One' })
  const loaded = page.waitForResponse((response) =>
    response.url().includes('/_serverFn/'),
  )
  await card.hover()
  await loaded
  await page.waitForLoadState('networkidle')
  expect(await unreadOf(company)).toEqual({ 'Olga Owner': 3, 'Mia Mate': 3 })

  await card.click()
  await expect(heading(page, 'Ann One')).toBeVisible()
  await expectNumber(page, '1', 'Ann One, Cook')
  expect(await unreadOf(company)).toEqual({ 'Olga Owner': 1, 'Mia Mate': 3 })

  // Another title of the same page, and then another page.
  await page.getByRole('button', { name: 'Next candidate' }).click()
  await expect(heading(page, 'Ben Two')).toBeVisible()
  await expectNumber(page, '', 'Ben Two, Cook')

  // One that came since a page was last open. What loaded less than a second ago
  // would not be asked for again.
  await tell(company, 'Ann One', 1, 'Olga%')
  await page.clock.install()
  await page.clock.fastForward(2000)
  await page.getByRole('button', { name: 'Previous candidate' }).click()
  await expect(heading(page, 'Ann One')).toBeVisible()
  await expect.poll(() => unreadOf(company)).toEqual({ 'Mia Mate': 3 })
  await expectNumber(page, '', 'Ann One, Cook')
})

test('the number stays in the title, whatever changes that', async ({
  page,
}) => {
  const company = 'Titled Pages'
  await signUpWithCompany(page, 'Olga Owner', company)
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two', 'Cleo Three'],
  })
  await tell(company, 'Cleo Three')
  await page.goto(board)
  await expectNumber(page, '1', 'Cook')
  await menu(page).getByRole('link', { name: 'Candidates' }).click()
  await expectNumber(page, '1', 'Candidates')
  await page.goBack()
  await expectNumber(page, '1', 'Cook')
  await page.reload()
  await expectNumber(page, '1', 'Cook')
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expectNumber(page, '1', 'Ann One, Cook')
  await page.getByRole('button', { name: 'Next candidate' }).click()
  await expectNumber(page, '1', 'Ben Two, Cook')

  await page.getByRole('link', { name: /see all applications/ }).click()
  await expectNumber(page, '1', 'Ben Two')
  await page.getByRole('button', { name: 'Edit details' }).click()
  await page.getByRole('dialog').getByLabel('Full name').fill('Ben Married')
  await page.getByRole('dialog').getByRole('button', { name: /^Save/ }).click()
  await expectNumber(page, '1', 'Ben Married')

  await page.goto(board.replace(/applicants$/, 'details'))
  await page.getByLabel('Job title').fill('Chef')
  await page.getByRole('button', { name: /^Save/ }).click()
  await expectNumber(page, '1', 'Chef')
  await page.goto(`${board.replace(/jobs.*/, 'applications')}/nothing`)
  await expectNumber(page, '1', 'Page not found')
  await menu(page).getByRole('link', { name: 'Reports' }).click()
  await expectNumber(page, '1', 'Reports')
})

test('a long list comes in parts, and is marked as read at once', async ({
  page,
}) => {
  const company = 'Fifty Told'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two', 'New Ned'],
  })
  await tell(company, 'Ann One', 50)
  await queryDatabase(
    'open',
    `update notification set created_at = notification.created_at + interval '10 seconds'
     from organization o where o.id = organization_id and o.name = $1`,
    [company],
  )
  // The last one.
  await tell(company, 'Ben Two')
  await queryDatabase(
    'open',
    `update notification set created_at = now() - interval '1 day'
     from application a join candidate c on c.id = a.candidate_id
     join organization o on o.id = c.organization_id
     where a.id = application_id and c.full_name = 'Ben Two' and o.name = $1`,
    [company],
  )
  await page.goto(feed, { waitUntil: 'networkidle' })
  await expect(items(page)).toHaveCount(50)
  await expectNumber(page, '51', 'Notifications')
  await expect(page.getByText('Ben Two')).toHaveCount(0)

  await tell(company, 'New Ned')
  await cutOff(page, 'GET')
  await showMore(page).press('Enter')
  await expect(toasts(page)).toHaveText(/could not be reached/)
  await expect(items(page)).toHaveCount(50)
  await expect(showMore(page)).toBeFocused()
  await page.unroute('**/_serverFn/**')
  await showMore(page).press('Enter')
  await expect(items(page)).toHaveCount(51)
  await expect(toasts(page)).toHaveCount(0)
  await expect(items(page).last()).toContainText('Ben Two')
  await expect(items(page).last().getByRole('link')).toBeFocused()
  await expect(showMore(page)).toHaveCount(0)

  // The rest of a double click lands on a new one, and does not open it.
  await page.goto(feed, { waitUntil: 'networkidle' })
  await showMore(page).scrollIntoViewIfNeeded()
  const { x, y, width, height } = (await showMore(page).boundingBox())!
  await page.mouse.click(x + width / 2, y + height / 2)
  await page.waitForFunction(
    () => document.querySelectorAll('main li').length > 50,
  )
  await page.mouse.down({ clickCount: 2 })
  await page.mouse.up({ clickCount: 2 })
  await page.waitForTimeout(300)
  await expect(page).toHaveURL(feed)
  await expect(items(page)).toHaveCount(52)

  await page.goto(feed, { waitUntil: 'networkidle' })
  await expect(items(page)).toHaveCount(50)
  await cutOff(page, 'POST')
  await markAll(page).press('Enter')
  await expect(toasts(page)).toHaveText(/could not be reached/)
  await expect(unreadItems(page)).toHaveCount(50)
  await expect(markAll(page)).toBeFocused()
  await page.unroute('**/_serverFn/**')
  await markAll(page).press('Enter')
  await expect(toasts(page)).toHaveText(['Marked as read'])
  await expect(unreadItems(page)).toHaveCount(0)
  await expect(items(page).filter({ hasText: 'New Ned' })).toHaveCount(1)
  await expect(markAll(page)).toHaveCount(0)
  await expect(
    page.getByRole('main').getByRole('link', { name: 'Notification settings' }),
  ).toBeFocused()
  await expectNumber(page, '', 'Notifications')
  expect(await unreadOf(company)).toEqual({})
})

test('an old answer does not bring the number back', async ({ page }) => {
  const company = 'Late Numbers'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await tell(company, 'Ann One', 2)
  await page.clock.install()
  await page.goto(feed, { waitUntil: 'networkidle' })
  await expectNumber(page, '2', 'Notifications')

  // Read before the save, and there after it.
  const held = Promise.withResolvers<void>()
  let asked = 0
  await page.route('**/_serverFn/**', async (route) => {
    if (!isAbout(route.request().url(), 'newest') || asked++ > 0)
      return route.fallback()
    const response = await route.fetch()
    await held.promise
    // The page may have given up on it.
    await route.fulfill({ response }).catch(() => {})
  })
  await nextMinute(page)
  await expect.poll(() => asked).toBe(1)
  await markAll(page).click()
  await expectNumber(page, '', 'Notifications')
  held.resolve()
  await page.waitForLoadState('networkidle')
  await expectNumber(page, '', 'Notifications')
  await expect(unreadItems(page)).toHaveCount(0)
})

test('the pages work while the number cannot be loaded', async ({ page }) => {
  const company = 'Quiet Checks'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await tell(company, 'Ann One')
  await page.clock.install()
  await page.goto('/dashboard', { waitUntil: 'networkidle' })
  await expectNumber(page, '1', 'Home')
  await queryDatabase(
    'open',
    `update notification set read_at = now() from organization o
     where o.id = organization_id and o.name = $1`,
    [company],
  )
  // Nothing else asks by itself.
  await page.route('**/_serverFn/**', (route) => route.abort(), { times: 1 })
  const failed = page.waitForEvent('requestfailed')
  await nextMinute(page)
  const check = (await failed).url()
  await page.route(check, (route) => route.abort())
  await menu(page).getByRole('link', { name: 'Reports' }).click()
  await expect(heading(page, 'Reports')).toBeVisible()
  await expectNumber(page, '1', 'Reports')
  await expect(toasts(page)).toHaveCount(0)
  await page.unroute(check)
  await nextMinute(page)
  await expectNumber(page, '', 'Reports')
})

/** What the session of the only person in a company says. */
const sessionOf = async (company: string) =>
  queryDatabase<{ expires_at: string; updated_at: string }>(
    'open',
    `select expires_at::text, session.updated_at::text from session
     join member using (user_id) join organization o on o.id = organization_id
     where o.name = $1`,
    [company],
  )
const changeSession = (company: string, change: string) =>
  queryDatabase(
    'open',
    `update session set ${change} from member, organization o
     where member.user_id = session.user_id and o.id = organization_id
       and o.name = $1`,
    [company],
  )

test('an open tab does not keep someone signed in', async ({ page }) => {
  const company = 'Forgotten Tabs'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await tell(company, 'Ann One')
  await page.clock.install()
  await page.goto(feed, { waitUntil: 'networkidle' })
  await expectNumber(page, '1', 'Notifications')
  // Every other request would extend it now.
  await changeSession(
    company,
    `updated_at = now() - interval '3 days', expires_at = now() + interval '4 days'`,
  )
  const before = await sessionOf(company)
  await tell(company, 'Ann One')
  await nextMinute(page)
  await expectNumber(page, '2', 'Notifications')
  expect(await sessionOf(company)).toEqual(before)

  await changeSession(company, `expires_at = now() - interval '1 minute'`)
  const refused = page.waitForResponse((response) => response.status() === 401)
  await nextMinute(page)
  await refused
  await expectNumber(page, '', 'Notifications')
})

test('nobody else in the browser gets the number, and Back shows nothing', async ({
  page,
  browser,
}) => {
  test.slow()
  const company = 'Shared Counts'
  await signUpWithCompany(page, 'Olga Owner', company)
  await addTeammate(page, browser, 'Mia Mate')
  const [mia] = await queryDatabase<{ email: string }>(
    'open',
    `select email from "user" join member on user_id = "user".id
     join organization o on o.id = organization_id
     where o.name = $1 and "user".name = 'Mia Mate'`,
    [company],
  )
  await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await shareJobs(company)
  await tell(company, 'Ann One', 1, 'Olga Owner')
  await tell(company, 'Ann One', 3, 'Mia Mate')
  await page.clock.install()
  await page.goto(feed, { waitUntil: 'networkidle' })
  await expectNumber(page, '1', 'Notifications')

  const other = await page.context().newPage()
  await other.goto(feed)
  await expect(items(other)).toHaveCount(1)
  await other.getByRole('button', { name: /account menu$/ }).click()
  await other.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(other.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await other.goBack()
  await expect(other.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await expect(other.getByText('Ann One')).toHaveCount(0)

  await signIn(other, mia!.email)
  await expectNumber(other, '3', 'Home')
  await markAll(page).click()
  await expect(toasts(page)).toContainText('Someone else is signed in')
  await nextMinute(page)
  await expectNumber(page, '', 'Notifications')
  await expect(items(page)).toHaveCount(1)
  expect(await unreadOf(company)).toEqual({ 'Olga Owner': 1, 'Mia Mate': 3 })

  // Another company of the same person.
  await other.goto('/create-organization')
  await expect(
    other.getByRole('button', { name: 'Continue', exact: true }),
  ).toBeEnabled()
  await other.getByLabel('Company name').fill('Second Counts')
  await expect(other.getByText(/is available\./)).toBeVisible()
  await other.getByRole('button', { name: 'Continue', exact: true }).click()
  await expectNumber(other, '', 'Home')
})

test('a switch of company in another tab takes the number away', async ({
  page,
}) => {
  const company = 'First Counts'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await tell(company, 'Ann One')
  await page.clock.install()
  await page.goto('/dashboard', { waitUntil: 'networkidle' })
  await expectNumber(page, '1', 'Home')
  await queryDatabase(
    'open',
    `with added as (
       insert into organization (name, slug)
       values ('Next Counts', 'next-counts') returning id
     ), joined as (
       insert into member (organization_id, user_id, role)
       select added.id, member.user_id, 'owner' from added, member
       join organization o on o.id = organization_id where o.name = $1
       returning user_id, organization_id
     )
     update session set active_organization_id = joined.organization_id
     from joined where joined.user_id = session.user_id`,
    [company],
  )
  await nextMinute(page)
  await expectNumber(page, '', 'Home')
})

test('it all fits on a phone, with long names', async ({ page }) => {
  const company = 'Narrow Counts'
  await page.setViewportSize({ width: 375, height: 667 })
  await signUpWithCompany(page, 'Olga Owner', company)
  const name = `Bartholomew ${'n'.repeat(26)}`
  await createBoard(page, `Cook ${'t'.repeat(115)}`, { Applied: [name] })
  await page.goto(feed)
  await expect(page.getByText('No notifications yet')).toBeVisible()
  const jobs = menu(page).getByRole('link', { name: 'Jobs' })
  const before = await jobs.boundingBox()
  await tell(company, name, 120)
  await page.goto(feed, { waitUntil: 'networkidle' })
  await expectNumber(page, '99+', 'Notifications')
  for (const shown of [
    menu(page).getByRole('button', { name: 'Search' }),
    menu(page).getByRole('link', { name: 'Home' }),
    entry(page),
    jobs,
  ])
    await expect(shown).toBeInViewport({ ratio: 1 })
  expect(await menu(page).evaluate((row) => row.scrollLeft)).toBe(0)
  // A number moves nothing.
  expect(await jobs.boundingBox()).toEqual(before)
  const entryBox = (await entry(page).boundingBox())!
  const badge = (await entry(page).getByText('99+').boundingBox())!
  expect(badge.x + badge.width).toBeLessThanOrEqual(entryBox.x + entryBox.width)
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375)
  for (const row of [items(page).first(), items(page).last()])
    expect((await row.boundingBox())!.width).toBeLessThanOrEqual(375)

  // The list stays where it is when the button goes.
  const top = (await items(page).first().boundingBox())!.y
  await markAll(page).click()
  await expect(markAll(page)).toHaveCount(0)
  expect((await items(page).first().boundingBox())!.y).toBe(top)
})

test('new ones wait behind a button, and move nothing', async ({ page }) => {
  test.slow()
  const company = 'Waiting Room'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Cook', { Applied: ['Ann One', 'New Ned'] })
  await tell(company, 'Ann One', 3)
  await page.clock.install()
  for (const width of [1280, 375, 320]) {
    await page.setViewportSize({ width, height: 667 })
    await page.goto(feed, { waitUntil: 'networkidle' })
    const rows = await items(page).count()
    await expect(anyNew(page)).toHaveCount(0)
    const before = await places(page)
    // Later than the ones of the widths before.
    await tellNow(company, 'New Ned')
    await nextMinute(page)
    await expect(showNew(page, 1)).toBeVisible()
    await expectNumber(page, String(rows + 1), 'Notifications')
    await expect(items(page)).toHaveCount(rows)
    expect(await places(page)).toEqual(before)

    await tellNow(company, 'New Ned')
    await comeBack(page)
    await expect(showNew(page, 2)).toBeVisible()
    await page.waitForLoadState('networkidle')
    await expect(items(page)).toHaveCount(rows)
    expect(await places(page)).toEqual(before)
    await expectNumber(page, String(rows + 2), 'Notifications')

    // With the keyboard.
    await settings(page).focus()
    await page.keyboard.press('Shift+Tab')
    await expect(showNew(page, 2)).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(items(page)).toHaveCount(rows + 2)
    await expect(items(page).first().getByRole('link')).toBeFocused()
    await expect(items(page).first()).toContainText('New Ned')
    await expect(unreadItems(page)).toHaveCount(rows + 2)
    await expect(anyNew(page)).toHaveCount(0)
    expect(await places(page)).toEqual(before)
  }

  // Opening the page shows the latest at once, from the menu, with Back and from
  // the page itself. Nothing comes after that.
  const count = await items(page).count()
  await page.setViewportSize({ width: 1280, height: 667 })
  await menu(page).getByRole('link', { name: 'Jobs' }).click()
  await expect(heading(page, 'Jobs')).toBeVisible()
  await tellNow(company, 'New Ned')
  await countRows(page)
  await entry(page).click()
  await expect(heading(page, 'Notifications')).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(await rowCounts(page)).toBe(String(count + 1))

  await menu(page).getByRole('link', { name: 'Jobs' }).click()
  await expect(heading(page, 'Jobs')).toBeVisible()
  await tellNow(company, 'New Ned')
  await countRows(page)
  await page.goBack()
  await expect(heading(page, 'Notifications')).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(await rowCounts(page)).toBe(String(count + 2))

  await tellNow(company, 'New Ned')
  await entry(page).hover()
  await page.waitForTimeout(300)
  await expect(items(page)).toHaveCount(count + 2)
  await entry(page).click()
  await expect(items(page)).toHaveCount(count + 3)
  await expect(anyNew(page)).toHaveCount(0)
})

/** Tells everyone in the company of someone's application at this moment. */
const tellNow = (company: string, candidate: string, times = 1) =>
  queryDatabase(
    'open',
    `insert into notification
       (organization_id, user_id, application_id, type)
     select o.id, member.user_id, application.id, 'application'
     from organization o join member on member.organization_id = o.id
     join candidate on candidate.organization_id = o.id and full_name = $2
     join application on candidate_id = candidate.id,
       generate_series(1, $3::int)
     where o.name = $1`,
    [company, candidate, String(times)],
  )

/** Writes down each number of rows that is on the screen from now on. */
const countRows = (page: Page) =>
  page.evaluate(() => {
    const counts: number[] = []
    new MutationObserver(() => {
      const { length } = document.querySelectorAll('main li[id]')
      if (length === 0 || counts.at(-1) === length) return
      counts.push(length)
      document.documentElement.dataset.rowCounts = counts.join()
    }).observe(document.body, { childList: true, subtree: true })
  })
const rowCounts = (page: Page) =>
  page.evaluate(() => document.documentElement.dataset.rowCounts)

test('what waits stays unread when the list is marked as read', async ({
  page,
}) => {
  const company = 'Kept Unread'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Cook', { Applied: ['Ann One', 'New Ned'] })
  await tell(company, 'Ann One', 3)
  await page.goto(feed, { waitUntil: 'networkidle' })
  // The page does not know of this one yet.
  await tellNow(company, 'New Ned')
  await markAll(page).click()
  await expect(toasts(page)).toHaveText(['Marked as read'])
  await expect(unreadItems(page)).toHaveCount(0)
  await expect(items(page)).toHaveCount(3)
  await expect(markAll(page)).toHaveCount(0)
  await expect(showNew(page, 1)).toBeVisible()
  await expectNumber(page, '1', 'Notifications')
  expect(await unreadOf(company)).toEqual({ 'Olga Owner': 1 })
  const weight = (row: number) =>
    items(page)
      .nth(row)
      .getByText(/^New application/)
      .evaluate((text) => Number(getComputedStyle(text).fontWeight))

  // Without a connection, and then with one.
  await cutOff(page, 'GET')
  await showNew(page, 1).click()
  await expect(toasts(page).filter({ hasText: 'reached' })).toHaveCount(1)
  await expect(items(page)).toHaveCount(3)
  await expect(showNew(page, 1)).toBeVisible()
  await page.unroute('**/_serverFn/**')
  await showNew(page, 1).click()
  await expect(items(page)).toHaveCount(4)
  await expect(toasts(page).filter({ hasText: 'reached' })).toHaveCount(0)
  await expect(unreadItems(page)).toHaveCount(1)
  await expect(items(page).first()).toContainText('New Ned')
  await expect(items(page).first()).toContainText('Unread')
  await expect(markAll(page)).toBeVisible()
  await expectNumber(page, '1', 'Notifications')
  expect(await weight(0)).toBeGreaterThan(await weight(1))

  // Read in a second tab.
  const other = await page.context().newPage()
  await other.goto(feed)
  await items(other).first().getByRole('link').click()
  await expect(heading(other, 'New Ned')).toBeVisible()
  await expect.poll(() => unreadOf(company)).toEqual({})
  await tellNow(company, 'Ann One')
  await comeBack(page)
  await expect(unreadItems(page)).toHaveCount(0)
  await expect(items(page)).toHaveCount(4)
  await expect(showNew(page, 1)).toBeVisible()
  await expect(markAll(page)).toHaveCount(0)
})

test('an empty list stays empty until its button is pressed', async ({
  page,
}) => {
  const company = 'Empty Lists'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await page.clock.install()
  await page.goto(feed, { waitUntil: 'networkidle' })
  await tellNow(company, 'Ann One')
  await nextMinute(page)
  await expect(showNew(page, 1)).toBeVisible()
  await expect(page.getByText('No notifications yet')).toBeVisible()
  await expect(markAll(page)).toHaveCount(0)
  await comeBack(page)
  await page.waitForLoadState('networkidle')
  await expect(page.getByText('No notifications yet')).toBeVisible()
  await showNew(page, 1).click()
  await expect(unreadItems(page)).toHaveCount(1)
  await expect(items(page).first().getByRole('link')).toBeFocused()
  await expect(anyNew(page)).toHaveCount(0)
})

test('new and older ones come together, once each', async ({ page }) => {
  const company = 'Long Waits'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Cook', { Applied: ['Ann One', 'New Ned'] })
  await tell(company, 'Ann One', 120)
  await page.goto(feed, { waitUntil: 'networkidle' })
  await showMore(page).click()
  await expect(items(page)).toHaveCount(100)
  await tellNow(company, 'New Ned', 2)
  await comeBack(page)
  // A double click opens nothing.
  await showNew(page, 2).dblclick()
  await expect(items(page)).toHaveCount(102)
  await page.waitForTimeout(300)
  await expect(page).toHaveURL(feed)
  await expect(items(page).filter({ hasText: 'New Ned' })).toHaveCount(2)
  await expect(items(page).first().getByRole('link')).toBeFocused()
  await showMore(page).click()
  await expect(items(page)).toHaveCount(122)
  const ids = await items(page).evaluateAll((rows) => rows.map(({ id }) => id))
  const all = await queryDatabase<{ id: string }>(
    'open',
    `select n.id from notification n join organization o on o.id = n.organization_id
     where o.name = $1 order by n.created_at desc, n.id desc`,
    [company],
  )
  expect(ids).toEqual(all.map(({ id }) => id))

  // More than a page of new ones, all at once.
  await tellNow(company, 'New Ned', 130)
  await comeBack(page)
  await showNew(page, '99+').click()
  await expect(items(page)).toHaveCount(252)
})

for (const last of ['older ones', 'the marking'] as const)
  test(`older ones that load during "Mark all as read" are read, with ${last} last`, async ({
    page,
  }) => {
    const company = `Overlap ${last}`
    await signUpWithCompany(page, 'Olga Owner', company)
    await createBoard(page, 'Cook', { Applied: ['Ann One'] })
    await tell(company, 'Ann One', 60)
    await page.goto(feed, { waitUntil: 'networkidle' })
    const older = await hold(page, (route) =>
      isAbout(route.request().url(), 'after'),
    )
    const marking = await hold(
      page,
      (route) => route.request().method() === 'POST',
    )
    await showMore(page).click()
    // From before they were marked.
    await older.answered
    await markAll(page).click()
    await marking.answered
    if (last === 'older ones') {
      marking.letGo()
      await expect(toasts(page)).toHaveText(['Marked as read'])
      await expect(items(page)).toHaveCount(50)
      older.letGo()
    } else {
      older.letGo()
      await expect(items(page)).toHaveCount(60)
      marking.letGo()
    }
    await expect(items(page)).toHaveCount(60)
    await expect(unreadItems(page)).toHaveCount(0)
    await expect(toasts(page)).toHaveText(['Marked as read'])
    await expectNumber(page, '', 'Notifications')
  })

test('a press takes away the error of an earlier one, whichever button it was', async ({
  page,
  context,
}) => {
  test.slow()
  const company = 'Button Errors'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Cook', { Applied: ['Ann One', 'New Ned'] })
  await tell(company, 'Ann One', 60)
  /** Opens the page, with one that waits. */
  const open = async () => {
    await page.goto(feed, { waitUntil: 'networkidle' })
    await tellNow(company, 'New Ned')
    await comeBack(page)
    await expect(showNew(page, 1)).toBeVisible()
  }
  // An error fades after four seconds, so nothing here may wait for that.
  const failTo = async (...buttons: Locator[]) => {
    await context.setOffline(true)
    for (const button of buttons) {
      await button.click()
      await expect(button).toHaveAttribute('aria-disabled', 'false')
      await expect(toasts(page)).toHaveText([/could not be reached/], {
        timeout: 2000,
      })
    }
    await context.setOffline(false)
    expect(await toasts(page).count()).toBe(1)
  }

  await open()
  await failTo(showNew(page, 1), showMore(page), markAll(page))
  await showNew(page, 1).click()
  await expect(items(page)).toHaveCount(51)
  // Gone at once, not because it faded.
  await expect(toasts(page)).toHaveCount(0, { timeout: 1000 })
  await failTo(markAll(page))
  await showMore(page).click()
  await expect(items(page)).toHaveCount(61)
  await expect(toasts(page)).toHaveCount(0, { timeout: 1000 })

  for (const button of [showNew(page, 1), showMore(page)]) {
    await open()
    await failTo(button)
    await markAll(page).click()
    await expect(toasts(page).filter({ hasText: 'Marked' })).toBeVisible()
    expect(await toasts(page).allTextContents()).toEqual(['Marked as read'])
    await expect(unreadItems(page)).toHaveCount(0)
  }
})

test('an error that comes after another button was pressed stays', async ({
  page,
}) => {
  const company = 'Later Errors'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await tell(company, 'Ann One', 60)
  await page.goto(feed, { waitUntil: 'networkidle' })
  const marking = await hold(
    page,
    (route) => route.request().method() === 'POST',
  )
  const cut = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    if (!isAbout(route.request().url(), 'after')) return route.fallback()
    await cut.promise
    await route.abort()
  })
  await showMore(page).click()
  await markAll(page).click()
  await marking.answered
  cut.resolve()
  await expect(toasts(page)).toHaveText([/could not be reached/])
  marking.letGo()
  await expect(toasts(page)).toHaveCount(2)
  await expect(toasts(page).filter({ hasText: 'reached' })).toHaveCount(1)
  await expect(toasts(page).filter({ hasText: 'Marked as read' })).toHaveCount(
    1,
  )
  await expect(unreadItems(page)).toHaveCount(0)
  await expect(items(page)).toHaveCount(50)

  // Two that fail together leave one.
  await page.unrouteAll()
  await tell(company, 'Ann One')
  await page.goto(feed, { waitUntil: 'networkidle' })
  const cutBoth = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    await cutBoth.promise
    await route.abort()
  })
  await showMore(page).click()
  await markAll(page).click()
  cutBoth.resolve()
  for (const button of [showMore(page), markAll(page)])
    await expect(button).toHaveAttribute('aria-disabled', 'false')
  // Before one can fade.
  await expect(toasts(page)).toHaveText([/could not be reached/], {
    timeout: 2000,
  })
})

test('the answer to a button does nothing to a later visit', async ({
  page,
}) => {
  const company = 'Later Visits'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await tell(company, 'Ann One', 60)
  await page.goto(feed, { waitUntil: 'networkidle' })
  const older = await hold(page, (route) =>
    isAbout(route.request().url(), 'after'),
  )
  await showMore(page).click()
  await older.answered
  await menu(page).getByRole('link', { name: 'Jobs' }).click()
  await expect(heading(page, 'Jobs')).toBeVisible()
  await entry(page).click()
  await expect(items(page)).toHaveCount(50)
  older.letGo()
  await page.waitForTimeout(500)
  await expect(items(page)).toHaveCount(50)
})

test('the buttons and numbers fit, and move nothing', async ({ page }) => {
  test.slow()
  const company = 'Fitting Buttons'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await page.clock.install()
  const jobs = menu(page).getByRole('link', { name: 'Jobs' })
  const bell = entry(page).locator('svg')
  const number = (text: string) => entry(page).getByText(text)
  await page.setViewportSize({ width: 375, height: 667 })
  await page.goto(feed, { waitUntil: 'networkidle' })
  const without = [await bell.boundingBox(), await jobs.boundingBox()]
  await tell(company, 'Ann One', 5)
  const ends: number[] = []
  for (const text of ['5', '99+']) {
    if (text === '99+') await tellNow(company, 'Ann One', 100)
    await page.setViewportSize({ width: 375, height: 667 })
    await page.goto(feed, { waitUntil: 'networkidle' })
    await expectNumber(page, text, 'Notifications')
    expect([await bell.boundingBox(), await jobs.boundingBox()]).toEqual(
      without,
    )
    const bellBox = (await bell.boundingBox())!
    expect((await number(text).boundingBox())!.x).toBeGreaterThanOrEqual(
      bellBox.x + bellBox.width * 0.75,
    )
    for (const shown of [
      menu(page).getByRole('button', { name: 'Search' }),
      menu(page).getByRole('link', { name: 'Home' }),
      entry(page),
      jobs,
    ])
      await expect(shown).toBeInViewport({ ratio: 1 })
    await page.setViewportSize({ width: 1280, height: 667 })
    const box = (await number(text).boundingBox())!
    ends.push(box.x + box.width)
  }
  expect(ends[1]).toBeCloseTo(ends[0]!, 1)

  for (const width of [320, 360, 375, 640, 768, 1280]) {
    await page.setViewportSize({ width, height: 667 })
    await page.goto(feed, { waitUntil: 'networkidle' })
    const before = await places(page)
    await tellNow(company, 'Ann One', 100)
    await nextMinute(page)
    await expect(showNew(page, '99+')).toBeVisible()
    const card = (await page.getByRole('main').boundingBox())!
    for (const button of [showNew(page, '99+'), markAll(page)]) {
      const box = (await button.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(card.x + 20)
      expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width - 20)
    }
    expect(await overflow(page)).toBeLessThanOrEqual(0)
    expect(await places(page)).toEqual(before)
    await markAll(page).click()
    await expect(markAll(page)).toHaveCount(0)
    expect(await overflow(page)).toBeLessThanOrEqual(0)
    // A read row can be a line shorter, and the first one is at its place.
    const after = await places(page)
    expect(after.map((box) => box!.y)).toEqual(before.map((box) => box!.y))
  }
})

test.describe('with billing on', () => {
  test.use({ baseURL: 'http://localhost:3105' })

  test('a read-only company can still mark them as read', async ({ page }) => {
    const company = 'Lapsed Counts'
    await signUpWithCompany(page, 'Olga Owner', company)
    await createDraft(page, 'Cook', 'Work')
    await queryDatabase(
      'billing',
      `with person as (
         insert into candidate (organization_id, full_name, email)
         select o.id, who, who || '@example.com' from organization o,
           (values ('Ann One'), ('Ben Two')) as t (who)
         where o.name = $1 returning id, organization_id
       )
       insert into application
         (organization_id, job_id, candidate_id, stage_id, origin)
       select job.organization_id, job.id, person.id, stage.id, 'sourced'
       from person join job using (organization_id)
       join stage on stage.job_id = job.id and stage.name = 'Applied'`,
      [company],
    )
    await tell(company, 'Ann One', 1, '%', 'billing')
    await tell(company, 'Ben Two', 1, '%', 'billing')
    await queryDatabase(
      'billing',
      `update subscription set trial_ends_at = now() - interval '1 minute'
       from organization where organization.id = organization_id and name = $1`,
      [company],
    )
    await page.goto(feed)
    await expect(page.getByText(/read-only until a plan/)).toBeVisible()
    await expectNumber(page, '2', 'Notifications')
    await items(page).filter({ hasText: 'Ann One' }).getByRole('link').click()
    await expect(heading(page, 'Ann One')).toBeVisible()
    await expectNumber(page, '1', 'Ann One, Cook')
    await page.goBack()
    await markAll(page).click()
    await expectNumber(page, '', 'Notifications')

    await settings(page).click()
    const mentions = page.getByRole('switch', { name: 'Mentions In app' })
    await mentions.click()
    await expect(page.getByText('Changes saved')).toBeVisible()
    await page.reload()
    await expect(mentions).not.toBeChecked()
  })
})
