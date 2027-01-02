import type { Locator, Page, Request } from '@playwright/test'
import {
  addTeammate,
  createBoard,
  createDraft,
  expect,
  openStage,
  queryDatabase,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const button = (at: Page | Locator, name: string) =>
  at.getByRole('button', { name, exact: true })
const row = (page: Page, name: string) =>
  page
    .getByRole('main')
    .getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: `Rename ${name}` }) })
const trait = (at: Page | Locator, number: number) =>
  at.getByLabel(`Trait ${number}`, { exact: true })
const form = (page: Page, name: string) =>
  page.getByRole('form', { name, exact: true })
const undo = (page: Page) => button(page, 'Undo').click()
const rating = (at: Page | Locator, name: string) =>
  at.getByRole('group', { name, exact: true })
const star = (at: Locator, name: string) =>
  at.getByRole('radio', { name, exact: true })
const verdict = (page: Page, name: string) =>
  page.getByRole('radio', { name, exact: true })
const draftSaved = (page: Page) => page.getByText('Draft saved')
const skills = 'Job knowledge, Problem solving, Quality of work'
const question = 'You have unsaved changes. Leave without saving?'
const link = (page: Page, name: string) =>
  page.getByRole('link', { name, exact: true })
const heading = (page: Page, name: string) =>
  page.getByRole('heading', { name, exact: true, level: 1 })

/** Opens a page once React is ready. */
const open = (page: Page, path: string) =>
  page.goto(path, { waitUntil: 'networkidle' })

/** The same, with the drawer of the stage where the candidate is. */
async function openAt(page: Page, path: string) {
  await open(page, path)
  return openStage(page, 'Screening')
}

/** Gives a stage traits, as a teammate does meanwhile. */
const setTraits = (company: string, traits: string[], stage = 'Screening') =>
  queryDatabase(
    'open',
    `update stage set scorecard = string_to_array($2, '|')
     from organization where organization.id = organization_id
       and organization.name = $1 and stage.name = $3`,
    [company, traits.join('|'), stage],
  )

/** A candidate at Screening, whose reviews ask for these traits. */
async function openCandidate(page: Page, company: string, traits: string[]) {
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Cook', { Screening: ['Ann One'] })
  await setTraits(company, traits)
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  await openAt(page, page.url())
  return page.url()
}

/** Lets the page load its data again, as when someone comes back to the tab. */
async function comeBack(page: Page) {
  await page.clock.setFixedTime(
    (await page.evaluate(() => Date.now())) + 60_000,
  )
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
}

/** Answers the questions of the browser, and keeps them. */
function answerQuestions(page: Page) {
  const answers = { leave: false, asked: [] as string[] }
  page.on('dialog', (dialog) => {
    answers.asked.push(dialog.message())
    return answers.leave ? dialog.accept() : dialog.dismiss()
  })
  return answers
}

/** Holds back every save. The function it returns lets them work, or fail. */
async function holdSaves(page: Page) {
  const held = Promise.withResolvers<boolean>()
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    await ((await held.promise) ? route.continue() : route.abort())
  })
  return async (works: boolean) => {
    held.resolve(works)
    await page.unrouteAll({ behavior: 'wait' })
  }
}

/** Something has the focus, with an outline that can be seen. */
async function expectVisibleFocus(page: Page) {
  const { tag, outlined } = await page.evaluate(() => {
    const at = document.activeElement
    const box = at?.closest('label') ?? at
    return {
      tag: at?.tagName,
      outlined: box ? getComputedStyle(box).outlineStyle : 'none',
    }
  })
  expect(tag).not.toBe('BODY')
  expect(outlined).toBe('solid')
}

test('a scorecard gets its traits, and Undo brings them back', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Star Settings')
  await open(page, '/settings/scorecards')
  await expect(row(page, 'Skills interview')).toContainText(skills)
  await button(page, 'Add scorecard').click()
  await page.getByLabel('Name of the new scorecard').fill('Trial day')
  await page.keyboard.press('Enter')
  const editor = form(page, 'Traits of Trial day')
  await expect(trait(editor, 1)).toBeFocused()
  await expect(button(page, 'Undo')).toHaveCount(0)

  // Nothing yet, then something wrong. What was typed stays.
  await page.keyboard.press('Enter')
  await expect(editor.getByText('Add at least one trait.')).toBeVisible()
  await page.keyboard.type('Speed')
  await expect(editor.getByText('Add at least one trait.')).toHaveCount(0)
  await button(editor, 'Add trait').click()
  await expect(trait(editor, 2)).toBeFocused()
  await page.keyboard.type('speed')
  await page.keyboard.press('Enter')
  await expect(
    editor.getByText('This trait is already on the scorecard.'),
  ).toBeVisible()
  await expect(trait(editor, 2)).toBeFocused()
  await trait(editor, 2).fill('Care')
  await button(editor, 'Save traits').click()
  await expect(row(page, 'Trial day')).toContainText('Speed, Care')
  await expect(button(page, 'Edit traits of Trial day')).toBeFocused()
  await page.reload({ waitUntil: 'networkidle' })
  await expect(row(page, 'Trial day')).toContainText('Speed, Care')

  await button(page, 'Delete Trial day').click()
  await expect(page.getByText('Trial day deleted.')).toBeVisible()
  await expect(row(page, 'Trial day')).toHaveCount(0)
  await undo(page)
  await expect(row(page, 'Trial day')).toContainText('Speed, Care')
})

test('the traits editor moves the focus along, and stops at ten', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Ten Traits')
  await open(page, '/settings/scorecards')
  await button(page, 'Edit traits of Skills interview').click()
  const editor = form(page, 'Traits of Skills interview')
  await expect(trait(editor, 1)).toBeFocused()
  await button(editor, 'Move trait 1 down').click()
  await expect(trait(editor, 2)).toHaveValue('Job knowledge')
  await expect(button(editor, 'Move trait 2 down')).toBeFocused()
  // At the top there is only the way down, and never "Remove".
  await button(editor, 'Move trait 2 up').press('Enter')
  await expect(trait(editor, 1)).toHaveValue('Job knowledge')
  await expect(button(editor, 'Move trait 1 down')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(trait(editor, 2)).toHaveValue('Job knowledge')
  await expect(button(editor, 'Move trait 2 down')).toBeFocused()
  await button(editor, 'Remove trait 1').click()
  await expect(trait(editor, 1)).toHaveValue('Job knowledge')
  await expect(trait(editor, 1)).toBeFocused()
  await button(editor, 'Remove trait 2').click()
  await expect(trait(editor, 1)).toBeFocused()
  await button(editor, 'Remove trait 1').click()
  await expect(button(editor, 'Add trait')).toBeFocused()
  for (let number = 1; number <= 10; number++) {
    await button(editor, 'Add trait').click()
    await expect(trait(editor, number)).toBeFocused()
  }
  await expect(button(editor, 'Add trait')).toBeDisabled()
  await expect(
    editor.getByText('A scorecard has at most 10 traits.'),
  ).toBeVisible()
  page.once('dialog', (dialog) => dialog.accept())
  await page.keyboard.press('Escape')
  await expect(editor).toHaveCount(0)
  await expect(button(page, 'Edit traits of Skills interview')).toBeFocused()
  await expect(row(page, 'Skills interview')).toContainText(skills)
})

test('the focus follows a moved trait, and stays with who went on', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Quick Keys')
  await open(page, '/settings/scorecards')
  await button(page, 'Edit traits of Skills interview').click()
  const editor = form(page, 'Traits of Skills interview')
  await expect(trait(editor, 1)).toBeFocused()
  // From here on, whatever the page does a moment later waits for `runFor`.
  await page.clock.install()
  await page.clock.pauseAt(Date.now() + 60_000)

  await button(editor, 'Move trait 1 down').press('Enter')
  await expect(trait(editor, 2)).toHaveValue('Job knowledge')
  await button(editor, 'Move trait 2 up').focus()
  await page.clock.runFor(1000)
  await expect(button(editor, 'Move trait 2 up')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(trait(editor, 1)).toHaveValue('Job knowledge')

  // At the top and at the bottom, the other arrow gets it.
  await page.clock.runFor(1000)
  await expect(button(editor, 'Move trait 1 down')).toBeFocused()
  await page.keyboard.press('Enter')
  await page.clock.runFor(1000)
  await expect(button(editor, 'Move trait 2 down')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(trait(editor, 3)).toHaveValue('Job knowledge')
  await page.clock.runFor(1000)
  await expect(button(editor, 'Move trait 3 up')).toBeFocused()
})

test('traits that someone else changed are not replaced unasked', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Crossed Cards')
  await open(page, '/settings/scorecards')
  const other = await page.context().newPage()
  await open(other, '/settings/scorecards')
  const save = async (tab: Page, text: string) => {
    await button(tab, 'Edit traits of Skills interview').click()
    await trait(tab, 1).fill(text)
    await button(tab, 'Save traits').click()
  }
  await button(page, 'Edit traits of Skills interview').click()
  await trait(page, 1).fill('Mine')
  await save(other, 'Theirs')
  await expect(row(other, 'Skills interview')).toContainText('Theirs')
  await button(page, 'Save traits').click()
  await expect(
    page.getByText(
      'Someone else changed this scorecard. If you save again, yours replaces theirs.',
    ),
  ).toBeVisible()
  await expect(trait(page, 1)).toHaveValue('Mine')

  // Without a connection it stays open too, and says why.
  await page.route('**/_serverFn/**', (route) => route.abort())
  await button(page, 'Save traits').click()
  await expect(page.getByText(/HirePug could not be reached/)).toBeVisible()
  await expect(button(page, 'Save traits')).toBeFocused()
  await page.unroute('**/_serverFn/**')
  await button(page, 'Save traits').click()
  await expect(row(page, 'Skills interview')).toContainText('Mine, Problem')
})

test('a default stage gives new jobs its scorecard', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Default Cards')
  await open(page, '/settings/stages')
  const choose = async (name: string) => {
    await button(page, 'Scorecard of Interview').click()
    const menu = page.getByLabel('Scorecard', { exact: true })
    await expect(menu).toBeFocused()
    await menu.selectOption(name)
    await button(page, 'Save scorecard').click()
  }
  await choose('Skills interview')
  await expect(page.getByText('Scorecard of Interview saved.')).toBeVisible()
  await expect(row(page, 'Interview')).toContainText('Skills interview')
  await expect(button(page, 'Scorecard of Interview')).toBeFocused()
  await undo(page)
  await expect(row(page, 'Interview')).not.toContainText('Skills interview')
  await choose('Skills interview')
  await expect(row(page, 'Interview')).toContainText('Skills interview')

  // It moves and changes its name with the stage, while a panel is open.
  await button(page, 'Scorecard of Screening').click()
  await button(page, 'Move Interview up').click()
  await expect(page.getByText('Interview moved up.')).toBeVisible()
  await button(page, 'Rename Interview').click()
  await page.getByLabel('Stage name').fill('Talk')
  await page.keyboard.press('Enter')
  await expect(row(page, 'Talk')).toContainText('Skills interview')
  await expect(form(page, 'Scorecard of Screening')).toBeVisible()

  await createDraft(page, 'Cook', 'Work')
  await page.getByRole('link', { name: 'Stages', exact: true }).click()
  await expect(row(page, 'Talk')).toContainText(skills)

  // In use, so it can only be archived. The stage keeps it.
  await open(page, '/settings/scorecards')
  await expect(row(page, 'Skills interview')).toContainText('In use: 1')
  await expect(button(page, 'Delete Skills interview')).toHaveCount(0)
  await button(page, 'Archive Skills interview').click()
  await expect(page.getByText('Skills interview archived.')).toBeVisible()
  await open(page, '/settings/stages')
  await button(page, 'Scorecard of Talk').click()
  const menu = page.getByLabel('Scorecard', { exact: true })
  await expect(menu.getByRole('option')).toHaveText([
    'No scorecard',
    'Screening interview',
    'Values interview',
    'Skills interview (archived)',
  ])
  await menu.selectOption('No scorecard')
  await button(page, 'Save scorecard').click()
  await expect(page.getByText('Scorecard of Talk removed.')).toBeVisible()
  // Also when it is archived by now.
  await undo(page)
  await expect(row(page, 'Talk')).toContainText('Skills interview')
})

test('a scorecard that was archived meanwhile is refused', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Late Choices')
  await open(page, '/settings/stages')
  await button(page, 'Scorecard of Interview').click()
  const menu = page.getByLabel('Scorecard', { exact: true })
  await menu.selectOption('Values interview')
  await queryDatabase(
    'open',
    `update scorecard set archived = true from organization
     where organization.id = organization_id and organization.name = $1
       and scorecard.name = 'Values interview'`,
    ['Late Choices'],
  )
  await button(page, 'Save scorecard').click()
  await expect(
    page.getByText(
      '"Values interview" is no longer in the list. Choose another scorecard.',
    ),
  ).toBeVisible()
  await menu.selectOption('Skills interview')
  await button(page, 'Save scorecard').click()
  await expect(row(page, 'Interview')).toContainText('Skills interview')
})

test('a stage of a job starts from a scorecard, and goes its own way', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Own Cards')
  await createDraft(page, 'Baker', 'Work')
  await createDraft(page, 'Cook', 'Work')
  await page.getByRole('link', { name: 'Stages', exact: true }).click()
  await page.waitForLoadState('networkidle')
  await button(page, 'Scorecard of Interview').click()
  const panel = form(page, 'Scorecard of Interview')
  await expect(trait(panel, 1)).toBeFocused()
  await panel.getByLabel('Start from').selectOption('Skills interview')
  await expect(trait(panel, 3)).toHaveValue('Quality of work')
  await button(panel, 'Cancel').click()
  await expect(button(page, 'Scorecard of Interview')).toBeFocused()
  await expect(row(page, 'Interview')).not.toContainText('Job knowledge')

  await button(page, 'Scorecard of Interview').click()
  await expect(trait(panel, 1)).toHaveValue('')
  await panel.getByLabel('Start from').selectOption('Skills interview')
  await trait(panel, 1).fill('Knife skills')
  await button(panel, 'Remove trait 2').click()
  await button(panel, 'Add trait').click()
  await page.keyboard.type('Speed')
  // Other changes to the list leave it open.
  await button(page, 'Move Interview up').click()
  await expect(page.getByText('Interview moved up.')).toBeVisible()
  await expect(button(page, 'Move Interview down')).toBeFocused()
  await button(page, 'Rename Offer').click()
  await page.getByLabel('Stage name').fill('Deal')
  await page.keyboard.press('Enter')
  await expect(row(page, 'Deal')).toBeVisible()
  await expect(trait(panel, 3)).toHaveValue('Speed')
  await button(panel, 'Save scorecard').click()
  const traits = 'Knife skills, Quality of work, Speed'
  await expect(page.getByText('Scorecard of Interview saved.')).toBeVisible()
  await expect(row(page, 'Interview')).toContainText(traits)

  // Without any it goes away, until Undo. With a key: the button is now where "Save
  // scorecard" was, so a click this soon counts as the rest of a double click.
  await expect(button(page, 'Scorecard of Interview')).toBeFocused()
  await page.keyboard.press('Enter')
  for (let left = 3; left > 0; left--) {
    await button(panel, 'Remove trait 1').click()
  }
  await button(panel, 'Save scorecard').click()
  await expect(page.getByText('Scorecard of Interview removed.')).toBeVisible()
  await expect(row(page, 'Interview')).not.toContainText('Speed')
  await undo(page)
  await expect(row(page, 'Interview')).toContainText(traits)

  await page.goto('/settings/scorecards')
  await expect(row(page, 'Skills interview')).toContainText(skills)
  await page.goto('/dashboard/jobs?status=draft')
  await page.getByRole('link', { name: 'Baker' }).click()
  await page.getByRole('link', { name: 'Stages', exact: true }).click()
  await expect(button(page, 'Rename Interview')).toBeVisible()
  await expect(row(page, 'Interview')).not.toContainText('Speed')
})

test('traits can be typed when the scorecards do not load', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Lost Lists')
  await createDraft(page, 'Cook', 'Work')
  await page.getByRole('link', { name: 'Stages', exact: true }).click()
  await page.waitForLoadState('networkidle')
  await page.route('**/_serverFn/**', (route) => route.abort())
  await button(page, 'Scorecard of Interview').click()
  await expect(
    page.getByLabel('Start from').getByRole('option', { name: 'Loading…' }),
  ).toBeAttached()
  await expect(
    page.getByText('The scorecards could not be loaded.'),
  ).toBeVisible()
  await trait(page, 1).fill('Speed')
  await button(page, 'Try again').click()
  await expect(button(page, 'Try again')).toHaveAttribute(
    'aria-disabled',
    'false',
  )
  await expect(button(page, 'Try again')).toBeFocused()
  await page.unroute('**/_serverFn/**')
  await button(page, 'Try again').click()
  await expect(page.getByLabel('Start from')).toBeFocused()
  await expect(trait(page, 1)).toHaveValue('Speed')
  await button(page, 'Save scorecard').click()
  await expect(row(page, 'Interview')).toContainText('Speed')
})

test('a stage opens its scorecard again only after the save', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Slow Cards')
  await createDraft(page, 'Cook', 'Work')
  await link(page, 'Stages').click()
  await page.waitForLoadState('networkidle')
  const opener = button(page, 'Scorecard of Interview')
  const panel = form(page, 'Scorecard of Interview')
  // Another panel stays as it is.
  await button(page, 'Scorecard of Offer').click()
  const other = form(page, 'Scorecard of Offer')
  await trait(other, 1).fill('Salary')
  for (const [typed, works, kept] of [
    ['Speed', true, 'Speed'],
    ['Care', false, 'Speed'],
  ] as const) {
    await opener.click()
    await trait(panel, 1).fill(typed)
    const release = await holdSaves(page)
    await button(panel, 'Save scorecard').click()
    await button(panel, 'Cancel').click()
    await expect(panel).toHaveCount(0)
    await expect(opener).toBeDisabled()
    await release(works)
    await expect(
      page.getByText(
        works
          ? 'Scorecard of Interview saved.'
          : /HirePug could not be reached/,
      ),
    ).toBeVisible()
    await expect(opener).toBeFocused()
    await opener.click()
    await expect(trait(panel, 1)).toHaveValue(kept)
    await expect(trait(other, 1)).toHaveValue('Salary')
    await button(panel, 'Cancel').click()
  }
})

test('typed traits are not dropped for another edit unasked', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Asking Cards')
  await open(page, '/settings/scorecards')
  const answers = answerQuestions(page)
  const edit = button(page, 'Edit traits of Skills interview')
  const editor = form(page, 'Traits of Skills interview')
  const newName = page.getByLabel('Name of the new scorecard')
  for (const [opener, opened] of [
    [
      'Rename Values interview',
      page.getByLabel('New name for Values interview'),
    ],
    [
      'Edit traits of Values interview',
      form(page, 'Traits of Values interview'),
    ],
    ['Add scorecard', newName],
  ] as const) {
    await edit.click()
    await trait(editor, 1).fill('Speed')
    answers.asked = []
    answers.leave = false
    await button(page, opener).click()
    expect(answers.asked).toEqual([question])
    await expect(trait(editor, 1)).toHaveValue('Speed')
    await expect(opened).toHaveCount(0)
    answers.leave = true
    await button(page, opener).click()
    await expect(opened).toBeVisible()
    await expect(editor).toHaveCount(0)
    await page.keyboard.press('Escape')
  }

  // Nothing to lose, so nothing to ask.
  answers.asked = []
  await edit.click()
  await trait(editor, 1).fill('Speed')
  await trait(editor, 1).fill(' Job knowledge ')
  await button(editor, 'Move trait 1 down').click()
  await button(editor, 'Move trait 2 up').click()
  await button(editor, 'Add trait').click()
  await button(page, 'Add scorecard').click()
  await expect(newName).toBeVisible()
  for (const close of ['Cancel', 'Escape']) {
    await edit.click()
    await trait(editor, 1).fill('Speed')
    if (close === 'Cancel') await button(editor, 'Cancel').click()
    else await page.keyboard.press('Escape')
    // Escape has asked already.
    expect(answers.asked).toEqual(close === 'Cancel' ? [] : [question])
    await button(page, 'Add scorecard').click()
    await expect(newName).toBeVisible()
  }
  answers.asked = []
  await edit.click()
  await trait(editor, 1).fill('Speed')
  await button(editor, 'Save traits').click()
  await expect(row(page, 'Skills interview')).toContainText('Speed, Problem')
  await edit.click()
  await link(page, 'Jobs').click()
  await expect(heading(page, 'Jobs')).toBeVisible()
  expect(answers.asked).toEqual([])
})

test('leaving asks once about typed traits', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Leaving Cards')
  const answers = answerQuestions(page)
  await createDraft(page, 'Cook', 'Work')
  await link(page, 'Stages').click()
  await page.waitForLoadState('networkidle')
  const names = ['Interview', 'Offer']
  for (const name of names) {
    await button(page, `Scorecard of ${name}`).click()
    await trait(form(page, `Scorecard of ${name}`), 1).fill('Speed')
  }
  const stays = async () => {
    answers.asked = []
    answers.leave = false
    await link(page, 'Applicants').click()
    await expect.poll(() => answers.asked).toEqual([question])
    await expect(page).toHaveURL(/stages$/)
    for (const name of names) {
      await expect(trait(form(page, `Scorecard of ${name}`), 1)).toHaveValue(
        'Speed',
      )
    }
  }
  await stays()
  answers.asked = []
  await page.goBack()
  await expect.poll(() => answers.asked).toEqual([question])
  await expect(page).toHaveURL(/stages$/)
  await stays()
  answers.asked = []
  answers.leave = true
  await link(page, 'Applicants').click()
  await expect(page).toHaveURL(/applicants$/)
  expect(answers.asked).toEqual([question])

  await open(page, '/settings/scorecards')
  await button(page, 'Edit traits of Skills interview').click()
  await button(page, 'Remove trait 3').click()
  answers.asked = []
  answers.leave = false
  await link(page, 'Jobs').click()
  await expect.poll(() => answers.asked).toEqual([question])
  await expect(trait(page, 2)).toHaveValue('Problem solving')
  await expect(trait(page, 3)).toHaveCount(0)
  answers.leave = true
  await link(page, 'Jobs').click()
  await expect(heading(page, 'Jobs')).toBeVisible()
})

test('leaving while traits are saved asks nothing, and says when it fails', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Parting Cards')
  const answers = answerQuestions(page)
  // Another page that is open by then, and one that still loads.
  for (const isLoading of [false, true]) {
    await open(page, '/settings/scorecards')
    await button(page, 'Edit traits of Skills interview').click()
    await trait(page, 1).fill('Speed')
    const save = Promise.withResolvers<void>()
    const lists = Promise.withResolvers<void>()
    await page.route('**/_serverFn/**', async (route) => {
      if (route.request().method() === 'POST') {
        await save.promise
        return route.abort()
      }
      if (isLoading) await lists.promise
      await route.continue()
    })
    await button(page, 'Save traits').click()
    await link(page, 'Candidates').click()
    await expect(page).toHaveURL(/candidates$/)
    if (!isLoading) await expect(heading(page, 'Candidates')).toBeVisible()
    save.resolve()
    // The page asks for its data again before it says so.
    if (isLoading) {
      await page.waitForTimeout(500)
      lists.resolve()
    }
    await expect(
      page
        .locator('[data-sonner-toast]')
        .getByText(/^The traits of Skills interview were not saved\. ./),
    ).toBeVisible()
    await expect(heading(page, 'Candidates')).toBeVisible()
    await page.unrouteAll({ behavior: 'wait' })
  }
  expect(answers.asked).toEqual([])
})

test('a reload asks while traits are saved, also after "Cancel"', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Reloaded Cards')
  await open(page, '/settings/scorecards')
  const wouldAsk = () =>
    page.evaluate(
      () =>
        !window.dispatchEvent(new Event('beforeunload', { cancelable: true })),
    )
  await button(page, 'Edit traits of Skills interview').click()
  expect(await wouldAsk()).toBe(false)
  await trait(page, 1).fill('Speed')
  expect(await wouldAsk()).toBe(true)
  const release = await holdSaves(page)
  await button(page, 'Save traits').click()
  expect(await wouldAsk()).toBe(true)
  await button(page, 'Cancel').click()
  expect(await wouldAsk()).toBe(true)
  await release(true)
  await expect(
    page.getByText('Traits of Skills interview saved.'),
  ).toBeVisible()
  await expect.poll(wouldAsk).toBe(false)
})

test('a reload asks on another page too while a save goes on', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Distant Cards')
  await createDraft(page, 'Cook', 'Work')
  await link(page, 'Stages').click()
  await expect(button(page, 'Scorecard of Interview')).toBeVisible()
  const job = page.url()
  await open(page, '/settings/locations')
  await button(page, 'Add location').click()
  await page.getByLabel('Name of the new location').fill('Berlin')
  await page.keyboard.press('Enter')
  await expect(page.getByText('Berlin added.')).toBeVisible()
  const asked: string[] = []
  page.on('dialog', (dialog) => {
    asked.push(dialog.type())
    return dialog.dismiss()
  })
  const wouldAsk = () =>
    page.evaluate(
      () =>
        !window.dispatchEvent(new Event('beforeunload', { cancelable: true })),
    )
  for (const [path, opener, change, save] of [
    [
      '/settings/scorecards',
      'Edit traits of Skills interview',
      () => trait(page, 1).fill('Speed'),
      'Save traits',
    ],
    [
      '/settings/stages',
      'Scorecard of Interview',
      () =>
        page
          .getByLabel('Scorecard', { exact: true })
          .selectOption('Values interview'),
      'Save scorecard',
    ],
    [
      job,
      'Automatic email of Interview',
      async () => {
        await page.getByLabel('Subject').fill('Next step')
        await page.getByRole('textbox', { name: 'Message' }).fill('Hello')
      },
      'Save',
    ],
    [
      '/settings/locations',
      'Edit address of Berlin',
      () => page.getByLabel('City').fill('Berlin'),
      'Save address',
    ],
  ] as const) {
    for (const works of [false, true]) {
      await open(page, path)
      await button(page, opener).click()
      await change()
      const release = await holdSaves(page)
      await button(page, save).click()
      await link(page, 'Candidates').click()
      await expect(heading(page, 'Candidates')).toBeVisible()
      expect(asked).toEqual([])
      await page.evaluate(() => window.location.reload())
      await expect.poll(() => asked).toEqual(['beforeunload'])
      await expect(heading(page, 'Candidates')).toBeVisible()
      await release(works)
      await expect.poll(wouldAsk).toBe(false)
      const failed = page.getByText(/not saved\. HirePug could not be reached/)
      await expect(failed).toHaveCount(works ? 0 : 1)
      asked.length = 0
    }
  }
})

test('Escape closes a scorecard that is being saved', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Escaped Cards')
  await createDraft(page, 'Cook', 'Work')
  await link(page, 'Stages').click()
  await expect(button(page, 'Scorecard of Interview')).toBeVisible()
  const job = page.url()
  for (const [path, opener, name, change, save] of [
    [
      '/settings/scorecards',
      'Edit traits of Skills interview',
      'Traits of Skills interview',
      (text: string) => trait(page, 1).fill(text),
      'Save traits',
    ],
    [
      '/settings/stages',
      'Scorecard of Interview',
      'Scorecard of Interview',
      (text: string) =>
        page
          .getByLabel('Scorecard', { exact: true })
          .selectOption(text === 'Later' ? '' : 'Values interview'),
      'Save scorecard',
    ],
    [
      job,
      'Scorecard of Interview',
      'Scorecard of Interview',
      (text: string) => trait(page, 1).fill(text),
      'Save scorecard',
    ],
  ] as const) {
    await open(page, path)
    const panel = form(page, name)
    for (const press of ['click', 'Enter', 'Space'] as const) {
      const works = press === 'Space'
      await button(page, opener).click()
      await change(press)
      const release = await holdSaves(page)
      if (press === 'click') await button(panel, save).click()
      else await button(panel, save).press(press)
      // The browser takes the focus away from it a moment after it is off.
      await expect(button(panel, save)).toBeDisabled()
      await expect(button(panel, save)).not.toBeFocused()
      await page.keyboard.press('Escape')
      await expect(panel).toHaveCount(0)
      await release(works)
      await expect(
        page
          .locator('[data-table-note], main [role=status]')
          .filter({
            hasText: works ? /saved\./ : /could not be reached/,
          })
          .first(),
      ).toBeVisible()
      await expect(button(page, opener)).toBeFocused()
    }

    // Not from another control.
    await button(page, opener).click()
    await change('Later')
    const release = await holdSaves(page)
    await button(panel, save).press('Enter')
    await expect(button(panel, save)).toBeDisabled()
    await link(page, 'Candidates').focus()
    await page.keyboard.press('Escape')
    await expect(panel).toBeVisible()
    await release(false)
    await expect(panel.getByRole('alert')).toHaveText(/could not be reached/)
    await expect(link(page, 'Candidates')).toBeFocused()
  }
})

test('the focus is back on the button after a save that fails', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Focused Cards')
  await open(page, '/settings/scorecards')
  await button(page, 'Edit traits of Skills interview').click()
  await trait(page, 1).fill('Speed')
  const release = await holdSaves(page)
  const save = button(page, 'Save traits')
  await save.press('Enter')
  await expect(save).toBeDisabled()
  await release(false)
  await expect(save).toBeFocused()
  await expect(
    form(page, 'Traits of Skills interview').getByRole('alert'),
  ).toBeInViewport()
})

test('Undo works while traits are typed, except for the new scorecard', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Undone Cards')
  await open(page, '/settings/scorecards')
  const names = page.getByRole('main').locator('ol > [data-item]')
  const order = (...all: string[]) =>
    expect(names).toContainText(all.map((name) => new RegExp(name)))
  const three = ['Screening', 'Skills', 'Values']
  await order(...three)
  await button(page, 'Edit traits of Skills interview').click()
  const editor = form(page, 'Traits of Skills interview')
  await trait(editor, 1).fill('Speed')
  await button(page, 'Move Values interview up').click()
  await expect(page.getByText(/^Values interview moved/)).toBeVisible()
  await undo(page)
  await expect(page.getByText(/^Values interview moved/)).toHaveCount(0)
  await expect(button(page, 'Rename Values interview')).toBeFocused()
  await expect(trait(editor, 1)).toHaveValue('Speed')

  await button(page, 'Move Skills interview up').click()
  await expect(page.getByText(/^Skills interview moved/)).toBeVisible()
  await undo(page)
  await expect(page.getByText(/^Skills interview moved/)).toHaveCount(0)
  await expect(button(page, 'Move Skills interview up')).toBeFocused()
  await expect(trait(editor, 1)).toHaveValue('Speed')
  await button(editor, 'Cancel').click()
  await order(...three)

  await button(page, 'Add scorecard').click()
  await page.getByLabel('Name of the new scorecard').fill('Trial day')
  await page.keyboard.press('Enter')
  await expect(trait(page, 1)).toBeFocused()
  await expect(page.getByText('Trial day added.')).toBeVisible()
  await expect(button(page, 'Undo')).toHaveCount(0)
  await button(page, 'Archive Values interview').click()
  await expect(page.getByText('Values interview archived.')).toBeVisible()
  await undo(page)
  await order(...three, 'Trial day')
})

test('the arrows of a scorecard stand beside its name, above the form', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Level Cards')
  await open(page, '/settings/scorecards')
  await button(page, 'Edit traits of Skills interview').click()
  const editor = form(page, 'Traits of Skills interview')
  const up = (await button(page, 'Move Skills interview up').boundingBox())!
  const name = (await page
    .getByRole('main')
    .getByText('Skills interview', { exact: true })
    .boundingBox())!
  const field = (await trait(editor, 1).boundingBox())!
  expect(
    Math.abs(up.y + up.height / 2 - (name.y + name.height / 2)),
  ).toBeLessThanOrEqual(8)
  expect(up.y + up.height).toBeLessThanOrEqual(field.y)
})

test('a late focus after "Remove trait" and "Try again" pulls nobody back', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Late Focus')
  await createDraft(page, 'Cook', 'Work')
  await setTraits('Late Focus', ['Speed', 'Care', 'Taste'], 'Interview')
  await link(page, 'Stages').click()
  await page.waitForLoadState('networkidle')
  await page.route('**/_serverFn/**', (route) => route.abort())
  await button(page, 'Scorecard of Interview').click()
  await expect(button(page, 'Try again')).toBeVisible()
  await page.unroute('**/_serverFn/**')
  // From here on, whatever the page does a moment later waits for `runFor`.
  await page.clock.install()
  await page.clock.pauseAt(Date.now() + 60_000)

  await button(page, 'Remove trait 1').press('Enter')
  await expect(trait(page, 1)).toHaveValue('Care')
  await button(page, 'Move trait 1 down').focus()
  await page.clock.runFor(1000)
  await expect(button(page, 'Move trait 1 down')).toBeFocused()

  // Only the list has the names of the scorecards.
  const answer = page.waitForResponse(
    async (response) =>
      response.url().includes('/_serverFn/') &&
      (await response.text()).includes('Values interview'),
  )
  await button(page, 'Try again').press('Enter')
  await answer
  // The page has the answer by then, and waits for its clock.
  await page.waitForTimeout(500)
  await button(page, 'Add trait').focus()
  await page.clock.runFor(1000)
  await expect(page.getByLabel('Start from')).toBeVisible()
  await expect(button(page, 'Add trait')).toBeFocused()
})

test('stars and a note are part of the draft and of the review', async ({
  page,
}) => {
  await openCandidate(page, 'Bright Stars', ['Speed', 'Care'])
  const care = rating(page, 'Care')
  await star(care, '4 stars').check()
  await expect(care.getByText('4 of 5')).toBeVisible()
  await button(care, 'Add note about Care').click()
  const note = care.getByLabel('Note about Care')
  await expect(note).toBeFocused()
  await note.fill('x'.repeat(501))
  await button(page, 'Submit review').click()
  await expect(page.getByText('Choose a verdict.')).toBeVisible()
  await expect(care.getByText('Use at most 500 characters.')).toBeVisible()
  await expect(note).toBeFocused()
  await note.fill('Very tidy')
  await expect(draftSaved(page)).toBeVisible()
  await openAt(page, page.url())
  await expect(star(care, '4 stars')).toBeChecked()
  await expect(note).toHaveValue('Very tidy')

  await verdict(page, 'Yes').check()
  await button(page, 'Submit review').click()
  await expect(page.getByText('Olga Owner: Yes')).toBeVisible()
  // Of the review, and on average.
  await expect(page.getByText('4 of 5')).toHaveText(['4 of 5', '4 of 5'])
  await expect(page.getByText('Very tidy')).toBeVisible()
  await expect(page.getByText('Takeaways', { exact: true })).toHaveCount(0)
  // One without stars and a note is left out.
  await expect(page.getByText('Speed', { exact: true })).toHaveCount(0)

  await button(page, 'Edit').click()
  await expect(star(rating(page, 'Speed'), '1 star')).toBeFocused()
  await button(page, 'Save changes').click()
  await expect(page.getByText('Review saved')).toBeVisible()
  await expect(page.getByText('Edited', { exact: true })).toHaveCount(0)
  await button(page, 'Edit').click()
  await star(care, '2 stars').check()
  await page.getByLabel('Takeaways (optional)').fill('Would hire')
  await button(page, 'Save changes').click()
  await expect(page.getByText('2 of 5')).toHaveCount(2)
  await expect(page.getByText('Edited', { exact: true })).toBeVisible()
  await expect(page.getByText('Would hire')).toBeVisible()
  await expect(page.getByText('Takeaways', { exact: true })).toBeVisible()
})

test('a review works with only the keyboard', async ({ page }) => {
  await openCandidate(page, 'Star Keys', ['Speed', 'Care'])
  const speed = rating(page, 'Speed')
  await star(speed, '1 star').focus()
  await page.keyboard.press('Space')
  await expect(speed.getByText('1 of 5')).toBeVisible()
  const top = (await verdict(page, 'Yes').boundingBox())!.y
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect(star(speed, '3 stars')).toBeFocused()
  await expect(speed.getByText('3 of 5')).toBeVisible()
  await expectVisibleFocus(page)
  await page.keyboard.press('Tab')
  await expect(button(speed, 'Clear Speed')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(speed.getByRole('radio', { checked: true })).toHaveCount(0)
  await expect(button(speed, 'Clear Speed')).toHaveCount(0)
  await expect(star(speed, '1 star')).toBeFocused()
  await expectVisibleFocus(page)
  expect((await verdict(page, 'Yes').boundingBox())!.y).toBe(top)
  await page.keyboard.press('Space')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect(button(speed, 'Add note about Speed')).toBeFocused()
  await expectVisibleFocus(page)
  await page.keyboard.press('Enter')
  await expect(speed.getByLabel('Note about Speed')).toBeFocused()
  await expectVisibleFocus(page)
  await page.keyboard.type('Slow')
  // The stars of Care are one stop, and so is its note.
  for (const next of [
    star(rating(page, 'Care'), '1 star'),
    button(page, 'Add note about Care'),
    verdict(page, 'Strong no'),
  ]) {
    await page.keyboard.press('Tab')
    await expect(next).toBeFocused()
    await expectVisibleFocus(page)
  }
  await page.keyboard.press('Space')
  await expect(verdict(page, 'Strong no')).toBeChecked()
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('Takeaways (optional)')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(button(page, 'Submit review')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Olga Owner: Strong no')).toBeVisible()
  await expect(page.getByText('1 of 5')).toHaveCount(2)
  await expect(button(page, 'Edit')).toBeFocused()
})

test('a stage without a scorecard only asks for a verdict and takeaways', async ({
  page,
}) => {
  await openCandidate(page, 'Plain Reviews', [])
  const section = page.locator('[data-stage-drawer] form')
  await expect(section.getByRole('radio')).toHaveCount(4)
  await expect(section.getByRole('textbox')).toHaveCount(1)
  await expect(section.getByRole('button')).toHaveText(['Submit review'])
})

test('a trait that leaves the scorecard stays with its stars', async ({
  page,
}) => {
  await openCandidate(page, 'Leaving Traits', ['Speed', 'Care', 'Taste'])
  await star(rating(page, 'Speed'), '5 stars').check()
  await expect(draftSaved(page)).toBeVisible()
  await button(page, 'Add note about Speed').click()
  await page.keyboard.type('Not saved')
  await page.keyboard.press('ArrowLeft')
  await setTraits('Leaving Traits', ['Taste', 'Care', 'Style'])
  await comeBack(page)
  const speed = rating(page, 'Speed')
  await expect(rating(page, 'Style')).toBeVisible()
  await expect(speed.getByText('Not on this scorecard')).toBeVisible()
  await expect(speed.getByLabel('Note about Speed')).toBeFocused()
  await page.keyboard.type('!')
  await expect(speed.getByLabel('Note about Speed')).toHaveValue('Not save!d')
  await star(rating(page, 'Style'), '2 stars').check()
  await verdict(page, 'Yes').check()
  await button(page, 'Submit review').click()
  await expect(page.getByText('Olga Owner: Yes')).toBeVisible()
  await expect(page.getByText('5 of 5')).toHaveCount(2)
  await expect(page.getByText('Not save!d')).toBeVisible()
  await expect(page.getByText('2 of 5')).toHaveCount(2)
  // Saving it again keeps it.
  await button(page, 'Edit').click()
  await star(rating(page, 'Taste'), '1 star').check()
  await button(page, 'Save changes').click()
  await expect(page.getByText('1 of 5')).toHaveCount(2)
  await expect(page.getByText('5 of 5')).toHaveCount(2)
})

test('the focus stays on a trait that leaves without any stars', async ({
  page,
}) => {
  await openCandidate(page, 'Empty Traits', ['Speed', 'Care'])
  await star(rating(page, 'Speed'), '1 star').focus()
  await setTraits('Empty Traits', ['Care'])
  await comeBack(page)
  await expect(page.getByText('Not on this scorecard')).toBeVisible()
  await expect(star(rating(page, 'Speed'), '1 star')).toBeFocused()
})

test('stars stay when the review is submitted in another tab', async ({
  page,
}) => {
  const address = await openCandidate(page, 'Star Tabs', ['Speed', 'Care'])
  // No connection at all, so not only the save fails.
  await page.route('**/*', (route) => route.abort())
  await star(rating(page, 'Speed'), '5 stars').check()
  await expect(page.getByText(/^Draft not saved\./)).toBeVisible()
  const other = await page.context().newPage()
  await openAt(other, address)
  await star(rating(other, 'Speed'), '1 star').check()
  await button(other, 'Add note about Care').click()
  await other.keyboard.type('From the other tab')
  await verdict(other, 'No').check()
  await button(other, 'Submit review').click()
  await expect(other.getByText('Olga Owner: No')).toBeVisible()

  await page.unroute('**/*')
  await comeBack(page)
  await expect(
    page.getByText(
      'You submitted this review in another tab. Your changes here are not saved yet.',
    ),
  ).toBeVisible()
  await expect(star(rating(page, 'Speed'), '5 stars')).toBeChecked()
  // Each part that nobody changed here follows the other tab.
  await expect(page.getByLabel('Note about Care')).toHaveValue(
    'From the other tab',
  )
  await expect(verdict(page, 'No')).toBeChecked()
  await button(page, 'Save changes').click()
  await expect(page.getByText('5 of 5')).toHaveCount(2)
  await expect(page.getByText('From the other tab')).toBeVisible()
})

test('stars on their own ask before leaving, and survive a deleted stage', async ({
  page,
}) => {
  await openCandidate(page, 'Kept Stars', ['Speed'])
  const asked: string[] = []
  page.on('dialog', (dialog) => {
    asked.push(dialog.message())
    return dialog.dismiss()
  })
  await page.route('**/_serverFn/**', (route) => route.abort())
  await star(rating(page, 'Speed'), '4 stars').check()
  await expect(page.getByText(/^Draft not saved\./)).toBeVisible()
  await button(page, 'Close').click()
  await expect
    .poll(() => asked)
    .toEqual(['You have unsaved changes. Leave without saving?'])
  await page.unroute('**/_serverFn/**')
  for (const query of [
    `update application set stage_id = other.id from stage, stage other,
       organization where application.stage_id = stage.id
       and organization.id = stage.organization_id and organization.name = $1
       and stage.name = 'Screening' and other.job_id = stage.job_id
       and other.name = 'Offer'`,
    `delete from stage using organization where stage.name = 'Screening'
       and organization.id = organization_id and organization.name = $1`,
  ]) {
    await queryDatabase('open', query, ['Kept Stars'])
  }
  await button(page, 'Submit review').click()
  await verdict(page, 'Yes').check()
  await button(page, 'Submit review').click()
  const lost = page.getByRole('dialog', { name: 'Screening (deleted stage)' })
  await expect(lost).toBeVisible()
  await expect(star(rating(lost, 'Speed'), '4 stars')).toBeChecked()
  await expect(lost.getByText('4 of 5')).toBeVisible()
})

test('nobody sees the stars of others before they submit', async ({
  page,
  browser,
}) => {
  const address = await openCandidate(page, 'Hidden Stars', ['Speed', 'Care'])
  const mate = await addTeammate(page, browser, 'Mia Mate')
  await shareJobs('Hidden Stars')
  await openAt(page, address)
  await star(rating(page, 'Speed'), '5 stars').check()
  await button(page, 'Add note about Care').click()
  await page.keyboard.type('Secret remark')
  await verdict(page, 'Yes').check()
  await button(page, 'Submit review').click()
  await expect(page.getByText('5 of 5')).toHaveCount(2)

  await openAt(mate, address)
  // In the drawer and on the page.
  await expect(mate.getByText(/1 review is hidden/)).toHaveCount(2)
  expect(await (await mate.request.get(address)).text()).not.toContain(
    'Secret remark',
  )
  await expect(mate.getByText(/5 of 5|Secret remark/)).toHaveCount(0)
  await verdict(mate, 'No').check()
  await button(mate, 'Submit review').click()
  await expect(mate.getByText('5 of 5')).toHaveCount(2)
  await expect(mate.getByText('Secret remark')).toBeVisible()
})

test('long traits and notes fit a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  const long = 'w'.repeat(60)
  const ten = [long, ...Array.from({ length: 9 }, (_, n) => `Trait no. ${n}`)]
  const address = await openCandidate(page, 'Wide Words', ten)
  const fits = async () =>
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(375)
  const first = rating(page, long)
  await star(first, '5 stars').check()
  await button(first, `Add note about ${long}`).click()
  await page.keyboard.type('n'.repeat(200))
  await fits()
  const boxes = await first
    .locator('label:has([type=radio])')
    .evaluateAll((labels) =>
      labels.map((label) => {
        const { top, width, height } = label.getBoundingClientRect()
        return { top, width, height }
      }),
    )
  expect(boxes).toHaveLength(5)
  for (const { top, width, height } of boxes) {
    expect(top).toBe(boxes[0]!.top)
    expect(width).toBeGreaterThanOrEqual(24)
    expect(height).toBeGreaterThanOrEqual(24)
  }
  await verdict(page, 'Yes').check()
  await button(page, 'Submit review').click()
  await expect(page.getByText('5 of 5')).toHaveCount(2)
  await fits()

  await page.goto(address)
  await page.getByRole('link', { name: 'Cook' }).first().click()
  await page.getByRole('link', { name: 'Stages', exact: true }).click()
  await page.waitForLoadState('networkidle')
  await button(page, 'Scorecard of Screening').click()
  await expect(trait(page, 10)).toBeVisible()
  await fits()
  await trait(page, 2).fill('Changed')
  await button(page, 'Save scorecard').click()
  await expect(page.getByText('Scorecard of Screening saved.')).toBeVisible()
  await fits()

  await open(page, '/settings/scorecards')
  await button(page, 'Edit traits of Skills interview').click()
  await trait(page, 1).fill(long)
  await button(page, 'Save traits').click()
  await expect(row(page, 'Skills interview')).toContainText(long)
  await fits()
  await button(page, 'Rename Skills interview').click()
  await page.getByLabel('New name for Skills interview').fill(long)
  await page.keyboard.press('Enter')
  await expect(button(page, `Rename ${long}`)).toBeVisible()
  await fits()

  await open(page, '/settings/stages')
  await button(page, 'Scorecard of Interview').click()
  await page.getByLabel('Scorecard', { exact: true }).selectOption(long)
  await fits()
  await button(page, 'Save scorecard').click()
  await expect(row(page, 'Interview')).toContainText(long)
  await fits()
})

test('a member can change no scorecard in the settings', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Locked Cards')
  const member = await addTeammate(page, browser, 'Mia Mate')
  await open(page, '/settings/scorecards')
  const sent: Request[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/_serverFn/')) {
      sent.push(request)
    }
  })
  const note = page.getByRole('main').getByRole('status').last()
  await button(page, 'Add scorecard').click()
  await page.getByLabel('Name of the new scorecard').fill('Trial day')
  await page.keyboard.press('Enter')
  await trait(page, 1).fill('Speed')
  await page.keyboard.press('Enter')
  await expect(note).toContainText('Traits of Trial day saved.')
  await button(page, 'Rename Trial day').click()
  await page.getByLabel('New name for Trial day').fill('Trial')
  await page.keyboard.press('Enter')
  await expect(note).toContainText('Trial day is now called Trial.')
  await button(page, 'Move Trial up').click()
  await expect(note).toContainText('Trial moved')
  await button(page, 'Archive Trial').click()
  await expect(note).toContainText('Trial archived.')
  await button(page, 'Delete Trial').click()
  await expect(note).toContainText('Trial deleted.')

  // The owner's own requests, sent by the member.
  expect(new Set(sent.map((request) => request.url())).size).toBe(6)
  for (const request of sent) {
    const {
      cookie,
      'content-length': length,
      // Or the server refuses it for that already.
      'x-page-person': person,
      ...headers
    } = await request.allHeaders()
    const answer = await member.request.post(request.url(), {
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
  }
})
