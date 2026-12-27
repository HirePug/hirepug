import {
  addTeammate,
  expect,
  fillSignUp,
  invite,
  newVisitor,
  signIn,
  signUpWithCompany,
  test,
  uniqueEmail,
} from './fixtures.ts'

test('a founder creates a company and a new teammate joins it', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Ada Founder', 'Analytical Engines')
  await expect(
    page.getByRole('link', { name: 'Choose someone to interview' }),
  ).toBeVisible()
  const email = uniqueEmail('grace')
  const link = await invite(page, email)

  const teammate = await newVisitor(browser, baseURL)
  await teammate.goto(link)
  await expect(
    teammate.getByRole('heading', { name: 'Join Analytical Engines' }),
  ).toBeVisible()
  await teammate.getByRole('link', { name: 'Create an account' }).click()
  await expect(teammate.getByLabel('Work email')).toHaveValue(email)
  await fillSignUp(teammate, 'Grace Teammate')
  await teammate.getByRole('button', { name: 'Accept invitation' }).click()

  await expect(teammate).toHaveURL('/dashboard')
  await expect(teammate.getByText('Analytical Engines')).toBeVisible()

  await page.reload()
  await expect(page.getByRole('cell', { name: email })).toBeVisible()
  await expect(page.getByText('Pending invitations')).toHaveCount(0)

  await teammate.goto(link)
  await expect(
    teammate.getByText('This invitation does not work'),
  ).toBeVisible()
})

test('a member cannot open settings', async ({ page, browser }) => {
  await signUpWithCompany(page, 'Owner', 'Members Only')
  const member = await addTeammate(page, browser, 'Plain Member')

  await expect(member.getByRole('link', { name: 'Settings' })).toHaveCount(0)
  for (const path of [
    '/settings/team',
    '/settings/organization',
    '/settings/careers',
    '/settings/templates',
    '/settings/departments',
    '/settings/rejection-reasons',
    '/settings/sources',
    '/settings/stages',
  ]) {
    const response = await member.goto(path)
    expect(response?.status()).toBe(403)
    await expect(
      member.getByText('Only owners and admins can do this.'),
    ).toBeVisible()
  }
})

test('someone with an account joins a second company and switches', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'First Owner', 'First Company')
  const other = await newVisitor(browser, baseURL)
  const email = await signUpWithCompany(other, 'Second Owner', 'Second Company')

  await other.goto(await invite(page, email))
  await other.getByRole('button', { name: 'Accept invitation' }).click()
  const menu = other.getByRole('button', { name: /Switch organization/ })
  await expect(menu).toContainText('First Company')

  await menu.click()
  await other.getByRole('menuitem', { name: 'Second Company' }).click()
  await expect(menu).toContainText('Second Company')
  await other.goto('/settings/team')
  await expect(other.getByRole('cell', { name: email })).toBeVisible()
})

test('an owner changes a role, resends, revokes and removes', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Busy Team')
  const helper = await addTeammate(page, browser, 'Helper')

  await page.reload()
  await page.getByRole('combobox', { name: 'Role of Helper' }).click()
  await page.getByRole('option', { name: 'Admin' }).click()
  await expect(
    page.getByText('Helper is now Admin', { exact: true }),
  ).toBeVisible()
  await helper.goto('/settings/team')
  await expect(helper.getByText('Invite a teammate')).toBeVisible()
  await page.getByRole('combobox', { name: 'Role of Helper' }).click()
  await page.getByRole('option', { name: 'Member' }).click()
  await expect(
    page.getByText(
      'Helper is now Member. They now see only the jobs they are on.',
      { exact: true },
    ),
  ).toBeVisible()

  const pending = uniqueEmail('pending')
  const pendingLink = await invite(page, pending)
  await page
    .getByRole('button', { name: `Resend invitation to ${pending}` })
    .click()
  await expect(page.getByText('Invitation renewed')).toBeVisible()
  await page
    .getByRole('button', { name: `Revoke invitation for ${pending}` })
    .click()
  await page.getByRole('button', { name: 'Revoke', exact: true }).click()
  await expect(page.getByText('Invitation revoked')).toBeVisible()
  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto(pendingLink)
  await expect(visitor.getByText('This invitation does not work')).toBeVisible()

  await expect(
    page.getByText(
      'Members see the jobs they are on, and their role on each job decides what they can do. Admins can do everything on every job, and also manage the team and settings.',
    ),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Remove Helper' }).click()
  await expect(page.getByRole('alertdialog')).toContainText(
    'They lose access right away. Their notes and activity stay. An owner becomes the lead of the jobs they lead.',
  )
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(page.getByText('Helper was removed')).toBeVisible()
  await helper.goto('/dashboard')
  await expect(helper).toHaveURL('/create-organization')
})

test('a letter on a closed menu of roles changes nobody', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Owner', 'Stray Keys')
  await addTeammate(page, browser, 'Helper')
  await page.reload()
  const role = page.getByRole('combobox', { name: 'Role of Helper' })
  // Works once React is ready.
  await expect(async () => {
    await role.press('Enter')
    await expect(page.getByRole('option')).toHaveCount(3, { timeout: 1000 })
  }).toPass()
  await page.keyboard.press('Escape')
  await expect(role).toBeFocused()
  let sent = 0
  page.on('request', (request) => {
    if (request.method() === 'POST') sent++
  })
  await page.keyboard.press('a')
  await expect(role).toHaveText('Member')
  await page.waitForTimeout(300)
  expect(sent).toBe(0)
  await page.reload()
  await expect(role).toHaveText('Member')

  // Typing chooses in the open menu, and in a form that is not sent yet.
  await expect(async () => {
    await role.press('Enter')
    await expect(page.getByRole('option')).toHaveCount(3, { timeout: 1000 })
  }).toPass()
  await page.keyboard.press('a')
  await expect(page.getByRole('option', { name: 'Admin' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Helper is now Admin')).toBeVisible()
  const invited = page.getByRole('combobox', { name: 'Role', exact: true })
  await invited.press('a')
  await expect(invited).toHaveText('Admin')
})

test('signing out and in again returns to the requested page', async ({
  page,
}) => {
  const email = await signUpWithCompany(page, 'Owner', 'Round Trip')
  await page.getByRole('button', { name: 'Account menu' }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(page).toHaveURL('/sign-in')

  await signIn(page, email, 'wrong password')
  await expect(page.getByText('Invalid email or password')).toBeVisible()

  await page.goto('/settings/team')
  await expect(page).toHaveURL(/\/sign-in\?redirect=/)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill('correct horse battery')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL('/settings/team')
})
