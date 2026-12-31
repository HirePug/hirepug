import type { Locator, Page } from '@playwright/test'
import {
  createBoard,
  expect,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const wrong = 'Something went wrong. Please try again.'
const notSaved = `The interview with Ann One was not saved. ${wrong}`

const button = (at: Page | Locator, name: string) =>
  at.getByRole('button', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog')
const save = (page: Page) => button(dialog(page), 'Save')
const notes = (page: Page) => dialog(page).getByLabel('Notes (optional)')
const minutes = (page: Page) => dialog(page).getByLabel('Length in minutes')
const add = (page: Page) => button(page, 'Add interview')
const planned = (page: Page) =>
  page.locator('#interviews').getByRole('listitem')
const toasts = (page: Page) => page.locator('[data-sonner-toast]')

/** Holds the next save of an interview. The function it returns lets it work, or
 * fail. */
async function holdSave(page: Page) {
  const held = Promise.withResolvers<boolean>()
  let caught = false
  await page.route('**/_serverFn/**', async (route) => {
    if (caught || !route.request().postData()?.includes('durationMinutes'))
      return route.fallback()
    caught = true
    await ((await held.promise)
      ? route.continue()
      : route.fulfill({ status: 500 }))
  })
  return (works = true) => held.resolve(works)
}

/** Fills in the open dialog. */
async function fill(page: Page, note: string, date = '2099-01-05') {
  await dialog(page).getByLabel('Date', { exact: true }).fill(date)
  await dialog(page).getByLabel('Start time').fill('14:00')
  await notes(page).fill(note)
}

async function plan(page: Page, note: string, date?: string) {
  await add(page).click()
  await fill(page, note, date)
  await save(page).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(planned(page).filter({ hasText: note })).toBeVisible()
}

/** Saves, and closes the dialog before the answer. */
async function saveAndLeave(page: Page) {
  await save(page).click()
  await expect(save(page)).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
}

async function openPerson(page: Page, company: string) {
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
}

test('a new interview that is saved late leaves the next dialog alone', async ({
  page,
}) => {
  await openPerson(page, 'Belated Talks')
  for (const works of [false, true]) {
    const release = await holdSave(page)
    await add(page).click()
    await fill(page, 'First')
    await saveAndLeave(page)
    await add(page).click()
    await fill(page, 'Second')
    release(works)
    await expect(
      toasts(page).getByText(works ? 'Interview saved' : notSaved),
    ).toBeVisible()
    await expect(notes(page)).toHaveValue('Second')
    await expect(notes(page)).toBeFocused()
    await expect(dialog(page).getByRole('alert')).toHaveCount(0)
    await expect(page.locator('#interviews li')).toHaveCount(works ? 1 : 0)
    if (!works) await page.keyboard.press('Escape')
  }
  await save(page).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(planned(page)).toHaveCount(2)
})

test('an interview that is not saved says so after its dialog has closed', async ({
  page,
}) => {
  await openPerson(page, 'Unsaved Talks')
  let release = await holdSave(page)
  await add(page).click()
  await fill(page, 'First')
  await saveAndLeave(page)
  release(false)
  await expect(toasts(page)).toHaveText([notSaved])
  await expect(planned(page)).toHaveCount(0)

  // With the dialog open, only the dialog says it.
  await expect(toasts(page)).toHaveCount(0, { timeout: 15_000 })
  release = await holdSave(page)
  await add(page).click()
  await fill(page, 'First')
  await save(page).click()
  release(false)
  await expect(dialog(page).getByRole('alert')).toHaveText(wrong)
  await expect(toasts(page)).toHaveCount(0)
  await save(page).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(toasts(page)).toHaveText(['Interview saved'])
  await expect(toasts(page)).toHaveCount(0, { timeout: 15_000 })

  // On another page.
  release = await holdSave(page)
  await button(planned(page), 'Edit').click()
  await saveAndLeave(page)
  await page.getByRole('link', { name: 'Reports', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible()
  release(false)
  await expect(toasts(page)).toHaveText([notSaved])
})

test('an interview cannot be edited while it is being saved', async ({
  page,
}) => {
  await openPerson(page, 'Patient Talks')
  await plan(page, 'First')
  await plan(page, 'Second', '2099-01-04')
  const edit = button(planned(page).filter({ hasText: 'First' }), 'Edit')
  for (const works of [false, true]) {
    const release = await holdSave(page)
    await edit.click()
    await expect(minutes(page)).toHaveValue('60')
    await minutes(page).fill('45')
    // The list then has another order.
    await dialog(page).getByLabel('Date', { exact: true }).fill('2099-01-03')
    await saveAndLeave(page)
    await expect(edit).toBeFocused()
    await expect(edit).toHaveAttribute('aria-disabled', 'true')
    await page.keyboard.press('Enter')
    await expect(dialog(page)).toHaveCount(0)
    // The other one is free.
    const other = button(planned(page).filter({ hasText: 'Second' }), 'Edit')
    await other.click()
    await expect(notes(page)).toHaveValue('Second')
    await page.keyboard.press('Escape')
    await expect(other).toBeFocused()
    await edit.focus()

    release(works)
    await expect(edit).toHaveAttribute('aria-disabled', 'false')
    await expect(edit).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(minutes(page)).toHaveValue(works ? '45' : '60')
    await page.keyboard.press('Escape')
  }
})

test('the focus goes back to what opened the dialog of an interview', async ({
  page,
}) => {
  await openPerson(page, 'Focused Talks')
  await plan(page, 'First')
  await plan(page, 'Second', '2099-01-04')
  const edit = button(planned(page).nth(1), 'Edit')
  for (const opener of [add(page), edit]) {
    for (const close of ['Escape', 'Cancel', 'Close', 'Save']) {
      await opener.focus()
      await page.keyboard.press('Enter')
      await expect(dialog(page)).toBeVisible()
      // Before the others, so that "Second" stays the last one.
      if (close === 'Save') await fill(page, 'Changed', '2099-01-01')
      if (close === 'Escape') await page.keyboard.press('Escape')
      else await button(dialog(page), close).click()
      await expect(dialog(page)).toHaveCount(0)
      await expect(opener).toBeFocused()
    }
  }

  // A teammate completes it meanwhile.
  await edit.click()
  await queryDatabase(
    'open',
    `update interview set status = 'completed' where application_id = $1`,
    [page.url().split('/').at(-1)!],
  )
  // Coming back to a tab reloads what is more than a second old.
  await expect(async () => {
    await page.evaluate(() =>
      window.dispatchEvent(new Event('visibilitychange')),
    )
    await expect(
      page.locator('#interviews li').getByText('Completed', { exact: true }),
    ).toHaveCount(3, { timeout: 500 })
  }).toPass()
  await expect(dialog(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(add(page)).toBeFocused()
})
