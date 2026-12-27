import type { Page } from '@playwright/test'
import {
  addTeammate,
  createBoard,
  createDraft,
  expect,
  queryDatabase,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const kept =
  'Candidate added. Your team already had details for this person, and those were kept.'
const explanation =
  "Only people who can work with candidates on all of this person's jobs can change these details. Ask an owner or admin."

/** Creates a draft and adds someone to it by hand. Ends on the application. */
async function addToOwnDraft(
  page: Page,
  title: string,
  details: Record<string, string>,
) {
  await createDraft(page, title, 'Work')
  await page.getByRole('link', { name: 'Applicants', exact: true }).click()
  await page.getByRole('button', { name: 'Add candidate' }).first().click()
  const dialog = page.getByRole('dialog')
  for (const [label, value] of Object.entries(details)) {
    await dialog.getByLabel(label).fill(value)
  }
  await dialog.getByRole('button', { name: 'Add candidate' }).click()
  await expect(dialog).toHaveCount(0)
}

const editButton = (page: Page) =>
  page.getByRole('main').getByRole('button', { name: 'Edit details' })
/** Coming back to a tab reloads only what is more than a second old, so each
 * time in a test needs more `minutes`. */
async function comeBack(page: Page, minutes: number) {
  await page.clock.setFixedTime(Date.now() + minutes * 60_000)
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
}

/** Someone in the company applies for the job of a board. */
const apply = (board: string, name: string) =>
  queryDatabase(
    'open',
    `insert into application
       (organization_id, job_id, candidate_id, stage_id, origin)
     select job.organization_id, job.id, candidate.id, stage.id, 'applied'
     from job join candidate using (organization_id)
     join stage on stage.job_id = job.id and stage.kind = 'applied'
     where job.id = $1 and candidate.full_name = $2`,
    [board.split('/')[3]!, name],
  )

/** Changes the role of everyone on the job of a board, except its lead. */
const setRole = (board: string, role: string) =>
  queryDatabase(
    'open',
    `update job_member set role = $2 where job_id = $1 and role <> 'lead'`,
    [board.split('/')[3]!, role],
  )

/** Opens the page of someone on a board. */
async function openCandidate(page: Page, board: string, name: string) {
  await page.goto(board)
  await page.getByRole('link', { name }).click()
  await page
    .getByRole('link', {
      name: /^(Edit details and see|See) all applications$/,
    })
    .click()
  await expect(page).toHaveURL(/\/dashboard\/candidates\//)
}

const toast = (page: Page, text: string) =>
  page.locator('[data-sonner-toast]').getByText(text, { exact: true })

test('adding a known address does not change the details that other jobs show', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Shared Shelf')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await queryDatabase(
    'open',
    `update candidate set phone = '111' from application
     where candidate.id = candidate_id and job_id = $1`,
    [board.split('/')[3]!],
  )

  await addToOwnDraft(mia, 'Waiter', {
    'Full name': 'Someone Else',
    Email: 'ANN.ONE@example.com',
    Phone: '222',
    Location: 'Paris',
  })
  await expect(toast(mia, kept)).toBeVisible()
  await expect(mia.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  await mia
    .getByRole('link', { name: 'See all applications', exact: true })
    .click()
  await expect(mia.getByText(explanation)).toBeVisible()
  await expect(editButton(mia)).toHaveCount(0)
  await mia.setViewportSize({ width: 375, height: 800 })
  await expect(mia.getByText(explanation)).toBeVisible()
  expect(
    await mia.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375)

  await page.reload()
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByText('111', { exact: true })).toBeVisible()
  await expect(page.getByText('Paris').first()).toBeVisible()
  await expect(page.getByText('222')).toHaveCount(0)
})

test('someone who applies elsewhere can no longer be edited', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Late Change')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const board = await createBoard(page, 'Cook', {})
  await addToOwnDraft(mia, 'Waiter', {
    'Full name': 'Ann One',
    Email: 'ann@example.com',
  })
  await expect(toast(mia, 'Candidate added')).toBeVisible()
  await mia
    .getByRole('link', { name: 'Edit details and see all applications' })
    .click()
  await editButton(mia).click()
  const dialog = mia.getByRole('dialog')
  await dialog.getByLabel('Phone').fill('222')
  await apply(board, 'Ann One')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(toast(mia, explanation)).toBeVisible()
  await expect(dialog).toHaveCount(0)
  // The reload that closes the dialog does not say it again.
  await expect(toast(mia, explanation)).toHaveCount(1)
  await expect(editButton(mia)).toHaveCount(0)
  const details = mia.getByRole('main').getByText(explanation)
  await expect(details).toBeVisible()
  await expect(details.locator('..')).toBeFocused()
  await expect(mia.getByText('222')).toHaveCount(0)

  // The dialog stays closed when the right comes back.
  await shareJobs('Late Change')
  await comeBack(mia, 1)
  await expect(editButton(mia)).toBeVisible()
  await expect(dialog).toHaveCount(0)
})

test('the button has the focus after the edit dialog', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Focus Fern')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await openCandidate(page, board, 'Ann One')
  const button = editButton(page)
  const dialog = page.getByRole('dialog')

  const ways = {
    Escape: () => page.keyboard.press('Escape'),
    Cancel: () => dialog.getByRole('button', { name: 'Cancel' }).click(),
    'the cross': () => dialog.getByRole('button', { name: 'Close' }).click(),
    // Not page.mouse: that clicks before the dialog listens for it.
    'a click beside it': () =>
      page
        .locator('[data-slot="dialog-overlay"]')
        .click({ position: { x: 5, y: 5 } }),
  }
  for (const [way, close] of Object.entries(ways)) {
    await button.press('Enter')
    await expect(dialog.getByLabel('Full name')).toBeFocused()
    await close()
    await expect(dialog).toHaveCount(0)
    await expect(button, way).toBeFocused()
  }
})

test('a late answer leaves a dialog that was opened since alone', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Second Opening')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await openCandidate(page, board, 'Ann One')
  const button = editButton(page)
  const dialog = page.getByRole('dialog')
  // The name has a value from the start. Only an empty field follows by itself.
  const name = dialog.getByLabel('Full name')
  const phone = dialog.getByLabel('Phone')
  const location = dialog.getByLabel('Location')

  const held = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    await held.promise
    await route.continue()
  })
  await button.click()
  await name.fill('Ann Married')
  await phone.fill('222')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await button.click()
  await location.fill('Paris')
  held.resolve()
  await expect(toast(page, 'Details saved')).toBeVisible()
  await expect(name).toHaveValue('Ann Married')
  await expect(phone).toHaveValue('222')
  await expect(location).toHaveValue('Paris')
  await expect(location).toBeFocused()

  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(button).toBeFocused()
  const main = page.getByRole('main')
  await expect(main.getByText('222', { exact: true })).toBeVisible()
  await expect(main.getByText('Paris').first()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Ann Married' })).toBeVisible()
})

test('the edit dialog fits a short screen', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Short Screen')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await openCandidate(page, board, 'Ann One')
  await page.setViewportSize({ width: 375, height: 500 })
  const button = editButton(page)
  const dialog = page.getByRole('dialog')
  await button.press('Enter')
  await dialog.getByLabel('Phone').fill('222')
  // It zooms in when it opens.
  await expect(async () => {
    const box = (await dialog.boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.y + box.height).toBeLessThanOrEqual(500)
  }).toPass()
  const sizes = await dialog.evaluate((element) => ({
    hidden: element.scrollHeight - element.clientHeight,
    sideways: element.scrollWidth - element.clientWidth,
    page: document.documentElement.scrollWidth,
  }))
  expect(sizes.hidden).toBeGreaterThan(0)
  expect(sizes.sideways).toBe(0)
  expect(sizes.page).toBeLessThanOrEqual(375)
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(toast(page, 'Details saved')).toBeVisible()
  await expect(dialog).toHaveCount(0)
  await expect(button).toBeFocused()
  await expect(page.getByText('222', { exact: true })).toBeVisible()
})

test('the count above the applications does not tell a member about others', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Seen Seeds')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const waiter = await createBoard(page, 'Waiter', {
    Applied: ['Ann One', 'Bob Two'],
  })
  await shareJobs('Seen Seeds')
  const cook = await createBoard(page, 'Cook', {})
  await apply(cook, 'Ann One')

  const one = '1 application that you can see.'
  await openCandidate(mia, waiter, 'Bob Two')
  await expect(mia.getByText(one, { exact: true })).toBeVisible()
  await openCandidate(mia, waiter, 'Ann One')
  await expect(mia.getByText(one, { exact: true })).toBeVisible()
  await shareJobs('Seen Seeds')
  await mia.reload()
  await expect(
    mia.getByText('2 applications that you can see.', { exact: true }),
  ).toBeVisible()

  await openCandidate(page, waiter, 'Bob Two')
  await expect(
    page.getByText('1 job they applied for.', { exact: true }),
  ).toBeVisible()
  await openCandidate(page, waiter, 'Ann One')
  await expect(
    page.getByText('2 jobs they applied for.', { exact: true }),
  ).toBeVisible()
})

test('an edit dialog that closes because the right is lost says why', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Lost Lark')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const waiter = await createBoard(page, 'Waiter', { Applied: ['Ann One'] })
  await shareJobs('Lost Lark')
  const cook = await createBoard(page, 'Cook', {})
  await openCandidate(mia, waiter, 'Ann One')
  const button = editButton(mia)
  const dialog = mia.getByRole('dialog')
  const role = 'Your role on this job does not allow this.'

  await button.click()
  await dialog.getByLabel('Phone').fill('222')
  await apply(cook, 'Ann One')
  await comeBack(mia, 1)
  await expect(dialog).toHaveCount(0)
  await expect(toast(mia, explanation)).toHaveCount(1)
  await expect(button).toHaveCount(0)
  const details = mia.getByRole('main').getByText(explanation)
  await expect(details.locator('..')).toBeFocused()
  await expect(mia.getByText('222')).toHaveCount(0)

  // Without the dialog, nothing is said, and it does not open by itself.
  await shareJobs('Lost Lark')
  await comeBack(mia, 2)
  await expect(button).toBeVisible()
  await expect(dialog).toHaveCount(0)
  await setRole(waiter, 'can_review')
  await setRole(cook, 'can_review')
  await comeBack(mia, 3)
  await expect(button).toHaveCount(0)
  await expect(toast(mia, role)).toHaveCount(0)
  await setRole(waiter, 'full_access')
  await setRole(cook, 'full_access')
  await comeBack(mia, 4)
  await expect(button).toBeVisible()
  await expect(dialog).toHaveCount(0)

  // The page reloads while a save is on its way, which then is refused.
  await button.click()
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await mia.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'POST') await held
    await route.continue()
  })
  await dialog.getByLabel('Phone').fill('222')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await setRole(waiter, 'can_review')
  await setRole(cook, 'can_review')
  await comeBack(mia, 5)
  await expect(mia.getByText('Edit details', { exact: true })).toHaveCount(1)
  release()
  await expect(dialog).toHaveCount(0)
  await expect(toast(mia, role)).toHaveCount(1)
  await expect(mia.getByText('222')).toHaveCount(0)
})

test('an edit dialog says when the role no longer allows it', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Role Raven')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const board = await createBoard(page, 'Waiter', { Applied: ['Ann One'] })
  await shareJobs('Role Raven')
  await openCandidate(mia, board, 'Ann One')
  await editButton(mia).click()
  const dialog = mia.getByRole('dialog')
  await dialog.getByLabel('Phone').fill('222')
  await setRole(board, 'can_review')
  await comeBack(mia, 1)
  await expect(dialog).toHaveCount(0)
  await expect(
    toast(mia, 'Your role on this job does not allow this.'),
  ).toHaveCount(1)
  await expect(editButton(mia)).toHaveCount(0)
  await expect(
    mia.getByRole('main').locator('[tabindex="-1"]:focus'),
  ).toContainText('ann.one@example.com', { ignoreCase: true })
})
