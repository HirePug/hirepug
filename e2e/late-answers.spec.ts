import type { Locator, Page, Route } from '@playwright/test'
import {
  addTeammate,
  closeJob,
  composer,
  createBoard,
  createDraft,
  expect,
  openTab,
  publishDraft,
  queryDatabase,
  signUpWithCompany,
  test,
  withoutSample,
} from './fixtures.ts'

// What happens when the answer to a save comes after someone went on.

const wrong = 'Something went wrong. Please try again.'
const question = 'You have unsaved changes. Leave without saving?'

const button = (page: Page | Locator, name: string) =>
  page.getByRole('button', { name, exact: true })
const link = (page: Page, name: string) =>
  page.getByRole('link', { name, exact: true })
const heading = (page: Page, name: string) =>
  page.getByRole('heading', { name, exact: true })
const toasts = (page: Page) => page.locator('[data-sonner-toast]')
const toast = (page: Page, text: string) =>
  toasts(page).getByText(text, { exact: true })
const jobTitle = (page: Page) => page.getByLabel('Job title')

/** Opens a page once React is ready. */
const open = (page: Page, path: string) =>
  page.goto(path, { waitUntil: 'networkidle' })

/** Holds the next save. The function it returns lets it work, or fail. */
async function holdSave(page: Page) {
  const held = Promise.withResolvers<boolean>()
  let caught = false
  await page.route('**/_serverFn/**', async (route) => {
    if (caught || route.request().method() === 'GET') return route.fallback()
    caught = true
    await ((await held.promise)
      ? route.continue()
      : route.fulfill({ status: 500 }))
  })
  return (works = true) => held.resolve(works)
}

/** Coming back to a tab reloads what is more than a second old. */
async function comeBack(page: Page) {
  const now = await page.evaluate(() => Date.now())
  await page.clock.setFixedTime(now + 60_000)
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
}

const inView = async (...parts: Locator[]) => {
  for (const part of parts) {
    // Rounded, because a window can start at half a pixel.
    await expect(part).toBeInViewport({ ratio: 0.99 })
  }
}

async function openApplication(page: Page, name = 'Ann One') {
  await link(page, name).click()
  await expect(heading(page, name)).toBeVisible()
}

async function openCandidate(page: Page, name = 'Ann One') {
  await openApplication(page, name)
  await page.getByRole('link', { name: /see all applications$/ }).click()
  await expect(button(page, 'Edit details')).toBeVisible()
}

/** Counts the questions, and answers them with what `leave` says. */
function watchQuestions(page: Page) {
  const asked: string[] = []
  const answer = { leave: false }
  page.on('dialog', (dialog) => {
    asked.push(dialog.type() === 'confirm' ? dialog.message() : dialog.type())
    return answer.leave ? dialog.accept() : dialog.dismiss()
  })
  const expectAsked = async (...questions: string[]) => {
    await expect.poll(() => asked).toEqual(questions)
    asked.length = 0
  }
  return { answer, expectAsked }
}

test('a late answer to "Add candidate" leaves what was opened since alone', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tardy Additions')
  const board = await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await open(page, `${board}?view=table`)
  const dialog = page.getByRole('dialog')
  const name = dialog.getByLabel('Full name')
  const add = async (person: string) => {
    await button(page, 'Add candidate').click()
    await name.fill(person)
    await dialog
      .getByLabel('Email')
      .fill(`${person.replace(' ', '.')}@example.com`)
    await button(dialog, 'Add candidate').click()
    await expect(button(dialog, 'Add candidate')).toBeDisabled()
  }

  let release = await holdSave(page)
  await add('Bob Two')
  await page.keyboard.press('Escape')
  await button(page, 'Add candidate').click()
  await name.fill('Cem Three')
  const address = page.url()
  release()
  await expect(toast(page, 'Candidate added')).toBeVisible()
  await expect(name).toHaveValue('Cem Three')
  await expect(name).toBeFocused()
  expect(page.url()).toBe(address)
  await page.keyboard.press('Escape')
  await expect(link(page, 'Bob Two')).toBeVisible()

  // The same dialog, when the save fails.
  release = await holdSave(page)
  await add('Dan Four')
  await page.keyboard.press('Escape')
  await button(page, 'Add candidate').click()
  await name.fill('Eve Five')
  release(false)
  await expect(toast(page, `Dan Four was not added. ${wrong}`)).toBeVisible()
  await expect(name).toHaveValue('Eve Five')
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await page.keyboard.press('Escape')

  release = await holdSave(page)
  await add('Fay Six')
  await page.keyboard.press('Escape')
  await link(page, 'Reports').click()
  await expect(heading(page, 'Reports')).toBeVisible()
  await expect(toast(page, 'Candidate added')).toHaveCount(0)
  release()
  await expect(toast(page, 'Candidate added')).toBeVisible()
  await expect(page).toHaveURL(/\/dashboard\/reports/)

  // Nobody went anywhere.
  await open(page, board)
  release = await holdSave(page)
  await add('Gus Seven')
  release(false)
  await expect(dialog.getByRole('alert')).toHaveText(wrong)
  await expect(toasts(page)).toHaveCount(0)
  await button(dialog, 'Add candidate').click()
  await expect(dialog).toHaveCount(0)
  await expect(heading(page, 'Gus Seven')).toBeVisible()
})

test('a save that fails while the next page loads says so there', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tardy Pages')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await openApplication(page)
  await openTab(page, 'Notes')
  await page.getByLabel('Add a note').fill('Lost')
  const { answer, expectAsked } = watchQuestions(page)
  const release = await holdSave(page)
  await button(page, 'Add note').click()
  await expect(page.getByLabel('Add a note')).toBeDisabled()
  const loads = Promise.withResolvers<void>()
  let waiting = 0
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    waiting++
    await loads.promise
    await route.fallback()
  })
  answer.leave = true
  await link(page, 'Reports').click()
  await expectAsked(question)
  await expect.poll(() => waiting).toBeGreaterThan(0)
  release(false)
  await expect(toast(page, `The note was not saved. ${wrong}`)).toBeVisible()
  loads.resolve()
  await expect(heading(page, 'Reports')).toBeVisible()
  await expect(toasts(page)).toHaveCount(1)
})

test('a note that is not saved says so after its form has gone', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tardy Notes')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await openApplication(page)
  await openTab(page, 'Notes')
  for (const text of ['First', 'Second']) {
    await page.getByLabel('Add a note').fill(text)
    await button(page, 'Add note').click()
    await expect(page.getByRole('listitem').getByText(text)).toBeVisible()
  }
  await expect(toasts(page)).toHaveCount(0, { timeout: 15_000 })
  const field = page.getByRole('textbox', { name: 'Edit note' })
  const failed = toast(page, `The note was not saved. ${wrong}`)
  const error = page.getByRole('alert').getByText(wrong)

  // In another tab of the timeline, nobody sees the form.
  const added = page.getByLabel('Add a note')
  await added.fill('Third')
  let release = await holdSave(page)
  await button(page, 'Add note').click()
  await expect(added).toBeDisabled()
  await openTab(page, 'Emails')
  await expect(composer(page)).toBeVisible()
  release(false)
  await expect(failed).toBeVisible()
  await expect(toasts(page)).toHaveCount(1)
  await openTab(page, 'Notes')
  await expect(added).toHaveValue('Third')
  await expect(error).toBeVisible()
  await expect(toasts(page)).toHaveCount(0, { timeout: 15_000 })
  await button(page, 'Add note').click()
  await expect(page.getByRole('listitem').getByText('Third')).toBeVisible()
  await expect(toasts(page)).toHaveCount(0, { timeout: 15_000 })

  // The same for a note that is changed.
  await button(page, 'Edit note').first().click()
  await field.fill('Changed')
  release = await holdSave(page)
  await button(page, 'Save').click()
  await expect(field).toBeDisabled()
  await openTab(page, 'Activity')
  release(false)
  await expect(failed).toBeVisible()
  await openTab(page, 'Notes')
  await expect(field).toHaveValue('Changed')
  await expect(error).toBeVisible()
  await expect(toasts(page)).toHaveCount(0, { timeout: 15_000 })

  release = await holdSave(page)
  await button(page, 'Save').click()
  await expect(field).toBeDisabled()
  release(false)
  await expect(field).toBeEnabled()
  await expect(error).toBeVisible()
  await expect(toasts(page)).toHaveCount(0)

  release = await holdSave(page)
  await button(page, 'Save').click()
  await expect(field).toBeDisabled()
  await button(page, 'Edit note').first().click()
  await expect(field).toBeEnabled()
  await field.fill('Typed since')
  release(false)
  await expect(toast(page, `The note was not saved. ${wrong}`)).toBeVisible()
  await expect(field).toHaveValue('Typed since')
  await expect(field).toBeFocused()
})

test('details opened again wait for the first save, and keep both changes', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tardy Details')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await openCandidate(page)
  const dialog = page.getByRole('dialog')
  const save = button(dialog, 'Save')
  const phone = dialog.getByLabel('Phone')
  const place = dialog.getByLabel('Location')
  const saveTwice = async (number: string, city: string, works: boolean) => {
    const release = await holdSave(page)
    await button(page, 'Edit details').click()
    await phone.fill(number)
    await save.click()
    await expect(save).toBeDisabled()
    await page.keyboard.press('Escape')
    await button(page, 'Edit details').click()
    await place.fill(city)
    await expect(save).toBeDisabled()
    release(works)
    await expect(save).toBeEnabled()
    await expect(place).toHaveValue(city)
    await expect(place).toBeFocused()
  }
  await saveTwice('111', 'Paris', true)
  await expect(phone).toHaveValue('111')
  await save.click()
  await expect(dialog).toHaveCount(0)
  const main = page.getByRole('main')
  await expect(main.getByText('111', { exact: true })).toBeVisible()
  await expect(main.getByText('Paris').first()).toBeVisible()

  await saveTwice('222', 'Rome', false)
  await expect(
    toast(page, `The details of Ann One were not saved. ${wrong}`),
  ).toBeVisible()
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await expect(phone).toHaveValue('111')
  await save.click()
  await expect(dialog).toHaveCount(0)
  await expect(main.getByText('111', { exact: true })).toBeVisible()
  await expect(main.getByText('Rome').first()).toBeVisible()
})

test('a refusal of details is said once, also after the dialog was closed', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tardy Refusals')
  const board = await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await openCandidate(page)
  const address = page.url()
  const setRole = (company: string, job: string) =>
    Promise.all([
      queryDatabase(
        'open',
        `update member set role = $2 from organization
         where organization.id = organization_id and organization.name = $1`,
        ['Tardy Refusals', company],
      ),
      queryDatabase(
        'open',
        'update job_member set role = $2 where job_id = $1',
        [board.split('/')[3]!, job],
      ),
    ])
  const dialog = page.getByRole('dialog')
  for (const then of ['open', 'closed', 'opened again']) {
    await setRole('owner', 'full_access')
    await open(page, address)
    const release = await holdSave(page)
    await button(page, 'Edit details').click()
    await dialog.getByLabel('Phone').fill('222')
    await button(dialog, 'Save').click()
    await expect(button(dialog, 'Save')).toBeDisabled()
    if (then !== 'open') await page.keyboard.press('Escape')
    if (then === 'opened again') await button(page, 'Edit details').click()
    await setRole('member', 'can_review')
    release()
    await expect(toasts(page), then).toHaveText([
      'Your role on this job does not allow this.',
    ])
    await expect(dialog).toHaveCount(0)
    await expect(button(page, 'Edit details')).toHaveCount(0)
    await expect(toasts(page), then).toHaveCount(1)
  }
})

test('the title of the tab follows a new name, also after Back', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tardy Titles')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await openCandidate(page)
  await button(page, 'Edit details').click()
  await page.getByRole('dialog').getByLabel('Full name').fill('Ann Married')
  await button(page.getByRole('dialog'), 'Save').click()
  await expect(page).toHaveTitle('Ann Married · HirePug')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.goBack()
  await expect(heading(page, 'Ann Married')).toBeVisible()
  await expect(page).toHaveTitle('Ann Married, Baker · HirePug')

  // Saved only once they are back.
  await page.goForward()
  const release = await holdSave(page)
  await button(page, 'Edit details').click()
  await page.getByRole('dialog').getByLabel('Full name').fill('Ann Again')
  await button(page.getByRole('dialog'), 'Save').click()
  await expect(button(page.getByRole('dialog'), 'Save')).toBeDisabled()
  await page.keyboard.press('Escape')
  await page.goBack()
  await expect(heading(page, 'Ann Married')).toBeVisible()
  await expect(page).toHaveTitle('Ann Married, Baker · HirePug')
  release()
  await expect(heading(page, 'Ann Again')).toBeVisible()
  await expect(page).toHaveTitle('Ann Again, Baker · HirePug')
  await link(page, 'Reports').click()
  await expect(page).toHaveTitle('Reports · HirePug')
})

test('after deleting someone by keyboard, the list has the focus', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tardy Goodbyes')
  await createBoard(page, 'Baker', { Applied: ['Ann One', 'Bob Two'] })
  await openCandidate(page)
  const remove = async (name: string) => {
    await button(page, `Delete candidate ${name}`).press('Enter')
    await button(page.getByRole('alertdialog'), 'Delete candidate').press(
      'Enter',
    )
  }
  await remove('Ann One')
  await expect(toast(page, 'Ann One was deleted')).toBeVisible()
  await expect(heading(page, 'Candidates')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('main').locator(':focus')).toHaveCount(1)
  await expect(
    page.getByRole('main').locator('a, button, input, select').first(),
  ).toBeFocused()

  // Someone who did not wait stays where they are.
  await link(page, 'Bob Two').click()
  await expect(heading(page, 'Bob Two')).toBeVisible()
  const release = await holdSave(page)
  await remove('Bob Two')
  await link(page, 'Reports').click()
  await expect(heading(page, 'Reports')).toBeVisible()
  release()
  await expect(toast(page, 'Bob Two was deleted')).toBeVisible()
  await expect(page).toHaveURL(/\/dashboard\/reports/)
})

test('leaving a job asks while it is being saved', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Tardy Jobs')
  await open(page, '/create-organization')
  await page.getByLabel('Company name').fill('Tardy Jobs Two')
  await expect(page.getByText(/is available\./)).toBeVisible()
  await withoutSample(page, 'Tardy Jobs Two')
  await button(page, 'Continue').click()
  await expect(heading(page, 'Home')).toBeVisible()
  await createDraft(page, 'Baker', 'Bread')
  const details = page.url()
  const { answer, expectAsked } = watchQuestions(page)
  let left = 0
  await page.route('**/api/auth/**', (route) => {
    if (route.request().method() === 'POST') left++
    return route.fallback()
  })
  const ways = async () => {
    const address = page.url()
    await link(page, 'Reports').click()
    await expectAsked(question)
    await page.evaluate(() => window.history.back())
    await expectAsked(question)
    await expect(page).toHaveURL(address)
    await page.evaluate(() => window.location.reload())
    await expectAsked('beforeunload')
    await page.getByRole('button', { name: /account menu$/ }).click()
    await page.getByRole('menuitem', { name: 'Sign out' }).click()
    await expectAsked(question)
    await page.getByRole('button', { name: /Switch organization/ }).click()
    await page
      .getByRole('menuitem', { name: 'Tardy Jobs', exact: true })
      .click()
    await expectAsked(question)
    expect(left).toBe(0)
    expect(page.url()).toBe(address)
  }

  // A page before it, for Back.
  await link(page, 'Jobs').click()
  await link(page, 'Draft').click()
  await link(page, 'Baker').click()
  await link(page, 'Details').click()
  await jobTitle(page).fill('Chef')
  let release = await holdSave(page)
  await button(page, 'Save changes').click()
  await expect(button(page, 'Save changes')).toBeDisabled()
  await ways()
  release()
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible()
  await link(page, 'Reports').click()
  await expect(heading(page, 'Reports')).toBeVisible()
  await expectAsked()

  // Leaving, and then it fails. The job itself has nothing to ask about.
  await open(page, details)
  await jobTitle(page).fill('Cook')
  release = await holdSave(page)
  await button(page, 'Save changes').click()
  answer.leave = true
  await link(page, 'Stages').click()
  await expectAsked(question)
  await expect(heading(page, 'Chef')).toBeVisible()
  await expect(jobTitle(page)).toHaveCount(0)
  release(false)
  await expect(toast(page, `Cook was not saved. ${wrong}`)).toBeVisible()
  await expect(page.getByText('Save your changes first.')).toHaveCount(0)
  await link(page, 'Application form').click()
  await expect(page).toHaveURL(/\/form$/)
  await expectAsked()

  // A new job.
  answer.leave = false
  await link(page, 'Jobs').click()
  await link(page, 'New job').click()
  await jobTitle(page).fill('Waiter')
  release = await holdSave(page)
  await button(page, 'Save draft').click()
  await expect(button(page, 'Save draft')).toBeDisabled()
  await ways()
  release()
  await expect(heading(page, 'Waiter')).toBeVisible()
  await expect(page).toHaveURL(/\/details$/)
  await expectAsked()

  // Left, and even opened again: it moves nobody.
  await link(page, 'Jobs').click()
  await link(page, 'New job').click()
  await jobTitle(page).fill('Porter')
  release = await holdSave(page)
  await button(page, 'Save draft').click()
  answer.leave = true
  await link(page, 'Jobs').click()
  await expectAsked(question)
  await link(page, 'New job').click()
  await jobTitle(page).fill('Typed since')
  await expect(toast(page, 'Draft saved')).toHaveCount(0, { timeout: 15_000 })
  release()
  await expect(toast(page, 'Draft saved')).toBeVisible()
  await expect(page).toHaveURL(/\/jobs\/new$/)
  await expect(jobTitle(page)).toHaveValue('Typed since')
  await expectAsked()
})

test('leaving a job asks once, also when the next page is slow', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tardy Exits')
  await createDraft(page, 'Baker', 'Bread')
  const details = page.url()
  const { answer, expectAsked } = watchQuestions(page)
  /** Holds what the next pages load. The function it returns ends that. */
  const slowly = async () => {
    const loads = Promise.withResolvers<void>()
    const hold = async (route: Route) => {
      if (route.request().method() === 'GET') await loads.promise
      await route.fallback()
    }
    await page.route('**/_serverFn/**', hold)
    return loads.resolve
  }
  await open(page, details)
  // Before the mouse is over a link, which starts to load its page.
  let load = await slowly()
  await jobTitle(page).fill('Chef')

  await link(page, 'Reports').click()
  await expectAsked(question)
  await link(page, 'Reports').click()
  await expectAsked(question)

  answer.leave = true
  await link(page, 'Reports').click()
  await expectAsked(question)
  await expect(page).toHaveURL(/\/reports/)
  await expect(jobTitle(page)).toHaveValue('Chef')
  await link(page, 'Candidates').click()
  await expect(page).toHaveURL(/\/candidates/)
  load()
  await expect(heading(page, 'Candidates')).toBeVisible()
  await expect(page).toHaveURL(/\/candidates/)
  await expectAsked()

  // Back on the form before the next page was there.
  await open(page, details)
  load = await slowly()
  await jobTitle(page).fill('Cook')
  await link(page, 'Reports').click()
  await expectAsked(question)
  await expect(page).toHaveURL(/\/reports/)
  await page.evaluate(() => window.history.back())
  await expect(page).toHaveURL(details)
  load()
  await expect(jobTitle(page)).toHaveValue('Cook')
  answer.leave = false
  await link(page, 'Reports').click()
  await expectAsked(question)
  await expect(page).toHaveURL(details)
  await expect(jobTitle(page)).toHaveValue('Cook')
})

test('a template that is being saved cannot be changed, and moves nobody', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Tardy Templates')
  await open(page, '/settings/templates')
  await link(page, 'Add template').click()
  const name = page.getByLabel('Template name')
  const subject = page.getByLabel('Subject')
  const message = page.getByRole('textbox', { name: 'Message' })
  const save = button(page, 'Save template')
  const list = heading(page, 'Sent automatically')
  await name.fill('Hello')
  await subject.fill('One')
  await message.fill('Text')
  await save.click()
  await expect(list).toBeVisible()

  const edit = () => page.getByRole('link', { name: 'Edit Hello' }).click()
  const toList = () =>
    page.getByRole('link', { name: 'Email templates' }).click()
  // Leaves during a save. Before one, it says that there is something to lose.
  const allTemplates = () => button(page, 'All templates').click()
  const sendTest = button(page, 'Send me a test')
  const unsaved = page.getByText('You have unsaved changes.')
  const expectSaving = async () => {
    await expect(save).toBeDisabled()
    await expect(sendTest).toBeDisabled()
    await expect(page.getByText('Saving…', { exact: true })).toBeVisible()
    await expect(unsaved).toHaveCount(0)
  }
  await edit()
  await subject.fill('Two')
  const parts = [
    name,
    subject,
    message,
    button(page, 'Discard'),
    ...(await page
      .getByRole('group', { name: 'Add a detail to the message' })
      .getByRole('button')
      .all()),
  ]
  expect(parts.length).toBeGreaterThan(5)
  let release = await holdSave(page)
  await save.press('Enter')
  for (const part of parts) await expect(part).toBeDisabled()
  await expectSaving()
  release(false)
  await expect(page.getByRole('status').getByText(wrong)).toBeVisible()
  for (const part of parts) await expect(part).toBeEnabled()
  await expect(subject).toHaveValue('Two')
  await expect(save).toBeFocused()
  await expect(toast(page, `Hello was not saved. ${wrong}`)).toHaveCount(0)

  // A test that was sent before does not hide why the save failed.
  const answerTest = await holdSave(page)
  await sendTest.click()
  release = await holdSave(page)
  await save.click()
  await expectSaving()
  release(false)
  await expect(page.getByRole('status').getByText(wrong)).toBeVisible()
  const tested = page.waitForResponse(/_serverFn/)
  answerTest()
  await tested
  await page.waitForTimeout(300)
  await expect(page.getByRole('status').getByText(wrong)).toBeVisible()

  await allTemplates()
  await expect(
    page.getByText('Save your changes or discard them first.'),
  ).toBeVisible()

  // Opened again before the answer.
  release = await holdSave(page)
  await save.click()
  await expect(save).toBeDisabled()
  await allTemplates()
  await expect(list).toBeVisible()
  await edit()
  await expect(subject).toHaveValue('One')
  await expectSaving()
  // Another one is not held back.
  await allTemplates()
  await page.getByRole('link', { name: /^Edit Rejection/ }).click()
  await message.fill('Another text')
  await expect(save).toBeEnabled()
  await button(page, 'Discard').click()
  await allTemplates()
  await edit()
  await expectSaving()
  await message.fill('Typed meanwhile')
  await expectSaving()
  release()
  await expect(subject).toHaveValue('Two')
  await expect(message).toHaveValue('Typed meanwhile')
  await expect(toast(page, 'Hello saved').first()).toBeVisible()
  await expect(unsaved).toBeVisible()
  await expect(list).toHaveCount(0)
  await save.click()
  await expect(list).toBeVisible()
  await open(page, '/settings/templates')
  await edit()
  await expect(subject).toHaveValue('Two')
  await expect(message).toHaveValue('Typed meanwhile')
  await sendTest.click()
  await expect(page.getByText(/^Test sent|so the test went to/)).toBeVisible()

  await message.fill('New text')
  release = await holdSave(page)
  await save.click()
  await expect(save).toBeDisabled()
  await toList()
  await edit()
  await subject.fill('Typed since')
  release()
  await expect(message).toHaveValue('New text')
  await expect(subject).toHaveValue('Typed since')
  await expect(subject).toBeFocused()

  // The save works, but then nothing can be loaded.
  await save.click()
  await expect(list).toBeVisible()
  await edit()
  await subject.fill('Three')
  release = await holdSave(page)
  await save.click()
  await allTemplates()
  await edit()
  await expect(subject).toHaveValue('Typed since')
  const noLoads = async (route: Route) =>
    route.request().method() === 'GET' ? route.abort() : route.fallback()
  await page.route('**/_serverFn/**', noLoads)
  release()
  await expect(subject).toHaveValue('Three')
  await page.unroute('**/_serverFn/**', noLoads)
  await open(page, '/settings/templates')
  await edit()

  await subject.fill('Four')
  release = await holdSave(page)
  await save.click()
  await expect(save).toBeDisabled()
  await allTemplates()
  await expect(list).toBeVisible()
  await edit()
  await message.fill('Typed again')
  await expectSaving()
  release(false)
  await expect(toast(page, `Hello was not saved. ${wrong}`)).toBeVisible()
  await expect(save).toBeEnabled()
  await expect(subject).toHaveValue('Three')
  await expect(message).toHaveValue('Typed again')
})

test('a note that is open follows what is saved in another tab', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tardy Tabs')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await openApplication(page)
  await openTab(page, 'Notes')
  await page.getByLabel('Add a note').fill('Old')
  await button(page, 'Add note').click()
  const field = page.getByRole('textbox', { name: 'Edit note' })
  const isPrivate = page.getByRole('switch', { name: 'Private note' }).nth(1)
  const notes = page
    .getByRole('tabpanel', { name: 'Notes' })
    .getByRole('listitem')
  const change = (body: string, hidden: boolean) =>
    queryDatabase(
      'open',
      `update note set body = $2, is_private = $3::boolean from organization
       where organization.id = organization_id and organization.name = $1`,
      ['Tardy Tabs', body, String(hidden)],
    )
  const { expectAsked } = watchQuestions(page)

  await button(page, 'Edit note').click()
  await change('New', true)
  await comeBack(page)
  await expect(field).toHaveValue('New')
  await expect(isPrivate).toBeChecked()
  await button(page, 'Save').click()
  await expect(field).toHaveCount(0)
  await expect(notes).toContainText('New')
  await expect(notes.getByText('Private')).toBeVisible()

  await change('Old', false)
  await page.reload({ waitUntil: 'networkidle' })
  await openTab(page, 'Notes')
  await button(page, 'Edit note').click()
  await field.fill('Typed here')
  await change('New', true)
  await comeBack(page)
  await expect(isPrivate).toBeChecked()
  await expect(field).toHaveValue('Typed here')
  await button(page, 'Save').click()
  await expect(field).toHaveCount(0)
  await expect(notes).toContainText('Typed here')
  await expect(notes.getByText('Private')).toBeVisible()

  // What came from the other tab is no change to ask about.
  await button(page, 'Edit note').click()
  await change('Typed here', false)
  await comeBack(page)
  await expect(isPrivate).not.toBeChecked()
  await link(page, 'Reports').click()
  await expect(heading(page, 'Reports')).toBeVisible()
  await expectAsked()
})

test('a note that was changed in another tab is not overwritten', async ({
  page,
}) => {
  test.slow()
  const company = 'Tardy Overwrites'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await openApplication(page)
  await openTab(page, 'Notes')
  for (const text of ['Other', 'Old']) {
    await page.getByLabel('Add a note').fill(text)
    await button(page, 'Add note').click()
    await expect(page.getByRole('listitem').getByText(text)).toBeVisible()
  }
  await expect(toasts(page)).toHaveCount(0, { timeout: 15_000 })
  const field = page.getByRole('textbox', { name: 'Edit note' })
  const isPrivate = page.getByRole('switch', { name: 'Private note' }).nth(1)
  const save = button(page, 'Save')
  const item = (text: string) =>
    page.getByRole('listitem').filter({ hasText: text })
  const edit = (text: string) =>
    item(text).getByRole('button', { name: 'Edit note' }).click()
  /** In another tab, so that this page does not know. */
  const change = (from: string, body: string, hidden: boolean) =>
    queryDatabase(
      'open',
      `update note set body = $3, is_private = $4::boolean from organization
       where organization.id = organization_id and organization.name = $1
         and body = $2`,
      [company, from, body, String(hidden)],
    )
  const stored = (body: string) =>
    queryDatabase<{ is_private: boolean }>(
      'open',
      `select is_private from note join organization
         on organization.id = organization_id and organization.name = $1
       where body = $2`,
      [company, body],
    )
  const refusal = page.getByText('This note has changed in the meantime.')
  const expectRefused = async () => {
    await expect(refusal).toHaveText(
      'This note has changed in the meantime. Check the text and "Private note". If you save again, this version replaces the newer one.',
    )
    await expect(save).toBeEnabled()
    await expect(toasts(page)).toHaveCount(0)
  }
  const expectSaved = async () => {
    await expect(toast(page, 'Note saved')).toBeVisible()
    await expect(field).toHaveCount(0)
    await expect(refusal).toHaveCount(0)
    await expect(toasts(page)).toHaveCount(0, { timeout: 15_000 })
  }

  // The text was typed here, and "Private note" switched there.
  await edit('Old')
  await field.fill('Typed')
  await change('Old', 'Newer', true)
  await save.press('Enter')
  await expectRefused()
  await expect(save).toBeFocused()
  await expect(field).toHaveValue('Typed')
  await expect(isPrivate).toBeChecked()
  expect(await stored('Newer')).toEqual([{ is_private: true }])
  // Once more in the meantime.
  await change('Newer', 'Newest', true)
  await save.press('Enter')
  await expectRefused()
  await expect(field).toHaveValue('Typed')
  await save.press('Enter')
  await expectSaved()
  expect(await stored('Typed')).toEqual([{ is_private: true }])

  // Twice in a row, without a refusal.
  await edit('Typed')
  await field.fill('Typed again')
  await save.click()
  await expectSaved()

  // Nothing was touched here, so there is nothing to ask about either.
  const { expectAsked } = watchQuestions(page)
  await edit('Typed again')
  await change('Typed again', 'Newer', false)
  await save.click()
  await expectRefused()
  await expect(field).toHaveValue('Newer')
  await expect(isPrivate).not.toBeChecked()
  await link(page, 'Reports').click()
  await expect(heading(page, 'Reports')).toBeVisible()
  await expectAsked()
  await page.goBack()
  await openTab(page, 'Notes')

  // Only "Private note" was switched here, and only the text changed there.
  await edit('Newer')
  await isPrivate.click()
  await change('Newer', 'Newest', false)
  await save.click()
  await expectRefused()
  await expect(field).toHaveValue('Newest')
  await expect(isPrivate).toBeChecked()
  await button(page, 'Cancel').click()
  await expect(item('Newest')).toBeVisible()
  await expect(item('Newest').getByText('Private')).toHaveCount(0)

  // The newer note cannot be loaded.
  await edit('Newest')
  await field.fill('Kept')
  await change('Newest', 'Newer', false)
  const noLoads = async (route: Route) =>
    route.request().method() === 'GET' ? route.abort() : route.fallback()
  await page.route('**/_serverFn/**', noLoads)
  await save.click()
  await expect(refusal).toBeVisible({ timeout: 20_000 })
  await expect(field).toHaveValue('Kept')
  await page.unroute('**/_serverFn/**', noLoads)
  await save.click()
  await expectRefused()
  await expect(field).toHaveValue('Kept')
  await save.click()
  await expectSaved()

  // The answer comes after the form has gone.
  await edit('Kept')
  await field.fill('Lost')
  await change('Kept', 'Newer', true)
  const release = await holdSave(page)
  await save.click()
  await expect(field).toBeDisabled()
  await edit('Other')
  await field.fill('Typed since')
  release()
  await expect(
    toast(page, 'The note was not saved. It has changed in the meantime.'),
  ).toBeVisible()
  await expect(toasts(page)).toHaveCount(1)
  await expect(refusal).toHaveCount(0)
  await expect(item('Newer').getByText('Private')).toBeVisible()
  await expect(field).toHaveValue('Typed since')
  await expect(field).toBeFocused()
  expect(await stored('Lost')).toEqual([])
})

test('a note that is changed here is never shared by another tab', async ({
  page,
}) => {
  test.slow()
  const company = 'Tardy Secrets'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await openApplication(page)
  await openTab(page, 'Notes')
  for (const text of ['Seen 0', 'Old']) {
    await page.getByLabel('Add a note').fill(text)
    await button(page, 'Add note').click()
    await expect(page.getByRole('listitem').getByText(text)).toBeVisible()
  }
  const field = page.getByRole('textbox', { name: 'Edit note' })
  const form = page.locator('form').filter({ has: field })
  const isPrivate = form.getByRole('switch', { name: 'Private note' })
  const save = button(page, 'Save')
  const item = (text: string) =>
    page.getByRole('listitem').filter({ hasText: text })
  const edit = (text: string) =>
    item(text).getByRole('button', { name: 'Edit note' }).click()
  /** In another tab, so that this page does not know. */
  const change = (from: string, body: string, hidden: boolean) =>
    queryDatabase(
      'open',
      `update note set body = $3, is_private = $4::boolean from organization
       where organization.id = organization_id and organization.name = $1
         and body = $2`,
      [company, from, body, String(hidden)],
    )
  const setPrivate = (body: string, hidden: boolean) =>
    change(body, body, hidden)
  let seen = 0
  /** Loads what changed. The other note shows that it has arrived. */
  const load = async () => {
    await change(`Seen ${seen}`, `Seen ${seen + 1}`, false)
    seen++
    await comeBack(page)
    await expect(item(`Seen ${seen}`)).toBeVisible()
  }
  const expectPrivate = async () => {
    await expect(isPrivate).toBeChecked()
    await expect(form).toHaveClass(/bg-cream/)
    await expect(form).toContainText(
      'Only you, the job lead, owners and admins see this.',
    )
  }
  const expectSaved = async (body: string, hidden: boolean) => {
    await expect(field).toHaveCount(0)
    await expect(item(body)).toBeVisible()
    expect(
      await queryDatabase<{ is_private: boolean }>(
        'open',
        `select is_private from note join organization
           on organization.id = organization_id and organization.name = $1
         where body = $2`,
        [company, body],
      ),
    ).toEqual([{ is_private: hidden }])
  }
  const { answer, expectAsked } = watchQuestions(page)

  // Text typed here, and shared there.
  await setPrivate('Old', true)
  await load()
  await edit('Old')
  await field.fill('Typed')
  await setPrivate('Old', false)
  await load()
  await expectPrivate()
  await expect(field).toHaveValue('Typed')
  await save.click()
  await expectSaved('Typed', true)

  // The same, and then shared here too.
  await edit('Typed')
  await field.fill('Shared')
  await setPrivate('Typed', false)
  await load()
  await expectPrivate()
  await isPrivate.click()
  await expect(form).not.toHaveClass(/bg-cream/)
  await expect(form).not.toContainText('see this')
  await expect(form).not.toContainText('will see this note')
  await save.click()
  await expectSaved('Shared', false)

  // Switched on here. There, private and then shared again.
  await edit('Shared')
  await isPrivate.click()
  await setPrivate('Shared', true)
  await load()
  await expectPrivate()
  await setPrivate('Shared', false)
  await load()
  await expectPrivate()
  await save.click()
  await expectSaved('Shared', true)

  // Only a mention was added here.
  await edit('Shared')
  await form.getByRole('button', { name: 'Mention' }).click()
  await page.getByRole('menuitem', { name: '@team' }).click()
  await expect(field).toHaveValue('Shared @team ')
  await setPrivate('Shared', false)
  await load()
  await expectPrivate()
  await button(page, 'Cancel').click()

  // Text typed here, and made private there.
  await edit('Shared')
  await field.fill('Hidden')
  await setPrivate('Shared', true)
  await load()
  await expectPrivate()
  await save.click()
  await expectSaved('Hidden', true)

  // Switched off here. Only the text changed there, and then also the switch.
  await edit('Hidden')
  await isPrivate.click()
  await change('Hidden', 'Newer', true)
  await load()
  await expect(field).toHaveValue('Newer')
  await expect(isPrivate).not.toBeChecked()
  await setPrivate('Newer', false)
  await load()
  await expect(isPrivate).not.toBeChecked()
  await setPrivate('Newer', true)
  await load()
  await expectPrivate()
  await button(page, 'Cancel').click()

  // Shared there without this page knowing.
  await edit('Newer')
  await field.fill('Refused')
  await setPrivate('Newer', false)
  await save.click()
  await expect(
    page.getByText('This note has changed in the meantime.'),
  ).toBeVisible()
  await expect(save).toBeEnabled()
  await expectPrivate()
  await expect(field).toHaveValue('Refused')
  await save.click()
  await expectSaved('Refused', true)

  // Nothing changed here, so it follows, and there is nothing to ask about.
  await edit('Refused')
  await setPrivate('Refused', false)
  await load()
  await expect(isPrivate).not.toBeChecked()
  await setPrivate('Refused', true)
  await load()
  await expectPrivate()
  await setPrivate('Refused', false)
  await load()
  await expect(isPrivate).not.toBeChecked()
  await link(page, 'Reports').click()
  await expect(heading(page, 'Reports')).toBeVisible()
  await expectAsked()
  await page.goBack()
  await openTab(page, 'Notes')

  // Text that is back to what it was still counts. The switch differs from what
  // is saved, so leaving asks.
  await setPrivate('Refused', true)
  await load()
  await edit('Refused')
  await field.fill('Something else')
  await field.fill('Refused')
  await setPrivate('Refused', false)
  await load()
  await expectPrivate()
  await link(page, 'Reports').click()
  await expectAsked(question)
  await expectPrivate()
  answer.leave = true
  await link(page, 'Reports').click()
  await expect(heading(page, 'Reports')).toBeVisible()
  await expectAsked(question)
})

test('after a failed save, Save and the error are in view', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Tardy Views')
  const board = await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await openApplication(page)
  const application = page.url()
  await openTab(page, 'Notes')
  await page.getByLabel('Add a note').fill('Old')
  await button(page, 'Add note').click()
  await expect(button(page, 'Edit note')).toBeVisible()
  const save = button(page, 'Save')
  const alert = page.getByRole('alert').filter({ hasText: wrong })
  const top = () => page.evaluate(() => window.scrollY)

  for (const [width, height] of [
    [375, 667],
    [1280, 800],
  ] as const) {
    await page.setViewportSize({ width, height })
    await open(page, application)
    await openTab(page, 'Notes')
    await button(page, 'Edit note').click()
    await save.focus()
    // At the lower edge. The page can be too short for that otherwise.
    await save.evaluate((element) => {
      document.body.style.paddingBottom = '1000px'
      element.scrollIntoView({ block: 'end' })
    })
    const release = await holdSave(page)
    await page.keyboard.press('Enter')
    await expect(save).toBeDisabled()
    release(false)
    await expect(alert).toBeVisible()
    await expect(save).toBeFocused()
    await inView(alert, save)

    // Nothing moves for someone who went on, or who sees both.
    for (const goOn of [true, false]) {
      await save.focus()
      if (goOn) {
        await save.evaluate((element) =>
          element.scrollIntoView({ block: 'end' }),
        )
      }
      const again = await holdSave(page)
      await page.keyboard.press('Enter')
      await expect(save).toBeDisabled()
      const other = page.getByLabel('Add a note')
      if (goOn) {
        await other.evaluate((element) =>
          element.focus({ preventScroll: true }),
        )
      }
      const before = await top()
      again(false)
      await expect(save).toBeEnabled()
      await expect(alert).toBeVisible()
      await expect(goOn ? other : save).toBeFocused()
      expect(await top()).toBe(before)
    }
  }

  await page.setViewportSize({ width: 375, height: 800 })
  await open(page, board)
  await openCandidate(page)
  await button(page, 'Edit details').click()
  const dialog = page.getByRole('dialog')
  const release = await holdSave(page)
  await save.press('Enter')
  release(false)
  await expect(alert).toBeVisible()
  await expect(save).toBeFocused()
  await inView(alert, save)
  // Not only in the window: the dialog cuts off what does not fit.
  const [box, last] = [
    (await dialog.boundingBox())!,
    (await save.boundingBox())!,
  ]
  expect(last.y + last.height).toBeLessThanOrEqual(box.y + box.height)
})

test('after a refused note, Save and the error are in view on a phone', async ({
  page,
}) => {
  const company = 'Tardy Heights'
  await page.setViewportSize({ width: 375, height: 740 })
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await openApplication(page)
  await openTab(page, 'Notes')
  await page.getByLabel('Add a note').fill('Old')
  await button(page, 'Add note').click()
  const field = page.getByRole('textbox', { name: 'Edit note' })
  const save = button(page, 'Save')
  const refusal = page.getByText('This note has changed in the meantime.')
  const items = page
    .getByRole('tabpanel', { name: 'Notes' })
    .getByRole('listitem')
  let count = 1
  for (const [add, hide] of [
    [true, false],
    [false, true],
    [true, true],
  ] as const) {
    await queryDatabase(
      'open',
      `update note set body = 'Old', is_private = false from organization
       where organization.id = organization_id and organization.name = $1
         and body like 'O%'`,
      [company],
    )
    await page.reload({ waitUntil: 'networkidle' })
    await openTab(page, 'Notes')
    await expect(toasts(page)).toHaveCount(0)
    await items
      .filter({ hasText: 'Old' })
      .getByRole('button', { name: 'Edit note' })
      .click()
    await field.fill('Typed')
    await queryDatabase(
      'open',
      `update note set body = 'Other', is_private = $2::boolean
       from organization
       where organization.id = organization_id and organization.name = $1
         and body = 'Old'`,
      [company, String(hide)],
    )
    if (add) {
      await queryDatabase(
        'open',
        `insert into note (organization_id, application_id, author_id, body)
         select organization_id, application_id, author_id, repeat('New text ', 20)
         from note join organization on organization.id = organization_id
         where organization.name = $1 and body = 'Other'`,
        [company],
      )
    }
    // At the lower edge.
    await save.evaluate((element) => {
      document.body.style.paddingBottom = '1000px'
      element.scrollIntoView({ block: 'end' })
    })
    await save.click()
    await expect(refusal).toBeVisible()
    if (add) count++
    await expect(items).toHaveCount(count)
    if (hide)
      await expect(page.getByText(/^Only you, the job lead/)).toBeVisible()
    await inView(refusal, save)
    // And it stays so.
    await page.waitForTimeout(300)
    await inView(refusal, save)
  }
})

const notUpdated =
  'This page could not be updated. Reload it to see the change.'

test('the message that a page could not be updated stays until it is closed or no longer true', async ({
  page,
  browser,
}) => {
  test.slow()
  const name = 'Christopher Montgomery'
  await signUpWithCompany(page, name, 'Tardy Teams')
  await addTeammate(page, browser, name)
  await page.clock.install()
  await open(page, '/settings/team')
  const close = toasts(page).getByRole('button', { name: 'Close message' })
  const accountMenu = page.getByRole('button', { name: /account menu$/ })
  const roleMenu = page.getByRole('combobox', { name: `Role of ${name}` })
  const choose = async (role: string) => {
    await roleMenu.click()
    await page.getByRole('option', { name: role }).click()
  }
  /** The page asks a few times before it gives up. */
  const expectToasts = async (...texts: string[]) => {
    await expect(async () => {
      await page.clock.runFor(1000)
      await expect(toasts(page)).toHaveText(texts, { timeout: 500 })
    }).toPass()
  }
  const isAdmin = `${name} is now Admin`
  const isMember = `${name} is now Member. They now see only the jobs they are on.`

  let loads = false
  let saves = true
  await page.route('**/_serverFn/**', (route) =>
    loads ? route.fallback() : route.abort(),
  )
  await page.route('**/api/auth/organization/update-member-role', (route) =>
    saves ? route.fallback() : route.fulfill({ status: 500 }),
  )

  /** Coming back to the tab loads what is more than a second old. */
  const update = async (shown: string) => {
    loads = true
    await page.clock.runFor(2000)
    await page.evaluate(() =>
      window.dispatchEvent(new Event('visibilitychange')),
    )
    await expect(roleMenu).toHaveText(shown)
  }

  await choose('Admin')
  await expectToasts(`${isAdmin}. ${notUpdated}`)
  await page.clock.runFor(15_000)
  await expect(toasts(page)).toHaveText([`${isAdmin}. ${notUpdated}`])
  await close.click()
  await expect(toasts(page)).toHaveCount(0)

  // Another one takes its place. The page still shows the role from before.
  await choose('Admin')
  await expectToasts(`${isAdmin}. ${notUpdated}`)
  await update('Admin')
  await expect(toasts(page)).toHaveCount(0)
  loads = false
  await choose('Member')
  await expectToasts(`${isMember} ${notUpdated}`)

  await page.setViewportSize({ width: 375, height: 667 })
  // It moves there from the middle of the wide window.
  await expect
    .poll(async () => {
      const box = (await toasts(page).boundingBox())!
      const menu = (await accountMenu.boundingBox())!
      return (
        box.x >= 0 &&
        box.x + box.width <= 375 &&
        box.y >= menu.y + menu.height &&
        box.y + box.height <= 667
      )
    })
    .toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  )
  const size = (await close.boundingBox())!
  expect(size.width).toBeGreaterThanOrEqual(44)
  expect(size.height).toBeGreaterThanOrEqual(44)
  await accountMenu.click()
  await expect(page.getByRole('menuitem', { name: 'My profile' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(accountMenu).toBeFocused()
  // This shortcut goes to the messages.
  await page.keyboard.press('Alt+KeyT')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(toasts(page)).toHaveCount(0)
  await page.clock.runFor(15_000)
  await expect(toasts(page)).toHaveCount(0)
  await page.setViewportSize({ width: 1280, height: 720 })

  // It is still true beside an error, and goes once an action updates the page.
  await update('Member')
  loads = false
  await choose('Admin')
  await expectToasts(`${isAdmin}. ${notUpdated}`)
  saves = false
  await choose('Admin')
  await expect(toasts(page)).toHaveCount(2)
  await expect(toast(page, `${isAdmin}. ${notUpdated}`)).toBeVisible()
  await expect(close).toHaveCount(1)
  // On a phone, they still lie on top of each other.
  await page.setViewportSize({ width: 375, height: 667 })
  await expect
    .poll(async () => {
      const [front, behind] = await Promise.all(
        ['true', 'false'].map((isFront) =>
          page
            .locator(`[data-sonner-toast][data-front=${isFront}]`)
            .boundingBox(),
        ),
      )
      return behind!.y - (front!.y + front!.height)
    })
    .toBeLessThan(0)
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.clock.runFor(5000)
  await expect(toasts(page)).toHaveText([`${isAdmin}. ${notUpdated}`])
  saves = true
  loads = true
  await choose('Admin')
  await expect(toasts(page)).toHaveText([isAdmin])
  await expect(roleMenu).toHaveText('Admin')
  await expect(close).toHaveCount(0)
  await page.clock.runFor(5000)
  await expect(toasts(page)).toHaveCount(0)
})

test('what was done is still said to who comes back to the page', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Returning Readers')
  await addTeammate(page, browser, 'Mia Mate')
  await page.clock.install()
  await open(page, '/settings/team')
  const roleMenu = page.getByRole('combobox', { name: 'Role of Mia Mate' })
  let loads = false
  await page.route('**/_serverFn/**', (route) =>
    loads ? route.fallback() : route.abort(),
  )
  await roleMenu.click()
  await page.getByRole('option', { name: 'Admin' }).click()
  // The page asks a few times before it gives up.
  await expect(async () => {
    await page.clock.runFor(1000)
    await expect(toasts(page)).toHaveText(
      [`Mia Mate is now Admin. ${notUpdated}`],
      { timeout: 500 },
    )
  }).toPass()
  await page.clock.runFor(10_000)
  loads = true
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  )
  await expect(toasts(page)).toHaveText(['Mia Mate is now Admin'])
  await expect(roleMenu).toHaveText('Admin')
  await expect(
    toasts(page).getByRole('button', { name: 'Close message' }),
  ).toHaveCount(0)
  await page.clock.runFor(5000)
  await expect(toasts(page)).toHaveCount(0)
})

test('a role that could not be loaded again is said each time the page opens', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Returning Roles')
  await addTeammate(page, browser, 'Mia Mate')
  await page.clock.install()
  const expectToasts = (texts: string[]) =>
    expect(async () => {
      await page.clock.runFor(1000)
      await expect(toasts(page)).toHaveText(texts, { timeout: 500 })
    }).toPass()
  // Both pages are in memory.
  await open(page, '/settings/tags')
  await link(page, 'Team').click()
  await expect(heading(page, 'Members')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'GET' ? route.abort() : route.fallback(),
  )
  await page.getByRole('combobox', { name: 'Role of Mia Mate' }).click()
  await page.getByRole('option', { name: 'Admin' }).click()
  await expectToasts([`Mia Mate is now Admin. ${notUpdated}`])
  await page.clock.runFor(5000)
  await link(page, 'Tags').click()
  await expect(heading(page, 'Members')).toHaveCount(0)
  await expectToasts([])
  await page.goBack()
  await expect(heading(page, 'Members')).toBeVisible()
  await expectToasts([notUpdated])
})

for (const view of ['board', 'table']) {
  test(`a reload that a move in the ${view} cancels is not one that failed`, async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Olga Owner', `Tardy Moves ${view}`)
    const board = await createBoard(page, 'Baker', { Applied: ['Ann One'] })
    await open(page, board.replace('applicants', 'details'))
    await publishDraft(page)
    await open(page, `${board}?view=${view}`)
    // The list of people waits. The rest of the page does not.
    const held = Promise.withResolvers<void>()
    let waiting = 0
    await page.route('**/_serverFn/**', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      const response = await route.fetch()
      if ((await response.text()).includes('Ann One')) {
        waiting++
        await held.promise
      }
      // The page no longer wants the one that it cancelled.
      await route.fulfill({ response }).catch(() => {})
    })
    const main = page.locator('main')

    await closeJob(page)
    await expect(main.getByText('Closed', { exact: true })).toBeVisible()
    await expect.poll(() => waiting).toBe(1)
    await expect(toasts(page)).toHaveCount(0)
    await main
      .getByRole('button', { name: /^Move Ann One|stage of Ann One/ })
      .click()
    await page.getByRole('menuitem', { name: 'Interview' }).click()
    await expect(toasts(page)).toHaveText(['Job closed'])
    // The move asks for the list again.
    await expect.poll(() => waiting).toBe(2)
    held.resolve()
    await page.waitForLoadState('networkidle')
    await expect(toasts(page)).toHaveText(['Job closed'])
    await expect(main.getByText('Closed', { exact: true })).toBeVisible()
    await expect(
      view === 'table'
        ? button(page, 'Interview, stage of Ann One')
        : page.getByRole('region', { name: 'Interview' }).getByText('Ann One'),
    ).toBeVisible()
  })
}

test('without a connection, a page does not say that it is up to date', async ({
  page,
  context,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tardy Lines')
  const board = await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await open(page, board.replace('applicants', 'details'))
  await publishDraft(page)
  await open(page, board)
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'GET') return route.abort()
    const response = await route.fetch()
    await context.setOffline(true)
    await route.fulfill({ response })
  })
  await closeJob(page)
  await expect(toasts(page)).toHaveText([`Job closed. ${notUpdated}`])
  await expect(
    page.locator('main').getByText('Open', { exact: true }),
  ).toBeVisible()
})

test('a message that stays can be closed over an open dialog', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Tardy Dialogs')
  await createDraft(page, 'Baker', 'Bread')
  await queryDatabase(
    'open',
    `with mate as (
       insert into "user" (name, email)
       values ('Mia Mate', gen_random_uuid() || '@example.com')
       returning id
     ), joined as (
       insert into member (organization_id, user_id, role)
       select organization.id, mate.id, 'member'
       from mate, organization where organization.name = $1
       returning organization_id, user_id
     )
     insert into job_member (organization_id, job_id, user_id, role)
     select organization_id, job.id, user_id, 'can_review'
     from joined join job using (organization_id)`,
    ['Tardy Dialogs'],
  )
  await page.clock.install()
  await open(page, page.url())
  const team = page.getByRole('dialog', { name: 'Hiring team' })
  const role = team.getByRole('combobox', { name: 'Role of Mia Mate' })
  const close = toasts(page).getByRole('button', { name: 'Close message' })
  const openTeam = async () => {
    await page.getByRole('button', { name: /^Hiring team of / }).click()
    await expect(role).toBeVisible()
  }
  /** In the hiring team dialog, which stays open. */
  const failToUpdate = async () => {
    await role.click()
    await page.getByRole('option', { name: 'Can hire' }).click()
    // The page asks a few times before it gives up.
    await expect(async () => {
      await page.clock.runFor(1000)
      await expect(toasts(page)).toHaveText(
        [`Mia Mate now has the role Can hire. ${notUpdated}`],
        { timeout: 500 },
      )
    }).toPass()
  }
  const failAndLeave = async () => {
    await openTeam()
    await failToUpdate()
    await page.keyboard.press('Escape')
    await expect(team).toHaveCount(0)
  }

  await openTeam()
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'GET' ? route.abort() : route.fallback(),
  )
  await button(team, 'Invite someone new').click()
  const email = team.getByLabel('Email')
  // On a phone, the message lies on the dialog.
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 667 })
    await failToUpdate()
    await email.fill('')
    await email.pressSequentially('new.mate@')
    await close.click()
    await expect(toasts(page)).toHaveCount(0)
    await expect(team).toBeVisible()
    await expect(email).toBeFocused()
    await page.keyboard.type('example.com')
    await expect(email).toHaveValue('new.mate@example.com')
  }
  await page.setViewportSize({ width: 1280, height: 720 })
  // A press beside the dialog still closes it.
  await page.mouse.click(5, 5)
  await expect(team).toHaveCount(0)

  // With the keyboard, once the dialog is closed.
  await failAndLeave()
  await page.keyboard.press('Alt+KeyT')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(toasts(page)).toHaveCount(0)

  // Over the search, which keeps what is typed, and the focus.
  await failAndLeave()
  await button(page, 'Search').click()
  const field = page
    .getByRole('dialog', { name: 'Search' })
    .getByRole('combobox')
  await field.fill('Bak')
  await close.click()
  await expect(toasts(page)).toHaveCount(0)
  await expect(field).toHaveValue('Bak')
  await expect(field).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(field).toHaveCount(0)

  // Over a question.
  await failAndLeave()
  await button(page, 'More').click()
  await page.getByRole('menuitem', { name: 'Archive job' }).click()
  const confirmation = page.getByRole('alertdialog')
  await expect(confirmation).toBeVisible()
  await close.click()
  await expect(toasts(page)).toHaveCount(0)
  await expect(confirmation).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(confirmation).toHaveCount(0)
})
