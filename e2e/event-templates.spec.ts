import type { Page } from '@playwright/test'
import {
  addTeammate,
  comeBack,
  createBoard,
  createDraft,
  expect,
  queryDatabase,
  sendInvitation,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const undo = (page: Page) => button(page, 'Undo').click()
const row = (page: Page, name: string) =>
  page
    .getByRole('main')
    .getByRole('listitem')
    .filter({ has: button(page, `Rename ${name}`) })
const form = (page: Page, name: string) =>
  page.getByRole('form', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog')
const minutes = (page: Page) => page.getByLabel('Length in minutes')
const type = (page: Page) => page.getByLabel('Type', { exact: true })
const instructions = (page: Page) => page.getByLabel('Instructions (optional)')
const invited = (page: Page) => page.getByLabel('Invite the candidate')
const planned = (page: Page) =>
  page.locator('#interviews').getByRole('listitem')

/** Opens a page once React is ready. */
const open = (page: Page, path: string) =>
  page.goto(path, { waitUntil: 'networkidle' })

const fits = async (page: Page) =>
  expect(
    await page.evaluate(() =>
      [
        document.documentElement,
        ...document.querySelectorAll('[role=dialog]'),
      ].every((part) => part.scrollWidth <= part.clientWidth),
    ),
  ).toBe(true)

/** "Delete" has another button of its row on its line, in every row that has one. */
const expectDeleteBesideAnother = (page: Page, rows: number) =>
  expect
    .poll(() =>
      page
        .getByRole('main')
        .getByRole('button', { name: /^Delete / })
        .evaluateAll((buttons) =>
          buttons.map((one) => {
            const { top } = one.getBoundingClientRect()
            return [...one.closest('li')!.querySelectorAll('button')].some(
              (other) =>
                other !== one &&
                other.matches(':not([aria-label^="Move "])') &&
                other.getBoundingClientRect().top === top,
            )
          }),
        ),
    )
    .toEqual(Array<boolean>(rows).fill(true))

/** "Team only" stands right of the status, on the same line. */
async function expectTeamOnlyBeside(page: Page, status: string) {
  const first = (await planned(page)
    .getByText(status, { exact: true })
    .boundingBox())!
  const second = (await planned(page)
    .getByText('Team only', { exact: true })
    .boundingBox())!
  expect(second.y).toBe(first.y)
  expect(second.x).toBeGreaterThan(first.x + first.width)
}

/** On how many lines a link stands, or a part of it. */
const linesOf = (page: Page, link: string, part = link) =>
  planned(page)
    .getByRole('link', { name: link, exact: true })
    .evaluate((element, wanted) => {
      const text = [...element.childNodes].find(
        (node) => node.textContent === wanted,
      )
      const range = document.createRange()
      range.selectNodeContents(text ?? element)
      return new Set([...range.getClientRects()].map(({ top }) => top)).size
    }, part)

/** Gives the stages with a name a new event template for a phone call of 25
 * minutes without the candidate. */
const setTemplate = (
  company: string,
  stage: string,
  name: string,
  changes: { location?: string; instructions?: string } = {},
) =>
  queryDatabase(
    'open',
    `with org as (select id from organization where name = $1),
       template as (
         insert into event_template
           (organization_id, name, duration_minutes, location_type, location,
            instructions, include_candidate, position)
         select id, $3, 25, 'phone', $4, $5, false, 9 from org returning id
       )
     update stage set event_template_id = template.id from org, template
     where stage.organization_id = org.id and stage.name = $2`,
    [company, stage, name, changes.location ?? '', changes.instructions ?? ''],
  )

async function choose(page: Page, stage: string, name: string) {
  await button(page, `Event template of ${stage}`).click()
  await form(page, `Event template of ${stage}`)
    .getByLabel('Event template', { exact: true })
    .selectOption(name)
  await button(page, 'Save event template').click()
}

test('an owner adds, changes, orders and removes event templates', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Event Settings')
  await open(page, '/settings/event-templates')
  await expect(row(page, 'Phone screen')).toContainText(
    '30 minutes, phone call',
  )
  await expect(row(page, 'Video interview')).toContainText(
    '60 minutes, video call',
  )
  await expect(row(page, 'On-site interview')).toContainText(
    '60 minutes, address',
  )

  await button(page, 'Add event template').click()
  const field = page.getByLabel('Name of the new event template')
  await field.fill('phone SCREEN')
  await page.keyboard.press('Enter')
  await expect(
    page.getByText('There is already an event template called "Phone screen".'),
  ).toBeVisible()
  await field.fill('Debrief')
  await page.keyboard.press('Enter')
  await expect(page.getByText('Debrief added.')).toBeVisible()

  await button(page, 'Edit details of Debrief').click()
  await expect(minutes(page)).toBeFocused()
  await expect(minutes(page)).toHaveValue('60')
  await expect(type(page)).toHaveValue('video')
  await expect(invited(page)).toBeChecked()
  for (const wrong of ['4', '']) {
    await minutes(page).fill(wrong)
    await button(page, 'Save details').click()
    await expect(page.getByText('Enter at least 5 minutes.')).toBeVisible()
    await expect(minutes(page)).toBeFocused()
  }
  await minutes(page).fill('15')
  await page.getByLabel('Meeting link (optional)').fill('Kitchen')
  await type(page).selectOption('Address')
  await expect(page.getByLabel('Address (optional)')).toHaveValue('Kitchen')
  await instructions(page).fill('Bring your notes.')
  await expect(
    page.getByText('The candidate and the interviewers read this.'),
  ).toBeVisible()
  await invited(page).uncheck()
  await expect(
    page.getByText('The interviewers read this.', { exact: true }),
  ).toBeVisible()
  await button(page, 'Save details').click()
  await expect(page.getByText('Details of Debrief saved.')).toBeVisible()
  await expect(button(page, 'Edit details of Debrief')).toBeFocused()
  await expect(row(page, 'Debrief')).toContainText(
    '15 minutes, address, team only',
  )

  // Deleted, and back with everything.
  await button(page, 'Delete Debrief').click()
  await expect(page.getByText('Debrief deleted.')).toBeVisible()
  await expect(row(page, 'Debrief')).toHaveCount(0)
  await undo(page)
  await expect(row(page, 'Debrief')).toContainText('team only')

  await button(page, 'Rename Debrief').click()
  await page.getByLabel('New name for Debrief').fill('Team talk')
  await page.keyboard.press('Enter')
  await expect(page.getByText('now called Team talk.')).toBeVisible()
  await button(page, 'Move Team talk up').click()
  await expect(page.getByText('Team talk moved to place 3 of 4.')).toBeVisible()
  await button(page, 'Archive Phone screen').click()
  await expect(page.getByText('Phone screen archived.')).toBeVisible()
  await button(page, 'Delete On-site interview').click()
  await expect(page.getByText('On-site interview deleted.')).toBeVisible()

  await open(page, '/settings/event-templates')
  await expect(
    page.getByRole('button', { name: /^Edit details of/ }),
  ).toHaveCount(3)
  await expect(button(page, 'Move Team talk down')).toBeDisabled()
  await button(page, 'Edit details of Team talk').click()
  await expect(minutes(page)).toHaveValue('15')
  await expect(page.getByLabel('Address (optional)')).toHaveValue('Kitchen')
  await expect(instructions(page)).toHaveValue('Bring your notes.')
  await expect(invited(page)).not.toBeChecked()
  await button(page, 'Cancel').click()
  await button(page, 'Restore Phone screen').click()
  await expect(page.getByText('Phone screen restored.')).toBeVisible()
  await expect(button(page, 'Archive Phone screen')).toBeVisible()
})

test('details that someone else changed are not written over unseen', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Event Clash')
  await open(page, '/settings/event-templates')
  await button(page, 'Edit details of Phone screen').click()
  await minutes(page).fill('20')
  await queryDatabase(
    'open',
    `update event_template set location = '+1 555 0100', duration_minutes = 50
     from organization where organization.id = organization_id
       and organization.name = $1 and event_template.name = 'Phone screen'`,
    ['Event Clash'],
  )
  await button(page, 'Save details').click()
  await expect(
    page.getByText(
      'Someone else changed this event template. If you save again, yours replaces theirs.',
    ),
  ).toBeVisible()
  // What was typed stays, and the rest is theirs.
  await expect(minutes(page)).toHaveValue('20')
  await expect(page.getByLabel('Phone number (optional)')).toHaveValue(
    '+1 555 0100',
  )
  await button(page, 'Save details').click()
  await expect(page.getByText('Details of Phone screen saved.')).toBeVisible()
  await expect(row(page, 'Phone screen')).toContainText('20 minutes')
  await button(page, 'Edit details of Phone screen').click()
  await expect(page.getByLabel('Phone number (optional)')).toHaveValue(
    '+1 555 0100',
  )

  // Nothing typed is lost without a question.
  await instructions(page).fill('Typed')
  let asked = ''
  page.once('dialog', (question) => {
    asked = question.message()
    return question.dismiss()
  })
  await page.getByRole('link', { name: 'Scorecards', exact: true }).click()
  await expect(instructions(page)).toHaveValue('Typed')
  expect(asked).toContain('unsaved changes')
})

test('a default stage and the stage of a job get an event template', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Event Stages')
  await open(page, '/settings/stages')
  await choose(page, 'Applied', 'Phone screen')
  await expect(page.getByText('Event template of Applied saved.')).toBeVisible()
  await expect(button(page, 'Event template of Applied')).toBeFocused()
  await expect(row(page, 'Applied')).toContainText('Phone screen')
  await undo(page)
  await expect(row(page, 'Applied')).not.toContainText('Phone screen')
  await choose(page, 'Applied', 'Phone screen')
  await expect(row(page, 'Applied')).toContainText('Phone screen')

  await createDraft(page, 'Baker', 'Bread')
  await page.getByRole('link', { name: 'Stages', exact: true }).click()
  await expect(row(page, 'Applied')).toContainText('Phone screen')
  await choose(page, 'Hired', 'On-site interview')
  await expect(page.getByText('Event template of Hired saved.')).toBeVisible()
  await expect(row(page, 'Hired')).toContainText('On-site interview')

  // In use, so it can only be archived.
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await page.getByRole('link', { name: 'Event templates', exact: true }).click()
  await expect(row(page, 'Phone screen')).toContainText('In use: 2')
  await expect(row(page, 'On-site interview')).toContainText('In use: 1')
  await expect(button(page, 'Delete Video interview')).toBeVisible()
  await expect(button(page, 'Delete Phone screen')).toHaveCount(0)
  await expect(async () => {
    await button(page, 'Archive Phone screen').click({ timeout: 1000 })
    await expect(page.getByText('Phone screen archived.')).toBeVisible()
  }).toPass()
  await page.goBack()
  await page.goBack()
  const choice = page.getByLabel('Event template', { exact: true })
  await button(page, 'Event template of Applied').click()
  await expect(choice.getByRole('option')).toHaveText([
    'No event template',
    'Video interview',
    'On-site interview',
    'Phone screen (archived)',
  ])
  await choice.selectOption('No event template')
  await button(page, 'Save event template').click()
  await expect(
    page.getByText('Event template of Applied removed.'),
  ).toBeVisible()
  await expect(row(page, 'Applied')).not.toContainText('Phone screen')
  await undo(page)
  await expect(row(page, 'Applied')).toContainText('Phone screen')

  // With nothing to choose, only who may add one gets the link.
  const stages = new URL(page.url()).pathname
  const member = await addTeammate(page, browser, 'Mia Mate')
  await queryDatabase(
    'open',
    `with off as (
       update stage set event_template_id = null from organization
       where organization.id = organization_id and organization.name = $1
     ), gone as (
       update event_template set archived = true from organization
       where organization.id = organization_id and organization.name = $1
     )
     insert into job_member (organization_id, job_id, user_id, role)
     select job.organization_id, job.id, member.user_id, 'full_access'
     from job join organization on organization.id = job.organization_id
       join member on member.organization_id = organization.id
       join "user" on "user".id = member.user_id and "user".name = 'Mia Mate'
     where organization.name = $1`,
    ['Event Stages'],
  )
  for (const [person, links] of [
    [page, 1],
    [member, 0],
  ] as const) {
    await open(person, stages)
    await button(person, 'Event template of Applied').click()
    const panel = form(person, 'Event template of Applied')
    await expect(panel).toContainText(
      'There are no event templates to choose from. Add one in Settings, Event templates.',
    )
    await expect(panel.getByRole('link')).toHaveCount(links)
  }
})

test('a new interview starts with the event template of the stage', async ({
  page,
}) => {
  test.slow()
  const company = 'Event Plans'
  await signUpWithCompany(page, 'Olga Owner', company)
  const board = await createBoard(page, 'Baker', {
    Applied: ['Ann One'],
    Screening: ['Ben Two'],
  })
  await open(page, '/settings/event-templates')
  await button(page, 'Edit details of Phone screen').click()
  await page.getByLabel('Phone number (optional)').fill('+1 555 0100')
  await instructions(page).fill('Have your portfolio ready.')
  await button(page, 'Save details').click()
  await expect(page.getByText('Details of Phone screen saved.')).toBeVisible()
  await queryDatabase(
    'open',
    `update stage set event_template_id = event_template.id
     from event_template join organization on organization.id = organization_id
     where stage.organization_id = organization.id and stage.name = 'Screening'
       and organization.name = $1 and event_template.name = 'Phone screen'`,
    [company],
  )
  const openPerson = async (name: string) => {
    await open(page, board)
    await page.getByRole('link', { name }).click()
    await expect(page.getByRole('heading', { name })).toBeVisible()
    await button(page, 'Add interview').click()
  }

  // A stage without one.
  await openPerson('Ann One')
  await expect(minutes(page)).toHaveValue('60')
  await expect(type(page)).toHaveValue('video')
  await expect(page.getByLabel('Meeting link (optional)')).toHaveValue('')
  await expect(instructions(page)).toHaveValue('')
  await expect(invited(page)).toBeChecked()
  await expect(dialog(page)).not.toContainText('Filled in from')

  await openPerson('Ben Two')
  await expect(dialog(page)).toContainText(
    'Filled in from the event template "Phone screen".',
  )
  await expect(minutes(page)).toHaveValue('30')
  await expect(type(page)).toHaveValue('phone')
  const phone = page.getByLabel('Phone number (optional)')
  await expect(phone).toHaveValue('+1 555 0100')
  await expect(instructions(page)).toHaveValue('Have your portfolio ready.')
  await expect(invited(page)).toBeChecked()
  const email = page.getByLabel(/^Email the/)
  await expect(email).not.toBeChecked()
  await page.getByLabel('Date', { exact: true }).fill('2099-01-05')
  await page.getByLabel('Start time').fill('14:00')
  await page.getByLabel('Notes (optional)').fill('Ask about the gap')
  await email.check()
  await sendInvitation(dialog(page))
  await expect(dialog(page)).toHaveCount(0)
  await expect(planned(page)).toContainText('30 minutes with Olga Owner')
  await expect(planned(page)).toContainText('+1 555 0100')
  await expect(
    planned(page).getByRole('heading', { name: 'Instructions' }),
  ).toBeVisible()
  await expect(planned(page)).toContainText('Have your portfolio ready.')
  await expect(
    planned(page)
      .locator('div', {
        has: page.getByRole('heading', { name: 'Notes', exact: true }),
      })
      .getByText('Ask about the gap'),
  ).toBeVisible()
  await expect(planned(page)).not.toContainText('Team only')
  const application = page.url()

  // Home says how they meet.
  await open(page, '/dashboard')
  await expect(
    page.getByText('Baker interview, 30 minutes by phone'),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: 'Join call' })).toHaveCount(0)

  // Another template by now, which changes nothing here.
  await queryDatabase(
    'open',
    `update event_template set duration_minutes = 5, location = 'Elsewhere',
       instructions = 'Other' from organization
     where organization.id = organization_id and organization.name = $1`,
    [company],
  )
  await open(page, application)
  await expect(planned(page)).toContainText('30 minutes')
  await button(page, 'Edit').click()
  await expect(dialog(page)).not.toContainText('Filled in from')
  await expect(minutes(page)).toHaveValue('30')
  await expect(phone).toHaveValue('+1 555 0100')
  await expect(instructions(page)).toHaveValue('Have your portfolio ready.')
  // The candidate was told.
  await expect(invited(page)).toBeChecked()
  await expect(invited(page)).toBeDisabled()
  await expect(
    page.getByText('The candidate already has an invitation.'),
  ).toBeVisible()

  await type(page).selectOption('Address')
  await expect(page.getByLabel('Address (optional)')).toHaveValue('+1 555 0100')
  await page.getByLabel('Address (optional)').fill('12 Main Street')
  await sendInvitation(dialog(page))
  await expect(dialog(page)).toHaveCount(0)
  await expect(planned(page)).toContainText('12 Main Street')
  await open(page, '/dashboard')
  await expect(page.getByText('30 minutes at 12 Main Street')).toBeVisible()
  await expect(
    page.getByRole('listitem').getByText('12 Main Street'),
  ).toBeVisible()
})

test('an interview that is only for the team', async ({ page }) => {
  const company = 'Event Debriefs'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Baker', { Applied: ['Deb Rief'] })
  await setTemplate(company, 'Applied', 'Debrief')
  await open(page, page.url())
  await page.getByRole('link', { name: 'Deb Rief' }).click()
  await button(page, 'Add interview').click()
  await expect(invited(page)).not.toBeChecked()
  await expect(
    page.getByText('The interviewers read this.', { exact: true }),
  ).toBeVisible()
  await page
    .getByLabel('Email the interviewers, with a calendar file.', {
      exact: true,
    })
    .check()
  await page.getByLabel('Date', { exact: true }).fill('2099-01-05')
  await page.getByLabel('Start time').fill('14:00')
  await button(page, 'Save').click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(planned(page)).toContainText('Team only')
  await expect(planned(page)).toContainText('Phone call')
  await expectTeamOnlyBeside(page, 'Scheduled')
  const size = page.viewportSize()!
  await page.setViewportSize({ width: 375, height: 667 })
  await expectTeamOnlyBeside(page, 'Scheduled')
  await page.setViewportSize(size)
  await button(page, 'Cancel interview').click()
  await expect(
    page.getByText(
      'The interviewers get an email that takes it out of their calendars.',
      { exact: true },
    ),
  ).toBeVisible()
  await button(page, 'Keep it').click()
  const emails = () =>
    queryDatabase<{ to_candidate: boolean }>(
      'open',
      `select to_candidate from email_message
       where interview_id is not null and application_id = $1`,
      [page.url().split('/').at(-1)!],
    )
  expect(await emails()).toEqual([{ to_candidate: false }])

  // They can still be asked to come.
  await button(page, 'Edit').click()
  await expect(invited(page)).toBeEnabled()
  await invited(page).check()
  await expect(page.getByLabel(/^Email the candidate and/)).toBeChecked()
  await sendInvitation(dialog(page))
  await expect(dialog(page)).toHaveCount(0)
  await expect(planned(page)).not.toContainText('Team only')
  expect((await emails()).filter((email) => email.to_candidate)).toHaveLength(1)
})

test('a new interview follows the candidate to another stage', async ({
  page,
}) => {
  const company = 'Event Moves'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Baker', { Applied: ['Mo Ving'] })
  await setTemplate(company, 'Screening', 'Quick call', {
    location: '+1 555 0100',
    instructions: 'Be quick.',
  })
  await page.getByRole('link', { name: 'Mo Ving' }).click()
  await button(page, 'Add interview').click()
  await expect(minutes(page)).toHaveValue('60')
  await instructions(page).fill('Typed')
  await queryDatabase(
    'open',
    `update application set stage_id = stage.id from stage
     where application.id = $1 and stage.job_id = application.job_id
       and stage.name = 'Screening'`,
    [page.url().split('/').at(-1)!],
  )
  // Coming back to a tab reloads what is more than a second old.
  await expect(async () => {
    await comeBack(page)
    await expect(dialog(page)).toContainText('event template "Quick call"', {
      timeout: 500,
    })
  }).toPass()
  await expect(minutes(page)).toHaveValue('25')
  await expect(type(page)).toHaveValue('phone')
  await expect(page.getByLabel('Phone number (optional)')).toHaveValue(
    '+1 555 0100',
  )
  await expect(invited(page)).not.toBeChecked()
  await expect(instructions(page)).toHaveValue('Typed')
})

test('long event templates fit on a phone', async ({ page }) => {
  const company = 'Event Lengths'
  const long = 'Betriebsbesichtigungsvorbereitungsgespräche'.padEnd(60, 'x')
  const link = `https://meet.example/${'a'.repeat(200)}`
  await signUpWithCompany(page, 'Olga Owner', company)
  const board = await createBoard(page, 'Baker', { Applied: ['Lo Ong'] })
  await setTemplate(company, 'Applied', long, {
    location: link,
    instructions: 'b'.repeat(200),
  })
  await page.setViewportSize({ width: 375, height: 667 })
  await open(page, '/settings/event-templates')
  await expect(row(page, long)).toBeVisible()
  await fits(page)
  await button(page, `Edit details of ${long}`).click()
  await expect(minutes(page)).toBeFocused()
  await fits(page)

  await open(page, board.replace('applicants', 'stages'))
  await expect(row(page, 'Applied')).toContainText(long)
  await fits(page)
  await button(page, 'Event template of Applied').click()
  await expect(form(page, 'Event template of Applied')).toBeVisible()
  await fits(page)

  await open(page, board)
  await page.getByRole('link', { name: 'Lo Ong' }).click()
  await button(page, 'Add interview').click()
  await expect(dialog(page)).toContainText(long)
  await fits(page)
  // Whatever is filled in, Save stays in sight.
  await expect(button(page, 'Save')).toBeInViewport({ ratio: 1 })
  await page.getByLabel('Date', { exact: true }).fill('2099-01-05')
  await page.getByLabel('Start time').fill('14:00')
  await button(page, 'Save').click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(planned(page)).toContainText(link)
  // Longer than a line, so it breaks inside.
  expect(await linesOf(page, link, 'a'.repeat(200))).toBeGreaterThan(1)
  await fits(page)
  // A word that fits on a line stays whole, and the address stays as it is.
  const short = 'https://meet.example.com/copperleaf'
  await queryDatabase(
    'open',
    'update interview set location_or_link = $1 where location_or_link = $2',
    [short, link],
  )
  await open(page, page.url())
  const copperleaf = planned(page).getByRole('link', {
    name: short,
    exact: true,
  })
  await expect(copperleaf).toHaveAttribute('href', short)
  expect(await linesOf(page, short)).toBe(2)
  expect(await linesOf(page, short, 'copperleaf')).toBe(1)
  await fits(page)
  await open(page, '/dashboard')
  await expect(page.getByText(/25 minutes by phone/)).toBeVisible()
  await fits(page)
})

test('a stage says what is its scorecard and what its event template', async ({
  page,
}) => {
  const company = 'Event Leads'
  const neither = /Scorecard:|Event template:/
  await signUpWithCompany(page, 'Olga Owner', company)
  await open(page, '/settings/stages')
  await choose(page, 'Interview', 'Video interview')
  await expect(row(page, 'Interview')).toContainText(
    'Event template: Video interview',
  )
  await button(page, 'Scorecard of Interview').click()
  await page
    .getByLabel('Scorecard', { exact: true })
    .selectOption('Skills interview')
  await button(page, 'Save scorecard').click()
  await expect(row(page, 'Interview')).toContainText(
    'Scorecard: Skills interview',
  )
  await expect(row(page, 'Offer')).not.toContainText(neither)

  await createDraft(page, 'Baker', 'Bread')
  await page.getByRole('link', { name: 'Stages', exact: true }).click()
  await expect(row(page, 'Interview')).toContainText(
    'Event template: Video interview',
  )
  await expect(row(page, 'Interview')).toContainText(
    'Scorecard: Job knowledge, Problem solving, Quality of work',
  )
  await expect(row(page, 'Offer')).not.toContainText(neither)
})

test('"Delete" is never alone on a line on a phone', async ({ page }) => {
  const company = 'Event Buttons'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createDraft(page, 'Baker', 'Bread')
  await page.getByRole('link', { name: 'Stages', exact: true }).click()
  await expect(button(page, 'Automatic email of Offer')).toBeVisible()
  const stages = page.url()
  // A long name in every list, and one that is archived.
  const long = 'Betriebsbesichtigungsvorbereitungsgespräche'
  await queryDatabase(
    'open',
    `with org as (select id from organization where name = $1),
       stages as (
         update stage set name = $2 from org
         where organization_id = org.id and stage.name = 'Screening'
       ), templates as (
         insert into event_template
           (organization_id, name, duration_minutes, location_type, location,
            instructions, include_candidate, position, archived)
         select id, name, 25, 'phone', '', '', true, 9, archived
         from org, (values ($2, false), ('Old call', true)) as new (name, archived)
       ), scorecards as (
         insert into scorecard (organization_id, name, position, archived)
         select id, 'Old scorecard', 9, true from org
       ), tags as (
         insert into tag (organization_id, name, position)
         select id, 'Night', 9 from org
       )
     insert into location (organization_id, name, position, archived)
     select id, name, 9, archived
     from org, (values ($2, false), ('Old office', true)) as new (name, archived)`,
    [company, long],
  )
  await page.setViewportSize({ width: 375, height: 667 })
  for (const [path, name, rows] of [
    [stages, long, 3],
    ['/settings/stages', 'Screening', 3],
    ['/settings/event-templates', 'Old call', 5],
    ['/settings/scorecards', 'Old scorecard', 4],
    ['/settings/locations', 'Old office', 2],
  ] as const) {
    await open(page, path)
    await expect(button(page, `Delete ${name}`)).toBeVisible()
    await expectDeleteBesideAnother(page, rows)
    await fits(page)
  }
  // What fits on one line stays there.
  await open(page, '/settings/tags')
  const topOf = async (action: string) =>
    (await button(page, `${action} Night`).boundingBox())!.y
  expect(await topOf('Delete')).toBe(await topOf('Rename'))
})

const question = 'You have unsaved changes. Leave without saving?'

/** Answers the questions of the browser, and keeps them. */
function answerQuestions(page: Page) {
  const answers = { leave: false, asked: [] as string[] }
  page.on('dialog', (asks) => {
    answers.asked.push(asks.message())
    return answers.leave ? asks.accept() : asks.dismiss()
  })
  return answers
}

/** Holds back every save until the function it returns is called. */
async function holdSaves(page: Page) {
  const held = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'POST') await held.promise
    await route.continue()
  })
  return async () => {
    held.resolve()
    await page.unrouteAll({ behavior: 'wait' })
  }
}

test('Escape asks before it drops a change in a form below a row', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Event Escapes')
  const answers = answerQuestions(page)
  await open(page, '/settings/locations')
  await button(page, 'Add location').click()
  await page.getByLabel('Name of the new location').fill('Berlin')
  await page.keyboard.press('Enter')
  await expect(page.getByText('Berlin added.')).toBeVisible()
  await createDraft(page, 'Baker', 'Bread')
  const stages = page.url().replace(/\/[^/]*$/, '/stages')

  for (const [path, opener, name, label, menu, save] of [
    [
      '/settings/event-templates',
      'Edit details of Phone screen',
      'Details of Phone screen',
      'Instructions (optional)',
      'Type',
      'Save details',
    ],
    [
      '/settings/locations',
      'Edit address of Berlin',
      'Address of Berlin',
      'Street and number',
      'Country',
      'Save address',
    ],
    [
      '/settings/scorecards',
      'Edit traits of Skills interview',
      'Traits of Skills interview',
      'Trait 1',
      undefined,
      'Save traits',
    ],
    [
      stages,
      'Scorecard of Interview',
      'Scorecard of Interview',
      'Trait 1',
      'Start from',
      'Save scorecard',
    ],
  ] as const) {
    await test.step(name, async () => {
      await open(page, path)
      const opens = button(page, opener)
      const panel = form(page, name)
      const field = panel.getByLabel(label, { exact: true })
      const expectClosed = async () => {
        await expect(panel).toHaveCount(0)
        await expect(opens).toBeFocused()
      }
      answers.asked = []
      answers.leave = false

      // Nothing changed, or put back.
      await opens.click()
      const saved = await field.inputValue()
      await field.press('Escape')
      await expectClosed()
      await opens.click()
      await field.fill('Typed')
      await field.fill(saved)
      await field.press('Escape')
      await expectClosed()

      await opens.click()
      await field.fill('Typed')
      await button(page, 'Cancel').click()
      await expectClosed()
      expect(answers.asked).toEqual([])

      await opens.click()
      await field.fill('Typed')
      await field.press('Escape')
      expect(answers.asked).toEqual([question])
      await expect(field).toHaveValue('Typed')
      await expect(field).toBeFocused()
      if (menu) {
        await panel.getByLabel(menu, { exact: true }).press('Escape')
        await expect(field).toHaveValue('Typed')
        expect(answers.asked).toEqual([question])
      }
      answers.leave = true
      await field.press('Escape')
      await expectClosed()
      expect(answers.asked).toEqual([question, question])
      await opens.click()
      await expect(field).toHaveValue(saved)

      answers.asked = []
      await field.fill('Typed')
      const release = await holdSaves(page)
      await button(page, save).click()
      await expect(button(page, save)).toBeDisabled()
      await expect(button(page, save)).not.toBeFocused()
      await page.keyboard.press('Escape')
      await expect(panel).toHaveCount(0)
      await release()
      await expect(page.getByText(`${name} saved.`)).toBeVisible()
      await opens.click()
      await expect(field).toHaveValue('Typed')
      expect(answers.asked).toEqual([])
    })
  }

  await test.step('only about its own form', async () => {
    await button(page, 'Scorecard of Offer').click()
    await form(page, 'Scorecard of Interview')
      .getByLabel('Trait 1', { exact: true })
      .fill('Own')
    const other = form(page, 'Scorecard of Offer')
    await other.getByLabel('Trait 1', { exact: true }).press('Escape')
    await expect(other).toHaveCount(0)
    expect(answers.asked).toEqual([])
  })
})

test('a choice below a stage that is not saved asks before leaving', async ({
  page,
}) => {
  test.slow()
  const company = 'Event Choices'
  await signUpWithCompany(page, 'Olga Owner', company)
  const answers = answerQuestions(page)
  const jobs = () =>
    queryDatabase(
      'open',
      `select job.id from job join organization
         on organization.id = job.organization_id where organization.name = $1`,
      [company],
    )
  const duplicate = async () => {
    await button(page, 'More').click()
    await page.getByRole('menuitem', { name: 'Duplicate job' }).click()
  }
  const wouldAskBeforeReload = () =>
    page.evaluate(
      () =>
        !window.dispatchEvent(new Event('beforeunload', { cancelable: true })),
    )
  await createDraft(page, 'Baker', 'Bread')
  const stages = page.url().replace(/\/[^/]*$/, '/stages')

  for (const [path, label, name] of [
    [stages, 'Event template', 'Phone screen'],
    ['/settings/stages', 'Event template', 'Phone screen'],
    ['/settings/stages', 'Scorecard', 'Values interview'],
  ] as const) {
    await test.step(`${label} on ${path}`, async () => {
      const opens = button(page, `${label} of Interview`)
      const panel = form(page, `${label} of Interview`)
      const menu = panel.getByLabel(label, { exact: true })
      const none = `No ${label.toLowerCase()}`
      const save = button(page, `Save ${label.toLowerCase()}`)
      const leave = async () => {
        await page
          .getByRole('link', { name: 'Candidates', exact: true })
          .click()
        await expect(
          page.getByRole('heading', { name: 'Candidates', level: 1 }),
        ).toBeVisible()
      }
      const stays = async () => {
        await expect.poll(() => answers.asked).toEqual([question])
        await expect(menu.locator('option:checked')).toHaveText(name)
        answers.asked = []
      }
      answers.asked = []
      answers.leave = false
      await open(page, path)
      await opens.click()
      await menu.selectOption(name)
      if (path === stages) {
        const before = await jobs()
        await duplicate()
        await stays()
        expect(await jobs()).toEqual(before)
      }
      await page.getByRole('link', { name: 'Candidates', exact: true }).click()
      await stays()
      expect(await wouldAskBeforeReload()).toBe(true)

      // What the stage has, chosen again.
      await menu.selectOption(none)
      expect(await wouldAskBeforeReload()).toBe(false)
      await leave()

      for (const close of ['Cancel', 'Escape']) {
        await open(page, path)
        await opens.click()
        await menu.selectOption(name)
        if (close === 'Cancel') await button(page, close).click()
        else await menu.press(close)
        await expect(panel).toHaveCount(0)
        await leave()
      }

      await open(page, path)
      await opens.click()
      await menu.selectOption(name)
      const release = await holdSaves(page)
      await save.click()
      await expect(save).toBeDisabled()
      expect(await wouldAskBeforeReload()).toBe(true)
      await leave()
      await release()
      await expect.poll(wouldAskBeforeReload).toBe(false)

      await open(page, path)
      await expect(row(page, 'Interview')).toContainText(name)
      await opens.click()
      await menu.selectOption(none)
      await save.click()
      await expect(
        page.getByText(`${label} of Interview removed.`),
      ).toBeVisible()
      if (path === stages) {
        await duplicate()
        await expect(
          page.getByRole('heading', { name: 'Baker (copy)' }),
        ).toBeVisible()
      } else await leave()
      expect(answers.asked).toEqual([])
    })
  }
})
