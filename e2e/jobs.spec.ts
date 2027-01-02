import type { Locator, Page } from '@playwright/test'
import {
  addTeammate,
  chooseDepartment,
  closeJob,
  createBoard,
  createDraft,
  departmentField,
  expect,
  holdSending,
  newVisitor,
  publishDraft,
  publishJob,
  queryDatabase,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const tab = (page: Page, name: string) =>
  page
    .getByRole('navigation', { name: 'Job sections' })
    .getByRole('link', { name })

async function publicUrl(page: Page) {
  return (await page
    .getByRole('link', { name: /^(View|Preview) job post$/ })
    .getAttribute('href'))!
}

test('a job is created with a stage and questions, published, closed and duplicated', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Job Makers')
  const visitor = await newVisitor(browser, baseURL)
  const visit = async () =>
    (await visitor.goto(await publicUrl(page)))?.status()

  await page.goto('/dashboard/jobs')
  await page.getByRole('link', { name: 'New job' }).click()
  // Nothing to save until something changes.
  await expect(page.getByRole('button', { name: 'Save draft' })).toBeDisabled()
  await chooseDepartment(page, 'Engineering')
  await page.getByRole('button', { name: 'Save draft' }).click()
  await expect(page.getByText('Enter a job title.')).toBeVisible()
  await expect(page.getByText('Add a job title before you save.')).toBeVisible()
  await page.getByLabel('Job title').fill('Platform Engineer')
  await page.getByRole('button', { name: 'Remote' }).click()
  const description = page.getByRole('textbox', { name: 'Description' })
  await description.click()
  await page.getByRole('button', { name: 'Heading', exact: true }).click()
  await page.keyboard.type('What you will do')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Bulleted list' }).click()
  await page.keyboard.type('Keep things running')
  await page.getByLabel('From').fill('90000')
  await page.getByLabel('To', { exact: true }).fill('120000')
  await page.getByRole('button', { name: 'Save draft' }).click()
  await expect(
    page.getByRole('heading', { name: 'Platform Engineer' }),
  ).toBeVisible()

  await tab(page, 'Stages').click()
  await page.getByRole('button', { name: 'Add stage' }).click()
  await page.getByLabel('Name of the new stage').fill('Test task')
  await page.getByRole('button', { name: 'Add stage' }).click()
  await expect(page.getByText('Test task added.')).toBeVisible()
  await page.getByRole('button', { name: 'Move Test task up' }).click()
  await expect(page.getByText('Test task moved up.')).toBeVisible()
  const stages = page.getByRole('main').getByRole('listitem')
  await expect(stages).toContainText([
    'Applied',
    'Screening',
    'Interview',
    'Test task',
    'Offer',
    'Hired',
  ])
  await expect(
    page.getByRole('button', { name: /^Delete (Applied|Hired)$/ }),
  ).toHaveCount(0)
  // An empty stage goes at once.
  await page.getByRole('button', { name: 'Delete Screening' }).click()
  await expect(page.getByText('Screening deleted.')).toBeVisible()
  await expect(stages).toHaveCount(5)

  await tab(page, 'Application form').click()
  const addQuestion = page.getByRole('button', { name: 'Add question' })
  await addQuestion.click()
  await page.getByLabel('Question', { exact: true }).fill('When can you start?')
  await page
    .getByRole('group', { name: 'Is an answer needed?' })
    .getByRole('button', { name: 'Required' })
    .click()
  await addQuestion.click()
  await expect(page.getByText('Question added.')).toBeVisible()
  await expect(
    page.getByRole('listitem').filter({ hasText: 'When can you start?' }),
  ).toContainText('Required')
  await addQuestion.click()
  await page.getByLabel('Question', { exact: true }).fill('Favourite database?')
  await page.getByLabel('Answer type').selectOption('Pick one')
  await page.getByLabel('Options').fill('Postgres')
  await addQuestion.click()
  await expect(page.getByText('Enter at least two options.')).toBeVisible()
  await page.getByLabel('Options').fill('Postgres\nAnother one')
  await addQuestion.click()
  await expect(page.getByText('Question added.')).toBeVisible()
  await page
    .getByRole('button', { name: 'Move up: Favourite database?' })
    .click()
  const questions = page.getByRole('main').getByRole('listitem')
  await expect(questions).toContainText([
    'Favourite database?',
    'When can you start?',
  ])
  const phone = page
    .getByRole('group', { name: 'Phone' })
    .getByRole('button', { name: 'Required' })
  await phone.click()
  await expect(page.getByText('Phone is now required')).toBeVisible()
  await page.reload()
  await expect(phone).toHaveAttribute('aria-pressed', 'true')

  // Only the team can see a draft.
  expect(await visit()).toBe(404)
  await page.goto(await publicUrl(page))
  await expect(page.getByText(/This job is a draft/)).toBeVisible()
  await page.goBack()

  await publishDraft(page)
  const address = `${baseURL}/jobs/job-makers/platform-engineer`
  expect(await publicUrl(page)).toBe(address)
  expect(await visit()).toBe(200)
  await expect(
    visitor.getByRole('heading', { name: 'What you will do' }),
  ).toBeVisible()
  await expect(visitor.getByRole('listitem')).toHaveText('Keep things running')
  await expect(visitor.getByLabel('Favourite database?')).toBeVisible()
  await expect(
    visitor.getByText(/Engineering, .*remote, full-time/),
  ).toBeVisible()
  await expect(visitor.getByText('$90,000 – $120,000 per year')).toBeVisible()
  await expect(visitor.getByText(/Preview/)).toHaveCount(0)

  await closeJob(page)
  await expect(page.getByText('Job closed')).toBeVisible()
  expect(await visit()).toBe(404)
  expect((await visitor.goto(address))?.status()).toBe(404)

  await page.getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Duplicate job' }).click()
  await expect(
    page.getByRole('heading', { name: 'Platform Engineer (copy)' }),
  ).toBeVisible()
  await expect(page.getByLabel('Job title')).toHaveValue(
    'Platform Engineer (copy)',
  )
  await expect(page.getByRole('button', { name: 'Publish' })).toBeVisible()
  await tab(page, 'Stages').click()
  await expect(stages).toHaveCount(5)
  await tab(page, 'Application form').click()
  await expect(questions).toHaveCount(2)
})

test('scripts in a description sent straight to the server are stripped', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Script Haters')
  await page.route('**/_serverFn/**', (route) =>
    route.continue({
      postData: route
        .request()
        .postData()
        ?.replace(
          'MARKER',
          '<script>window.hacked=1</script><img src=x onerror=window.hacked=1>safe',
        ),
    }),
  )
  await createDraft(page, 'Trap', 'MARKER')
  await page.goto(await publicUrl(page))
  const body = page.locator('.rich-text')
  await expect(body).toHaveText('safe')
  expect(await body.innerHTML()).toBe('<p>safe</p>')
  expect(await page.evaluate(() => 'hacked' in window)).toBe(false)
})

test('unsaved changes block publishing and leaving', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Careful People')
  await createDraft(page, 'Writer', 'First version')
  const publish = page.getByRole('button', { name: 'Publish' })
  await expect(publish).toBeEnabled()

  const description = page.getByRole('textbox', { name: 'Description' })
  await description.fill('Second version')
  await expect(publish).toBeDisabled()
  page.once('dialog', (dialog) => dialog.dismiss())
  await tab(page, 'Stages').click()
  await expect(description).toHaveText('Second version')

  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Changes saved')).toBeVisible()
  await expect(publish).toBeEnabled()
  await page.reload()
  await expect(description).toHaveText('Second version')
})

test("a teammate's edit is shown, and never overwritten", async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Owner', 'Two Editors')
  const mate = await addTeammate(page, browser, 'Mate')

  const description = (who: Page) =>
    who.getByRole('textbox', { name: 'Description' })
  // Right after the editor appears, "select all" can miss and the new text
  // lands in front of the old. Type again until only the new text is there.
  const write = (who: Page, text: string) =>
    expect(async () => {
      await description(who).fill(text)
      await expect(description(who)).toHaveText(text, { timeout: 1000 })
    }).toPass()
  const press = (who: Page) =>
    who.getByRole('button', { name: 'Save changes' }).click()
  // The buttons already change when saving starts, and the message of an
  // earlier save can still be there. This note goes away with the next edit.
  const save = async (who: Page) => {
    await press(who)
    await expect(who.getByText(/^Saved\./)).toBeVisible()
  }

  await createDraft(page, 'Shared job', 'First')
  await shareJobs('Two Editors')
  const address = page.url()
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Jobs' })
    .click()
  await page.getByRole('link', { name: 'Draft' }).click()
  await mate.goto(address)
  await write(mate, 'Second')
  await save(mate)

  // The owner has this job in memory, but must see the new text.
  await page.getByRole('link', { name: 'Shared job' }).click()
  await expect(description(page)).toHaveText('Second')

  // Now both have it open.
  await write(mate, 'Third')
  await save(mate)
  await chooseDepartment(page, 'Sales')
  await press(page)
  await expect(page.getByText(/Someone else changed this job/)).toBeVisible()
  await page.reload()
  await expect(description(page)).toHaveText('Third')

  // Saving twice, with a status change in between, is not a conflict.
  await chooseDepartment(page, 'Sales')
  await save(page)
  await publishDraft(page)
  await chooseDepartment(page, 'Marketing')
  await save(page)
  await page.reload()
  await expect(departmentField(page)).toHaveValue('Marketing')
})

test('a new title is also the name of the browser tab', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Tab Names')
  await createDraft(page, 'Waiter', 'Serve')
  // Also after a reload, when the server made the page.
  await page.reload()
  await expect(page).toHaveTitle('Waiter · HirePug')
  await page.getByLabel('Job title').fill('Chef')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Changes saved')).toBeVisible()
  expect(await page.title()).toBe('Chef · HirePug')
  for (const name of ['Stages', 'Applicants', 'Details']) {
    await tab(page, name).click()
    await expect(page).toHaveURL(new RegExp(`/${name.toLowerCase()}$`))
    await expect(page).toHaveTitle('Chef · HirePug')
  }
  await page.getByRole('link', { name: 'All jobs' }).click()
  await expect(page).toHaveTitle('Jobs · HirePug')
})

test('a double click on Duplicate makes one copy', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Quick Fingers')
  await createDraft(page, 'Original', 'Text')
  await page.getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Duplicate job' }).dblclick()
  await expect(
    page.getByRole('heading', { name: 'Original (copy)' }),
  ).toBeVisible()
  await expect(page.getByText('Copied to a new draft')).toBeVisible()
  await page.goto('/dashboard/jobs?status=draft')
  await expect(page.getByRole('main').getByRole('row')).toHaveCount(3)
})

test('duplicating asks first when something is not saved', async ({ page }) => {
  const company = 'Careful Copies'
  await signUpWithCompany(page, 'Owner', company)
  await createDraft(page, 'Original', 'Text')
  const jobs = () =>
    queryDatabase<{ title: string }>(
      'open',
      `select title from job join organization on organization.id = organization_id
       where organization.name = $1 order by job.created_at`,
      [company],
    )
  const asked: string[] = []
  let leave = false
  page.on('dialog', (dialog) => {
    asked.push(dialog.message())
    return leave ? dialog.accept() : dialog.dismiss()
  })
  const question = 'You have unsaved changes. Leave without saving?'
  const copied = page.getByText('Copied to a new draft')
  const trait = page.getByLabel('Trait 1', { exact: true })
  const more = page.getByRole('button', { name: 'More' })
  const type = async () => {
    await tab(page, 'Stages').click()
    await page
      .getByRole('button', { name: 'Scorecard of Interview', exact: true })
      .click()
    await trait.fill('Speed')
  }
  const duplicate = async () => {
    await more.click()
    await page.getByRole('menuitem', { name: 'Duplicate job' }).click()
  }

  await type()
  await duplicate()
  await expect.poll(() => asked).toEqual([question])
  await expect(more).toBeFocused()
  await expect(trait).toHaveValue('Speed')
  expect(await jobs()).toHaveLength(1)

  // The copy cannot be made.
  leave = true
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  )
  await duplicate()
  await expect(page.getByText(/could not be reached/)).toBeVisible()
  expect(asked).toEqual([question, question])
  await expect(trait).toHaveValue('Speed')
  await page.unrouteAll({ behavior: 'wait' })

  await duplicate()
  await expect(
    page.getByRole('heading', { name: 'Original (copy)' }),
  ).toBeVisible()
  await expect(copied).toBeVisible()
  expect(asked).toEqual([question, question, question])
  expect(await jobs()).toHaveLength(2)

  // Somebody who has gone on meanwhile is not moved.
  await expect(copied).toHaveCount(0)
  await type()
  const held = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'POST') await held.promise
    await route.continue()
  })
  await duplicate()
  await page.getByRole('link', { name: 'Candidates', exact: true }).click()
  const candidates = page.getByRole('heading', { name: 'Candidates', level: 1 })
  await expect(candidates).toBeVisible()
  held.resolve()
  await expect(copied).toBeVisible()
  await expect(candidates).toBeVisible()
  expect(await jobs()).toHaveLength(3)
})

/** A draft, and how to copy it with the answer held back. */
async function startCopies(page: Page, company: string) {
  await signUpWithCompany(page, 'Owner', company)
  await createBoard(page, 'Original', {})
  // Ready to be typed in.
  await page.reload({ waitUntil: 'networkidle' })
  const asked: string[] = []
  const answers = { leave: true }
  page.on('dialog', (dialog) => {
    asked.push(dialog.message())
    return answers.leave ? dialog.accept() : dialog.dismiss()
  })
  const title = (name: string) =>
    page.getByRole('heading', { name, exact: true, level: 1 })
  const openCopy = page.getByRole('button', { name: 'Open copy' })
  return {
    asked,
    answers,
    openCopy,
    original: title('Original'),
    copy: title('Original (copy)'),
    trait: page.getByLabel('Trait 1', { exact: true }),
    description: page.getByRole('textbox', { name: 'Description' }),
    openScorecard: async () => {
      await tab(page, 'Stages').click()
      await page
        .getByRole('button', { name: 'Scorecard of Interview', exact: true })
        .click()
    },
    /** Returns what lets the server answer. */
    duplicate: async () => {
      const { release } = await holdSending(page)
      const sent = page.waitForRequest((request) => request.method() === 'POST')
      await page.getByRole('button', { name: 'More' }).click()
      await page.getByRole('menuitem', { name: 'Duplicate job' }).click()
      await sent
      return async () => {
        release()
        await expect(page.getByText('Copied to a new draft')).toBeVisible()
        await page.unrouteAll({ behavior: 'wait' })
      }
    },
    /** Leaves no message for the next one to be taken for. */
    closeMessage: async () => {
      await page.getByRole('button', { name: 'Close message' }).click()
      await expect(openCopy).toHaveCount(0)
    },
  }
}

test('a copy opens also from another tab of the job', async ({ page }) => {
  const { asked, original, copy, openCopy, ...on } = await startCopies(
    page,
    'Opened Copies',
  )
  const expectOpened = async () => {
    await expect(copy).toBeVisible()
    await expect(page).toHaveURL(/\/details$/)
    await expect(openCopy).toHaveCount(0)
  }
  const back = async () => {
    await page.goBack()
    await expect(original).toBeVisible()
    await expect(page.getByText('Copied to a new draft')).toHaveCount(0)
  }
  // What they agreed to drop does not hold it back.
  await on.openScorecard()
  await on.trait.fill('Speed')
  let answer = await on.duplicate()
  await answer()
  await expectOpened()
  expect(asked).toHaveLength(1)

  await back()
  answer = await on.duplicate()
  await tab(page, 'Application form').click()
  await expect(
    page.getByRole('heading', { name: 'Standard fields' }),
  ).toBeVisible()
  await answer()
  await expectOpened()

  // Also after a visit to another page.
  await back()
  answer = await on.duplicate()
  await page.getByRole('link', { name: 'Candidates', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Candidates' })).toBeVisible()
  await page.goBack()
  await expect(original).toBeVisible()
  await answer()
  await expectOpened()
  expect(asked).toHaveLength(1)
})

test('what is typed while a copy is made stays', async ({ page }) => {
  test.slow()
  const { asked, answers, original, copy, openCopy, ...on } = await startCopies(
    page,
    'Kept Words',
  )
  const expectHeld = async () => {
    await expect(openCopy).toBeVisible()
    await expect(original).toBeVisible()
  }
  // After the question about it.
  await on.openScorecard()
  await on.trait.fill('Speed')
  let answer = await on.duplicate()
  await on.trait.fill('Speed and care')
  await answer()
  await expectHeld()
  await expect(on.trait).toHaveValue('Speed and care')
  expect(asked).toHaveLength(1)

  // "Open copy" asks.
  answers.leave = false
  await openCopy.click()
  await expect.poll(() => asked.length).toBe(2)
  await expectHeld()
  await expect(on.trait).toHaveValue('Speed and care')
  await on.closeMessage()

  // The same text again, after a visit to another page.
  answers.leave = true
  answer = await on.duplicate()
  await page.getByRole('link', { name: 'Candidates', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Candidates' })).toBeVisible()
  await page.goBack()
  await on.openScorecard()
  await on.trait.fill('Speed and care')
  asked.length = 0
  await answer()
  await expectHeld()
  await expect(on.trait).toHaveValue('Speed and care')
  expect(asked).toEqual([])
  await on.closeMessage()

  // On another tab, and only in the description.
  answer = await on.duplicate()
  await tab(page, 'Details').click()
  await on.description.fill('Another text')
  asked.length = 0
  await answer()
  await expectHeld()
  await expect(on.description).toHaveText('Another text')
  expect(asked).toEqual([])
  answers.leave = false
  await openCopy.click()
  await expect.poll(() => asked.length).toBe(1)
  await expect(on.description).toHaveText('Another text')
  await on.closeMessage()
  await page.getByRole('button', { name: 'Discard' }).click()

  // In fields that other pages do not ask about.
  answers.leave = true
  await tab(page, 'Stages').click()
  answer = await on.duplicate()
  await page.getByRole('button', { name: 'Add stage' }).click()
  const stage = page.getByLabel('Name of the new stage')
  await stage.fill('Trial day')
  await answer()
  await expectHeld()
  await expect(stage).toHaveValue('Trial day')
  await on.closeMessage()

  await tab(page, 'Application form').click()
  answer = await on.duplicate()
  await page.getByRole('button', { name: 'Add question' }).click()
  const question = page.getByLabel('Question', { exact: true })
  await question.fill('Why us?')
  await answer()
  await expectHeld()
  await expect(question).toHaveValue('Why us?')
  asked.length = 0
  await openCopy.click()
  await expect(copy).toBeVisible()
  await expect(openCopy).toHaveCount(0)
  expect(asked).toHaveLength(1)
})

test('what is typed while the copy opens stays', async ({ page }) => {
  const { original, openCopy, ...on } = await startCopies(page, 'Late Words')
  await tab(page, 'Stages').click()
  const answer = await on.duplicate()
  await page.getByRole('button', { name: 'Add stage' }).click()
  const stage = page.getByLabel('Name of the new stage')
  // Each page that opens loads a job.
  const loading = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'GET') await loading.promise
    await route.fallback()
  })
  const answered = answer()
  await expect(page).not.toHaveURL(/\/stages$/)
  await stage.fill('Trial day')
  loading.resolve()
  await answered
  await expect(openCopy).toBeVisible()
  await expect(page).toHaveURL(/\/stages$/)
  await expect(original).toBeVisible()
  await expect(stage).toHaveValue('Trial day')
})

test('a dialog stays open when a copy is ready', async ({ page }) => {
  const { asked, answers, copy, openCopy, ...on } = await startCopies(
    page,
    'Steady Dialogs',
  )
  await page.setViewportSize({ width: 375, height: 720 })
  await tab(page, 'Applicants').click()
  const answer = await on.duplicate()
  await page.getByRole('button', { name: 'Add candidate' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Add candidate' })
  const name = dialog.getByLabel('Full name')
  await name.fill('Ann One')
  await answer()
  await expect(name).toHaveValue('Ann One')
  // The dialog hides the page from screen readers.
  await expect(page.locator('h1')).toHaveText('Original')
  expect(asked).toEqual([])
  const { scrollWidth, clientWidth } = await page.evaluate(
    () => document.documentElement,
  )
  expect(scrollWidth).toBe(clientWidth)

  // It closes only after the question, and never goes along to the copy.
  answers.leave = false
  await openCopy.click()
  await expect.poll(() => asked.length).toBe(1)
  await expect(name).toHaveValue('Ann One')
  answers.leave = true
  await openCopy.click()
  await expect(copy).toBeVisible()
  await expect(dialog).toHaveCount(0)
  await expect(copy).toBeFocused()
  await page.goBack()
  await expect(page.locator('h1')).toHaveText('Original')
  await expect(dialog).toHaveCount(0)
})

test('the message about a copy that did not open stays, and opens it', async ({
  page,
}) => {
  test.slow()
  const { asked, copy, openCopy, ...on } = await startCopies(
    page,
    'Far Away Copies',
  )
  const answer = await on.duplicate()
  await page.getByRole('link', { name: 'Candidates', exact: true }).click()
  const candidates = page.getByRole('heading', { name: 'Candidates', level: 1 })
  await expect(candidates).toBeVisible()
  await answer()
  // Longer than other messages.
  await page.waitForTimeout(10_000)
  await expect(openCopy).toBeVisible()
  await expect(candidates).toBeVisible()
  await openCopy.click()
  await expect(copy).toBeVisible()
  await expect(page).toHaveURL(/\/details$/)
  await expect(openCopy).toHaveCount(0)
  expect(asked).toEqual([])
})

test('the jobs list filters by status and title', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Many Jobs')
  await createDraft(page, 'Designer', 'Draw')
  await createDraft(page, 'Developer', 'Code')
  await publishDraft(page)

  await page.goto('/dashboard/jobs')
  await expect(
    page.getByRole('main').getByRole('link', { name: 'Developer' }),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: 'Designer' })).toHaveCount(0)
  await page.getByRole('link', { name: 'Draft' }).click()
  await expect(page.getByRole('link', { name: 'Designer' })).toBeVisible()
  await expect(
    page
      .getByRole('navigation', { name: 'Job status' })
      .locator('[aria-current]'),
  ).toHaveText(['Draft'])
  await page.getByLabel('Search title or location').fill('dev')
  await expect(page.getByText('No draft jobs match')).toBeVisible()
  await page.getByRole('link', { name: 'Open (1)', exact: true }).click()
  await expect(
    page.getByRole('main').getByRole('link', { name: 'Developer' }),
  ).toBeVisible()

  // The menu clears the search, and it stays cleared.
  const search = page.getByLabel('Search title or location')
  await expect(search).toHaveValue('dev')
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Jobs' })
    .click()
  await expect(search).toHaveValue('')
  await page.waitForTimeout(500)
  await expect(page).toHaveURL('/dashboard/jobs')
  await page.goBack()
  await expect(search).toHaveValue('dev')
})

test('another company cannot open a job or preview its draft', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Secret Plans')
  await createDraft(page, 'Secret role', 'Hidden')
  const other = await newVisitor(browser, baseURL)
  await signUpWithCompany(other, 'Spy', 'Nosy Neighbours')

  for (const path of [page.url(), await publicUrl(page)]) {
    expect((await other.goto(path))?.status()).toBe(404)
    await expect(other.getByText('Secret role')).toHaveCount(0)
  }
  expect((await page.goto('/dashboard/jobs/not-an-id'))?.status()).toBe(404)
})

test('a title of one long word leaves the other columns their place', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Wordy Titles')
  for (const title of ['Senior Product Designer', 'Sales Representative']) {
    await publishJob(page, title)
  }
  const table = page.getByRole('main').getByRole('table')
  const measure = async () => {
    const widths = []
    for (const width of [1466, 1280, 375]) {
      await page.setViewportSize({ width, height: 720 })
      widths.push(await table.evaluate((element) => element.clientWidth))
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
      ).toBeLessThanOrEqual(0)
    }
    return widths
  }
  await page.goto('/dashboard/jobs')
  await expect(table.getByRole('row')).toHaveCount(3)
  const before = await measure()

  const long = 'Donaudampfschiff'.repeat(8).slice(0, 120)
  await page.setViewportSize({ width: 1280, height: 720 })
  await publishJob(page, long)
  await page.goto('/dashboard/jobs')
  await expect(table.getByRole('row')).toHaveCount(4)
  expect(await measure()).toEqual(before)

  // Every word of the other titles is on one line.
  const lines = await table
    .getByRole('link', { name: /^Sen|^Sal/ })
    .evaluateAll((links) =>
      links.flatMap((link) => {
        const text = link.firstChild!
        return [...text.textContent!.matchAll(/\S+/g)].map((word) => {
          const range = document.createRange()
          range.setStart(text, word.index)
          range.setEnd(text, word.index + word[0].length)
          return range.getClientRects().length
        })
      }),
    )
  expect(lines).toEqual([1, 1, 1, 1, 1])

  // The whole title is inside its own cell.
  const link = table.getByRole('link', { name: long, exact: true })
  const cell = (await table
    .getByRole('rowheader')
    .filter({ hasText: long })
    .boundingBox())!
  const box = (await link.boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(cell.x + cell.width)
  expect(box.y + box.height).toBeLessThanOrEqual(cell.y + cell.height)
  expect(
    await link.evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBe(0)
  await link.click()
  await expect(page.getByRole('heading', { name: long })).toBeVisible()
})

/** Nothing scrolls sideways, and every "Review" is whole. */
async function expectJobsFit(page: Page, reviews: number) {
  const main = page.getByRole('main')
  const box = main.locator('[data-slot=table-container]')
  await expectNoSidewaysScroll(page)
  expect(
    await box.evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBe(0)
  const { x, width } = (await box.boundingBox())!
  const buttons = main.getByRole('link', { name: /^Review/ })
  await expect(buttons).toHaveCount(reviews)
  for (const button of await buttons.all()) {
    const at = (await button.boundingBox())!
    expect(at.x + at.width).toBeLessThanOrEqual(x + width + 0.5)
  }
}

test('the jobs fit beside the sidebar, with the whole Review button', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Whole Buttons')
  const usual = 'Customer Support Specialist'
  await createBoard(page, usual, {
    Applied: Array.from({ length: 19 }, (_, index) => `Usual Applied ${index}`),
    Interview: ['Una Usual'],
  })
  await publishDraft(page)
  const long = 'Donaudampfschiff'.repeat(8).slice(0, 120)
  const people = (stage: string) =>
    Array.from({ length: 208 }, (_, index) => `${stage} ${index}`)
  const board = await createBoard(page, long, {
    Applied: people('Applied'),
    Interview: people('Interview'),
    Offer: people('Offer'),
  })
  await publishDraft(page)
  await queryDatabase(
    'open',
    `with place as (
       insert into location (organization_id, name, position)
       select id, $2, 99 from organization where name = $1
       returning id, organization_id)
     update job set location_id = place.id from place
     where job.organization_id = place.organization_id and title = $3`,
    ['Whole Buttons', 'Llanfair'.repeat(15), long],
  )

  const table = page.getByRole('main').getByRole('table')
  const row = table.getByRole('row').filter({ hasText: long })
  const heading = (name: string) =>
    table.getByRole('columnheader', { name: new RegExp(`^${name}`) })
  // The dots are only for the eye: they are beside the number, in one picture.
  const dots = table.getByRole('img').locator('> :last-child > *')
  await page.goto('/dashboard/jobs')
  await expect(table.getByRole('row')).toHaveCount(3)
  await expect(row).toContainText('Llanfair'.repeat(15))

  for (const width of [640, 767, 768, 900, 1024, 1100, 1279, 1280, 1466]) {
    await test.step(`${width}px`, async () => {
      await page.setViewportSize({ width, height: 720 })
      await expectJobsFit(page, 2)
      for (const name of ['Job', 'Applied', 'In progress', 'Offer']) {
        await expect(heading(name)).toBeVisible()
      }
      // The heading and the cells go together.
      const everyone = width !== 768
      await expect(heading('Everyone')).toBeVisible({ visible: everyone })
      await expect(row.getByText('624', { exact: true })).toBeVisible({
        visible: everyone,
      })
      // All of them, or none.
      const shown = await dots.evaluateAll((all) =>
        all.map((element) => element.getClientRects().length > 0),
      )
      expect(shown.length).toBeGreaterThan(0)
      expect(new Set(shown).size).toBe(1)
      if (width >= 1280) expect(shown[0]).toBe(true)
      if (width <= 1100) expect(shown[0]).toBe(false)

      // Each number and its dots end before the next column.
      for (const label of [
        '208 applied',
        '208 in progress',
        '208 with an offer',
      ]) {
        const count = row.getByRole('img', { name: label, exact: true })
        await expect(count).toBeInViewport()
        expect(
          await count.evaluate((element) => {
            const cell = element.closest('td')!.getBoundingClientRect()
            return [...element.querySelectorAll('span')].every(
              (part) => part.getBoundingClientRect().right <= cell.right,
            )
          }),
        ).toBe(true)
      }
      await expect(row.getByRole('cell')).toHaveCount(everyone ? 5 : 4)

      const job = (await heading('Job').boundingBox())!
      expect(job.width).toBeGreaterThanOrEqual(100)
      expect(
        await table
          .getByRole('link', { name: usual, exact: true })
          .evaluate((link, word) => {
            const text = link.firstChild!
            const range = document.createRange()
            range.setStart(text, text.textContent!.indexOf(word))
            range.setEnd(text, text.textContent!.length)
            return range.getClientRects().length
          }, 'Specialist'),
      ).toBe(1)
    })
  }

  for (const width of [768, 1280]) {
    await page.setViewportSize({ width, height: 720 })
    for (const name of ['Job', 'In progress', 'Offer', 'Everyone', 'Applied']) {
      if (name === 'Everyone' && width === 768) continue
      await heading(name).getByRole('button').click()
      await expect(heading(name)).toHaveAttribute(
        'aria-sort',
        name === 'Job' ? 'ascending' : 'descending',
      )
      await expect(heading(name)).toContainText(name === 'Job' ? '▲' : '▼')
      await expectJobsFit(page, 2)
    }
    await row.getByRole('link', { name: /^Review 208 new/ }).click()
    await expect(page).toHaveURL(new RegExp(`${board}$`))
    await page.goto('/dashboard/jobs')
    await expect(table.getByRole('row')).toHaveCount(3)
  }

  // A column that goes keeps its order.
  await heading('Everyone').getByRole('button').click()
  await heading('Everyone').getByRole('button').click()
  await expect(table.getByRole('rowheader').first()).toContainText(usual)
  await page.setViewportSize({ width: 768, height: 720 })
  await expect(heading('Everyone')).toBeHidden()
  await expect(table.getByRole('rowheader').first()).toContainText(usual)

  // A phone scrolls the whole table inside its box.
  await page.setViewportSize({ width: 375, height: 720 })
  await expectNoSidewaysScroll(page)
  expect((await table.boundingBox())!.width).toBe(980)
  await expect(heading('Everyone')).toBeVisible()
  await expect(dots.first()).toBeVisible()

  // Someone who may not see the numbers of one job.
  const mia = await addTeammate(page, browser, 'Mia Member')
  await shareJobs('Whole Buttons')
  await queryDatabase(
    'open',
    `update job_member set role = 'can_create' from job, "user"
     where job.id = job_id and "user".id = user_id
       and "user".name = 'Mia Member' and job.title = $1`,
    [long],
  )
  await mia.goto('/dashboard/jobs')
  const hidden = mia.getByRole('row').filter({ hasText: long })
  for (const width of [768, 1280]) {
    await mia.setViewportSize({ width, height: 720 })
    await expect(
      hidden.getByRole('cell', { name: 'Not shown for your role' }),
    ).toHaveCount(width === 768 ? 3 : 4)
    await expect(hidden.getByText('–').first()).toBeVisible()
    await expectJobsFit(mia, 1)
  }
})

/** One hour each and ten minutes apart, so that they all overlap. */
const planInterviews = (
  organization: string,
  names: string[],
  from = '2 days',
  where = 'https://meet.example.com/1',
) =>
  queryDatabase(
    'open',
    `with planned as (
       insert into interview (organization_id, application_id, starts_at,
         duration_minutes, time_zone, location_type, location_or_link, created_by)
       select application.organization_id, application.id,
         now() + $3::interval + interval '10 minutes'
           * array_position(string_to_array($2, ','), candidate.full_name),
         60, 'UTC', case when $4 like 'https://%' then 'video' else 'address' end,
         $4, member.user_id
       from application
       join candidate on candidate.id = candidate_id
       join member on member.organization_id = application.organization_id
       join organization on organization.id = application.organization_id
       where organization.name = $1
         and full_name = any(string_to_array($2, ','))
       returning id, organization_id, created_by)
     insert into interview_interviewer (organization_id, interview_id, user_id)
     select organization_id, id, created_by from planned`,
    [organization, names.join(','), from, where],
  )

const expectNoSidewaysScroll = async (page: Page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBeLessThanOrEqual(0)

/** All of the text is inside its own box, and the box is inside the card and
 * clear of the rest. */
async function expectClear(card: Locator, text: Locator, others?: Locator) {
  expect(
    await text.evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBe(0)
  const box = (await text.boundingBox())!
  const edge = await card.evaluate(
    (element) =>
      element.getBoundingClientRect().right -
      parseFloat(getComputedStyle(element).paddingRight),
  )
  expect(box.x + box.width).toBeLessThanOrEqual(edge + 0.5)
  for (const other of (await others?.all()) ?? []) {
    const place = (await other.boundingBox())!
    expect(box.x + box.width <= place.x || box.y + box.height <= place.y).toBe(
      true,
    )
  }
}

test('a title of one long word stays in its place on Home', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Long Days')
  const long = 'Donaudampfschiff'.repeat(8).slice(0, 120)
  await createBoard(page, long, {
    Applied: ['Ann Early', 'Ben Early'],
    Interview: ['Cleo Next', 'Dan Later'],
  })
  await publishDraft(page)
  await planInterviews('Long Days', ['Cleo Next', 'Dan Later'])

  const main = page.getByRole('main')
  const next = main.getByRole('region', { name: 'Next interview' })
  const waiting = main.getByRole('region', { name: 'Applicants to review' })
  const row = main.getByRole('listitem').filter({ hasText: 'Overlaps with' })
  const expectInPlace = async (sentence: string) => {
    await page.goto('/dashboard')
    await expect(row).toHaveCount(2)
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 720 })
      await expectNoSidewaysScroll(page)
      for (const [card, text, others] of [
        [
          row.first(),
          row.first().getByText(long, { exact: true }),
          row.first().getByText('Overlaps with Dan Later'),
        ],
        [
          row.last(),
          row.last().getByText(long, { exact: true }),
          row.last().getByText('Overlaps with Cleo Next'),
        ],
        [
          next,
          next.getByText(`${long} interview, 60 minutes on a video call`),
          next.getByRole('link'),
        ],
        [
          waiting,
          waiting.getByText(sentence, { exact: true }),
          waiting.getByRole('link'),
        ],
      ] as const) {
        await expectClear(card, text, others)
      }
    }
    await page.setViewportSize({ width: 1280, height: 720 })
  }
  await expectInPlace(`For ${long}.`)

  await createBoard(page, 'Baker', { Applied: ['Eve Early'] })
  await publishDraft(page)
  await expectInPlace(`Across 2 jobs. ${long} has the most, with 2.`)
})

for (const { letters, from, heading } of [
  { letters: 38, from: '2 days', heading: /^Next up is \w+, on / },
  { letters: 120, from: '0 days', heading: /^\w+ starts in \d+ minutes$/ },
]) {
  test(`a name and a place of ${letters} letters stay in their place on Home`, async ({
    page,
  }) => {
    const organization = `Endless Words ${letters}`
    await signUpWithCompany(page, 'Owner', organization)
    const long = 'Donaudampfschiff'.repeat(8).slice(0, letters)
    const place = long.toUpperCase()
    const names = [long, 'Christopher Wellington', 'Maximiliane Oberhauser']
    await createBoard(page, 'Baker', { Interview: names })
    await planInterviews(organization, names, from, place)

    await page.goto('/dashboard')
    const main = page.getByRole('main')
    const next = main.getByRole('region', { name: 'Next interview' })
    const rows = main.getByRole('listitem').filter({ hasText: 'Overlaps with' })
    await expect(rows).toHaveCount(3)
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 720 })
      await expectNoSidewaysScroll(page)
      for (const text of [
        next.getByRole('heading', { name: heading }),
        next.getByText(`Baker interview, 60 minutes at ${place}`),
      ]) {
        await expectClear(next, text, next.getByRole('link'))
      }
      expect(
        await next.locator('[data-slot=candidate-avatar]').boundingBox(),
      ).toMatchObject({ width: 60, height: 60 })

      for (const [index, name] of names.entries()) {
        const row = rows.nth(index)
        const others = names.filter((other) => other !== name).join(', ')
        const overlap = row.getByText(`Overlaps with ${others}`)
        const where = row.getByText(place, { exact: true })
        const change = row.getByRole('link', { name: 'Change the time' })
        await expectClear(row, row.getByRole('link', { name }), overlap)
        await expectClear(row, overlap, where.or(change))
        await expectClear(row, where)
        // The first one keeps its time.
        if (index > 0) {
          await expectClear(row, change, where)
          expect((await change.boundingBox())!.height).toBeGreaterThanOrEqual(
            44,
          )
        }
        expect((await overlap.boundingBox())!.width).toBeLessThanOrEqual(230)
        for (const [text, size] of [
          [overlap, 16],
          [where, 18],
        ] as const) {
          expect(await text.locator('svg').boundingBox()).toMatchObject({
            width: size,
            height: size,
          })
        }
      }
      // The first row names two people whose words all fit on a line.
      expect(
        await rows
          .first()
          .getByText('Overlaps with')
          .evaluate((element) =>
            [...element.childNodes].flatMap((node) =>
              [...(node.textContent ?? '').matchAll(/\S+/g)]
                .filter(({ 0: word, index }) => {
                  if (node.nodeType !== Node.TEXT_NODE) return false
                  const range = document.createRange()
                  range.setStart(node, index)
                  range.setEnd(node, index + word.length)
                  return range.getClientRects().length > 1
                })
                .map(([word]) => word),
            ),
          ),
      ).toEqual([])
    }
    await rows.last().getByRole('link', { name: 'Change the time' }).click()
    await expect(page).toHaveURL(/\/dashboard\/applications\/.*#interviews$/)
  })
}

test('spaces typed in a description stay where they were typed', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Two Spaces')
  await createDraft(page, 'Baker', 'Bread')
  const editor = page.getByRole('textbox', { name: 'Description' })
  await editor.click()
  await page.keyboard.press('ControlOrMeta+A')
  // Several lines, so that some spaces are at the end of one.
  const text = `${'We bake  bread before sunrise. '.repeat(12)} Then`
  await page.keyboard.type(text)
  await page.keyboard.type('  ')
  await page.keyboard.type('we rest.')
  const typed = `${text}  we rest.`
  const content = () => editor.evaluate((element) => element.textContent)
  expect(await content()).toBe(typed)

  // At the end of the first line, where the text wraps.
  const end = await editor.evaluate((element) => {
    const node = element.querySelector('p')!.firstChild!
    const range = document.createRange()
    const top = (at: number) => {
      range.setStart(node, at)
      range.setEnd(node, at + 1)
      return range.getBoundingClientRect().top
    }
    let at = 0
    while (node.textContent![at + 1] === ' ' || top(at + 1) === top(0)) at++
    while (node.textContent![at] === ' ') at--
    getSelection()!.collapse(node, at + 1)
    return at + 1
  })
  await page.keyboard.type(' ')
  await page.keyboard.type(' x')
  const changed = `${typed.slice(0, end)}  x${typed.slice(end)}`
  expect(await content()).toBe(changed)

  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Changes saved')).toBeVisible()
  const [job] = await queryDatabase<{ description: string }>(
    'open',
    `select description from job join organization
       on organization.id = organization_id where name = $1`,
    ['Two Spaces'],
  )
  expect(job!.description).toBe(`<p>${changed}</p>`)
  await page.reload()
  await expect(editor).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Save changes' }),
  ).toBeDisabled()
  await expect(page.getByText('You have unsaved changes.')).toHaveCount(0)
})

test('nothing moves for "Save your changes first."', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Still Forms', { sample: true })
  const paths: string[] = []
  await page.goto('/dashboard/jobs')
  await page.getByRole('link', { name: 'Open the sample job' }).click()
  await tab(page, 'Details').click()
  await expect(page).toHaveURL(/details$/)
  paths.push(page.url())
  await createDraft(page, 'Cook', 'Food')
  paths.push(page.url())
  await createDraft(page, 'Baker', 'Bread')
  await publishDraft(page)
  paths.push(page.url())

  const title = page.getByLabel('Job title')
  const sentence = page.getByText('Save your changes first.')
  /** On the page, wherever that is scrolled to. */
  const top = (place: Locator) =>
    place.evaluate(
      (element) => element.getBoundingClientRect().top + window.scrollY,
    )
  const places = async () => [
    await top(title),
    await top(tab(page, 'Details')),
    // The last field: the bar below it has another sentence, of another length.
    await top(page.getByLabel('Time zone')),
  ]
  for (const path of paths) {
    for (const width of [375, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      await page.goto(path, { waitUntil: 'networkidle' })
      const before = await places()
      await title.focus()
      await page.keyboard.type('x')
      await expect(sentence).toBeVisible()
      expect(await places()).toEqual(before)
      await expectNoSidewaysScroll(page)
      const { y, height } = (await sentence.boundingBox())!
      const buttons = (await page
        .getByRole('link', { name: /job post$/ })
        .boundingBox())!
      expect(y).toBeGreaterThanOrEqual(buttons.y + buttons.height)
      const next = page
        .getByRole('region', { name: 'About this sample job' })
        .or(page.getByRole('navigation', { name: 'Job sections' }))
        .first()
      expect(y + height).toBeLessThanOrEqual((await next.boundingBox())!.y)
      await page.keyboard.press('Backspace')
      await expect(sentence).toHaveCount(0)
      expect(await places()).toEqual(before)
    }
  }
})

/** All of the focus ring is inside the box that hides what does not fit. */
async function expectWholeRing(control: Locator) {
  await expect(control).toBeFocused()
  await expect(control).toHaveCSS('outline-style', 'solid')
  const cut = await control.evaluate((element) => {
    const box = element.closest('nav, [data-slot=table-container]')!
    const style = getComputedStyle(element)
    const ring =
      parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset)
    const { left, right, top, bottom } = element.getBoundingClientRect()
    const edge = box.getBoundingClientRect()
    return Math.max(
      edge.left - (left - ring),
      right + ring - edge.right,
      edge.top - (top - ring),
      bottom + ring - edge.bottom,
    )
  })
  // A row scrolls by whole pixels.
  expect(cut).toBeLessThan(1)
}

test('the focus ring of a tab, and of what is in the table, is whole', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Inner Rings')
  await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await publishDraft(page)
  const job = page.url()
  // So that the browser shows the ring.
  const useKeyboard = () => page.keyboard.press('Tab')
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    for (const [path, name, count] of [
      [job, 'Job sections', 5],
      ['/dashboard/jobs', 'Job status', 4],
    ] as const) {
      await page.goto(path, { waitUntil: 'networkidle' })
      const row = page.getByRole('navigation', { name })
      const tabs = row.getByRole('link')
      await expect(tabs).toHaveCount(count)
      // Along the row and back with the keyboard alone: the row has to scroll
      // by itself. The page does not.
      await tabs.first().focus()
      await page.keyboard.press('Shift+Tab')
      const before = await page.evaluate(() => window.scrollY)
      const links = await tabs.all()
      for (const link of links) {
        await page.keyboard.press('Tab')
        await expectWholeRing(link)
      }
      for (const link of links.slice(0, -1).reverse()) {
        await page.keyboard.press('Shift+Tab')
        await expectWholeRing(link)
      }
      expect(await page.evaluate(() => window.scrollY)).toBe(before)
      // A press does not move what is under the finger. On a phone, only the
      // first pixels of the fourth tab show.
      const cut = (await tabs.nth(3).boundingBox())!
      await page.mouse.move(cut.x + 2, cut.y + 10)
      await page.mouse.down()
      await expect(tabs.nth(3)).toBeFocused()
      expect(await row.evaluate((element) => element.scrollLeft)).toBe(0)
      await page.mouse.move(0, 0)
      await page.mouse.up()
    }
  }
  const table = page.getByRole('main').getByRole('table')
  const controls = table.locator('a, button').filter({ visible: true })
  for (const width of [375, 640, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/dashboard/jobs', { waitUntil: 'networkidle' })
    await useKeyboard()
    expect(await controls.count()).toBeGreaterThan(5)
    for (const control of await controls.all()) {
      await control.focus()
      // Room is added in the box, so a phone may have to scroll it to its edge.
      await control.evaluate((element) => {
        element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        const box = element.closest('[data-slot=table-container]')!
        const at = element.getBoundingClientRect()
        const edge = box.getBoundingClientRect()
        if (at.left - 6 < edge.left) box.scrollLeft -= 8
        if (at.right + 6 > edge.right) box.scrollLeft += 8
      })
      await expectWholeRing(control)
    }
    await expectNoSidewaysScroll(page)
    // The table is as wide as what is above it.
    if (width >= 640) {
      const { x, width: wide } = (await table.boundingBox())!
      const above = (await page
        .getByRole('navigation', { name: 'Job status' })
        .locator('..')
        .boundingBox())!
      expect([x, wide]).toEqual([above.x, above.width])
    }
  }
})

test('on a phone, the chosen status is whole in its row', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 500 })
  await signUpWithCompany(page, 'Owner', 'Chosen Ones')
  await createDraft(page, 'Cook', 'Food')
  await page.goto('/dashboard/jobs', { waitUntil: 'networkidle' })
  const row = page.getByRole('navigation', { name: 'Job status' })
  const status = (name: string) => row.getByRole('link', { name })
  const expectWhole = async (name: string) => {
    await expect(row.locator('[aria-current=page]')).toHaveText(name)
    await expect
      .poll(() =>
        status(name).evaluate((link) => {
          const { left, right } = link.getBoundingClientRect()
          const edge = link.closest('nav')!.getBoundingClientRect()
          return Math.max(edge.left - left, right - edge.right)
        }),
      )
      .toBeLessThan(1)
  }
  const scrollY = () => page.evaluate(() => window.scrollY)
  await page.evaluate(() => window.scrollTo(0, 40))
  // Only its first pixels show.
  const cut = (await status('Archived').boundingBox())!
  await page.mouse.click(cut.x + 5, cut.y + 20)
  await expectWhole('Archived')
  await expect(page.getByText('No archived jobs')).toBeVisible()
  expect(await scrollY()).toBe(40)
  await page.reload({ waitUntil: 'networkidle' })
  await expectWhole('Archived')
  await row.evaluate((element) => (element.scrollLeft = 0))
  await status('Draft').click()
  await expectWhole('Draft')
  await page.goBack()
  await expectWhole('Archived')

  await page.goto('/dashboard/jobs?status=closed', { waitUntil: 'networkidle' })
  await expectWhole('Closed')
  await status('Closed').focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expectWhole('Archived')
  await expectWholeRing(status('Archived'))
})

test('on a phone, Tab shows each entry of the main menu with its whole ring', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await signUpWithCompany(page, 'Owner', 'Main Rings')
  await page.reload({ waitUntil: 'networkidle' })
  const entries = page
    .getByRole('navigation', { name: 'Main' })
    .locator('> a, > button')
  const all = await entries.all()
  expect(all.length).toBeGreaterThan(5)
  await all[0]!.focus()
  await page.keyboard.press('Shift+Tab')
  for (const entry of all) {
    await page.keyboard.press('Tab')
    await expectWholeRing(entry)
  }
  for (const entry of all.slice(0, -1).reverse()) {
    await page.keyboard.press('Shift+Tab')
    await expectWholeRing(entry)
  }
})

test('on a phone, the keyboard scrolls a table to a whole stage menu', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 375, height: 800 })
  await signUpWithCompany(page, 'Owner', 'Whole Menus')
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two', 'Cas Three'],
  })
  const long = 'A long talk with everyone in the kitchen'
  await queryDatabase(
    'open',
    `update stage set name = $2 where name = 'Interview' and job_id = $1`,
    [board.split('/')[3]!, long],
  )
  await page.goto(`${board}?view=table`, { waitUntil: 'networkidle' })
  const menu = page.locator('button[id^=stage-]').nth(1)
  const table = page.locator('[data-slot=table-container]')
  const scrolled = () => table.evaluate(({ scrollLeft }) => scrollLeft)
  /** Shows this much of the menu, at the right or the left of the table. */
  const showPart = (at: 'right' | 'left') =>
    menu.evaluate((element, side) => {
      const box = element.closest('[data-slot=table-container]')!
      const { left, right } = element.getBoundingClientRect()
      const edge = box.getBoundingClientRect()
      box.scrollLeft +=
        side === 'right' ? left + 40 - edge.right : right - 40 - edge.left
    }, at)
  const controls = table.locator('a, button, input')
  const at = await controls.evaluateAll((all) =>
    all.findIndex(
      (one) => one === document.querySelectorAll('button[id^=stage-]')[1],
    ),
  )
  for (const [key, from] of [
    ['Tab', at - 1],
    ['Shift+Tab', at + 1],
  ] as const) {
    for (const side of ['right', 'left'] as const) {
      await controls
        .nth(from)
        .evaluate((element) => element.focus({ preventScroll: true }))
      await showPart(side)
      await page.keyboard.press(key)
      await expectWholeRing(menu)
    }
  }

  // With the mouse, nothing scrolls sideways.
  await showPart('right')
  const before = await scrolled()
  const box = (await menu.boundingBox())!
  await page.mouse.click(box.x + 20, box.y + 20)
  await page.getByRole('menuitem', { name: 'Screening' }).click()
  await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled()
  await expect(menu).toBeFocused()
  expect(await scrolled()).toBe(before)

  const { release } = await holdSending(page)
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: long }).press('Enter')
  await expect(menu).toHaveAccessibleName(new RegExp(long))
  await expect(() => expectWholeRing(menu)).toPass({ timeout: 5000 })
  release()
  await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled()
  await expectWholeRing(menu)
})

test('on a phone, the ring of a long description stops at the save bar', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 375, height: 667 })
  await signUpWithCompany(page, 'Owner', 'Tidy Bars')
  await createDraft(page, 'Cook', 'Food')
  const details = page.url()
  for (const path of [details, '/dashboard/jobs/new']) {
    await page.goto(path, { waitUntil: 'networkidle' })
    const text = page.getByRole('textbox', { name: 'Description' })
    await text.fill(
      Array.from({ length: 40 }, (_, n) => `Line ${n}`).join('\n'),
    )
    await text.evaluate((element) => {
      const { top } = element.getBoundingClientRect()
      window.scrollBy({ top: top - 100, behavior: 'instant' })
    })
    const bar = (await page.locator('[data-save-bar]').boundingBox())!
    expect(bar.y + bar.height).toBeCloseTo(667, 0)
    /** What is left and right of the bar, and beside the text above it. */
    const beside = async () => {
      const clips = [0, bar.x + bar.width].flatMap((x) => [
        { x, y: bar.y, width: bar.x, height: bar.height },
        { x, y: bar.y - 100, width: bar.x, height: 90 },
      ])
      const pictures = []
      for (const clip of clips)
        pictures.push((await page.screenshot({ clip })).toString('base64'))
      return pictures
    }
    await expect(text).toBeFocused()
    const [left, leftAbove, right, rightAbove] = await beside()
    await text.evaluate((element) => element.blur())
    const without = await beside()
    expect(left).toBe(without[0])
    expect(right).toBe(without[2])
    // The ring is there.
    expect(leftAbove).not.toBe(without[1])
    expect(rightAbove).not.toBe(without[3])
    page.once('dialog', (question) => question.accept())
  }
})
