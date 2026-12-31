import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import {
  addTeammate,
  createBoard,
  expect,
  openTab,
  queryDatabase,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const shared =
  'Teammates you mention are notified, unless they turned that off.'
const hidden =
  'Only you, the job lead, owners and admins see this. Nobody else is notified when you mention them.'
const willShare =
  'Everyone who can see this application will see this note. Teammates you mention are notified if they were not yet, unless they turned that off.'
const cream = 'rgb(255, 240, 217)'

const notes = (page: Page) =>
  page.getByRole('tabpanel', { name: 'Notes' }).getByRole('listitem')
const text = (page: Page) => page.getByLabel('Add a note')
const edited = (page: Page) => page.getByRole('textbox', { name: 'Edit note' })
/** The form for a new note, or the one for editing. */
const formOf = (page: Page, form: 'new' | 'edit') =>
  page.locator('form').filter({
    has: page.getByRole('button', {
      name: form === 'new' ? 'Add note' : 'Save',
      exact: true,
    }),
  })
const toggle = (page: Page, form: 'new' | 'edit' = 'new') =>
  formOf(page, form).getByRole('switch', { name: 'Private note', exact: true })
const cancel = (page: Page) =>
  page.getByRole('button', { name: 'Cancel', exact: true })
const scrollsSideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)

test('only the author, the job lead, owners and admins see a private note', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Hushed Notes')
  const cem = await addTeammate(page, browser, 'Cem Writer')
  const dan = await addTeammate(page, browser, 'Dan Lead')
  const eve = await addTeammate(page, browser, 'Eve Mate')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await shareJobs('Hushed Notes')
  for (const [name, role] of [
    ['Olga Owner', 'full_access'],
    ['Dan Lead', 'lead'],
  ] as const) {
    await queryDatabase(
      'open',
      `update job_member set role = $3 from "user", organization
       where "user".id = user_id and "user".name = $2
       and organization.id = organization_id and organization.name = $1`,
      ['Hushed Notes', name, role],
    )
  }
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  const address = page.url()

  await cem.goto(address)
  await openTab(cem, 'Notes')
  await expect(
    cem.getByText(
      'Everyone who can see this application sees these, except private notes.',
    ),
  ).toBeVisible()
  await expect(cem.getByText(shared)).toBeVisible()
  await text(cem).fill('Asks too much')
  await toggle(cem).click()
  await expect(cem.getByText(hidden)).toBeVisible()
  await cem.getByRole('button', { name: 'Add note' }).click()
  await expect(text(cem)).toHaveValue('')
  await expect(toggle(cem)).not.toBeChecked()
  const expectPrivate = async (viewer: Page) => {
    await expect(notes(viewer)).toContainText('Asks too much')
    await expect(notes(viewer).getByText('Private')).toBeVisible()
    await expect(notes(viewer).locator('svg')).toHaveCount(1)
    await expect(notes(viewer)).toHaveCSS('background-color', cream)
  }
  await expectPrivate(cem)
  await cem.reload()
  await openTab(cem, 'Notes')
  await expectPrivate(cem)

  for (const viewer of [dan, page]) {
    await viewer.goto(address)
    await openTab(viewer, 'Notes')
    await expectPrivate(viewer)
    for (const name of ['Edit note', 'Delete note']) {
      await expect(viewer.getByRole('button', { name })).toHaveCount(0)
    }
  }
  await eve.goto(address)
  await openTab(eve, 'Activity')
  // Nothing else happened to this person.
  await expect(eve.getByRole('tabpanel', { name: 'Activity' })).toHaveText('')
  await openTab(eve, 'Notes')
  await expect(eve.getByText('No notes yet.')).toBeVisible()

  // Canceling changes nothing.
  await cem.getByRole('button', { name: 'Edit note' }).click()
  await expect(toggle(cem, 'edit')).toBeChecked()
  await expect(toggle(cem)).not.toBeChecked()
  await toggle(cem, 'edit').click()
  await cem.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expectPrivate(cem)

  // When saving fails, everything stays as it was.
  await cem.getByRole('button', { name: 'Edit note' }).click()
  await toggle(cem, 'edit').click()
  await edited(cem).fill('Asks a lot')
  await cem.route('**/_serverFn/**', (route) => route.abort())
  await cem.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(formOf(cem, 'edit').getByRole('alert')).not.toBeEmpty()
  await expect(edited(cem)).toHaveValue('Asks a lot')
  await expect(toggle(cem, 'edit')).not.toBeChecked()
  await cem.unroute('**/_serverFn/**')
  await cem.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(edited(cem)).toHaveCount(0)
  await expect(notes(cem)).toContainText('Asks a lot')
  await expect(notes(cem).getByText('Private')).toHaveCount(0)
  await expect(notes(cem)).not.toHaveCSS('background-color', cream)
  await eve.reload()
  await openTab(eve, 'Notes')
  await expect(notes(eve)).toContainText('Asks a lot')
})

test('the switch works with the keyboard, on a phone and in both forms', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Hushed Keys')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  const long = 'Wolfeschlegelsteinhausenbergerdorffsen'
  await queryDatabase(
    'open',
    `update "user" set name = $2 from member, organization
     where "user".id = user_id and organization.id = organization_id
     and organization.name = $1`,
    ['Hushed Keys', long],
  )
  await page.setViewportSize({ width: 375, height: 700 })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await openTab(page, 'Notes')

  const check = async (form: 'new' | 'edit', field = text(page)) => {
    const box = formOf(page, form)
    await field.fill('Asks too much')
    await page.keyboard.press('Shift+Tab')
    await expect(toggle(page, form)).toBeFocused()
    await expect(
      box.locator('label').filter({ has: page.getByRole('switch') }),
    ).toHaveCSS('outline-style', 'solid')
    // One ring, which the text field does not cover.
    const ring = (await box
      .locator('label')
      .filter({ has: page.getByRole('switch') })
      .boundingBox())!
    expect(ring.y + ring.height).toBeLessThanOrEqual(
      (await field.boundingBox())!.y,
    )
    await expect(toggle(page, form)).not.toHaveCSS(
      'box-shadow',
      /0px 0px 0px 3px/,
    )
    await expect(box).not.toHaveCSS('background-color', cream)
    const { y } = (await toggle(page, form).boundingBox())!
    await page.keyboard.press('Space')
    await expect(toggle(page, form)).toBeChecked()
    await expect(field).toHaveAccessibleDescription(hidden)
    await expect(box).toHaveCSS('background-color', cream)
    // The switch stays under the pointer.
    expect((await toggle(page, form).boundingBox())!.y).toBeCloseTo(y, 0)
    await openTab(page, 'Emails')
    await openTab(page, 'Notes')
    await expect(field).toHaveValue('Asks too much')
    await expect(toggle(page, form)).toBeChecked()
    expect(await scrollsSideways(page)).toBe(false)
    // Nor do the buttons make the form wider than its tab.
    const panel = page.getByRole('tabpanel', { name: 'Notes' })
    expect(
      await panel.evaluate((tab) => tab.scrollWidth <= tab.clientWidth),
    ).toBe(true)
    const { violations } = await new AxeBuilder({ page })
      .include('[role=tabpanel][data-state=active]')
      .analyze()
    expect(violations).toEqual([])
  }
  await check('new')
  await page.getByRole('button', { name: 'Add note' }).click()
  await expect(notes(page)).toContainText(long)
  await expect(notes(page).getByText('Private')).toBeVisible()
  await expect(page.getByText(shared)).toBeVisible()
  expect(await scrollsSideways(page)).toBe(false)

  await page.getByRole('button', { name: 'Edit note' }).click()
  await expect(edited(page)).toHaveAccessibleDescription(hidden)
  await toggle(page, 'edit').click()
  await expect(edited(page)).toHaveAccessibleDescription(willShare)
  await check('edit', edited(page))

  await page.getByRole('link', { name: /see all applications/ }).click()
  await expect(
    page.getByText(
      'The download has everything about this person, including your team’s notes, also private ones, and reviews. If it has reviews that are still hidden from you, the timeline will say that you downloaded them. Read it before you pass it on.',
    ),
  ).toBeVisible()
})

test('nothing in the form changes while a note is being saved', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Hushed Saves')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await openTab(page, 'Notes')

  let release = () => {}
  const saveSlowly = async (form: 'new' | 'edit', field = text(page)) => {
    const held = new Promise<void>((done) => (release = done))
    await page.route('**/_serverFn/**', async (route) => {
      await held
      await route.continue()
    })
    await formOf(page, form)
      .getByRole('button', { name: form === 'new' ? 'Add note' : 'Save' })
      .click()
    await expect(field).toBeDisabled()
    await expect(toggle(page, form)).toBeDisabled()
    await expect(
      formOf(page, form).getByRole('button', { name: 'Mention' }),
    ).toBeDisabled()
    if (form === 'edit') await expect(cancel(page)).toBeDisabled()
    await toggle(page, form).click({ force: true })
    release()
    await page.unrouteAll({ behavior: 'wait' })
  }
  await text(page).fill('Shared words')
  await saveSlowly('new')
  await expect(notes(page)).toContainText('Shared words')
  await expect(notes(page).getByText('Private')).toHaveCount(0)
  // Ready for the next one.
  await expect(text(page)).toBeFocused()
  await expect(text(page)).toHaveValue('')

  await page.getByRole('button', { name: 'Edit note' }).click()
  // A shared note says nothing until the switch is on.
  await expect(edited(page)).toHaveAccessibleDescription('')
  await toggle(page, 'edit').click()
  await saveSlowly('edit', edited(page))
  await expect(edited(page)).toHaveCount(0)
  await expect(page.getByText('Note saved').first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Edit note' })).toBeFocused()
  await expect(notes(page).getByText('Private')).toBeVisible()

  // Not when they went to another field meanwhile.
  await text(page).fill('More words')
  await page.route('**/_serverFn/**', async (route) => {
    await new Promise((done) => setTimeout(done, 500))
    await route.continue()
  })
  await page.getByRole('button', { name: 'Add note' }).click()
  await page.getByRole('button', { name: 'Add interview' }).focus()
  await expect(notes(page)).toHaveCount(2)
  await expect(text(page)).toHaveValue('')
  await expect(
    page.getByRole('button', { name: 'Add interview' }),
  ).toBeFocused()
  await page.unrouteAll({ behavior: 'wait' })
})

test('after a failed save of a note, Enter tries again', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Hushed Failures')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await openTab(page, 'Notes')

  const check = async (form: 'new' | 'edit', field: Locator) => {
    const box = formOf(page, form)
    const save = box.getByRole('button', {
      name: form === 'new' ? 'Add note' : 'Save',
    })
    await field.fill(`Words of ${form}`)

    // Someone who went to another control stays there.
    const held = Promise.withResolvers<void>()
    await page.route('**/_serverFn/**', async (route) => {
      await held.promise
      await route.abort()
    })
    await save.press('Enter')
    await expect(field).toBeDisabled()
    await page.getByRole('button', { name: 'Add interview' }).focus()
    held.resolve()
    await expect(box.getByRole('alert')).not.toBeEmpty()
    await expect(save).toBeEnabled()
    await expect(
      page.getByRole('button', { name: 'Add interview' }),
    ).toBeFocused()

    const failed = page.waitForEvent('requestfailed')
    await save.press('Enter')
    await failed
    await expect(save).toBeEnabled()
    await expect(save).toBeFocused()
    await expect(box.getByRole('alert')).not.toBeEmpty()
    await expect(field).toHaveValue(`Words of ${form}`)
    return async () => {
      await page.unrouteAll({ behavior: 'wait' })
      await page.keyboard.press('Enter')
      await expect(notes(page)).toContainText(`Words of ${form}`)
    }
  }
  await (
    await check('new', text(page))
  )()

  const edit = page.getByRole('button', { name: 'Edit note' })
  await edit.click()
  await check('edit', edited(page))
  await cancel(page).click()
  await expect(edited(page)).toHaveCount(0)
  await expect(notes(page)).toContainText('Words of new')
  await page.unrouteAll({ behavior: 'wait' })

  await edit.click()
  await (
    await check('edit', edited(page))
  )()
  await expect(edited(page)).toHaveCount(0)
  await expect(edit).toBeFocused()
})

test('"Write a note." makes room for who sees the note', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Hushed Hints')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await openTab(page, 'Notes')

  const check = async (
    form: 'new' | 'edit',
    field: Locator,
    [off, on]: [string, string],
  ) => {
    const box = formOf(page, form)
    const fail = async () => {
      await field.fill('')
      await box
        .getByRole('button', { name: form === 'new' ? 'Add note' : 'Save' })
        .click()
      await expect(field).toBeFocused()
      await expect(field).toHaveAccessibleDescription('Write a note.')
    }
    await fail()
    await page.keyboard.press('a')
    await expect(field).toHaveAccessibleDescription(off)
    await fail()
    await box.getByRole('button', { name: 'Mention' }).click()
    await page.getByRole('menuitem', { name: '@team' }).click()
    await expect(field).toHaveAccessibleDescription(off)
    await expect(field).toBeFocused()
    await fail()
    await toggle(page, form).click()
    await expect(field).toHaveAccessibleDescription(on)
    await expect(field).not.toHaveAttribute('aria-invalid')
  }
  await check('new', text(page), [shared, hidden])
  await text(page).fill('Asks too much')
  await page.getByRole('button', { name: 'Add note' }).click()
  await page.getByRole('button', { name: 'Edit note' }).click()
  await check('edit', edited(page), [hidden, willShare])
})

test('the buttons of a private note are beside the name', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Ownerly', 'Hushed Rows')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await openTab(page, 'Notes')
  await text(page).fill('Asks too much')
  await toggle(page).click()
  await page.getByRole('button', { name: 'Add note' }).click()

  const row = notes(page)
  const middle = async (what: Locator) => {
    const { y, height } = (await what.boundingBox())!
    return y + height / 2
  }
  const name = await middle(row.getByText('Olga Ownerly'))
  for (const button of ['Edit note', 'Delete note']) {
    const at = await middle(row.getByRole('button', { name: button }))
    expect(Math.abs(at - name)).toBeLessThan(3)
  }
})
