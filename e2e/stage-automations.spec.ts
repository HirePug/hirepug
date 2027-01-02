import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import {
  createBoard,
  drag,
  expect,
  holdSending,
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

/** Puts Grace Hopper in "From" of it, who can't send for the job. */
const automateAsGone = (company: string) =>
  queryDatabase(
    'open',
    `with person as (
       insert into "user" (name, email)
       values ('Grace Hopper', gen_random_uuid() || '@example.com') returning id
     )
     update stage_automation set send_as = person.id
     from person, organization
     where organization.id = organization_id and organization.name = $1`,
    [company],
  )

/** How many lines of text an element shows. */
const linesOf = (text: Locator) =>
  text.evaluate((element) =>
    Math.round(
      element.clientHeight / parseFloat(getComputedStyle(element).lineHeight),
    ),
  )

/** Whether all of a text in an element shows, not cut off after the last line. */
const shows = (within: Locator, text: string) =>
  within.evaluate((element, part) => {
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    while (texts.nextNode()) {
      const node = texts.currentNode
      const start = node.textContent?.indexOf(part) ?? -1
      if (start < 0) continue
      const range = document.createRange()
      range.setStart(node, start)
      range.setEnd(node, start + part.length)
      const { bottom } = range.getBoundingClientRect()
      let box = node.parentElement
      while (box && getComputedStyle(box).overflowY !== 'hidden')
        box = box === element ? null : box.parentElement
      return !box || bottom <= box.getBoundingClientRect().bottom + 1
    }
    return false
  }, text)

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
  await automateAsGone('Gone Stage Senders')
  await openStages(page, board)
  const gone =
    "Automatic email: Grace Hopper can't send emails for this job any more."
  await expect(row(page, 'Interview')).toContainText(gone)

  // Undo brings it back as it was.
  await opener(page).click()
  await button(panel(page), 'Remove').click()
  await expect(row(page, 'Interview')).not.toContainText('Automatic email:')
  await button(page, 'Undo').click()
  await expect(row(page, 'Interview')).toContainText(gone)
  await expect(note(page)).toHaveCount(0)
  await page.reload({ waitUntil: 'networkidle' })
  await expect(row(page, 'Interview')).toContainText(gone)
  await opener(page).click()
  await expect(subject(page)).toHaveValue('Hello')
  await expect(message(page)).toHaveValue('About [job title]')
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
  await button(page, 'Undo').click()
  await expect(row(page, 'Interview')).toContainText(gone)
})

test('a move says when the person in "From" cannot send the email', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Unsendable Stages')
  const board = await createBoard(page, 'Designer', {
    Applied: ['Ada Lovelace', 'Mary Moss', 'Joan Clarke', 'Alan Turing'],
  })
  await automate('Unsendable Stages', 'Interview')
  await automateAsGone('Unsendable Stages')
  await page.reload({ waitUntil: 'networkidle' })
  const why = "Grace Hopper can't send emails for this job any more."
  const one = `moved to Interview. The email will not be sent: ${why}`
  const card = (name: string) =>
    page.getByRole('main').getByRole('listitem').filter({ hasText: name })

  await drag(page, card('Ada Lovelace'), column(page, 'Interview'))
  await expect(note(page)).toContainText(`Ada Lovelace ${one}`)
  await expect(note(page)).not.toContainText('Email in')

  await openEmails(page, 'Mary Moss')
  await page.getByRole('combobox', { name: 'Stage' }).click()
  await page.getByRole('option', { name: 'Interview' }).click()
  await expect(
    toast(page, `Moved to Interview. The email will not be sent: ${why}`),
  ).toBeVisible()
  await expect(messages(page)).toContainText('Scheduled')

  await page.goto(`${board}?view=table`, { waitUntil: 'networkidle' })
  await button(page, 'Interview, stage of Mary Moss').click()
  await page.getByRole('menuitem', { name: 'Applied' }).click()
  await expect(note(page)).toContainText('Mary Moss moved to Applied')
  await button(page, 'Applied, stage of Mary Moss').click()
  await page.getByRole('menuitem', { name: 'Interview' }).click()
  await expect(note(page)).toContainText(`Mary Moss ${one}`)
  for (const name of ['Alan Turing', 'Joan Clarke'])
    await page.getByLabel(`Select ${name}`).check()
  await button(page, 'Move to…').click()
  await page.getByRole('menuitem', { name: 'Interview' }).click()
  await expect(
    toast(
      page,
      `2 candidates moved to Interview. The 2 emails will not be sent: ${why}`,
    ),
  ).toBeVisible()
})

test('an Undo says that it schedules the email of the stage before again', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Returning Stages')
  const board = await createBoard(page, 'Designer', {
    Applied: ['Noah Abara'],
  })
  await automate('Returning Stages', 'Interview')
  await page.reload({ waitUntil: 'networkidle' })
  const card = page.getByRole('main').getByRole('listitem')
  const noah = card.filter({ hasText: 'Noah Abara' })
  const back = page.getByText(/moved back to/)
  const undo = (within: Page | Locator) => button(within, 'Undo').click()

  // Nothing was waiting there.
  await drag(page, noah, column(page, 'Interview'))
  await expect(note(page)).toContainText('Email in 30 minutes.')
  await undo(note(page))
  await expect(column(page, 'Applied')).toContainText('Noah Abara')
  await page.waitForLoadState('networkidle')
  await expect(back).toHaveCount(0)

  const text = 'Noah Abara moved back to Interview. Email in 30 minutes.'
  await drag(page, noah, column(page, 'Interview'))
  await expect(note(page)).toContainText('Email in 30 minutes.')
  await drag(page, noah, column(page, 'Offer'))
  await expect(note(page)).toContainText('moved to Offer')
  await undo(note(page))
  await expect(toast(page, text)).toBeVisible()
  await expect(button(page, 'Undo')).toHaveCount(0)

  // From the banner.
  await page.reload({ waitUntil: 'networkidle' })
  await drag(page, noah, column(page, 'Hired'))
  await undo(page.getByRole('status').filter({ hasText: 'is hired!' }))
  await expect(toast(page, text)).toBeVisible()

  // Deleting the stage takes the email away, and says so before.
  await openStages(page, board)
  const warning =
    'Automatic emails of this stage that are still waiting will be canceled.'
  await button(page, 'Delete Interview').click()
  await expect(row(page, 'Interview')).toContainText(warning)
  await expect(button(page, 'Move and delete')).toHaveAccessibleDescription(
    warning,
  )
  await opener(page).click()
  await button(panel(page), 'Remove').click()
  await expect(row(page, 'Interview')).toContainText('Move 1 applicant to')
  await expect(row(page, 'Interview')).not.toContainText(warning)
})

test('what an Undo said goes when the next change starts', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Contradicting Stages')
  const board = await createBoard(page, 'Designer', {
    Applied: ['Noah Abara', 'Mary Moss', 'Joan Clarke', 'Grace Hopper'],
  })
  await automate('Contradicting Stages', 'Interview')
  await page.reload({ waitUntil: 'networkidle' })

  const pick = async (menu: string, item: string) => {
    await button(page, menu).click()
    await page.getByRole('menuitem', { name: item }).click()
  }
  const move = (name: string, to: string) =>
    pick(`Move ${name} to another stage`, to)
  const undo = async () => {
    await expect(note(page)).toContainText('Noah Abara moved to Offer')
    await button(note(page), 'Undo').click()
  }
  const back = page.getByText(/moved back to/)
  const expectBack = () =>
    expect(
      toast(page, 'Noah Abara moved back to Interview. Email in 30 minutes.'),
    ).toBeVisible()
  /** Long before it would go by itself. */
  const expectGone = () => expect(back).toHaveCount(0, { timeout: 1500 })

  await move('Noah Abara', 'Interview')
  await expect(note(page)).toContainText('Noah Abara moved to Interview')
  for (const [name, to, result] of [
    ['Mary Moss', 'Screening', 'Mary Moss moved to Screening'],
    ['Mary Moss', 'Reject', 'Mary Moss rejected'],
    ['Noah Abara', 'Screening', 'Noah Abara moved to Screening'],
  ] as const) {
    await move('Noah Abara', 'Offer')
    await undo()
    await expectBack()
    // It goes before the change is saved.
    const saving = await holdSending(page)
    await move(name, to)
    await expectGone()
    saving.release()
    await expect(note(page)).toContainText(result)
  }

  // The next change starts while the Undo is still being saved.
  await move('Noah Abara', 'Interview')
  await expect(note(page)).toContainText('Noah Abara moved to Interview')
  await move('Noah Abara', 'Offer')
  await expect(note(page)).toContainText('Noah Abara moved to Offer')
  await expect(button(note(page), 'Undo')).toBeEnabled()
  const saving = await holdSending(page)
  await undo()
  await move('Joan Clarke', 'Screening')
  saving.release()
  await expect(note(page)).toContainText('Joan Clarke moved to Screening')
  await expectGone()

  // Several people in the table.
  await page.goto(`${board}?view=table`, { waitUntil: 'networkidle' })
  await pick('Interview, stage of Noah Abara', 'Offer')
  await undo()
  await expectBack()
  const several = await holdSending(page)
  for (const name of ['Joan Clarke', 'Grace Hopper'])
    await page.getByLabel(`Select ${name}`).check()
  await pick('Move to…', 'Offer')
  await expectGone()
  several.release()
  await expect(toast(page, '2 candidates moved to Offer')).toBeVisible()
})

/** Moves Noah Abara to Interview, with its automatic email, and then to Offer,
 * and undoes that. The server saves the Undo, but its answer waits for `answer`. */
async function undoWithoutAnswer(page: Page, board: string) {
  await page.goto(board, { waitUntil: 'networkidle' })
  for (const stage of ['Screening', 'Interview', 'Offer']) {
    await button(page, 'Move Noah Abara to another stage').click()
    await page.getByRole('menuitem', { name: stage }).click()
    await expect(note(page)).toContainText(`Noah Abara moved to ${stage}`)
  }
  const saved = Promise.withResolvers<void>()
  const held = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    const body = route.request().postDataBuffer()?.toString('latin1')
    if (!body?.includes('"isUndo":true')) return route.fallback()
    const response = await route.fetch()
    saved.resolve()
    await held.promise
    await route.fulfill({ response })
  })
  await button(note(page), 'Undo').click()
  await saved.promise
  return async () => {
    // The page loads again after what the Undo says.
    const reload = page.waitForRequest(
      (request) =>
        request.url().includes('/_serverFn/') && request.method() === 'GET',
    )
    held.resolve()
    await (await reload).response()
  }
}

const movedBack = 'Noah Abara moved back to Interview. Email in 30 minutes.'
/** Checked long before it would go by itself. */
const expectNotMovedBack = (page: Page) =>
  expect(page.getByText(/moved back to/)).toHaveCount(0, { timeout: 1500 })

test('what an Undo says after a change of page stays away when several people were changed since', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Overtaking Stages')
  const board = await createBoard(page, 'Designer', {
    Applied: ['Noah Abara', 'Mary Moss'],
  })
  await automate('Overtaking Stages', 'Interview')
  const openCandidates = async () => {
    await page.getByRole('link', { name: 'Candidates', exact: true }).click()
    await expect(
      page.getByRole('heading', { name: 'Candidates', exact: true }),
    ).toBeVisible()
  }

  // Nothing was changed since.
  let answer = await undoWithoutAnswer(page, board)
  await openCandidates()
  await expectNotMovedBack(page)
  await answer()
  await expect(toast(page, movedBack)).toBeVisible()

  for (const [change, result] of [
    [
      async () => {
        await button(page, 'Move to…').click()
        await page.getByRole('menuitem', { name: 'Offer' }).click()
      },
      '2 candidates moved to Offer',
    ],
    [
      async () => {
        await button(page, 'Reject…').click()
        await button(page.getByRole('dialog'), 'Reject').click()
      },
      '2 candidates rejected',
    ],
  ] as const) {
    answer = await undoWithoutAnswer(page, board)
    await openCandidates()
    await page.getByRole('link', { name: 'Jobs', exact: true }).click()
    await page.getByRole('link', { name: 'Draft' }).click()
    await page.getByRole('link', { name: 'Designer', exact: true }).click()
    await page.getByRole('link', { name: 'Applicants', exact: true }).click()
    await button(page, 'Table').click()
    for (const name of ['Noah Abara', 'Mary Moss'])
      await page.getByLabel(`Select ${name}`).check()
    await change()
    await expect(toast(page, result)).toBeVisible()
    await answer()
    await expectNotMovedBack(page)
  }
})

test('what an Undo says stays away or goes when someone is changed on their own page', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Outrunning Stages')
  const board = await createBoard(page, 'Designer', {
    Applied: ['Noah Abara', 'Mary Moss'],
  })
  await automate('Outrunning Stages', 'Interview')
  const link = (name: string) =>
    page.getByRole('main').getByRole('link', { name }).first()

  // Moved.
  let answer = await undoWithoutAnswer(page, board)
  await link('Noah Abara').click()
  await page.getByRole('combobox', { name: 'Stage' }).click()
  await page.getByRole('option', { name: 'Offer' }).click()
  await expect(toast(page, 'Moved to Offer')).toBeVisible()
  await answer()
  await expectNotMovedBack(page)

  // Also when the later change fails.
  answer = await undoWithoutAnswer(page, board)
  await link('Noah Abara').click()
  await page.route('**/_serverFn/**', (route) =>
    route.request().postDataBuffer()?.includes('"action":"withdraw"')
      ? route.abort()
      : route.fallback(),
  )
  await button(page, 'Mark withdrawn').click()
  await expect(
    page.locator('[data-sonner-toast][data-type="error"]'),
  ).toBeVisible()
  await answer()
  await expectNotMovedBack(page)

  // It is on the screen already, and stays there while the mouse is on it.
  answer = await undoWithoutAnswer(page, board)
  await answer()
  await toast(page, movedBack).hover()
  await link('Mary Moss').press('Enter')
  await button(page, 'Reject…').press('Enter')
  const saving = await holdSending(page)
  await expect(toast(page, movedBack)).toBeVisible()
  await button(page.getByRole('dialog'), 'Reject').press('Enter')
  // Before the change is saved.
  await expectNotMovedBack(page)
  saving.release()
  await expect(toast(page, 'Rejected')).toBeVisible()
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

test('the row of a stage shows the start of the subject at every width', async ({
  page,
}) => {
  const company = 'Visible Subject Letters'
  const stage = 'S'.repeat(60)
  await signUpWithCompany(page, 'Olga Owner', company)
  const board = await createBoard(page, 'Designer', {})
  await automate(company, 'Screening', 'Your interview for [job title]')
  await automate(company, 'Interview', 'x'.repeat(200))
  await queryDatabase(
    'open',
    `update stage set name = $2 from organization
     where organization.id = organization_id and organization.name = $1
       and stage.name = 'Interview'`,
    [company, stage],
  )
  for (const active of [true, false]) {
    await queryDatabase(
      'open',
      `update stage_automation set active = $2::boolean from organization
       where organization.id = organization_id and organization.name = $1`,
      [company, String(active)],
    )
    // The row is narrow again where the menu, or the title of the list, comes
    // beside it.
    for (const width of [375, 640, 768, 1024, 1152, 1280]) {
      await page.setViewportSize({ width, height: 700 })
      await openStages(page, board)
      for (const [name, start] of [
        ['Screening', 'Your interview'],
        [stage, 'xxx'],
      ] as const) {
        const line = row(page, name)
        await expect(line.getByText('Paused', { exact: true })).toHaveCount(
          active ? 0 : 1,
        )
        for (const text of ['Automatic email after 30 minutes:', start])
          expect
            .soft(
              await shows(line, text),
              `${text} of ${name} at ${width}px, ${active ? 'active' : 'paused'}`,
            )
            .toBe(true)
      }
      expect(await scrollsSideways(page)).toBe(false)
    }
  }
})

test('long names and subjects fit on a phone', async ({ page }) => {
  test.slow()
  const stage = 'S'.repeat(60)
  await signUpWithCompany(page, 'Olga Owner', 'Narrow Stage Letters')
  const board = await createBoard(page, 'Designer', {
    Applied: [long, 'Noah Abara'],
  })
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
  const about = row(page, stage).getByText('x'.repeat(200), { exact: true })
  await expect.poll(() => linesOf(about)).toBe(2)
  expect(
    await about.evaluate((text) => text.scrollHeight > text.clientHeight),
  ).toBe(true)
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

  // The long name is a choice in the question before another stage is deleted.
  await queryDatabase(
    'open',
    `update application set stage_id = stage.id from stage, organization
     where organization.id = stage.organization_id and organization.name = $1
       and stage.job_id = application.job_id and stage.name = 'Screening'`,
    ['Narrow Stage Letters'],
  )
  await page.reload({ waitUntil: 'networkidle' })
  await button(page, 'Delete Screening').click()
  await expect(button(page, 'Move and delete')).toBeVisible()
  expect(await scrollsSideways(page)).toBe(false)

  for (const view of ['board', 'table']) {
    await page.goto(`${board}?view=${view}`, { waitUntil: 'networkidle' })
    if (view === 'board') {
      await button(page, `Move ${long} to another stage`).press('Enter')
      await page.getByRole('menuitem', { name: stage }).press('Enter')
      await expect(note(page)).toContainText('Email in 30 minutes.')
      await expect.poll(isCovered).toBe(false)
      await button(page, 'Move Noah Abara to another stage').press('Enter')
      await page.getByRole('menuitem', { name: stage }).press('Enter')
      const text = note(page).getByText(
        `Noah Abara moved to ${stage}. Email in 30 minutes.`,
      )
      await expect(text).toBeVisible()
      // With the 12px of its padding.
      await expect
        .poll(() =>
          text.evaluate(
            (element) =>
              (element.clientHeight - 12) /
              parseFloat(getComputedStyle(element).lineHeight),
          ),
        )
        .toBeLessThan(3.1)
    } else await expect(page.getByText(stage).first()).toBeVisible()
    expect(await scrollsSideways(page)).toBe(false)
  }
  await page.getByRole('link', { name: long }).first().click()
  await openTab(page, 'Emails')
  await expect(messages(page)).toContainText('Scheduled')
  expect(await scrollsSideways(page)).toBe(false)
})
