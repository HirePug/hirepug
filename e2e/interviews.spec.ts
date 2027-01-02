import type { Locator, Page } from '@playwright/test'
import {
  addTeammate,
  createBoard,
  expect,
  expectConfirmedFocus,
  holdSending,
  loseAnswer,
  openTab,
  queryDatabase,
  signIn,
  signUpWithCompany,
  test,
  watchFocus,
} from './fixtures.ts'

const wrong = 'Something went wrong. Please try again.'
const notSaved = `The interview with Ann One was not saved. ${wrong}`
const notUpdated =
  'This page could not be updated. Reload it to see the change.'
const changedMeanwhile =
  'This interview has changed in the meantime. Check the details. If you save again, this version replaces the newer one.'
const outdated = `Interview saved. ${notUpdated}`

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
  const email = await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  return email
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

/** A teammate changes the length of all interviews. */
const setMinutes = (page: Page, to: string) =>
  queryDatabase(
    'open',
    'update interview set duration_minutes = $2 where application_id = $1',
    [page.url().split('/').at(-1)!, to],
  )

/** A teammate changes only the time zone of all interviews. The length says when
 * the page has it. */
const setZone = (page: Page, zone: string, length: string) =>
  queryDatabase(
    'open',
    `update interview set time_zone = $2, duration_minutes = $3
     where application_id = $1`,
    [page.url().split('/').at(-1)!, zone, length],
  )

/** Lets the page load nothing, until the function that it returns says so. */
async function cutReloads(page: Page) {
  let works = false
  await page.route('**/_serverFn/**', (route) =>
    works || route.request().method() !== 'GET'
      ? route.fallback()
      : route.abort(),
  )
  return (next = true) => {
    works = next
  }
}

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
    await expect(toasts(page).getByText(notUpdated)).toHaveCount(0)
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
  const letLoad = await cutReloads(page)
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
  await expect(toasts(page)).toHaveText([outdated])
  // It says why, once.
  await button(page, 'Close message').click()
  await expect(toasts(page)).toHaveCount(0)
  for (const key of ['Enter', 'Space']) {
    await edit.press(key)
    await expect(toasts(page)).toHaveText([notUpdated])
    await expect(edit).toBeFocused()
  }
  await page.clock.runFor(10_000)
  await expect(toasts(page)).toHaveText([notUpdated])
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
  letLoad()
  await page.getByRole('link', { name: 'Reports', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible()
  // Nothing here is from before the change.
  await expect(toasts(page)).toHaveCount(0)
  letLoad(false)
  await page.goBack()
  await expect(row(page, 'First')).toContainText('60 minutes')
  await expect(edit).toHaveAttribute('aria-disabled', 'true')
  await expect(async () => {
    await page.clock.runFor(1000)
    await edit.click({ force: true })
    await expect(toasts(page)).toHaveText([notUpdated], { timeout: 500 })
  }).toPass()

  letLoad()
  await comeBack(page, async () => {
    await page.clock.runFor(2000)
    await expect(row(page, 'First')).toContainText('45 minutes', {
      timeout: 500,
    })
  })
  await expect(planned(page)).toHaveCount(3)
  await expect(toasts(page)).toHaveCount(0)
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
    // It comes back a moment after the dialog is gone.
    await expect(button(row(page, 'First'), 'Edit')).toBeFocused()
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
    await expect(question.getByRole('button')).toHaveText([
      'Keep it',
      'Cancel interview',
    ])
    await button(question, 'Keep it').click()
    await expect(question).toHaveCount(0)
    expect((await saved(page))[0]).toMatchObject({ status: 'scheduled' })
  }
  await button(row(page, 'First'), 'Mark completed').click()
  await expect(row(page, 'First')).toContainText('Completed')
})

test('an interview whose answer was lost is edited with what was saved', async ({
  page,
}) => {
  await page.clock.install()
  await openPerson(page, 'Lost Talks')
  await plan(page, 'First')
  await expect(async () => {
    await page.clock.runFor(1000)
    await expect(toasts(page)).toHaveCount(0, { timeout: 500 })
  }).toPass()
  const edit = button(planned(page), 'Edit')
  const letLoad = await cutReloads(page)
  await loseAnswer(page, 'durationMinutes')
  await edit.click()
  await minutes(page).fill('45')
  await save(page).click()
  await expect(dialog(page).getByRole('alert')).not.toBeEmpty()
  await expect(save(page)).toBeEnabled()
  await expect(minutes(page)).toHaveValue('45')
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await expect(edit).toBeFocused()
  await expect(edit).toHaveAttribute('aria-disabled', 'true')
  await expect(async () => {
    await page.clock.runFor(1000)
    await edit.press('Enter')
    await expect(toasts(page)).toHaveText([notUpdated], { timeout: 500 })
  }).toPass()
  await expect(dialog(page)).toHaveCount(0)
  expect(await saved(page)).toMatchObject([{ duration_minutes: 45 }])

  letLoad()
  await comeBack(page, async () => {
    await page.clock.runFor(2000)
    await expect(planned(page)).toContainText('45 minutes', { timeout: 500 })
  })
  await expect(toasts(page)).toHaveCount(0)
  await edit.click()
  await expect(minutes(page)).toHaveValue('45')
})

test('an interview is completed or canceled once', async ({ page }) => {
  await openPerson(page, 'Hasty Talks')
  await plan(page, 'First')
  await plan(page, 'Second', '2099-01-04')
  const question = page.getByRole('alertdialog')
  const names = ['Edit', 'Mark completed', 'Cancel interview']
  for (const [note, pressed, done] of [
    ['First', 'Mark completed', 'Completed'],
    ['Second', 'Cancel interview', 'Canceled'],
  ] as const) {
    await expect(toasts(page)).toHaveCount(0, { timeout: 15_000 })
    const { release } = await holdSending(page)
    await button(row(page, note), pressed).click()
    if (pressed === 'Cancel interview')
      await button(question, 'Cancel interview').click()
    await expect(question).toHaveCount(0)
    await expect(button(row(page, note), pressed)).toBeFocused()
    for (const name of names) {
      const one = button(row(page, note), name)
      await expect(one).toHaveAttribute('aria-disabled', 'true')
      // Forced, as it is disabled.
      await one.click({ force: true })
      await expect(one).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(question).toHaveCount(0)
      await expect(dialog(page)).toHaveCount(0)
    }
    await expect(toasts(page)).toHaveCount(0)
    if (note === 'First') {
      // The other one is free.
      await button(row(page, 'Second'), 'Edit').click()
      await expect(notes(page)).toHaveValue('Second')
      await page.keyboard.press('Escape')
      await expect(dialog(page)).toHaveCount(0)
    }
    release()
    await expect(row(page, note)).toContainText(done)
    await expect(toasts(page)).toHaveText([`Interview ${done.toLowerCase()}`])
    await expect(row(page, note).getByRole('button')).toHaveCount(0)
  }

  // After a failure they work again.
  await plan(page, 'Third', '2099-01-03')
  await expect(toasts(page)).toHaveCount(0, { timeout: 15_000 })
  const { fail } = await holdSending(page)
  const complete = button(row(page, 'Third'), 'Mark completed')
  await complete.press('Enter')
  await expect(complete).toHaveAttribute('aria-disabled', 'true')
  fail()
  await expect(toasts(page)).toHaveCount(1)
  await expect(complete).toHaveAttribute('aria-disabled', 'false')
  await expect(complete).toBeFocused()
})

test('an open interview follows what a teammate changes', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Shared Talks')
  await addTeammate(page, browser, 'Mia Mate')
  await queryDatabase(
    'open',
    `update member set role = 'admin' from organization
     where organization.id = organization_id and name = $1 and role = 'member'`,
    ['Shared Talks'],
  )
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  await plan(page, 'First')
  const box = (name: string | RegExp) =>
    dialog(page).getByRole('checkbox', { name })
  const zone = dialog(page).getByLabel('Time zone')
  // A name that not every browser lists: the menu has it only while it is chosen.
  await queryDatabase(
    'open',
    `update interview set time_zone = 'Asia/Kolkata' where application_id = $1`,
    [page.url().split('/').at(-1)!],
  )
  await page.reload({ waitUntil: 'networkidle' })
  await button(planned(page), 'Edit').click()
  await notes(page).fill('Typed')
  await expect(box('Mia Mate')).not.toBeChecked()
  await expect(box(/^Email the candidate/)).not.toBeChecked()

  await queryDatabase(
    'open',
    `with changed as (
       update interview set duration_minutes = 30, notes = 'Theirs',
         location_or_link = 'Room 2', time_zone = 'Asia/Tokyo', invites_sent = 1,
         starts_at = '2099-02-03 04:15Z'
       where application_id = $1 returning id, organization_id
     )
     insert into interview_interviewer (interview_id, organization_id, user_id)
     select changed.id, changed.organization_id, "user".id
     from changed join member on member.organization_id = changed.organization_id
       join "user" on "user".id = member.user_id and "user".name = $2`,
    [page.url().split('/').at(-1)!, 'Mia Mate'],
  )
  await comeBack(page, () =>
    expect(minutes(page)).toHaveValue('30', { timeout: 500 }),
  )
  await expect(notes(page)).toHaveValue('Typed')
  await expect(notes(page)).toBeFocused()
  await expect(dialog(page).getByLabel('Date', { exact: true })).toHaveValue(
    '2099-02-03',
  )
  await expect(dialog(page).getByLabel('Start time')).toHaveValue('13:15')
  await expect(zone).toHaveValue('Asia/Tokyo')
  await expect(dialog(page).getByLabel(/^Meeting link/)).toHaveValue('Room 2')
  await expect(box('Olga Owner')).toBeChecked()
  await expect(box('Mia Mate')).toBeChecked()
  await expect(box(/^Email the candidate/)).toBeChecked()

  // What was chosen here stays.
  await zone.selectOption('Europe/Paris')
  await box('Olga Owner').uncheck()
  await box(/^Email the candidate/).uncheck()
  await queryDatabase(
    'open',
    `update interview set duration_minutes = 35, time_zone = 'America/Lima'
     where application_id = $1`,
    [page.url().split('/').at(-1)!],
  )
  await comeBack(page, () =>
    expect(minutes(page)).toHaveValue('35', { timeout: 500 }),
  )
  await expect(zone).toHaveValue('Europe/Paris')
  await expect(box('Olga Owner')).not.toBeChecked()
  await expect(box(/^Email the candidate/)).not.toBeChecked()
  await save(page).click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await saved(page)).toMatchObject([
    { duration_minutes: 35, notes: 'Typed' },
  ])
  await expect(planned(page)).toContainText('35 minutes with Mia Mate')
})

test('an interview that a teammate changed is not written over unseen', async ({
  page,
}) => {
  await openPerson(page, 'Crossed Talks')
  await plan(page, 'First')
  await expect(toasts(page)).toHaveCount(0, { timeout: 15_000 })
  const edit = button(planned(page), 'Edit')
  await edit.click()
  await notes(page).fill('Typed')
  await setMinutes(page, '30')
  await save(page).click()
  await expect(dialog(page).getByRole('alert')).toHaveText(changedMeanwhile)
  await expect(toasts(page)).toHaveCount(0)
  await expect(minutes(page)).toHaveValue('30')
  await expect(notes(page)).toHaveValue('Typed')
  expect(await saved(page)).toMatchObject([
    { duration_minutes: 30, notes: 'First' },
  ])
  await save(page).click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await saved(page)).toMatchObject([
    { duration_minutes: 30, notes: 'Typed' },
  ])

  // With the dialog closed before the answer.
  await expect(toasts(page)).toHaveCount(0, { timeout: 15_000 })
  const release = await holdSave(page)
  await edit.click()
  await notes(page).fill('Typed again')
  await saveAndLeave(page)
  await setMinutes(page, '20')
  release()
  await expect(toasts(page)).toHaveText([
    'The interview with Ann One was not saved. It has changed in the meantime.',
  ])
  await expect(planned(page)).toContainText('20 minutes')
  expect(await saved(page)).toMatchObject([
    { duration_minutes: 20, notes: 'Typed' },
  ])
})

test('the message that a page could not be updated comes back with the page', async ({
  page,
}) => {
  test.slow()
  await page.clock.install()
  const email = await openPerson(page, 'Returning Talks')
  await plan(page, 'First')
  const person = page.url()
  const expectToasts = (texts: string[]) =>
    expect(async () => {
      await page.clock.runFor(1000)
      await expect(toasts(page)).toHaveText(texts, { timeout: 500 })
    }).toPass()
  /** A page that shows nothing of an interview, and is in memory. */
  const openProfile = async () => {
    await page.getByRole('button', { name: /account menu$/ }).click()
    await page.getByRole('menuitem', { name: 'My profile' }).click()
    await expect(
      page.getByRole('heading', { name: 'My profile' }),
    ).toBeVisible()
  }
  const goBack = async () => {
    await page.goBack()
    await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  }
  const close = button(page, 'Close message')
  const change = async (length: string) => {
    await button(planned(page), 'Edit').click()
    await minutes(page).fill(length)
    await save(page).click()
    await expectToasts([outdated])
    // Long enough to read what was done.
    await page.clock.runFor(5000)
  }
  await openProfile()
  await page.waitForLoadState('networkidle')
  await goBack()
  await expectToasts([])

  const letLoad = await cutReloads(page)
  await change('45')
  await openProfile()
  await expectToasts([])
  await goBack()
  await expect(planned(page)).toContainText('60 minutes')
  await expectToasts([notUpdated])
  await page.clock.runFor(15_000)
  await expect(toasts(page)).toHaveText([notUpdated])

  // Closed, it stays closed here, and comes back the next time.
  await close.click()
  await expectToasts([])
  await page.clock.runFor(15_000)
  await expect(toasts(page)).toHaveCount(0)
  await openProfile()
  await page.clock.runFor(15_000)
  await expect(toasts(page)).toHaveCount(0)
  await goBack()
  await expectToasts([notUpdated])

  // Nothing is said when the page can be loaded again, not even for a moment.
  await openProfile()
  await expectToasts([])
  await page.evaluate(() => {
    new MutationObserver(() => {
      if (document.querySelector('[data-sonner-toast]'))
        document.body.dataset.sawMessage = ''
    }).observe(document.body, { childList: true, subtree: true })
  })
  letLoad()
  await goBack()
  await expect(planned(page)).toContainText('45 minutes')
  await page.clock.runFor(15_000)
  await expect(page.locator('body')).not.toHaveAttribute('data-saw-message')

  // A page that is left before its reload has failed.
  letLoad(false)
  await button(planned(page), 'Edit').click()
  await minutes(page).fill('50')
  await save(page).click()
  await expect
    .poll(async () => (await saved(page))[0]?.duration_minutes)
    .toBe(50)
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await openProfile()
  await expectToasts(['Interview saved'])
  await expectToasts([])
  await goBack()
  await expectToasts([notUpdated])

  // Not for whoever signs in next.
  await page.getByRole('button', { name: /account menu$/ }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(page).toHaveURL(/sign-in/)
  await signIn(page, email)
  await expect(page).toHaveURL(/dashboard/)
  await page.goto(person, { waitUntil: 'networkidle' })
  await expect(planned(page)).toContainText('50 minutes')
  await page.clock.runFor(15_000)
  await expect(toasts(page)).toHaveCount(0)
})

test('an interview whose answer was lost is saved again from its dialog', async ({
  page,
}) => {
  test.slow()
  await openPerson(page, 'Repeated Talks')
  await plan(page, 'First')
  await cutReloads(page)
  await loseAnswer(page, 'durationMinutes')
  await button(planned(page), 'Edit').click()
  await minutes(page).fill('45')
  await notes(page).fill('Typed')
  // All of it is compared with what is stored.
  await dialog(page).getByLabel('Type').selectOption('Phone call')
  await dialog(page).getByLabel('Instructions (optional)').fill('Be near it')
  await dialog(page).getByLabel('Invite the candidate').uncheck()
  await save(page).click()
  await expect(dialog(page).getByRole('alert')).not.toBeEmpty()
  expect(await saved(page)).toMatchObject([
    { duration_minutes: 45, notes: 'Typed' },
  ])
  await notes(page).fill('Typed on')
  await save(page).click()
  await expect(dialog(page)).toHaveCount(0, { timeout: 20_000 })
  await expect(toasts(page)).toHaveText([outdated])
  expect(await saved(page)).toMatchObject([
    { duration_minutes: 45, notes: 'Typed on' },
  ])
  expect(
    await queryDatabase(
      'open',
      `select location_type, instructions, include_candidate from interview
       where application_id = $1`,
      [page.url().split('/').at(-1)!],
    ),
  ).toEqual([
    {
      location_type: 'phone',
      instructions: 'Be near it',
      include_candidate: false,
    },
  ])
})

test('many saves that do not arrive keep what was sent before', async ({
  page,
}) => {
  test.slow()
  await openPerson(page, 'Stubborn Talks')
  await plan(page, 'First')
  const sent: string[] = []
  let arrives = true
  await page.route('**/_serverFn/**', (route) => {
    const body = route.request().postData()
    if (arrives || !body?.includes('durationMinutes')) return route.fallback()
    sent.push(body)
    return route.abort()
  })
  /** What is in the notes of the save itself, and then of the earlier ones. */
  const tries = () => sent.at(-1)!.match(/Try \d+\./g)!
  const press = async () => {
    const { length } = sent
    await save(page).click()
    await expect.poll(() => sent.length).toBe(length + 1)
    await expect(save(page)).toBeEnabled()
  }
  const allow = await cutReloads(page)

  // With the version that was stored, and with a newer one.
  for (const text of ['Typed', 'Typed on']) {
    arrives = true
    await loseAnswer(page, 'durationMinutes')
    await button(planned(page), 'Edit').click()
    await notes(page).fill('Typed')
    await save(page).click()
    await expect(dialog(page).getByRole('alert')).not.toBeEmpty()
    expect(await saved(page)).toMatchObject([{ notes: 'Typed' }])
    arrives = false
    await notes(page).fill(text)
    for (let n = 0; n < 21; n++) await press()
    arrives = true
    await save(page).click()
    await expect(dialog(page)).toHaveCount(0, { timeout: 20_000 })
    await expect(toasts(page)).toHaveText([outdated])
    expect(await saved(page)).toMatchObject([{ notes: text }])
    allow()
    await page.reload({ waitUntil: 'networkidle' })
    allow(false)
  }

  // Different versions: only the newest 20 before this one, each of them once.
  arrives = false
  await button(planned(page), 'Edit').click()
  for (let n = 1; n <= 23; n++) {
    await notes(page).fill(`Try ${n}.`)
    await press()
  }
  const from = (first: number) =>
    Array.from({ length: 20 }, (_, n) => `Try ${first + n}.`)
  expect(tries()).toEqual(['Try 23.', ...from(3)])
  await press()
  expect(tries()).toEqual(['Try 23.', ...from(4)])
  // One that was sent before is now the newest.
  await notes(page).fill('Try 10.')
  await press()
  await press()
  expect(tries()).toEqual([
    'Try 10.',
    ...from(4).filter((text) => text !== 'Try 10.'),
    'Try 10.',
  ])
})

test('an interview that a teammate changed says when the newer version is not there', async ({
  page,
}) => {
  test.slow()
  const alert = dialog(page).getByRole('alert')
  const notLoaded =
    'This interview has changed in the meantime, and the newer version could not be loaded. Nothing was saved. Try Save again in a moment.'
  await openPerson(page, 'Hidden Talks')
  await plan(page, 'First')
  await expect(toasts(page)).toHaveCount(0, { timeout: 15_000 })
  const letLoad = await cutReloads(page)
  await button(planned(page), 'Edit').click()
  await notes(page).fill('Typed')
  await setMinutes(page, '30')
  const theirs = [{ duration_minutes: 30, notes: 'First' }]
  // Each time, as it may be another version by then.
  for (const text of ['Typed', 'Typed on']) {
    await notes(page).fill(text)
    await save(page).click()
    await expect(save(page)).toBeDisabled()
    // The page asks a few times before it gives up.
    await expect(save(page)).toBeEnabled({ timeout: 20_000 })
    await expect(alert).toHaveText(notLoaded)
    await expect(alert).toBeInViewport()
    await expect(notes(page)).toHaveValue(text)
    expect(await saved(page)).toMatchObject(theirs)
  }
  letLoad()
  await save(page).click()
  await expect(alert).toHaveText(changedMeanwhile)
  await expect(minutes(page)).toHaveValue('30')
  await expect(notes(page)).toHaveValue('Typed on')
  expect(await saved(page)).toMatchObject(theirs)
  await save(page).click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await saved(page)).toMatchObject([
    { duration_minutes: 30, notes: 'Typed on' },
  ])

  // With the dialog closed before the answer.
  await expect(toasts(page)).toHaveCount(0, { timeout: 15_000 })
  const release = await holdSave(page)
  await button(planned(page), 'Edit').click()
  await notes(page).fill('Typed again')
  await saveAndLeave(page)
  await setMinutes(page, '20')
  letLoad(false)
  release()
  await expect(toasts(page)).toHaveText(
    [
      'The interview with Ann One was not saved. It has changed in the meantime.',
    ],
    { timeout: 20_000 },
  )
})

test('the time zone of an open interview is never one that nobody chose', async ({
  page,
}) => {
  await openPerson(page, 'Moving Talks')
  await plan(page, 'First')
  const stored = () =>
    queryDatabase<{ time_zone: string; starts_at: Date }>(
      'open',
      'select time_zone, starts_at from interview where application_id = $1',
      [page.url().split('/').at(-1)!],
    )
  const [{ starts_at } = { starts_at: new Date() }] = await stored()
  const zone = dialog(page).getByLabel('Time zone')
  const change = async (to: string, length: string) => {
    await setZone(page, to, length)
    await comeBack(page, () =>
      expect(minutes(page)).toHaveValue(length, { timeout: 500 }),
    )
  }
  await button(planned(page), 'Edit').click()
  await expect(zone.locator('[value="US/Eastern"]')).toHaveCount(0)
  await change('US/Eastern', '30')
  await expect(zone).toHaveValue('US/Eastern')
  await change('Asia/Tokyo', '35')
  await expect(zone).toHaveValue('Asia/Tokyo')
  await notes(page).fill('Typed')
  await save(page).click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await saved(page)).toMatchObject([{ notes: 'Typed' }])
  expect(await stored()).toEqual([{ time_zone: 'Asia/Tokyo', starts_at }])

  // What was chosen here stays, also when it is a name that is not listed.
  await button(planned(page), 'Edit').click()
  await change('US/Eastern', '40')
  await change('Asia/Tokyo', '45')
  await zone.selectOption('US/Eastern')
  await change('US/Pacific', '50')
  await expect(zone).toHaveValue('US/Eastern')
  await change('Europe/Paris', '55')
  await expect(zone).toHaveValue('US/Eastern')
  await save(page).click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await stored()).toMatchObject([{ time_zone: 'US/Eastern' }])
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
