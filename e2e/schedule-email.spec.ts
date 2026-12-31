import type { Locator, Page } from '@playwright/test'
import {
  addCandidate,
  addTeammate,
  comeBack,
  composer,
  createDraft,
  expect,
  holdSending,
  openTab,
  queryDatabase,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'
import { dayIn } from '../src/lib/schedule.ts'

const long = 'Wolfeschlegelsteinhausenbergerdorffvor'
const button = (within: Page | Locator, name: string) =>
  within.getByRole('button', { name, exact: true })
const clock = (page: Page) => button(composer(page), 'Schedule')
const subject = (within: Locator) => within.getByLabel('Subject')
const message = (within: Locator) =>
  within.getByRole('textbox', { name: 'Message' })
const date = (within: Locator) => within.getByLabel('Date', { exact: true })
const time = (within: Locator) => within.getByLabel('Time', { exact: true })
const messages = (page: Page) =>
  page.getByRole('tabpanel', { name: 'Emails' }).getByRole('listitem')
const dialog = (page: Page) => page.getByRole('dialog')
const toast = (page: Page, text: string) =>
  page.locator('[data-sonner-toast]').getByText(text)

async function openCandidate(page: Page, company: string, name = 'Rosa Rye') {
  await signUpWithCompany(page, 'Olga Owner', company)
  await createDraft(page, 'Baker', 'Bread')
  const email = await addCandidate(page, name)
  await openTab(page, 'Emails')
  return email
}

async function write(page: Page, about: string, text = 'Hi [first name]') {
  await subject(composer(page)).fill(about)
  await message(composer(page)).fill(text)
}

async function schedule(page: Page, about: string, day?: string) {
  await write(page, about)
  await clock(page).click()
  if (day) await date(composer(page)).fill(day)
  await button(composer(page), 'Schedule email').click()
  await expect(messages(page).filter({ hasText: about })).toContainText(
    'Scheduled',
  )
  await expect(button(composer(page), 'Send')).toBeEnabled()
}

const stored = (to: string) =>
  queryDatabase<{ subject: string; status: string; at: Date | null }>(
    'open',
    `select subject, status, scheduled_for as at from email_message
     where "to" = $1 order by scheduled_for`,
    [to],
  )

/** How many emails the queue ever got for an address. */
const queued = async (to: string) =>
  (
    await queryDatabase(
      'open',
      `select from pgboss.job where name = 'email' and data->>'to' = $1`,
      [to],
    )
  ).length

/** As if its time comes in a few seconds. */
const comesSoon = (to: string) =>
  queryDatabase(
    'open',
    `with email as (
       update email_message set scheduled_for = now() + interval '4 seconds'
       where "to" = $1 and scheduled_for is not null
       returning id, scheduled_for
     )
     update pgboss.job set start_after = scheduled_for
     from email where data->>'recordId' = email.id::text
       and name = 'scheduled-email'`,
    [to],
  )

async function expectNoSidewaysScroll(page: Page) {
  await page.setViewportSize({ width: 375, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  )
}

const inDays = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)

test('an email is scheduled, and canceled before it goes', async ({ page }) => {
  const to = await openCandidate(page, 'Patient Letters')
  await schedule(page, 'Later')
  await expect(toast(page, 'Email scheduled')).toBeVisible()
  await expect(date(composer(page))).toHaveCount(0)
  await expect(message(composer(page))).toHaveValue('')
  // Not an answer to what the candidate has not seen yet.
  await expect(subject(composer(page))).toHaveValue('')
  const email = messages(page).filter({ hasText: 'Later' })
  await expect(email).toContainText('Hi Rosa')
  await openTab(page, 'Activity')
  const entry = page.getByText('Olga Owner scheduled an email: Later')
  await expect(entry).toContainText('Scheduled')
  await openTab(page, 'Emails')

  // Only to read, on the page of the candidate.
  await page.getByRole('link', { name: /see all applications/ }).click()
  await page.getByText('1 email', { exact: true }).click()
  await expect(page.getByText('Scheduled', { exact: true })).toBeVisible()
  await expect(button(page, 'Send now')).toHaveCount(0)
  await page.goBack()
  await openTab(page, 'Emails')

  // With the keyboard, and a draft in the form.
  await write(page, 'Draft', 'Half a')
  await button(email, 'Cancel email').focus()
  await page.keyboard.press('Enter')
  const question = page.getByRole('alertdialog')
  await expect(question).toContainText('Cancel this email?')
  await page.keyboard.press('Escape')
  await expect(button(email, 'Cancel email')).toBeFocused()
  await page.keyboard.press('Enter')
  await button(question, 'Cancel email').press('Enter')
  await expect(email).toContainText('Canceled')
  await expect(email).toBeFocused()
  await expect(email.getByRole('button')).toHaveCount(0)
  await expect(message(composer(page))).toHaveValue('Half a')
  await comesSoon(to)
  await page.waitForTimeout(6000)
  expect(await stored(to)).toMatchObject([
    { subject: 'Later', status: 'canceled' },
  ])
  expect(await queued(to)).toBe(0)
})

test.describe('in another time zone', () => {
  test.use({ timezoneId: 'Asia/Kolkata' })

  test('it goes at 09:00 there, and others see their own time', async ({
    page,
    browser,
  }) => {
    const to = await openCandidate(page, 'Eastern Letters')
    await write(page, 'Later')
    await clock(page).click()
    const tomorrow = dayIn(new Date(Date.now() + 86_400_000), 'Asia/Kolkata')
    await expect(date(composer(page))).toHaveValue(tomorrow)
    await expect(time(composer(page))).toHaveValue('09:00')
    await expect(composer(page)).toContainText('(Asia/Calcutta)')
    await button(composer(page), 'Schedule email').click()
    await expect(messages(page).first()).toContainText(', 09:00')
    expect((await stored(to))[0]!.at).toEqual(new Date(`${tomorrow}T03:30:00Z`))
    const url = page.url()

    const teammate = await addTeammate(
      page,
      browser,
      'Tia Teammate',
      'Pacific/Pago_Pago',
    )
    await shareJobs('Eastern Letters')
    // 23:00 on the 1st there.
    await teammate.clock.setFixedTime(new Date('2026-03-02T10:00:00Z'))
    await teammate.goto(url)
    await openTab(teammate, 'Emails')
    await expect(messages(teammate).first()).toContainText(', 16:30')
    await clock(teammate).click()
    await expect(date(composer(teammate))).toHaveValue('2026-03-02')
    await button(messages(teammate).first(), 'Edit').click()
    await expect(time(dialog(teammate))).toHaveValue('16:30')
    await expect(
      dialog(teammate).getByLabel('From').locator('option:checked'),
    ).toHaveText('Olga Owner')
    await teammate.context().close()
  })
})

test('a time that cannot be is refused, and the clock can be closed again', async ({
  page,
}) => {
  const to = await openCandidate(page, 'Impossible Letters')
  await write(page, 'Now')
  await clock(page).click()
  await expect(clock(page)).toHaveAttribute('aria-expanded', 'true')
  for (const [day, text] of [
    ['2020-01-01', 'Choose a date and time in the future.'],
    [inDays(370), 'Choose a date at most a year from now.'],
    ['', 'Choose a date.'],
  ] as const) {
    await date(composer(page)).fill(day)
    await button(composer(page), 'Schedule email').click()
    await expect(composer(page)).toContainText(text)
    await expect(date(composer(page))).toBeFocused()
  }
  await expect(message(composer(page))).toHaveValue('Hi [first name]')
  expect(await stored(to)).toEqual([])
  await clock(page).click()
  await expect(date(composer(page))).toHaveCount(0)
  await button(composer(page), 'Send').click()
  await expect(toast(page, 'Email queued')).toBeVisible()
  await expect.poll(() => queued(to)).toBe(1)
  expect(await stored(to)).toMatchObject([{ subject: 'Now', at: null }])
})

test('the scheduled ones are last, are edited, and go by themselves', async ({
  page,
}) => {
  const name = `${long} Rye`
  const to = await openCandidate(page, 'Orderly Letters', name)
  await schedule(page, 'Far', inDays(9))
  await schedule(page, 'Near', inDays(3))
  await queryDatabase(
    'open',
    `insert into email_message (organization_id, application_id, to_candidate,
       "to", subject, body, status)
     select organization_id, application_id, true, 'x', 'Old ' || n, 'x', 'sent'
     from email_message, generate_series(1, 7) n where "to" = $1
     and subject = 'Far'`,
    [to],
  )
  await page.reload()
  await openTab(page, 'Emails')
  await expect(button(page, 'Show older emails')).toBeVisible()
  await expect(messages(page)).toHaveCount(7)
  await expect(messages(page).nth(5)).toContainText('Near')
  await expect(messages(page).nth(6)).toContainText('Far')

  await write(page, 'Draft', 'Half a')
  const near = messages(page).filter({ hasText: 'Near' })
  await button(near, 'Edit').press('Enter')
  await expect(message(dialog(page))).toHaveValue('Hi [first name]')
  await subject(dialog(page)).fill(`Near ${long}`)
  await message(dialog(page)).fill('Dear [full name]')
  await date(dialog(page)).fill(inDays(20))
  await expectNoSidewaysScroll(page)
  for (const field of [date(dialog(page)), time(dialog(page))])
    expect(
      await field.evaluate((input) => input.scrollWidth <= input.clientWidth),
    ).toBe(true)
  expect(
    await dialog(page).evaluate((box) => box.scrollWidth <= box.clientWidth),
  ).toBe(true)
  await button(dialog(page), 'Save').press('Enter')
  await expect(dialog(page)).toHaveCount(0)
  await expect(messages(page).nth(6)).toContainText(`Dear ${name}`)
  await expect(button(near, 'Edit')).toBeFocused()
  await expect(message(composer(page))).toHaveValue('Half a')
  await expectNoSidewaysScroll(page)

  await button(near, 'Send now').press('Enter')
  await expect(near.getByText('Scheduled')).toHaveCount(0)
  await expect(near).toBeFocused()
  await expect(messages(page).nth(6)).toContainText('Far')
  await expect(message(composer(page))).toHaveValue('Half a')
  await expect.poll(() => queued(to)).toBe(1)

  // The page shows by itself that the other one went.
  await comesSoon(to)
  await write(page, '', '')
  await page.reload()
  await openTab(page, 'Emails')
  const far = messages(page).filter({ hasText: 'Far' })
  await expect(far.getByText('Scheduled')).toBeVisible()
  await expect(far.getByText('Scheduled')).toHaveCount(0, { timeout: 15_000 })
  await expect.poll(() => queued(to)).toBe(2)
})

test('an email that went in the meantime keeps what is typed', async ({
  page,
  context,
}) => {
  const to = await openCandidate(page, 'Late Letters')
  await schedule(page, 'Later')
  const email = messages(page).filter({ hasText: 'Later' })
  await button(email, 'Edit').click()
  await message(dialog(page)).fill('A better text')

  const other = await context.newPage()
  await other.goto(page.url())
  await openTab(other, 'Emails')
  await button(messages(other).first(), 'Send now').click()
  await expect(toast(other, 'Email queued')).toBeVisible()
  await other.close()

  await button(dialog(page), 'Save').click()
  await expect(dialog(page).getByRole('alert')).toHaveText(
    'This email has already been sent.',
  )
  await expect(message(dialog(page))).toHaveValue('A better text')
  await button(dialog(page), 'Cancel').click()
  await expect(email).toBeFocused()
  await expect(email.getByText('Scheduled')).toHaveCount(0)
  await expect(email).toContainText('Hi Rosa')
  expect(await queued(to)).toBe(1)
})

test('its time passes while someone edits it', async ({ page }) => {
  const to = await openCandidate(page, 'Overtaken Letters')
  await schedule(page, 'Later')
  await button(messages(page).first(), 'Edit').click()
  // A time that cannot be is said at the field, as in the composer.
  await date(dialog(page)).fill('2020-01-01')
  await button(dialog(page), 'Save').click()
  await expect(dialog(page)).toContainText(
    'Choose a date and time in the future.',
  )
  await expect(date(dialog(page))).toBeFocused()
  const tops = await Promise.all(
    [date(dialog(page)), time(dialog(page))].map(
      async (field) => (await field.boundingBox())!.y,
    ),
  )
  expect(tops[0]).toBe(tops[1])

  // The time in the dialog is still in the past when the email has gone.
  await message(dialog(page)).fill('A better text')
  await comesSoon(to)
  await expect.poll(() => queued(to), { timeout: 15_000 }).toBe(1)
  await button(dialog(page), 'Save').click()
  await expect(dialog(page).getByRole('alert')).toHaveText(
    'This email has already been sent.',
  )
  await expect(dialog(page)).not.toContainText('in the future')
  await expect(message(dialog(page))).toHaveValue('A better text')
  expect(await queued(to)).toBe(1)
})

test('Enter on a closed menu sends and saves nothing', async ({ page }) => {
  const to = await openCandidate(page, 'Unhurried Letters')
  await write(page, 'Draft')
  let saves = 0
  page.on('request', (request) => {
    if (request.postData()?.includes('Draft')) saves++
  })
  const pressEnter = async (within: Locator, menu: string) => {
    await within.getByLabel(menu).focus()
    await page.keyboard.press('Enter')
    // On some computers it opens the menu.
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    await expect(message(within)).toHaveValue('Hi [first name]')
    expect(saves).toBe(0)
  }
  await pressEnter(composer(page), 'From')
  await pressEnter(composer(page), 'Template')
  expect(await stored(to)).toEqual([])
  // Typing still chooses from the menu.
  await page.keyboard.type('Interview')
  await expect(subject(composer(page))).toHaveValue('Your interview for Baker')

  await schedule(page, 'Draft')
  saves = 0
  await button(messages(page).first(), 'Edit').click()
  // The focus stays on the menu.
  await dialog(page).getByLabel('From').focus()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  await expect(message(dialog(page))).toHaveValue('Hi [first name]')
  await expect(button(dialog(page), 'Save')).toBeEnabled()
  expect(saves).toBe(0)
})

test('the focus stays with an email that goes, or that a colleague cancels', async ({
  page,
  context,
}) => {
  const to = await openCandidate(page, 'Followed Letters')
  await schedule(page, 'One', inDays(3))
  await schedule(page, 'Two', inDays(4))
  const [one, two] = ['One', 'Two'].map((text) =>
    messages(page).filter({ hasText: text }),
  )
  const other = await context.newPage()
  await other.goto(page.url())
  await openTab(other, 'Emails')

  await button(one!, 'Cancel email').press('Enter')
  const question = page.getByRole('alertdialog')
  await expect(question).toBeVisible()
  await button(messages(other).filter({ hasText: 'One' }), 'Send now').click()
  await expect(toast(other, 'Email queued')).toBeVisible()
  await expect(async () => {
    await comeBack(page)
    await expect(question).toHaveCount(0, { timeout: 500 })
  }).toPass()
  await expect(one!).toBeFocused()

  await button(two!, 'Edit').focus()
  const other2 = messages(other).filter({ hasText: 'Two' })
  await button(other2, 'Cancel email').click()
  await button(other.getByRole('alertdialog'), 'Cancel email').click()
  await expect(toast(other, 'Email canceled')).toBeVisible()
  await other.close()
  await expect(async () => {
    await comeBack(page)
    await expect(two!).toContainText('Canceled', { timeout: 500 })
  }).toPass()
  await expect(two!).toBeFocused()

  // By itself.
  await schedule(page, 'Three', inDays(5))
  const three = messages(page).filter({ hasText: 'Three' })
  await comesSoon(to)
  await page.reload()
  await openTab(page, 'Emails')
  await button(three, 'Send now').focus()
  await expect(button(three, 'Send now')).toHaveCount(0, { timeout: 15_000 })
  await expect(three).toBeFocused()
})

test('an email in the name of a colleague keeps it, and says why it did not go', async ({
  page,
  browser,
}) => {
  const company = 'Loaned Names'
  const to = await openCandidate(page, company)
  const url = page.url()
  const teammate = await addTeammate(page, browser, 'Tia Teammate')
  await teammate.context().close()
  await shareJobs(company)
  await page.goto(url)
  await openTab(page, 'Emails')
  await composer(page).getByLabel('From').selectOption('Tia Teammate')
  await schedule(page, 'Later')
  const email = messages(page).first()
  await expect(email).toContainText('Tia Teammate')
  await expect(email).toContainText('Scheduled by Olga Owner')
  await queryDatabase(
    'open',
    `delete from "user" using member, organization
     where "user".id = user_id and "user".name = 'Tia Teammate'
       and organization.id = organization_id and organization.name = $1`,
    [company],
  )
  await comesSoon(to)
  await page.reload()
  await openTab(page, 'Emails')
  await expect(email).toContainText('Not sent', { timeout: 15_000 })
  await expect(email.getByText('Deleted user', { exact: true })).toBeVisible()
  await expect(email).toContainText('Scheduled by Olga Owner')
  await expect(email).toContainText(
    "Deleted user can't send emails for this job any more.",
  )

  // As the worker leaves it after the last attempt.
  await queryDatabase(
    'open',
    `update email_message set unsent_reason = 'error' where "to" = $1`,
    [to],
  )
  await page.reload()
  const why = 'Not sent because of an error in HirePug.'
  await expect(
    page.getByText('Olga Owner scheduled an email: Later'),
  ).toContainText(why)
  await openTab(page, 'Emails')
  await expect(email).toContainText(why)
  await expect(email.getByRole('button')).toHaveCount(0)
  await expectNoSidewaysScroll(page)
})

test('a colleague edits the email of an owner who is not on the job', async ({
  page,
  browser,
}) => {
  const company = 'Borrowed Letters'
  await openCandidate(page, company)
  await schedule(page, 'Later')
  const url = page.url()
  const teammate = await addTeammate(page, browser, 'Tia Teammate')
  await shareJobs(company)
  await queryDatabase(
    'open',
    `delete from job_member using "user", organization
     where "user".id = user_id and "user".name = 'Olga Owner'
       and organization.id = organization_id and organization.name = $1`,
    [company],
  )
  await teammate.goto(url)
  await openTab(teammate, 'Emails')
  await button(messages(teammate).first(), 'Edit').click()
  const text = "You can't send this as Olga Owner. Choose someone else."
  await expect(dialog(teammate)).toContainText(text)
  await button(dialog(teammate), 'Save').click()
  await expect(dialog(teammate).getByRole('alert')).toHaveText(text)
  await expect(dialog(teammate).getByText(text)).toHaveCount(1)
  await dialog(teammate).getByLabel('From').selectOption('Tia Teammate (you)')
  await expect(dialog(teammate).getByText(text)).toHaveCount(0)
  await button(dialog(teammate), 'Save').click()
  await expect(messages(teammate).first()).toContainText('Tia Teammate')
  await teammate.context().close()
})

test('a rejection cancels what waits, and says so', async ({ page }) => {
  await openCandidate(page, 'Final Letters')
  await schedule(page, 'Later')
  await button(page, 'Reject…').click()
  await button(dialog(page), 'Reject').click()
  const why = 'because the candidate was rejected'
  await expect(messages(page).first()).toContainText(`Canceled ${why}`)
  await openTab(page, 'Activity')
  await expect(
    page.getByText('Olga Owner scheduled an email: Later'),
  ).toContainText(why)
  await openTab(page, 'Emails')
  await expectNoSidewaysScroll(page)
})

test('a failure is seen by who went on', async ({ page }) => {
  await openCandidate(page, 'Lost Letters')
  await write(page, 'Later')
  await clock(page).click()
  let fail = () => {}
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'GET') return route.fallback()
    await new Promise<void>((resolve) => (fail = resolve))
    await route.fulfill({ status: 500 })
  })
  const save = button(composer(page), 'Schedule email')
  await save.click()
  await expect(button(composer(page), 'Scheduling…')).toBeDisabled()
  await openTab(page, 'Activity')
  fail()
  await expect(toast(page, 'The email was not scheduled.')).toBeVisible()
  await openTab(page, 'Emails')
  await expect(composer(page).getByRole('alert')).toBeVisible()
  await expect(message(composer(page))).toHaveValue('Hi [first name]')
  await expect(time(composer(page))).toHaveValue('09:00')
  await page.unroute('**/_serverFn/**')

  // When the answer is lost, nobody knows.
  const lost =
    'HirePug could not be reached. Check your connection and try again. Trying again does not send it twice.'
  for (const [name, what] of [
    ['Schedule email', 'scheduled'],
    ['Send', 'sent'],
  ] as const) {
    if (what === 'sent') await clock(page).click()
    const held = await holdSending(page)
    await button(composer(page), name).click()
    await expect(
      button(composer(page), what === 'sent' ? 'Sending…' : 'Scheduling…'),
    ).toBeDisabled()
    await openTab(page, 'Activity')
    held.fail()
    await expect(
      toast(page, `The email may not have been ${what}. ${lost}`),
    ).toBeVisible()
    await openTab(page, 'Emails')
    await page.unroute('**/_serverFn/**')
  }
})

test.describe('with billing on', () => {
  test.use({ baseURL: 'http://localhost:3105' })

  test('a full day is refused, and another one is not', async ({ page }) => {
    await openCandidate(page, 'Capped Calendar')
    await schedule(page, 'One', inDays(3))
    await schedule(page, 'Two', inDays(3))
    await expect(composer(page)).toContainText('2 of 2 emails')
    await write(page, 'Three')
    await clock(page).click()
    await date(composer(page)).fill(inDays(3))
    await button(composer(page), 'Schedule email').click()
    await expect(composer(page).getByRole('alert')).toContainText(
      /Your company has used its 2 emails to candidates for \d+ \w+ \d+ \(UTC\)\. Choose another day\./,
    )
    await expect(message(composer(page))).toHaveValue('Hi [first name]')
    await expectNoSidewaysScroll(page)
    // On a phone, a message that still slides in can take the click.
    await page.setViewportSize({ width: 1280, height: 720 })
    await date(composer(page)).fill(inDays(4))
    await button(composer(page), 'Schedule email').click()
    await expect(messages(page)).toHaveCount(3)
  })
})
