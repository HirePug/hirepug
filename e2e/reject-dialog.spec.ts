import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page, Route } from '@playwright/test'
import {
  addCandidate,
  chooseReason,
  createDraft,
  expect,
  holdReload,
  holdSending,
  queryDatabase,
  reasonField,
  recordedEmails,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const dialog = (page: Page) => page.getByRole('dialog')
const button = (page: Page, name: string) =>
  dialog(page).getByRole('button', { name, exact: true })
const options = (page: Page) => page.getByRole('option')
const sendEmail = (page: Page) => page.getByLabel('Send rejection email')
const details = (page: Page) => page.getByLabel('Details (optional)')
const field = (page: Page, name: 'Subject' | 'Message') =>
  page.getByRole('textbox', { name, exact: true })
const title = (page: Page, name: string) =>
  dialog(page).getByRole('heading', { name, exact: true })

/** Opens the reject dialog of someone new. Returns their email address. */
async function openDialog(page: Page, company: string) {
  await signUpWithCompany(page, 'Olga Owner', company)
  await createDraft(page, 'Baker', 'Bread')
  const email = await addCandidate(page, 'Rosa Rye')
  await page.getByRole('button', { name: 'Reject…' }).click()
  await expect(title(page, 'Reject Rosa Rye?')).toBeVisible()
  await expect(sendEmail(page)).toBeEnabled()
  return email
}

const rejections = (email: string) =>
  queryDatabase<{ status: string; details: string | null }>(
    'open',
    `select application.status, rejected_details as details from application
     join candidate on candidate.id = candidate_id where candidate.email = $1`,
    [email],
  )

async function expectNothingHappened(email: string) {
  expect(await rejections(email)).toEqual([{ status: 'active', details: null }])
  expect(await recordedEmails(email)).toEqual([])
}

const alert = (page: Page) => dialog(page).getByRole('alert')
const toasts = (page: Page) =>
  page.locator('[data-sonner-toast][data-type="error"]')
const unreachable =
  'HirePug could not be reached. Check your connection and try again.'

/** Lets nothing that changes something reach the server. */
const loseConnection = (page: Page) =>
  page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  )

const axeProblems = async (page: Page) =>
  (
    await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
  ).violations.map(({ id, nodes }) => [id, nodes.map((node) => node.html)])

test('a reason is found by typing, and typing alone chooses nothing', async ({
  page,
}) => {
  const email = await openDialog(page, 'Seekers')
  const reason = reasonField(page)
  await expect(reason).toHaveValue('No reason')
  await expect(reason).toHaveAccessibleDescription(
    'Never shown to the candidate',
  )
  await expect(dialog(page)).toContainText('You can re-qualify them later')
  await expect(dialog(page)).not.toContainText('undo a rejection')

  await reason.click()
  await expect(options(page)).toHaveCount(8)
  await expect(page.getByRole('option', { selected: true })).toHaveText(
    'No reason',
  )
  await reason.pressSequentially('  SKILL ')
  await expect(options(page)).toHaveText(['Missing skills'])
  await options(page).click()
  await expect(reason).toHaveValue('Missing skills')

  // Typing right after choosing starts a new search.
  await reason.pressSequentially('xyz')
  await expect(reason).toHaveValue('xyz')
  await expect(options(page)).toHaveCount(0)
  const none = page.getByText('No reasons match "xyz"')
  await expect(none.last()).toBeVisible()
  await expect(dialog(page).getByRole('status')).toHaveText(
    'No reasons match "xyz"',
  )
  expect(await axeProblems(page)).toEqual([])
  // Moving the cursor keeps the search.
  await reason.click()
  await expect(reason).toHaveValue('xyz')
  await expect(none.last()).toBeVisible()
  await details(page).click()
  await expect(none).toHaveCount(0)
  await expect(reason).toHaveValue('Missing skills')
  // Without a search, a second click on the field closes the list.
  await reason.click()
  await expect(options(page)).toHaveCount(8)
  await reason.click()
  await expect(options(page)).toHaveCount(0)
  await expect(reason).toBeFocused()

  await button(page, 'Reject').click()
  await expect(
    page.getByRole('button', { name: 'Rejection reason: Missing skills' }),
  ).toBeVisible()
  await expect(dialog(page)).toHaveCount(0)
  expect(await rejections(email)).toEqual([
    { status: 'rejected', details: null },
  ])
  expect(await recordedEmails(email)).toEqual([])
})

test('the reason works with the keyboard alone', async ({ page }) => {
  const email = await openDialog(page, 'Key Workers')
  const reason = reasonField(page)
  await expect(reason).toBeFocused()
  // Replaces "No reason", which is selected.
  await page.keyboard.type('sal')
  await expect(options(page)).toHaveText(['Salary expectations'])
  await page.keyboard.press('Enter')
  await expect(reason).toHaveValue('Salary expectations')
  await expect(options(page)).toHaveCount(0)

  // Enter opens the list again, at the choice.
  await page.keyboard.press('Enter')
  await expect(options(page)).toHaveCount(8)
  const highlighted = async () =>
    page.locator(`[id="${await reason.getAttribute('aria-activedescendant')}"]`)
  await expect(await highlighted()).toHaveText('Salary expectations')
  await expect(await highlighted()).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowDown')
  await expect(await highlighted()).toHaveText('Location or availability')
  await page.keyboard.press('Escape')
  await expect(options(page)).toHaveCount(0)
  await expect(reason).toHaveValue('Salary expectations')

  // Nothing to choose.
  await page.keyboard.type('xyz')
  await page.keyboard.press('Enter')
  await expect(reason).toHaveValue('xyz')
  await page.keyboard.press('Escape')
  await expect(reason).toHaveValue('Salary expectations')
  await expect(dialog(page)).toBeVisible()

  await page.keyboard.press('ArrowDown')
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp')
  await expect(await highlighted()).toHaveText('No reason')
  await page.keyboard.press('Enter')
  await expect(reason).toHaveValue('No reason')
  await expectNothingHappened(email)

  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await expectNothingHappened(email)
})

test('the email is written in a second step', async ({ page }) => {
  const email = await openDialog(page, 'Two Steps')
  await expect(button(page, 'Reject')).toBeVisible()
  await expect(field(page, 'Subject')).toHaveCount(0)
  await sendEmail(page).check()
  await expect(button(page, 'Reject')).toHaveCount(0)
  await expect(button(page, 'Next: write email')).toBeVisible()
  await sendEmail(page).uncheck()
  await expect(button(page, 'Reject')).toBeVisible()
  await sendEmail(page).check()

  await chooseReason(page, 'Missing skills')
  await details(page).fill('x'.repeat(501))
  await button(page, 'Next: write email').click()
  await expect(page.getByText('Use at most 500 characters.')).toBeVisible()
  await expect(details(page)).toBeFocused()

  // With this much text on this screen, the buttons of both steps are in the
  // same place. A second click must not reject, or close the dialog.
  await page.setViewportSize({ width: 1280, height: 1000 })
  await details(page).fill('word '.repeat(98))
  await button(page, 'Next: write email').dblclick()
  await expect(button(page, 'Reject and send')).toBeEnabled()
  await expectNothingHappened(email)
  await button(page, 'Back').dblclick()
  await expect(title(page, 'Reject Rosa Rye?')).toBeVisible()
  await details(page).fill('No sourdough')
  await button(page, 'Next: write email').click()
  await expect(title(page, 'Write to Rosa Rye')).toBeVisible()
  await expect(dialog(page).getByText('Email is not set up')).toBeVisible()
  await expect(field(page, 'Message')).toHaveValue(/^Hi \[first name\]/)
  expect(await axeProblems(page)).toEqual([])
  await field(page, 'Subject').fill('')
  await field(page, 'Message').fill(' ')
  await button(page, 'Reject and send').click()
  await expect(page.getByText('Enter a subject.')).toBeVisible()
  await expect(page.getByText('Write a message.')).toBeVisible()
  await expect(field(page, 'Subject')).toBeFocused()
  await field(page, 'Subject').fill('About bread')
  // The first click beside the list of placeholders only closes it.
  await field(page, 'Message').fill('')
  await field(page, 'Message').pressSequentially('Sorry, [')
  await expect(options(page)).toHaveCount(4)
  await button(page, 'Reject and send').click({ force: true })
  await expect(options(page)).toHaveCount(0)
  await expect(field(page, 'Message')).toBeFocused()
  await expect(field(page, 'Message')).toHaveValue('Sorry, [')
  await expectNothingHappened(email)
  await field(page, 'Message').fill('Sorry, [first name]')

  await button(page, 'Back').click()
  await expect(title(page, 'Reject Rosa Rye?')).toBeFocused()
  const goesRound = async (first: Locator) => {
    await page.keyboard.press('Shift+Tab')
    await expect(button(page, 'Close')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(first).toBeFocused()
  }
  await goesRound(reasonField(page))
  await expect(reasonField(page)).toHaveValue('Missing skills')
  await expect(details(page)).toHaveValue('No sourdough')
  await expect(sendEmail(page)).toBeChecked()
  // With the keyboard, also when Enter is pressed twice.
  await button(page, 'Next: write email').focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await expect(title(page, 'Write to Rosa Rye')).toBeFocused()
  await goesRound(field(page, 'Subject'))
  await expect(field(page, 'Subject')).toHaveValue('About bread')
  await expect(field(page, 'Message')).toHaveValue('Sorry, [first name]')
  await expectNothingHappened(email)

  // Without a connection, it stays on this step with everything typed.
  await loseConnection(page)
  await button(page, 'Reject and send').click()
  await expect(alert(page)).toHaveText(unreachable)
  await expect(toasts(page)).toHaveCount(0)
  await expect(button(page, 'Reject and send')).toBeEnabled()
  await expect(field(page, 'Message')).toHaveValue('Sorry, [first name]')
  await page.unroute('**/_serverFn/**')

  const { release } = await holdSending(page)
  await button(page, 'Reject and send').click()
  await expect(button(page, 'Sending…')).toBeDisabled()
  release()
  await expect(
    page.getByText(
      'Olga Owner rejected Rosa Rye: Missing skills: No sourdough',
    ),
  ).toBeVisible()
  expect(await recordedEmails(email)).toMatchObject([
    { subject: 'About bread', body: 'Sorry, Rosa' },
  ])
})

test('the first step says why it failed too, until the next try', async ({
  page,
}) => {
  const email = await openDialog(page, 'Torn Tickets')
  await details(page).fill('No sourdough')
  await loseConnection(page)
  await button(page, 'Reject').click()
  await expect(alert(page)).toHaveText(unreachable)
  await expect(toasts(page)).toHaveCount(0)
  await expect(button(page, 'Reject')).toBeFocused()
  await sendEmail(page).check()
  await button(page, 'Next: write email').click()
  await expect(alert(page)).toHaveCount(0)
  await button(page, 'Reject and send').click()
  await expect(alert(page)).toHaveText(unreachable)
  await button(page, 'Back').click()
  await expect(alert(page)).toHaveCount(0)
  await sendEmail(page).uncheck()
  await page.unroute('**/_serverFn/**')
  await button(page, 'Reject').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await rejections(email)).toEqual([
    { status: 'rejected', details: 'No sourdough' },
  ])
})

test('the dialog says that a teammate was faster, and the name gets the focus', async ({
  page,
}) => {
  const email = await openDialog(page, 'Faster Friends')
  const name = page.getByRole('heading', { name: 'Rosa Rye', level: 1 })
  const setStatus = (status: string) =>
    queryDatabase(
      'open',
      `update application set status = $2 from candidate
       where candidate.id = candidate_id and email = $1`,
      [email, status],
    )
  const beFaster = async (status: string) => {
    await setStatus(status)
    await button(page, 'Reject').click()
    await expect(alert(page)).toHaveText(
      'Someone else changed this application first.',
    )
    await expect(toasts(page)).toHaveCount(0)
  }
  const again = async () => {
    await setStatus('active')
    await page.reload({ waitUntil: 'networkidle' })
    await page.getByRole('button', { name: 'Reject…' }).click()
    await expect(sendEmail(page)).toBeEnabled()
  }
  for (const [status, back] of [
    ['rejected', 'Re-qualify'],
    ['withdrawn', 'Undo withdrawal'],
  ] as const) {
    for (const close of ['Cancel', 'Escape']) {
      await beFaster(status)
      // The page behind it is up to date.
      await expect(page.getByText(back, { exact: true })).toBeVisible()
      if (close === 'Escape') await page.keyboard.press('Escape')
      else await button(page, close).click()
      await expect(page.getByRole('button', { name: back })).toBeVisible()
      await expect(name).toBeFocused()
      await again()
    }
  }

  // Closed before the page is up to date.
  const release = await holdReload(page)
  await beFaster('rejected')
  await button(page, 'Cancel').click()
  await expect(page.getByRole('button', { name: 'Reject…' })).toBeFocused()
  release()
  await expect(page.getByRole('button', { name: 'Re-qualify' })).toBeVisible()
  await expect(name).toBeFocused()
})

for (const width of [1280, 375]) {
  test(`the name gets the focus after a rejection, at ${width}px`, async ({
    page,
  }) => {
    await openDialog(page, `Named Next ${width}`)
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width, height: 500 })
    const name = page.getByRole('heading', { name: 'Rosa Rye', level: 1 })
    const opener = page.getByRole('button', { name: 'Reject…' })
    for (const withEmail of [false, true]) {
      await opener.focus()
      // The name is out of view.
      await name.evaluate((h1) =>
        window.scrollBy(0, h1.getBoundingClientRect().bottom + 1),
      )
      const before = await page.evaluate(() => window.scrollY)
      expect(before).toBeGreaterThan(0)
      await page.keyboard.press('Enter')
      if (withEmail) {
        await sendEmail(page).check()
        await button(page, 'Next: write email').click()
      }
      const release = await holdReload(page)
      await button(page, withEmail ? 'Reject and send' : 'Reject').click()
      await expect(dialog(page)).toHaveCount(0)
      await expect(name).toBeFocused()
      release()
      const requalify = page.getByRole('button', { name: 'Re-qualify' })
      await expect(requalify).toBeAttached()
      await expect(name).toBeFocused()
      expect(await page.evaluate(() => window.scrollY)).toBe(before)
      await page.keyboard.press('Tab')
      await expect(page.getByRole('main').locator(':focus')).toHaveCount(1)
      await expect(name).not.toBeFocused()

      await requalify.click()
      await expect(page.getByRole('combobox', { name: 'Stage' })).toBeFocused()
    }
  })

  test(`closing a message keeps what is typed to search a reason, at ${width}px`, async ({
    page,
  }) => {
    const email = await openDialog(page, `Kept Searches ${width}`)
    await page.setViewportSize({ width, height: 667 })
    const reason = reasonField(page)
    const opener = page
      .getByRole('main')
      .getByRole('button', { name: 'Reject…' })
    const close = page.getByRole('button', { name: 'Close message' })
    await page.route('**/api/auth/sign-out', (route) => route.abort())
    /** A message that stays, over the open dialog. */
    const showMessage = async () => {
      await page.keyboard.press('Escape')
      await expect(dialog(page)).toHaveCount(0)
      await page.getByRole('button', { name: /account menu$/ }).click()
      await page.getByRole('menuitem', { name: 'Sign out' }).click()
      await expect(close).toBeVisible()
      await opener.click()
      await expect(sendEmail(page)).toBeEnabled()
    }
    const cursor = () =>
      reason.evaluate((input: HTMLInputElement) => [
        input.selectionStart,
        input.selectionEnd,
      ])

    for (const [at, typed, result] of [
      [3, 'l', 'skil'],
      [1, 'x', 'sxki'],
    ] as const) {
      await showMessage()
      await reason.pressSequentially('ski')
      for (let i = 3; i > at; i--) await page.keyboard.press('ArrowLeft')
      await close.click()
      await expect(close).toHaveCount(0)
      await expect(dialog(page)).toBeVisible()
      await expect(reason).toHaveValue('ski')
      await expect(reason).toBeFocused()
      expect(await cursor()).toEqual([at, at])
      await expect(options(page)).toHaveText(['Missing skills'])
      await page.keyboard.type(typed)
      await expect(reason).toHaveValue(result)
      // Closes the list.
      await page.keyboard.press('Escape')
      await expect(dialog(page)).toBeVisible()
    }

    // The way to the messages with the keyboard, and the press of a screen reader.
    await showMessage()
    await reason.pressSequentially('ski')
    await page.keyboard.press('Alt+KeyT')
    await expect(reason).toHaveValue('ski')
    await expect(reason).toBeFocused()
    await close.dispatchEvent('click')
    await expect(close).toHaveCount(0)
    await expect(reason).toHaveValue('ski')
    await expect(reason).toBeFocused()
    expect(await cursor()).toEqual([3, 3])
    await expect(options(page)).toHaveText(['Missing skills'])

    // A press elsewhere only closes the list, and so does leaving the field.
    await button(page, 'Reject').click({ force: true })
    await expect(options(page)).toHaveCount(0)
    await expect(reason).toHaveValue('No reason')
    await expect(dialog(page)).toBeVisible()
    await reason.pressSequentially('ski')
    await page.keyboard.press('Tab')
    await expect(reason).toHaveValue('No reason')
    await expectNothingHappened(email)

    await showMessage()
    await chooseReason(page, 'Missing skills')
    await close.click()
    await expect(close).toHaveCount(0)
    await expect(reason).toHaveValue('Missing skills')
    await expect(options(page)).toHaveCount(0)
    await expect(dialog(page)).toBeVisible()
  })
}

test('a note says it when the dialog goes away with the role', async ({
  page,
}) => {
  const email = await openDialog(page, 'Former Bosses')
  await queryDatabase(
    'open',
    `with person as (
       update member set role = 'member' where organization_id =
         (select organization_id from candidate where email = $1)
       returning organization_id, user_id
     )
     insert into job_member (organization_id, job_id, user_id, role)
     select person.organization_id, job_id, user_id, 'can_review'
     from person, application join candidate on candidate.id = candidate_id
     where email = $1
     on conflict (job_id, user_id) do update set role = excluded.role`,
    [email],
  )
  await button(page, 'Reject').click()
  await expect(toasts(page)).toHaveText(
    'Your role on this job does not allow this.',
  )
  await expect(dialog(page)).toHaveCount(0)
  await expect(toasts(page)).toBeVisible()
  await expectNothingHappened(email)
})

test('a note says it when the dialog was closed before the answer', async ({
  page,
}) => {
  const email = await openDialog(page, 'Hasty Closers')
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    await held
    await route.abort()
  })
  await button(page, 'Reject').click()
  await expect(button(page, 'Reject')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  release()
  await expect(toasts(page)).toHaveText(unreachable)
  await expectNothingHappened(email)
})

test('unticking the box after writing an email sends nothing', async ({
  page,
}) => {
  const email = await openDialog(page, 'Changed Minds')
  await sendEmail(page).check()
  await button(page, 'Next: write email').click()
  // An invalid email does not matter either.
  await field(page, 'Subject').fill('')
  await button(page, 'Back').click()
  await sendEmail(page).uncheck()
  await button(page, 'Reject').click()
  await expect(page.getByText('Olga Owner rejected Rosa Rye')).toBeVisible()
  expect(await recordedEmails(email)).toEqual([])
})

test('a reason that is archived during the second step is asked again', async ({
  page,
}) => {
  const email = await openDialog(page, 'Moving Targets')
  await chooseReason(page, 'Other')
  await sendEmail(page).check()
  await button(page, 'Next: write email').click()
  await field(page, 'Message').fill('Sorry')
  await queryDatabase(
    'open',
    `update rejection_reason set archived = true
     where name = 'Other' and organization_id =
       (select organization_id from candidate where email = $1)`,
    [email],
  )
  await button(page, 'Reject and send').click()
  await expect(title(page, 'Reject Rosa Rye?')).toBeVisible()
  const reason = reasonField(page)
  await expect(reason).toBeFocused()
  await expect(reason).toHaveAccessibleDescription(
    '"Other" is no longer in the list. Choose another reason.',
  )
  await expect(alert(page)).toHaveCount(0)
  await expect(toasts(page)).toHaveCount(0)
  await expectNothingHappened(email)

  // The next step waits for another reason.
  await button(page, 'Next: write email').click()
  await expect(reason).toBeFocused()
  await expect(field(page, 'Message')).toHaveCount(0)
  await chooseReason(page, 'No response')
  await button(page, 'Next: write email').click()
  await expect(field(page, 'Message')).toHaveValue('Sorry')
  await button(page, 'Reject and send').click()
  await expect(
    page.getByText('Olga Owner rejected Rosa Rye: No response'),
  ).toBeVisible()
  expect(await recordedEmails(email)).toMatchObject([{ body: 'Sorry' }])
})

test('several people are rejected with a reason and their own email', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Many Letters')
  await createDraft(page, 'Baker', 'Bread')
  const rosa = await addCandidate(page, 'Rosa Rye')
  await page.getByRole('link', { name: 'Baker' }).click()
  const wanda = await addCandidate(page, 'Wanda Wheat')
  await page.getByRole('link', { name: 'Baker' }).click()
  await page.getByRole('button', { name: 'Table' }).click()
  await page.getByLabel('Select all on this page').check()
  const rejecting = page.getByRole('button', { name: 'Reject…' })
  await rejecting.focus()
  await page.keyboard.press('Enter')
  await expect(title(page, 'Reject 2 candidates?')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(rejecting).toBeFocused()
  await rejecting.click()
  await button(page, 'Cancel').click()
  await expect(rejecting).toBeFocused()
  await rejecting.click()
  await chooseReason(page, 'Missing skills')
  await details(page).fill('No sourdough')
  await sendEmail(page).check()
  await button(page, 'Next: write email').click()
  await expect(title(page, 'Write to 2 candidates')).toBeFocused()
  await field(page, 'Message').fill('Sorry, [full name]')
  // The dialog does not wait until the table has loaded again.
  const release = await holdReload(page)
  await button(page, 'Reject and send').click()
  await expect(dialog(page)).toHaveCount(0)
  const selected = page.getByRole('group', { name: 'Selected candidates' })
  for (const name of ['Move to…', 'Reject…']) {
    await expect(selected.getByRole('button', { name })).toBeDisabled()
  }
  await expect(page.getByText('2 candidates rejected')).toHaveCount(0)
  release()
  await expect(page.getByText('2 candidates rejected')).toBeVisible()
  // Nobody is left in this tab.
  await expect(selected).toHaveCount(0)
  for (const [email, name] of [
    [rosa, 'Rosa Rye'],
    [wanda, 'Wanda Wheat'],
  ] as const) {
    expect(await rejections(email)).toEqual([
      { status: 'rejected', details: 'No sourdough' },
    ])
    expect(await recordedEmails(email)).toMatchObject([
      { body: `Sorry, ${name}` },
    ])
  }
})

/** Changes the answer with the reasons, the only one with "inUse". */
const onReasons = (page: Page, answer: (route: Route) => Promise<void>) =>
  page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'POST') return route.continue()
    const response = await route.fetch()
    if ((await response.text()).includes('inUse')) await answer(route)
    else await route.fulfill({ response })
  })

/** Rejects with an email and no reason, from the open dialog. */
async function rejectWithEmail(page: Page, email: string) {
  await sendEmail(page).check()
  await button(page, 'Next: write email').click()
  await button(page, 'Reject and send').click()
  await expect(page.getByText('Olga Owner rejected Rosa Rye')).toBeVisible()
  await expect(dialog(page)).toHaveCount(0)
  expect(await rejections(email)).toEqual([
    { status: 'rejected', details: null },
  ])
  expect(await recordedEmails(email)).toHaveLength(1)
}

test('a search says why the reasons are not there, and rejecting still works', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Lost Reasons')
  await createDraft(page, 'Baker', 'Bread')
  const email = await addCandidate(page, 'Rosa Rye')
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await onReasons(page, async (route) => {
    await held
    await route.abort()
  })
  await page.getByRole('button', { name: 'Reject…' }).click()
  const status = dialog(page).getByRole('status')
  await reasonField(page).fill('xyz')
  await expect(status).toHaveText('Loading the reasons…')
  await expect(page.getByText('Loading the reasons…').last()).toBeVisible()
  release()
  await expect(status).toHaveText(
    'The reasons could not be loaded. You can still reject without one.',
    { timeout: 20_000 },
  )
  await expect(page.getByText(/^No reasons match/)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await rejectWithEmail(page, email)
})

test('rejecting with an email works without any reasons', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Without Reasons')
  await createDraft(page, 'Baker', 'Bread')
  const email = await addCandidate(page, 'Rosa Rye')
  await queryDatabase(
    'open',
    // Otherwise it gets the standard reasons.
    'update organization set rejection_reasons_added = true where name = $1',
    ['Without Reasons'],
  )
  await page.getByRole('button', { name: 'Reject…' }).click()
  await reasonField(page).click()
  await expect(options(page)).toHaveText(['No reason'])
  await page.keyboard.press('Escape')
  await rejectWithEmail(page, email)
})

test('the focus goes back to the button that opened a dialog', async ({
  page,
}) => {
  await openDialog(page, 'Returners')
  await page.keyboard.press('Escape')
  const opener = page.getByRole('main').getByRole('button', { name: 'Reject…' })
  for (const close of ['Escape', 'Cancel', 'Close']) {
    await opener.focus()
    await page.keyboard.press('Enter')
    await expect(dialog(page)).toBeVisible()
    if (close === 'Escape') await page.keyboard.press('Escape')
    else await button(page, close).click()
    await expect(dialog(page)).toHaveCount(0)
    await expect(opener).toBeFocused()
  }
})

test('the dialog closes once the rejection is saved', async ({ page }) => {
  const email = await openDialog(page, 'Slow Pages')
  await sendEmail(page).check()
  await button(page, 'Next: write email').click()
  const release = await holdReload(page)
  await button(page, 'Reject and send').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await rejections(email)).toEqual([
    { status: 'rejected', details: null },
  ])
  // The page still has the old data.
  await expect(
    page.getByRole('button', { name: 'Mark withdrawn' }),
  ).toBeDisabled()
  const done = page.locator('[data-sonner-toast]', { hasText: 'Rejected' })
  await expect(done).toHaveCount(0)
  release()
  await expect(done).toBeVisible()
  await expect(page.getByRole('button', { name: 'Re-qualify' })).toBeVisible()
})

/** The list ends about halfway a row, so that people see there is more. */
async function expectCutRow(page: Page) {
  await reasonField(page).click()
  await expect(options(page)).toHaveCount(8)
  const cut = await page.getByRole('listbox').evaluate((list) => {
    const { bottom } = list.getBoundingClientRect()
    return [...list.children]
      .map((row) => row.getBoundingClientRect())
      .filter((row) => row.top < bottom && row.bottom > bottom)
      .map((row) => (bottom - row.top) / row.height)
  })
  expect(cut).toHaveLength(1)
  expect(cut[0]).toBeGreaterThan(0.3)
  expect(cut[0]).toBeLessThan(0.7)
  await page.keyboard.press('Escape')
}

test('the list of reasons shows that there is more', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openDialog(page, 'Half Rows')
  for (const [width, height] of [
    [1280, 800],
    [375, 667],
    [375, 560],
  ] as const) {
    await page.setViewportSize({ width, height })
    await expectCutRow(page)
  }
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true })

  test('many and long reasons fit, without problems axe can find', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const email = await openDialog(page, 'Fifty Reasons')
    const long = 'x'.repeat(60)
    await queryDatabase(
      'open',
      `insert into rejection_reason (organization_id, name, position)
       select organization_id, case n when 43 then $2 else 'Extra ' || n end, 10 + n
       from candidate, generate_series(1, 43) as n where email = $1`,
      [email, long],
    )
    await page.reload()
    await page.getByRole('button', { name: 'Reject…' }).click()
    /** Nothing is wider than what it scrolls in. */
    const expectFits = async () => {
      for (const part of [dialog(page), page.locator('html')]) {
        expect(
          await part.evaluate((e) => e.scrollWidth - e.clientWidth),
        ).toBeLessThanOrEqual(0)
      }
    }

    await reasonField(page).tap()
    await expect(options(page)).toHaveCount(51)
    await expect(page.getByRole('listbox')).toBeInViewport()
    const last = page.getByRole('option', { name: long })
    await expect(last).not.toBeInViewport()
    expect(await axeProblems(page)).toEqual([])
    // Up from the first one goes to the last.
    await page.keyboard.press('ArrowUp')
    await expect(last).toBeInViewport({ ratio: 1 })
    expect(
      await last.evaluate((e) => e.scrollWidth - e.clientWidth),
    ).toBeLessThanOrEqual(0)
    await page.keyboard.press('Escape')
    // By hand too.
    await reasonField(page).tap()
    await page.getByRole('option').first().hover()
    await page.mouse.wheel(0, 5000)
    await expect(last).toBeInViewport({ ratio: 1 })
    await last.tap()
    await expect(reasonField(page)).toHaveValue(long)
    // It opens at the choice.
    await page.keyboard.press('ArrowDown')
    await expect(last).toBeInViewport({ ratio: 1 })
    await page.keyboard.press('Escape')
    await expectFits()
    expect(await axeProblems(page)).toEqual([])

    await sendEmail(page).check()
    await button(page, 'Next: write email').tap()
    await expect(title(page, 'Write to Rosa Rye')).toBeInViewport()
    await expectFits()
    expect(await axeProblems(page)).toEqual([])

    await queryDatabase(
      'open',
      'update rejection_reason set archived = true where name = $1',
      [long],
    )
    // Sooner, it is the second tap of a double tap, which does nothing.
    await page.waitForTimeout(500)
    await button(page, 'Reject and send').tap()
    await expect(page.getByText(`"${long}" is no longer`)).toBeInViewport()
    await expectFits()
  })
})
