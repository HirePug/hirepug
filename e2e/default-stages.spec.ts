import type { Page } from '@playwright/test'
import {
  addTeammate,
  createBoard,
  createDraft,
  expect,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const undo = (page: Page) => button(page, 'Undo').click()

/** The names in the list of stages, from top to bottom. */
const expectStages = (page: Page, names: string[]) =>
  expect(
    page.getByRole('main').getByRole('listitem').locator('span.font-semibold'),
  ).toHaveText(names)

/** Goes to the page once React is ready: the list reacts to clicks. */
async function openDefaults(page: Page) {
  await page.goto('/settings/stages')
  await expect(async () => {
    await button(page, 'Add stage').click()
    await expect(button(page, 'Cancel')).toBeVisible({ timeout: 500 })
  }).toPass()
  await button(page, 'Cancel').click()
}

async function add(page: Page, name: string) {
  await button(page, 'Add stage').click()
  await page.getByLabel('Name of the new stage').fill(name)
  await page.keyboard.press('Enter')
}

async function rename(page: Page, from: string, to: string) {
  await button(page, `Rename ${from}`).click()
  await page.getByLabel('Stage name').fill(to)
  await page.keyboard.press('Enter')
}

const five = ['Applied', 'Screening', 'Interview', 'Offer', 'Hired']

test('an owner changes the default stages, and a new job starts with them', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Own Way')
  await createDraft(page, 'Older job', 'From before')
  await openDefaults(page)
  await expectStages(page, five)
  for (const name of ['Applied', 'Hired']) {
    await expect(button(page, `Rename ${name}`)).toBeVisible()
    for (const other of [`Move ${name} up`, `Move ${name} down`]) {
      await expect(button(page, other)).toHaveCount(0)
    }
    await expect(button(page, `Delete ${name}`)).toHaveCount(0)
  }
  await expect(button(page, 'Move Screening up')).toBeDisabled()
  await expect(button(page, 'Move Offer down')).toBeDisabled()

  // Every change, taken back and made again.
  const added = [...five.slice(0, 4), 'Test task', 'Hired']
  const renamed = ['New people', ...added.slice(1)]
  const all = [
    'New people',
    'Screening',
    'Interview',
    'Test task',
    'Offer',
    'Hired',
  ]
  const final = all.filter((name) => name !== 'Screening')
  for (const { change, note, before, after } of [
    {
      change: () => add(page, 'Test task'),
      note: 'Test task added.',
      before: five,
      after: added,
    },
    {
      change: () => rename(page, 'Applied', 'New people'),
      note: 'Applied is now called New people.',
      before: added,
      after: renamed,
    },
    {
      change: () => button(page, 'Move Test task up').click(),
      note: 'Test task moved up.',
      before: renamed,
      after: all,
    },
    {
      change: () => button(page, 'Delete Screening').click(),
      note: 'Screening deleted.',
      before: all,
      after: final,
    },
  ]) {
    const status = page.getByRole('status')
    await change()
    await expect(status).toContainText(note)
    await expectStages(page, after)
    await undo(page)
    await expect(status).toBeEmpty()
    await expectStages(page, before)
    await change()
    await expect(status).toContainText(note)
    await expectStages(page, after)
  }

  // Names that are refused. What was typed stays.
  for (const [name, message] of [
    ['  ', 'Give the stage a name.'],
    ['x'.repeat(61), 'Use at most 60 characters.'],
    ['test TASK', 'There is already a stage called test TASK.'],
  ] as const) {
    await add(page, name)
    await expect(page.getByRole('status')).toHaveText(message)
    await expect(page.getByLabel('Name of the new stage')).toHaveValue(name)
    await button(page, 'Cancel').click()
  }

  await page.reload()
  await expectStages(page, final)

  await createDraft(page, 'Newer job', 'With our stages')
  await page.getByRole('link', { name: 'Stages', exact: true }).click()
  await expectStages(page, final)
  await page.getByRole('link', { name: 'Applicants', exact: true }).click()
  await expect(page.getByRole('main').getByRole('region')).toHaveCount(5)
  for (const [index, name] of final.entries()) {
    await expect(
      page.getByRole('main').getByRole('region').nth(index),
    ).toHaveAccessibleName(new RegExp(name))
  }

  await page.goto('/dashboard/jobs?status=draft')
  await page.getByRole('link', { name: 'Older job' }).click()
  await page.getByRole('link', { name: 'Stages', exact: true }).click()
  await expectStages(page, five)
})

test('Offer comes back as the real one, also on a phone and by keyboard', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await signUpWithCompany(page, 'Owner', 'Offers Again')
  await openDefaults(page)
  const ideas = button(page, 'Offer')
  await button(page, 'Add stage').click()
  await expect(ideas).toHaveCount(0)
  await button(page, 'Cancel').click()

  for (const name of ['Offer', 'Interview', 'Screening']) {
    await button(page, `Delete ${name}`).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByText(`${name} deleted.`)).toBeVisible()
  }
  await expectStages(page, ['Applied', 'Hired'])
  await button(page, 'Add stage').focus()
  await page.keyboard.press('Enter')
  await ideas.focus()
  await page.keyboard.press('Enter')
  const sent = page.waitForRequest((request) => request.method() === 'POST')
  await page.getByLabel('Name of the new stage').press('Enter')
  expect((await sent).postData()).toContain('"offer"')
  await expectStages(page, ['Applied', 'Offer', 'Hired'])

  // One long word, in the list and in every note that repeats it.
  const long = 'w'.repeat(59)
  const longer = 'w'.repeat(60)
  const fits = async (note: string) => {
    await expect(page.getByRole('status')).toContainText(note)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
      note,
    ).toBe(375)
  }
  await add(page, long)
  await fits(`${long} added.`)
  await button(page, `Move ${long} up`).click()
  await fits(`${long} moved up.`)
  await add(page, long)
  await fits(`There is already a stage called ${long}.`)
  await button(page, 'Cancel').click()
  await rename(page, long, longer)
  await fits(`${long} is now called ${longer}.`)
  await button(page, `Delete ${longer}`).click()
  await fits(`${longer} deleted.`)
})

test('an outdated tab does not undo the change of another', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Two Tabs')
  await openDefaults(page)
  const other = await page.context().newPage()
  await openDefaults(other)
  await button(other, 'Delete Screening').click()
  await expect(other.getByText('Screening deleted.')).toBeVisible()

  await add(page, 'Phone call')
  const refused = page.getByText(/^Someone else changed these stages/)
  await expect(refused).toBeVisible()
  await expectStages(page, ['Applied', 'Interview', 'Offer', 'Hired'])
  await expect(page.getByLabel('Name of the new stage')).toHaveValue(
    'Phone call',
  )
  await page.keyboard.press('Enter')
  const both = ['Applied', 'Interview', 'Offer', 'Phone call', 'Hired']
  await expectStages(page, both)

  // Undo is a change like any other.
  await undo(other)
  await expect(
    other.getByText(/^Someone else changed these stages/),
  ).toBeVisible()
  await expectStages(other, both)
  await expect(button(other, 'Undo')).toHaveCount(0)
  await expect(button(other, 'Add stage')).toBeFocused()

  await button(other, 'Move Interview down').click()
  await expect(other.getByText('Interview moved down.')).toBeVisible()
  await page.reload({ waitUntil: 'networkidle' })
  await button(page, 'Delete Offer').click()
  await expect(page.getByText('Offer deleted.')).toBeVisible()
  await undo(other)
  await expect(
    other.getByText(/^Someone else changed these stages/),
  ).toBeVisible()
  await expectStages(other, ['Applied', 'Interview', 'Phone call', 'Hired'])
  await expect(button(other, 'Undo')).toHaveCount(0)
  await expect(button(other, 'Rename Interview')).toBeFocused()
})

test('an admin can change the default stages, and a member cannot', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Owner', 'Who May')
  const helper = await addTeammate(page, browser, 'Helper')
  await openDefaults(page)
  const sent = page.waitForRequest((request) => request.method() === 'POST')
  await button(page, 'Delete Screening').click()
  await expect(page.getByText('Screening deleted.')).toBeVisible()

  // The owner's own request, sent by the member.
  const request = await sent
  const {
    cookie,
    'content-length': length,
    // Or the server refuses it for that already.
    'x-page-person': person,
    ...headers
  } = await request.allHeaders()
  const answer = await helper.request.post(request.url(), {
    headers: {
      ...Object.fromEntries(
        Object.entries(headers).filter(([name]) => !name.startsWith(':')),
      ),
      origin: new URL(request.url()).origin,
    },
    data: request.postDataBuffer()!,
  })
  expect(answer.status()).toBe(403)
  expect(await answer.text()).toContain('Only owners and admins can do this.')

  const changed = ['Applied', 'Interview', 'Offer', 'Hired']
  await createDraft(helper, 'Gardener', 'By a member')
  await helper.getByRole('link', { name: 'Stages', exact: true }).click()
  await expectStages(helper, changed)

  await page.goto('/settings/team')
  await page.getByRole('combobox', { name: 'Role of Helper' }).click()
  await page.getByRole('option', { name: 'Admin' }).click()
  await expect(page.getByText('Helper is now Admin')).toBeVisible()
  await openDefaults(helper)
  await button(helper, 'Delete Interview').click()
  await expect(helper.getByText('Interview deleted.')).toBeVisible()
  await expectStages(helper, ['Applied', 'Offer', 'Hired'])
})

test('a panel stays closed when its stage comes back', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Returning Names')
  await openDefaults(page)
  const panel = page.getByRole('form', { name: 'Scorecard of Interview' })
  const status = page.getByRole('main').getByRole('status')
  for (const [change, note] of [
    [() => rename(page, 'Interview', 'Talk'), 'Interview is now called Talk.'],
    [() => button(page, 'Delete Interview').click(), 'Interview deleted.'],
  ] as const) {
    await button(page, 'Scorecard of Interview').click()
    await expect(panel).toBeVisible()
    // It stays open when nothing came of it.
    await page.route('**/_serverFn/**', (route) =>
      route.request().method() === 'POST' ? route.abort() : route.continue(),
    )
    await change()
    await expect(status).toContainText('HirePug could not be reached')
    await expect(panel).toBeVisible()
    await page.unroute('**/_serverFn/**')
    if (note.includes('Talk')) await page.keyboard.press('Escape')
    await change()
    await expect(status).toContainText(note)
    await expect(panel).toHaveCount(0)
    await undo(page)
    await expectStages(page, five)
    await expect(status).toBeEmpty()
    await expect(panel).toHaveCount(0)
  }
})

test('a default stage says where to make a scorecard when there is none', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await signUpWithCompany(page, 'Owner', 'Bare Stages')
  const archive = (archived: boolean, name: string) =>
    queryDatabase(
      'open',
      `update scorecard set archived = $2 from organization
       where organization.id = organization_id and organization.name = $1
         and scorecard.name like $3`,
      ['Bare Stages', String(archived), name],
    )
  const line = page.getByText(
    'There are no scorecards to choose from. Add one with traits in Settings, Scorecards.',
  )
  const menu = page.getByLabel('Scorecard', { exact: true })
  await openDefaults(page)
  await button(page, 'Scorecard of Interview').click()
  await expect(menu.getByRole('option')).toHaveCount(4)
  await expect(line).toHaveCount(0)

  await archive(true, '%')
  await openDefaults(page)
  await button(page, 'Scorecard of Interview').click()
  await expect(line).toBeVisible()
  await expect(menu.getByRole('option')).toHaveText(['No scorecard'])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  )
  await line.getByRole('link', { name: 'Settings, Scorecards' }).click()
  await expect(page).toHaveURL(/settings\/scorecards$/)
  await expect(button(page, 'Add scorecard')).toBeVisible()

  await archive(false, 'Values%')
  await openDefaults(page)
  await button(page, 'Scorecard of Interview').click()
  await expect(menu.getByRole('option')).toHaveCount(2)
  await expect(line).toHaveCount(0)
})

/** Answers "Leave without saving?", and keeps what was asked. */
function answerQuestions(page: Page) {
  const answers = { leave: false, asked: [] as string[] }
  page.on('dialog', (dialog) => {
    answers.asked.push(dialog.message())
    return answers.leave ? dialog.accept() : dialog.dismiss()
  })
  return answers
}
const question = 'You have unsaved changes. Leave without saving?'

test('a default stage asks before a change drops a choice below it', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Asking Stages')
  const answers = answerQuestions(page)
  /** Presses, and sees how often that asks. */
  const asks = async (times: number, leave: boolean, press: () => unknown) => {
    answers.asked = []
    answers.leave = leave
    await press()
    expect(answers.asked).toEqual(Array<string>(times).fill(question))
  }
  const status = page.getByRole('main').getByRole('status')
  const nameField = page.getByLabel('Stage name')
  const enter = () => page.keyboard.press('Enter')
  const remove = (name: string) => button(page, `Delete ${name}`).click()

  for (const [label, item] of [
    ['Event template', 'Phone screen'],
    ['Scorecard', 'Values interview'],
  ] as const) {
    await test.step(label, async () => {
      const panel = (stage: string) =>
        page.getByRole('form', { name: `${label} of ${stage}`, exact: true })
      const menu = (stage: string) =>
        panel(stage).getByLabel(label, { exact: true })
      const choose = async (stage: string) => {
        await button(page, `${label} of ${stage}`).click()
        await menu(stage).selectOption(item)
      }
      const keeps = (stage: string) =>
        expect(menu(stage).locator('option:checked')).toHaveText(item)

      await openDefaults(page)
      await choose('Interview')
      await asks(1, false, () => remove('Interview'))
      await expect(button(page, 'Delete Interview')).toBeFocused()
      await expect(status).toBeEmpty()
      await expectStages(page, five)
      await keeps('Interview')

      // Another stage leaves the choice alone.
      await asks(0, false, () => rename(page, 'Screening', 'Call'))
      await expect(status).toContainText('Screening is now called Call.')
      await keeps('Interview')
      await asks(0, false, () => undo(page))
      await expectStages(page, five)
      await asks(0, false, () => remove('Screening'))
      await expect(status).toContainText('Screening deleted.')
      await keeps('Interview')
      await undo(page)
      await expectStages(page, five)
      await expect(status).toBeEmpty()

      // A new name asks once it is saved, and not when it is none.
      await asks(0, false, () => button(page, 'Rename Interview').click())
      await keeps('Interview')
      await asks(0, false, enter)
      await expect(nameField).toHaveCount(0)
      await asks(0, false, () => rename(page, 'Interview', 'Offer'))
      await expect(status).toContainText('There is already a stage')
      await nameField.fill('Talk')
      await asks(1, false, enter)
      await expect(nameField).toBeFocused()
      await expect(nameField).toHaveValue('Talk')
      await keeps('Interview')
      await asks(1, false, () => button(page, 'Save name').click())
      await expect(nameField).toHaveValue('Talk')
      await nameField.focus()
      await asks(1, true, enter)
      await expect(status).toContainText('Interview is now called Talk.')
      await expect(panel('Talk')).toHaveCount(0)

      // "Undo" would close a form below the new name. Opening one takes it away.
      await expect(button(page, 'Undo')).toBeVisible()
      await choose('Talk')
      await expect(button(page, 'Undo')).toHaveCount(0)

      // What the stage has, chosen again, is nothing to lose.
      await menu('Talk').selectOption(`No ${label.toLowerCase()}`)
      await asks(0, false, () => rename(page, 'Talk', 'Interview'))
      await expect(status).toContainText('Talk is now called Interview.')
      await expect(panel('Talk')).toHaveCount(0)

      await choose('Interview')
      await asks(1, true, () => remove('Interview'))
      await expect(status).toContainText('Interview deleted.')
      await expect(panel('Interview')).toHaveCount(0)
      await undo(page)
      await expectStages(page, five)
      await expect(status).toBeEmpty()

      // Nor is a choice that is saved.
      await choose('Interview')
      await button(page, `Save ${label.toLowerCase()}`).click()
      await expect(status).toContainText(`${label} of Interview saved.`)
      await button(page, `${label} of Interview`).click()
      await keeps('Interview')
      await asks(0, false, () => remove('Interview'))
      await expect(status).toContainText('Interview deleted.')
      await undo(page)
      await expectStages(page, five)
    })
  }
})

test('a stage of a job asks before deleting it drops what is not saved', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Asking Job Stages')
  const answers = answerQuestions(page)
  const board = await createBoard(page, 'Baker', { Interview: ['Ada Long'] })
  await page.goto(board.replace(/applicants$/, 'stages'), {
    waitUntil: 'networkidle',
  })
  // The forms have a status too. The note comes after the list.
  const status = page.getByRole('main').getByRole('status').last()
  const form = (name: string) => page.getByRole('form', { name, exact: true })
  const asked = async (times: number) => {
    expect(answers.asked).toEqual(Array<string>(times).fill(question))
    answers.asked = []
  }
  const template = form('Event template of Screening').getByLabel(
    'Event template',
    { exact: true },
  )
  const trait = form('Scorecard of Screening').getByLabel('Trait 1', {
    exact: true,
  })

  // Two forms, one question.
  await button(page, 'Event template of Screening').click()
  await template.selectOption('Phone screen')
  await button(page, 'Scorecard of Screening').click()
  await trait.fill('Speed')
  await button(page, 'Delete Screening').click()
  await asked(1)
  await expect(button(page, 'Delete Screening')).toBeFocused()

  // The forms stay with a new name here.
  await rename(page, 'Screening', 'Call')
  await expect(status).toContainText('Screening is now called Call.')
  await asked(0)
  const callTrait = form('Scorecard of Call').getByLabel('Trait 1', {
    exact: true,
  })
  await expect(callTrait).toHaveValue('Speed')
  await expect(
    form('Event template of Call').locator('option:checked'),
  ).toHaveText('Phone screen')

  // Someone is in this one, so it asks where they go first.
  const email = form('Automatic email of Interview')
  await button(page, 'Automatic email of Interview').click()
  await email.getByLabel('Subject').fill('Hello')
  await button(page, 'Delete Interview').click()
  const last = button(page, 'Move and delete')
  await expect(last).toBeVisible()
  await asked(0)
  await last.click()
  await asked(1)
  await expect(last).toBeFocused()
  await expect(email.getByLabel('Subject')).toHaveValue('Hello')
  answers.leave = true
  await last.click()
  await expect(status).toContainText(
    'Interview deleted. 1 applicant moved to Call.',
  )
  await asked(1)
  await expect(email).toHaveCount(0)
  await expect(callTrait).toHaveValue('Speed')
  await button(page, 'Delete Call').click()
  await last.click()
  await expect(status).toContainText('Call deleted.')
  await asked(1)
  await expectStages(page, ['Applied', 'Offer', 'Hired'])
})
