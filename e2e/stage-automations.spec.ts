import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import {
  createBoard,
  drag,
  expect,
  openTab,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const long = 'Wolfeschlegelsteinhausenbergerdorffvor'
const question = 'You have unsaved changes. Leave without saving?'
const button = (within: Page | Locator, name: string) =>
  within.getByRole('button', { name, exact: true })
const row = (page: Page, name: string) =>
  page
    .getByRole('main')
    .getByRole('listitem')
    .filter({ has: button(page, `Rename ${name}`) })
const opener = (page: Page, name = 'Interview') =>
  button(page, `Automatic email of ${name}`)
const panel = (page: Page, name = 'Interview') =>
  page.getByRole('form', { name: `Automatic email of ${name}` })
const subject = (page: Page) => panel(page).getByLabel('Subject')
const message = (page: Page) =>
  panel(page).getByRole('textbox', { name: 'Message' })
const note = (page: Page) => page.locator('[data-table-note]')
const column = (page: Page, name: string) =>
  page.getByRole('region', { name: new RegExp(name) })
const messages = (page: Page) =>
  page.getByRole('tabpanel', { name: 'Emails' }).getByRole('listitem')
const toast = (page: Page, text: string) =>
  page.locator('[data-sonner-toast]').getByText(text, { exact: true })

/** Gives a stage of the company's job an automatic email, or replaces it. */
const automate = (company: string, stage: string, about = 'For [first name]') =>
  queryDatabase(
    'open',
    `insert into stage_automation
       (stage_id, organization_id, subject, body, delay_minutes, active)
     select stage.id, organization_id, $3, 'About [job title]', 30, true
     from stage join organization on organization.id = organization_id
     where organization.name = $1 and stage.name = $2
     on conflict (stage_id) do update set subject = excluded.subject`,
    [company, stage, about],
  )

const scrollsSideways = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth,
  )

async function openStages(page: Page, board: string) {
  await page.goto(board.replace('applicants', 'stages'), {
    waitUntil: 'networkidle',
  })
}

/** Opens the application of someone from the board, at their emails. */
async function openEmails(page: Page, name: string) {
  await page.getByRole('main').getByRole('link', { name }).first().click()
  await expect(page.getByRole('heading', { name })).toBeVisible()
  await openTab(page, 'Emails')
}

test('a stage gets an automatic email with the keyboard, and Undo brings back what was there', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Quiet Stages')
  const board = await createBoard(page, 'Designer', {})
  await openStages(page, board)
  await expect(opener(page, 'Applied')).toHaveCount(0)
  await expect(opener(page, 'Hired')).toBeVisible()

  const press = (key: string) => page.keyboard.press(key)
  await opener(page).focus()
  await press('Enter')
  const from = panel(page).getByLabel('From')
  await expect(from).toBeFocused()
  await expect(from.locator('option')).toHaveText([
    'Whoever moves the candidate',
    'Olga Owner (you)',
  ])
  await expect(panel(page)).toContainText('Email is not set up on this server')
  const { violations } = await new AxeBuilder({ page })
    .options({ rules: { 'label-content-name-mismatch': { enabled: true } } })
    .analyze()
  expect(violations.map(({ id }) => id)).toEqual([])

  // Both are required.
  await press('Tab')
  await expect(subject(page)).toBeFocused()
  await press('Enter')
  await expect(panel(page)).toContainText('Enter a subject.')
  await expect(panel(page)).toContainText('Write a message.')
  await page.keyboard.type('Your interview for [job title')
  await press('Enter')
  await expect(subject(page)).toHaveValue('Your interview for [job title]')
  await message(page).focus()
  await page.keyboard.type('Hello')

  // Leaving asks first.
  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toBe(question)
    await dialog.dismiss()
  })
  await page.getByRole('link', { name: 'Applicants', exact: true }).click()
  await expect(message(page)).toHaveValue('Hello')

  await subject(page).press('Enter')
  await expect(
    page.getByText('Automatic email of Interview saved.'),
  ).toBeVisible()
  await expect(panel(page)).toHaveCount(0)
  await expect(opener(page)).toBeFocused()
  const line =
    'Automatic email after 30 minutes: Your interview for [job title]'
  await expect(row(page, 'Interview')).toContainText(line)
  await page.reload({ waitUntil: 'networkidle' })
  await expect(row(page, 'Interview')).toContainText(line)

  const undo = () => button(page, 'Undo').click()
  const paused = row(page, 'Interview').getByText('Paused', { exact: true })
  await opener(page).click()
  await panel(page).getByLabel('Send after').selectOption('1 day')
  await panel(page).getByRole('switch', { name: 'Active' }).press('Space')
  await expect(panel(page)).toContainText(
    'Paused. Nobody gets this email, also not the people it is waiting for.',
  )
  await button(panel(page), 'Save').press('Enter')
  await expect(
    page.getByText('Automatic email of Interview paused.'),
  ).toBeVisible()
  await expect(paused).toBeVisible()
  await expect(row(page, 'Interview')).toContainText('after 1 day')
  await undo()
  await expect(paused).toHaveCount(0)
  await expect(row(page, 'Interview')).toContainText(line)

  await opener(page).click()
  await button(panel(page), 'Remove').press('Enter')
  await expect(
    page.getByText('Automatic email of Interview removed.'),
  ).toBeVisible()
  await expect(opener(page)).toBeFocused()
  await expect(row(page, 'Interview')).not.toContainText(
    'Automatic email after',
  )
  await undo()
  await expect(row(page, 'Interview')).toContainText(line)

  // Undo of the first save leaves none.
  await opener(page, 'Offer').click()
  await panel(page, 'Offer').getByLabel('Subject').fill('Offer')
  await panel(page, 'Offer')
    .getByRole('textbox', { name: 'Message' })
    .fill('Hello')
  await button(panel(page, 'Offer'), 'Save').click()
  await expect(row(page, 'Offer')).toContainText('after 30 minutes: Offer')
  await undo()
  await expect(row(page, 'Offer')).not.toContainText('Automatic email after')
})

test('the stages open when nobody answers whether email is set up', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Silent Stages')
  await createBoard(page, 'Designer', {})
  let answer = () => {}
  const answered = new Promise<void>((resolve) => (answer = resolve))
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    if ((await response.text()).includes('"templates"')) await answered
    await route.fulfill({ response })
  })
  await page.getByRole('link', { name: 'Stages', exact: true }).click()
  await expect(opener(page)).toBeVisible({ timeout: 5000 })
  await opener(page).click()
  await expect(panel(page)).not.toContainText('Email is not set up')
  await subject(page).fill('Our talk')
  // Late, and nothing that someone writes is lost.
  answer()
  await expect(panel(page)).toContainText('Email is not set up on this server')
  await expect(subject(page)).toHaveValue('Our talk')
  await message(page).fill('Hello')
  await button(panel(page), 'Save').click()
  await expect(row(page, 'Interview')).toContainText('after 30 minutes')
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('what is typed stays after a refused save, and saving again works', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Two Stage Writers')
  const board = await createBoard(page, 'Designer', {})
  await openStages(page, board)
  await opener(page).click()
  await subject(page).fill('Mine')
  await message(page).fill('Hello')

  await page.route('**/_serverFn/**', (route) => route.abort())
  await button(panel(page), 'Save').click()
  await expect(panel(page).getByRole('alert').last()).toContainText(
    'HirePug could not be reached',
    // The list tries to load again a few times first.
    { timeout: 15_000 },
  )
  await expect(button(panel(page), 'Save')).toBeFocused()
  await page.unroute('**/_serverFn/**')

  await automate('Two Stage Writers', 'Interview', 'Theirs')
  await button(panel(page), 'Save').click()
  await expect(panel(page)).toContainText(
    'Someone else changed this automatic email. If you save again, yours replaces theirs.',
  )
  await expect(panel(page)).not.toContainText('could not be reached')
  await expect(row(page, 'Interview')).toContainText(': Theirs')
  await expect(subject(page)).toHaveValue('Mine')
  await expect(message(page)).toHaveValue('Hello')
  await button(panel(page), 'Save').click()
  await expect(row(page, 'Interview')).toContainText(': Mine')
  await button(page, 'Undo').click()
  await expect(row(page, 'Interview')).toContainText(': Theirs')
})

test('someone in "From" who cannot send any more is named, and refused', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Gone Stage Senders')
  const board = await createBoard(page, 'Designer', {})
  await automate('Gone Stage Senders', 'Interview', 'Hello')
  await queryDatabase(
    'open',
    `with person as (
       insert into "user" (name, email)
       values ('Grace Hopper', gen_random_uuid() || '@example.com') returning id
     )
     update stage_automation set send_as = person.id
     from person, organization
     where organization.id = organization_id and organization.name = $1`,
    ['Gone Stage Senders'],
  )
  await openStages(page, board)
  await expect(row(page, 'Interview')).toContainText(
    "Automatic email: Grace Hopper can't send emails for this job any more.",
  )
  await opener(page).click()
  const from = panel(page).getByLabel('From')
  await expect(from.locator('option:checked')).toHaveText('Grace Hopper')
  const refusal =
    "Grace Hopper can't send emails for this job any more. Choose someone else."
  await expect(panel(page)).toContainText(refusal)
  await button(panel(page), 'Save').click()
  await expect(panel(page).getByRole('alert').last()).toHaveText(refusal)
  await from.selectOption('Olga Owner (you)')
  await expect(panel(page)).not.toContainText('Grace Hopper')
  await button(panel(page), 'Save').click()
  await expect(row(page, 'Interview')).toContainText('after 30 minutes: Hello')
})

test('a move says that it emails someone, and Undo cancels that', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Sending Stages')
  const board = await createBoard(page, 'Designer', {
    Applied: ['Ada Lovelace', 'Grace Hopper', 'Mary Moss', 'Joan Clarke'],
  })
  await automate('Sending Stages', 'Interview')
  await automate('Sending Stages', 'Hired')
  await page.reload({ waitUntil: 'networkidle' })
  const card = (name: string) =>
    page.getByRole('main').getByRole('listitem').filter({ hasText: name })

  // No automatic email there.
  await drag(page, card('Ada Lovelace'), column(page, 'Screening'))
  await expect(note(page).locator('span').first()).toHaveText(
    'Ada Lovelace moved to Screening',
  )
  await drag(page, card('Ada Lovelace'), column(page, 'Interview'))
  await expect(note(page)).toContainText(
    'Ada Lovelace moved to Interview. Email in 30 minutes.',
  )
  await button(note(page), 'Undo').click()
  await expect(column(page, 'Screening')).toContainText('Ada Lovelace')
  await expect(note(page)).toBeEmpty()

  // The page of the application.
  await openEmails(page, 'Ada Lovelace')
  await expect(messages(page)).toHaveCount(1)
  await expect(messages(page)).toContainText('Canceled')
  await expect(messages(page)).toContainText(
    'because the candidate was moved to another stage',
  )
  await expect(messages(page).getByRole('button')).toHaveCount(0)
  await page.getByRole('combobox', { name: 'Stage' }).click()
  await page.getByRole('option', { name: 'Interview' }).click()
  await expect(
    toast(page, 'Moved to Interview. Email in 30 minutes.'),
  ).toBeVisible()
  const waiting = messages(page).last()
  await expect(waiting).toContainText('For Ada')
  await expect(waiting).toContainText('About Designer')
  await expect(waiting).toContainText('Scheduled')
  const text = 'Automatic email, after Olga Owner moved them'
  await expect(waiting).toContainText(text)
  await expect(waiting.getByRole('button')).toHaveText([
    'Send now',
    'Cancel email',
  ])
  await openTab(page, 'Activity')
  await expect(page.getByText(`${text}: For Ada`).first()).toContainText(
    'Scheduled',
  )
  await openTab(page, 'Emails')
  await button(waiting, 'Send now').click()
  await expect(waiting.getByRole('button')).toHaveCount(0)
  await expect(waiting).toContainText(text)
  await expect(waiting).toContainText('For Ada')
  await button(page, 'Mark hired').click()
  await expect(
    toast(page, 'Moved to Hired. Email in 30 minutes.'),
  ).toBeVisible()

  // The menu of a row, and several at once.
  await page.goto(`${board}?view=table`, { waitUntil: 'networkidle' })
  await button(page, 'Applied, stage of Grace Hopper').click()
  await page.getByRole('menuitem', { name: 'Interview' }).click()
  await expect(note(page)).toContainText(
    'Grace Hopper moved to Interview. Email in 30 minutes.',
  )
  for (const name of ['Mary Moss', 'Joan Clarke'])
    await page.getByLabel(`Select ${name}`).check()
  await button(page, 'Move to…').click()
  await page.getByRole('menuitem', { name: 'Interview' }).click()
  await expect(
    toast(page, '2 candidates moved to Interview. 2 emails in 30 minutes.'),
  ).toBeVisible()

  // The board has a banner of its own for the last stage.
  await page.goto(board, { waitUntil: 'networkidle' })
  await drag(page, card('Mary Moss'), column(page, 'Hired'))
  await expect(
    page.getByRole('status').filter({ hasText: 'Mary Moss is hired!' }),
  ).toContainText('Moved to Hired. Email in 30 minutes.')
})

test('long names and subjects fit on a phone', async ({ page }) => {
  test.slow()
  const stage = 'S'.repeat(60)
  await signUpWithCompany(page, 'Olga Owner', 'Narrow Stage Letters')
  const board = await createBoard(page, 'Designer', { Applied: [long] })
  await automate('Narrow Stage Letters', 'Interview', 'x'.repeat(200))
  await queryDatabase(
    'open',
    `update stage set name = $2 from organization
     where organization.id = organization_id and organization.name = $1
       and stage.name = 'Interview'`,
    ['Narrow Stage Letters', stage],
  )
  await page.setViewportSize({ width: 375, height: 700 })
  await openStages(page, board)
  await expect(row(page, stage)).toContainText('x'.repeat(200))
  expect(await scrollsSideways(page)).toBe(false)
  await opener(page, stage).press('Enter')
  await expect(panel(page, stage).getByLabel('From')).toBeFocused()
  expect(await scrollsSideways(page)).toBe(false)
  // The whole choice shows. A menu does not say that its text is cut off.
  const room = await panel(page, stage)
    .getByLabel('From')
    .evaluate((menu: HTMLSelectElement) => {
      const style = getComputedStyle(menu)
      const text = document.createElement('span')
      text.textContent = menu.selectedOptions[0]!.text
      Object.assign(text.style, {
        position: 'absolute',
        whiteSpace: 'nowrap',
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        letterSpacing: style.letterSpacing,
      })
      document.body.append(text)
      const { width } = text.getBoundingClientRect()
      text.remove()
      return (
        menu.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight) -
        width
      )
    })
  expect(room).toBeGreaterThanOrEqual(0)
  const active = panel(page, stage).getByRole('switch', { name: 'Active' })
  await active.press('Space')
  await button(panel(page, stage), 'Save').press('Enter')
  await expect(opener(page, stage)).toBeFocused()
  await expect(note(page)).toContainText('paused.')
  /** Whether the note covers what has the focus. */
  const isCovered = () =>
    page.evaluate(() => {
      const box = document.activeElement!.getBoundingClientRect()
      const over = document
        .querySelector('[data-table-note]')!
        .getBoundingClientRect()
      return box.bottom > over.top && box.top < over.bottom
    })
  await expect.poll(isCovered).toBe(false)
  expect(await scrollsSideways(page)).toBe(false)
  await button(page, 'Undo').click()
  await expect(page.getByText(/paused\.$/)).toHaveCount(0)

  for (const view of ['board', 'table']) {
    await page.goto(`${board}?view=${view}`, { waitUntil: 'networkidle' })
    if (view === 'board') {
      await button(page, `Move ${long} to another stage`).press('Enter')
      await page.getByRole('menuitem', { name: stage }).press('Enter')
      await expect(note(page)).toContainText('Email in 30 minutes.')
      await expect.poll(isCovered).toBe(false)
    } else await expect(page.getByText(stage).first()).toBeVisible()
    expect(await scrollsSideways(page)).toBe(false)
  }
  await page.getByRole('link', { name: long }).first().click()
  await openTab(page, 'Emails')
  await expect(messages(page)).toContainText('Scheduled')
  expect(await scrollsSideways(page)).toBe(false)
})
