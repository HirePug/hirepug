import type { Page } from '@playwright/test'
import {
  addCandidate,
  addTeammate,
  createBoard,
  chooseReason,
  createDraft,
  drag,
  expect,
  openTab,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const column = (page: Page, name: string) => page.getByRole('region', { name })
const card = (page: Page, name: string) =>
  page.getByRole('main').getByRole('listitem').filter({ hasText: name })
const section = (page: Page, title: string) =>
  page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: title, exact: true }) })

test('the team moves candidates on the board and in the table', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Pipeline Works')
  await createDraft(page, 'Plumber', 'Pipes')
  await addCandidate(page, 'Ada Lovelace', true)
  await expect(page.getByTitle('Resume of Ada Lovelace')).toBeVisible()
  await expect(
    page.getByText('Olga Owner added Ada Lovelace (Added by the team)'),
  ).toBeVisible()
  const back = page.getByRole('link', { name: 'Plumber' })
  await back.click()
  await addCandidate(page, 'Alan Turing')
  await back.click()

  // With the mouse.
  await drag(page, card(page, 'Ada'), column(page, 'Interview'))
  await expect(page.getByText('Ada Lovelace moved to Interview')).toBeVisible()
  await page.reload()
  await expect(column(page, 'Interview')).toContainText('Ada Lovelace')
  await expect(column(page, 'Applied 1')).toContainText('Alan Turing')

  // With the keyboard. The focus stays on the card.
  const menu = page.getByRole('button', { name: 'Move Alan Turing' })
  await expect(async () => {
    await menu.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('menu')).toBeVisible({ timeout: 500 })
  }).toPass()
  await page.keyboard.press('Enter')
  await expect(column(page, 'Screening 1')).toContainText('Alan Turing')
  await expect(menu).toBeFocused()
  await expect(page.getByText('Alan Turing moved to Screening')).toBeVisible()

  // Without a connection, the card goes back.
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  )
  await drag(page, card(page, 'Alan'), column(page, 'Offer'))
  await expect(column(page, 'Offer 0')).toBeVisible()
  await expect(column(page, 'Screening 1')).toContainText('Alan Turing')
  await page.unroute('**/_serverFn/**')

  await page.getByRole('link', { name: 'Ada Lovelace' }).click()
  await expect(
    page.getByText('Olga Owner moved Ada Lovelace from Applied to Interview'),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Mark hired' }).click()
  await expect(page.getByText('Moved to Hired')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Mark hired' })).toHaveCount(0)
  await page.getByLabel('Stage').click()
  await page.getByRole('option', { name: 'Offer' }).click()
  await expect(page.getByText('Moved to Offer')).toBeVisible()

  // Several at once.
  await back.click()
  const view = (name: string) =>
    page.getByRole('group', { name: 'View' }).getByRole('button', { name })
  await expect(view('Board')).toHaveAttribute('aria-pressed', 'true')
  await view('Table').click()
  await expect(view('Table')).toHaveAttribute('aria-pressed', 'true')
  await expect(view('Board')).toHaveAttribute('aria-pressed', 'false')
  await page.getByLabel('Select all on this page').check()
  await page.getByRole('button', { name: 'Move to…' }).click()
  await page.getByRole('menuitem', { name: 'Offer' }).click()
  await expect(
    page.getByText(/^1 of 2 candidates moved to Offer/),
  ).toBeVisible()
  await page.getByLabel('Select all on this page').check()
  await page.getByRole('button', { name: 'Reject…' }).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Reject', exact: true })
    .click()
  await expect(page.getByText('2 candidates rejected')).toBeVisible()
  await page.getByRole('link', { name: 'Rejected 2' }).click()
  await expect(page.getByRole('cell', { name: 'Rejected' })).toHaveCount(2)
  await view('Board').click()
  await expect(column(page, 'Applied 0')).toContainText(
    'New applicants show up here.',
  )
})

test('an Undo that fails can be tried again', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Second Tries')
  const board = await createBoard(page, 'Baker', {
    Applied: ['Ann One', 'Ben Two'],
  })
  const undo = page.getByRole('button', { name: 'Undo' })
  const problem = page.locator('[data-sonner-toast][data-type="error"]')
  const move = async (name: string, to: string, table = false) => {
    await page
      .getByRole('button', {
        name: table ? `stage of ${name}` : `Move ${name}`,
      })
      .click()
    await page.getByRole('menuitem', { name: to }).click()
  }
  /** Fails, then works. */
  const undoTwice = async (note: string) => {
    await expect(page.getByText(note)).toBeVisible()
    await expect(undo).toBeEnabled()
    await page.route('**/_serverFn/**', (route) => route.abort())
    await undo.click()
    await expect(problem.first()).toBeVisible()
    await expect(page.getByText(note)).toBeVisible()
    await expect(undo).toBeEnabled()
    await page.unroute('**/_serverFn/**')
    await undo.click()
    await expect(undo).toHaveCount(0)
  }
  const applied = page.getByRole('region', { name: 'Applied 2' })
  await page.waitForLoadState('networkidle')
  for (const [to, note] of [
    ['Offer', 'Ann One moved to Offer'],
    ['Reject', 'Ann One rejected'],
    ['Hired', 'Ann One is hired!'],
  ] as const) {
    await move('Ann One', to)
    await undoTwice(note)
    await expect(applied).toContainText('Ann One')
  }

  // Someone else is moved while the Undo is on its way.
  await move('Ann One', 'Offer')
  await expect(undo).toBeEnabled()
  let fail = () => {}
  const failing = new Promise<void>((resolve) => (fail = resolve))
  let posts = 0
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() !== 'POST' || ++posts > 1)
      return route.continue()
    await failing
    await route.abort()
  })
  await undo.click()
  await move('Ben Two', 'Screening')
  fail()
  await expect(page.getByText('Ben Two moved to Screening')).toBeVisible()
  await expect(page.getByText('Ann One moved to Offer')).toHaveCount(0)
  await expect(undo).toBeEnabled()
  await page.unroute('**/_serverFn/**')

  for (const [table, to] of [
    [`${board}?view=table`, 'Interview'],
    ['/dashboard/candidates', 'Interview'],
  ] as const) {
    await page.goto(table)
    await page.waitForLoadState('networkidle')
    await move('Ann One', to, true)
    await undoTwice(`Ann One moved to ${to}`)
    await expect(
      page.getByRole('button', { name: 'stage of Ann One' }),
    ).toHaveText('Offer')
  }
})

test('a rejected candidate is found again, and can come back', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Second Chances')
  await createDraft(page, 'Baker', 'Bread')
  await addCandidate(page, 'Rosa Rye')
  await page.getByRole('link', { name: 'Baker' }).click()
  await addCandidate(page, 'Wanda Wheat')

  await page.getByRole('button', { name: 'Reject…' }).click()
  await chooseReason(page, 'Missing skills')
  await page.getByLabel('Details').fill('No sourdough')
  // Without a connection, nothing typed is lost.
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  )
  const reject = page.getByRole('button', { name: 'Reject', exact: true })
  await reject.click()
  await expect(
    page.locator('[data-sonner-toast][data-type="error"]'),
  ).toBeVisible()
  await expect(page.getByLabel('Details')).toHaveValue('No sourdough')
  await page.unroute('**/_serverFn/**')
  await reject.click()
  await expect(
    page.getByText('Owner rejected Wanda Wheat: Missing skills: No sourdough'),
  ).toBeVisible()

  await page.getByRole('link', { name: 'Candidates' }).click()
  const row = (name: string) => page.getByRole('row', { name })
  await expect(row('Rosa Rye')).toBeVisible()
  await page.getByLabel('Status').selectOption('Rejected')
  await expect(row('Rosa Rye')).toHaveCount(0)
  await expect(row('Wanda Wheat')).toContainText('Baker')
  await page.reload()
  await expect(row('Rosa Rye')).toHaveCount(0)
  await page.getByLabel('Status').selectOption('')
  await page.getByLabel('Job', { exact: true }).selectOption('Baker')
  await page.getByLabel('Search by name or email').fill('rosa')
  await expect(row('Wanda Wheat')).toHaveCount(0)
  await page.getByLabel('Search by name or email').fill('wanda')
  await page.getByRole('link', { name: 'Wanda Wheat' }).click()

  await page.getByRole('button', { name: 'Edit details' }).click()
  await page.getByLabel('Location').fill('Bern')
  await page.getByLabel('Website').fill('wheat.example')
  await page.getByRole('button', { name: 'Save' }).click()
  // In the header and in the details.
  await expect(
    page.getByRole('definition').filter({ hasText: 'Bern' }),
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'wheat.example' }),
  ).toHaveAttribute('href', 'https://wheat.example')
  await page.getByRole('link', { name: 'Baker' }).click()
  await page.getByRole('button', { name: 'Re-qualify' }).click()
  await expect(page.getByRole('button', { name: 'Mark hired' })).toBeVisible()
  await expect(
    page.getByText('Owner put Wanda Wheat back in the pipeline'),
  ).toBeVisible()
})

test.describe('two teammates', () => {
  // India has no clock changes, so tomorrow at 10:00 is always 04:30 UTC.
  test.use({ timezoneId: 'Asia/Kolkata' })

  test('evaluate, write notes and share an interview', async ({
    page,
    browser,
  }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Two Opinions')
    // Their computer is in another time zone.
    const mate = await addTeammate(page, browser, 'Mia Mate', 'UTC')
    await createDraft(page, 'Judge', 'Decide')
    await shareJobs('Two Opinions')
    await addCandidate(page, 'Carla Case')
    await mate.goto(page.url())

    await page.getByLabel('Strong yes').check()
    await page.getByLabel('Comment').fill('Fair')
    await page.getByRole('button', { name: 'Save evaluation' }).click()
    await expect(page.getByText('1 × Strong yes')).toBeVisible()
    await openTab(page, 'Notes')
    await page.getByLabel('Add a note').fill('First line\nSecond line')
    await page.getByRole('button', { name: 'Add note' }).click()
    await expect(page.getByText('First line')).toBeVisible()
    await expect(page.getByLabel('Add a note')).toHaveValue('')

    // The other person starts with an empty form, not with Olga's.
    await mate.reload()
    await expect(mate.getByText('Olga Owner: Strong yes')).toBeVisible()
    await expect(mate.getByRole('radio', { checked: true })).toHaveCount(0)
    await expect(mate.getByLabel('Comment')).toHaveValue('')
    await openTab(mate, 'Notes')
    await expect(mate.getByText('First line')).toBeVisible()
    await expect(mate.getByRole('button', { name: 'Edit note' })).toHaveCount(0)
    await expect(mate.getByRole('button', { name: 'Delete note' })).toHaveCount(
      0,
    )
    await mate.getByRole('button', { name: 'Save evaluation' }).click()
    await expect(mate.getByText('Choose a rating.')).toBeVisible()
    await mate.getByLabel('No', { exact: true }).check()
    await mate.getByRole('button', { name: 'Save evaluation' }).click()
    await expect(mate.getByText('1 × No, 1 × Strong yes')).toBeVisible()
    await expect(mate.getByText('Olga Owner: Strong yes')).toBeVisible()

    await page.getByRole('button', { name: 'Edit note' }).click()
    await page.getByRole('textbox', { name: 'Edit note' }).fill('Changed')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByText('First line')).toHaveCount(0)
    await expect(page.getByText('Changed')).toBeVisible()
    await openTab(page, 'Activity')

    const tomorrow = new Date(Date.now() + 86_400_000)
    const date = tomorrow.toISOString().slice(0, 10)
    const shown = tomorrow.toLocaleDateString('en-GB', {
      dateStyle: 'medium',
      timeZone: 'UTC',
    })
    await page.getByRole('button', { name: 'Add interview' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Date', { exact: true }).fill(date)
    await dialog.getByLabel('Start time').fill('10:00')
    await expect(dialog.getByLabel('Olga Owner')).toBeChecked()
    await dialog.getByLabel('Mia Mate').check()
    await dialog.getByLabel(/meeting link/).fill('https://meet.example/court')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(section(page, 'Timeline')).toContainText(
      `Olga Owner scheduled an interview for ${shown}, 10:00`,
    )

    await page.getByRole('link', { name: 'Home' }).click()
    await mate.goto('/dashboard')
    await expect(page.getByText(/^10:00 – /)).toBeVisible()
    await expect(mate.getByText(/^04:30 – /)).toBeVisible()
    await expect(
      mate.getByRole('link', { name: 'Join video call with Carla Case' }),
    ).toHaveAttribute('href', 'https://meet.example/court')

    // Editing starts from the time in the zone it was entered in.
    await mate.getByRole('link', { name: 'Carla Case', exact: true }).click()
    await section(mate, 'Interviews')
      .getByRole('button', { name: 'Edit' })
      .click()
    await expect(mate.getByLabel('Start time')).toHaveValue('10:00')
    await mate.getByLabel('Start time').fill('12:00')
    await mate.getByRole('button', { name: 'Save' }).click()
    await expect(section(mate, 'Interviews')).toContainText(`${shown}, 06:30`)
    await mate.getByRole('button', { name: 'Mark completed' }).click()
    await expect(section(mate, 'Interviews')).toContainText('Completed')
    await page.reload()
    await expect(page.getByText('No interviews coming up')).toBeVisible()
  })
})
