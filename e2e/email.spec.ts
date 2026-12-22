import {
  emailedLink,
  expect,
  fillSignUp,
  newVisitor,
  signIn,
  signUpWithCompany,
  test,
  uniqueEmail,
} from './fixtures.ts'

test('a forgotten password is replaced and other sessions end', async ({
  page,
  browser,
  baseURL,
}) => {
  const email = await signUpWithCompany(page, 'Owner', 'Forgetful')

  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto('/forgot-password')
  await visitor.getByLabel('Email').fill(email)
  await visitor.getByRole('button', { name: 'Send link' }).click()
  await expect(visitor.getByText('Check your inbox')).toBeVisible()

  const link = await emailedLink('open', email, 'Reset')
  await visitor.goto(link)
  await visitor.getByLabel('New password').fill('a brand new password')
  await visitor.getByRole('button', { name: 'Change password' }).click()
  await expect(visitor.getByText('Your password is changed')).toBeVisible()

  await page.goto('/dashboard')
  await expect(page).toHaveURL(/\/sign-in/)
  await signIn(page, email)
  await expect(page.getByText('Invalid email or password')).toBeVisible()
  await signIn(page, email, 'a brand new password')
  await expect(page).toHaveURL('/dashboard')

  await visitor.goto(link)
  await expect(visitor.getByText('This link does not work')).toBeVisible()
})

test.describe('with a mail server configured', () => {
  const baseURL = 'http://localhost:3102'
  test.use({ baseURL })

  test('an email address must be verified before signing in', async ({
    page,
    browser,
  }) => {
    const email = uniqueEmail('new')
    await page.goto('/sign-up')
    await expect(
      page.getByRole('button', { name: 'Continue with Google' }),
    ).toBeVisible()
    await fillSignUp(page, 'New Owner', email)
    await expect(page.getByText('Check your inbox')).toBeVisible()

    // Signing up again must not be a dead end.
    await page.goto('/sign-up')
    await fillSignUp(page, 'New Owner', email)
    await expect(page.getByText('Check your inbox')).toBeVisible()
    expect(await emailedLink('verify', email, 'already have')).toBe(
      `${baseURL}/sign-in`,
    )

    await signIn(page, email)
    await expect(page.getByText('Email not verified')).toBeVisible()

    await page.goto(await emailedLink('verify', email, 'Verify'))
    await expect(page).toHaveURL('/create-organization')
    await page.getByLabel('Company name').fill('Verified')
    await page.getByRole('button', { name: 'Continue' }).click()
    await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()

    // An invited person returns to the invitation after verifying.
    const invited = uniqueEmail('invited')
    await page.goto('/settings/team')
    await page.getByLabel('Email').fill(invited)
    await page
      .getByRole('button', { name: 'Send invitation', exact: true })
      .click()
    const visitor = await newVisitor(browser, baseURL)
    await visitor.goto(await emailedLink('verify', invited, 'Join Verified'))
    await visitor.getByRole('link', { name: 'Create an account' }).click()
    await fillSignUp(visitor, 'Invited')
    await expect(visitor.getByText('Check your inbox')).toBeVisible()
    await visitor.goto(await emailedLink('verify', invited, 'Verify'))
    await visitor.getByRole('button', { name: 'Accept invitation' }).click()
    await expect(visitor.getByRole('heading', { name: 'Home' })).toBeVisible()
  })
})
