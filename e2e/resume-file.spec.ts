import { chmod, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import {
  addCandidate,
  createDraft,
  expect,
  newVisitor,
  openTab,
  password,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const failed = 'This file could not be loaded.'
const gone = 'This file is no longer here, or you do not have access to it.'
const signedOut = 'You are signed out. Sign in to see this file.'
const notShown = 'This file cannot be shown here.'

/** Opens the application of someone with a resume. */
async function openResume(page: Page, company: string) {
  const email = await signUpWithCompany(page, 'Owner', company)
  await createDraft(page, 'Baker', 'Work')
  await addCandidate(page, 'Ann One', true)
  const download = page.getByRole('link', { name: 'Download cv.pdf' })
  const address = (await download.getAttribute('href'))!
  const [file] = await queryDatabase<{ key: string }>(
    'open',
    'select storage_key as key from file where id = $1',
    [address.split('/').pop()!],
  )
  return {
    email,
    address,
    download,
    path: join(tmpdir(), 'hirepug-e2e-open', file!.key),
    frame: page.frameLocator('iframe[title="Resume of Ann One"]'),
  }
}

/** The answer that has the resume itself, to be shown. The browser of the tests
 * has no viewer for it. */
const shown = (page: Page, address: string) =>
  page.waitForResponse(
    (response) =>
      response.url().endsWith(`${address}?inline`) &&
      response.status() === 200 &&
      response.headers()['content-type'] === 'application/pdf' &&
      response.headers()['content-disposition']!.startsWith('inline'),
  )

async function signInHere(page: Page, email: string, secret = password) {
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(secret)
  await page.getByRole('button', { name: 'Sign in' }).click()
}

const toWord = (address: string) =>
  queryDatabase(
    'open',
    `update file set original_name = 'Zoë CV.docx', mime_type =
       'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
     where id = $1`,
    [address.split('/').pop()!],
  )

test('a resume that fails to load can be tried again, one that is gone cannot', async ({
  page,
}) => {
  const { path, address, frame } = await openResume(page, 'Resume Fails')
  await chmod(path, 0)
  await page.reload()
  await expect(frame.getByText(failed)).toBeVisible()

  await openTab(page, 'Notes')
  const note = page.getByLabel('Add a note')
  await note.click()
  await note.fill('Good questions')
  let asked = 0
  page.on('dialog', (dialog) => {
    asked++
    return dialog.accept()
  })
  const again = frame.getByRole('link', { name: 'Try again' })
  const failedAgain = page.waitForResponse(`**${address}?inline`)
  await again.click()
  expect((await failedAgain).status()).toBe(500)
  await expect(frame.getByText(failed)).toBeVisible()

  await chmod(path, 0o600)
  const resume = shown(page, address)
  await again.click()
  await resume
  await expect(note).toHaveValue('Good questions')
  expect(asked).toBe(0)

  await note.fill('')
  await rm(path)
  await page.reload()
  await expect(frame.getByText(gone)).toBeVisible()
  await expect(frame.getByRole('link')).toHaveCount(0)
})

test('the address of a resume leads through Sign in to the resume', async ({
  page,
  browser,
  baseURL,
}) => {
  const { email, address } = await openResume(page, 'Resume Address')
  for (const query of ['', '?inline']) {
    const visitor = await newVisitor(browser, baseURL)
    await visitor.goto(address + query)
    await expect(visitor).toHaveURL(/\/sign-in\?redirect=/)
    const resume = shown(visitor, address)
    await signInHere(visitor, email)
    await resume
  }

  await toWord(address)
  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto(address)
  await signInHere(visitor, email)
  await expect(visitor.getByText(notShown)).toBeVisible()
  const saved = visitor.waitForEvent('download')
  await visitor.getByRole('link', { name: 'Download' }).click()
  expect((await saved).suggestedFilename()).toBe('Zoë CV.docx')

  // Someone of another company learns nothing about it.
  const other = await newVisitor(browser, baseURL)
  await signUpWithCompany(other, 'Other', 'Resume Elsewhere')
  for (const path of [
    address,
    `${address}?inline`,
    `/api/files/${crypto.randomUUID()}`,
    '/api/files/nothing',
  ]) {
    expect((await other.goto(path))?.status()).toBe(404)
    await expect(other.getByText(gone)).toBeVisible()
    await expect(other.getByRole('link')).toHaveCount(0)
  }
})

test('after the session ends, the frame leads through Sign in to the application and Download saves nothing', async ({
  page,
}) => {
  const { email, address, download, frame } = await openResume(
    page,
    'Resume Session',
  )
  const application = page.url()
  await page.context().clearCookies()

  const saved = page.waitForEvent('download')
  await download.click()
  expect(await (await saved).failure()).not.toBeNull()

  await page
    .locator('iframe')
    .evaluate((node: HTMLIFrameElement) => (node.src += '&again'))
  await expect(frame.getByText(signedOut)).toBeVisible()
  // Stays there: Sign in does not open in a frame.
  await frame.getByRole('link', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/sign-in\?redirect=/)
  await signInHere(page, email, 'wrong-password')
  await expect(page.getByRole('alert')).toBeVisible()
  const resume = shown(page, address)
  await signInHere(page, email)
  await resume
  await expect(page).toHaveURL(application)
  await expect(download).toBeVisible()
})

test('Back to the address of a resume after signing out leads to Sign in', async ({
  page,
}) => {
  const { address } = await openResume(page, 'Resume Back')
  await toWord(address)
  await page.goto('/dashboard/reports')
  await page.goto(`${address}?inline`)
  await expect(page.getByText(notShown)).toBeVisible()
  await page.goto('/dashboard/jobs')
  await page.getByRole('button', { name: /account menu$/ }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  const heading = page.getByRole('heading', { name: 'Sign in' })
  await expect(heading).toBeVisible()

  await page.goBack()
  await expect(page).toHaveURL(/redirect=.*jobs/)
  await expect(heading).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(/redirect=.*files/)
  await expect(heading).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(/redirect=.*reports/)
  await expect(heading).toBeVisible()
})

test('the pages in the place of a file can be read and used by everyone', async ({
  page,
  browser,
  baseURL,
}) => {
  const { address, path } = await openResume(page, 'Resume Readable')
  // Does not say that it opened the address, so it stays on the page.
  const visitor = await newVisitor(browser, baseURL)
  await visitor.route(`**${address}`, async (route) => {
    const response = await route.fetch({
      headers: { ...route.request().headers(), 'sec-fetch-dest': 'iframe' },
    })
    await route.fulfill({ response })
  })
  const check = async (tab: Page, at: string, text: string, link?: string) => {
    await tab.setViewportSize({ width: 375, height: 700 })
    await tab.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    const headers = (await tab.goto(at))!.headers()
    expect(headers['cache-control']).toBe('private, no-store')
    expect(headers['content-security-policy']).toContain("script-src 'none'")
    expect(headers['content-security-policy']).toContain(
      "frame-ancestors 'self'",
    )
    await expect(tab.getByText(text)).toBeVisible()
    await expect(tab).toHaveTitle('File · HirePug')
    await expect(tab.getByRole('main')).toHaveCSS(
      'background-color',
      'rgb(238, 245, 252)',
    )
    expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBe(
      375,
    )
    const { violations } = await new AxeBuilder({ page: tab }).analyze()
    expect(violations.map(({ id }) => id)).toEqual([])
    if (link) {
      await tab.keyboard.press('Tab')
      const place = tab.getByRole('link', { name: link })
      await expect(place).toBeFocused()
      await expect(place).toHaveCSS('outline-width', '3px')
    }
  }
  await check(visitor, address, signedOut, 'Sign in')
  await check(page, '/api/files/nothing', gone)
  await chmod(path, 0)
  await check(page, address, failed, 'Try again')
  await toWord(address)
  await check(page, `${address}?inline`, notShown, 'Download')
})
