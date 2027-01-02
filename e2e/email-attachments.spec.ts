import { writeFileSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import {
  addCandidate,
  comeBack,
  composer,
  createDraft,
  expect,
  holdReload,
  holdSending,
  openTab,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const MB = 1024 * 1024
const long = `${'x'.repeat(120)}.pdf`
const button = (within: Page | Locator, name: string) =>
  within.getByRole('button', { name, exact: true })
const link = (within: Page | Locator, name: string) =>
  within.getByRole('link', { name, exact: true })
const field = (within: Page | Locator) =>
  within.getByRole('group', { name: 'Attachments' })
const files = (within: Page | Locator) =>
  field(within).getByRole('listitem').locator('bdi')
/** Of the template editor. */
const previewFiles = (page: Page) =>
  page.getByRole('region', { name: 'Preview' }).getByRole('listitem')
const problem = (within: Page | Locator) => field(within).getByRole('alert')
const message = (within: Page | Locator) =>
  within.getByRole('textbox', { name: 'Message' })
const dialog = (page: Page) => page.getByRole('dialog')
const emails = (page: Page) =>
  page.getByRole('tabpanel', { name: 'Emails' }).getByRole('listitem')
const toast = (page: Page, text: string) =>
  page.locator('[data-sonner-toast]').getByText(text)

const pdf = (name: string, size = 5) => ({
  name,
  mimeType: 'application/pdf',
  buffer: Buffer.concat([Buffer.from('%PDF-')], size),
})

/** Chooses files in the browser's own dialog. */
async function choose(
  within: Page | Locator,
  page: Page,
  ...list: ReturnType<typeof pdf>[]
) {
  const chooser = page.waitForEvent('filechooser')
  await button(field(within), 'Add files').click()
  await (await chooser).setFiles(list)
}

async function openCandidate(page: Page, company: string) {
  await signUpWithCompany(page, 'Olga Owner', company)
  await createDraft(page, 'Baker', 'Bread')
  const email = await addCandidate(page, 'Rosa Rye')
  await openTab(page, 'Emails')
  return email
}

async function write(page: Page, about = 'Offer') {
  await composer(page).getByLabel('Subject').fill(about)
  await message(composer(page)).fill('Hi')
}

async function addTemplate(
  page: Page,
  name: string,
  ...list: ReturnType<typeof pdf>[]
) {
  await page.goto('/settings/templates')
  await link(page, 'Add template').click()
  await page.getByLabel('Template name').fill(name)
  await page.getByLabel('Subject').fill(`About ${name}`)
  await message(page).fill(`Text of ${name}`)
  await choose(page, page, ...list)
  await button(page, 'Save template').click()
  await expect(toast(page, `${name} saved`)).toBeVisible()
}

/** What the browser gets from the link to a file. */
async function download(page: Page, at: Locator) {
  const started = page.waitForEvent('download')
  await at.click()
  const file = await started
  const parts: Buffer[] = []
  for await (const part of await file.createReadStream())
    parts.push(Buffer.from(part))
  return { name: file.suggestedFilename(), content: Buffer.concat(parts) }
}

/** The names of the files of each email to an address, the newest first. */
const recorded = async (to: string) =>
  (
    await queryDatabase<{ names: string[] }>(
      'open',
      `select array(
         select name from email_attachment
         where email_message_id = email_message.id order by position
       ) as names
       from email_message where "to" = $1 order by created_at desc`,
      [to],
    )
  ).map(({ names }) => names)

async function expectNoSidewaysScroll(page: Page) {
  const size = page.viewportSize()!
  await page.setViewportSize({ width: 375, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  )
  for (const box of await dialog(page).all())
    expect(
      await box.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(0)
  await page.setViewportSize(size)
}

const axeProblems = async (page: Page, part: string) =>
  (
    await new AxeBuilder({ page })
      .include(part)
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
  ).violations.map(({ id, nodes }) => [id, nodes.map((node) => node.html)])

test('files go with an email, and what is wrong with one is said', async ({
  page,
}) => {
  test.slow()
  const to = await openCandidate(page, 'Attached Bakers')
  const form = composer(page)
  await write(page)
  await expect(field(form)).toContainText(
    'PDF, DOC or DOCX, up to 10 MB in total.',
  )
  await choose(form, page, pdf('offer.pdf'), pdf(long))
  await choose(form, page, { ...pdf('photo.png'), mimeType: 'image/png' })
  await expect(files(form)).toHaveText(['offer.pdf', long, 'photo.png'])
  await expect(problem(form)).toHaveText(
    'photo.png is not a PDF, DOC or DOCX file.',
  )
  await expectNoSidewaysScroll(page)
  expect(await axeProblems(page, 'form[aria-label="New email"]')).toEqual([])

  // It is not sent, and the button leads to the reason.
  await button(form, 'Send').click()
  await expect(button(form, 'Add files')).toBeFocused()
  await expect(button(form, 'Add files')).toHaveAccessibleDescription(
    /photo\.png is not a PDF/,
  )
  await button(form, 'Remove photo.png').press('Enter')
  await expect(button(form, 'Add files')).toBeFocused()
  await expect(problem(form)).toHaveCount(0)

  // The focus goes to the next file.
  await button(form, 'Remove offer.pdf').press('Enter')
  await expect(button(form, `Remove ${long}`)).toBeFocused()
  await choose(form, page, pdf('offer.pdf'))
  await expect(files(form)).toHaveText([long, 'offer.pdf'])

  // Only the server looks into a file.
  await choose(form, page, {
    ...pdf('photo.pdf'),
    buffer: Buffer.from('PNG'),
  })
  await button(form, 'Send').click()
  await expect(problem(form)).toHaveText(
    'photo.pdf is not a valid PDF, DOC or DOCX file.',
  )
  await expect(button(form, 'Add files')).toBeFocused()
  await expect(message(form)).toHaveValue('Hi')
  expect(await recorded(to)).toEqual([])
  await button(form, 'Remove photo.pdf').click()
  await expect(problem(form)).toHaveCount(0)

  // Without a connection. Nothing changes the list meanwhile.
  const { fail } = await holdSending(page)
  await button(form, 'Send').click()
  await expect(button(form, 'Sending…')).toBeDisabled()
  await button(form, 'Remove offer.pdf').click({ force: true })
  await expect(files(form)).toHaveCount(2)
  fail()
  await expect(form).toContainText('HirePug could not be reached.')
  await expect(files(form)).toHaveCount(2)
  await page.unroute('**/_serverFn/**')
  await button(form, 'Send').click()
  await expect(toast(page, 'Email queued')).toBeVisible()
  await expect(files(form)).toHaveCount(0)
  expect(await recorded(to)).toEqual([[long, 'offer.pdf']])
  await expect(emails(page).first()).toContainText('offer.pdf')
  expect(
    await download(page, link(emails(page), 'Download offer.pdf')),
  ).toEqual({ name: 'offer.pdf', content: Buffer.from('%PDF-') })
  await expectNoSidewaysScroll(page)
})

test('the page asks before it drops a file, and not after sending', async ({
  page,
}) => {
  await openCandidate(page, 'Careful Attachers')
  await choose(composer(page), page, pdf('offer.pdf'))
  const questions: string[] = []
  page.on('dialog', async (question) => {
    questions.push(question.message())
    await question.dismiss()
  })
  const leave = () => link(page, 'Candidates').first().click()
  await leave()
  await expect.poll(() => questions).toHaveLength(1)
  await expect(files(composer(page))).toHaveText(['offer.pdf'])
  await write(page)
  await button(composer(page), 'Send').click()
  await expect(toast(page, 'Email queued')).toBeVisible()
  await leave()
  await expect(page).toHaveURL(/\/dashboard\/candidates/)
  expect(questions).toHaveLength(1)
})

test('a double click on "Remove" removes one file', async ({ page }) => {
  await openCandidate(page, 'Quick Removers')
  const form = composer(page)
  await choose(form, page, ...['a', 'b', 'c', 'd'].map((n) => pdf(`${n}.pdf`)))
  await button(form, 'Remove a.pdf').dblclick()
  await expect(files(form)).toHaveText(['b.pdf', 'c.pdf', 'd.pdf'])
  await expect(button(form, 'Remove b.pdf')).toBeFocused()
  // Longer than two clicks can be apart.
  const wait = () => page.waitForTimeout(600)
  await wait()
  // Two quick presses that the browser does not count as a double click.
  await button(form, 'Remove b.pdf').hover()
  for (let press = 0; press < 2; press++) {
    await page.mouse.down({ clickCount: 1 })
    await page.mouse.up({ clickCount: 1 })
  }
  await expect(files(form)).toHaveText(['c.pdf', 'd.pdf'])
  // Separate ones, by mouse and with the keyboard, each remove one.
  await wait()
  await button(form, 'Remove c.pdf').click()
  await expect(files(form)).toHaveText(['d.pdf'])
  await choose(form, page, pdf('e.pdf'))
  await button(form, 'Remove d.pdf').focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await expect(files(form)).toHaveCount(0)
  // Nor does the one on the last file open the file chooser.
  await choose(form, page, pdf('a.pdf'))
  let opened = 0
  page.on('filechooser', () => opened++)
  await button(form, 'Remove a.pdf').dblclick()
  await expect(button(form, 'Add files')).toBeFocused()
  expect(opened).toBe(0)
})

test('a file that changed on the computer is named, and nothing is sent', async ({
  page,
}, info) => {
  const name = 'changing.pdf'
  const path = info.outputPath(name)
  /** Chooses it, and then changes it. */
  const chooseAndChange = async (within: Page | Locator) => {
    writeFileSync(path, '%PDF-1')
    await field(within).locator('input[type=file]').setInputFiles(path)
    await expect(files(within)).toHaveText([name])
    writeFileSync(path, '%PDF-1 and more')
  }
  const text = `${name} was changed or moved on your computer. Remove it and choose it again.`
  const to = await openCandidate(page, 'Changing Attachers')
  const form = composer(page)
  await write(page)
  await chooseAndChange(form)
  await button(form, 'Send').click()
  await expect(problem(form)).toHaveText(text)
  await expect(button(form, 'Add files')).toBeFocused()
  await expect(form.getByText('could not be reached')).toHaveCount(0)
  expect(await recorded(to)).toEqual([])
  await button(form, `Remove ${name}`).click()
  await form.locator('input[type=file]').setInputFiles(path)
  await button(form, 'Send').click()
  await expect(toast(page, 'Email queued')).toBeVisible()
  expect(await recorded(to)).toEqual([[name]])

  await page.goto('/settings/templates')
  await link(page, 'Add template').click()
  await page.getByLabel('Template name').fill('Changing')
  await page.getByLabel('Subject').fill('Hello')
  await message(page).fill('Hi')
  await chooseAndChange(page)
  await button(page, 'Save template').click()
  await expect(problem(page)).toHaveText(text)
  await expect(
    page.getByText('The template was not saved. Check the attachments.'),
  ).toBeVisible()
  await expect(page).toHaveURL(/templates\/new$/)
})

test('files cannot be chosen before the page is ready', async ({ page }) => {
  await openCandidate(page, 'Early Attachers')
  const held = Promise.withResolvers<void>()
  await page.route(/\.js(\?|$)/, async (route) => {
    await held.promise
    await route.continue()
  })
  await page.goto(`${page.url().split(/[?#]/)[0]}?tab=emails`, {
    waitUntil: 'commit',
  })
  const add = button(composer(page), 'Add files')
  await expect(add).toBeDisabled()
  held.resolve()
  await expect(add).toBeEnabled()
  await choose(composer(page), page, pdf('offer.pdf'))
  await expect(files(composer(page))).toHaveText(['offer.pdf'])
})

test('10 MB go through with a long message, and no byte more', async ({
  page,
}) => {
  const to = await openCandidate(page, 'Heavy Attachers')
  const form = composer(page)
  await write(page)
  await message(form).fill('ü'.repeat(10_000))
  await choose(form, page, pdf('a.pdf', 5 * MB), pdf('b.pdf', 5 * MB + 1))
  await expect(problem(form)).toHaveText(
    'The files are larger than 10 MB together. Remove one or more.',
  )
  await button(form, 'Remove b.pdf').click()
  await choose(form, page, pdf('b.pdf', 5 * MB))
  await button(form, 'Send').click()
  await expect(toast(page, 'Email queued')).toBeVisible()
  expect(await recorded(to)).toEqual([['a.pdf', 'b.pdf']])
})

test('a template has files, which come into an email', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Brochure Makers')
  await addTemplate(page, 'Visit', pdf('map.pdf'), pdf(long))
  await addTemplate(page, 'Test task', pdf('task.pdf'))

  await link(page, 'Edit Visit').click()
  await expect(files(page)).toHaveText(['map.pdf', long])
  const preview = page.getByRole('region', { name: 'Preview' })
  await expect(preview.getByRole('listitem')).toHaveText(['map.pdf', long])
  await expectNoSidewaysScroll(page)
  expect(await axeProblems(page, 'main')).toEqual([])
  expect(
    (await download(page, link(field(page), 'Download map.pdf'))).name,
  ).toBe('map.pdf')
  await button(page, 'Remove map.pdf').click()
  await button(page, 'All templates').click()
  await expect(
    page.getByText('Save your changes or discard them first.'),
  ).toBeVisible()
  await button(page, 'Discard').click()
  await expect(files(page)).toHaveText(['map.pdf', long])

  // A test has what is in the editor.
  await choose(page, page, pdf('photo.png'))
  await expect(page.getByText('Check the attachments.')).toBeVisible()
  await expect(button(page, 'Save template')).toBeDisabled()
  await button(page, 'Remove photo.png').click()
  await expect(button(page, 'Discard')).toHaveCount(0)
  await choose(page, page, pdf('new.pdf'))
  await button(page, 'Send me a test').click()
  await expect(page.getByText(/the test went to the server log/)).toBeVisible()
  await choose(page, page, { ...pdf('bad.pdf'), buffer: Buffer.from('x') })
  await button(page, 'Save template').click()
  await expect(problem(page)).toContainText('bad.pdf is not a valid PDF')
  await expect(
    page.getByText('The template was not saved. Check the attachments.'),
  ).toBeVisible()
  await expect(button(page, 'Add files')).toBeFocused()
  await button(page, 'Remove bad.pdf').click()
  await button(page, `Remove ${long}`).click()
  await button(page, 'Save template').click()
  await expect(toast(page, 'Visit saved')).toBeVisible()

  // Gone, and back with its files.
  await button(page, 'Delete Visit').click()
  await expect(page.getByText('Visit deleted.')).toBeVisible()
  await button(page, 'Undo').click()
  await link(page, 'Edit Visit').click()
  await expect(files(page)).toHaveText(['map.pdf', 'new.pdf'])
  expect(
    (await download(page, link(field(page), 'Download new.pdf'))).content,
  ).toEqual(Buffer.from('%PDF-'))

  await createDraft(page, 'Baker', 'Bread')
  const to = await addCandidate(page, 'Rosa Rye')
  await openTab(page, 'Emails')
  const form = composer(page)
  const template = form.getByLabel('Template')
  await choose(form, page, pdf('own.pdf'))
  await template.selectOption('Visit')
  await expect(files(form)).toHaveText(['own.pdf', 'map.pdf', 'new.pdf'])
  await template.selectOption('Test task')
  await expect(files(form)).toHaveText(['own.pdf', 'task.pdf'])
  await template.selectOption('None')
  await expect(files(form)).toHaveText(['own.pdf'])
  await template.selectOption('Visit')
  await button(form, 'Remove map.pdf').click()
  await button(form, 'Send').click()
  await expect(toast(page, 'Email queued')).toBeVisible()
  expect(await recorded(to)).toEqual([['own.pdf', 'new.pdf']])
})

test('a template that is opened again during its save keeps the files of both', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Brochure Keepers')
  await addTemplate(page, 'Visit', pdf('x.pdf'))
  const save = button(page, 'Save template')
  const edit = () => link(page, 'Edit Visit').click()
  const unsaved = page.getByText('You have unsaved changes.')
  const expectFiles = async (...names: string[]) => {
    await expect(files(page)).toHaveText(names)
    await expect(previewFiles(page)).toHaveText(names)
  }
  /** Saves with one more file, and opens the template again before the answer. */
  const saveAndReopen = async (name: string, ...before: string[]) => {
    await choose(page, page, pdf(name))
    const held = await holdSending(page)
    await save.click()
    await expect(save).toBeDisabled()
    await button(page, 'All templates').click()
    await edit()
    await expectFiles(...before)
    return held
  }
  const reload = async () => {
    await page.unroute('**/_serverFn/**')
    await page.reload()
    await expect(button(page, 'Add files')).toBeEnabled()
  }

  // One more in each.
  await edit()
  let held = await saveAndReopen('a.pdf', 'x.pdf')
  await choose(page, page, pdf('b.pdf'))
  held.release()
  await expectFiles('x.pdf', 'a.pdf', 'b.pdf')
  await expect(unsaved).toBeVisible()
  await save.click()
  await expect(link(page, 'Edit Visit')).toBeVisible()
  await edit()
  await reload()
  await expectFiles('x.pdf', 'a.pdf', 'b.pdf')

  // What was removed stays so.
  held = await saveAndReopen('c.pdf', 'x.pdf', 'a.pdf', 'b.pdf')
  await button(page, 'Remove x.pdf').click()
  await choose(page, page, pdf('d.pdf'))
  held.release()
  await expectFiles('a.pdf', 'b.pdf', 'c.pdf', 'd.pdf')
  await save.click()
  await expect(link(page, 'Edit Visit')).toBeVisible()
  await edit()
  await reload()
  await expectFiles('a.pdf', 'b.pdf', 'c.pdf', 'd.pdf')

  // Also a file that was just saved, when the list is loaded after that.
  held = await saveAndReopen('e.pdf', 'a.pdf', 'b.pdf', 'c.pdf', 'd.pdf')
  await button(page, 'Remove a.pdf').click()
  const load = await holdReload(page)
  held.release()
  await expectFiles('b.pdf', 'c.pdf', 'd.pdf', 'e.pdf')
  await button(page, 'Remove e.pdf').click()
  load()
  await expect(save).toBeEnabled()
  await expectFiles('b.pdf', 'c.pdf', 'd.pdf')
  await save.click()
  await expect(link(page, 'Edit Visit')).toBeVisible()
  await edit()
  await reload()
  await expectFiles('b.pdf', 'c.pdf', 'd.pdf')

  // Nothing touched, so nothing to save.
  held = await saveAndReopen('f.pdf', 'b.pdf', 'c.pdf', 'd.pdf')
  held.release()
  await expectFiles('b.pdf', 'c.pdf', 'd.pdf', 'f.pdf')
  await expect(link(page, 'Download f.pdf')).toBeVisible()
  await expect(page.getByText('Saving…', { exact: true })).toHaveCount(0)
  await expect(unsaved).toHaveCount(0)
  await reload()

  // A save that fails.
  held = await saveAndReopen('g.pdf', 'b.pdf', 'c.pdf', 'd.pdf', 'f.pdf')
  await choose(page, page, pdf('h.pdf'))
  held.fail()
  await expect(toast(page, 'Visit was not saved.')).toBeVisible()
  await expectFiles('b.pdf', 'c.pdf', 'd.pdf', 'f.pdf', 'h.pdf')
  await expect(save).toBeEnabled()
  await button(page, 'Discard').click()
  await reload()

  // A file that is chosen again in its own place stays.
  const answered = await holdReload(page)
  await button(page, 'Remove f.pdf').click()
  await choose(page, page, pdf('f.pdf'))
  // The list is loaded again only once the answer is in the page.
  const loading = page.waitForRequest(
    (sent) => sent.method() === 'GET' && sent.url().includes('/_serverFn/'),
  )
  await save.click()
  await loading
  await expectFiles('b.pdf', 'c.pdf', 'd.pdf', 'f.pdf')
  answered()
  await expect(link(page, 'Edit Visit')).toBeVisible()
  await edit()
  await reload()
  await expectFiles('b.pdf', 'c.pdf', 'd.pdf', 'f.pdf')

  // Too large together: nothing is dropped.
  await choose(page, page, pdf('big.pdf', 6 * MB))
  held = await holdSending(page)
  await save.click()
  await button(page, 'All templates').click()
  await edit()
  await choose(page, page, pdf('large.pdf', 6 * MB))
  await button(page, 'All templates').click()
  await expect(
    page.getByText('Save your changes or discard them first.'),
  ).toBeVisible()
  held.release()
  await expectFiles(
    ...['b.pdf', 'c.pdf', 'd.pdf', 'f.pdf', 'big.pdf', 'large.pdf'],
  )
  await expect(problem(page)).toHaveText(
    'The files are larger than 10 MB together. Remove one or more.',
  )
  await expect(page.getByText('Check the attachments.')).toBeVisible()
  await expect(save).toBeDisabled()
  await button(page, 'Remove big.pdf').click()
  await expect(save).toBeEnabled()
})

test('a template that a teammate saves while it is open shows their file, and keeps the error at the files', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Leaflet Keepers')
  await addTemplate(page, 'Visit', pdf('x.pdf'))
  await link(page, 'Edit Visit').click()
  const teammate = await page.context().newPage()
  const open = async (tab: Page) => {
    await tab.goto(page.url())
    await expect(button(tab, 'Add files')).toBeEnabled()
  }
  const save = async (tab: Page) => {
    await button(tab, 'Save template').click()
    await expect(link(tab, 'Edit Visit')).toBeVisible()
  }
  /** The page does not ask for newer data again within a second. */
  const comeBackUntil = (check: () => Promise<void>) =>
    expect(async () => {
      await comeBack(page)
      await check()
    }).toPass()

  // Another file with the same name and size, in the place of one removed here.
  await open(teammate)
  await button(page, 'Remove x.pdf').click()
  await expect(files(page)).toHaveCount(0)
  await button(teammate, 'Remove x.pdf').click()
  await choose(teammate, teammate, pdf('x.pdf'))
  await save(teammate)
  await comeBackUntil(() =>
    expect(files(page)).toHaveText(['x.pdf'], { timeout: 500 }),
  )
  await expect(previewFiles(page)).toHaveText(['x.pdf'])
  await expect(page.getByText('You have unsaved changes.')).toHaveCount(0)
  await open(page)
  await expect(files(page)).toHaveText(['x.pdf'])

  // The list with the refused file is still the same.
  await choose(page, page, { ...pdf('bad.pdf'), buffer: Buffer.from('x') })
  await button(page, 'Save template').click()
  const refused = 'bad.pdf is not a valid PDF, DOC or DOCX file.'
  await expect(problem(page)).toHaveText(refused)
  await open(teammate)
  await teammate.getByLabel('Subject').fill('Your visit')
  await save(teammate)
  await comeBackUntil(() =>
    expect(page.getByLabel('Subject')).toHaveValue('Your visit', {
      timeout: 500,
    }),
  )
  await expect(problem(page)).toHaveText(refused)
  await button(page, 'Remove bad.pdf').click()
  await expect(problem(page)).toHaveCount(0)

  // Saving something else keeps the teammate's file.
  await message(page).fill('See you soon')
  await save(page)
  await link(page, 'Edit Visit').click()
  await open(page)
  await expect(files(page)).toHaveText(['x.pdf'])
})

test('a file that the server gave a tidied name stays removed', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Leaflet Tidiers')
  await addTemplate(page, 'Visit', pdf('x.pdf'))
  const save = button(page, 'Save template')
  await link(page, 'Edit Visit').click()
  await choose(page, page, pdf('floor  plan.pdf'))
  const held = await holdSending(page)
  await save.click()
  await expect(save).toBeDisabled()
  await button(page, 'All templates').click()
  await link(page, 'Edit Visit').click()
  await expect(files(page)).toHaveText(['x.pdf'])
  const load = await holdReload(page)
  held.release()
  await button(page, 'Remove floor plan.pdf').click()
  await expect(files(page)).toHaveText(['x.pdf'])
  load()
  // It is off until the list is there.
  await expect(save).toBeEnabled()
  await expect(files(page)).toHaveText(['x.pdf'])
  await expect(previewFiles(page)).toHaveText(['x.pdf'])
  await save.click()
  await link(page, 'Edit Visit').click()
  await page.unroute('**/_serverFn/**')
  await page.reload()
  await expect(button(page, 'Add files')).toBeEnabled()
  await expect(files(page)).toHaveText(['x.pdf'])
})

/** Saves the open template "Visit", which has x.pdf, with one more file, and
 * removes that before the list is loaded again. Lets it load when called. */
async function saveAndRemove(page: Page, name: string) {
  await choose(page, page, pdf(name))
  const held = await holdSending(page)
  await button(page, 'Save template').click()
  await expect(button(page, 'Save template')).toBeDisabled()
  await button(page, 'All templates').click()
  await link(page, 'Edit Visit').click()
  await expect(files(page)).toHaveText(['x.pdf'])
  const load = await holdReload(page)
  held.release()
  await button(page, `Remove ${name}`).click()
  await expect(files(page)).toHaveText(['x.pdf'])
  await expect(page.getByText('Saving…', { exact: true })).toBeVisible()
  return load
}

for (const [about, company, name, stored] of [
  [
    'a reply address in its name',
    'Leaflet Repliers',
    'reply+0123456789abcdef0123456789abcdef.pdf',
    'reply.pdf',
  ],
  [
    'a very long name',
    'Leaflet Stretchers',
    `start ${'x'.repeat(200)}.pdf`,
    `${'x'.repeat(196)}.pdf`,
  ],
  [
    'an emoji where its name is cut',
    'Leaflet Smilers',
    `a😀${'b'.repeat(195)}.pdf`,
    `${'b'.repeat(195)}.pdf`,
  ],
] as const)
  test(`a file with ${about} stays removed`, async ({ page }) => {
    await signUpWithCompany(page, 'Olga Owner', company)
    await addTemplate(page, 'Visit', pdf('x.pdf'))
    await link(page, 'Edit Visit').click()
    const load = await saveAndRemove(page, name)
    const other = await page.context().newPage()
    await other.goto(page.url())
    await expect(files(other)).toHaveText(['x.pdf', stored])
    load()
    await expect(page.getByText('Saving…', { exact: true })).toHaveCount(0)
    await expect(files(page)).toHaveText(['x.pdf'])
    await expect(previewFiles(page)).toHaveText(['x.pdf'])
    await button(page, 'Save template').click()
    await link(page, 'Edit Visit').click()
    await page.unroute('**/_serverFn/**')
    await page.reload()
    await expect(button(page, 'Add files')).toBeEnabled()
    await expect(files(page)).toHaveText(['x.pdf'])
  })

test("a teammate's file with a similar name is shown in the place of a removed one", async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Leaflet Swappers')
  await addTemplate(page, 'Visit', pdf('x.pdf'))
  await link(page, 'Edit Visit').click()
  const load = await saveAndRemove(page, 'my cv.pdf')
  const teammate = await page.context().newPage()
  await teammate.goto(page.url())
  await button(teammate, 'Remove my cv.pdf').click()
  await choose(teammate, teammate, pdf('cv.pdf'))
  await button(teammate, 'Save template').click()
  await expect(link(teammate, 'Edit Visit')).toBeVisible()
  load()
  await expect(page.getByText('Saving…', { exact: true })).toHaveCount(0)
  await expect(files(page)).toHaveText(['x.pdf', 'cv.pdf'])
  await expect(previewFiles(page)).toHaveText(['x.pdf', 'cv.pdf'])
  await expect(page.getByText('You have unsaved changes.')).toHaveCount(0)
  await page.unroute('**/_serverFn/**')
  await page.reload()
  await expect(button(page, 'Add files')).toBeEnabled()
  await expect(files(page)).toHaveText(['x.pdf', 'cv.pdf'])
})

test('a rejection starts with the files of its template', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Gentle Refusers')
  await page.goto('/settings/templates')
  await link(page, 'Edit Rejection').click()
  await choose(page, page, pdf('tips.pdf'), pdf(long))
  await button(page, 'Save template').click()
  await expect(toast(page, 'Rejection saved')).toBeVisible()
  await createDraft(page, 'Baker', 'Bread')
  const to = await addCandidate(page, 'Rosa Rye')
  await button(page, 'Reject…').click()
  await page.getByLabel('Send rejection email').check()
  await button(dialog(page), 'Next: write email').click()
  await expect(files(dialog(page))).toHaveText(['tips.pdf', long])
  await expectNoSidewaysScroll(page)
  await button(dialog(page), 'Remove tips.pdf').click()
  await choose(dialog(page), page, pdf('own.pdf'), pdf('bad.txt'))
  await button(dialog(page), 'Reject and send').click()
  await expect(problem(dialog(page))).toContainText('bad.txt is not a PDF')
  await expect(problem(dialog(page))).toBeInViewport({ ratio: 1 })

  // Not in the way of a rejection without an email.
  await button(dialog(page), 'Back').click()
  await button(dialog(page), 'Next: write email').click()
  await expect(files(dialog(page))).toHaveText([long, 'own.pdf', 'bad.txt'])
  await button(dialog(page), 'Remove bad.txt').click()
  await button(dialog(page), 'Reject and send').click()
  await expect(toast(page, 'Rejected')).toBeVisible()
  expect(await recorded(to)).toEqual([[long, 'own.pdf']])
})

test('a scheduled email keeps the files it was last saved with', async ({
  page,
}) => {
  const to = await openCandidate(page, 'Patient Attachers')
  await write(page)
  await choose(composer(page), page, pdf('a.pdf'), pdf(long))
  await button(composer(page), 'Schedule').click()
  await button(composer(page), 'Schedule email').click()
  await expect(toast(page, 'Email scheduled')).toBeVisible()
  await button(emails(page).first(), 'Edit').click()
  await expect(files(dialog(page))).toHaveText(['a.pdf', long])
  await expectNoSidewaysScroll(page)
  await button(dialog(page), 'Remove a.pdf').click()
  await choose(dialog(page), page, {
    ...pdf('c.pdf'),
    buffer: Buffer.from('x'),
  })
  await button(dialog(page), 'Save').click()
  await expect(problem(dialog(page))).toContainText('c.pdf is not a valid')
  await expect(problem(dialog(page))).toBeInViewport({ ratio: 1 })
  await expect(button(dialog(page), 'Add files')).toBeFocused()
  expect(await recorded(to)).toEqual([['a.pdf', long]])
  await button(dialog(page), 'Remove c.pdf').click()
  await choose(dialog(page), page, pdf('c.pdf'))
  await button(dialog(page), 'Save').click()
  await expect(toast(page, 'Email saved')).toBeVisible()
  await button(emails(page).first(), 'Send now').click()
  await expect(toast(page, 'Email queued')).toBeVisible()
  expect(await recorded(to)).toEqual([[long, 'c.pdf']])
  await expect(link(emails(page).first(), 'Download c.pdf')).toBeVisible()
})
