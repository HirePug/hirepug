import type { Page } from '@playwright/test'
import {
  addTeammate,
  closeJob,
  createDraft,
  expect,
  newVisitor,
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
  await page.getByLabel('Department').fill('Engineering')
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

  await page.getByRole('button', { name: 'Publish' }).click()
  await expect(page.getByText('Job published')).toBeVisible()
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
  const save = (who: Page) =>
    who.getByRole('button', { name: 'Save changes' }).click()

  await createDraft(page, 'Shared job', 'First')
  const address = page.url()
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Jobs' })
    .click()
  await page.getByRole('link', { name: 'Draft' }).click()
  await mate.goto(address)
  await write(mate, 'Second')
  await save(mate)
  await expect(mate.getByText('Changes saved')).toBeVisible()

  // The owner has this job in memory, but must see the new text.
  await page.getByRole('link', { name: 'Shared job' }).click()
  await expect(description(page)).toHaveText('Second')

  // Now both have it open.
  await write(mate, 'Third')
  await save(mate)
  await expect(mate.getByRole('button', { name: 'Publish' })).toBeEnabled()
  await page.getByLabel('Department').fill('Sales')
  await save(page)
  await expect(page.getByText(/Someone else changed this job/)).toBeVisible()
  await page.reload()
  await expect(description(page)).toHaveText('Third')

  // Saving twice, with a status change in between, is not a conflict.
  await page.getByLabel('Department').fill('Sales')
  await save(page)
  await expect(page.getByText('Changes saved')).toBeVisible()
  await page.getByRole('button', { name: 'Publish' }).click()
  await expect(page.getByText('Job published')).toBeVisible()
  await page.getByLabel('Department').fill('Marketing')
  await save(page)
  await expect(
    page.getByRole('button', { name: 'Save changes' }),
  ).toBeDisabled()
  await page.reload()
  await expect(page.getByLabel('Department')).toHaveValue('Marketing')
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

test('the jobs list filters by status and title', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Many Jobs')
  await createDraft(page, 'Designer', 'Draw')
  await createDraft(page, 'Developer', 'Code')
  await page.getByRole('button', { name: 'Publish' }).click()
  await expect(page.getByText('Job published')).toBeVisible()

  await page.goto('/dashboard/jobs')
  await expect(page.getByRole('link', { name: 'Developer' })).toBeVisible()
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
  await expect(page.getByRole('link', { name: 'Developer' })).toBeVisible()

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
