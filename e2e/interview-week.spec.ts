import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import {
  addTeammate,
  createBoard,
  expect,
  queryDatabase,
  recordedEmails,
  signUpWithCompany,
  test,
} from './fixtures.ts'

// The form of an interview: the week beside it, and the email that is read before
// it goes. The week of 5 January 2099 starts on a Monday.

test.use({
  timezoneId: 'Europe/Berlin',
  // No colours halfway through a fade, for axe.
  contextOptions: { reducedMotion: 'reduce' },
})

const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog')
const date = (page: Page) => page.getByLabel('Date', { exact: true })
const time = (page: Page) => page.getByLabel('Start time')
const minutes = (page: Page) => page.getByLabel('Length in minutes')
const invite = (page: Page) => page.getByLabel(/^Email the candidate/)
const planned = (page: Page) => page.locator('#interviews li')
const week = (page: Page) => page.getByRole('region', { name: 'Week' })
const day = (page: Page, name: string) =>
  week(page).locator(`[data-day="${name}"]`)
const slot = (page: Page, name: string, at: string) =>
  day(page, name).locator(`[data-slot="${at}"]`)
const mark = (page: Page) => week(page).locator('[data-chosen]')
/** What a screen reader says of the week. */
const list = (page: Page) => week(page).getByRole('listitem')
const message = (page: Page) => dialog(page).locator('[data-body]')
const none = 'No other interviews this week.'

/** Whether a request is for what the interviewers have. */
const isWeek = (url: URL) =>
  url.pathname.includes('/_serverFn/') && url.href.includes('monday')

const applicationId = (page: Page) => page.url().split('/').at(-1)!

/** Plans an interview for someone, in the database. */
const plan = (
  company: string,
  candidate: string,
  interviewer: string,
  at: string,
  length = 60,
) =>
  queryDatabase(
    'open',
    `with planned as (
       insert into interview (organization_id, application_id, starts_at,
         duration_minutes, time_zone, location_or_link, notes)
       select application.organization_id, application.id, $4, $5, 'UTC',
         'Secret place', 'Secret note'
       from application join candidate on candidate.id = candidate_id
       join organization on organization.id = application.organization_id
       where organization.name = $1 and full_name = $2
       returning id, organization_id
     )
     insert into interview_interviewer (interview_id, organization_id, user_id)
     select planned.id, planned.organization_id, "user".id
     from planned join member using (organization_id)
     join "user" on "user".id = member.user_id and "user".name = $3`,
    [company, candidate, interviewer, at, String(length)],
  )

async function openPerson(page: Page, name: string) {
  await page.getByRole('link', { name, exact: true }).click()
  await expect(page.getByRole('heading', { name })).toBeVisible()
}

/** Where the marked block starts and how long it is, in minutes. */
const marked = (page: Page) =>
  mark(page).evaluateAll((blocks) =>
    blocks.map((block) => {
      const column = block.parentElement!
      const inDay = (pixels: number) =>
        Math.round((pixels / column.offsetHeight) * 288) * 5
      const { offsetTop, offsetHeight } = block as HTMLElement
      return [column.dataset.day, inDay(offsetTop), inDay(offsetHeight)]
    }),
  )

/** Presses the slot in the lower right corner of the week, which is partly out of
 * sight there. The week stays where it is. */
async function pressAtTheEdge(page: Page) {
  const place = () =>
    week(page).evaluate((box) => {
      const { right, bottom } = box.getBoundingClientRect()
      const [x, y] = [right - 24, bottom - 24]
      const at = document.elementFromPoint(x, y) as HTMLElement
      return {
        x,
        y,
        scroll: [box.scrollLeft, box.scrollTop],
        slot: [at.parentElement?.dataset.day, at.dataset.slot],
        // How much of the day and the hour after the press is out of sight.
        isCut:
          at.getBoundingClientRect().right > right + 1 ||
          at.getBoundingClientRect().bottom + 44 > bottom,
      }
    })
  const before = await place()
  expect(before.isCut).toBe(true)
  // Not `click` of the slot, which would scroll to it first.
  await page.mouse.click(before.x, before.y)
  await expect(date(page)).toHaveValue(before.slot[0]!)
  await expect(time(page)).toHaveValue(before.slot[1]!)
  await expect(mark(page)).toHaveCount(1)
  const after = await week(page).evaluate((box) => {
    const { right, bottom } = box.getBoundingClientRect()
    return {
      x: right - 24,
      y: bottom - 24,
      scroll: [box.scrollLeft, box.scrollTop],
    }
  })
  expect(after).toEqual({ x: before.x, y: before.y, scroll: before.scroll })
}

/** Neither the page nor the dialog is wider than the window. */
const fits = async (page: Page) =>
  expect(
    await page.evaluate(() =>
      [
        document.documentElement,
        ...document.querySelectorAll('[role=dialog]'),
      ].map((part) => part.scrollWidth - part.clientWidth),
    ),
  ).toEqual([0, 0])

const expectAccessible = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page })
    .options({ rules: { 'label-content-name-mismatch': { enabled: true } } })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(violations.map(({ id, nodes }) => [id, nodes[0]?.html])).toEqual([])
}

/** All that a save or an email would leave behind. */
const saved = async (page: Page) =>
  (
    await queryDatabase<{ saved: unknown }>(
      'open',
      `select json_build_array(
         (select json_agg(interview) from interview where application_id = $1),
         (select count(*) from activity where application_id = $1),
         (select count(*) from email_message where application_id = $1)
       ) as saved`,
      [applicationId(page)],
    )
  )[0]!.saved

test('a time from the week, and an email that is read before it goes', async ({
  page,
}) => {
  const company = 'Week Plans'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Baker', { Applied: ['Wes Week'] })
  await queryDatabase(
    'open',
    `with org as (select id from organization where name = $1),
       template as (
         insert into event_template
           (organization_id, name, duration_minutes, location_type, location,
            instructions, include_candidate, position)
         select id, 'Trial', 90, 'address', '12 Main Street', 'Bring an apron.',
           true, 9 from org returning id
       )
     update stage set event_template_id = template.id from org, template
     where stage.organization_id = org.id and stage.name = 'Applied'`,
    [company],
  )
  await openPerson(page, 'Wes Week')
  const untouched = await saved(page)
  await button(page, 'Add interview').click()
  await expect(minutes(page)).toHaveValue('90')
  await expect(page.getByLabel('Type', { exact: true })).toHaveValue('address')
  await expect(page.getByLabel('Instructions (optional)')).toHaveValue(
    'Bring an apron.',
  )
  await expect(dialog(page)).toContainText('Times in Europe/Berlin')
  await expect(dialog(page).getByText(none)).toBeVisible()
  await expect(slot(page, await today(page), '08:00')).toBeVisible()

  // The buttons only turn the page of the week.
  await date(page).fill('2099-01-05')
  await button(page, 'Next week').click()
  await expect(day(page, '2099-01-12')).toBeVisible()
  await button(page, 'Previous week').click()
  await button(page, 'Previous week').click()
  await expect(day(page, '2098-12-29')).toBeVisible()
  await expect(date(page)).toHaveValue('2099-01-05')
  await button(page, 'Next week').click()
  // A date that is chosen again shows its own week, not the turned one.
  await button(page, 'Next week').click()
  await date(page).fill('2099-03-02')
  await date(page).fill('2099-01-05')
  await expect(day(page, '2099-01-05')).toBeVisible()
  // Nothing is saved by it, and the errors of what was empty are gone.
  await button(page, 'Save').click()
  await expect(dialog(page).getByText('Choose a time.')).toBeVisible()
  await pressAtTheEdge(page)
  // A time that is typed is brought into sight.
  await time(page).fill('20:00')
  await expect(mark(page)).toBeInViewport({ ratio: 1 })
  await slot(page, '2099-01-07', '14:30').click()
  await expect(dialog(page).getByText('Choose a time.')).toHaveCount(0)
  await expect(date(page)).toHaveValue('2099-01-07')
  await expect(time(page)).toHaveValue('14:30')
  await expect.poll(() => marked(page)).toEqual([['2099-01-07', 870, 90]])

  await expect(button(page, 'Next: Preview')).toHaveCount(0)
  await invite(page).check()
  await expect(button(page, 'Save')).toHaveCount(0)
  await page.getByLabel('Invite the candidate').uncheck()
  await expect(button(page, 'Save')).toBeVisible()
  await page.getByLabel('Invite the candidate').check()
  await page.getByLabel('Notes (optional)').fill('For us')

  const preview = button(page, 'Next: Preview')
  // The second click of a double click does not send it.
  await preview.dblclick()
  const title = page.getByRole('heading', { name: 'Preview the invitation' })
  await expect(title).toBeFocused()
  await expect(button(page, 'Send and save')).toBeEnabled()
  for (const text of [
    'Olga Owner',
    'Wes Week <Wes.Week@example.com>',
    'Your interview for Baker',
    'interview.ics',
    '7 January 2099 at 14:30',
    'Length: 90 minutes',
    'Where: 12 Main Street',
    'Bring an apron.',
    `Sent by the hiring team of ${company}.`,
    'The interviewers get their own email with a calendar file.',
  ])
    await expect(
      dialog(page).getByText(text).filter({ visible: true }).first(),
    ).toBeVisible()
  await expect(message(page)).not.toContainText('For us')
  // Only what the buttons look like.
  await expect(dialog(page).getByText('Accept interview')).toBeVisible()
  await expect(dialog(page).getByRole('link')).toHaveCount(0)
  expect(await dialog(page).innerHTML()).not.toContain('/rsvp/')
  await expectAccessible(page)
  expect(await saved(page)).toEqual(untouched)

  await button(page, 'Back').click()
  await expect(preview).toBeVisible()
  await expect(mark(page)).toBeInViewport()
  await expect(time(page)).toHaveValue('14:30')
  await expect(page.getByLabel('Notes (optional)')).toHaveValue('For us')
  await expect(invite(page)).toBeChecked()
  await preview.click()
  await expect(title).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await expect(button(page, 'Add interview')).toBeFocused()
  expect(await saved(page)).toEqual(untouched)

  // For real, and then a change.
  for (const [name, heading, at] of [
    ['Add interview', 'Preview the invitation', '10:00'],
    ['Edit', 'Preview the change', '11:30'],
  ] as const) {
    await button(page, name).click()
    if (name === 'Add interview') await invite(page).check()
    await date(page).fill('2099-01-08')
    await time(page).fill(at)
    await preview.click()
    await expect(page.getByRole('heading', { name: heading })).toBeFocused()
    await expect(message(page)).toContainText(`at ${at}`)
    const body = await message(page).textContent()
    await button(page, 'Send and save').click()
    await expect(dialog(page)).toHaveCount(0)
    const [newest] = await recordedEmails('Wes.Week@example.com')
    expect(newest).toMatchObject({
      subject: `${name === 'Edit' ? 'Changed: ' : ''}Your interview for Baker`,
      body,
    })
    await expect(planned(page)).toHaveCount(1)
  }
})

const today = (page: Page) =>
  page.evaluate(() => new Date().toLocaleDateString('en-CA'))

test('an email that changed after it was read is not sent', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Week Rewrites')
  await createBoard(page, 'Baker', { Applied: ['Rea Write'] })
  await openPerson(page, 'Rea Write')
  await button(page, 'Add interview').click()
  await date(page).fill('2099-01-08')
  await time(page).fill('10:00')
  await invite(page).check()

  // A failure keeps the form, and says so there.
  const fail = (text: string) =>
    page.route('**/_serverFn/**', (route) =>
      route.request().postData()?.includes(text)
        ? route.fulfill({ status: 500 })
        : route.fallback(),
    )
  await fail('durationMinutes')
  await button(page, 'Next: Preview').click()
  const alert = dialog(page).getByRole('alert')
  await expect(alert).toHaveText('Something went wrong. Please try again.')
  await expect(button(page, 'Next: Preview')).toBeFocused()
  await expect(time(page)).toHaveValue('10:00')
  await page.unroute('**/_serverFn/**')

  await button(page, 'Next: Preview').click()
  await expect(message(page)).toContainText('Hi Rea')
  await expect(alert).toHaveCount(0)
  const untouched = await saved(page)
  await queryDatabase(
    'open',
    `update email_template set body = 'New words for [first name]'
     from organization where organization.id = organization_id
       and organization.name = $1 and kind = 'interview'`,
    ['Week Rewrites'],
  )
  await button(page, 'Send and save').click()
  await expect(alert).toHaveText(
    'The email has changed. Check it and send again.',
  )
  await expect(message(page)).toContainText('New words for Rea')
  expect(await saved(page)).toEqual(untouched)
  await button(page, 'Send and save').click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(planned(page)).toHaveCount(1)

  // A teammate changes the interview itself: back to the fields, which have it.
  await button(page, 'Edit').click()
  await page.getByLabel('Notes (optional)').fill('Mine')
  await button(page, 'Next: Preview').click()
  await expect(button(page, 'Send and save')).toBeVisible()
  await queryDatabase(
    'open',
    'update interview set duration_minutes = 25 where application_id = $1',
    [applicationId(page)],
  )
  await button(page, 'Send and save').click()
  await expect(alert).toContainText('has changed in the meantime')
  await expect(alert).toBeInViewport()
  await expect(minutes(page)).toHaveValue('25')
  await expect(page.getByLabel('Notes (optional)')).toHaveValue('Mine')
  await expect(button(page, 'Next: Preview')).toBeEnabled()

  // Closed while it is on its way, and the email is another one by then.
  await button(page, 'Next: Preview').click()
  await expect(message(page)).toContainText('New words')
  const held = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'POST') await held.promise
    await route.fallback()
  })
  await button(page, 'Send and save').click()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await queryDatabase(
    'open',
    `update email_template set body = 'Other words'
     from organization where organization.id = organization_id
       and organization.name = $1 and kind = 'interview'`,
    ['Week Rewrites'],
  )
  held.resolve()
  await expect(page.locator('[data-sonner-toast]')).toContainText([
    'The interview with Rea Write was not saved. The email has changed.',
  ])
})

test('a candidate who was in the preview is not left out of the send', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Week Moves')
  await createBoard(page, 'Baker', { Applied: ['Mo Ved'] })
  await openPerson(page, 'Mo Ved')
  await button(page, 'Add interview').click()
  await date(page).fill('2099-01-08')
  await time(page).fill('10:00')
  await page.getByLabel('Type', { exact: true }).selectOption('Address')
  await invite(page).check()
  await button(page, 'Next: Preview').click()
  await expect(message(page)).toContainText('Hi Mo')

  // Meanwhile the stage gets an event template for the team only.
  await queryDatabase(
    'open',
    `with org as (select id from organization where name = $1),
       template as (
         insert into event_template
           (organization_id, name, duration_minutes, location_type, location,
            instructions, include_candidate, position)
         select id, 'Panel', 60, 'address', '9 Side Street', '', false, 9
         from org returning id
       )
     update stage set event_template_id = template.id from org, template
     where stage.organization_id = org.id and stage.name = 'Applied'`,
    ['Week Moves'],
  )
  // Coming back to the tab loads the application again.
  await expect(async () => {
    await page.evaluate(() =>
      window.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
    )
    await expect(page.locator('[name=locationOrLink]')).toHaveValue(
      '9 Side Street',
      { timeout: 500 },
    )
  }).toPass()
  await button(page, 'Send and save').click()
  await expect(dialog(page).getByRole('alert')).toHaveText(
    'The email has changed. Check it and send again.',
  )
  await expect(message(page)).toContainText('9 Side Street')
})

test('the week shows what the chosen interviewers have, and no more than someone may see', async ({
  page,
  browser,
}) => {
  const company = 'Week Sharing'
  await signUpWithCompany(page, 'Olga Owner', company)
  const mia = await addTeammate(page, browser, 'Mia Mate', 'Europe/Berlin')
  await createBoard(page, 'Baker', { Applied: ['Bea Hidden'] })
  const board = await createBoard(page, 'Cook', {
    Applied: ['Cai Shown', 'Cleo Gone', 'Dan Open'],
  })
  await queryDatabase(
    'open',
    `insert into job_member (organization_id, job_id, user_id, role)
     select member.organization_id, job.id, member.user_id, 'full_access'
     from job join member using (organization_id)
     join organization on organization.id = organization_id
     where organization.name = $1 and job.title = 'Cook'
     on conflict do nothing`,
    [company],
  )
  // At 9:00 and 9:30 in Berlin, so they overlap.
  await plan(company, 'Bea Hidden', 'Olga Owner', '2099-01-06 08:00Z')
  await plan(company, 'Cai Shown', 'Olga Owner', '2099-01-06 08:30Z')
  await plan(company, 'Cleo Gone', 'Olga Owner', '2099-01-07 08:00Z')
  await queryDatabase(
    'open',
    `update interview set status = 'canceled' from application, candidate
     where application.id = application_id and candidate.id = candidate_id
       and full_name = $1`,
    ['Cleo Gone'],
  )

  const answers: string[] = []
  mia.on('response', async (response) => {
    if (isWeek(new URL(response.url())))
      answers.push(await response.text().catch(() => ''))
  })
  await mia.goto(board)
  await openPerson(mia, 'Dan Open')
  await button(mia, 'Add interview').click()
  await date(mia).fill('2099-01-07')
  // Mia has nothing herself.
  await expect(dialog(mia).getByText(none)).toBeVisible()
  await dialog(mia).getByLabel('Olga Owner').check()
  await expect(list(mia)).toHaveText([
    'Tuesday 6 Jan 2099, 09:00 to 10:00: Busy, Olga Owner',
    'Tuesday 6 Jan 2099, 09:30 to 10:30: Cai Shown, Cook, Olga Owner',
  ])
  const blocks = day(mia, '2099-01-06').locator('[title]')
  await expect(blocks).toHaveText(['BusyOlga Owner', 'Cai ShownCookOlga Owner'])
  // Beside each other.
  const [left, right] = [
    await blocks.first().boundingBox(),
    await blocks.last().boundingBox(),
  ]
  expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x + 1)
  expect(right!.width).toBeGreaterThan(60)
  expect(answers.join()).toContain('Cai Shown')
  expect(answers.join()).not.toMatch(/Bea Hidden|Baker|Secret/)

  // Another zone moves them, but not what was typed.
  await time(mia).fill('15:00')
  const zone = mia.getByLabel('Time zone')
  await zone.selectOption('Asia/Tokyo')
  await expect(list(mia).first()).toContainText('Tuesday 6 Jan 2099, 17:00 to')
  await expect(dialog(mia)).toContainText('Times in Asia/Tokyo')
  await expect.poll(() => marked(mia)).toEqual([['2099-01-07', 900, 60]])
  // A busy time can be chosen, also on its block.
  await blocks.first().click({ position: { x: 10, y: 10 } })
  await expect(date(mia)).toHaveValue('2099-01-06')
  await expect(time(mia)).toHaveValue('17:00')
  await dialog(mia).getByLabel('Olga Owner').uncheck()
  await expect(list(mia)).toHaveCount(0)
  await dialog(mia).getByLabel('Mia Mate').uncheck()
  await expect(
    dialog(mia).getByText('Choose an interviewer to see their interviews.'),
  ).toBeVisible()
  await dialog(mia).getByLabel('Mia Mate').check()
  await button(mia, 'Save').click()
  await expect(dialog(mia)).toHaveCount(0)
  const stored = await queryDatabase<{ starts_at: Date }>(
    'open',
    'select starts_at from interview where application_id = $1',
    [applicationId(mia)],
  )
  expect(stored[0]!.starts_at.toISOString()).toBe('2099-01-06T08:00:00.000Z')

  // Not the one that is being changed.
  await button(mia, 'Edit').click()
  await expect.poll(() => marked(mia)).toEqual([['2099-01-06', 1020, 60]])
  await expect(dialog(mia).getByText(none)).toBeVisible()
  await mia.keyboard.press('Escape')

  // An owner sees all of it.
  await page.goto(mia.url(), { waitUntil: 'networkidle' })
  await button(page, 'Add interview').click()
  await date(page).fill('2099-01-07')
  await expect(list(page).first()).toContainText('Bea Hidden, Baker')
  await expectAccessible(page)
})

test('the week does without its data, and the form without a mouse', async ({
  page,
}) => {
  const company = 'Week Outages'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Baker', { Applied: ['Off Line', 'Bea Busy'] })
  await plan(company, 'Bea Busy', 'Olga Owner', '2099-01-06 08:00Z')
  await openPerson(page, 'Off Line')
  let held = Promise.withResolvers<'continue' | 'abort'>()
  await page.route(isWeek, async (route) => route[await held.promise]())

  await button(page, 'Add interview').click()
  await date(page).fill('2099-01-07')
  const status = dialog(page).getByRole('status')
  await expect(status).toHaveText('Loading interviews')
  held.resolve('continue')
  await expect(list(page)).toHaveCount(1)
  // Of another week, nothing of this one is there.
  held = Promise.withResolvers()
  await button(page, 'Next week').click()
  await expect(status).toHaveText('Loading interviews')
  await expect(list(page)).toHaveCount(0)
  await slot(page, '2099-01-13', '09:00').click()
  await expect(date(page)).toHaveValue('2099-01-13')
  held.resolve('abort')
  await expect(status).toHaveText('The interviews could not be loaded.')
  held = Promise.withResolvers()
  await button(page, 'Try again').click()
  await expect(week(page)).toBeFocused()
  await expect(status).toHaveText('Loading interviews')
  held.resolve('abort')
  await expect(button(page, 'Try again')).toBeVisible()

  // By keyboard: the time that is typed is the one that is marked.
  await date(page).focus()
  // The same day in every order that a browser can ask for it.
  await page.keyboard.type('09092099')
  await time(page).focus()
  await page.keyboard.type('1015AM')
  await minutes(page).fill('45')
  await expect.poll(() => marked(page)).toEqual([['2099-09-09', 615, 45]])
  await minutes(page).fill('120')
  await expect.poll(() => marked(page)).toEqual([['2099-09-09', 615, 120]])
  await expect(mark(page)).toBeInViewport()
  await minutes(page).press('Enter')
  await expect(dialog(page)).toHaveCount(0)
  await expect(planned(page)).toContainText('9 Sept 2099, 10:15')

  // The week starts higher up for an early interview.
  await button(page, 'Edit').click()
  await time(page).fill('05:30')
  await button(page, 'Save').click()
  await expect(dialog(page)).toHaveCount(0)
  await button(page, 'Edit').click()
  await expect(slot(page, '2099-09-09', '05:30')).toBeInViewport()
  // The slots are no stops for the Tab key, and the week is one.
  await page.getByLabel('Time zone').focus()
  for (const next of [
    button(page, 'Previous week'),
    button(page, 'Next week'),
    week(page),
    button(page, 'Try again'),
    dialog(page).getByLabel('Olga Owner'),
  ]) {
    await page.keyboard.press('Tab')
    await expect(next).toBeFocused()
  }
})

test('the form and the preview fit on a phone with the longest names', async ({
  page,
}) => {
  const company = 'Week Lengths'
  const name = 'Maximiliane-Wilhelmina Oberstdorfersen'
  const title = 'Betriebsbesichtigungsvorbereitung'.repeat(4).slice(0, 120)
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, title, { Applied: [name, 'Bea Busy'] })
  await plan(company, 'Bea Busy', 'Olga Owner', '2099-01-06 08:00Z')
  await openPerson(page, name)
  await page.setViewportSize({ width: 375, height: 667 })
  await button(page, 'Add interview').click()
  await date(page).fill('2099-01-10')
  await time(page).fill('09:00')
  await expect(list(page)).toHaveCount(1)
  await page
    .getByLabel(/^Meeting link/)
    .fill(`https://meet.example/${'a'.repeat(200)}`)
  await fits(page)
  // The names of the days go behind the buttons.
  await dialog(page).evaluate((part) => part.scrollTo(0, 0))
  await button(page, 'Cancel').click({ trial: true, position: { x: 8, y: 24 } })
  // The day at the other end of the week is in sight inside the box.
  await week(page).scrollIntoViewIfNeeded()
  await expect(mark(page)).toBeInViewport()
  await week(page).evaluate((box) => box.scrollTo(0, box.scrollTop))
  await pressAtTheEdge(page)
  await date(page).fill('2099-01-10')
  await time(page).fill('09:00')
  await week(page).scrollIntoViewIfNeeded()
  await expect(mark(page)).toBeInViewport()
  await expectAccessible(page)
  await invite(page).check()
  await expect(button(page, 'Next: Preview')).toBeInViewport({ ratio: 1 })
  await button(page, 'Next: Preview').click()
  await expect(message(page)).toContainText(title)
  await fits(page)
  await expectAccessible(page)
  for (const part of ['Back', 'Send and save'])
    await expect(button(page, part)).toBeInViewport({ ratio: 1 })
})
