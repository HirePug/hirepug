import type { Page } from '@playwright/test'
import {
  addCandidate,
  createDraft,
  expect,
  expectNoAnswersKept,
  fillSignUp,
  invite,
  newVisitor,
  password,
  publishJob,
  queryDatabase,
  signIn,
  signUpWithCompany,
  test,
  uniqueEmail,
} from './fixtures.ts'

const name = 'Greta Gone'

/** Opens a new candidate, with a full page load. */
async function openCandidate(page: Page, company: string) {
  // Remembers whether a page had the name, also when it did not stay.
  await page.context().addInitScript((text) => {
    new MutationObserver(() => {
      if (document.querySelector('body')?.textContent.includes(text))
        localStorage.setItem('seen', 'yes')
    }).observe(document, { childList: true, subtree: true })
  }, name)
  await signUpWithCompany(page, 'Owner', company)
  await createDraft(page, 'Usher', 'Doors')
  await addCandidate(page, name)
  await page.getByRole('link', { name: /see all applications/ }).click()
  await expect(page.getByText('Personal data')).toBeVisible()
  await page.goto(page.url())
  await expect(page.getByRole('heading', { name })).toBeVisible()
  expect(await seen(page)).toBe('yes')
}

const seen = (page: Page) => page.evaluate(() => localStorage.getItem('seen'))

async function signOut(page: Page) {
  await page.getByRole('button', { name: /account menu$/ }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await page.evaluate(() => localStorage.removeItem('seen'))
}

/** Sign in is there, asked for by the page before, and the name never was. */
async function expectSignIn(page: Page, asked: RegExp) {
  await expect(page).toHaveURL(asked)
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  expect(await seen(page)).toBeNull()
}
const fromCandidate = /\/sign-in\?redirect=.*candidates/
const fromJobs = /\/sign-in\?redirect=.*jobs/

test('Back after signing out does not show the candidate', async ({ page }) => {
  await openCandidate(page, 'Back Once')
  await signOut(page)
  await page.goBack()
  await expectSignIn(page, fromCandidate)
})

test('nor does Back twice, past another page', async ({ page }) => {
  await openCandidate(page, 'Back Twice')
  await page.goto('/dashboard/jobs')
  await signOut(page)
  await page.goBack()
  await expectSignIn(page, fromJobs)
  await page.goBack()
  await expectSignIn(page, fromCandidate)
})

test('nor do Back and Forward after signing out in another tab', async ({
  page,
}) => {
  await openCandidate(page, 'Back Elsewhere')
  const candidate = page.url()
  const forward = await page.context().newPage()
  await forward.goto('/dashboard/jobs')
  await forward.goto(candidate)
  await forward.goBack()
  await page.goto('/dashboard/jobs')
  const other = await page.context().newPage()
  await other.goto('/dashboard')
  await signOut(other)

  await page.goBack()
  await expectSignIn(page, fromCandidate)
  await forward.goForward()
  await expectSignIn(forward, fromCandidate)
})

test('the dashboard loads fresh after a page that browsers may keep', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Back Skipped')
  await page.goto('/forgot-password', { waitUntil: 'networkidle' })
  // Restored from memory, that page would bring back all that opened in it.
  const loaded = page.waitForResponse(
    (response) =>
      response.request().isNavigationRequest() &&
      new URL(response.url()).pathname === '/dashboard',
  )
  await page.getByRole('link', { name: 'Back to sign in' }).click()
  expect((await loaded).headers()['cache-control']).toBe('private, no-store')
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
})

test('someone who signs in next sees their own candidates after Back', async ({
  page,
  browser,
  baseURL,
}) => {
  const visitor = await newVisitor(browser, baseURL)
  const next = await signUpWithCompany(visitor, 'Nadia Next', 'Back Next')
  await openCandidate(page, 'Back Before')
  await page.goto('/dashboard/candidates', { waitUntil: 'networkidle' })
  await expect(page.getByRole('row', { name })).toBeVisible()
  await expectNoAnswersKept(page)
  await signOut(page)
  await signIn(page, next)
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
  await page.evaluate(() => localStorage.removeItem('seen'))
  // Past the page to sign in.
  await page.goBack()
  await page.goBack()
  await expect(page).toHaveURL(/\/dashboard\/candidates/)
  await page.waitForLoadState('networkidle')
  await expect(page.getByRole('complementary')).toContainText('Back Next')
  expect(await seen(page)).toBeNull()
})

test('Back does not run in circles between the dashboard and Sign in', async ({
  page,
}) => {
  const email = await signUpWithCompany(page, 'Owner', 'Back Circles')
  await signOut(page)
  const heading = (title: string) => page.getByRole('heading', { name: title })
  const signInHere = async () => {
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password').fill(password)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(heading('Reports')).toBeVisible()
  }
  await page.goto('/dashboard/reports')
  await expect(heading('Sign in')).toBeVisible()
  const signInAddress = page.url()
  await signInHere()
  // Sent on to Reports.
  await page.goto(signInAddress)
  await expect(heading('Reports')).toBeVisible()
  await signOut(page)
  await page.goBack()
  await expect(page).toHaveURL(signInAddress)
  await expect(heading('Sign in')).toBeVisible()
  await signInHere()
})

test('Go to Jobs on a page that was not found loads the dashboard fresh', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Back Missing')
  await publishJob(page, 'Vanisher')
  await page.goto('/jobs/back-missing', { waitUntil: 'networkidle' })
  await queryDatabase('open', 'delete from job where title = $1', ['Vanisher'])
  await page
    .getByRole('link', { name: /Vanisher/ })
    .last()
    .click()
  await expect(
    page.getByRole('heading', { name: 'Page not found' }),
  ).toBeVisible()
  const loaded = page.waitForResponse(
    (response) =>
      response.request().isNavigationRequest() &&
      new URL(response.url()).pathname === '/dashboard/jobs',
  )
  await page.getByRole('link', { name: 'Go to Jobs' }).click()
  expect((await loaded).headers()['cache-control']).toBe('private, no-store')
  await expect(page.getByRole('heading', { name: 'Jobs' })).toBeVisible()
})

/** Presses the button of a form that signs in, and looks at the form while the
 * next page loads: Back may restore it like that. */
async function expectEmptied(
  page: Page,
  button: string,
  next: string,
  press: () => Promise<void>,
) {
  let load = () => {}
  const looked = new Promise<void>((resolve) => (load = resolve))
  await page.route(
    `**${next}`,
    async (route) => {
      await looked
      await route.continue()
    },
    { times: 1 },
  )
  const asked = page.waitForRequest(`**${next}`)
  await press()
  await asked
  await expect(page.getByLabel('Password')).toHaveValue('')
  // Pressed now, it would ask for the password again.
  await expect(page.getByRole('button', { name: button })).toBeDisabled()
  load()
}

test('signing in empties the password, but a wrong one stays', async ({
  page,
}) => {
  const email = await signUpWithCompany(page, 'Owner', 'Back Emptied')
  await signOut(page)
  await signIn(page, email, 'a wrong password')
  await expect(page.getByText('Invalid email or password')).toBeVisible()
  await expect(page.getByLabel('Email')).toHaveValue(email)
  await expect(page.getByLabel('Password')).toHaveValue('a wrong password')

  await page.goto('/sign-in?redirect=/dashboard/reports')
  await expectEmptied(page, 'Sign in', '/dashboard/reports', async () => {
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password').fill(password)
    await page.getByRole('button', { name: 'Sign in' }).click()
  })
  await expect(page).toHaveURL('/dashboard/reports')
})

test('so does signing up, also through an invitation', async ({
  page,
  browser,
  baseURL,
}) => {
  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto('/sign-up')
  const email = uniqueEmail('owner')
  await expectEmptied(visitor, 'Create account', '/dashboard', () =>
    fillSignUp(visitor, 'Owner', email),
  )
  await expect(visitor).toHaveURL('/create-organization')

  const taken = await newVisitor(browser, baseURL)
  await taken.goto('/sign-up')
  await fillSignUp(taken, 'Owner', email)
  await expect(taken.getByText(/already exists/)).toBeVisible()
  await expect(taken.getByLabel('Work email')).toHaveValue(email)
  await expect(taken.getByLabel('Password')).toHaveValue(password)

  await signUpWithCompany(page, 'Owner', 'Back Invited')
  const link = await invite(page, uniqueEmail('teammate'))
  await taken.goto(link)
  await taken.getByRole('link', { name: 'Create an account' }).click()
  await expectEmptied(taken, 'Create account', new URL(link).pathname, () =>
    fillSignUp(taken, 'Teammate'),
  )
  await expect(taken).toHaveURL(link)
})
