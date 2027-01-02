import type { Locator, Page } from '@playwright/test'
import {
  addCandidate,
  addTeammate,
  createBoard,
  createDraft,
  expect,
  newVisitor,
  openTab,
  password,
  publishDraft,
  queryDatabase,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const unreachable =
  'HirePug could not be reached. Check your connection and try again.'
const signedOut = 'You are signed out. Reload this page to sign in again.'
const notManager = 'Only owners and admins can do this.'
const lost = 'Page not found · HirePug'

const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const toasts = (page: Page) => page.locator('[data-sonner-toast]')
const offline = (page: Page, off = true) => page.context().setOffline(off)

/** Opens a page once React is ready. */
const open = (page: Page, path: string) =>
  page.goto(path, { waitUntil: 'networkidle' })

/** Comes back to a tab after more than the minute in which HirePug does not ask
 * again who is signed in. Needs `page.clock`. */
async function comeBack(page: Page) {
  await page.clock.fastForward(61_000)
  await page.bringToFront()
  await page.evaluate(() =>
    window.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  )
}

/** Signs out in another tab of the same browser. */
async function signOutElsewhere(page: Page) {
  const other = await page.context().newPage()
  await open(other, '/dashboard')
  await other
    .getByRole('button', { name: /account menu$/ })
    .last()
    .click()
  await other.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(button(other, 'Sign in')).toBeVisible()
  await other.close()
}

async function fillSignIn(page: Page, email: string) {
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await button(page, 'Sign in').click()
}

const setRole = (company: string, role: string) =>
  queryDatabase(
    'open',
    `update member set role = $2 from organization
     where organization.id = organization_id and organization.name = $1`,
    [company, role],
  )

/** Two templates of the company's own. */
const addTemplates = (company: string, first: string, second: string) =>
  queryDatabase(
    'open',
    `insert into email_template (organization_id, kind, name, subject, body)
     select id, 'custom', t.name, 'Hi', '<p>Hi</p>'
     from organization, (values ($2), ($3)) as t (name)
     where organization.name = $1`,
    [company, first, second],
  )

/** Questions at the end of the form of the company's only job. */
const addQuestions = (company: string, labels = 'First?,Second?,Third?') =>
  queryDatabase(
    'open',
    `insert into job_question (organization_id, job_id, label, type, required, position)
     select organization_id, job.id, label, 'short_text', false,
       at + (select count(*) from job_question where job_id = job.id)
     from job join organization on organization.id = organization_id,
       unnest(string_to_array($2, ',')) with ordinality as q (label, at)
     where organization.name = $1`,
    [company, labels],
  )

/** Holds the answer to the next save until the function it returns runs. */
async function holdSave(page: Page, works = true) {
  const held = Promise.withResolvers<void>()
  let caught = false
  await page.route('**/_serverFn/**', async (route) => {
    if (caught || route.request().method() === 'GET') return route.fallback()
    caught = true
    const response = works ? await route.fetch() : undefined
    await held.promise
    await (response ? route.fulfill({ response }) : route.abort())
  })
  return held.resolve
}

/** What the person at the keyboard sees around the control with the focus. */
async function expectRing(control: Locator) {
  await expect(control).toBeFocused()
  await expect(control).toHaveCSS('outline-style', 'solid')
  await expect(control).toHaveCSS('outline-width', '3px')
}

test('without a connection, every message says so and nothing typed is lost', async ({
  page,
  browser,
}) => {
  const email = await signUpWithCompany(page, 'Olga Owner', 'Cut Off')
  await createDraft(page, 'Cook', 'Work')
  const job = page.url()

  // A form, and a floating message.
  await open(page, job)
  await page.getByLabel('Job title').fill('Chef')
  await offline(page)
  await button(page, 'Save changes').click()
  await expect(page.getByText(unreachable).first()).toBeVisible()
  await expect(page.getByLabel('Job title')).toHaveValue('Chef')
  await expect(page.getByText('Failed to fetch')).toHaveCount(0)
  await offline(page, false)
  await open(page, '/dashboard/notifications')
  await offline(page)
  await page.getByRole('switch').first().click()
  await expect(toasts(page).getByText(unreachable)).toBeVisible()
  await offline(page, false)

  // The note of a list. What is typed stays beside it.
  await open(page, '/settings/stages')
  await button(page, 'Add stage').click()
  await page.getByLabel('Name of the new stage').fill('Trial day')
  await offline(page)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('status').getByText(unreachable)).toBeVisible()
  await expect(page.getByLabel('Name of the new stage')).toHaveValue(
    'Trial day',
  )
  await offline(page, false)

  const visitor = await newVisitor(browser, new URL(job).origin)
  await open(visitor, '/sign-in')
  await offline(visitor)
  await fillSignIn(visitor, email)
  await expect(visitor.getByRole('alert')).toHaveText(unreachable)
  await expect(visitor.getByLabel('Email')).toHaveValue(email)
  await offline(visitor, false)
  await button(visitor, 'Sign in').click()
  await expect(visitor.getByRole('heading', { name: 'Home' })).toBeVisible()
})

test('a failed Undo keeps its button, in every list', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Try Again')
  await createDraft(page, 'Cook', 'Work')
  const job = page.url().replace(/\/details.*/, '')
  await addQuestions('Try Again')
  const main = page.getByRole('main')
  const undo = button(page, 'Undo')

  /** Undoes a change without a connection, and again with one. */
  async function tryTwice(changed: Locator, before: Locator) {
    await expect(changed).toBeVisible()
    await offline(page)
    await undo.click()
    await expect(page.getByRole('status').getByText(unreachable)).toBeVisible()
    await expect(undo).toBeFocused()
    await expect(undo).toHaveCount(1)
    // A second time without a connection.
    await page.keyboard.press('Enter')
    await expect(undo).toBeFocused()
    await expect(page.getByText(unreachable)).toHaveCount(1)
    await offline(page, false)
    await undo.click()
    await expect(before).toBeVisible()
    await expect(undo).toHaveCount(0)
    await expect(page.getByText(unreachable)).toHaveCount(0)
  }

  for (const path of ['/settings/stages', `${job}/stages`]) {
    await open(page, path)
    await button(page, 'Rename Screening').click()
    await page.getByLabel('Stage name').fill('First call')
    await page.keyboard.press('Enter')
    await tryTwice(
      button(page, 'Rename First call'),
      button(page, 'Rename Screening'),
    )

    // After a move, the focus is elsewhere when it works.
    await button(page, 'Move Screening down').click()
    await expect(undo).toBeVisible()
    await tryTwice(
      page.getByText('Screening moved down.'),
      button(page, 'Move Screening up').and(page.locator(':disabled')),
    )
    await expect(button(page, 'Rename Screening')).toBeFocused()
  }

  // A newer change replaces the note, and its Undo is for that change.
  await button(page, 'Move Screening down').click()
  await expect(undo).toBeVisible()
  await offline(page)
  await undo.click()
  await expect(page.getByText(unreachable)).toBeVisible()
  await offline(page, false)
  await button(page, 'Rename Interview').click()
  await expect(page.getByText(unreachable)).toHaveCount(0)
  await page.getByLabel('Stage name').fill('Talk')
  // Not with Enter, which does nothing while the list still loads after the failed Undo.
  await button(page, 'Save name').click()
  await expect(page.getByText('Interview is now called Talk.')).toBeVisible()
  await undo.click()
  await expect(button(page, 'Rename Interview')).toBeVisible()
  // Screening stays where it was moved to.
  await expect(button(page, 'Move Screening up')).toBeEnabled()

  await open(page, `${job}/form`)
  await button(page, 'Move down: First?').click()
  await tryTwice(
    page.getByText('“First?” moved down.'),
    button(page, 'Move up: First?').and(page.locator(':disabled')),
  )

  await open(page, '/settings/departments')
  await button(page, 'Add department').click()
  await page.getByLabel('Name of the new department').fill('Sales')
  await page.keyboard.press('Enter')
  await button(page, 'Delete Sales').click()
  await tryTwice(page.getByText('Sales deleted.'), button(page, 'Rename Sales'))
  await expect(button(page, 'Rename Sales')).toBeFocused()

  await addTemplates('Try Again', 'Later', 'Never')
  await open(page, '/settings/templates')
  await button(page, 'Delete Later').click()
  await tryTwice(
    page.getByText('Later deleted.', { exact: true }),
    main.getByRole('link', { name: 'Later', exact: true }),
  )
  // Two quick clicks bring back one template.
  await button(page, 'Delete Never').click()
  await undo.dblclick()
  const never = main.getByRole('link', { name: 'Never', exact: true })
  await expect(never).toBeVisible()
  await button(page, 'Delete Never').click()
  await expect(undo).toBeVisible()
  await offline(page)
  await undo.click()
  await expect(page.getByText(unreachable)).toBeVisible()
  await offline(page, false)
  await undo.dblclick()
  await expect(never).toBeVisible()
  await open(page, '/settings/templates')
  await expect(never).toHaveCount(1)
})

test('a failed Undo says so at once, and does not wait for the list', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'At Once')
  await createDraft(page, 'Cook', 'Work')
  const job = page.url().replace(/\/details.*/, '')
  await addQuestions('At Once')
  const undo = button(page, 'Undo')
  const requests = '**/_serverFn/**'

  /** Undoes without a server, and again while the list still loads. `waiting`
   * is a button that is disabled until it has. */
  async function twice(changed: Locator, waiting: Locator, before: Locator) {
    await expect(changed).toBeVisible()
    await expect(undo).toBeVisible()
    await expect(waiting).toBeEnabled()
    // Aborted, because without a connection the list is not tried again.
    await page.route(requests, (route) => route.abort())
    await undo.click()
    await expect(page.getByRole('status').getByText(unreachable)).toBeVisible({
      timeout: 2000,
    })
    await expect(undo).toBeFocused()
    await expect(waiting).toBeDisabled()

    // The connection is back, and the first list arrives before the answer.
    await page.unroute(requests)
    let saves = 0
    let asked = 0
    let loaded = 0
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(requests, async (route) => {
      if (route.request().method() === 'POST') {
        saves++
        await held
        return route.continue()
      }
      asked++
      await route.fulfill({ response: await route.fetch() })
      loaded++
    })
    await undo.click()
    await expect.poll(() => loaded > 0 && loaded === asked).toBe(true)
    // Until the page has shown what it got.
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    )
    await expect(waiting).toBeDisabled()
    expect(saves).toBe(1)
    release()
    await expect(before).toBeVisible()
    await expect(undo).toHaveCount(0)
    await expect(page.getByText(unreachable)).toHaveCount(0)
    expect(saves).toBe(1)
    await page.unroute(requests)
  }

  for (const path of ['/settings/stages', `${job}/stages`]) {
    await open(page, path)
    await button(page, 'Move Screening down').click()
    await twice(
      page.getByText('Screening moved down.'),
      button(page, 'Move Screening up'),
      button(page, 'Move Screening up').and(page.locator(':disabled')),
    )
  }

  await open(page, `${job}/form`)
  await button(page, 'Move down: First?').click()
  await twice(
    page.getByText('“First?” moved down.'),
    button(page, 'Move up: First?'),
    button(page, 'Move up: First?').and(page.locator(':disabled')),
  )

  await open(page, '/settings/departments')
  await button(page, 'Add department').click()
  await page.getByLabel('Name of the new department').fill('Sales')
  await page.keyboard.press('Enter')
  await button(page, 'Delete Sales').click()
  await twice(
    page.getByText('Sales deleted.'),
    button(page, 'Add department'),
    button(page, 'Rename Sales'),
  )
})

test('the Undo button keeps some space from the edge of its note', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Some Space')
  await open(page, '/settings/stages')
  await button(page, 'Move Screening down').click()
  const note = page.getByRole('status').filter({ has: button(page, 'Undo') })
  await expect(note).toContainText('Screening moved down.')
  expect((await note.boundingBox())!.height).toBe(52)

  await page.setViewportSize({ width: 375, height: 667 })
  await offline(page)
  await button(page, 'Undo').click()
  const text = note.getByText(unreachable)
  await expect(text).toBeVisible()
  const box = (await note.boundingBox())!
  const words = (await text.boundingBox())!
  const undo = (await button(page, 'Undo').boundingBox())!
  // On a line of its own.
  expect(undo.y).toBeGreaterThanOrEqual(words.y + words.height)
  expect(box.y + box.height - undo.y - undo.height).toBeGreaterThanOrEqual(4)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  )
})

test('Undo brings back one template, also after an answer that was lost', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Once Only')
  await addTemplates('Once Only', 'Twin', 'Twin')
  const twins = page
    .getByRole('main')
    .getByRole('link', { name: 'Twin', exact: true })
  const undo = button(page, 'Undo')
  const error = page.getByRole('status').getByText(unreachable)
  const requests = '**/_serverFn/**'
  const undoInVain = async () => {
    await undo.click()
    await expect(error).toBeVisible({ timeout: 2000 })
    await expect(undo).toBeFocused()
  }

  // Not saved: with the other one there, it still comes back.
  await open(page, '/settings/templates')
  await button(page, 'Delete Twin').first().click()
  await expect(page.getByText('Twin deleted.', { exact: true })).toBeVisible()
  await expect(twins).toHaveCount(1)
  await page.route(requests, (route) => route.abort())
  await undoInVain()
  await undoInVain()
  await page.unroute(requests)
  await offline(page)
  await undoInVain()
  await offline(page, false)
  await undo.click()
  await expect(twins).toHaveCount(2)
  await expect(undo).toHaveCount(0)
  await expect(error).toHaveCount(0)
  await open(page, '/settings/templates')
  await expect(twins).toHaveCount(2)

  // Saved, but the page does not know.
  await button(page, 'Delete Twin').first().click()
  await expect(twins).toHaveCount(1)
  await page.route(
    requests,
    async (route) => {
      await route.fetch()
      await route.abort()
    },
    { times: 1 },
  )
  await undoInVain()
  await undo.click()
  await expect(undo).toHaveCount(0)
  await expect(error).toHaveCount(0)
  await expect(twins).toHaveCount(2)
  await open(page, '/settings/templates')
  await expect(twins).toHaveCount(2)

  // Someone who went on to another button stays there.
  await button(page, 'Delete Twin').first().click()
  await expect(twins).toHaveCount(1)
  let fail = () => {}
  const held = new Promise<void>((resolve) => (fail = resolve))
  await page.route(
    requests,
    async (route) => {
      await held
      await route.abort()
    },
    { times: 1 },
  )
  await undo.click()
  await button(page, 'Delete Twin').focus()
  fail()
  await expect(error).toBeVisible()
  await expect(undo).toBeVisible()
  await expect(button(page, 'Delete Twin')).toBeFocused()

  await twins.click()
  await page.getByLabel('Template name').fill('Solo')
  await button(page, 'Save template').click()
  await expect(
    toasts(page).getByText('Solo saved', { exact: true }),
  ).toBeVisible()
})

test('a newer deletion keeps its note when the Undo before it fails', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Two Gone')
  await addTemplates('Two Gone', 'Later', 'Never')
  await open(page, '/settings/templates')
  await button(page, 'Delete Later').click()
  await expect(page.getByText('Later deleted')).toBeVisible()
  let fail = () => {}
  const held = new Promise<void>((resolve) => (fail = resolve))
  await page.route(
    '**/_serverFn/**',
    async (route) => {
      await held
      await route.abort()
    },
    { times: 1 },
  )
  await button(page, 'Undo').click()
  await button(page, 'Delete Never').click()
  await expect(page.getByText('Never deleted')).toBeVisible()
  const failed = page.waitForEvent('requestfailed')
  fail()
  await failed
  await button(page, 'Undo').click()
  await expect(button(page, 'Delete Never')).toBeVisible()
  await expect(button(page, 'Delete Later')).toHaveCount(0)
  await expect(page.getByText(unreachable)).toHaveCount(0)
})

test('after an Undo by keyboard, the focus is on what came back', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Back Again')
  await createDraft(page, 'Cook', 'Work')
  const job = page.url().replace(/\/details.*/, '')
  await addQuestions('Back Again')
  await addTemplates('Back Again', 'Twin', 'Twin')
  const undo = button(page, 'Undo')
  const undoByKeyboard = async () => {
    await expect(undo).toBeVisible()
    await undo.focus()
    await page.keyboard.press('Enter')
  }

  // The restored one of two equal templates is the one that was not there.
  await open(page, '/settings/templates')
  const edits = page.getByRole('link', { name: 'Edit Twin', exact: true })
  await button(page, 'Delete Twin').first().click()
  await expect(edits).toHaveCount(1)
  const other = await edits.getAttribute('href')
  const restored = page.locator(
    `a[aria-label="Edit Twin"]:not([href="${other}"])`,
  )
  await undoByKeyboard()
  await expectRing(restored)

  // Also after an Undo that failed.
  await restored.locator('..').getByRole('button').click()
  await expect(edits).toHaveCount(1)
  await offline(page)
  await undoByKeyboard()
  await expect(page.getByText(unreachable)).toBeVisible()
  await expect(undo).toBeFocused()
  await offline(page, false)
  await page.keyboard.press('Enter')
  await expectRing(restored)

  // Someone who went on to another control stays there.
  await restored.locator('..').getByRole('button').click()
  await expect(edits).toHaveCount(1)
  let release = await holdSave(page)
  await undoByKeyboard()
  const add = page.getByRole('link', { name: 'Add template' })
  await add.focus()
  release()
  await expect(edits).toHaveCount(2)
  await expect(add).toBeFocused()

  // Without Undo, the note has as much space on its right as on its left.
  release = await holdSave(page, false)
  release()
  await button(page, 'Delete Twin').first().click()
  const text = page.getByRole('status').getByText(unreachable)
  await expect(text).toBeVisible()
  const words = (await text.boundingBox())!
  const note = (await text.locator('..').boundingBox())!
  expect(words.x - note.x).toBeCloseTo(18)
  expect(note.x + note.width - words.x - words.width).toBeCloseTo(18)

  await open(page, `${job}/form`)
  const edit = button(page, 'Edit: First?')
  await button(page, 'Move down: First?').click()
  await undoByKeyboard()
  await expectRing(edit)

  await edit.click()
  await page.getByLabel('Question', { exact: true }).fill('Changed?')
  await page.keyboard.press('Enter')
  await expect(button(page, 'Edit: Changed?')).toBeVisible()
  await undoByKeyboard()
  await expectRing(edit)

  await button(page, 'Add question').click()
  await page.getByLabel('Question', { exact: true }).fill('Fourth?')
  await page.keyboard.press('Enter')
  await expect(button(page, 'Edit: Fourth?')).toBeVisible()
  await undoByKeyboard()
  await expect(button(page, 'Edit: Fourth?')).toHaveCount(0)
  await expectRing(button(page, 'Add question'))

  await button(page, 'Move down: First?').click()
  await expect(undo).toBeVisible()
  release = await holdSave(page)
  await undoByKeyboard()
  await button(page, 'Edit: Third?').focus()
  release()
  await expect(undo).toHaveCount(0)
  await expect(button(page, 'Edit: Third?')).toBeFocused()
})

test('a question deleted during an Undo keeps its note', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Newer News')
  await createDraft(page, 'Cook', 'Work')
  const job = page.url().replace(/\/details.*/, '')
  await addQuestions('Newer News')
  await open(page, `${job}/form`)
  const undo = button(page, 'Undo')
  const deleted = page.getByRole('status').getByText('Question deleted.')
  const up = button(page, 'Move up: Second?')
  const down = button(page, 'Move down: Second?')
  const remove = async (question: string) => {
    await button(page, `Delete: ${question}`).click()
    await button(page, 'Delete').click()
  }

  // The deletion is done first. The list waits for the Undo too.
  await button(page, 'Move down: First?').click()
  await expect(undo).toBeVisible()
  let release = await holdSave(page)
  await undo.click()
  await remove('Third?')
  await expect(deleted).toBeVisible()
  await expect(up.or(down).locator(':scope:enabled')).toHaveCount(0)
  release()
  await expect(up).toBeEnabled()
  await expect(deleted).toBeVisible()
  await expect(undo).toHaveCount(0)
  await expect(toasts(page)).toHaveCount(0)

  // The Undo ends first, and fails.
  await up.click()
  await expect(undo).toBeVisible()
  const releaseUndo = await holdSave(page, false)
  await undo.click()
  await expect(down).toBeDisabled()
  release = await holdSave(page)
  await remove('First?')
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  releaseUndo()
  await expect(toasts(page)).toHaveText([unreachable])
  await expect(button(page, 'Move down: Second?')).toBeDisabled()
  release()
  await expect(deleted).toBeVisible()
  await expect(undo).toHaveCount(0)
  await expect(page.getByText(unreachable)).toHaveCount(1)
})

test('signing out in another tab leads to signing in, and back', async ({
  page,
  browser,
}) => {
  test.slow()
  const email = await signUpWithCompany(page, 'Olga Owner', 'Tab Closed')
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two'],
  })
  const table = `${board}?view=table&q=Ann`
  const row = page.getByRole('row', { name: 'Ann One' })
  await page.clock.install()
  await open(page, table)
  await expect(row).toBeVisible()
  const address = page.url()

  // Without a connection is not the same as signed out.
  await page.route('**/_serverFn/**', (route) => route.abort())
  const failed = page.waitForEvent('requestfailed')
  await comeBack(page)
  await failed
  await expect(row).toBeVisible()
  await page.unroute('**/_serverFn/**')
  await offline(page)
  await comeBack(page)
  await expect(row).toBeVisible()
  await offline(page, false)

  // The page finds out by itself that the connection is back. Until then it
  // keeps asking who is signed in, and would go to Sign in before it is told to.
  const viewer = page.waitForResponse(
    async (answer) =>
      answer.url().includes('/_serverFn/') &&
      answer.ok() &&
      (await answer.text()).includes(email),
  )
  await comeBack(page)
  await viewer
  await expect(row).toBeVisible()

  await signOutElsewhere(page)
  await comeBack(page)
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await fillSignIn(page, email)
  await expect(row).toBeVisible()
  expect(page.url()).toBe(address)
  await expect(page.getByRole('row', { name: 'Ben Two' })).toHaveCount(0)

  // With unsaved changes, without a question about them.
  await open(page, board.replace('applicants', 'details'))
  // Browsers only ask after a click on the page.
  await page.getByLabel('Job title').click()
  await page.getByLabel('Job title').fill('Chef')
  let asked = 0
  page.on('dialog', (dialog) => {
    asked++
    void dialog.accept()
  })
  await signOutElsewhere(page)
  await comeBack(page)
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  expect(asked).toBe(0)

  // Someone of another company signs in there.
  const visitor = await newVisitor(browser, new URL(address).origin)
  const stranger = await signUpWithCompany(visitor, 'Sam Else', 'Other Desk')
  await fillSignIn(page, stranger)
  await expect(
    page.getByRole('heading', { name: 'Page not found' }),
  ).toBeVisible()
  await expect(page.getByText('Other Desk')).toBeVisible()
  await expect(page.getByText(/Tab Closed|Cook|Olga/)).toHaveCount(0)
  await page.getByRole('link', { name: 'Go to Jobs' }).click()
  await expect(page.getByRole('heading', { name: 'Jobs' })).toBeVisible()
  await expect(page.getByText('Cook')).toHaveCount(0)
  await open(page, '/dashboard/notifications')
  await page.getByRole('switch').first().click()
  await expect(page.getByText('Changes saved')).toBeVisible()
})

test('signing out elsewhere asks nothing about an unsaved note', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tab Noted')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await page.clock.install()
  await open(page, board)
  await page.getByRole('link', { name: 'Ann One' }).click()
  await openTab(page, 'Notes')
  await page.getByLabel('Add a note').click()
  await page.getByLabel('Add a note').fill('Good questions')
  let asked = 0
  page.on('dialog', (dialog) => {
    asked++
    void dialog.accept()
  })
  await signOutElsewhere(page)
  await comeBack(page)
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  expect(asked).toBe(0)
})

test('someone who left their last company gets the page to create one', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Last One')
  await page.clock.install()
  await open(page, '/dashboard/jobs')
  await queryDatabase(
    'open',
    `delete from member using organization
     where organization.id = organization_id and name = $1`,
    ['Last One'],
  )
  await comeBack(page)
  await expect(page).toHaveURL(/\/create-organization$/)
  await expect(page.getByLabel('Company name')).toBeVisible()
})

test('after losing access, the page and its tab say so', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Gone Now')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await publishDraft(page)
  const title = mia.getByRole('heading', { name: 'Page not found' })
  const text = mia.getByText(
    'It may have been removed, or you may no longer have access to it.',
  )

  for (const { at, act } of [
    { at: board, act: () => button(mia, 'Move Ann One to another stage') },
    { at: 'application', act: () => button(mia, 'Mark withdrawn') },
  ]) {
    await shareJobs('Gone Now')
    await mia.setViewportSize({ width: 1280, height: 720 })
    await open(mia, board)
    if (at === 'application') {
      await mia.getByRole('link', { name: 'Ann One' }).click()
      await expect(mia).toHaveTitle('Ann One, Cook · HirePug')
    } else {
      await expect(mia).toHaveTitle('Cook · HirePug')
    }
    await queryDatabase(
      'open',
      `delete from job_member using "user", organization
       where "user".id = user_id and "user".name = 'Mia Mate'
         and organization.id = organization_id and organization.name = $1`,
      ['Gone Now'],
    )
    await act().click()
    if (at === board) {
      await mia.getByRole('menuitem', { name: /Interview/ }).click()
    }
    await expect(title).toBeVisible()
    await expect(mia).toHaveTitle(lost)
    await expect(text).toBeVisible()
    await expect(mia.getByText('Check the address.')).toHaveCount(0)

    const toast = toasts(mia).first()
    await expect(toast).toBeVisible()
    // Stays while the pointer is on it, also when it is where it ends up.
    await toast.hover()
    for (const width of [768, 1280, 1440]) {
      await mia.setViewportSize({ width, height: 720 })
      await expect
        .poll(async () => {
          const box = (await toast.boundingBox())!
          const words = (await text.boundingBox())!
          return [words.y + words.height <= box.y, box.y + box.height <= 720]
        })
        .toEqual([true, true])
    }
    await mia.setViewportSize({ width: 375, height: 667 })
    expect(await mia.evaluate(() => document.documentElement.scrollWidth)).toBe(
      375,
    )

    await mia.getByRole('link', { name: 'Go to Jobs' }).click()
    await expect(mia).toHaveTitle('Jobs · HirePug')
    await mia.goBack()
    await expect(title).toBeVisible()
    await expect(mia).toHaveTitle(lost)
    await mia.goForward()
    await expect(mia).toHaveTitle('Jobs · HirePug')
  }

  const unknown = crypto.randomUUID()
  for (const path of [
    `jobs/${unknown}/applicants`,
    `jobs/${unknown}`,
    `applications/${unknown}`,
    `candidates/${unknown}`,
  ]) {
    const answer = await mia.goto(`/dashboard/${path}`)
    expect(await answer!.text()).toContain(`<title>${lost}</title>`)
    await expect(text).toBeVisible()
    await expect(mia).toHaveTitle(lost)
  }
  await mia.goto('/dashboard/nothing')
  await expect(mia.getByText('Check the address.')).toBeVisible()
  await expect(mia).toHaveTitle('HirePug')
})

test('an export that is refused says why', async ({ page }) => {
  test.slow()
  const email = await signUpWithCompany(page, 'Olga Owner', 'No Files')
  await createDraft(page, 'Cook', 'Work')
  await addCandidate(page, 'Ann One')
  await page.getByRole('link', { name: /see all applications/ }).click()
  await expect(page.getByText('Personal data')).toBeVisible()
  const candidate = page.url()

  const tab = async (path: string) => {
    const opened = await page.context().newPage()
    await open(opened, path)
    return opened
  }
  const list = await tab('/dashboard/candidates')
  const person = await tab(candidate)
  const settings = await tab('/settings/organization')
  await button(settings, 'Delete organization').click()

  const cases = [
    {
      at: list,
      click: async () => {
        await list.getByRole('button', { name: /^Export .*CSV$/ }).click()
        await list.getByRole('menuitem', { name: /^Candidates/ }).click()
      },
    },
    {
      at: person,
      click: () => person.getByRole('link', { name: 'Download data' }).click(),
    },
    {
      at: settings,
      click: () =>
        settings.getByRole('link', { name: 'Export them as CSV' }).click(),
    },
  ]
  let files = 0
  for (const { at } of cases) at.on('download', () => files++)
  const refused = async (message: string) => {
    for (const { at, click } of cases) {
      const address = at.url()
      for (let times = 0; times < 3; times++) await click()
      await expect(toasts(at)).toHaveText([message])
      expect(at.url()).toBe(address)
    }
    expect(files).toBe(0)
  }

  await setRole('No Files', 'member')
  await refused(notManager)
  await setRole('No Files', 'owner')
  await offline(page)
  await refused(unreachable)
  await offline(page, false)
  await signOutElsewhere(page)
  await refused(signedOut)

  await page.goto('/sign-in')
  await fillSignIn(page, email)
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
  for (const { at, click } of cases) {
    // A message that is still there goes away.
    await setRole('No Files', 'member')
    await click()
    await expect(toasts(at)).toHaveText([notManager])
    await setRole('No Files', 'owner')
    const started = at.waitForEvent('download')
    await click()
    await started
    await expect(toasts(at)).toHaveCount(0, { timeout: 2000 })
  }
})

test('an open menu keeps some space from the edges of a phone', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Edge One')
  await page.goto('/create-organization')
  await expect(button(page, 'Continue')).toBeEnabled()
  await page.getByLabel('Company name').fill('Edge Two')
  await expect(page.getByText(/is available\./)).toBeVisible()
  await button(page, 'Continue').click()
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
  await createDraft(page, 'Cook', 'Work')
  const job = page.url()
  await addCandidate(page, 'Ann One')
  await page.setViewportSize({ width: 375, height: 667 })
  const menu = page.getByRole('menu')
  const boxes = async (trigger: Locator) => {
    // An open menu hides the rest of the page from Playwright's roles.
    const at = (await trigger.boundingBox())!
    await trigger.click()
    await expect(menu).toBeVisible()
    // Not while it grows.
    await menu.evaluate((element) =>
      Promise.all(element.getAnimations().map(({ finished }) => finished)),
    )
    const box = (await menu.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(8)
    expect(box.x + box.width).toBeLessThanOrEqual(367)
    return { box, at }
  }

  await open(page, '/dashboard/candidates')
  await boxes(page.getByRole('button', { name: /^Export .*CSV$/ }))
  for (const item of await menu.getByRole('menuitem').all()) {
    expect(
      await item.evaluate(
        ({ scrollWidth, clientWidth }) => scrollWidth <= clientWidth,
      ),
    ).toBe(true)
  }

  await open(page, job)
  for (const trigger of [
    page.getByRole('button', { name: /account menu$/ }).first(),
    page.getByRole('button', { name: /Switch organization$/ }),
    button(page, 'More'),
  ]) {
    const { box, at } = await boxes(trigger)
    expect(Math.abs(box.y - at.y - at.height)).toBeLessThanOrEqual(8)
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
  }
})

test('an answer without content says that something went wrong, and the button keeps the focus', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Empty Answers')
  await createDraft(page, 'Cook', 'Work')
  const job = page.url()
  await addCandidate(page, 'Ann One')
  const candidate = page.url()
  // Such as from a proxy.
  const failSaves = () =>
    page.route('**/_serverFn/**', (route) =>
      route.request().method() === 'GET'
        ? route.fallback()
        : route.fulfill({ status: 500 }),
    )
  const wrong = page.getByText('Something went wrong. Please try again.')
  const pressTwice = async (save: Locator) => {
    await save.focus()
    for (let press = 0; press < 2; press++) {
      const answer = page.waitForResponse(
        (response) => response.status() === 500,
      )
      await page.keyboard.press('Enter')
      await answer
      await expect(wrong).toBeVisible()
      await expect(save).toBeFocused()
    }
    await expect(page.getByText('Invariant')).toHaveCount(0)
  }

  await open(page, job)
  await page.getByLabel('Job title').fill('Chef')
  await failSaves()
  await pressTwice(button(page, 'Save changes'))
  await page.unrouteAll()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'Chef' })).toBeVisible()

  await open(page, candidate)
  await page.getByRole('link', { name: /^Edit details and/ }).click()
  await button(page, 'Edit details').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Full name').fill('Ann Two')
  await failSaves()
  await pressTwice(dialog.getByRole('button', { name: 'Save', exact: true }))
  await page.unrouteAll()
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Ann Two' })).toBeVisible()
})

test('after a wrong password, the focus is where the person left it', async ({
  page,
  browser,
}) => {
  const email = await signUpWithCompany(page, 'Olga Owner', 'Wrong Keys')
  const visitor = await newVisitor(browser, new URL(page.url()).origin)
  await open(visitor, '/sign-in')
  const emailField = visitor.getByLabel('Email')
  const secret = visitor.getByLabel('Password')
  const submit = button(visitor, 'Sign in')
  const refused = visitor.getByRole('alert')
  const attempts = '**/api/auth/sign-in/email'

  // An empty field gets the focus, as before.
  await emailField.fill(email)
  await secret.press('Tab')
  await visitor.keyboard.press('Enter')
  await expect(secret).toBeFocused()

  await secret.fill('not the password')
  await visitor.keyboard.press('Tab')
  await expect(submit).toBeFocused()
  // The server refuses a fourth attempt within ten seconds.
  let answer = visitor.waitForResponse(attempts)
  await visitor.keyboard.press('Enter')
  expect((await answer).status()).toBe(401)
  await expect(refused).toBeVisible()
  await expect(submit).toBeFocused()

  // Someone who went on to another field stays there.
  const held = Promise.withResolvers<void>()
  await visitor.route(
    attempts,
    async (route) => {
      await held.promise
      await route.continue()
    },
    { times: 1 },
  )
  await visitor.keyboard.press('Enter')
  await expect(submit).toBeDisabled()
  await emailField.focus()
  held.resolve()
  await expect(refused).toBeVisible()
  await expect(submit).toBeEnabled()
  await expect(emailField).toBeFocused()

  answer = visitor.waitForResponse(attempts)
  await secret.press('Enter')
  await answer
  await expect(refused).toBeVisible()
  await expect(submit).toBeEnabled()
  await expect(secret).toBeFocused()
  await visitor.context().close()
})

test('an Undo of a move says that the list has changed meanwhile', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Own Changes')
  await createDraft(page, 'Cook', 'Work')
  const job = page.url().replace(/\/details.*/, '')
  await addQuestions('Own Changes')
  await open(page, `${job}/form`)
  await button(page, 'Move down: First?').click()
  await expect(button(page, 'Undo')).toBeVisible()
  await expect(button(page, 'Move up: First?')).toBeEnabled()
  // The Undo reaches the server after the deletion.
  const held = Promise.withResolvers<void>()
  await page.route(
    '**/_serverFn/**',
    async (route) => {
      await held.promise
      await route.continue()
    },
    { times: 1 },
  )
  await button(page, 'Undo').click()
  await button(page, 'Delete: Third?').click()
  await button(page, 'Delete').click()
  await expect(page.getByText('Question deleted.')).toBeVisible()
  held.resolve()
  await expect(
    page.getByText(
      'The list has changed meanwhile, so its order was not saved.',
    ),
  ).toBeVisible()
  await expect(page.getByText('Someone else changed')).toHaveCount(0)
})

test('a saved template says so in view, and moves nobody who went on', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Seen Saves')
  await addTemplates('Seen Saves', 'Later', 'Never')
  const title = page.getByRole('heading', { name: 'Sent automatically' })
  const saved = (name: string) =>
    toasts(page).getByText(`${name} saved`, { exact: true })
  for (const [width, height] of [
    [1280, 720],
    [375, 667],
  ] as const) {
    await page.setViewportSize({ width, height })
    await open(page, '/settings/templates')
    await page.getByRole('link', { name: 'Edit Later' }).click()
    await page.getByLabel('Subject').fill(`At ${width}`)
    await button(page, 'Save template').click()
    await expect(title).toBeVisible()
    await expect(saved('Later')).toBeInViewport({ ratio: 1 })

    await page.getByRole('link', { name: 'Add template' }).click()
    await page.getByLabel('Template name').fill(`New ${width}`)
    await page.getByLabel('Subject').fill('Hi')
    await page.getByRole('textbox', { name: 'Message' }).fill('Hi')
    await button(page, 'Save template').click()
    await expect(title).toBeVisible()
    await expect(saved(`New ${width}`)).toBeInViewport({ ratio: 1 })

    await page.reload({ waitUntil: 'networkidle' })
    await expect(title).toBeVisible()
    await expect(page.getByText(/ saved/)).toHaveCount(0)
  }

  await page.getByRole('link', { name: 'Edit Never' }).click()
  await page.getByLabel('Subject').fill('Changed')
  const release = await holdSave(page)
  await button(page, 'Save template').click()
  await page.getByRole('link', { name: 'Candidates', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Candidates' })).toBeVisible()
  release()
  await expect(saved('Never')).toBeVisible()
  await expect(page).toHaveURL(/\/dashboard\/candidates$/)
})

test('the button on an empty Home stays within its card on a phone', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tight Cards')
  const link = page.getByRole('link', { name: 'Choose someone to interview' })
  for (const width of [375, 320, 1280]) {
    await page.setViewportSize({ width, height: 667 })
    await open(page, '/dashboard')
    const { room, cut, sideways } = await link.evaluate((element) => {
      const card = element.closest('section')!
      return {
        room:
          card.getBoundingClientRect().right -
          parseFloat(getComputedStyle(card).paddingRight) -
          element.getBoundingClientRect().right,
        cut: element.scrollWidth > element.clientWidth,
        sideways: document.documentElement.scrollWidth > window.innerWidth,
      }
    })
    expect(room, `at ${width}px`).toBeGreaterThanOrEqual(0)
    expect({ cut, sideways }).toEqual({ cut: false, sideways: false })
  }
})

const listChanged =
  'The list has changed meanwhile, so its order was not saved.'
const expectQuestions = (page: Page, labels: string[]) =>
  expect(page.locator('ol [data-item] span.text-\\[17px\\]')).toHaveText(labels)

test('a refused move of a question says so in view, and keeps the focus', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 667 })
  await signUpWithCompany(page, 'Olga Owner', 'Longer Lists')
  await createDraft(page, 'Cook', 'Work')
  const job = page.url().replace(/\/details.*/, '')
  await addQuestions('Longer Lists', 'First?,Second?,Third?,Fourth?,Fifth?')
  await open(page, `${job}/form`)
  await addQuestions('Longer Lists', 'Sixth?,Seventh?,Eighth?')
  const down = button(page, 'Move down: First?')
  await down.focus()
  await page.keyboard.press('Enter')
  const text = page.getByRole('status').getByText(listChanged)
  await expect(text).toBeInViewport({ ratio: 1 })
  await expectQuestions(
    page,
    'First?,Second?,Third?,Fourth?,Fifth?,Sixth?,Seventh?,Eighth?'.split(','),
  )
  await expect(down).toBeFocused()
  await expect(down).toBeInViewport({ ratio: 1 })
  const note = text.locator('..')
  const top = async (locator: Locator) => (await locator.boundingBox())!.y
  const bottom = async (locator: Locator) => {
    const box = (await locator.boundingBox())!
    return box.y + box.height
  }
  expect(await bottom(down)).toBeLessThanOrEqual(await top(note))

  // Cancel leaves the page where it is, also for a button just above the note.
  await page.setViewportSize({ width: 1280, height: 667 })
  const remove = button(page, 'Delete: Fourth?')
  await page.evaluate(
    (by) => window.scrollBy(0, by),
    (await bottom(remove)) - 590,
  )
  const before = await top(remove)
  // Not click(), which would scroll the button away from the note itself.
  const { x, y } = (await remove.boundingBox())!
  await page.mouse.click(x + 20, y + 20)
  await button(page, 'Cancel').click()
  await expect(remove).toBeFocused()
  expect(await top(remove)).toBe(before)

  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 667 })
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width)
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    expect(await bottom(button(page, 'Add question'))).toBeLessThanOrEqual(
      await top(note),
    )
  }

  // Not over the buttons of a question that is being edited.
  await button(page, 'Edit: First?').click()
  await page.getByLabel('Question', { exact: true }).fill('')
  await page.keyboard.press('Enter')
  const problem = page.getByText('Write the question first.')
  await expect(problem).toBeAttached()
  await expect(problem).not.toBeInViewport()
})

test('after moving a question, the focus is on its arrow', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Arrow Keys')
  await createDraft(page, 'Cook', 'Work')
  const job = page.url().replace(/\/details.*/, '')
  await addQuestions('Arrow Keys')
  await open(page, `${job}/form`)
  const up = button(page, 'Move up: First?')
  const down = button(page, 'Move down: First?')
  await down.focus()
  for (const [order, next, went] of [
    [['Second?', 'First?', 'Third?'], down, 'down'],
    // It cannot go further, so the other arrow has the focus.
    [['Second?', 'Third?', 'First?'], up, 'down'],
    [['Second?', 'First?', 'Third?'], up, 'up'],
    [['First?', 'Second?', 'Third?'], down, 'up'],
  ] as const) {
    await page.keyboard.press('Enter')
    await expectQuestions(page, [...order])
    await expectRing(next)
    await expect(page.getByText(`“First?” moved ${went}.`)).toBeVisible()
    await expect(button(page, 'Undo')).toBeVisible()
  }

  // Someone who went on to another control stays there.
  const release = await holdSave(page)
  await page.keyboard.press('Enter')
  await expect(down).toBeDisabled()
  const other = button(page, 'Edit: Third?')
  await other.focus()
  release()
  await expect(down).toBeEnabled()
  // Later than the focus would move.
  await page.waitForTimeout(300)
  await expect(other).toBeFocused()

  // The question is gone.
  await queryDatabase(
    'open',
    `delete from job_question where label = 'First?' and organization_id =
       (select id from organization where name = $1)`,
    ['Arrow Keys'],
  )
  await down.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText(listChanged)).toBeVisible()
  await expectQuestions(page, ['Second?', 'Third?'])
  await expect(button(page, 'Add question')).toBeFocused()
})

test('an Undo refused because the list has changed loses its button', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Late Undos')
  await createDraft(page, 'Cook', 'Work')
  const job = page.url().replace(/\/details.*/, '')
  await addQuestions('Late Undos')
  await open(page, `${job}/form`)
  const undo = button(page, 'Undo')
  for (const [added, first] of [
    ['Fourth?', 'First?'],
    ['Fifth?', 'Second?'],
  ] as const) {
    await button(page, `Move down: ${first}`).click()
    await expect(page.getByText(`“${first}” moved down.`)).toBeVisible()
    await addQuestions('Late Undos', added)
    let release = () => {}
    if (added === 'Fifth?') release = await holdSave(page)
    await undo.focus()
    await page.keyboard.press('Enter')
    if (added === 'Fifth?') await button(page, 'Edit: Third?').focus()
    release()
    await expect(page.getByRole('status').getByText(listChanged)).toBeVisible()
    await expect(undo).toHaveCount(0)
    await expect(button(page, `Edit: ${added}`)).toBeVisible()
    // Someone who went on to another control stays there.
    await page.waitForTimeout(added === 'Fifth?' ? 300 : 0)
    await expect(
      button(page, `Edit: ${added === 'Fifth?' ? 'Third?' : first}`),
    ).toBeFocused()
  }
  await expectQuestions(page, [
    'First?',
    'Second?',
    'Third?',
    'Fourth?',
    'Fifth?',
  ])
})

test('after a failed save in the settings, the focus is back on Save', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Bar None')
  await addTemplates('Bar None', 'Later', 'Never')
  for (const [path, label, name] of [
    ['/settings/templates', 'Subject', 'Save template'],
    ['/settings/organization', 'Website', 'Save changes'],
    ['/settings/careers', 'Privacy policy', 'Save changes'],
  ] as const) {
    await open(page, path)
    if (name === 'Save template') {
      await page.getByRole('link', { name: 'Edit Later' }).click()
    }
    const field = page.getByLabel(label)
    const save = button(page, name)
    const typed = 'https://example.com/typed'
    await field.fill(typed)
    // Organization tidies the field when it loses the focus.
    await save.focus()
    let held = Promise.resolve()
    await page.route('**/*', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      await held
      await route.fulfill({ status: 500 })
    })
    const wrong = page.getByRole('status').getByText(/went wrong/)
    await page.keyboard.press('Enter')
    await expect(wrong).toBeVisible()
    await expectRing(save)
    await expect(field).toHaveValue(typed)

    // Someone who went on to another control stays there. The fields of a
    // template and its test are off meanwhile.
    const other =
      name === 'Save template' ? button(page, 'All templates') : field
    const { promise, resolve } = Promise.withResolvers<void>()
    held = promise
    await page.keyboard.press('Enter')
    await expect(save).toBeDisabled()
    await other.focus()
    resolve()
    await expect(save).toBeEnabled()
    await expect(wrong).toBeVisible()
    await expect(other).toBeFocused()

    await page.unrouteAll()
    await save.focus()
    await page.keyboard.press('Enter')
    await expect(
      page.getByText(name === 'Save template' ? 'Later saved' : /^Saved/),
    ).toBeVisible()
  }
})
