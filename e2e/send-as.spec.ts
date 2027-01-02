import type { Page, Request } from '@playwright/test'
import {
  agreeBox,
  addCandidate,
  composer,
  createDraft,
  expect,
  newVisitor,
  openTab,
  publishDraft,
  queryDatabase,
  recordedEmails,
  signUpWithCompany,
  test,
  uniqueEmail,
} from './fixtures.ts'

const long = 'Wolfeschlegelsteinhausenbergerdorffvor'
const from = (page: Page) => composer(page).getByLabel('From')
const subject = (page: Page) => composer(page).getByLabel('Subject')
const message = (page: Page) => composer(page).getByLabel('Message')
const send = (page: Page) =>
  composer(page).getByRole('button', { name: 'Send' })
const messages = (page: Page) =>
  page.getByRole('tabpanel', { name: 'Emails' }).getByRole('listitem')
const signature = (page: Page) => page.getByLabel('Signature')
const saveSignature = (page: Page) =>
  page.getByRole('button', { name: 'Save', exact: true })
const template = (page: Page) => page.getByLabel('Template', { exact: true })
const isTemplateSave = (request: Request) =>
  !!request.postData()?.includes('confirmationTemplateId')
const chosenTemplate = (page: Page) => template(page).locator('option:checked')
const templateSaved = (page: Page) => page.getByText('Confirmation email saved')
const notSavedYet = (page: Page) =>
  page.getByText(
    'Your choice is not saved yet. HirePug has not answered. Reload the page, then check the template.',
  )
const failure = (page: Page) =>
  page.locator('[data-sonner-toast][data-type="error"]')
/** As fast as people type, so that an answer can come between two letters. */
const atTypingSpeed = { delay: 150 }

/** A company with the template "Welcome aboard", and a job that is open. */
async function createSailor(page: Page, company: string) {
  await signUpWithCompany(page, 'Olga Owner', company)
  await page.goto('/settings/templates')
  await queryDatabase(
    'open',
    `insert into email_template (organization_id, kind, name, subject, body)
     select id, 'custom', 'Welcome aboard', 'Ahoy', 'Ahoy'
     from organization where name = $1`,
    [company],
  )
  await createDraft(page, 'Sailor', 'Sail')
}

/** The application form of a draft, without a new load of the page. */
async function openForm(page: Page, job: string) {
  await page.getByRole('link', { name: 'Jobs', exact: true }).click()
  await page.getByRole('link', { name: /^Draft/ }).click()
  await page.getByRole('link', { name: job }).first().click()
  await page.getByRole('link', { name: 'Application form' }).click()
  await expect(page.getByRole('heading', { name: job })).toBeVisible()
  await expect(template(page)).toBeEnabled()
}

/** Each save of a template waits until its function here is called. */
async function holdTemplateSaves(page: Page) {
  const held: ((then: 'continue' | 'abort') => void)[] = []
  await page.route('**/_serverFn/**', async (route) => {
    if (!isTemplateSave(route.request())) return route.fallback()
    const then = await new Promise<'continue' | 'abort'>((resolve) =>
      held.push(resolve),
    )
    await route[then]()
  })
  return held
}

async function expectNoSidewaysScroll(page: Page) {
  await page.setViewportSize({ width: 375, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  )
}

/** Puts new people on all jobs of a company. */
const addPeople = (
  company: string,
  people: { name: string; email: string; role: string; signature?: string }[],
) =>
  queryDatabase(
    'open',
    `with input as (
       select * from json_to_recordset($2::json)
         as (name text, email text, role text, signature text)
     ), person as (
       insert into "user" (name, email, email_signature)
       select name, email, coalesce(signature, '') from input
       returning id, email
     ), joined as (
       insert into member (organization_id, user_id, role)
       select organization.id, person.id, 'member'
       from organization, person where organization.name = $1
     )
     insert into job_member (organization_id, job_id, user_id, role)
     select organization_id, job.id, person.id, input.role
     from job join organization on organization.id = organization_id,
       person join input using (email)
     where organization.name = $1`,
    [company, JSON.stringify(people)],
  )

const takeOffJobs = (email: string) =>
  queryDatabase(
    'open',
    `delete from job_member using "user"
     where "user".id = user_id and email = $1`,
    [email],
  )

test('an email goes out in the name of a teammate', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Borrowed Names')
  await createDraft(page, 'Navigator', 'Sail')
  const grace = uniqueEmail('grace')
  const [one, two] = [uniqueEmail('one'), uniqueEmail('two')]
  await addPeople('Borrowed Names', [
    {
      name: 'Grace Hopper',
      email: grace,
      role: 'can_hire',
      signature: 'Grace Hopper\n[first name] <b>555</b>',
    },
    { name: long, email: one, role: 'full_access', signature: long.repeat(5) },
    { name: long, email: two, role: 'can_hire' },
    { name: 'Rita Reviewer', email: uniqueEmail('rita'), role: 'can_review' },
  ])
  const email = await addCandidate(page, 'Petra Paper')
  await page.getByRole('button', { name: 'Send email' }).click()
  const twins = [one, two].sort().map((address) => `${long} (${address})`)
  await expect(from(page).getByRole('option')).toHaveText([
    'Olga Owner (you)',
    'Grace Hopper',
    ...twins,
  ])
  await expect(composer(page)).toContainText('Answers go to your own inbox.')
  await expect(composer(page).getByText('Signature')).toHaveCount(0)

  // With the keyboard alone.
  await from(page).focus()
  await page.keyboard.type('Grace')
  await expect(from(page).locator('option:checked')).toHaveText('Grace Hopper')
  await expect(composer(page)).toContainText(
    "Answers go to Grace Hopper's inbox.",
  )
  await expect(composer(page).getByText('Signature')).toBeVisible()
  await expect(composer(page)).toContainText('[first name] <b>555</b>')
  await subject(page).fill('Your voyage')
  await message(page).fill('Hi [first name]')
  await send(page).click()
  await expect(messages(page)).toHaveCount(1)
  const both = /Grace Hopper\s*Sent by Olga Owner\s*Your voyage/
  await expect(messages(page).first()).toContainText(both)
  const text = messages(page).first().getByText('Hi Petra')
  const body = 'Hi Petra\n\nGrace Hopper\n[first name] <b>555</b>'
  expect(await text.innerText()).toBe(body)
  expect(await recordedEmails(email)).toMatchObject([{ body }])
  const [queued] = await queryDatabase<{ from: string; reply: string }>(
    'open',
    `select data->>'fromName' as from, data->>'replyTo' as reply
     from pgboss.job where name = 'email' and data->>'to' = $1`,
    [email],
  )
  expect(queued).toEqual({ from: 'Grace Hopper', reply: grace })
  await openTab(page, 'Activity')
  await expect(
    page.getByText('Olga Owner sent an email as Grace Hopper: Your voyage'),
  ).toBeVisible()
  await openTab(page, 'Emails')

  // The next one is from the writer again. Grace leaves while she is chosen.
  await expect(from(page).locator('option:checked')).toHaveText(
    'Olga Owner (you)',
  )
  await from(page).selectOption('Grace Hopper')
  await subject(page).fill('Again')
  await message(page).fill('Second')
  await takeOffJobs(grace)
  await send(page).click()
  const refusal =
    "Grace Hopper can't send emails for this job any more. Choose someone else."
  await expect(composer(page).getByRole('alert')).toHaveText(refusal)
  await expect(page.getByText(refusal)).toHaveCount(1)
  await expect(from(page).locator('option:checked')).toHaveText('Grace Hopper')
  await expect(from(page)).toHaveAttribute('aria-invalid', 'true')
  await expect(subject(page)).toHaveValue('Again')
  await expect(message(page)).toHaveValue('Second')
  await expect(messages(page)).toHaveCount(1)

  await from(page).selectOption({ label: twins[0]! })
  await expect(page.getByText(refusal)).toHaveCount(0)
  await expect(from(page).getByRole('option')).toHaveText([
    'Olga Owner (you)',
    ...twins,
  ])
  await from(page).selectOption(
    await from(page).getByRole('option', { name: one }).getAttribute('value'),
  )
  await expect(composer(page).getByText(long.repeat(5))).toBeVisible()
  await expectNoSidewaysScroll(page)
  await send(page).click()
  await expect(messages(page)).toHaveCount(2)
  await expectNoSidewaysScroll(page)
  await openTab(page, 'Activity')
  await expect(
    page.getByText(`Olga Owner sent an email as ${long}: Again`),
  ).toBeVisible()
  await expectNoSidewaysScroll(page)

  await page.getByRole('link', { name: /see all applications/ }).click()
  const emails = page.getByRole('group').filter({ hasText: '2 emails' })
  await emails.click()
  await expect(emails.getByRole('listitem').first()).toContainText(both)
  await expectNoSidewaysScroll(page)
})

test('a signature is saved, and is below what its person sends', async ({
  page,
}) => {
  const owner = await signUpWithCompany(page, 'Olga Owner', 'Signed Letters')
  const store = (text: string) =>
    queryDatabase(
      'open',
      'update "user" set email_signature = $2 where email = $1',
      [owner, text],
    )
  /** Lets the page load a signature that was stored elsewhere, as the browser
   * does when someone comes back to the tab. */
  const comeBack = (text: string) =>
    // Data of less than a second old is not loaded again.
    expect(async () => {
      const [answer] = await Promise.all([
        page.waitForResponse(
          async (response) =>
            response.url().includes('/_serverFn/') &&
            (await response.text()).includes(text),
          { timeout: 500 },
        ),
        page.evaluate(() =>
          window.dispatchEvent(new Event('visibilitychange')),
        ),
      ])
      await answer.finished()
    }).toPass()
  await page.goto('/dashboard/profile')
  await expect(signature(page)).toBeEditable()
  await signature(page).fill('x'.repeat(501))
  await saveSignature(page).click()
  await expect(page.getByText('Use at most 500 characters.')).toBeVisible()
  await expect(signature(page)).toBeFocused()

  // A save that fails keeps the text.
  await signature(page).fill('Olga\n555 1234')
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  )
  await saveSignature(page).click()
  await expect(page.getByRole('main').getByRole('alert')).not.toBeEmpty()
  await expect(signature(page)).toHaveValue('Olga\n555 1234')
  await page.unroute('**/_serverFn/**')
  await saveSignature(page).click()
  await expect(page.getByText('Signature saved')).toBeVisible()
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0)
  await page.reload()
  await expect(signature(page)).toHaveValue('Olga\n555 1234')
  await expect(signature(page)).toBeEditable()

  // It changes elsewhere: a field that nobody touched follows, and what someone
  // typed stays.
  await store('Elsewhere')
  await comeBack('Elsewhere')
  await expect(signature(page)).toHaveValue('Elsewhere')
  await signature(page).fill(`Olga\n${long.repeat(3)}`)
  await store('Once more')
  await comeBack('Once more')
  await expect(signature(page)).toHaveValue(`Olga\n${long.repeat(3)}`)
  await expectNoSidewaysScroll(page)
  page.once('dialog', (dialog) => dialog.dismiss())
  await page.getByRole('link', { name: 'Home', exact: true }).click()
  await expect(signature(page)).toHaveValue(`Olga\n${long.repeat(3)}`)
  await saveSignature(page).click()
  await expect(page.getByText('Signature saved')).toBeVisible()

  await page.setViewportSize({ width: 1280, height: 800 })
  await createDraft(page, 'Scribe', 'Write')
  const email = await addCandidate(page, 'Petra Paper')
  await page.getByRole('button', { name: 'Send email' }).click()
  await expect(composer(page).getByText(long)).toBeVisible()
  await page.getByRole('button', { name: 'Reject…' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Send rejection email').check()
  await dialog.getByRole('button', { name: 'Next: write email' }).click()
  await expect(dialog.getByText('Signature', { exact: true })).toBeVisible()
  await expect(dialog.getByText(long)).toBeVisible()
  await expectNoSidewaysScroll(page)
  expect(
    await dialog.evaluate((box) => box.scrollWidth <= box.clientWidth),
  ).toBe(true)
  await dialog.getByLabel('Message').fill('Sorry')
  await dialog.getByRole('button', { name: 'Reject and send' }).click()
  await expect(messages(page)).toHaveCount(1)
  expect(await recordedEmails(email)).toMatchObject([
    { body: `Sorry\n\nOlga\n${long.repeat(3)}` },
  ])

  await page.goto('/dashboard/profile')
  await expect(signature(page)).toBeEditable()
  await signature(page).fill('  \n ')
  await saveSignature(page).click()
  await expect(page.getByText('Signature removed')).toBeVisible()
  await expect(signature(page)).toHaveValue('')
})

test('a job has a confirmation email of its own', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Own Welcome')
  const name = long.repeat(3).slice(0, 80)
  await page.goto('/settings/templates')
  await queryDatabase(
    'open',
    `insert into email_template (organization_id, kind, name, subject, body)
     select id, 'custom', t.name, t.subject, 'Ahoy [first name]'
     from organization, (values ($2, 'Welcome aboard'), ('Halfway', '')) as t (name, subject)
     where organization.name = $1`,
    ['Own Welcome', name],
  )
  await createDraft(page, 'Sailor', 'Sail')
  await publishDraft(page)
  const job = (await page
    .getByRole('link', { name: 'View job post', exact: true })
    .getAttribute('href'))!
  await page.getByRole('link', { name: 'Application form' }).click()
  await expect(template(page)).toBeEnabled()
  await expect(template(page).getByRole('option')).toHaveText([
    'Application received',
    'Blank',
    name,
  ])
  await expect(template(page)).toHaveValue('')

  // With the keyboard alone.
  await template(page).focus()
  await page.keyboard.type('Wolfe')
  await expect(page.getByText('Confirmation email saved')).toBeVisible()
  await expect(template(page)).toBeFocused()
  await expectNoSidewaysScroll(page)
  await page.reload()
  await expect(template(page).locator('option:checked')).toHaveText(name)

  // One that cannot be used any more, which this page does not know yet.
  await queryDatabase(
    'open',
    `update email_template set body = '' from organization
     where organization.id = organization_id and organization.name = $1
       and email_template.name = 'Blank'`,
    ['Own Welcome'],
  )
  let saves = 0
  page.on('request', (request) => {
    if (isTemplateSave(request)) saves++
  })
  // The newer list takes longer than the word: once "Blank" has left the list,
  // no letter can choose it again.
  let typed = () => {}
  const untilTyped = new Promise<void>((resolve) => (typed = resolve))
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const answer = await route.fetch()
    const text = await answer.text()
    if (text.includes('Welcome aboard')) await untilTyped
    await route.fulfill({ response: answer, body: text })
  })
  await template(page).focus()
  await page.keyboard.type('Blank', atTypingSpeed)
  typed()
  const refused = page.getByText(
    'This template cannot be used any more. Choose another one.',
  )
  // The message stays while the pointer is on it.
  await refused.first().hover()
  await expect(template(page).locator('option:checked')).toHaveText(name)
  await expect(template(page).getByRole('option')).toHaveText([
    'Application received',
    name,
  ])
  await expect(template(page)).toBeFocused()
  await expect(refused).toHaveCount(1)
  expect(saves).toBe(1)
  await page.unroute('**/_serverFn/**')

  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto(job)
  const email = uniqueEmail('petra')
  await visitor.getByLabel('Full name').fill('Petra Paper')
  await visitor.getByLabel('Email').fill(email)
  await visitor.getByLabel(/Resume/).setInputFiles({
    name: 'cv.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7'),
  })
  await agreeBox(visitor).check()
  // Faster than this is a bot.
  await visitor.waitForTimeout(3000)
  await visitor.getByRole('button', { name: 'Send application' }).click()
  await expect
    .poll(() => recordedEmails(email))
    .toMatchObject([{ subject: 'Welcome aboard', body: 'Ahoy Petra' }])

  await page.goto('/settings/templates')
  await page.getByRole('button', { name: `Delete ${name}` }).click()
  await expect(
    page.getByText(
      'Sailor uses this as its confirmation email. Choose another one there first.',
    ),
  ).toBeVisible()

  // The list does not load.
  await page.goto('/dashboard')
  await page.route('**/_serverFn/**', async (route) => {
    const answer = await route.fetch()
    const text = await answer.text()
    return text.includes('Welcome aboard')
      ? route.abort()
      : route.fulfill({ response: answer, body: text })
  })
  await page.getByRole('link', { name: 'Jobs', exact: true }).click()
  await page.getByRole('link', { name: 'Sailor' }).first().click()
  await page.getByRole('link', { name: 'Application form' }).click()
  await expect(template(page)).toBeDisabled()
  await expect(
    page.getByText('The templates could not be loaded.'),
  ).toBeVisible({ timeout: 15_000 })
  await expect(template(page)).toBeDisabled()
})

test('a confirmation email that cannot be saved is tried once, and only a stored one is called saved', async ({
  page,
}) => {
  await createSailor(page, 'Once Welcome')
  await page.getByRole('link', { name: 'Application form' }).click()
  await expect(template(page)).toBeEnabled()
  const checked = chosenTemplate(page)
  const saved = templateSaved(page)
  const problem = failure(page)

  let saves = 0
  await page.route('**/_serverFn/**', (route) => {
    if (!isTemplateSave(route.request())) return route.continue()
    saves++
    return route.abort()
  })
  await template(page).focus()
  await page.keyboard.type('Blank', atTypingSpeed)
  // The message stays while the pointer is on it.
  await problem.first().hover()
  await expect(checked).toHaveText('Application received')
  await expect(problem).toHaveCount(1)
  await expect(problem).toContainText('HirePug could not be reached.')
  expect(saves).toBe(1)
  await expect(template(page)).toBeFocused()

  await page.unroute('**/_serverFn/**')
  await page.keyboard.type('Blank', atTypingSpeed)
  await expect(saved).toBeVisible()
  await page.reload()
  await expect(checked).toHaveText('Blank')

  // A second choice before the first is saved. Each save waits for its answer.
  const held = await holdTemplateSaves(page)
  const chooseTwo = async (first: string, second: string) => {
    held.length = 0
    await template(page).selectOption(first)
    await expect.poll(() => held.length).toBe(1)
    await template(page).selectOption(second)
    held[0]!('continue')
    await expect.poll(() => held.length).toBe(2)
    await expect(saved).toHaveCount(0)
    await expect(checked).toHaveText(second)
  }
  await chooseTwo('Application received', 'Welcome aboard')
  held[1]!('continue')
  await expect(saved).toHaveCount(1)
  await page.reload()
  await expect(checked).toHaveText('Welcome aboard')

  await chooseTwo('Blank', 'Application received')
  held[1]!('abort')
  await expect(problem).toContainText('HirePug could not be reached.')
  await expect(checked).toHaveText('Blank')
  await expect(problem).toHaveCount(1)
  await expect(saved).toHaveCount(0)
  await page.reload()
  await expect(checked).toHaveText('Blank')
})

test('a stored confirmation email that the page cannot show is not hidden by a newer choice', async ({
  page,
}) => {
  // The page twice takes seconds to give up loading.
  test.slow()
  await createSailor(page, 'Hidden Welcome')
  await page.getByRole('link', { name: 'Application form' }).click()
  await expect(template(page)).toBeEnabled()
  let loads = true
  await page.route('**/_serverFn/**', (route) =>
    loads || route.request().method() !== 'GET'
      ? route.fallback()
      : route.abort(),
  )
  const held = await holdTemplateSaves(page)
  await template(page).selectOption('Welcome aboard')
  await expect.poll(() => held.length).toBe(1)
  await template(page).selectOption('Blank')
  loads = false
  held[0]!('continue')
  // The page asks a few times before it gives up.
  await expect.poll(() => held.length, { timeout: 15_000 }).toBe(2)
  const note = page.getByText(
    'This page could not be updated. Reload it to see the change.',
  )
  await expect(note).toHaveCount(1)
  held[1]!('abort')
  await expect(failure(page)).toContainText('HirePug could not be reached.')
  await expect(note).toHaveCount(1)
  await expect(templateSaved(page)).toHaveCount(0)
  // The field goes back to what the page has, which is not what is stored.
  await expect(chosenTemplate(page)).toHaveText('Application received', {
    timeout: 15_000,
  })
  await expect(note).toHaveCount(1)
  await expect(templateSaved(page)).toHaveCount(0)

  // As the browser does when someone comes back to the page.
  loads = true
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
  await expect(chosenTemplate(page)).toHaveText('Welcome aboard')
  await expect(note).toHaveCount(0)
  await page.reload()
  await expect(chosenTemplate(page)).toHaveText('Welcome aboard')
})

test('a confirmation email that is still being saved is not forgotten when its tab is left', async ({
  page,
}) => {
  await createSailor(page, 'Returning Welcome')
  await createDraft(page, 'Cook', 'Cook')
  const leaveAndComeBack = async () => {
    await page.getByRole('link', { name: 'Stages', exact: true }).click()
    await expect(template(page)).toHaveCount(0)
    await page.getByRole('link', { name: 'Application form' }).click()
    await expect(template(page)).toBeEnabled()
  }
  await openForm(page, 'Sailor')
  const held = await holdTemplateSaves(page)
  await template(page).selectOption('Welcome aboard')
  await expect.poll(() => held.length).toBe(1)
  await leaveAndComeBack()
  await template(page).selectOption('Blank')
  // Another save is sent and stored meanwhile, but not the second choice.
  await page
    .getByRole('group', { name: 'Phone' })
    .getByRole('button', { name: 'Required' })
    .click()
  await expect(page.getByText('Phone is now required')).toBeVisible()
  expect(held).toHaveLength(1)
  held[0]!('continue')
  await expect.poll(() => held.length).toBe(2)
  // Sooner than a message goes away by itself.
  await expect(templateSaved(page)).toHaveCount(0, { timeout: 1000 })
  await expect(chosenTemplate(page)).toHaveText('Blank')
  held[1]!('continue')
  await expect(templateSaved(page)).toHaveCount(1)
  await page.reload()
  await expect(chosenTemplate(page)).toHaveText('Blank')

  // Nothing is chosen after coming back, so the save reports itself.
  await expect(template(page)).toBeEnabled()
  held.length = 0
  await template(page).selectOption('Application received')
  await expect.poll(() => held.length).toBe(1)
  await leaveAndComeBack()
  await expect(templateSaved(page)).toHaveCount(0)
  held[0]!('continue')
  await expect(templateSaved(page)).toHaveCount(1)
  await expect(chosenTemplate(page)).toHaveText('Application received')

  // A choice for another job does not wait.
  held.length = 0
  await template(page).selectOption('Welcome aboard')
  await expect.poll(() => held.length).toBe(1)
  await openForm(page, 'Cook')
  await template(page).selectOption('Blank')
  await expect.poll(() => held.length).toBe(2)
})

test('a confirmation email that waits long to be saved says so, until none waits', async ({
  page,
}) => {
  await createSailor(page, 'Patient Welcome')
  await createDraft(page, 'Cook', 'Cook')
  await page.clock.install()
  await openForm(page, 'Sailor')
  const line = notSavedYet(page)
  const saved = templateSaved(page)
  const checked = chosenTemplate(page)

  // Answered at once, it never shows, also not once the time is over.
  await template(page).selectOption('Blank')
  await expect(saved).toHaveCount(1)
  await page.clock.fastForward(15_000)
  await expect(saved).toHaveCount(0)
  await expect(line).toHaveCount(0)

  const held = await holdTemplateSaves(page)
  await template(page).selectOption('Application received')
  await expect.poll(() => held.length).toBe(1)
  await page.clock.fastForward(5000)
  await expect(line).toHaveCount(0)
  // A newer choice does not start the time again.
  await template(page).selectOption('Blank')
  await page.clock.fastForward(5000)
  await expect(line).toBeVisible()
  await expect(line).toHaveRole('status')
  await expect(saved).toHaveCount(0)
  await expect(template(page)).toBeEnabled()
  await expect(template(page)).not.toHaveAttribute('aria-invalid')
  await expectNoSidewaysScroll(page)
  await page.setViewportSize({ width: 1280, height: 720 })

  // Nor does it hide the line.
  await template(page).selectOption('Welcome aboard')
  await expect(line).toBeVisible()
  expect(held).toHaveLength(1)
  held[0]!('continue')
  await expect.poll(() => held.length).toBe(2)
  held[1]!('continue')
  await expect.poll(() => held.length).toBe(3)
  await expect(line).toBeVisible()
  await expect(saved).toHaveCount(0)
  held[2]!('continue')
  await expect(saved).toHaveCount(1)
  await expect(line).toHaveCount(0)
  await page.reload()
  await expect(checked).toHaveText('Welcome aboard')
  await expect(template(page)).toBeEnabled()

  // It goes with the error too.
  held.length = 0
  await template(page).selectOption('Blank')
  await expect.poll(() => held.length).toBe(1)
  await page.clock.fastForward(10_000)
  await expect(line).toBeVisible()
  held[0]!('abort')
  await expect(failure(page)).toContainText('HirePug could not be reached.')
  await expect(line).toHaveCount(0)
  await expect(checked).toHaveText('Welcome aboard')

  // The time goes on when the tab is left, for this job alone.
  held.length = 0
  await template(page).selectOption('Blank')
  await expect.poll(() => held.length).toBe(1)
  await page.getByRole('link', { name: 'Stages', exact: true }).click()
  await expect(template(page)).toHaveCount(0)
  await page.clock.fastForward(5000)
  await page.getByRole('link', { name: 'Application form' }).click()
  await expect(template(page)).toBeEnabled()
  await expect(line).toHaveCount(0)
  await page.clock.fastForward(5000)
  await expect(line).toBeVisible()
  await openForm(page, 'Cook')
  await expect(line).toHaveCount(0)
  await openForm(page, 'Sailor')
  await expect(line).toBeVisible()
  held[0]!('continue')
  await expect(saved).toHaveCount(1)
  await expect(line).toHaveCount(0)
  await expect(checked).toHaveText('Blank')
})

test("a teammate's new template shows as the choice for the job", async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Fresh Welcome')
  await page.goto('/settings/templates')
  await createDraft(page, 'Sailor', 'Sail')
  await page.getByRole('link', { name: 'Application form' }).click()
  await expect(template(page)).toBeEnabled()
  const choose = (name: string) =>
    queryDatabase(
      'open',
      `with added as (
         insert into email_template (organization_id, kind, name, subject, body)
         select id, 'custom', $2, 'Ahoy', 'Ahoy' from organization where name = $1
         returning id, organization_id
       )
       update job set confirmation_template_id = added.id from added
       where job.organization_id = added.organization_id and title = 'Sailor'`,
      ['Fresh Welcome', name],
    )
  const checked = template(page).locator('option:checked')
  const phone = page.getByRole('group', { name: 'Phone' })
  await choose('Welcome aboard')
  await phone.getByRole('button', { name: 'Required' }).click()
  await expect(page.getByText('Phone is now required')).toBeVisible()
  await expect(checked).toHaveText('Welcome aboard')
  await template(page).selectOption('Blank')
  await expect(page.getByText('Confirmation email saved')).toBeVisible()
  await expect(checked).toHaveText('Blank')

  // While the newer list cannot be loaded, the field says so.
  await page.route('**/_serverFn/**', async (route) => {
    const answer = await route.fetch()
    const text = await answer.text()
    return text.includes('Second welcome')
      ? route.abort()
      : route.fulfill({ response: answer, body: text })
  })
  await choose('Second welcome')
  await phone.getByRole('button', { name: 'Optional' }).click()
  await expect(
    page.getByText('The templates could not be loaded.'),
  ).toBeVisible({ timeout: 15_000 })
})
