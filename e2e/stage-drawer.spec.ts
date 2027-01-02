import type { Locator, Page, Route } from '@playwright/test'
import {
  addTeammate,
  chooseReason,
  closeStage,
  comeBack,
  createBoard,
  expect,
  holdFading,
  holdScripts,
  holdSending,
  openStage,
  pressOnceAsked,
  queryDatabase,
  reasonField,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const button = (at: Page | Locator, name: string) =>
  at.getByRole('button', { name, exact: true })
const row = (page: Page) =>
  page.getByRole('group', { name: 'Stages', exact: true })
const drawer = (page: Page) => page.locator('[data-stage-drawer]')
const current = (page: Page) => row(page).locator('[aria-current=step]')
/** The part of a stage under "Reviews" on the page. */
const part = (page: Page, name: string) =>
  page.getByRole('group', { name, exact: true })
const chips = (at: Locator) => at.getByText(/^\d+ × /)
const verdict = (at: Page | Locator, name: string) =>
  at.getByRole('radio', { name, exact: true })
const trait = (at: Page | Locator, name: string) =>
  at.getByRole('group', { name, exact: true })
const star = (at: Page | Locator, name: string, stars: number) =>
  trait(at, name).getByRole('radio', {
    name: stars === 1 ? '1 star' : `${stars} stars`,
    exact: true,
  })
const takeaways = (page: Page) => page.getByLabel('Takeaways (optional)')
const menu = (page: Page) => page.getByLabel('Scorecard', { exact: true })
const defaultQuestion = (page: Page) =>
  page.getByRole('group', {
    name: 'Set this scorecard as the default for this stage?',
  })
const question = 'You have unsaved changes. Leave without saving?'
const screening = ['Motivation', 'Communication', 'Relevant experience']
const skills = ['Job knowledge', 'Problem solving', 'Quality of work']

/** Opens a page once React is ready. */
const open = (page: Page, path: string) =>
  page.goto(path, { waitUntil: 'networkidle' })

/** Gives a stage traits, as a teammate does meanwhile. */
const setTraits = (company: string, traits: string[], stage = 'Screening') =>
  queryDatabase(
    'open',
    `update stage set scorecard = string_to_array($2, '|')
     from organization where organization.id = organization_id
       and organization.name = $1 and stage.name = $3`,
    [company, traits.join('|'), stage],
  )

/** Changes the role of everyone but the lead. */
const setRole = (company: string, role: string) =>
  queryDatabase(
    'open',
    `update job_member set role = $2 from organization
     where organization.id = organization_id and organization.name = $1
       and role <> 'lead'`,
    [company, role],
  )

/** A company with one candidate, on the page. Returns the address. */
async function openCandidate(page: Page, company: string, at = 'Screening') {
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Cook', { [at]: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  return page.url()
}

/** Counts the questions about unsaved changes, and answers them. */
function watchQuestions(page: Page) {
  const answers = { leave: false, asked: [] as string[] }
  page.on('dialog', (dialog) => {
    answers.asked.push(
      dialog.type() === 'confirm' ? dialog.message() : dialog.type(),
    )
    return answers.leave ? dialog.accept() : dialog.dismiss()
  })
  return answers
}

const wouldAskOnReload = (page: Page) =>
  page.evaluate(
    () =>
      !window.dispatchEvent(new Event('beforeunload', { cancelable: true })),
  )

async function submit(page: Page, choice: string) {
  await verdict(page, choice).check()
  // The note of an earlier review can still be there.
  await page.locator('[data-sonner-toast]').evaluateAll((shown) => {
    for (const note of shown) note.setAttribute('data-before', '')
  })
  await button(page, 'Submit review').click()
  await expect(
    page
      .locator('[data-sonner-toast]:not([data-before])')
      .getByText('Review submitted'),
  ).toBeVisible()
}

test('the row opens a stage, and moves nobody', async ({ page }) => {
  const address = await openCandidate(page, 'Row Of Stages')
  await expect(row(page).getByRole('button')).toHaveText([
    'Applied',
    'Screening',
    'Interview',
    'Offer',
    'Hired',
  ])
  await expect(current(page)).toHaveText('Screening')
  const interview = await openStage(page, 'Interview')
  await expect(
    interview.getByRole('heading', { name: 'Interview' }),
  ).toBeFocused()
  await expect(interview.getByText('No reviews yet.')).toBeVisible()
  await expect(takeaways(page)).toHaveCount(0)
  // Only where the candidate is.
  for (const name of ['Advance to next stage', 'Reject…']) {
    await expect(button(interview, name)).toHaveCount(0)
  }
  for (const close of ['Escape', 'Close', 'beside']) {
    if (close === 'Escape') await page.keyboard.press('Escape')
    else if (close === 'Close') await button(page, 'Close').click()
    else await page.mouse.click(20, 300)
    await expect(drawer(page)).toHaveCount(0)
    await expect(button(row(page), 'Interview')).toBeFocused()
    await openStage(page, 'Interview')
  }
  await page.reload()
  await expect(current(page)).toHaveText('Screening')
  await expect(drawer(page)).toHaveCount(0)

  // Not before the scripts of the page have run.
  const release = await holdScripts(page)
  await page.goto(address, { waitUntil: 'commit' })
  await expect(button(row(page), 'Offer')).toBeDisabled()
  await expect(button(page, 'Add review for Screening')).toBeDisabled()
  await release()
  await openStage(page, 'Offer')
})

test('a stage that the candidate has left can still get a review', async ({
  page,
}) => {
  await openCandidate(page, 'Late Thoughts', 'Offer')
  await expect(part(page, 'Interview')).toHaveCount(0)
  const interview = await openStage(page, 'Interview')
  await button(interview, 'Add review').click()
  await expect(verdict(interview, 'Strong no')).toBeFocused()
  await submit(page, 'Yes')
  await expect(button(interview, 'Edit')).toBeFocused()
  await closeStage(page)
  await expect(chips(part(page, 'Interview'))).toHaveText(['1 × Yes'])
  await expect(button(row(page), 'Interview')).toBeFocused()
  await button(page, 'Open reviews for Interview').click()
  await expect(interview.getByText('Olga Owner: Yes')).toBeVisible()
  await closeStage(page)
  await expect(button(page, 'Open reviews for Interview')).toBeFocused()
})

test('closing saves a draft first, and asks when that fails', async ({
  page,
}) => {
  const address = await openCandidate(page, 'Hasty Closing')
  await open(page, address)
  const answers = watchQuestions(page)
  await button(page, 'Add review for Screening').click()
  const saving = await holdSending(page)
  await takeaways(page).fill('Typed and gone')
  await button(page, 'Close').click()
  await expect(page.getByText('Saving draft…')).toBeVisible()
  await expect(drawer(page)).toBeVisible()
  saving.release()
  await expect(drawer(page)).toHaveCount(0)
  await expect(button(page, 'Continue review for Screening')).toBeFocused()
  expect(answers.asked).toEqual([])
  await page.reload()
  await button(page, 'Continue review for Screening').click()
  await expect(takeaways(page)).toHaveValue('Typed and gone')

  const failing = await holdSending(page)
  failing.fail()
  await takeaways(page).fill('Never saved')
  await page.keyboard.press('Escape')
  await expect.poll(() => answers.asked).toEqual([question])
  await expect(takeaways(page)).toHaveValue('Never saved')
  await expect(page.getByText(/^Draft not saved\./)).toBeVisible()
  answers.leave = true
  await page.keyboard.press('Escape')
  await expect(drawer(page)).toHaveCount(0)
  await openStage(page, 'Screening')
  await expect(takeaways(page)).toHaveValue('Typed and gone')
})

test('closing waits for a review that is being submitted', async ({ page }) => {
  await openCandidate(page, 'Patient Closing')
  const answers = watchQuestions(page)
  await openStage(page, 'Screening')
  await verdict(page, 'Yes').check()
  await expect(page.getByText('Draft saved')).toBeVisible()
  const saving = await holdSending(page)
  await button(page, 'Submit review').click()
  await expect(takeaways(page)).toBeDisabled()
  await page.keyboard.press('Escape')
  saving.release()
  await expect(drawer(page)).toHaveCount(0)
  await expect(chips(part(page, 'Screening'))).toHaveText(['1 × Yes'])
  expect(answers.asked).toEqual([])
})

test('closing stays when the review cannot be submitted', async ({ page }) => {
  await openCandidate(page, 'Stubborn Closing')
  await openStage(page, 'Screening')
  await verdict(page, 'Yes').check()
  await expect(page.getByText('Draft saved')).toBeVisible()
  const saving = await holdSending(page)
  await button(page, 'Submit review').click()
  await expect(takeaways(page)).toBeDisabled()
  await page.keyboard.press('Escape')
  saving.fail()
  await expect(takeaways(page)).toBeEnabled()
  await expect(drawer(page).getByRole('alert')).toContainText(
    'HirePug could not be reached',
  )
  // Closed again, it keeps the draft.
  await page.keyboard.press('Escape')
  await expect(drawer(page)).toHaveCount(0)
  await expect(button(page, 'Continue review for Screening')).toBeVisible()
})

test('changes to a submitted review ask before they go', async ({ page }) => {
  const address = await openCandidate(page, 'Later Doubts')
  await open(page, address)
  const answers = watchQuestions(page)
  await openStage(page, 'Screening')
  await submit(page, 'Yes')
  await button(page, 'Edit').click()
  expect(await wouldAskOnReload(page)).toBe(false)
  await verdict(page, 'No').check()
  await page.keyboard.press('Escape')
  await expect.poll(() => answers.asked).toEqual([question])
  await expect(verdict(page, 'No')).toBeChecked()
  await page.evaluate(() => window.history.back())
  await expect.poll(() => answers.asked).toEqual([question, question])
  await expect(verdict(page, 'No')).toBeChecked()
  expect(await wouldAskOnReload(page)).toBe(true)
  // Also before it moves anyone.
  for (const name of ['Advance to next stage', 'Reject…']) {
    answers.asked = []
    await button(page, name).click()
    await expect.poll(() => answers.asked).toEqual([question])
    await expect(page.getByRole('dialog')).toHaveCount(1)
    await expect(verdict(page, 'No')).toBeChecked()
  }
  answers.leave = true
  await page.keyboard.press('Escape')
  await expect(drawer(page)).toHaveCount(0)
  await expect(chips(part(page, 'Screening'))).toHaveText(['1 × Yes'])
  await expect(current(page)).toHaveText('Screening')
})

/** On the page of Ann One, opened from a board with one more person. */
async function openFromBoard(page: Page, company: string) {
  await signUpWithCompany(page, 'Olga Owner', company)
  const board = await createBoard(page, 'Cook', {
    Screening: ['Ann One', 'Ben Two'],
  })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expectAnn(page)
  return board
}

async function expectAnn(page: Page) {
  await expect(
    page.getByRole('heading', { name: 'Ann One', level: 1 }),
  ).toBeVisible()
  await expect(
    page.getByRole('group', { name: 'Step through candidates' }),
  ).toHaveText('1 of 2')
}

for (const width of [1280, 375]) {
  test(`Back closes the drawer, and the next one leaves, at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 720 })
    const board = await openFromBoard(page, `Way Back ${width}`)
    const address = page.url()
    await page.waitForLoadState('networkidle')
    const requests: string[] = []
    page.on('request', (request) => requests.push(request.url()))
    const stage = button(row(page), 'Interview')
    await stage.scrollIntoViewIfNeeded()
    const place = await page.evaluate(() => window.scrollY)
    await openStage(page, 'Interview')
    await page.goBack()
    await expect(drawer(page)).toHaveCount(0)
    await expect(stage).toBeFocused()
    await expectAnn(page)
    expect(page.url()).toBe(address)
    expect(await page.evaluate(() => window.scrollY)).toBe(place)
    expect(requests).toEqual([])

    // Forward does not open it again, and changes nothing for Back.
    await page.goForward()
    await expect
      .poll(() => page.evaluate(() => window.history.state.drawer))
      .toBeUndefined()
    await expect(drawer(page)).toHaveCount(0)

    await button(page, 'Add review for Screening').click()
    await expect(drawer(page)).toBeVisible()
    await page.goBack()
    await expect(drawer(page)).toHaveCount(0)
    await expect(button(page, 'Add review for Screening')).toBeFocused()
    await page.goBack()
    await expect(page).toHaveURL(board)
  })
}

test('one Back leaves the page, however the drawer was closed', async ({
  page,
}) => {
  const board = await openFromBoard(page, 'Many Closings')
  const address = page.url()
  for (const close of ['Close', 'Escape', 'beside', 'Back', 'Close']) {
    await openStage(page, 'Interview')
    if (close === 'Close') await button(page, 'Close').click()
    else if (close === 'Escape') await page.keyboard.press('Escape')
    else if (close === 'beside') await page.mouse.click(20, 300)
    else await page.goBack()
    await expect(drawer(page)).toHaveCount(0)
  }
  await page.goBack()
  await expect(page).toHaveURL(board)

  // Opened by its address.
  await open(page, '/settings/team')
  await open(page, address)
  await openStage(page, 'Interview')
  await page.goBack()
  await expect(drawer(page)).toHaveCount(0)
  expect(page.url()).toBe(address)
  await page.goBack()
  await expect(page).toHaveURL(/\/settings\/team$/)

  // Also when the page comes back with the entry of the drawer.
  for (const leave of ['reload', 'another page', 'and opened again']) {
    await open(page, address)
    await openStage(page, 'Interview')
    if (leave === 'another page') {
      await page.goto('/settings/organization')
      await page.goBack()
    } else await page.reload()
    await expect(button(row(page), 'Interview')).toBeEnabled()
    await expect(drawer(page)).toHaveCount(0)
    if (leave === 'and opened again') {
      await openStage(page, 'Interview')
      await page.goBack()
      await expect(drawer(page)).toHaveCount(0)
      await openStage(page, 'Interview')
      await closeStage(page)
    }
    expect(page.url()).toBe(address)
    await page.goBack()
    await expect(page).toHaveURL(/\/settings\/team$/)
  }
})

test('one Back leaves the page after moving on and rejecting', async ({
  page,
}) => {
  const board = await openFromBoard(page, 'Last Moves')
  await openStage(page, 'Screening')
  await button(page, 'Advance to next stage').click()
  await expect(drawer(page)).toHaveCount(0)
  await expect(current(page)).toHaveText('Interview')
  await page.goBack()
  await expect(page).toHaveURL(board)

  await page.getByRole('link', { name: 'Ann One' }).click()
  const interview = await openStage(page, 'Interview')
  const dialog = page.getByRole('dialog', { name: 'Reject Ann One?' })
  await takeaways(page).fill('Half a thought')
  await button(interview, 'Reject…').click()
  await expect(dialog).toBeVisible()
  // Back closes only the dialog on top.
  await page.goBack()
  await expect(dialog).toHaveCount(0)
  await expect(button(interview, 'Reject…')).toBeFocused()
  await expect(takeaways(page)).toHaveValue('Half a thought')
  await expect
    .poll(() => page.evaluate(() => window.history.state.drawer))
    .toBe(true)
  await page.goBack()
  await expect(drawer(page)).toHaveCount(0)
  await expect(button(row(page), 'Interview')).toBeFocused()

  await openStage(page, 'Interview')
  await button(interview, 'Reject…').click()
  await button(dialog, 'Reject').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.goBack()
  await expect(page).toHaveURL(board)
})

test('Back saves a draft first, and asks when that fails', async ({ page }) => {
  await openCandidate(page, 'Hasty Back')
  const address = page.url()
  const answers = watchQuestions(page)
  await button(page, 'Add review for Screening').click()
  const saving = await holdSending(page)
  await takeaways(page).fill('Typed and gone')
  // The second one while the first is still saving.
  for (let press = 0; press < 2; press++) {
    await page.goBack()
    await expect(page.getByText('Saving draft…')).toBeVisible()
    await expect
      .poll(() => page.evaluate(() => window.history.state.drawer))
      .toBe(true)
    await expect(drawer(page)).toBeVisible()
  }
  saving.release()
  await expect(drawer(page)).toHaveCount(0)
  await expect(button(page, 'Continue review for Screening')).toBeFocused()
  expect(page.url()).toBe(address)
  expect(answers.asked).toEqual([])
  await page.reload()
  await button(page, 'Continue review for Screening').click()
  await expect(takeaways(page)).toHaveValue('Typed and gone')

  const failing = await holdSending(page)
  failing.fail()
  await takeaways(page).fill('Never saved')
  await page.goBack()
  await expect.poll(() => answers.asked).toEqual([question])
  await expect(takeaways(page)).toHaveValue('Never saved')
  await expect(page.getByText(/^Draft not saved\./)).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => window.history.state.drawer))
    .toBe(true)
  answers.leave = true
  await page.goBack()
  await expect(drawer(page)).toHaveCount(0)
  expect(answers.asked).toEqual([question, question])
  expect(page.url()).toBe(address)
})

for (const width of [1280, 375]) {
  test(`Back asks about changes to a submitted review, at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 720 })
    const board = await openFromBoard(page, `Doubts Going Back ${width}`)
    const answers = watchQuestions(page)
    await openStage(page, 'Screening')
    await submit(page, 'Yes')
    await button(page, 'Edit').click()
    await verdict(page, 'No').check()
    const entries = await page.evaluate(() => window.history.length)
    for (const asked of [[question], [question, question]]) {
      await page.goBack()
      await expect.poll(() => answers.asked).toEqual(asked)
      await expect(verdict(page, 'No')).toBeChecked()
      await expect
        .poll(() => page.evaluate(() => window.history.state.drawer))
        .toBe(true)
    }
    // A phone can skip an entry that is added without a tap.
    expect(await page.evaluate(() => window.history.length)).toBe(entries)
    answers.leave = true
    await page.goBack()
    await expect(drawer(page)).toHaveCount(0)
    expect(answers.asked).toHaveLength(3)
    await expectAnn(page)
    await expect(chips(part(page, 'Screening'))).toHaveText(['1 × Yes'])
    await page.goBack()
    await expect(page).toHaveURL(board)
    expect(answers.asked).toHaveLength(3)
  })
}

/** Waits for a question or list to take over Escape from what is under it, a few
 * milliseconds after it shows. It can be clicked from then on. */
const expectOnTop = (layer: Locator) =>
  expect(layer).toHaveCSS('pointer-events', 'auto')

/** Goes back, once the browser is on the entry of the open drawer again. */
async function backOnEntry(page: Page) {
  await expect
    .poll(() => page.evaluate(() => window.history.state.drawer))
    .toBe(true)
  await page.goBack()
}

for (const width of [1280, 375]) {
  test(`Back closes only the question about a draft, at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 720 })
    const board = await openFromBoard(page, `Second Thoughts ${width}`)
    const answers = watchQuestions(page)
    const asking = page.getByRole('alertdialog', { name: 'Delete this draft?' })
    const applied = await openStage(page, 'Applied')
    await button(applied, 'Add review').click()
    await verdict(page, 'No').check()
    await takeaways(page).fill('Half a thought')
    await expect(page.getByText('Draft saved')).toBeVisible()
    const entries = await page.evaluate(() => window.history.length)
    for (let time = 0; time < 2; time++) {
      await button(applied, 'Cancel').click()
      await expectOnTop(asking)
      await backOnEntry(page)
      await expect(asking).toHaveCount(0)
      await expect(button(applied, 'Cancel')).toBeFocused()
      await expect(verdict(page, 'No')).toBeChecked()
      await expect(takeaways(page)).toHaveValue('Half a thought')
    }
    // A phone can skip an entry that is added without a tap.
    expect(await page.evaluate(() => window.history.length)).toBe(entries)

    await takeaways(page).fill('A whole thought')
    await backOnEntry(page)
    await expect(drawer(page)).toHaveCount(0)
    await expect(button(row(page), 'Applied')).toBeFocused()
    await expectAnn(page)
    await openStage(page, 'Applied')
    await expect(verdict(page, 'No')).toBeChecked()
    await expect(takeaways(page)).toHaveValue('A whole thought')

    await button(applied, 'Cancel').click()
    await expectOnTop(asking)
    await backOnEntry(page)
    await expect(asking).toHaveCount(0)
    await closeStage(page)
    await page.goBack()
    await expect(page).toHaveURL(board)
    expect(answers.asked).toEqual([])
  })

  test(`Back closes only the list in the reject dialog, at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 720 })
    const board = await openFromBoard(page, `Listed Reasons ${width}`)
    const screen = await openStage(page, 'Screening')
    const dialog = page.getByRole('dialog', { name: 'Reject Ann One?' })
    const reason = reasonField(page)
    const reasons = page.getByRole('listbox', { name: 'List of reasons' })
    await button(screen, 'Reject…').click()
    await chooseReason(page, 'Not enough experience')
    await dialog.getByLabel('Details (optional)').fill('Too early')
    await reason.click()
    await expectOnTop(reasons)
    await backOnEntry(page)
    await expect(reasons).toHaveCount(0)
    await expect(reason).toBeFocused()
    // The same when it only says that nothing matches.
    await reason.fill('zzz')
    const noMatch = page.locator('p', { hasText: 'No reasons match "zzz"' })
    await expectOnTop(noMatch)
    await backOnEntry(page)
    await expect(noMatch).toHaveCount(0)
    await expect(reason).toHaveValue('Not enough experience')
    await expect(dialog.getByLabel('Details (optional)')).toHaveValue(
      'Too early',
    )

    await backOnEntry(page)
    await expect(dialog).toHaveCount(0)
    await expect(button(screen, 'Reject…')).toBeFocused()
    await backOnEntry(page)
    await expect(drawer(page)).toHaveCount(0)
    await expectAnn(page)
    await page.goBack()
    await expect(page).toHaveURL(board)
  })

  test(`Back closes only the list of details in an email, at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 720 })
    const board = await openFromBoard(page, `Listed Details ${width}`)
    const screen = await openStage(page, 'Screening')
    await button(screen, 'Reject…').click()
    await page.getByLabel('Send rejection email').check()
    await button(page, 'Next: write email').click()
    const email = page.getByRole('dialog', { name: 'Write to Ann One' })
    const message = email.getByRole('textbox', { name: 'Message', exact: true })
    const list = page.getByRole('listbox', {
      name: 'Details to add to the email',
    })
    await message.fill('')
    await message.pressSequentially('Sorry, [')
    await expectOnTop(list)
    await backOnEntry(page)
    await expect(list).toHaveCount(0)
    await expect(email).toBeVisible()
    await expect(message).toBeFocused()
    await expect(message).toHaveValue('Sorry, [')

    await backOnEntry(page)
    await expect(email).toHaveCount(0)
    await expect(button(screen, 'Reject…')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(drawer(page)).toHaveCount(0)
    await page.goBack()
    await expect(page).toHaveURL(board)
  })
}

for (const [press, width] of [
  ['Escape', 1280],
  ['Back', 1280],
  ['Back', 375],
] as const) {
  test(`${press} just as the question about a draft shows keeps the drawer, at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 720 })
    await openFromBoard(page, `Too Soon ${press} ${width}`)
    const address = page.url()
    const asking = page.getByRole('alertdialog', { name: 'Delete this draft?' })
    const pressAgain = () =>
      press === 'Back' ? backOnEntry(page) : page.keyboard.press(press)
    const applied = await openStage(page, 'Applied')
    await button(applied, 'Add review').click()
    await verdict(page, 'No').check()
    await takeaways(page).fill('Half a thought')
    await expect(page.getByText('Draft saved')).toBeVisible()

    const pressed = pressOnceAsked(page, press)
    await button(applied, 'Cancel').click()
    await pressed
    // The question has closed, or the press did nothing.
    if (await asking.and(page.locator('[data-state=open]')).count()) {
      await expectOnTop(asking)
      await pressAgain()
    }
    await expect(asking).toHaveCount(0)
    await expect(button(applied, 'Cancel')).toBeFocused()
    await expect(verdict(page, 'No')).toBeChecked()
    await expect(takeaways(page)).toHaveValue('Half a thought')
    expect(page.url()).toBe(address)

    // While the question still fades out, the next press is for the drawer.
    await holdFading(page)
    await takeaways(page).fill('A whole thought')
    await button(applied, 'Cancel').click()
    await expectOnTop(asking)
    await pressAgain()
    await expect(asking).toHaveAttribute('data-state', 'closed')
    await expect(drawer(page)).toBeVisible()
    await pressAgain()
    await expect(drawer(page)).toHaveCount(0)
    await expect(button(row(page), 'Applied')).toBeFocused()
    expect(page.url()).toBe(address)
    await openStage(page, 'Applied')
    await expect(takeaways(page)).toHaveValue('A whole thought')
  })
}

test('a note on the page does not make the drawer ask', async ({ page }) => {
  const board = await openFromBoard(page, 'Half A Note')
  const answers = watchQuestions(page)
  await page.getByRole('tab', { name: 'Notes' }).click()
  const note = page.getByLabel('Add a note')
  await note.fill('Call her on Monday')
  for (const close of ['Back', 'Close']) {
    await openStage(page, 'Interview')
    if (close === 'Back') await page.goBack()
    else await button(page, 'Close').click()
    await expect(drawer(page)).toHaveCount(0)
    await expect(note).toHaveValue('Call her on Monday')
  }
  expect(answers.asked).toEqual([])
  await page.goBack()
  await expect.poll(() => answers.asked).toEqual([question])
  await expect(note).toHaveValue('Call her on Monday')
  // Still works after the router has brought the page back.
  await openStage(page, 'Interview')
  await page.goBack()
  await expect(drawer(page)).toHaveCount(0)
  expect(answers.asked).toEqual([question])
  answers.leave = true
  await page.goBack()
  await expect(page).toHaveURL(board)
  expect(answers.asked).toEqual([question, question])
})

test('the drawer moves the candidate on, up to Hired', async ({ page }) => {
  await openCandidate(page, 'Moving Along')
  const screen = await openStage(page, 'Screening')
  await expect(screen.getByText('Next: Interview')).toBeVisible()
  await takeaways(page).fill('Half a thought')

  // Refused, and it stays.
  const failing = await holdSending(page)
  failing.fail()
  const answers = watchQuestions(page)
  answers.leave = true
  await button(screen, 'Advance to next stage').click()
  await expect(
    page.getByText(/HirePug could not be reached/).first(),
  ).toBeVisible()
  await expect(button(screen, 'Advance to next stage')).toBeFocused()
  await expect(takeaways(page)).toHaveValue('Half a thought')
  await page.unrouteAll({ behavior: 'wait' })

  // It is off until the page has loaded again after the refusal.
  await expect(button(screen, 'Advance to next stage')).toHaveAttribute(
    'aria-disabled',
    'false',
  )
  // Not with the mouse: that quickly, it would count as a double click.
  await button(screen, 'Advance to next stage').press('Enter')
  await expect(page.getByText('Moved to Interview')).toBeVisible()
  await expect(drawer(page)).toHaveCount(0)
  await expect(current(page)).toHaveText('Interview')
  await expect(current(page)).toBeFocused()
  await expect(
    part(page, 'Screening').getByText('Your draft is not submitted yet.'),
  ).toBeVisible()

  await openStage(page, 'Interview')
  await button(page, 'Advance to next stage').click()
  await expect(current(page)).toHaveText('Offer')
  const offer = await openStage(page, 'Offer')
  await expect(offer.getByText(/^Next:/)).toHaveCount(0)
  await expect(button(offer, 'Advance to next stage')).toHaveCount(0)
  await button(offer, 'Mark hired').click()
  await expect(page.getByText('Moved to Hired')).toBeVisible()
  await expect(current(page)).toHaveText('Hired')
  await expect(current(page)).toBeFocused()
  const hired = await openStage(page, 'Hired')
  await expect(button(hired, 'Mark hired')).toHaveCount(0)
  await expect(button(hired, 'Reject…')).toBeVisible()
})

test('what is typed while the candidate moves is saved', async ({ page }) => {
  await openCandidate(page, 'Last Words')
  const screen = await openStage(page, 'Screening')
  const moving = await holdSending(page)
  await button(screen, 'Advance to next stage').click()
  await takeaways(page).fill('One more thing')
  moving.release()
  await expect(drawer(page)).toHaveCount(0)
  await expect(current(page)).toHaveText('Interview')
  await button(page, 'Continue review for Screening').click()
  await expect(takeaways(page)).toHaveValue('One more thing')
})

test('rejecting from the drawer closes it, cancelling does not', async ({
  page,
}) => {
  await openCandidate(page, 'Parting Words')
  await openStage(page, 'Screening')
  await takeaways(page).fill('Half a thought')
  await button(page, 'Reject…').click()
  const dialog = page.getByRole('dialog', { name: 'Reject Ann One?' })
  await button(dialog, 'Cancel').click()
  await expect(dialog).toHaveCount(0)
  await expect(button(page, 'Reject…')).toBeFocused()
  await expect(takeaways(page)).toHaveValue('Half a thought')
  await button(page, 'Reject…').click()
  await button(dialog, 'Reject').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(
    page.getByText('Rejected', { exact: true }).first(),
  ).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused()

  // The row stays, and so does the draft.
  await expect(current(page)).toHaveText('Screening')
  const screen = await openStage(page, 'Screening')
  await expect(takeaways(page)).toHaveValue('Half a thought')
  await expect(button(screen, 'Reject…')).toHaveCount(0)
  await expect(button(screen, 'Advance to next stage')).toHaveCount(0)
})

test('both teammates see the averages, once each has submitted', async ({
  page,
  browser,
}) => {
  const company = 'Both Opinions'
  const address = await openCandidate(page, company)
  await setTraits(company, ['Speed', 'Care'])
  const mate = await addTeammate(page, browser, 'Mia Mate')
  await shareJobs(company)
  await setRole(company, 'can_review')
  await open(page, address)
  await openStage(page, 'Screening')
  await star(page, 'Speed', 5).check()
  await star(page, 'Care', 2).check()
  await submit(page, 'Yes')

  await open(mate, address)
  const hidden = '1 review is hidden until you submit yours.'
  await expect(part(mate, 'Screening').getByText(hidden)).toBeVisible()
  await expect(chips(mate.locator('body'))).toHaveCount(0)
  const theirs = await openStage(mate, 'Screening')
  await expect(theirs.getByText(hidden)).toBeVisible()
  await expect(theirs.getByText(/ of 5|×/)).toHaveCount(0)
  for (const name of ['Advance to next stage', 'Reject…']) {
    await expect(button(mate, name)).toHaveCount(0)
  }
  await star(mate, 'Speed', 4).check()
  await submit(mate, 'No')
  await page.reload()
  await openStage(page, 'Screening')
  for (const viewer of [page, mate]) {
    const summary = drawer(viewer).getByRole('list').nth(1)
    await expect(summary.getByRole('listitem')).toHaveText([
      'Speed4.5 of 52 reviews',
      'Care2 of 51 review',
    ])
    await closeStage(viewer)
    await expect(chips(part(viewer, 'Screening'))).toHaveText([
      '1 × No',
      '1 × Yes',
    ])
  }
  // Someone who can only review has no question about the default.
  await openStage(mate, 'Interview')
  await button(mate, 'Add review').click()
  await menu(mate).selectOption('Skills interview')
  await submit(mate, 'Yes')
  await expect(button(mate, 'Edit')).toBeFocused()
  await expect(defaultQuestion(mate)).toHaveCount(0)
})

test('the scorecard of a review becomes the default of its stage', async ({
  page,
  browser,
}) => {
  const company = 'New Defaults'
  const address = await openCandidate(page, company)
  await setTraits(company, screening)
  const mate = await addTeammate(page, browser, 'Mia Mate')
  await shareJobs(company)
  await setRole(company, 'can_review')
  await open(page, address)
  const mine = await openStage(page, 'Screening')
  // The one with the traits of the stage is left out.
  await expect(menu(page).getByRole('option')).toHaveText([
    'Scorecard of this stage',
    'Skills interview',
    'Values interview',
  ])
  await menu(page).selectOption('Skills interview')
  await star(page, 'Job knowledge', 4).check()
  await submit(page, 'Yes')
  await expect(defaultQuestion(page)).toBeFocused()
  await expect(defaultQuestion(page)).toContainText(
    'New reviews for Screening will start with the traits of Skills interview: Job knowledge, Problem solving, Quality of work. This changes only this job.',
  )
  await expect(mine.getByText('Scorecard: Skills interview')).toBeVisible()

  // Someone else was first. Pressing again replaces theirs.
  await setTraits(company, ['Speed'])
  await button(page, 'Set as default').click()
  await expect(
    defaultQuestion(page).getByText(/^Someone else changed this scorecard\./),
  ).toBeVisible()
  await button(page, 'Set as default').click()
  await expect(page.getByText('Scorecard of Screening saved.')).toBeVisible()
  await expect(defaultQuestion(page)).toHaveCount(0)
  await expect(button(page, 'Edit')).toBeFocused()

  await open(mate, address)
  await openStage(mate, 'Screening')
  for (const name of skills) await expect(trait(mate, name)).toBeVisible()
  await expect(menu(mate).getByRole('option').first()).toHaveText(
    'Scorecard of this stage',
  )
  await closeStage(page)
  await page.getByRole('link', { name: 'Cook' }).first().click()
  await page.getByRole('link', { name: 'Stages', exact: true }).click()
  await expect(
    page
      .getByRole('main')
      .getByRole('listitem')
      .filter({ has: button(page, 'Rename Screening') }),
  ).toContainText(skills.join(', '))
})

test('"Not now" changes nothing, and is asked once', async ({ page }) => {
  const company = 'Same As Ever'
  const address = await openCandidate(page, company)
  await setTraits(company, screening)
  await open(page, address)
  await openStage(page, 'Screening')
  await menu(page).selectOption('Values interview')
  await submit(page, 'Yes')
  await button(page, 'Not now').click()
  await expect(defaultQuestion(page)).toHaveCount(0)
  await expect(button(page, 'Edit')).toBeFocused()
  // Nor after a change, which has the traits but no menu.
  await button(page, 'Edit').click()
  await expect(trait(page, 'Takes ownership')).toBeVisible()
  await expect(trait(page, 'Motivation')).toHaveCount(0)
  await expect(menu(page)).toHaveCount(0)
  await star(page, 'Takes ownership', 3).check()
  await button(page, 'Save changes').click()
  await expect(page.getByText('Review saved')).toBeVisible()
  await expect(defaultQuestion(page)).toHaveCount(0)
  await closeStage(page)

  // Nor with the scorecard of the stage.
  await openStage(page, 'Interview')
  await button(page, 'Add review').click()
  await expect(menu(page).getByRole('option').first()).toHaveText(
    'No scorecard',
  )
  await submit(page, 'Yes')
  await expect(button(page, 'Edit')).toBeFocused()
  await expect(defaultQuestion(page)).toHaveCount(0)
  await closeStage(page)
  await openStage(page, 'Screening')
  await expect(defaultQuestion(page)).toHaveCount(0)
  expect(
    await queryDatabase<{ scorecard: string[] }>(
      'open',
      `select scorecard from stage
       join organization on organization.id = organization_id
       where organization.name = $1 and stage.name = 'Screening'`,
      [company],
    ),
  ).toEqual([{ scorecard: screening }])
})

test('stars stay when another scorecard is chosen', async ({ page }) => {
  const company = 'Kept Marks'
  const address = await openCandidate(page, company)
  await setTraits(company, [...screening, 'Problem solving'])
  await open(page, address)
  await openStage(page, 'Screening')
  // On its own, it is no draft.
  await menu(page).selectOption('Values interview')
  await expect(trait(page, 'Takes ownership')).toBeVisible()
  await expect(trait(page, 'Motivation')).toHaveCount(0)
  await closeStage(page)
  await openStage(page, 'Screening')
  await expect(menu(page)).toHaveValue('')

  await star(page, 'Motivation', 5).check()
  await star(page, 'Problem solving', 2).check()
  await star(page, 'Communication', 1).focus()
  await menu(page).focus()
  await menu(page).selectOption('Skills interview')
  await expect(menu(page)).toBeFocused()
  const off = page.getByText('Not on this scorecard')
  const expectKept = async () => {
    await expect(star(page, 'Motivation', 5)).toBeChecked()
    await expect(star(page, 'Problem solving', 2)).toBeChecked()
    await expect(trait(page, 'Communication')).toHaveCount(0)
    await expect(off).toHaveCount(1)
    await expect(trait(page, 'Motivation')).toContainText(
      'Not on this scorecard',
    )
  }
  await expectKept()
  await expect(page.getByText('Draft saved')).toBeVisible()

  // Whatever happens to it in the settings.
  await queryDatabase(
    'open',
    `update scorecard set archived = true, traits = '{Other}'
     from organization where organization.id = organization_id
       and organization.name = $1 and scorecard.name = 'Skills interview'`,
    [company],
  )
  await open(page, address)
  await openStage(page, 'Screening')
  await expect(menu(page).locator('option:checked')).toHaveText(
    'Skills interview',
  )
  await expectKept()
  await submit(page, 'Yes')
  await expect(page.getByText('Motivation', { exact: true })).toHaveCount(2)
  await button(page, 'Edit').click()
  await expectKept()
})

test('stars that are not saved keep their scorecard when the draft is deleted', async ({
  page,
}) => {
  const company = 'Left Stars'
  const address = await openCandidate(page, company)
  await open(page, address)
  await openStage(page, 'Screening')
  /** As another tab does, until this star goes. */
  const deleteDraft = async (going: Locator) => {
    await queryDatabase(
      'open',
      `delete from review using organization
       where organization.id = organization_id and organization.name = $1`,
      [company],
    )
    // The page does not ask again within a second.
    await expect(async () => {
      await comeBack(page)
      await expect(going).not.toBeChecked({ timeout: 500 })
    }).toPass()
  }
  await menu(page).selectOption('Skills interview')
  await star(page, 'Job knowledge', 3).check()
  await expect(page.getByText('Draft saved')).toBeVisible()
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  )
  await star(page, 'Problem solving', 4).check()
  await expect(page.getByText(/^Draft not saved\./)).toBeVisible()
  await deleteDraft(star(page, 'Job knowledge', 3))
  await expect(star(page, 'Problem solving', 4)).toBeChecked()
  await expect(menu(page).locator('option:checked')).toHaveText(
    'Skills interview',
  )
  await expect(page.getByText('Not on this scorecard')).toHaveCount(0)

  // Nothing is left of a draft that was saved.
  await page.unrouteAll({ behavior: 'wait' })
  await star(page, 'Problem solving', 5).check()
  await expect(page.getByText('Draft saved')).toBeVisible()
  await deleteDraft(star(page, 'Problem solving', 5))
  await expect(menu(page)).toHaveValue('')
})

test('a review goes back to a scorecard that was archived since', async ({
  page,
}) => {
  test.slow()
  const company = 'Returned Cards'
  const address = await openCandidate(page, company)
  await setTraits(company, screening)
  await open(page, address)
  await openStage(page, 'Screening')
  const saved = async () => {
    const [review] = await queryDatabase<{ name: string | null }>(
      'open',
      `select scorecard->>'name' as name from review
       join organization on organization.id = organization_id
       where organization.name = $1`,
      [company],
    )
    return review?.name
  }
  const chosen = menu(page).locator('option:checked')
  await menu(page).selectOption('Skills interview')
  await star(page, 'Job knowledge', 3).check()
  await expect.poll(saved).toBe('Skills interview')
  await queryDatabase(
    'open',
    `update scorecard set archived = true from organization
     where organization.id = organization_id and organization.name = $1
       and scorecard.name = 'Skills interview'`,
    [company],
  )
  await open(page, address)
  await openStage(page, 'Screening')
  const refused = page.getByText(/no longer in the list/)
  /** Chooses another one, and this one again while that is being saved. */
  const goBack = async (other: string) => {
    const { release } = await holdSending(page)
    const sent = page.waitForRequest((request) => request.method() === 'POST')
    await menu(page).selectOption(other)
    await sent
    await menu(page).selectOption('Skills interview')
    return release
  }
  for (const other of ['Values interview', 'Scorecard of this stage']) {
    const release = await goBack(other)
    release()
    await expect(page.getByText('Draft saved')).toBeVisible()
    await expect(chosen).toHaveText('Skills interview')
    await expect.poll(saved).toBe('Skills interview')
    await page.unrouteAll({ behavior: 'wait' })

    // Also once that is saved.
    await menu(page).selectOption(other)
    await expect.poll(saved).toBe(other.startsWith('Values') ? other : null)
    await expect(page.getByText('Draft saved')).toBeVisible()
    await menu(page).selectOption('Skills interview')
    await expect.poll(saved).toBe('Skills interview')
    await expect(page.getByText('Draft saved')).toBeVisible()
    await expect(refused).toHaveCount(0)
    await expect(star(page, 'Job knowledge', 3)).toBeChecked()
  }

  const release = await goBack('Values interview')
  await verdict(page, 'Yes').check()
  await button(page, 'Submit review').click()
  release()
  await expect(page.getByText('Review submitted')).toBeVisible()
  await expect(page.getByText('Scorecard: Skills interview')).toBeVisible()
  await expect(page.getByText('3 of 5')).toHaveCount(2)
  await expect(refused).toHaveCount(0)
})

test('a scorecard that left the list is refused, and the form stays', async ({
  page,
}) => {
  const company = 'Gone Cards'
  await openCandidate(page, company)
  await openStage(page, 'Screening')
  await menu(page).selectOption('Values interview')
  await queryDatabase(
    'open',
    `delete from scorecard using organization
     where organization.id = organization_id and organization.name = $1
       and scorecard.name = 'Values interview'`,
    [company],
  )
  await star(page, 'Takes ownership', 4).check()
  const refused =
    /This scorecard is no longer in the list\. Choose another one\./
  await expect(page.getByText(refused)).toBeVisible()
  await submitRefused(page)
  await expect(star(page, 'Takes ownership', 4)).toBeChecked()
  await menu(page).selectOption('Skills interview')
  await expect(page.getByText('Draft saved')).toBeVisible()
  await expect(star(page, 'Takes ownership', 4)).toBeChecked()

  async function submitRefused(at: Page) {
    await verdict(at, 'Yes').check()
    await button(at, 'Submit review').click()
    await expect(at.getByRole('alert').getByText(refused)).toBeVisible()
  }
})

/** Whether these are the scorecards of the settings: only they have the names. */
const hasScorecards = async (answer: { text: () => Promise<string> }) =>
  (await answer.text()).includes('Values interview')

/** Says what happens when the page asks for them. */
const loadScorecards = (page: Page, handle: (route: Route) => Promise<void>) =>
  page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    return (await hasScorecards(response))
      ? handle(route)
      : route.fulfill({ response })
  })

test('the stars do not move when there is no scorecard to choose', async ({
  page,
}) => {
  const company = 'Steady Forms'
  await signUpWithCompany(page, 'Olga Owner', company)
  const board = await createBoard(page, 'Cook', { Screening: ['Ann One'] })
  await setTraits(company, screening)
  // A company gets its first ones when someone asks for them.
  await page.goto('/settings/scorecards')
  await queryDatabase(
    'open',
    `update scorecard set archived = true from organization
     where organization.id = organization_id and organization.name = $1`,
    [company],
  )
  // A connection that is not quick.
  await loadScorecards(page, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 500))
    await route.continue()
  })
  await open(page, board)
  const expectStill = async () => {
    const seen = await page.evaluateHandle(() => {
      const all = { menus: 0, places: new Set<number>() }
      new MutationObserver(() => {
        const form = document.querySelector('[data-stage-drawer] form')
        const first = form?.querySelector('[type=radio]')
        if (form?.querySelector('[name=scorecard]')) all.menus++
        if (first) all.places.add(first.getBoundingClientRect().top)
      }).observe(document.body, { childList: true, subtree: true })
      return all
    })
    // The form asks again, for what changed since.
    const answer = page.waitForResponse(
      async (response) =>
        response.url().includes('/_serverFn/') && hasScorecards(response),
    )
    await openStage(page, 'Screening')
    await expect(star(page, 'Motivation', 1)).toBeVisible()
    await answer
    await expect(menu(page)).toHaveCount(0)
    expect(
      await seen.evaluate(({ menus, places }) => [menus, places.size]),
    ).toEqual([0, 1])
  }
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  await expectStill()
  await page.reload()
  await expect(button(row(page), 'Screening')).toBeEnabled()
  await expectStill()
})

test('a page opens although the scorecards take long', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Late Menus')
  await createBoard(page, 'Cook', { Screening: ['Ann One'] })
  const held = Promise.withResolvers<void>()
  await loadScorecards(page, async (route) => {
    await held.promise
    await route.continue()
  })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await openStage(page, 'Screening')
  await expect(menu(page).getByRole('option')).toHaveText(['Loading…'])
  await verdict(page, 'Yes').check()
  held.resolve()
  await expect(menu(page).getByRole('option')).not.toHaveText(['Loading…'])
  await expect(verdict(page, 'Yes')).toBeChecked()
})

test('the form works when the scorecards do not load', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Lost Menus')
  await createBoard(page, 'Cook', { Screening: ['Ann One'] })
  await loadScorecards(page, (route) => route.abort())
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  await openStage(page, 'Screening')
  await expect(menu(page).getByRole('option')).toHaveText(['Loading…'])
  await takeaways(page).fill('Fine without')
  await expect(page.getByText('Draft saved')).toBeVisible()
  await expect(
    page.getByText('The scorecards could not be loaded.'),
  ).toBeVisible()
  await page.unrouteAll({ behavior: 'wait' })
  await button(page, 'Try again').press('Enter')
  await expect(menu(page)).toBeFocused()
  await expect(takeaways(page)).toHaveValue('Fine without')
})

/** Something in the drawer has the focus, all of it in sight, with an outline
 * that can be seen. */
async function expectVisibleFocus(page: Page) {
  const at = await page.evaluate(() => {
    const element = document.activeElement
    const box = element?.closest('label') ?? element
    const place = box?.getBoundingClientRect()
    const top = document
      .querySelector('[data-stage-drawer] > :first-child')!
      .getBoundingClientRect()
    return {
      inside: element?.closest('[data-stage-drawer]') !== null,
      outline: box && getComputedStyle(box).outlineStyle,
      isInSight:
        !!place &&
        place.top >= 0 &&
        place.bottom <= window.innerHeight &&
        // Not behind the title, which stays.
        (place.bottom <= top.bottom || place.top >= top.bottom - 1),
    }
  })
  expect(at).toEqual({ inside: true, outline: 'solid', isInSight: true })
}

test('all of it works with only the keyboard', async ({ page }) => {
  const company = 'No Mouse'
  const address = await openCandidate(page, company)
  await setTraits(company, screening)
  // From a list, so that the arrow keys could go to someone else.
  await open(page, address)
  await page.getByRole('link', { name: 'Cook' }).first().click()
  await page.getByRole('link', { name: 'Ann One' }).click()
  await page.setViewportSize({ width: 1280, height: 500 })
  await button(row(page), 'Screening').focus()
  await page.keyboard.press('Enter')
  await expect(
    drawer(page).getByRole('heading', { name: 'Screening' }),
  ).toBeFocused()
  await expect(menu(page)).toContainText('Skills interview')
  await page.keyboard.press('ArrowRight')
  const press = async (key: string) => {
    await page.keyboard.press(key)
    await expectVisibleFocus(page)
  }
  await press('Tab')
  await expect(button(page, 'Close')).toBeFocused()
  await press('Tab')
  await expect(menu(page)).toBeFocused()
  // What the arrow keys do in a closed menu depends on the computer.
  await page.keyboard.type('Skills')
  await expect(menu(page).locator('option:checked')).toHaveText(
    'Skills interview',
  )
  await expect(trait(page, 'Job knowledge')).toBeVisible()
  await press('Tab')
  await press('Space')
  await press('ArrowRight')
  await expect(star(page, 'Job knowledge', 2)).toBeChecked()
  while (!(await verdict(page, 'Strong no').evaluate(isFocused))) {
    await press('Tab')
  }
  await press('Space')
  await press('ArrowRight')
  await expect(verdict(page, 'No')).toBeChecked()
  await press('Tab')
  await press('Tab')
  await expect(button(page, 'Submit review')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(defaultQuestion(page)).toBeFocused()
  await expectVisibleFocus(page)
  await press('Tab')
  await expect(button(page, 'Set as default')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Scorecard of Screening saved.')).toBeVisible()
  await expect(button(page, 'Edit')).toBeFocused()
  await expectVisibleFocus(page)
  // Around the end of the drawer, and back.
  for (let step = 0; step < 6; step++) await press('Tab')
  for (let step = 0; step < 6; step++) await press('Shift+Tab')
  await page.keyboard.press('Escape')
  await expect(button(row(page), 'Screening')).toBeFocused()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
})

const isFocused = (element: Element) => element === document.activeElement

test('the longest names fit a phone, and Close stays', async ({
  page,
  browser,
}) => {
  const company = 'Narrow Doors'
  const address = await openCandidate(page, company)
  const long = 'w'.repeat(60)
  await setTraits(company, [
    long,
    ...Array.from({ length: 9 }, (_, n) => `Trait no. ${n}`),
  ])
  await queryDatabase(
    'open',
    `update stage set name = $2 from organization
     where organization.id = organization_id and organization.name = $1
       and stage.name in ('Screening', 'Interview')`,
    [company, long],
  )
  const mate = await addTeammate(
    page,
    browser,
    'Wolfeschlegelsteinhausenbergerdorffsch',
  )
  await shareJobs(company)
  const fits = async (viewer: Page) => {
    const wide = await viewer.evaluate(() =>
      [
        document.documentElement,
        ...document.querySelectorAll('[data-stage-drawer], #reviews'),
      ].map((box) => box.scrollWidth - box.clientWidth),
    )
    expect(Math.max(...wide)).toBeLessThanOrEqual(0)
  }
  for (const viewer of [mate, page]) {
    await viewer.setViewportSize({ width: 375, height: 667 })
    await open(viewer, address)
    await fits(viewer)
    await current(viewer).click()
    await expect(drawer(viewer)).toBeVisible()
    // Not its box on the screen, which is off by a hair while it slides in.
    await expect(drawer(viewer)).toHaveCSS('width', '375px')
    await star(viewer, long, 4).check()
    await menu(viewer).selectOption('Skills interview')
    await expect(viewer.getByText('Not on this scorecard')).toBeVisible()
    await fits(viewer)
    await submit(viewer, 'Yes')
    await fits(viewer)
    // At its end too.
    await drawer(viewer).evaluate((box) => box.scrollTo(0, box.scrollHeight))
    await expect(button(viewer, 'Close')).toBeInViewport({ ratio: 1 })
    await fits(viewer)
  }
  await expect(drawer(page).getByText('2 reviews')).toBeVisible()
})

test('a stage that is renamed and moved past keeps its drawer', async ({
  page,
}) => {
  const company = 'Steady Drawers'
  const address = await openCandidate(page, company)
  await open(page, address)
  await openStage(page, 'Screening')
  await takeaways(page).pressSequentially('Mine')
  await expect(page.getByText('Draft saved')).toBeVisible()
  await queryDatabase(
    'open',
    `update stage set name = 'Call' from organization
     where organization.id = organization_id and organization.name = $1
       and stage.name = 'Screening'`,
    [company],
  )
  await queryDatabase(
    'open',
    `update application set stage_id = stage.id from stage, organization
     where stage.job_id = application.job_id and stage.name = 'Offer'
       and organization.id = stage.organization_id and organization.name = $1`,
    [company],
  )
  await page.clock.setFixedTime(
    (await page.evaluate(() => Date.now())) + 60_000,
  )
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
  const call = page.getByRole('dialog', { name: 'Call' })
  await expect(call).toBeVisible()
  await expect(takeaways(page)).toHaveValue('Mine')
  await expect(takeaways(page)).toBeFocused()
  await expect(button(call, 'Advance to next stage')).toHaveCount(0)
  await closeStage(page)
  await expect(current(page)).toHaveText('Offer')
})
