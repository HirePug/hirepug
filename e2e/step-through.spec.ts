import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import {
  addCandidate,
  closeStage,
  createBoard,
  createDraft,
  expect,
  holdSending,
  openStage,
  openTab,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const next = (page: Page) =>
  page.getByRole('button', { name: 'Next candidate' })
const previous = (page: Page) =>
  page.getByRole('button', { name: 'Previous candidate' })
const stepper = (page: Page) =>
  page.getByRole('group', { name: 'Step through candidates' })

/** On this person's page, at this place in the list. */
async function expectPerson(page: Page, name: string, position: string) {
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible()
  await expect(stepper(page)).toHaveText(position)
}

const four = {
  Applied: ['Ann One', 'Ben Two'],
  // Nobody is in Screening.
  Interview: ['Cas Three', 'Dee Four'],
}

test('steps through the board, column by column', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Step Works')
  const board = await createBoard(page, 'Plumber', four)

  await page.getByRole('link', { name: 'Ben Two' }).click()
  await expectPerson(page, 'Ben Two', '2 of 4')
  await next(page).click()
  await next(page).click()
  await expectPerson(page, 'Dee Four', '4 of 4')
  await expect(page).toHaveTitle(/^Dee Four, Plumber/)
  // The end. The focus goes to the arrow that still works.
  await expect(next(page)).toBeDisabled()
  await expect(previous(page)).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expectPerson(page, 'Dee Four', '4 of 4')

  // Without a mouse, and with the focus staying on the arrow.
  await page.keyboard.press('Enter')
  await expectPerson(page, 'Cas Three', '3 of 4')
  await expect(previous(page)).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expectPerson(page, 'Ben Two', '2 of 4')
  await expect(previous(page)).toBeFocused()

  await page.goBack()
  await expectPerson(page, 'Cas Three', '3 of 4')
  await page.reload()
  await expectPerson(page, 'Cas Three', '3 of 4')

  // The list stays as it was, whatever happens to the person.
  await page.getByLabel('Stage', { exact: true }).click()
  await page.getByRole('option', { name: 'Applied' }).click()
  await expect(page.getByText('Moved to Applied')).toBeVisible()
  await expectPerson(page, 'Cas Three', '3 of 4')
  await page.getByRole('button', { name: 'Reject…' }).click()
  // The keys belong to the dialog.
  await page.getByRole('dialog').getByRole('heading').click()
  await page.keyboard.press('ArrowRight')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Reject', exact: true })
    .click()
  await expect(page.getByRole('button', { name: 'Re-qualify' })).toBeVisible()
  await expectPerson(page, 'Cas Three', '3 of 4')
  await next(page).click()
  await expectPerson(page, 'Dee Four', '4 of 4')

  // Opening someone again starts a new list, in the board's order.
  await page.goto(board)
  await page.getByLabel('Order').selectOption('Newest first')
  await page.getByRole('link', { name: 'Ben Two' }).click()
  await expectPerson(page, 'Ben Two', '1 of 3')
  await expect(previous(page)).toBeDisabled()
  await page.keyboard.press('ArrowRight')
  await expectPerson(page, 'Ann One', '2 of 3')

  // A copied link has no list.
  const copy = await page.context().newPage()
  await copy.goto(page.url())
  await expect(copy.getByRole('button', { name: 'Reject…' })).toBeEnabled()
  await expect(copy.getByRole('tab', { name: 'Notes' })).toBeVisible()
  await expect(stepper(copy)).toHaveCount(0)
  await copy.keyboard.press('ArrowRight')
  await expect(copy.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  await copy.goto('/dashboard/candidates')
  await copy.getByRole('link', { name: 'Ben Two' }).click()
  await copy.getByRole('link', { name: 'Plumber' }).click()
  await expect(copy.getByRole('button', { name: 'Reject…' })).toBeVisible()
  await expect(stepper(copy)).toHaveCount(0)
})

test('reaches people behind Show more, and follows the table', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Many People')
  const name = (n: number) => `Person ${String(n).padStart(2, '0')}`
  const board = await createBoard(page, 'Cook', {
    Applied: Array.from({ length: 52 }, (_, index) => name(index + 1)),
    Offer: ['Zoe Offer'],
  })
  await page.getByRole('link', { name: name(50) }).click()
  await expectPerson(page, name(50), '50 of 53')
  await next(page).click()
  await expectPerson(page, name(51), '51 of 53')
  await next(page).click()
  await next(page).click()
  await expectPerson(page, 'Zoe Offer', '53 of 53')

  // The table shows the newest first, 50 on a page.
  await page.goto(`${board}?view=table`)
  await page.getByRole('link', { name: 'Applied 52' }).click()
  await expect(page.getByRole('row', { name: 'Zoe Offer' })).toHaveCount(0)
  const applied = page.url()
  await page.getByRole('link', { name: name(3) }).click()
  await expectPerson(page, name(3), '50 of 52')
  await next(page).click()
  await expectPerson(page, name(2), '51 of 52')
  await page.goto(`${applied}&page=2`)
  await page.getByRole('link', { name: name(2) }).click()
  await expectPerson(page, name(2), '51 of 52')

  await page.goto(`${board}?view=table&q=Person+1`)
  await page.getByRole('link', { name: name(19) }).click()
  await expectPerson(page, name(19), '1 of 10')
  await next(page).click()
  await expectPerson(page, name(18), '2 of 10')

  await page.goto(`${board}?view=table&q=zoe`)
  await page.getByRole('link', { name: 'Zoe Offer' }).click()
  await expectPerson(page, 'Zoe Offer', '1 of 1')
  await expect(previous(page)).toBeDisabled()
  await expect(next(page)).toBeDisabled()
})

test('keeps unsaved text, and leaves the arrow keys to forms', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Careful Co')
  await createBoard(page, 'Baker', four)
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expectPerson(page, 'Ann One', '1 of 4')

  let asked = 0
  let leave = false
  page.on('dialog', (dialog) => {
    asked++
    return leave ? dialog.accept() : dialog.dismiss()
  })
  const heading = page.getByRole('heading', { level: 1 })
  const note = page.getByLabel('Add a note')

  await openTab(page, 'Notes')
  await note.fill('Good questions')
  await page.keyboard.press('ArrowRight')
  await page.getByLabel('Stage', { exact: true }).focus()
  await page.keyboard.press('ArrowRight')
  await heading.click()
  for (const key of ['Shift', 'Control', 'Alt', 'Meta']) {
    // Alt and Meta with an arrow are the browser's own Back and Forward.
    await heading.dispatchEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      [`${key === 'Control' ? 'ctrl' : key.toLowerCase()}Key`]: true,
    })
  }
  await page.getByRole('button', { name: 'Mention' }).click()
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  expect(asked).toBe(0)

  // Staying keeps the text, also behind another tab.
  await openTab(page, 'Activity')
  await next(page).click()
  expect(asked).toBe(1)
  await heading.click()
  await page.keyboard.press('ArrowRight')
  expect(asked).toBe(2)
  await expectPerson(page, 'Ann One', '1 of 4')
  await expect(note).toBeHidden()
  await openTab(page, 'Notes')
  await expect(note).toHaveValue('Good questions')

  // Nothing is asked after saving.
  await page.getByRole('button', { name: 'Add note' }).click()
  await expect(note).toHaveValue('')
  // A draft that is still being saved.
  const saving = await holdSending(page)
  await openStage(page, 'Applied')
  await page.getByLabel('Yes', { exact: true }).check()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByLabel('Strong yes')).toBeChecked()
  await page.evaluate(() => window.history.back())
  saving.release()
  await expect(page.locator('[data-stage-drawer]')).toHaveCount(0)
  expect(asked).toBe(2)
  await openStage(page, 'Applied')
  await page.getByLabel('Takeaways').fill('Knows bread ')
  await page.getByRole('button', { name: 'Submit review' }).click()
  await expect(page.getByText('Olga Owner: Strong yes')).toBeVisible()
  // The arrow keys stay in the drawer.
  await page.keyboard.press('ArrowRight')
  await closeStage(page)
  await expectPerson(page, 'Ann One', '1 of 4')
  await next(page).click()
  await expectPerson(page, 'Ben Two', '2 of 4')
  expect(asked).toBe(2)
  await previous(page).click()
  await expectPerson(page, 'Ann One', '1 of 4')

  // A note being edited. Leaving empties the forms.
  await openTab(page, 'Notes')
  await page.getByRole('button', { name: 'Edit note' }).click()
  const edit = page.getByRole('textbox', { name: 'Edit note' })
  // Only its switch differs from what is saved.
  const toggle = page.getByRole('switch', { name: 'Private note' }).last()
  await toggle.click()
  await next(page).click()
  expect(asked).toBe(3)
  await expect(toggle).toBeChecked()
  await toggle.click()
  await edit.fill('Changed')
  await openTab(page, 'Activity')
  await openTab(page, 'Notes')
  await expect(edit).toHaveValue('Changed')
  await openTab(page, 'Activity')
  leave = true
  await next(page).click()
  await expectPerson(page, 'Ben Two', '2 of 4')
  expect(asked).toBe(4)
  await expect(page.getByRole('tab', { selected: true })).toHaveText('Activity')
  await expect(note).toHaveValue('')
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0)
})

test('quick steps on a slow connection add up', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Slow Lines')
  await createBoard(page, 'Driver', four)
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expectPerson(page, 'Ann One', '1 of 4')
  // Longer than it takes for "Loading…" to replace the page.
  await page.route('**/_serverFn/**', async (route) => {
    await new Promise((done) => setTimeout(done, 1500))
    await route.continue()
  })
  await next(page).click()
  await next(page).click()
  await expectPerson(page, 'Ann One', '1 of 4')
  await expect(page.getByText('Loading…')).toBeVisible()
  await expectPerson(page, 'Cas Three', '3 of 4')
  await expect(next(page)).toBeFocused()
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('fits a phone, and has no accessibility problems axe can find', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Small Screens')
  await createBoard(
    page,
    'Senior Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamter for the Night Shift',
    four,
  )
  await page.getByRole('link', { name: 'Ben Two' }).click()
  await expectPerson(page, 'Ben Two', '2 of 4')
  await page.setViewportSize({ width: 375, height: 700 })
  await expect(previous(page)).toBeInViewport({ ratio: 1 })
  await expect(next(page)).toBeInViewport({ ratio: 1 })
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true)
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(violations).toEqual([])
})

test('asks before leaving with something unsaved', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Asking First')
  await createBoard(page, 'Baker', four)
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expectPerson(page, 'Ann One', '1 of 4')

  const asked: string[] = []
  let leave = false
  page.on('dialog', (dialog) => {
    asked.push(dialog.type() === 'confirm' ? dialog.message() : dialog.type())
    return leave ? dialog.accept() : dialog.dismiss()
  })
  const question = 'You have unsaved changes. Leave without saving?'
  const expectQuestions = async (...questions: string[]) => {
    await expect.poll(() => asked).toEqual(questions)
    asked.length = 0
  }
  const note = page.getByLabel('Add a note')
  const newSwitch = page.getByRole('switch', { name: 'Private note' }).first()
  const candidates = page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Candidates' })
  const reload = () => page.evaluate(() => window.location.reload())

  await openTab(page, 'Notes')
  await note.fill('Good questions')
  await newSwitch.click()
  const expectStillThere = async () => {
    await expectPerson(page, 'Ann One', '1 of 4')
    await expect(note).toHaveValue('Good questions')
    await expect(newSwitch).toBeChecked()
  }
  await candidates.click()
  await expectQuestions(question)
  await expectStillThere()
  await page.evaluate(() => window.history.back())
  await expectQuestions(question)
  await expectStillThere()
  await reload()
  await expectQuestions('beforeunload')
  await expectStillThere()
  await next(page).click()
  await expectQuestions(question)
  await expectStillThere()

  // Another tab of the timeline is not another page.
  await openTab(page, 'Emails')
  await openTab(page, 'Notes')
  await page.getByRole('button', { name: 'Add note' }).click()
  await expect(note).toHaveValue('')

  // Only spaces, which nobody misses.
  await note.fill('  ')
  await candidates.click()
  await expect(page.getByRole('heading', { name: 'Candidates' })).toBeVisible()
  await page.goBack()
  await expectPerson(page, 'Ann One', '1 of 4')
  await expectQuestions()

  // Only the switch of a note that is being edited.
  await openTab(page, 'Notes')
  await page.getByRole('button', { name: 'Edit note' }).click()
  await page.getByRole('switch', { name: 'Private note' }).last().click()
  await candidates.click()
  await expectQuestions(question)
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()

  // A submitted review that is being edited. Drafts save by themselves.
  await openStage(page, 'Applied')
  await page.getByLabel('Yes', { exact: true }).check()
  await page.getByRole('button', { name: 'Submit review' }).click()
  await expect(page.getByText('Olga Owner: Yes')).toBeVisible()
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.getByLabel('Takeaways').fill('Knows bread')
  await page.evaluate(() => window.history.back())
  await expectQuestions(question)
  await expect(page.getByLabel('Takeaways')).toHaveValue('Knows bread')

  leave = true
  await closeStage(page)
  await expectQuestions(question)
  await next(page).click()
  await expectPerson(page, 'Ben Two', '2 of 4')
  await expectQuestions()
  await openTab(page, 'Notes')
  await note.fill('Dropped')
  await page.evaluate(() => window.history.back())
  await expectPerson(page, 'Ann One', '1 of 4')
  await expectQuestions(question)
  await openTab(page, 'Notes')
  await note.fill('Dropped')
  await candidates.click()
  await expect(page.getByRole('heading', { name: 'Candidates' })).toBeVisible()
  await expectQuestions(question)
})

test('downloading the resume does not count as leaving', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Staying Here')
  await createDraft(page, 'Baker', 'Work')
  await addCandidate(page, 'Ann One', true)
  await openTab(page, 'Notes')
  const note = page.getByLabel('Add a note')
  await note.click()
  await note.fill('Good questions')
  let asked = 0
  page.on('dialog', (dialog) => {
    asked++
    return dialog.accept()
  })
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Download cv.pdf' }).click()
  await download
  await expect(note).toHaveValue('Good questions')
  // The next question is the first one.
  await page.getByRole('link', { name: 'Reports' }).click()
  await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible()
  expect(asked).toBe(1)
})

test('the email address does not count as leaving', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Writing Letters')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await openTab(page, 'Notes')
  const note = page.getByLabel('Add a note')
  await note.click()
  await note.fill('Good questions')
  const asked: string[] = []
  page.on('dialog', (dialog) => {
    asked.push(dialog.type())
    return dialog.dismiss()
  })
  const address = page.url()
  const email = page.getByRole('main').getByRole('link', { name: /@example/ })
  await expect(email).toHaveAttribute('href', 'mailto:Ann.One@example.com')
  await email.click()
  // Long enough for a question.
  await page.waitForTimeout(500)
  expect(asked).toEqual([])
  expect(page.url()).toBe(address)
  await expect(note).toHaveValue('Good questions')
  await page.evaluate(() => window.location.reload())
  await expect.poll(() => asked).toEqual(['beforeunload'])
  await expect(note).toHaveValue('Good questions')
})
