import {
  addCandidate,
  composer,
  createDraft,
  emailedLink,
  expect,
  fillSignUp,
  newVisitor,
  openTab,
  shareDialog,
  signUpWithCompany,
  test,
  uniqueEmail,
} from './fixtures.ts'

const baseURL = 'http://hirepug.test:3103'
test.use({
  baseURL,
  launchOptions: { args: ['--host-resolver-rules=MAP hirepug.test 127.0.0.1'] },
})

test('inviting someone works without HTTPS', async ({ page, browser }) => {
  await signUpWithCompany(page, 'Owner', 'Office Network')
  const email = uniqueEmail('colleague')
  await page.goto('/settings/team')
  await page.getByLabel('Email').fill(email)
  await page
    .getByRole('button', { name: 'Send invitation', exact: true })
    .click()
  const link = await emailedLink('http', email, 'Join')

  // Browsers do not let a page copy without HTTPS, so it shows the link.
  const prompt = page.waitForEvent('dialog')
  void page.getByRole('button', { name: `Copy link for ${email}` }).click()
  const dialog = await prompt
  expect(dialog.defaultValue()).toBe(link)
  await dialog.dismiss()

  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto(link)
  await visitor.getByRole('link', { name: 'Create an account' }).click()
  await fillSignUp(visitor, 'Colleague')
  await visitor.getByRole('button', { name: 'Accept invitation' }).click()
  await expect(visitor.getByRole('heading', { name: 'Home' })).toBeVisible()
})

test('an email is sent without HTTPS', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Office Letters')
  await createDraft(page, 'Baker', 'Bread')
  await addCandidate(page, 'Rosa Rye')
  await openTab(page, 'Emails')
  await composer(page).getByLabel('Subject').fill('Hello')
  await composer(page).getByRole('textbox', { name: 'Message' }).fill('Hi')
  await composer(page).getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Email queued')).toBeVisible()
})

test('a candidate’s address is shown for copying without HTTPS', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Office Candidates')
  await createDraft(page, 'Baker', 'Bread')
  const email = await addCandidate(page, 'Rosa Rye')
  await page.getByRole('link', { name: /see all applications/ }).click()
  const prompt = page.waitForEvent('dialog')
  const click = page.getByRole('button', { name: 'Copy email address' }).click()
  const dialog = await prompt
  expect(dialog.type()).toBe('prompt')
  expect(dialog.message()).toBe('Copy this email address:')
  expect(dialog.defaultValue()).toBe(email)
  await dialog.dismiss()
  await click
  // Give a wrong message time to appear, but not to disappear again.
  await page.waitForTimeout(500)
  expect(await page.getByText('Copied the email address').count()).toBe(0)
})

test('downloads work without HTTPS', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Office Downloads')
  await createDraft(page, 'Baker', 'Bread')
  await addCandidate(page, 'Rosa Rye')
  await page.getByRole('link', { name: /see all applications/ }).click()
  const data = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Download data' }).click()
  const zip = await data
  expect(zip.suggestedFilename()).toMatch(/^candidate-[\d-]+\.zip$/)
  expect(await zip.failure()).toBeNull()

  const opened = await page.goto('/dashboard/candidates')
  // Without HTTPS, the browser does not say where a request comes from. For a
  // download, Playwright does not show what it sent.
  expect(await opened!.request().headerValue('sec-fetch-site')).toBeNull()
  await page.getByRole('button', { name: /^Export .*CSV$/ }).click()
  const table = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: /^Candidates/ }).click()
  const csv = await table
  expect(csv.suggestedFilename()).toMatch(/^candidates-[\d-]+\.csv$/)
  expect(await csv.failure()).toBeNull()
})

test('a download without HTTPS and a Referer says why it is refused', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Office Privacy')
  await createDraft(page, 'Baker', 'Bread')
  await addCandidate(page, 'Rosa Rye')
  await page.getByRole('link', { name: /see all applications/ }).click()
  const data = page.getByRole('link', { name: 'Download data' })
  await expect(data).toBeVisible()
  let files = 0
  page.on('download', () => files++)
  // As a privacy setting or an extension does.
  await page.evaluate(() => {
    const referrer = document.createElement('meta')
    referrer.name = 'referrer'
    referrer.content = 'no-referrer'
    document.head.append(referrer)
  })
  await data.click()
  await expect(page.locator('[data-sonner-toast]')).toHaveText([
    'Nothing was downloaded. Your browser did not tell HirePug that you started this here. A privacy setting or an extension can cause that. Turn it off for HirePug, then try again.',
  ])
  expect(files).toBe(0)
})

test('a published job is shared without HTTPS', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Office Jobs')
  await createDraft(page, 'Baker', 'Bread')
  await page.getByRole('button', { name: 'Publish' }).click()
  const share = shareDialog(page)
  for (const [what, text] of [
    ['link', `${baseURL}/jobs/office-jobs/baker`],
    [
      'code',
      `<script src="${baseURL}/embed.js?v=1" data-org="office-jobs" async></script>`,
    ],
  ] as const) {
    const prompt = page.waitForEvent('dialog')
    const click = share.getByRole('button', { name: `Copy ${what}` }).click()
    const dialog = await prompt
    expect(dialog.message()).toBe(`Copy this ${what}:`)
    expect(dialog.defaultValue()).toBe(text)
    await dialog.dismiss()
    await click
    await expect(share).toBeVisible()
  }
})

test('the traits of a scorecard are changed without HTTPS', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Office Traits')
  await page.goto('/settings/scorecards', { waitUntil: 'networkidle' })
  await page
    .getByRole('button', { name: 'Edit traits of Skills interview' })
    .click()
  await page.getByRole('button', { name: 'Add trait' }).click()
  await page.getByLabel('Trait 4', { exact: true }).fill('Speed')
  await page.getByRole('button', { name: 'Save traits' }).click()
  await expect(page.getByText('Quality of work, Speed')).toBeVisible()
})
