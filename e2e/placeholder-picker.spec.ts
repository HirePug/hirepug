import type { Locator, Page } from '@playwright/test'
import {
  addCandidate,
  composer,
  createDraft,
  expect,
  recordedEmails,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const options = (page: Page) => page.getByRole('listbox').getByRole('option')
const all = ['First name', 'Full name', 'Job title', 'Company']

/** Not with Home, which does not move the cursor on a Mac. */
const putCursor = (field: Locator, at: number) =>
  field.evaluate(
    (element: HTMLInputElement | HTMLTextAreaElement, position) =>
      element.setSelectionRange(position, position),
    at,
  )

/** What the picker does in every field that has it. */
async function checkField(page: Page, name: 'Subject' | 'Message') {
  const field = page.getByRole('textbox', { name, exact: true })
  const highlighted = options(page).and(page.locator('[aria-selected=true]'))

  await field.fill('Dear ')
  await field.pressSequentially('[')
  await expect(options(page)).toHaveText(all)
  await expect(highlighted).toHaveText('First name')
  await expect(field).toHaveAttribute(
    'aria-activedescendant',
    (await highlighted.getAttribute('id'))!,
  )
  await expect(page.getByText('4 details to choose from')).toBeAttached()
  await field.pressSequentially('fi')
  await field.press('Enter')
  await expect(field).toHaveValue('Dear [first name]')
  await expect(options(page)).toHaveCount(0)
  await field.pressSequentially('!')
  await expect(field).toHaveValue('Dear [first name]!')

  // In the middle of a text, with the arrow keys.
  await field.fill('Dear , bye')
  await putCursor(field, 5)
  await field.pressSequentially('[')
  await field.press('ArrowDown')
  await expect(highlighted).toHaveText('Full name')
  await field.press('Enter')
  await expect(field).toHaveValue('Dear [full name], bye')

  // Selecting text still works.
  await field.pressSequentially('[')
  await expect(options(page)).toHaveCount(4)
  await field.press('Shift+ArrowUp')
  await expect(options(page)).toHaveCount(0)
  await field.fill('Dear [full name], bye')
  await putCursor(field, 16)

  // With the mouse, right behind the last one.
  await field.pressSequentially('[')
  await options(page).filter({ hasText: 'Company' }).click()
  await expect(field).toHaveValue('Dear [full name][company], bye')
  await expect(field).toBeFocused()

  // Narrowing, and widening again.
  await field.fill('')
  await field.pressSequentially('[J')
  await expect(options(page)).toHaveText(['Job title'])
  await field.press('Backspace')
  await expect(options(page)).toHaveText(all)
  await field.pressSequentially('xyz')
  await expect(options(page)).toHaveCount(0)
  await expect(field).toHaveValue('[xyz')

  // Closing without choosing.
  for (const key of [']', 'Backspace', 'Tab', 'ArrowLeft']) {
    await field.fill('')
    await field.pressSequentially('[')
    await expect(options(page)).toHaveCount(4)
    await field.press(key)
    await expect(options(page)).toHaveCount(0)
    await expect(field).toHaveValue(
      key === ']' ? '[]' : key === 'Backspace' ? '' : '[',
    )
    if (key === 'Tab') await expect(field).not.toBeFocused()
  }
  await field.fill('')
  await field.pressSequentially('[')
  await expect(options(page)).toHaveCount(4)
  await page.getByText(name, { exact: true }).locator('visible=true').click()
  await expect(options(page)).toHaveCount(0)

  // Inside one that is complete.
  await field.fill('[first name]')
  await putCursor(field, 1)
  await field.pressSequentially('x')
  await expect(field).toHaveValue('[xfirst name]')
  await expect(options(page)).toHaveCount(0)
  await field.fill('')
}

/** Escape closes the list first, and the dialog only after that. */
async function checkEscape(page: Page) {
  const message = page.getByRole('textbox', { name: 'Message' })
  await message.fill('')
  await message.pressSequentially('Hi [f')
  await expect(options(page)).toHaveCount(2)
  await page.keyboard.press('Escape')
  await expect(options(page)).toHaveCount(0)
  await expect(message).toHaveValue('Hi [f')
  await message.pressSequentially('u')
  await expect(options(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

/** On a phone, with a text that is taller than the screen. */
async function checkPhone(page: Page) {
  const size = page.viewportSize()!
  // A dialog takes a moment to shrink with the screen, unless motion is off.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 375, height: 667 })
  const message = page.getByRole('textbox', { name: 'Message' })
  for (const name of ['Subject', 'Message'] as const) {
    const field = page.getByRole('textbox', { name, exact: true })
    await field.fill(
      name === 'Message' ? 'A long line of text. '.repeat(90) : '',
    )
    await field.pressSequentially('[')
    await expect(options(page)).toHaveCount(4)
    await expect(page.getByRole('listbox')).toBeInViewport({ ratio: 1 })
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(375)
    await field.press('Escape')
  }
  await message.fill('')

  // While a message is shown, a dialog ends above it, which leaves the list other
  // room than this is about.
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
  // With the keyboard open, neither side of the line has room for the list.
  await page.setViewportSize({ width: 375, height: 300 })
  const subject = page.getByRole('textbox', { name: 'Subject' })
  const list = page.getByRole('listbox')
  await subject.fill('')
  await subject.evaluate((element) =>
    element.scrollIntoView({ block: 'center' }),
  )
  await subject.pressSequentially('[')
  await expect(list).toBeInViewport({ ratio: 1 })
  expect(
    await list.evaluate(
      (element) => element.scrollHeight > element.clientHeight,
    ),
  ).toBe(true)
  const company = options(page).filter({ hasText: 'Company' })
  await expect(company).not.toBeInViewport()
  await subject.press('ArrowUp')
  await expect(company).toHaveAttribute('aria-selected', 'true')
  await expect(company).toBeInViewport({ ratio: 1 })
  await subject.press('ArrowDown')
  await expect(company).not.toBeInViewport()
  // By hand too, also in a dialog, which stops the page from scrolling.
  await list.hover()
  await page.mouse.wheel(0, 200)
  await expect(company).toBeInViewport({ ratio: 1 })
  await subject.press('Escape')
  await subject.fill('')
  await page.setViewportSize(size)
}

test('typing [ offers placeholders in a template', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Bracket Works')
  await page.goto('/settings/templates')
  await page.getByRole('link', { name: 'Edit Rejection' }).click()
  await checkField(page, 'Subject')
  await checkField(page, 'Message')
  await checkPhone(page)

  const message = page.getByRole('textbox', { name: 'Message' })
  await page.getByRole('textbox', { name: 'Subject' }).fill('News')
  await message.pressSequentially('Dear [fi')
  await message.press('Enter')
  await expect(message).toHaveValue('Dear [first name]')
  // Undo takes back the choice. Where it leaves the cursor depends on the
  // system, so start again after it.
  await message.press('ControlOrMeta+z')
  await expect(message).toHaveValue('Dear [fi')
  await message.fill('')
  await message.pressSequentially('Dear [fi')
  await message.press('Enter')
  await expect(page.getByRole('region', { name: 'Preview' })).toContainText(
    'Dear Ada',
  )
  await message.press('Enter')
  await expect(message).toHaveValue('Dear [first name]\n')
  await message.press('Backspace')
  // The buttons still add at the cursor.
  await page.getByRole('button', { name: 'Job title' }).click()
  await expect(message).toHaveValue('Dear [first name][job title]')
  await expect(page.getByText('You have unsaved changes.')).toBeVisible()
  // The first click beside the list only closes it.
  await message.pressSequentially('[')
  await expect(options(page)).toHaveCount(4)
  const save = page.getByRole('button', { name: 'Save template' })
  await save.click({ force: true })
  await expect(options(page)).toHaveCount(0)
  await expect(message).toBeFocused()
  await message.press('Backspace')
  await expect(page.getByText('You have unsaved changes.')).toBeVisible()
  await save.click()
  await expect(page.getByText('Rejection saved')).toBeVisible()
  await page.getByRole('link', { name: 'Edit Rejection' }).click()
  await expect(message).toHaveValue('Dear [first name][job title]')
})

test('typing [ offers placeholders in emails to candidates', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Bracket Post')
  await createDraft(page, 'Printer', 'Ink')
  const petra = await addCandidate(page, 'Petra Paper')
  const dialog = page.getByRole('dialog')
  const subject = page.getByRole('textbox', { name: 'Subject' })
  const message = page.getByRole('textbox', { name: 'Message' })

  await page.getByRole('button', { name: 'Send email' }).click()
  await expect(page.getByText(/^Type \[ here or in the subject/)).toBeVisible()
  await checkField(page, 'Subject')
  await checkField(page, 'Message')
  await checkPhone(page)
  await message.fill('Old text')
  await composer(page)
    .getByLabel('Template')
    .selectOption('Interview invitation')
  await expect(message).toHaveValue(/^Hi Petra,/)
  await message.fill('')
  await message.pressSequentially('Hello [fu')
  await message.press('Enter')
  await subject.fill('')
  await subject.pressSequentially('About [j')
  await subject.press('Enter')
  // Only now does Enter send.
  await expect(subject).toHaveValue('About [job title]')
  await subject.press('Enter')
  await expect(message).toHaveValue('')
  await expect(async () => {
    expect(await recordedEmails(petra)).toMatchObject([
      { subject: 'About Printer', body: 'Hello Petra Paper' },
    ])
  }).toPass()

  // Several people at once.
  await page.getByRole('link', { name: 'Printer' }).first().click()
  const paul = await addCandidate(page, 'Paul Pulp')
  await page.getByRole('link', { name: 'Printer' }).first().click()
  await page.getByRole('link', { name: 'Applicants', exact: true }).click()
  await page.getByRole('button', { name: 'Table' }).click()
  await page.getByLabel('Select all on this page').check()
  const reject = page.getByRole('button', { name: 'Reject…' })
  await reject.click()
  // Only the email has placeholders.
  await dialog.getByLabel('Details').pressSequentially('[')
  await expect(options(page)).toHaveCount(0)
  await dialog.getByLabel('Send rejection email').check()
  await dialog.getByRole('button', { name: 'Next: write email' }).click()
  await expect(dialog).not.toContainText('{{')
  await checkField(page, 'Subject')
  await checkField(page, 'Message')
  await checkPhone(page)
  await checkEscape(page)

  await reject.click()
  await dialog.getByLabel('Send rejection email').check()
  await dialog.getByRole('button', { name: 'Next: write email' }).click()
  await message.fill('')
  await message.pressSequentially('Sorry, [')
  const send = dialog.getByRole('button', { name: 'Reject and send' })
  await send.click({ force: true })
  await expect(options(page)).toHaveCount(0)
  await expect(message).toBeFocused()
  await expect(message).toHaveValue('Sorry, [')
  await expect(send).toBeEnabled()
  await message.press('Backspace')
  await message.pressSequentially('[')
  await message.press('Enter')
  await send.click()
  await expect(page.getByText('2 candidates rejected')).toBeVisible()
  await expect(async () => {
    expect((await recordedEmails(petra))[0]?.body).toBe('Sorry, Petra')
    expect((await recordedEmails(paul))[0]?.body).toBe('Sorry, Paul')
  }).toPass()
})
