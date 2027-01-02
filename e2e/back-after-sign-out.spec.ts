import { createServer, request as ask } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setTimeout } from 'node:timers/promises'
import type { Page } from '@playwright/test'
import {
  addCandidate,
  createDraft,
  emailedLink,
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

/** Stands between the browser and HirePug, as before and after an update: until
 * `update`, "Forgot your password?" on Sign in forgets where people were
 * going. Not `page.route`, with which the browser keeps nothing. */
async function olderSignIn() {
  let older = true
  const server = createServer((request, response) => {
    const passedOn = ask(
      request.url!,
      {
        method: request.method,
        headers: { ...request.headers, 'accept-encoding': 'identity' },
      },
      async (answer) => {
        const { 'content-length': _, ...headers } = answer.headers
        response.writeHead(answer.statusCode!, headers)
        if (!older || !headers['content-type']?.startsWith('text/html'))
          return answer.pipe(response)
        let html = ''
        for await (const part of answer.setEncoding('utf8')) html += part
        response.end(
          html.replace(/"\/forgot-password\?[^"]*"/, '"/forgot-password"'),
        )
      },
    )
    passedOn.on('error', () => response.destroy())
    request.pipe(passedOn)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    proxy: { server: `http://127.0.0.1:${port}` },
    update: () => void (older = false),
    [Symbol.dispose]: () => void server.close(),
  }
}

test('Back after signing out shows Sign in of now, not one kept from before an update', async ({
  browser,
  baseURL,
  extraHTTPHeaders,
}) => {
  using before = await olderSignIn()
  await using context = await browser.newContext({
    baseURL,
    extraHTTPHeaders,
    proxy: before.proxy,
  })
  const page = await context.newPage()
  const forgot = page.getByRole('link', { name: 'Forgot your password?' })
  const signInAddress = '/sign-in?redirect=%2Fdashboard%2Fprofile'
  await page.goto('/dashboard/profile', { waitUntil: 'networkidle' })
  await expect(page).toHaveURL(signInAddress)
  await expect(forgot).toHaveAttribute('href', '/forgot-password')
  before.update()

  const email = await signUpWithCompany(page, 'Owner', 'Back Updated')
  await page.goto('/dashboard/profile', { waitUntil: 'networkidle' })
  await signOut(page)
  await page.goBack()
  await expect(page).toHaveURL(signInAddress)
  await expect(forgot).toHaveAttribute(
    'href',
    '/forgot-password?redirect=%2Fdashboard%2Fprofile',
  )

  await forgot.click()
  await expect(page.getByText('Reset your password')).toBeVisible()
  await page.getByLabel('Email').fill(email)
  await page.getByRole('button', { name: 'Send link' }).click()
  await expect(page.getByText('Check your inbox')).toBeVisible()
  await page.goto(await emailedLink('open', email, 'Reset'))
  await page.getByLabel('New password').fill('a brand new password')
  await page.getByRole('button', { name: 'Change password' }).click()
  await page.getByRole('link', { name: 'Sign in' }).click()
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill('a brand new password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL('/dashboard/profile')
  await expect(page.getByRole('heading', { name: 'My profile' })).toBeVisible()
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

const stopped = 'You are signed in, but the next page did not open. Go on'

/** Remembers how each form with a password was when the browser left it. */
const watchLeaving = (page: Page) =>
  page.addInitScript((message) => {
    for (const event of ['beforeunload', 'pagehide'])
      window.addEventListener(event, () => {
        const field =
          document.querySelector<HTMLInputElement>('[name=password]')
        const submit =
          field?.form?.querySelector<HTMLButtonElement>('[type=submit]')
        if (field && submit)
          sessionStorage.setItem(
            event,
            !submit.disabled
              ? 'could be pressed again'
              : field.form?.textContent.includes(message)
                ? 'said that it was stopped'
                : field.value,
          )
      })
  }, stopped)

/** Lets the next page that opens at this address take a second. */
const slowly = (page: Page, address: string) =>
  page.route(
    address,
    async (route) => {
      await setTimeout(1000)
      await route.continue()
    },
    { times: 1 },
  )

/** The password was gone before the browser went on, and the form waited. */
async function expectLeftEmpty(page: Page) {
  const left = await page.evaluate(() =>
    ['beforeunload', 'pagehide'].map((event) => sessionStorage.getItem(event)),
  )
  expect(left).toEqual(['', ''])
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

  await watchLeaving(page)
  await page.goto('/sign-in?redirect=/dashboard/reports')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await slowly(page, '**/dashboard/reports')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL('/dashboard/reports')
  await expectLeftEmpty(page)
})

test('so does signing up, also through an invitation', async ({
  page,
  browser,
  baseURL,
}) => {
  const visitor = await newVisitor(browser, baseURL)
  await watchLeaving(visitor)
  await visitor.goto('/sign-up')
  const email = uniqueEmail('owner')
  await fillSignUp(visitor, 'Owner', email)
  await expect(visitor).toHaveURL('/create-organization')
  await expectLeftEmpty(visitor)

  await signUpWithCompany(page, 'Owner', 'Back Invited')
  const link = await invite(page, uniqueEmail('teammate'))
  const invited = await newVisitor(browser, baseURL)
  await watchLeaving(invited)
  await invited.goto(link)
  await invited.getByRole('link', { name: 'Create an account' }).click()
  await slowly(invited, link)
  await fillSignUp(invited, 'Teammate')
  await expect(invited).toHaveURL(link)
  await expectLeftEmpty(invited)

  const taken = await newVisitor(browser, baseURL)
  await taken.goto('/sign-up')
  await fillSignUp(taken, 'Owner', email)
  await expect(taken.getByText(/already exists/)).toBeVisible()
  await expect(taken.getByLabel('Work email')).toHaveValue(email)
  await expect(taken.getByLabel('Password')).toHaveValue(password)
})

const goOn = (page: Page) => page.getByRole('link', { name: 'Go on' })

/** The message that a page was stopped, with its link. */
async function expectStopped(page: Page) {
  await expect(page.getByRole('alert').filter({ has: goOn(page) })).toHaveText(
    stopped,
  )
}

/** Presses a button, and the browser's Stop button while the next page loads.
 * Then the form can be used again, and says what happened. */
async function stopAfter(page: Page, address: string, button: string) {
  await page.route(address, () => {}) // Never answers.
  const asked = page.waitForRequest(address)
  await page.getByRole('button', { name: button }).click()
  await asked
  await stop(page)
  await expectStopped(page)
  await expect(page.getByRole('button', { name: button })).toBeEnabled()
  await expect(page.getByRole('button', { name: button })).toBeFocused()
  await expect(page.getByLabel('Password')).toHaveValue('')
  await page.unroute(address)
}

async function stop(page: Page) {
  const browser = await page.context().newCDPSession(page)
  await browser.send('Page.stopLoading')
}

/** Browsers that keep the page in memory restore it like this. */
const restore = (page: Page) =>
  page.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent('pageshow', { persisted: true }),
    ),
  )

/** Says nothing about earlier attempts, and only the password is gone. */
async function expectClean(page: Page, email: string) {
  await expect(page.getByRole('alert').filter({ hasText: /./ })).toHaveCount(0)
  await expect(page.locator('[aria-invalid=true]')).toHaveCount(0)
  await expect(page.getByLabel('Email')).toHaveValue(email)
  await expect(page.getByLabel('Password')).toHaveValue('')
}

/** Notes how the form is while a next page loads, from a tenth of a second after
 * its start. In the page itself: Playwright waits for the one that loads. */
const watchWaiting = (page: Page) =>
  page.evaluate((message) => {
    let since = Infinity
    navigation.addEventListener('navigate', () => (since = Date.now()))
    navigation.addEventListener('navigateerror', () => (since = Infinity))
    const forms = new Set<string>()
    setInterval(() => {
      const form = document.querySelector('[name=password]')?.closest('form')
      if (!form || Date.now() - since < 100) return
      const waits = form.querySelector('[type=submit]')?.matches(':disabled')
      const says = form.textContent.includes(message)
      const top = form
        .querySelector('[role=alert] a')
        ?.getBoundingClientRect().top
      forms.add(`${waits ? 'waits' : 'ready'} ${says ? 'says' : ''} ${top}`)
      sessionStorage.setItem('waiting', [...forms].join())
    }, 20)
  }, stopped)

/** The form waited all the time, and the message stayed where it is now. */
async function expectWaited(page: Page) {
  const top = await goOn(page).evaluate(
    (link) => link.getBoundingClientRect().top,
  )
  expect(await page.evaluate(() => sessionStorage.getItem('waiting'))).toBe(
    `waits says ${top}`,
  )
}

/** Presses the link, and Stop while the next page loads. */
async function stopLink(page: Page, address: string, button: string) {
  await expect(page.getByRole('button', { name: button })).toBeEnabled()
  await goOn(page).scrollIntoViewIfNeeded()
  await watchWaiting(page)
  await page.route(address, () => {}) // Never answers.
  const asked = page.waitForRequest(address)
  const clicked = goOn(page).click() // Waits for the page that is stopped.
  await asked
  await setTimeout(400) // Something to watch.
  await stop(page)
  await clicked
  await expect(page.getByRole('button', { name: button })).toBeEnabled()
  await expectStopped(page)
  await expectWaited(page)
  await page.unroute(address)
}

/** Presses a link that leads to `next` with a full page load. The form that it
 * names never shows. */
async function expectSkips(
  page: Page,
  link: string,
  heading: string,
  next: string,
) {
  await page.evaluate((title) => {
    sessionStorage.removeItem('form')
    new MutationObserver(() => {
      if (document.querySelector('h1')?.textContent === title)
        sessionStorage.setItem('form', 'shown')
    }).observe(document, { childList: true, subtree: true })
  }, heading)
  const loaded = page.waitForRequest(
    (request) =>
      request.isNavigationRequest() &&
      new URL(request.url()).pathname === new URL(next, page.url()).pathname,
  )
  await page.getByRole('link', { name: link, exact: true }).click()
  await loaded
  await expect(page.getByRole('heading', { name: heading })).toHaveCount(0)
  expect(await page.evaluate(() => sessionStorage.getItem('form'))).toBeNull()
}

/** Follows the link, which loads the next page fresh. */
async function expectGoesOn(page: Page, next: string) {
  const loaded = page.waitForRequest(
    (request) =>
      request.isNavigationRequest() &&
      new URL(request.url()).pathname === new URL(next, page.url()).pathname,
  )
  await goOn(page).click()
  await loaded
  await expect(page).toHaveURL(next)
}

test('after Stop, Sign in says so and goes on with a link or a reload', async ({
  page,
}) => {
  const email = await signUpWithCompany(page, 'Owner', 'Back Stopped')
  for (const [address, next] of [
    ['/sign-in?redirect=/dashboard/reports', '/dashboard/reports'],
    ['/sign-in', '/dashboard'],
  ] as const) {
    await signOut(page)
    await page.goto(address)
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password').fill(password)
    await stopAfter(page, `**${next}`, 'Sign in')
    await expect(page.getByLabel('Email')).toHaveValue(email)
    // Loads the address again in another tab, because the server allows only
    // three sign-ins in ten seconds.
    const reloaded = await page.context().newPage()
    await reloaded.goto(address)
    await expect(reloaded).toHaveURL(next)
    await reloaded.close()
    await expectGoesOn(page, next)
  }
})

test('the link stays on Sign in, whatever is pressed next', async ({
  page,
}) => {
  const email = await signUpWithCompany(page, 'Owner', 'Back Pressed')
  await signOut(page)
  await page.setViewportSize({ width: 375, height: 667 })
  await page.goto('/sign-in?error=oops')
  const early = page.getByText('That did not work. Please sign in again.')
  await expect(early).toBeVisible()
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await stopAfter(page, '**/dashboard', 'Sign in')
  await expect(early).toHaveCount(0)

  const button = page.getByRole('button', { name: 'Sign in' })
  await button.click()
  await expect(page.getByText('Enter your password.')).toBeVisible()
  await expectStopped(page)
  await expect(early).toHaveCount(0)

  await page.getByLabel('Password').fill('a wrong password')
  await button.click()
  await expect(page.getByText('Invalid email or password')).toBeInViewport()
  await expectStopped(page)
  await expect(early).toHaveCount(0)
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375)

  // The link can be stopped too. The password does not wait for Back.
  await stopLink(page, '**/dashboard', 'Sign in')
  await expect(page.getByLabel('Password')).toHaveValue('')
  await expect(page.getByText('Invalid email or password')).toBeVisible()
  await restore(page)
  await expectClean(page, email)

  // Nor does an error below a field come back.
  await button.click()
  await expect(page.getByText('Enter your password.')).toBeVisible()
  await restore(page)
  await expectClean(page, email)

  await page.getByLabel('Password').fill(password)
  await button.click()
  await expect(page).toHaveURL('/dashboard')
})

test('the link stays on Sign up, also when the account exists', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 667 })
  await page.goto('/sign-up')
  await page.getByLabel('Your name').fill('Owner')
  const email = uniqueEmail('owner')
  await page.getByLabel('Work email').fill(email)
  await page.getByLabel('Password').fill(password)
  await stopAfter(page, '**/dashboard', 'Create account')

  const button = page.getByRole('button', { name: 'Create account' })
  await button.click()
  await expect(
    page.getByText('Use at least 8 characters.', { exact: true }),
  ).toBeVisible()
  await expectStopped(page)

  await page.getByLabel('Password').fill(password)
  await button.click()
  await expect(page.getByText(/already exists/)).toBeInViewport()
  await expectStopped(page)
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375)

  // Not after Back either, which also ends the waiting.
  await page.route('**/dashboard', () => {}) // Never answers.
  const asked = page.waitForRequest('**/dashboard')
  // In the page itself, because Playwright waits for the one that loads.
  await page.evaluate(() =>
    navigation.addEventListener('navigate', () =>
      window.setTimeout(() => {
        const back = new PageTransitionEvent('pageshow', { persisted: true })
        window.dispatchEvent(back)
      }, 200),
    ),
  )
  const clicked = goOn(page).click()
  await asked
  await setTimeout(400)
  // Only so that Playwright goes on.
  await stop(page)
  await clicked
  await expectClean(page, email)
  await expect(page.getByLabel('Your name')).toHaveValue('Owner')
  await expect(button).toBeEnabled()
  await page.unroute('**/dashboard')

  await button.click()
  await expect(
    page.getByText('Use at least 8 characters.', { exact: true }),
  ).toBeVisible()
  await restore(page)
  await expectClean(page, email)

  // Without a message, a load of the page shows who is signed in.
  await page.goto('/sign-up')
  await expect(page).toHaveURL('/create-organization')
})

test('after Stop, the link on Sign up goes on or can be stopped again', async ({
  page,
}) => {
  await page.goto('/sign-up')
  await page.getByLabel('Your name').fill('Owner')
  await page.getByLabel('Work email').fill(uniqueEmail('owner'))
  await page.getByLabel('Password').fill(password)
  await stopAfter(page, '**/dashboard', 'Create account')
  await stopLink(page, '**/dashboard', 'Create account')

  // Home sends someone without a company on to set one up.
  const loaded = page.waitForRequest('**/dashboard')
  await goOn(page).click()
  await loaded
  await expect(page).toHaveURL('/create-organization')
})

test('the link stays on Sign up when Google fails after it', async ({
  page,
}) => {
  await page.goto('http://localhost:3105/sign-up?error=access_denied')
  const early = page.getByText('That did not work. Please try again.')
  await expect(early).toBeVisible()
  await page.getByLabel('Your name').fill('Owner')
  const email = uniqueEmail('owner')
  await page.getByLabel('Work email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('checkbox').check()
  await stopAfter(page, '**/dashboard', 'Create account')
  await expect(early).toHaveCount(0)

  await page.route('**/api/auth/sign-in/social', (route) => route.abort())
  await page.getByRole('button', { name: 'Continue with Google' }).click()
  await expect(page.getByText('Could not open Google.')).toBeVisible()
  await expectStopped(page)
  await expect(early).toHaveCount(0)
  await page.getByLabel('Password').fill('')
  await restore(page)
  await expectClean(page, email)
})

test('an error in the address does not come back after Back', async ({
  page,
}) => {
  for (const path of ['/sign-in', '/sign-up']) {
    await page.goto(`http://localhost:3105${path}?error=oops`)
    await expect(page.getByText(/^That did not work\./)).toBeVisible()
    await page.getByLabel('Email').fill('typed@example.com')
    await restore(page)
    await expectClean(page, 'typed@example.com')
  }
})

test('the button of Sign in waits while the next page loads', async ({
  page,
}) => {
  const email = await signUpWithCompany(page, 'Owner', 'Back Waiting')
  await signOut(page)
  await page.goto('/sign-in')
  const button = page.getByRole('button', { name: 'Sign in' })
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await stopAfter(page, '**/dashboard', 'Sign in')

  // In a new tab, this page stays as it is.
  await page.getByLabel('Password').fill(password)
  const tab = page.context().waitForEvent('page')
  await goOn(page).click({ modifiers: ['ControlOrMeta'] })
  await expect((await tab).getByRole('heading', { name: 'Home' })).toBeVisible()
  await (await tab).close()
  await expect(button).toBeEnabled()
  await expect(page.getByLabel('Password')).toHaveValue(password)

  // The link takes over from the page that signing in again was loading.
  await watchWaiting(page)
  const link = (await goOn(page).boundingBox())!
  const requests: string[] = []
  await page.route('**/dashboard', (route) => {
    requests.push(route.request().url()) // Never answers.
  })
  await button.click()
  await expect.poll(() => requests.length).toBeGreaterThan(0)
  await setTimeout(400) // Something to watch.
  const before = requests.length
  // Not `click`, which waits for the page that loads.
  await page.mouse.click(link.x + link.width / 2, link.y + link.height / 2)
  await expect.poll(() => requests.length).toBeGreaterThan(before)
  await setTimeout(400)
  await stop(page)
  await expect(button).toBeEnabled()
  await expectStopped(page)
  await expectWaited(page)
  await page.unroute('**/dashboard')
  await expectGoesOn(page, '/dashboard')
})

test('Stop on the way Back after signing out does not say signed in', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Back Homeward')
  await page.goto('/dashboard')
  await signOut(page)
  await page.getByLabel('Password').fill(password)
  await page.route('**/dashboard', () => {}) // Never answers.
  const asked = page.waitForRequest('**/dashboard')
  await page.evaluate(() => window.setTimeout(() => history.back()))
  await asked
  await stop(page)
  await setTimeout(400) // Time for the message to show.
  await expect(goOn(page)).toHaveCount(0)
  await expect(page.getByLabel('Password')).toHaveValue(password)
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled()
})

test('after Stop, the links on Sign in lead to Home', async ({ page }) => {
  const email = await signUpWithCompany(page, 'Owner', 'Back Linked')
  await signOut(page)
  await page.goto('/sign-in')
  const heading = (title: string) => page.getByRole('heading', { name: title })
  const create = page.getByRole('link', { name: 'Create an account' })
  const signInLink = page.getByRole('link', { name: 'Sign in', exact: true })
  const enter = async (secret: string) => {
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password').fill(secret)
  }

  // Nobody is signed in yet.
  for (const secret of [undefined, 'a wrong password']) {
    if (secret) {
      await enter(secret)
      await page.getByRole('button', { name: 'Sign in' }).click()
      await expect(page.getByText('Invalid email or password')).toBeVisible()
    }
    await create.click()
    await expect(heading('Create your account')).toBeVisible()
    await signInLink.click()
    await expect(heading('Sign in')).toBeVisible()
  }

  await enter(password)
  await stopAfter(page, '**/dashboard', 'Sign in')
  await expectSkips(
    page,
    'Create an account',
    'Create your account',
    '/dashboard',
  )
  await expect(heading('Home')).toBeVisible()

  await signOut(page)
  await page.goto('/sign-in')
  await enter(password)
  await stopAfter(page, '**/dashboard', 'Sign in')
  await page.getByRole('link', { name: 'Forgot your password?' }).click()
  await expect(heading('Reset your password')).toBeVisible()
  await expectSkips(page, 'Back to sign in', 'Sign in', '/dashboard')
  await expect(heading('Home')).toBeVisible()
})

test('after Stop, the link to the other form goes on too', async ({
  page,
  browser,
  baseURL,
}) => {
  await page.goto('/sign-up')
  await page.getByLabel('Your name').fill('Owner')
  await page.getByLabel('Work email').fill(uniqueEmail('owner'))
  await page.getByLabel('Password').fill(password)
  await stopAfter(page, '**/dashboard', 'Create account')
  await expectSkips(page, 'Sign in', 'Sign in', '/dashboard')
  await expect(page).toHaveURL('/create-organization')

  const owner = await newVisitor(browser, baseURL)
  await signUpWithCompany(owner, 'Owner', 'Back Crossed')
  const email = uniqueEmail('teammate')
  const link = await invite(owner, email)
  const accept = page.getByRole('button', { name: 'Accept invitation' })
  await page.context().clearCookies()
  await page.goto(link)
  await page.getByRole('link', { name: 'Create an account' }).click()
  await page.getByLabel('Your name').fill('Teammate')
  await page.getByLabel('Password').fill(password)
  await stopAfter(page, link, 'Create account')
  await expectSkips(page, 'Sign in', 'Sign in', link)
  await expect(accept).toBeVisible()

  await page.context().clearCookies()
  await page.goto(link)
  await page.getByRole('link', { name: 'I already have an account' }).click()
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await stopAfter(page, link, 'Sign in')
  await expectSkips(page, 'Create an account', 'Create your account', link)
  await expect(accept).toBeVisible()
})

test('after Stop, Sign up goes on to the invitation', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Back Halted')
  const email = uniqueEmail('teammate')
  const link = await invite(page, email)
  const invited = await newVisitor(browser, baseURL)
  await invited.goto(link)
  await invited.getByRole('link', { name: 'Create an account' }).click()
  await invited.getByLabel('Your name').fill('Teammate')
  await invited.getByLabel('Password').fill(password)
  await stopAfter(invited, link, 'Create account')
  await expect(invited.getByLabel('Work email')).toHaveValue(email)
  await expectGoesOn(invited, link)
  await expect(
    invited.getByRole('button', { name: 'Accept invitation' }),
  ).toBeVisible()

  // Without an invitation in the address, someone signed in goes to Home.
  for (const address of ['/sign-up', '/sign-up?invite=1']) {
    await page.goto(address)
    await expect(page).toHaveURL('/dashboard')
  }
})

test('after signing out, a page from memory asks again who is signed in', async ({
  page,
}) => {
  const email = await signUpWithCompany(page, 'Owner', 'Back Remembered')
  await signOut(page)
  for (const [path, submit, other, title] of [
    ['/sign-in', 'Sign in', 'Create an account', 'Create your account'],
    ['/sign-up', 'Create account', 'Sign in', 'Sign in'],
  ] as const) {
    await page.goto(path)
    if (path === '/sign-up') await page.getByLabel('Your name').fill('Other')
    const person = path === '/sign-up' ? uniqueEmail('other') : email
    await page.getByLabel(/email/i).fill(person)
    await page.getByLabel('Password').fill(password)
    await stopAfter(page, '**/dashboard', submit)
    const link = page.getByRole('link', { name: other, exact: true })
    // The answer that someone is signed in.
    const answered = page.waitForResponse(
      async (response) =>
        response.url().includes('/_serverFn/') &&
        (await response.text()).includes(person),
    )
    await link.hover()
    await answered

    await page.context().clearCookies()
    await page.mouse.move(0, 0)
    await restore(page)
    let loads = 0
    page.on('request', (request) => {
      if (request.isNavigationRequest()) loads++
    })
    await link.click()
    await expect(page.getByRole('heading', { name: title })).toBeVisible()
    expect(loads).toBe(0)
  }
})
