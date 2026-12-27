import type { Page } from '@playwright/test'
import {
  addCandidate,
  createDraft,
  expect,
  signUpWithCompany,
  test,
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
