import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import {
  addTeammate,
  createBoard,
  expect,
  holdReload,
  holdSending,
  loseAnswer,
  openTab,
  queryDatabase,
  setStatus,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const question = 'You have unsaved changes. Leave without saving?'
const unreachable =
  'HirePug could not be reached. Check your connection and try again.'
const notTwice = 'Trying again does not send it twice.'
const long = `${'x'.repeat(116)}.pdf`
const dialog = (page: Page) => page.getByRole('dialog')
const bar = (page: Page) =>
  page.getByRole('group', { name: 'Selected candidates' })
const button = (within: Page | Locator, name: string) =>
  within.getByRole('button', { name, exact: true })
const open = (page: Page) => button(bar(page), 'Send email…')
const box = (page: Page, name: string) => page.getByLabel(`Select ${name}`)
const subject = (page: Page) => dialog(page).getByLabel('Subject')
const message = (page: Page) =>
  dialog(page).getByRole('textbox', { name: 'Message' })
const template = (page: Page) => dialog(page).getByLabel('Template')
const files = (page: Page) =>
  dialog(page)
    .getByRole('group', { name: 'Attachments' })
    .getByRole('listitem')
    .locator('bdi')
/** The error of the form, not that of its files. */
const problem = (page: Page) => dialog(page).locator('form > [role=alert]')

const pdf = (name: string, content = '%PDF-1') => ({
  name,
  mimeType: 'application/pdf',
  buffer: Buffer.from(content),
})
const attach = (page: Page, ...list: ReturnType<typeof pdf>[]) =>
  dialog(page).locator('input[type=file]').setInputFiles(list)

async function openTable(
  page: Page,
  company: string,
  people: Record<string, string[]>,
) {
  await signUpWithCompany(page, 'Olga Owner', company)
  const board = await createBoard(page, 'Baker', people)
  await page.goto(`${board}?view=table`, { waitUntil: 'networkidle' })
  return board
}

/** All emails of a company, by the name of the person. */
const recorded = (company: string) =>
  queryDatabase<{ name: string; subject: string; body: string }>(
    'open',
    `select full_name as name, subject, body from email_message
     join application on application.id = application_id
     join candidate on candidate.id = application.candidate_id
     join organization on organization.id = email_message.organization_id
     where organization.name = $1 order by full_name`,
    [company],
  )

/** Answers the browser's question, and counts how often it asked. */
function answering(page: Page) {
  const asked = { times: 0, leave: false }
  page.on('dialog', async (shown) => {
    expect(shown.message()).toBe(question)
    asked.times++
    await (asked.leave ? shown.accept() : shown.dismiss())
  })
  return asked
}

test('each of the selected people gets their own email', async ({ page }) => {
  const company = 'Personal Post'
  await openTable(page, company, {
    Applied: ['Ann One', 'Ben Two', 'Cas Three'],
  })
  await box(page, 'Ann One').check()
  await box(page, 'Ben Two').check()
  await open(page).click()
  await expect(
    page.getByRole('dialog', { name: 'Write to 2 candidates' }),
  ).toHaveAccessibleDescription(
    'Each person gets their own email, and does not see who else gets it.',
  )
  await expect(subject(page)).toHaveValue('')
  await expect(message(page)).toHaveValue('')
  await template(page).selectOption('Blank')
  await expect(subject(page)).toHaveValue(
    'About your application for [job title]',
  )
  await expect(message(page)).toHaveValue(/^Hi \[first name\],/)
  await message(page).fill('Hi [first name], we need a week more.')
  await expect(dialog(page)).not.toContainText('emails to candidates')

  // Who is ticked in the meantime stays ticked, and a second press does nothing.
  const release = await holdReload(page)
  await button(dialog(page), 'Send').dblclick()
  await expect(dialog(page)).toHaveCount(0)
  await expect(open(page)).toBeFocused()
  await expect(open(page)).toBeDisabled()
  await box(page, 'Cas Three').check()
  release()
  await expect(page.getByText('2 emails queued', { exact: true })).toBeVisible()
  await expect(bar(page)).toContainText('1 candidate selected')
  await expect(box(page, 'Ann One')).not.toBeChecked()
  await expect(box(page, 'Cas Three')).toBeChecked()
  expect(await recorded(company)).toEqual(
    [
      ['Ann One', 'Ann'],
      ['Ben Two', 'Ben'],
    ].map(([name, first]) => ({
      name,
      subject: 'About your application for Baker',
      body: `Hi ${first}, we need a week more.`,
    })),
  )
  await page.unroute('**/_serverFn/**')
  for (const [name, first] of [
    ['Ann One', 'Ann'],
    ['Ben Two', 'Ben'],
  ] as const) {
    await page.getByRole('link', { name }).click()
    await expect(
      page.getByText('Olga Owner sent an email: About your application'),
    ).toBeVisible()
    await openTab(page, 'Emails')
    await expect(
      page.getByRole('tabpanel', { name: 'Emails' }).getByRole('listitem'),
    ).toContainText(`Hi ${first}, we need a week more.`)
    await page.goBack()
    await page.goBack()
  }
})

test('the button is in every tab, for who can write to candidates', async ({
  page,
  browser,
}) => {
  test.slow()
  const company = 'Mail Roles'
  await signUpWithCompany(page, 'Olga Owner', company, { sample: true })
  const board = await createBoard(page, 'Baker', {
    Applied: ['Ann One', 'Rob Reject', 'Will Withdrew'],
    Hired: ['Han Hired'],
  })
  await setStatus(board, 'Rob Reject', 'rejected')
  await setStatus(board, 'Will Withdrew', 'withdrawn')
  await setStatus(board, 'Han Hired', 'hired')
  for (const [tab, name] of [
    ['active', 'Ann One'],
    ['rejected', 'Rob Reject'],
    ['withdrawn', 'Will Withdrew'],
  ] as const) {
    await page.goto(`${board}?view=table&tab=${tab}`)
    await box(page, name).check()
    await open(page).click()
    await expect(
      page.getByRole('dialog', { name: 'Write to 1 candidate' }),
    ).toBeVisible()
    await subject(page).fill('Hello')
    await message(page).fill('Hi [first name]')
    await button(dialog(page), 'Send').click()
    await expect(
      page.getByText('1 email queued', { exact: true }),
    ).toBeVisible()
  }
  expect((await recorded(company)).map(({ name }) => name)).toEqual([
    'Ann One',
    'Rob Reject',
    'Will Withdrew',
  ])

  const [sample] = await queryDatabase<{ id: string }>(
    'open',
    `select job.id from job join organization
       on organization.id = organization_id
     where organization.name = $1 and is_sample`,
    [company],
  )
  await page.goto(`/dashboard/jobs/${sample!.id}/applicants?view=table`)
  await expect(button(bar(page), 'Reject…')).toBeVisible()
  await expect(open(page)).toHaveCount(0)

  const mia = await addTeammate(page, browser, 'Mia Member')
  await shareJobs(company)
  const setRole = (role: string) =>
    queryDatabase(
      'open',
      `update job_member set role = $2 from "user"
       where "user".id = user_id and "user".name = 'Mia Member'
         and job_id = $1`,
      [board.split('/')[3]!, role],
    )
  await setRole('can_review')
  await mia.goto(`${board}?view=table`)
  await expect(mia.getByRole('link', { name: 'Ann One' })).toBeVisible()
  await expect(button(mia, 'Send email…')).toHaveCount(0)

  // The role changes while the dialog is open. The text stays, to copy it.
  await setRole('can_hire')
  await mia.reload()
  await box(mia, 'Ann One').check()
  await open(mia).click()
  await subject(mia).fill('Hello')
  await message(mia).fill('Hi')
  await setRole('can_review')
  await button(dialog(mia), 'Send').click()
  await expect(problem(mia)).toHaveText(
    'Your role on this job does not allow this.',
  )
  await expect(mia.getByLabel('Select Ann One')).toHaveCount(0)
  await expect(message(mia)).toHaveValue('Hi')
  expect(await recorded(company)).toHaveLength(3)
  await mia.context().close()
})

test('a template brings its text and files, and takes them away', async ({
  page,
}) => {
  const company = 'Bulk Brochures'
  await signUpWithCompany(page, 'Olga Owner', company)
  await page.goto('/settings/templates')
  await page.getByRole('link', { name: 'Add template' }).click()
  await page.getByLabel('Template name').fill('Visit')
  await page.getByLabel('Subject').fill('Visit us')
  await page
    .getByRole('textbox', { name: 'Message' })
    .fill('Hi [first name], come to [company]')
  await expect(button(page, 'Add files')).toBeEnabled()
  await page.locator('input[type=file]').setInputFiles([pdf('map.pdf')])
  await button(page, 'Save template').click()
  await expect(page.getByText('Visit saved')).toBeVisible()
  const board = await createBoard(page, 'Baker', {
    Applied: ['Ann One', 'Ben Two'],
  })
  await page.goto(`${board}?view=table`)
  await page.getByLabel('Select all on this page').check()
  await open(page).click()
  await attach(page, pdf('own.pdf'))
  await message(page).fill('Typed')
  await template(page).selectOption('Visit')
  await expect(subject(page)).toHaveValue('Visit us')
  await expect(message(page)).toHaveValue('Hi [first name], come to [company]')
  await expect(files(page)).toHaveText(['own.pdf', 'map.pdf'])
  await template(page).selectOption('None')
  await expect(subject(page)).toHaveValue('')
  await expect(message(page)).toHaveValue('')
  await expect(files(page)).toHaveText(['own.pdf'])
  await template(page).selectOption('Visit')
  await button(dialog(page), 'Send').click()
  await expect(page.getByText('2 emails queued')).toBeVisible()
  expect(await recorded(company)).toMatchObject([
    { body: `Hi Ann, come to ${company}` },
    { body: `Hi Ben, come to ${company}` },
  ])
  // Two emails with two files, each stored once.
  expect(
    await queryDatabase(
      'open',
      `select original_name as name, count(*)::int from email_attachment
       join file on file.id = file_id
       join organization on organization.id = file.organization_id
       where organization.name = $1 group by file.id order by 1`,
      [company],
    ),
  ).toEqual([
    { name: 'map.pdf', count: 2 },
    { name: 'own.pdf', count: 2 },
  ])
})

test('after a failure everything is still there, and trying again works', async ({
  page,
}) => {
  const company = 'Retried Letters'
  await openTable(page, company, { Applied: ['Ann One', 'Ben Two'] })
  await page.getByLabel('Select all on this page').check()
  await open(page).click()
  await button(dialog(page), 'Send').click()
  await expect(subject(page)).toBeFocused()
  await expect(dialog(page)).toContainText('Enter a subject.')
  await subject(page).fill('Hello [nme]')
  await message(page).fill('Hi [first name]')
  await button(dialog(page), 'Send').click()
  await expect(dialog(page)).toContainText("HirePug can't fill in [nme].")
  await subject(page).fill('Hello')

  // Only the server looks into a file.
  await attach(page, pdf('bad.pdf', 'PNG'))
  await button(dialog(page), 'Send').click()
  await expect(
    dialog(page).getByRole('group', { name: 'Attachments' }).getByRole('alert'),
  ).toHaveText('bad.pdf is not a valid PDF, DOC or DOCX file.')
  await expect(problem(page)).toHaveText('')
  await button(dialog(page), 'Remove bad.pdf').click()
  await attach(page, pdf('good.pdf'))

  // Without a connection. Nothing can be changed meanwhile.
  const { fail } = await holdSending(page)
  // Enter on the menu, which looks closed, sends nothing.
  await template(page).focus()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  await expect(button(dialog(page), 'Send')).toBeEnabled()
  await button(dialog(page), 'Send').click()
  await expect(button(dialog(page), 'Sending…')).toBeDisabled()
  await expect(template(page)).toBeDisabled()
  await expect(message(page)).not.toBeEditable()
  await expect(button(dialog(page), 'Remove good.pdf')).toBeDisabled()
  fail()
  await expect(problem(page)).toContainText('could not be reached')
  await expect(message(page)).toHaveValue('Hi [first name]')
  await expect(files(page)).toHaveText(['good.pdf'])
  await expect(button(dialog(page), 'Send')).toBeFocused()
  await expect(page.getByText('2 candidates selected')).toBeVisible()
  expect(await recorded(company)).toEqual([])
  await page.unroute('**/_serverFn/**')

  const again = await holdSending(page)
  await button(dialog(page), 'Send').click()
  await expect(problem(page)).toHaveText('')
  again.release()
  await expect(page.getByText('2 emails queued')).toBeVisible()
  await expect(bar(page)).toContainText('Nobody selected')
  expect(await recorded(company)).toHaveLength(2)
})

test('the server checks the email too', async ({ page }) => {
  const company = 'Checked Letters'
  await openTable(page, company, { Applied: ['Ann One'] })
  await box(page, 'Ann One').check()
  await open(page).click()
  await subject(page).fill('Hello')
  await message(page).fill('Hi [first name]')
  await attach(page, pdf('good.pdf'))
  const tooMany = Array.from({ length: 51 }, () => crypto.randomUUID())
  for (const change of [
    (body: string) => body.replace('Hi [first name]', 'Hi [nme]'),
    (body: string) => body.replace('Hi [first name]', ' '),
    (body: string) => body.replace('"Hello"', '""'),
    (body: string) =>
      body.replace(/("applicationIds":\[)[^\]]*/, `$1"${tooMany.join('","')}"`),
  ]) {
    let changed = false
    await page.route('**/_serverFn/**', async (route) => {
      const body = route.request().postDataBuffer()?.toString('latin1')
      if (!body) return route.fallback()
      const next = change(body)
      changed = next !== body
      await route.continue({ postData: Buffer.from(next, 'latin1') })
    })
    await button(dialog(page), 'Send').click()
    await expect(problem(page)).not.toHaveText('')
    await expect(button(dialog(page), 'Send')).toBeEnabled()
    expect(changed).toBe(true)
    await page.unroute('**/_serverFn/**')
  }
  expect(await recorded(company)).toEqual([])
  expect(
    await queryDatabase(
      'open',
      `select original_name from file join organization
         on organization.id = organization_id where organization.name = $1`,
      [company],
    ),
  ).toEqual([])
})

test('closing asks first when something would be lost', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Careful Closers')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  // Not a new load, so that Back stays within the app.
  await button(page, 'Table').click()
  await box(page, 'Ann One').check()
  const asked = answering(page)
  const ways = {
    Escape: () => page.keyboard.press('Escape'),
    Cancel: () => button(dialog(page), 'Cancel').click(),
    Close: () => button(dialog(page), 'Close').click(),
    beside: () => page.mouse.click(5, 300),
    Back: () => page.evaluate(() => history.back()),
  }
  // At once when nothing was typed.
  for (const close of [ways.Escape, ways.Cancel, ways.Close, ways.beside]) {
    await open(page).click()
    await expect(dialog(page)).toBeVisible()
    // The rest of a double click on the button would not count.
    await page.waitForTimeout(500)
    await close()
    await expect(dialog(page)).toHaveCount(0)
    await expect(open(page)).toBeFocused()
  }
  expect(asked.times).toBe(0)

  for (const change of [
    () => message(page).fill('Typed'),
    () => template(page).selectOption('Blank'),
    () => attach(page, pdf('own.pdf')),
  ]) {
    await open(page).click()
    await change()
    await page.waitForTimeout(500)
    const text = await message(page).inputValue()
    for (const close of Object.values(ways)) {
      const { times } = asked
      await close()
      await expect.poll(() => asked.times).toBe(times + 1)
      await expect(message(page)).toHaveValue(text)
      expect(
        await dialog(page).evaluate((node) =>
          node.contains(document.activeElement),
        ),
      ).toBe(true)
    }
    asked.leave = true
    await ways.Escape()
    await expect(dialog(page)).toHaveCount(0)
    await expect(open(page)).toBeFocused()
    asked.leave = false
  }
  await expect(bar(page)).toContainText('1 candidate selected')
  // Nothing is left of it.
  await open(page).click()
  await expect(message(page)).toHaveValue('')
})

test('nothing closes the dialog while it sends', async ({ page }) => {
  const company = 'Patient Post'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Baker', { Applied: ['Ann One', 'Ben Two'] })
  // Not a new load, so that Back stays within the app.
  await button(page, 'Table').click()
  await page.getByLabel('Select all on this page').check()
  const asked = answering(page)
  await open(page).click()
  await subject(page).fill('Hello')
  await message(page).fill('Hi [first name]')
  await attach(page, pdf('own.pdf'))
  const cancel = button(dialog(page), 'Cancel')
  const title = dialog(page).getByRole('heading')
  // Its size changes gradually, and the click below would scroll it.
  await page.waitForTimeout(500)
  await button(dialog(page), 'Send').scrollIntoViewIfNeeded()
  const places = [await title.boundingBox(), await cancel.boundingBox()]

  const { fail } = await holdSending(page)
  await button(dialog(page), 'Send').click()
  await expect(button(dialog(page), 'Sending…')).toBeDisabled()
  await expect(cancel).toBeDisabled()
  await expect(button(dialog(page), 'Close')).toHaveCount(0)
  expect([await title.boundingBox(), await cancel.boundingBox()]).toEqual(
    places,
  )
  for (const close of [
    () => page.keyboard.press('Escape'),
    () => page.mouse.click(5, 300),
    () => page.evaluate(() => history.back()),
  ]) {
    await close()
    await page.waitForTimeout(300)
    await expect(message(page)).toHaveValue('Hi [first name]')
    await expect(page).toHaveURL(/view=table/)
  }
  expect(asked.times).toBe(0)

  fail()
  await expect(problem(page)).toHaveText(`${unreachable} ${notTwice}`)
  await expect(cancel).toBeEnabled()
  await expect(button(dialog(page), 'Close')).toBeVisible()
  await expect(button(dialog(page), 'Send')).toBeFocused()
  await expect(message(page)).toHaveValue('Hi [first name]')
  await expect(files(page)).toHaveText(['own.pdf'])
  await page.keyboard.press('Escape')
  await expect.poll(() => asked.times).toBe(1)
  await expect(message(page)).toHaveValue('Hi [first name]')
  await page.unroute('**/_serverFn/**')

  const { release } = await holdSending(page)
  await button(dialog(page), 'Send').click()
  await expect(button(dialog(page), 'Sending…')).toBeDisabled()
  release()
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.getByText('2 emails queued', { exact: true })).toBeVisible()
  await expect(open(page)).toBeFocused()
  expect(asked.times).toBe(1)
  expect(await recorded(company)).toHaveLength(2)
})

test('a second press after a lost answer writes to nobody twice', async ({
  page,
}) => {
  const company = 'Echoless Post'
  await openTable(page, company, { Applied: ['Ann One', 'Ben Two'] })
  await page.getByLabel('Select all on this page').check()
  await open(page).click()
  await subject(page).fill('Hello')
  await message(page).fill('Hi [first name]')
  await attach(page, pdf('own.pdf'))
  await loseAnswer(page, 'Hi [first name]')
  await button(dialog(page), 'Send').click()
  await expect(problem(page)).toHaveText(`${unreachable} ${notTwice}`)
  expect(await recorded(company)).toHaveLength(2)
  await button(dialog(page), 'Send').click()
  await expect(page.getByText('2 emails queued', { exact: true })).toBeVisible()
  await expect(dialog(page)).toHaveCount(0)
  await expect(bar(page)).toContainText('Nobody selected')
  expect(await recorded(company)).toHaveLength(2)
  await page.unroute('**/_serverFn/**')

  // With another text, someone decides whether it goes too.
  await page.getByLabel('Select all on this page').check()
  await open(page).click()
  await subject(page).fill('Later')
  await message(page).fill('See you')
  // The answer is cut off halfway.
  await loseAnswer(page, 'See you', (real) => ({
    status: 200,
    body: real.slice(0, real.length / 2),
  }))
  await button(dialog(page), 'Send').click()
  await expect(problem(page)).toHaveText(`${unreachable} ${notTwice}`)
  await message(page).fill('See you soon')
  await button(dialog(page), 'Send').click()
  await expect(problem(page)).toHaveText(
    'The first version was already saved: 2 emails queued. Your changes were not sent. To send them as a new email, press Send again.',
  )
  await expect(message(page)).toHaveValue('See you soon')
  expect(await recorded(company)).toHaveLength(4)
  await button(dialog(page), 'Send').click()
  await expect(dialog(page)).toHaveCount(0)
  expect((await recorded(company)).map(({ body }) => body).sort()).toEqual([
    'Hi Ann',
    'Hi Ben',
    'See you',
    'See you',
    'See you soon',
    'See you soon',
  ])
})

test('a search that takes effect leaves the dialog open', async ({ page }) => {
  const company = 'Searched Letters'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Baker', { Applied: ['Ann One', 'Ben Two'] })
  await button(page, 'Table').click()
  await expect(box(page, 'Ann One')).toBeVisible()
  // The search waits longer, so that the dialog is always open by then.
  await page.evaluate(() => {
    const wait = window.setTimeout
    window.setTimeout = ((run: () => void, time?: number) =>
      wait(run, time === 250 ? 2000 : time)) as typeof window.setTimeout
  })
  const asked = answering(page)
  const search = page.getByLabel('Search by name or email')
  const hidden = page.getByRole('link', {
    name: 'Ann One',
    includeHidden: true,
  })
  await box(page, 'Ann One').check()
  await search.fill('Ben')
  await open(page).click()
  await expect(dialog(page)).toBeVisible()
  await expect(hidden).toHaveCount(0)
  await expect(page).toHaveURL(/q=Ben/)
  await expect(
    page.getByRole('dialog', { name: 'Write to 1 candidate' }),
  ).toBeVisible()
  await subject(page).fill('Hello')
  await message(page).fill('Hi [first name]')
  await button(dialog(page), 'Send').click()
  await expect(page.getByText('1 email queued', { exact: true })).toBeVisible()
  expect(await recorded(company)).toMatchObject([
    { name: 'Ann One', body: 'Hi Ann' },
  ])

  await box(page, 'Ben Two').check()
  await search.fill('Nobody')
  await open(page).click()
  await message(page).fill('Typed')
  await expect(page).toHaveURL(/q=Nobody/)
  await expect(page.getByText('No matches')).toBeVisible()
  await expect(message(page)).toHaveValue('Typed')
  expect(asked.times).toBe(0)
  // Back closes it, as before.
  await message(page).fill('')
  await page.evaluate(() => history.back())
  await expect(dialog(page)).toHaveCount(0)
  expect(asked.times).toBe(0)
})

test('the text stays when everyone leaves the tab meanwhile', async ({
  page,
}) => {
  const company = 'Leaving Letters'
  const board = await openTable(page, company, { Applied: ['Ann One'] })
  await box(page, 'Ann One').check()
  await open(page).click()
  await subject(page).fill('Hello')
  await message(page).fill('Hi [first name]')
  await setStatus(board, 'Ann One', 'rejected')
  await expect(async () => {
    await page.evaluate(() =>
      window.dispatchEvent(new Event('visibilitychange')),
    )
    await expect(page.getByText('Nobody is in process')).toBeVisible({
      timeout: 500,
    })
  }).toPass()
  await expect(message(page)).toHaveValue('Hi [first name]')
  await button(dialog(page), 'Send').click()
  await expect(page.getByText('1 email queued', { exact: true })).toBeVisible()
  await expect(bar(page)).toHaveCount(0)
  await expect(page.getByLabel('Search by name or email')).toBeFocused()
  expect(await recorded(company)).toHaveLength(1)
})

test('what loads late changes nothing that was typed', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Late Templates')
  await queryDatabase(
    'open',
    `update "user" set email_signature = 'Olga, 555' where id in (
       select user_id from member join organization
         on organization.id = organization_id where organization.name = $1)`,
    ['Late Templates'],
  )
  const board = await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await page.goto(`${board}?view=table`, { waitUntil: 'networkidle' })
  const release = await holdReload(page)
  await box(page, 'Ann One').check()
  await open(page).click()
  await expect(template(page).getByRole('option')).toHaveText(['None'])
  await subject(page).fill('Early')
  await message(page).fill('Bird')
  release()
  await expect(
    template(page).getByRole('option', { name: 'Blank' }),
  ).toHaveCount(1)
  await expect(dialog(page)).toContainText('Olga, 555')
  await expect(dialog(page)).toContainText('Email is not set up on this server')
  await expect(subject(page)).toHaveValue('Early')
  await expect(message(page)).toHaveValue('Bird')
})

test('writing works without the templates', async ({ page }) => {
  await openTable(page, 'Lost Templates', { Applied: ['Ann One'] })
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'GET' ? route.abort() : route.continue(),
  )
  await box(page, 'Ann One').check()
  await open(page).click()
  await subject(page).fill('Hello')
  await message(page).fill('Hi [first name]')
  await expect(template(page).getByRole('option')).toHaveText(['None'])
  await button(dialog(page), 'Send').click()
  await expect(dialog(page)).toHaveCount(0)
  await page.unroute('**/_serverFn/**')
  await expect(page.getByText(/^1 email queued/)).toBeVisible({
    timeout: 20_000,
  })
})

test('an email is written and sent with the keyboard alone', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openTable(page, 'Keyboard Letters', { Applied: ['Ann One'] })
  await box(page, 'Ann One').press('Space')
  await open(page).press('Enter')
  await expect(template(page)).toBeFocused()
  const axe = await new AxeBuilder({ page })
    .include('[role=dialog]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(axe.violations).toEqual([])
  await page.keyboard.press('Tab')
  await expect(subject(page)).toBeFocused()
  await page.keyboard.type('Hello')
  await page.keyboard.press('Tab')
  await page.keyboard.type('Hi [fir')
  await page.keyboard.press('Enter')
  await expect(message(page)).toHaveValue('Hi [first name]')
  await page.keyboard.press('Tab')
  await expect(button(dialog(page), 'Add files')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(button(dialog(page), 'Cancel')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(button(dialog(page), 'Send')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByText('1 email queued')).toBeVisible()
  await expect(open(page)).toBeFocused()
})

test('the bar and the dialog fit on a phone', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openTable(page, 'Pocket Post', { Applied: ['Ann One', 'Ben Two'] })
  const first = box(page, 'Ben Two')
  // With the menu beside the table, and without it.
  for (const width of [1280, 1100, 900, 768, 700, 640, 375]) {
    await page.setViewportSize({ width, height: 800 })
    await first.scrollIntoViewIfNeeded()
    await page.getByLabel('Select all on this page').scrollIntoViewIfNeeded()
    const place = await first.boundingBox()
    const buttons = await open(page).boundingBox()
    await page.getByLabel('Select all on this page').check()
    expect(await first.boundingBox()).toEqual(place)
    expect(await open(page).boundingBox()).toEqual(buttons)
    if (width !== 375)
      await page.getByLabel('Select all on this page').uncheck()
  }
  const sideways = () =>
    page.evaluate(() =>
      [
        document.documentElement,
        ...document.querySelectorAll('[role=dialog]'),
      ].map((node) => node.scrollWidth - node.clientWidth),
    )
  expect(await sideways()).toEqual([0])
  await open(page).click()
  await subject(page).fill('Hello')
  await message(page).fill('Hi')
  await attach(page, pdf(long))
  expect(await sideways()).toEqual([0, 0])
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  )
  await button(dialog(page), 'Send').click()
  await expect(problem(page)).toContainText('could not be reached')
  await expect(problem(page)).toBeInViewport({ ratio: 1 })
  await expect(button(dialog(page), 'Send')).toBeInViewport({ ratio: 1 })
  expect(await sideways()).toEqual([0, 0])
})
