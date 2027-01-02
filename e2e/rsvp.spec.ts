import AxeBuilder from '@axe-core/playwright'
import type { Browser, Page } from '@playwright/test'
import {
  addCandidate,
  createBoard,
  createDraft,
  emailedLink,
  expect,
  holdScripts,
  holdSending,
  newVisitor,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const accepted = 'You accepted this interview.'
const declined = 'You declined this interview.'
const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
/** The only button for an answer: filled, or the quiet one. */
async function expectButton(
  page: Page,
  name: string,
  variant: 'default' | 'outline',
) {
  await expect(
    page.getByRole('button', { name: /^(Accept|Decline) / }),
  ).toHaveText([name])
  await expect(button(page, name)).toHaveAttribute('data-variant', variant)
}
const message = (page: Page, text: string) =>
  page.getByRole('paragraph').filter({ hasText: text })

/** Adds an interview on the open application, and emails everyone. */
async function invite(page: Page) {
  await button(page, 'Add interview').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Date', { exact: true }).fill('2099-01-06')
  await dialog.getByLabel('Start time').fill('14:00')
  await dialog.getByLabel('Notes (optional)').fill('Secret note')
  await dialog.getByLabel(/^Email the candidate/).check()
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0)
}

/** A job with one person, who is invited to an interview. Ends on their
 * application. Returns the links in the newest email to them. */
async function inviteOne(page: Page, company: string, name: string) {
  await signUpWithCompany(page, 'Olga Owner', company)
  const board = await createBoard(page, 'Baker', { Applied: [name] })
  await page.getByRole('link', { name }).click()
  await invite(page)
  return { board, ...(await links(name)) }
}

async function links(name: string) {
  const accept = await emailedLink(
    'open',
    `${name.replaceAll(' ', '.')}@example.com`,
    'Your interview',
  )
  const [row] = await queryDatabase<{ text: string }>(
    'open',
    `select data->>'text' as text from pgboss.job
     where name = 'email' and data->>'text' like '%' || $1 || '%'`,
    [accept],
  )
  return {
    accept,
    decline: row!.text.match(/Decline interview: (\S+)/)![1]!,
  }
}

const interviews = (page: Page) => page.locator('#interviews li')
const badge = (page: Page, text: string) =>
  interviews(page).getByText(text, { exact: true })
/** What the timeline says about answers, the newest first. */
const answers = (page: Page) =>
  page
    .getByRole('tabpanel', { name: 'Activity' })
    .getByRole('listitem')
    .filter({ hasText: / (accepted|declined) the interview of / })

async function openLink(browser: Browser, link: string) {
  const visitor = await newVisitor(browser, new URL(link).origin)
  const response = await visitor.goto(link)
  expect(response!.status()).toBe(200)
  return { visitor, response: response! }
}

test('a candidate declines and accepts, and the team sees it', async ({
  page,
  browser,
}) => {
  test.slow()
  const name = 'Rita Reply'
  const { board, accept, decline } = await inviteOne(page, 'Reply Bakery', name)
  await expect(badge(page, 'No answer yet')).toBeVisible()

  // A look at either changes nothing.
  const { visitor, response } = await openLink(browser, accept)
  expect(response.headers()).toMatchObject({
    'cache-control': 'private, no-store',
    'x-frame-options': 'DENY',
  })
  await expect(visitor).toHaveTitle('Your interview · Reply Bakery')
  await expect(visitor.locator('meta[name=robots]')).toHaveAttribute(
    'content',
    'noindex',
  )
  await expect(button(visitor, 'Accept interview')).toBeEnabled()
  await visitor.goto(decline)
  await expect(button(visitor, 'Decline interview')).toBeEnabled()
  const main = visitor.getByRole('main')
  await expect(main).toContainText('Baker')
  await expect(main).toContainText(/When: Tuesday,? 6 January 2099 at 14:00 \(/)
  await expect(main).toContainText('Length: 60 minutes')
  expect(await visitor.content()).not.toMatch(/Rita|Olga|Secret|example\.com/)
  // The team's page is slow: its scripts start after the candidate's answer.
  const release = await holdScripts(page)
  await page.reload({ waitUntil: 'commit' })
  await expect(badge(page, 'No answer yet')).toBeVisible()
  await expect(answers(page)).toHaveCount(0)

  await button(visitor, 'Decline interview').click()
  await expect(message(visitor, declined)).toBeFocused()
  await expect(message(visitor, declined)).toContainText(
    'To find another time, reply to the invitation email.',
  )
  await expect(button(visitor, 'Accept instead')).toBeEnabled()
  await release()
  await page.waitForLoadState('networkidle')
  // It does not show the answer, so it does not mark it as read.
  await expect(badge(page, 'No answer yet')).toBeVisible()
  await page.goto('/dashboard/feed')
  const told = page
    .getByRole('list', { name: 'Notifications' })
    .getByRole('listitem')
  await expect(told).toHaveCount(1)
  await expect(told).toContainText(/Unread.*Rita Reply declined the interview/)
  // A look at the application marks it as read.
  await told.getByRole('link').click()
  await expect(badge(page, 'Declined')).toBeVisible()
  await expect(badge(page, 'No answer yet')).toHaveCount(0)
  await expect(answers(page)).toHaveText([/^Rita Reply declined the interview/])
  await page.goto(board)
  await expect(
    page.getByRole('main').getByRole('listitem').filter({ hasText: name }),
  ).toContainText(/Interview .+, declined/)
  await page.goto('/dashboard/feed')

  await button(visitor, 'Accept instead').click()
  await expect(message(visitor, accepted)).toBeFocused()
  await expect(button(visitor, 'Decline instead')).toBeEnabled()
  await page.reload()
  // The first keeps the answer that it was made for.
  await expect(told).toContainText([
    'Rita Reply accepted the interview',
    'Rita Reply declined the interview',
  ])
  await told.first().getByRole('link').click()
  await expect(badge(page, 'Accepted')).toBeVisible()
  await expect(answers(page)).toHaveCount(2)

  // The other link knows the answer too, and so does the page after Back.
  await visitor.goto(accept)
  await expect(message(visitor, accepted)).toBeVisible()
  await button(visitor, 'Decline instead').click()
  await expect(message(visitor, declined)).toBeFocused()
  await expect(button(visitor, 'Accept instead')).toBeEnabled()
  await visitor.getByRole('link', { name: 'Reply Bakery' }).click()
  await expect(
    visitor.getByRole('heading', { name: 'Jobs at Reply Bakery' }),
  ).toBeVisible()
  await visitor.goBack()
  await expect(message(visitor, declined)).toBeVisible()
  await expect(message(visitor, accepted)).toHaveCount(0)
})

test('a press is never lost, doubled or for a time that nobody saw', async ({
  page,
  browser,
}) => {
  test.slow()
  const { accept } = await inviteOne(page, 'Pressed Bakery', 'Petra Press')
  const visitor = await newVisitor(browser, new URL(accept).origin)
  const release = await holdScripts(visitor)
  await visitor.goto(accept, { waitUntil: 'commit' })
  await expect(button(visitor, 'Accept interview')).toBeDisabled()
  await release()
  await expect(button(visitor, 'Accept interview')).toBeEnabled()

  // Without a connection, the page stays and says so.
  const failing = await holdSending(visitor)
  await button(visitor, 'Accept interview').click()
  await expect(button(visitor, 'Saving…')).toBeDisabled()
  failing.fail()
  await expect(visitor.getByRole('alert')).toHaveText(
    'HirePug could not be reached. Check your connection and try again.',
  )
  await expect(button(visitor, 'Accept interview')).toBeFocused()
  await visitor.unroute('**/_serverFn/**')

  // The second half of a double click does not take the answer back.
  await button(visitor, 'Accept interview').dblclick()
  await expect(message(visitor, accepted)).toBeFocused()
  await expect(visitor.getByRole('alert')).toHaveCount(0)
  await button(visitor, 'Decline instead').dblclick()
  await expect(message(visitor, declined)).toBeFocused()
  await page.reload()
  await expect(answers(page)).toHaveCount(2)
  await expect(badge(page, 'Declined')).toBeVisible()

  // The team moves it while the page is open.
  await button(page, 'Edit').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Start time').fill('15:00')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(badge(page, 'No answer yet')).toBeVisible()
  await button(visitor, 'Accept instead').click()
  await expect(visitor.getByRole('alert')).toHaveText(
    'The time of this interview has changed. Check the new time, then answer again.',
  )
  await expect(visitor.getByRole('main')).toContainText('at 15:00')
  await expect(message(visitor, declined)).toHaveCount(0)
  // Nothing was saved, so this is the next step again.
  await expectButton(visitor, 'Accept interview', 'default')
  await page.reload()
  await expect(badge(page, 'No answer yet')).toBeVisible()
  await button(visitor, 'Accept interview').click()
  await expect(message(visitor, accepted)).toBeFocused()
  await page.reload()
  await expect(badge(page, 'Accepted')).toBeVisible()
})

test('after a press, the button for the other answer is the quiet one', async ({
  page,
  browser,
}) => {
  test.slow()
  const { accept, decline } = await inviteOne(
    page,
    'Quiet Button Bakery',
    'Quinn Quiet',
  )
  const { visitor } = await openLink(browser, decline)
  await expectButton(visitor, 'Decline interview', 'default')
  await button(visitor, 'Decline interview').click()
  await expect(message(visitor, declined)).toBeFocused()
  await expectButton(visitor, 'Accept instead', 'outline')

  // What a link shows when it is opened does not depend on the presses before.
  await visitor.reload()
  await expectButton(visitor, 'Accept instead', 'outline')
  for (let time = 0; time < 2; time++) {
    await button(visitor, 'Accept instead').click()
    await expect(message(visitor, accepted)).toBeFocused()
    await expectButton(visitor, 'Decline instead', 'outline')
    if (time === 0) {
      await button(visitor, 'Decline instead').click()
      await expect(message(visitor, declined)).toBeFocused()
      await expectButton(visitor, 'Accept instead', 'outline')
    }
  }
  // A failed one changes nothing.
  const failing = await holdSending(visitor)
  await button(visitor, 'Decline instead').click()
  await expect(button(visitor, 'Saving…')).toBeDisabled()
  failing.fail()
  await expect(visitor.getByRole('alert')).toBeVisible()
  await expect(message(visitor, accepted)).toBeVisible()
  await expectButton(visitor, 'Decline instead', 'outline')
  await visitor.unroute('**/_serverFn/**')

  await visitor.reload()
  await expectButton(visitor, 'Decline interview', 'default')
  await visitor.goto(accept)
  await expectButton(visitor, 'Decline instead', 'outline')
  await button(visitor, 'Decline instead').click()
  await expect(message(visitor, declined)).toBeFocused()
  await expectButton(visitor, 'Accept instead', 'outline')
  await visitor.reload()
  await expectButton(visitor, 'Accept interview', 'default')
})

test('a link stops with its interview, and while the candidate is deleted', async ({
  page,
  browser,
}) => {
  test.slow()
  const { accept } = await inviteOne(page, 'Stopped Bakery', 'Stella Stop')
  const application = page.url()
  const { visitor } = await openLink(browser, accept)
  const expectGone = async (works = false) => {
    await expect(button(visitor, 'Accept interview')).toBeEnabled()
    await button(visitor, 'Accept interview').click()
    if (works) return expect(message(visitor, accepted)).toBeFocused()
    await expect(visitor.getByRole('alert')).toHaveText(
      'This link does not work any more.',
    )
    // The page stays as it is for the next case.
    const response = await visitor.request.get(accept)
    expect(response.status()).toBe(404)
  }
  const last = accept.at(-1) === 'a' ? 'b' : 'a'
  const changed = await visitor.request.get(accept.slice(0, -1) + last)
  expect(changed.status()).toBe(404)

  const applicationId = application.split('/').at(-1)!
  const setDeleted = (to: string) =>
    queryDatabase(
      'open',
      `with moved as (
         update application set deleted_at = ${to} where id = $1
         returning candidate_id
       )
       update candidate set deleted_at = ${to}
       where id in (select candidate_id from moved)`,
      [applicationId],
    )
  await setDeleted('now()')
  await expectGone()
  await setDeleted('null')
  for (const change of [
    "status = 'canceled'",
    "status = 'completed'",
    "starts_at = now() - interval '61 minutes'",
  ]) {
    const [before] = await queryDatabase<{ starts_at: Date }>(
      'open',
      `select starts_at from interview where application_id = $1`,
      [applicationId],
    )
    const set = (what: string, ...values: string[]) =>
      queryDatabase(
        'open',
        `update interview set ${what} where application_id = $1`,
        [applicationId, ...values],
      )
    await set(change)
    await expectGone()
    await set(
      "status = 'scheduled', starts_at = $2::timestamptz",
      before!.starts_at.toISOString(),
    )
  }
  await visitor.goto(accept.slice(0, -1) + last)
  await expect(
    visitor.getByRole('heading', { name: 'Page not found' }),
  ).toBeVisible()
  await visitor.goto(accept)
  await expectGone(true)
  await page.reload()
  await expect(answers(page)).toHaveCount(1)
})

test('the page fits on a phone with the longest names', async ({
  page,
  browser,
}) => {
  const company = 'Interviewzusagenverwaltungsgesellschaf'
  const { accept } = await inviteOne(page, company, 'Nora Narrow')
  const title = `Baker ${'of very long and winding loaves '.repeat(4)}`
  await queryDatabase(
    'open',
    `update job set title = left($2, 120) where organization_id in
       (select id from organization where name = $1)`,
    [company, title],
  )
  const visitor = await newVisitor(browser, new URL(accept).origin)
  // Before the page opens: a colour that has begun to change goes on.
  await visitor.emulateMedia({ reducedMotion: 'reduce' })
  await visitor.goto(accept)
  const expectFits = async () => {
    for (const width of [375, 1280]) {
      await visitor.setViewportSize({ width, height: 720 })
      expect(
        await visitor.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width)
      const { violations } = await new AxeBuilder({ page: visitor })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
      expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([])
    }
  }
  await expect(button(visitor, 'Accept interview')).toBeEnabled()
  await expectFits()
  await button(visitor, 'Accept interview').click()
  await expect(message(visitor, accepted)).toBeFocused()
  await button(visitor, 'Decline instead').click()
  await expect(message(visitor, declined)).toBeFocused()
  await expectFits()
})

test('the links work beside a careers hostname', async ({ browser }) => {
  test.slow()
  const page = await newVisitor(browser, 'http://localhost:3104')
  await signUpWithCompany(page, 'Olga Owner', 'Hostname Bakery')
  await createDraft(page, 'Baker', 'Work')
  const email = await addCandidate(page, 'Hanna Host')
  await invite(page)
  const accept = await emailedLink('careers', email, 'Your interview')
  expect(new URL(accept).host).toBe('localhost:3104')
  const { visitor } = await openLink(browser, accept)
  await button(visitor, 'Accept interview').click()
  await expect(message(visitor, accepted)).toBeFocused()
  await page.reload()
  await expect(badge(page, 'Accepted')).toBeVisible()
})
