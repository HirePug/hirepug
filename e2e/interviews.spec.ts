import type { Locator, Page } from '@playwright/test'
import {
  createBoard,
  expect,
  expectConfirmedFocus,
  openTab,
  queryDatabase,
  signUpWithCompany,
  test,
  watchFocus,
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

const row = (page: Page, note: string) =>
  planned(page).filter({ hasText: note })
/** Also behind an open dialog. */
const status = (page: Page, text: string) =>
  page.locator('#interviews li').getByText(text, { exact: true })

/** A teammate changes the status of an interview, or of all without a note. */
const setInterview = (page: Page, to: string, note = '') =>
  queryDatabase(
    'open',
    `update interview set status = $2
     where application_id = $1 and notes like $3 || '%'`,
    [page.url().split('/').at(-1)!, to, note],
  )

/** What the database has, the first planned one first. */
const saved = (page: Page) =>
  queryDatabase<{ duration_minutes: number; notes: string; status: string }>(
    'open',
    `select duration_minutes, notes, status from interview
     where application_id = $1 order by created_at`,
    [page.url().split('/').at(-1)!],
  )

/** Coming back to a tab reloads what is more than a second old. */
const comeBack = (page: Page, isUpdated: () => Promise<void>) =>
  expect(async () => {
    await page.evaluate(() =>
      window.dispatchEvent(new Event('visibilitychange')),
    )
    await isUpdated()
  }).toPass()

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
      // Each its own start, or their order is random. "Second" stays the second.
      if (close === 'Save')
        await fill(
          page,
          'Changed',
          opener === edit ? '2099-01-02' : '2099-01-01',
        )
      if (close === 'Escape') await page.keyboard.press('Escape')
      else await button(dialog(page), close).click()
      await expect(dialog(page)).toHaveCount(0)
      await expect(opener).toBeFocused()
    }
  }

  // A teammate completes it meanwhile.
  await edit.click()
  await setInterview(page, 'completed')
  await comeBack(page, () =>
    expect(status(page, 'Completed')).toHaveCount(3, { timeout: 500 }),
  )
  await expect(dialog(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(add(page)).toBeFocused()
})

test('an interview is not edited with old values after a reload that fails', async ({
  page,
}) => {
  test.slow()
  await page.clock.install()
  await openPerson(page, 'Outdated Talks')
  await plan(page, 'First')
  await plan(page, 'Second', '2099-01-04')
  const edit = button(row(page, 'First'), 'Edit')
  let loads = false
  await page.route('**/_serverFn/**', (route) =>
    loads || route.request().method() !== 'GET'
      ? route.fallback()
      : route.abort(),
  )
  const outdated =
    'Interview saved. This page could not be updated. Reload it to see the change.'
  /** The page asks a few times before it gives up. */
  const expectOutdated = () =>
    expect(async () => {
      await page.clock.runFor(1000)
      await expect(toasts(page)).toHaveText([outdated], { timeout: 500 })
      await expect(dialog(page)).toHaveCount(0, { timeout: 500 })
    }).toPass()

  await edit.click()
  await minutes(page).fill('45')
  await save(page).click()
  await expectOutdated()
  await page.clock.runFor(10_000)
  await expect(toasts(page)).toHaveText([outdated])
  expect((await saved(page))[0]).toMatchObject({ duration_minutes: 45 })
  await expect(edit).toBeFocused()
  await expect(edit).toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Enter')
  await expect(dialog(page)).toHaveCount(0)
  // These write no old values.
  for (const name of ['Mark completed', 'Cancel interview']) {
    await expect(button(row(page, 'First'), name)).toHaveAttribute(
      'aria-disabled',
      'false',
    )
  }
  await button(row(page, 'Second'), 'Edit').click()
  await expect(notes(page)).toHaveValue('Second')
  await page.keyboard.press('Escape')

  // A new one.
  await add(page).click()
  await fill(page, 'Third', '2099-01-03')
  await save(page).click()
  await expectOutdated()
  expect(await saved(page)).toHaveLength(3)
  await expect(planned(page)).toHaveCount(2)

  // The same after another page.
  loads = true
  await page.getByRole('link', { name: 'Reports', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible()
  loads = false
  await page.goBack()
  await expect(row(page, 'First')).toContainText('60 minutes')
  await expect(edit).toHaveAttribute('aria-disabled', 'true')

  loads = true
  await comeBack(page, async () => {
    await page.clock.runFor(2000)
    await expect(row(page, 'First')).toContainText('45 minutes', {
      timeout: 500,
    })
  })
  await expect(planned(page)).toHaveCount(3)
  await expect(edit).toHaveAttribute('aria-disabled', 'false')
  await edit.click()
  await expect(minutes(page)).toHaveValue('45')
  await notes(page).fill('First, again')
  await save(page).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(toasts(page)).toHaveText(['Interview saved'])
  expect((await saved(page))[0]).toMatchObject({
    duration_minutes: 45,
    notes: 'First, again',
  })
})

test('the buttons go away when a teammate closed the interview before a save', async ({
  page,
}) => {
  const refused = 'This interview is no longer scheduled.'
  await openPerson(page, 'Finished Talks')
  await plan(page, 'First')
  await plan(page, 'Second', '2099-01-04')
  await expect(toasts(page)).toHaveCount(0, { timeout: 15_000 })

  await button(row(page, 'First'), 'Edit').click()
  await notes(page).fill('Typed')
  await setInterview(page, 'completed', 'First')
  await save(page).click()
  await expect(dialog(page).getByRole('alert')).toHaveText([refused])
  await expect(status(page, 'Completed')).toHaveCount(1)
  await expect(toasts(page)).toHaveCount(0)
  await expect(notes(page)).toHaveValue('Typed')
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await expect(row(page, 'First').getByRole('button')).toHaveCount(0)
  await expect(add(page)).toBeFocused()

  // With the dialog closed before the answer.
  const release = await holdSave(page)
  await button(row(page, 'Second'), 'Edit').click()
  await saveAndLeave(page)
  await setInterview(page, 'completed', 'Second')
  release()
  await expect(toasts(page)).toHaveText([
    `The interview with Ann One was not saved. ${refused}`,
  ])
  await expect(row(page, 'Second').getByRole('button')).toHaveCount(0)
  await expect(row(page, 'Second')).toContainText('Completed')
  await expect(row(page, 'Second')).toBeFocused()
})

test('an interview is not completed or canceled while it is being saved', async ({
  page,
}) => {
  await openPerson(page, 'Unhurried Talks')
  await plan(page, 'First')
  await plan(page, 'Second', '2099-01-04')
  await plan(page, 'Third', '2099-01-03')
  const question = page.getByRole('alertdialog')
  const names = ['Mark completed', 'Cancel interview']
  for (const [works, other] of [
    [false, 'Second'],
    [true, 'Third'],
  ] as const) {
    await expect(toasts(page)).toHaveCount(0, { timeout: 15_000 })
    const release = await holdSave(page)
    await button(row(page, 'First'), 'Edit').click()
    await saveAndLeave(page)
    for (const name of names) {
      const pressed = button(row(page, 'First'), name)
      await expect(pressed).toHaveAttribute('aria-disabled', 'true')
      // Forced, as it is disabled.
      await pressed.click({ force: true })
      await expect(pressed).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(question).toHaveCount(0)
      await expect(pressed).toBeFocused()
    }
    await expect(toasts(page)).toHaveCount(0)

    await button(row(page, other), 'Cancel interview').click()
    await expect(question).toBeVisible()
    await page.keyboard.press('Escape')
    await button(row(page, other), 'Mark completed').click()
    await expect(row(page, other)).toContainText('Completed')
    expect((await saved(page))[0]).toMatchObject({ status: 'scheduled' })

    release(works)
    await expect(
      toasts(page).getByText(works ? 'Interview saved' : notSaved),
    ).toBeVisible()
    for (const name of names) {
      await expect(button(row(page, 'First'), name)).toHaveAttribute(
        'aria-disabled',
        'false',
      )
    }
    await button(row(page, 'First'), 'Cancel interview').click()
    await expect(question).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(question).toHaveCount(0)
  }
  await button(row(page, 'First'), 'Mark completed').click()
  await expect(row(page, 'First')).toContainText('Completed')
})

test('the focus stays at an interview that is completed', async ({ page }) => {
  await watchFocus(page)
  await openPerson(page, 'Finished Focus')
  await plan(page, 'First')
  await plan(page, 'Second', '2099-01-04')
  await button(row(page, 'First'), 'Mark completed').press('Enter')
  await expect(row(page, 'First')).toContainText('Completed')
  await expectConfirmedFocus(row(page, 'First'))
  await page.keyboard.press('Tab')
  await expect(button(row(page, 'Second'), 'Edit')).toBeFocused()

  // By a teammate.
  for (const name of ['Edit', 'Mark completed', 'Cancel interview']) {
    await button(row(page, 'Second'), name).focus()
    await setInterview(page, 'completed', 'Second')
    await comeBack(page, () =>
      expect(status(page, 'Completed')).toHaveCount(2, { timeout: 500 }),
    )
    await expectConfirmedFocus(row(page, 'Second'))
    await setInterview(page, 'scheduled', 'Second')
    await comeBack(page, () =>
      expect(status(page, 'Completed')).toHaveCount(1, { timeout: 500 }),
    )
  }

  // With the focus somewhere else.
  await openTab(page, 'Notes')
  const note = page
    .getByRole('tabpanel', { name: 'Notes' })
    .getByRole('textbox')
  await note.fill('She asked')
  await setInterview(page, 'completed', 'Second')
  await comeBack(page, () =>
    expect(status(page, 'Completed')).toHaveCount(2, { timeout: 500 }),
  )
  await expect(note).toBeFocused()
  await expect(note).toHaveValue('She asked')
})
