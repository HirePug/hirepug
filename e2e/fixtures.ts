import { randomInt } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test as base, expect } from '@playwright/test'
import type {
  Browser,
  BrowserContext,
  FrameLocator,
  Locator,
  Page,
} from '@playwright/test'
import { Client } from 'pg'
import { databaseUrl } from '../test/database.ts'

export { expect }

export const password = 'correct horse battery'

/** A picture of one pixel. */
export const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)

/** Every visitor gets their own IP, so sign-in rate limits do not add up. */
function visitorHeaders() {
  return { 'X-Forwarded-For': `10.0.${randomInt(256)}.${randomInt(1, 255)}` }
}

/** Checked and emptied after every test. */
export const violations: string[] = []

/** The browser reports what HirePug's own security policy blocks. */
function watch(context: BrowserContext) {
  context.on('console', (message) => {
    const text = message.text()
    // One test shows a page in a frame on purpose.
    if (/content security policy/i.test(text) && !/frame-ancestors/.test(text))
      violations.push(text)
  })
}

/** Of the people in the test that is running. */
const emails: string[] = []

/** Deletes the companies of these people, whatever they are called by now. */
const deleteCompanies = (people: string[]) =>
  queryDatabases(
    `with people as (
       select id from "user" where email = any(string_to_array($1, ','))
     )
     delete from organization where id in (
       select organization_id from member where user_id in (table people)
       -- Some tests take the owner out of the company.
       union
       select active_organization_id from session
       where user_id in (table people)
       union
       select organization_id from job where created_by in (table people)
     )`,
    [people.join(',')],
  )

export const test = base.extend<{
  retryStartsClean: undefined
  nothingBlocked: undefined
}>({
  // The next try signs up a company with the same name. First in this list, so
  // it ends last: after the pages are closed, and when all failures are known.
  retryStartsClean: [
    // eslint-disable-next-line no-empty-pattern -- Playwright needs the pattern
    async ({}, use, testInfo) => {
      await use(undefined)
      const people = emails.splice(0)
      if (testInfo.status !== testInfo.expectedStatus)
        await deleteCompanies(people)
    },
    { auto: true },
  ],
  nothingBlocked: [
    async ({ context }, use) => {
      watch(context)
      await use(undefined)
      expect(violations.splice(0)).toEqual([])
    },
    { auto: true },
  ],
  // eslint-disable-next-line no-empty-pattern -- Playwright needs the pattern
  extraHTTPHeaders: async ({}, use) => use(visitorHeaders()),
})

export async function newVisitor(
  browser: Browser,
  baseURL?: string,
  timezoneId?: string,
) {
  const context = await browser.newContext({
    baseURL,
    timezoneId,
    extraHTTPHeaders: visitorHeaders(),
  })
  watch(context)
  return context.newPage()
}

export function uniqueEmail(name: string) {
  const email = `${name}-${crypto.randomUUID().slice(0, 8)}@example.com`
  emails.push(email)
  return email
}

export async function fillSignUp(page: Page, name: string, email?: string) {
  await page.getByLabel('Your name').fill(name)
  if (email) await page.getByLabel('Work email').fill(email)
  await page.getByLabel('Password').fill(password)
  // Only on HirePug Cloud, the billing server.
  const terms = page.getByRole('checkbox', { name: /Terms of Service/ })
  if (await terms.isVisible()) await terms.check()
  await page.getByRole('button', { name: 'Create account' }).click()
}

/** Call this right before the click that creates a company. Its sample job is
 * gone before the page after it opens. */
export const withoutSample = (page: Page, company: string) =>
  page.route(
    '**/dashboard',
    async (route) => {
      await queryDatabases(
        `with company as (select id from organization where name = $1),
         people as (
           delete from candidate
           where organization_id in (table company) and is_sample
         )
         delete from job
         where organization_id in (table company) and is_sample`,
        [company],
      )
      await route.continue()
    },
    { times: 1 },
  )

/** Signs up a new owner and creates their company, without the sample job
 * unless a test is about that. Ends on the dashboard. */
export async function signUpWithCompany(
  page: Page,
  name: string,
  company: string,
  { sample = false } = {},
) {
  const email = uniqueEmail('owner')
  await page.goto('/sign-up')
  await fillSignUp(page, name, email)
  // Enabled once React is ready, which then suggests an address. Exact, or it is
  // "Continue with Google" on the page before.
  const next = page.getByRole('button', { name: 'Continue', exact: true })
  await expect(next).toBeEnabled()
  await page.getByLabel('Company name').fill(company)
  await expect(page.getByText(/is available\./)).toBeVisible()
  if (!sample) await withoutSample(page, company)
  await next.click()
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
  return email
}

/** The same on the server that asks new people to verify their address. */
export async function signUpVerified(page: Page, company: string) {
  const email = uniqueEmail('owner')
  await page.goto('/sign-up')
  await fillSignUp(page, 'Owner', email)
  await expect(page.getByText('Check your inbox')).toBeVisible()
  await page.goto(await emailedLink('verify', email, 'Verify'))
  await page.getByLabel('Company name').fill(company)
  await expect(page.getByText(/is available\./)).toBeVisible()
  await withoutSample(page, company)
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
}

/** Creates one more company of who is signed in, which becomes the current one. */
export async function createCompany(page: Page, name: string) {
  await page.goto('/create-organization')
  const next = page.getByRole('button', { name: 'Continue', exact: true })
  await expect(next).toBeEnabled()
  await page.getByLabel('Company name').fill(name)
  await expect(page.getByText(/is available\./)).toBeVisible()
  await withoutSample(page, name)
  await next.click()
  await expect(
    page.getByRole('button', { name: /Switch organization/ }),
  ).toContainText(name)
}

export async function signIn(page: Page, email: string, secret = password) {
  await page.goto('/sign-in')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(secret)
  await page.getByRole('button', { name: 'Sign in' }).click()
}

/** The id of who is signed in. The address of every export has it. */
export async function personId(page: Page) {
  const response = await page.request.get('/api/auth/get-session')
  const { user }: { user: { id: string } } = await response.json()
  return user.id
}

/** Invites someone from the team page and returns the link in the invitation. */
export async function invite(page: Page, email: string) {
  await page.goto('/settings/team')
  await page.getByLabel('Email').fill(email)
  await page
    .getByRole('button', { name: 'Send invitation', exact: true })
    .click()
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.getByRole('button', { name: `Copy link for ${email}` }).click()
  await expect(page.getByText('Copied the link')).toBeVisible()
  return page.evaluate(() => navigator.clipboard.readText())
}

/** Types a new job's title. Fine before React is ready: the form counts it. */
export async function fillJobTitle(page: Page, title: string) {
  await page.getByLabel('Job title').fill(title)
}

/** Creates a draft from the jobs page. Ends on the job's details. */
export async function createDraft(
  page: Page,
  title: string,
  description: string,
) {
  await page.goto('/dashboard/jobs')
  await page.getByRole('link', { name: 'New job' }).click()
  await fillJobTitle(page, title)
  await page.getByRole('textbox', { name: 'Description' }).fill(description)
  await page.getByRole('button', { name: 'Save draft' }).click()
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
}

/** Closes the job that is open in the page, through its More menu. */
export async function closeJob(page: Page) {
  await page.getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Close job' }).click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Close job' })
    .click()
}

/** The dialog that opens when a job is first published. */
export const shareDialog = (page: Page) =>
  page.getByRole('dialog', { name: 'Your job is live' })

/** Publishes the open draft, and closes the dialog for sharing it. */
export async function publishDraft(page: Page) {
  await page.getByRole('button', { name: 'Publish' }).click()
  await expect(page.getByText('Job published')).toBeVisible()
  await expect(shareDialog(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(shareDialog(page)).toHaveCount(0)
}

/** Creates and publishes a job. Returns its public address. */
export async function publishJob(page: Page, title: string, text = 'Join us') {
  await createDraft(page, title, text)
  await publishDraft(page)
  return (await page
    .getByRole('link', { name: 'View job post', exact: true })
    .getAttribute('href'))!
}

const servers = [
  'open',
  'single',
  'verify',
  'http',
  'careers',
  'billing',
] as const
type Server = (typeof servers)[number]

/** Reads or changes a test server's database directly. */
export async function queryDatabase<T extends object>(
  server: Server,
  text: string,
  values: string[],
) {
  const client = new Client({
    connectionString: databaseUrl(`hirepug_e2e_${server}`),
  })
  await client.connect()
  try {
    return (await client.query<T>(text, values)).rows
  } finally {
    await client.end()
  }
}

/** Changes the databases of all test servers. One after the other: the servers
 * leave few of Postgres's connections, and tests that run at the same time share
 * those. */
async function queryDatabases(text: string, values: string[]) {
  for (const server of servers) await queryDatabase(server, text, values)
}

/** Returns the link in the newest email queued for an address. */
export async function emailedLink(
  server: Server,
  to: string,
  subject: string,
): Promise<string> {
  let link: string | undefined
  await expect(async () => {
    const [row] = await queryDatabase<{ text: string }>(
      server,
      `select data->>'text' as text from pgboss.job
       where name = 'email' and data->>'to' = $1 and data->>'subject' like $2
       order by created_on desc limit 1`,
      [to, `%${subject}%`],
    )
    link = row?.text.match(/https?:\/\/\S+/)?.[0]
    expect(link).toBeDefined()
  }).toPass()
  return link!
}

/** The recorded emails to an address, the newest first. */
export const recordedEmails = (to: string) =>
  queryDatabase<{ subject: string; body: string; status: string }>(
    'open',
    `select subject, body, status from email_message
     where "to" = $1 order by created_at desc`,
    [to],
  )

/** Lets a new person join the owner's company. Returns their own browser. */
export async function addTeammate(
  page: Page,
  browser: Browser,
  name: string,
  timezoneId?: string,
) {
  const link = await invite(page, uniqueEmail('teammate'))
  const teammate = await newVisitor(browser, new URL(link).origin, timezoneId)
  await teammate.goto(link)
  await teammate.getByRole('link', { name: 'Create an account' }).click()
  await fillSignUp(teammate, name)
  await teammate.getByRole('button', { name: 'Accept invitation' }).click()
  await expect(teammate.getByRole('heading', { name: 'Home' })).toBeVisible()
  return teammate
}

/** Puts everyone in a company on all its jobs, without the dialog for it. */
export const shareJobs = (company: string) =>
  queryDatabase(
    'open',
    `insert into job_member (organization_id, job_id, user_id, role)
     select member.organization_id, job.id, member.user_id, 'full_access'
     from job join member using (organization_id)
     join organization on organization.id = organization_id
     where organization.name = $1
     on conflict do nothing`,
    [company],
  )

/** Adds a candidate on the open job's page. Ends on their application. */
export async function addCandidate(page: Page, name: string, pdf = false) {
  await page.getByRole('link', { name: 'Applicants', exact: true }).click()
  // In the header. An empty board can have a second one.
  await page.getByRole('button', { name: 'Add candidate' }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Full name').fill(name)
  const email = uniqueEmail('candidate')
  await dialog.getByLabel('Email').fill(email)
  if (pdf) {
    await dialog.getByLabel(/Resume/).setInputFiles({
      name: 'cv.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.7'),
    })
  }
  await dialog.getByRole('button', { name: 'Add candidate' }).click()
  await expect(page.getByRole('heading', { name })).toBeVisible()
  return email
}

/** The reason in the reject dialog. */
export const reasonField = (page: Page) =>
  page.getByRole('combobox', { name: 'Reason (optional)' })

/** Chooses a reason in the open reject dialog. */
export async function chooseReason(page: Page, name: string) {
  await reasonField(page).click()
  await page.getByRole('option', { name, exact: true }).click()
  await expect(reasonField(page)).toHaveValue(name)
}

/** The department in the job form. */
export const departmentField = (page: Page) =>
  page.getByRole('combobox', { name: 'Department' })

/** The location in the job form. */
export const locationField = (page: Page) =>
  page.getByRole('combobox', { name: 'Location' })

async function chooseIn(field: Locator, name: string) {
  await field.fill(name)
  // The one with this name, or the choice to add it.
  await field.page().getByRole('listbox').getByRole('option').last().click()
  await expect(field).toHaveValue(name)
}

/** Chooses a department in the job form, and adds it if it is new. */
export const chooseDepartment = (page: Page, name: string) =>
  chooseIn(departmentField(page), name)

/** The same for a location. */
export const chooseLocation = (page: Page, name: string) =>
  chooseIn(locationField(page), name)

/** The form for an email to the candidate, on the Emails tab. */
export const composer = (page: Page) =>
  page.getByRole('form', { name: 'New email' })

/** Opens a tab of the timeline on an application. */
export const openTab = (page: Page, name: 'Activity' | 'Notes' | 'Emails') =>
  page.getByRole('tab', { name }).click()

/** Opens the drawer of a stage on an application, and returns it. */
export async function openStage(page: Page, name: string) {
  await page
    .getByRole('group', { name: 'Stages', exact: true })
    .getByRole('button', { name, exact: true })
    .click()
  const drawer = page.getByRole('dialog', { name, exact: true })
  await expect(drawer).toBeVisible()
  // It slides in.
  await drawer.evaluate((box) =>
    Promise.all(box.getAnimations().map(({ finished }) => finished)),
  )
  return drawer
}

/** Presses Escape or goes back in the same moment that a question shows, which is
 * sooner than a test can, and before Radix gives the question the keys. Call it
 * before the click that asks, and wait for the answer after it. */
export const pressOnceAsked = (page: Page, press: 'Escape' | 'Back') =>
  page.evaluate(
    (key) =>
      new Promise<void>((resolve) => {
        new MutationObserver((_, observer) => {
          if (!document.querySelector('[role=alertdialog]')) return
          observer.disconnect()
          // Back becomes Escape too, once the browser has gone back.
          document.addEventListener('keydown', () => resolve(), { once: true })
          if (key === 'Back') window.history.back()
          else
            document.dispatchEvent(
              new KeyboardEvent('keydown', { key, cancelable: true }),
            )
        }).observe(document.body, { childList: true })
      }),
    press,
  )

/** Lets a question that closes fade out for as long as the test takes. */
export const holdFading = (page: Page) =>
  page.addStyleTag({
    content:
      '[role=alertdialog][data-state=closed] { animation-duration: 600s !important }',
  })

/** Closes the drawer of a stage, once its draft is saved. */
export async function closeStage(page: Page) {
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.locator('[data-stage-drawer]')).toHaveCount(0)
}

/** Creates a job with people in its stages. The first of each stage waits the
 * longest. Returns the address of its board. */
export async function createBoard(
  page: Page,
  title: string,
  people: Record<string, string[]>,
) {
  await createDraft(page, title, 'Work')
  const jobId = page.url().match(/jobs\/([0-9a-f-]{36})/)![1]!
  for (const [stage, names] of Object.entries(people)) {
    await queryDatabase(
      'open',
      `with people as (
         insert into candidate (organization_id, full_name, email)
         select job.organization_id, name, replace(name, ' ', '.') || '@example.com'
         from job, unnest(string_to_array($2, ',')) as name
         where job.id = $1
         returning id, organization_id, full_name
       )
       insert into application
         (organization_id, job_id, candidate_id, stage_id, origin, applied_at)
       select people.organization_id, stage.job_id, people.id, stage.id, 'sourced',
         now() - interval '9 days' + interval '1 minute'
           * array_position(string_to_array($2, ','), people.full_name)
       from people join stage on stage.job_id = $1 and stage.name = $3`,
      [jobId, names.join(','), stage],
    )
  }
  const board = `/dashboard/jobs/${jobId}/applicants`
  await page.goto(board)
  return board
}

/** The browser has no copy of what the page asked the server for. Back uses such
 * a copy only when the page asks before it has loaded, so look for it instead. */
export async function expectNoAnswersKept(page: Page) {
  const kept = await page.evaluate(async () => {
    const asked = performance
      .getEntriesByType('resource')
      .map(({ name }) => name)
      .filter((name) => name.includes('/_serverFn/'))
    const answers = await Promise.all(
      asked.map((url) =>
        fetch(url, { cache: 'only-if-cached', mode: 'same-origin' }).then(
          ({ ok }) => ok,
          () => false,
        ),
      ),
    )
    return { asked: asked.length, kept: answers.filter(Boolean).length }
  })
  expect(kept.asked).toBeGreaterThan(0)
  expect(kept.kept).toBe(0)
}

/** Lets the page save, but load nothing until the function it returns runs. */
export async function holdReload(page: Page) {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'GET') await held
    await route.continue()
  })
  return () => release()
}

/** Lets the page load, but save nothing until `release` or `fail`. That stays so
 * until the next call. */
export async function holdSending(page: Page) {
  const held = Promise.withResolvers<'continue' | 'abort'>()
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'GET') return route.fallback()
    await route[await held.promise]()
  })
  return {
    release: () => held.resolve('continue'),
    fail: () => held.resolve('abort'),
  }
}

/** Lets the server save the next request with this text in it, but loses its
 * answer: the connection breaks, or `answer` comes instead, made of the real
 * one. */
export async function loseAnswer(
  page: Page,
  text: string,
  answer?: (real: string) => { status: number; body: string },
) {
  let lost = false
  await page.route('**/_serverFn/**', async (route) => {
    const body = route.request().postDataBuffer()?.toString('latin1')
    if (lost || !body?.includes(text)) return route.fallback()
    lost = true
    const response = await route.fetch()
    if (!answer) return route.abort()
    await route.fulfill({ response, ...answer(await response.text()) })
  })
}

/** Reloads the data of the page, as when someone comes back to the browser tab. */
export const comeBack = (page: Page) =>
  page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  )

/** Lets no script load until the function that it returns is called. */
export async function holdScripts(page: Page) {
  const held = Promise.withResolvers<void>()
  await page.route('**/*.js', async (route) => {
    await held.promise
    await route.continue()
  })
  return async () => {
    held.resolve()
    await page.waitForLoadState()
    await page.unroute('**/*.js')
  }
}

/** The button of a filter above a table, which has its choices. */
export const filterChip = (page: Page, name: string) =>
  page
    .getByRole('group', { name: 'Filters' })
    .getByRole('button', { name: new RegExp(`^${name}(:|$)`) })

/** Adds a filter above a table, and leaves its choices open. */
export async function openNewFilter(page: Page, name: string) {
  await page.getByRole('button', { name: 'Add filter' }).click()
  await page.getByRole('menuitem', { name, exact: true }).click()
  await expect(filterChip(page, name)).toBeVisible()
  // Until then, there are two menus.
  await expect(page.getByRole('menu', { name: 'Add filter' })).toHaveCount(0)
}

/** Adds a filter with these choices. */
export async function addFilter(
  page: Page,
  name: string,
  ...choices: string[]
) {
  await openNewFilter(page, name)
  for (const choice of choices) {
    const item = page.getByRole('menuitemcheckbox', {
      name: choice,
      exact: true,
    })
    await item.click()
    await expect(item).toBeChecked()
  }
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(filterChip(page, name)).toBeFocused()
}

export const resetButton = (page: Page) =>
  page
    .getByRole('group', { name: 'Filters' })
    .getByRole('button', { name: 'Reset' })

/** On the apply form: the box that everyone who applies has to tick. */
export const agreeBox = (at: Page | FrameLocator) =>
  at.getByRole('checkbox', { name: /^I agree that/ })

/** In the privacy settings: for people who did not ask to be kept for longer. */
export const withoutConsent = (page: Page) =>
  page.getByRole('group', { name: 'Without consent' })

/** Types a number of days there. */
export async function keepFor(page: Page, days: string) {
  const period = withoutConsent(page)
  await period.getByRole('button', { name: 'Other' }).click()
  await period.getByRole('textbox', { name: 'Delete after' }).fill(days)
}

/** Asks before someone leaves while their application is being sent. */
export const leaveQuestion = (at: Page | FrameLocator) =>
  at.getByRole('alertdialog', { name: 'Your application is still being sent' })

/** Changes the status of someone on a board, without the timeline. */
export const setStatus = (board: string, name: string, status: string) =>
  queryDatabase(
    'open',
    `update application set status = $3 from candidate
     where candidate.id = candidate_id and job_id = $1 and full_name = $2`,
    [board.split('/')[3]!, name, status],
  )

/** Drags like a person does. Playwright's dragTo jumps in one move, which
 * starts no drag on this board. */
export async function drag(page: Page, from: Locator, to: Locator) {
  const start = (await from.boundingBox())!
  const end = (await to.boundingBox())!
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
  await page.mouse.down()
  await page.mouse.move(
    start.x + start.width / 2 + 20,
    start.y + start.height / 2 + 10,
    { steps: 5 },
  )
  await page.mouse.move(end.x + end.width / 2, end.y + 100, { steps: 10 })
  await page.mouse.up()
}

/** Keeps how far the last change of the focus by a script scrolled the page.
 * From the next page that loads on. */
export const watchFocus = (page: Page) =>
  page.addInitScript(() => {
    const { focus } = HTMLElement.prototype
    HTMLElement.prototype.focus = function (options) {
      const before = window.scrollY
      focus.call(this, options)
      document.documentElement.dataset.focusScrolled = String(
        window.scrollY - before,
      )
    }
  })

/** A place has the focus after `watchFocus`, with a whole outline around it, and
 * the page did not scroll for it. */
export async function expectConfirmedFocus(place: Locator) {
  await expect(place).toBeFocused()
  await expect(place.page().locator('html')).toHaveAttribute(
    'data-focus-scrolled',
    '0',
  )
  const outline = await place.evaluate((node) => {
    let box: Element | null = node
    // A table shows it on a box around it.
    while (box && getComputedStyle(box).outlineStyle !== 'solid') {
      box = box.parentElement
    }
    if (!box) return 'none'
    const { outlineWidth, outlineOffset } = getComputedStyle(box)
    const room = parseFloat(outlineWidth) + parseFloat(outlineOffset)
    const { left, right } = box.getBoundingClientRect()
    // What is around it and hides what does not fit.
    for (let at = box.parentElement; at; at = at.parentElement) {
      const isPage = at === document.documentElement
      if (!isPage && getComputedStyle(at).overflowX === 'visible') continue
      const edge = at.getBoundingClientRect()
      if (left - room < edge.left || right + room > edge.right) return 'cut off'
    }
    return outlineWidth
  })
  expect(outline).toBe('3px')
}

/** Serves one page of a company's own website, on another origin. */
export async function website(body: string) {
  const server = createServer((_, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    response.end(
      `<!doctype html><title>Company website</title><body>${body}</body>`,
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/`,
    [Symbol.dispose]: () => void server.close(),
  }
}

/** Whether the page's scripts have taken this part over. */
export const isHydrated = (part: Locator) =>
  part.evaluate((node) =>
    Object.keys(node).some((key) => key.startsWith('__react')),
  )

export const widget = (page: Page) =>
  page.frameLocator('iframe[title="Open jobs"]')

/** The iframe is exactly as tall as its content, so nothing scrolls inside. */
export async function expectToFit(frame: FrameLocator) {
  await expect
    .poll(() =>
      frame.locator('[data-embed]').evaluate((element) => ({
        // The last pixel may be rounded up.
        fits:
          Math.abs(element.getBoundingClientRect().height - innerHeight) < 2,
        scrolls: document.documentElement.scrollHeight > innerHeight,
      })),
    )
    .toEqual({ fits: true, scrolls: false })
}

/** The code that puts the widget on a website. */
export const script = (baseURL: string | undefined, attributes: string) =>
  `<script src="${baseURL}/embed.js?v=2" ${attributes} async></script>`

/** At 375px, with the start of the address in front of it still there. */
export async function expectSlugToFit(page: Page) {
  const address = page.getByRole('textbox', { name: 'Careers page address' })
  await page.setViewportSize({ width: 375, height: 720 })
  await address.fill('copperleaf-studio')
  const sizes = await address.evaluate((input: HTMLInputElement) => ({
    hidden: input.scrollWidth - input.clientWidth,
    before: input.previousElementSibling!.getBoundingClientRect().width,
    page: document.documentElement.scrollWidth,
  }))
  expect(sizes.hidden).toBeLessThanOrEqual(0)
  expect(sizes.before).toBeGreaterThan(80)
  expect(sizes.page).toBe(375)
}
