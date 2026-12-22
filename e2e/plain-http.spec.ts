import {
  emailedLink,
  expect,
  fillSignUp,
  newVisitor,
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
  void page
    .getByRole('button', { name: `Copy invitation link for ${email}` })
    .click()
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
