import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Page, Request } from '@playwright/test'
import {
  addTeammate,
  expect,
  newVisitor,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

// Careers domains are on for this server only. Its fake DNS reads this file.
const withDomains = 'http://localhost:3105'
const records = join(tmpdir(), 'hirepug-e2e-billing', 'dns.json')
const target = 'sites.hirepug.example'

type Records = Record<
  string,
  { cname?: string[]; txt?: string[]; fails?: boolean }
>

async function setRecords(now: Records) {
  await mkdir(join(records, '..'), { recursive: true })
  await writeFile(records, JSON.stringify(now))
}

const section = (page: Page) =>
  page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Careers domain' }),
  })
const field = (page: Page) => page.getByLabel('Domain', { exact: true })
const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const notYet = (page: Page) =>
  page.getByText("Your careers page isn't shown at your own domain yet.")

async function open(page: Page) {
  await page.goto('/settings/careers')
  await expect(section(page)).toBeVisible()
}

async function add(page: Page, hostname: string) {
  await field(page).fill(hostname)
  await button(page, 'Add domain').click()
}

async function remove(page: Page, hostname: string) {
  await button(page, `Remove ${hostname}`).click()
  const question = page.getByRole('alertdialog')
  await expect(question).toContainText(`Remove ${hostname}?`)
  await question.getByRole('button', { name: 'Remove' }).click()
}

/** The value of the TXT record, as the page shows it. */
const txtValue = (page: Page) =>
  section(page)
    .getByText(/^hirepug-verification=/)
    .innerText()

/** The request for a server function that a press sends. */
async function requestOf(page: Page, text: string, press: Promise<void>) {
  const [request] = await Promise.all([
    page.waitForRequest(
      (sent) =>
        sent.method() === 'POST' &&
        sent.url().includes('/_serverFn/') &&
        (sent.postData() ?? '').includes(text),
    ),
    press,
  ])
  return request
}

/** Sends such a request again, as who is signed in on `page`. */
const sendAgain = (page: Page, request: Request, server: string) =>
  page.request.post(server + new URL(request.url()).pathname, {
    headers: {
      Origin: server,
      'Content-Type': request.headers()['content-type']!,
      'X-Tsr-ServerFn': 'true',
    },
    data: request.postData()!,
  })

test.describe('where careers domains are on', () => {
  test.use({ baseURL: withDomains })

  test('an owner adds, checks and removes a domain, and the audit log says so', async ({
    page,
  }) => {
    await setRecords({})
    await signUpWithCompany(page, 'Dora Owner', 'Domain Flow')
    await open(page)
    await expect(notYet(page)).toBeVisible()
    for (const [hostname, problem] of [
      ['', 'Enter a hostname, such as jobs.acme.com.'],
      ['192.0.2.1', 'Enter a hostname, such as jobs.acme.com.'],
      ['flow.com', 'A bare domain is not supported.'],
      ['localhost', 'This address belongs to HirePug itself.'],
      [target, 'This address belongs to HirePug itself.'],
    ] as const) {
      await add(page, hostname)
      await expect(field(page)).toHaveAccessibleDescription(
        new RegExp(problem.replaceAll('.', '\\.')),
      )
      await expect(field(page)).toBeFocused()
    }

    const host = 'jobs.flow.com'
    await add(page, 'https://Jobs.Flow.com/')
    await expect(section(page).getByText('Pending')).toBeVisible()
    await expect(section(page).getByText(host, { exact: true })).toHaveCount(2)
    await expect(
      section(page).getByText(host, { exact: true }).first(),
    ).toBeFocused()
    await expect(section(page).getByText(target)).toBeVisible()
    await expect(section(page).getByText(`_hirepug.${host}`)).toBeVisible()
    await expect(notYet(page)).toBeVisible()
    const value = await txtValue(page)

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await button(page, 'Copy the value of the TXT record').click()
    await expect(
      button(page, 'Copied the value of the TXT record'),
    ).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      value,
    )

    const noCname = page.getByText(`No CNAME record found for ${host}.`)
    const wrongTxt = page.getByText(
      `The TXT record at _hirepug.${host} is missing or has another value.`,
    )
    await button(page, 'Check').click()
    await expect(noCname).toBeVisible()
    await expect(wrongTxt).toBeVisible()
    await expect(section(page).getByText('Not verified')).toBeVisible()

    // The message goes, and the rest stays as it was.
    await setRecords({ [host]: { fails: true } })
    await button(page, 'Check').click()
    await expect(
      page.getByText("We couldn't look up your DNS just now. Try again."),
    ).toBeVisible()
    await expect(noCname).toBeHidden()
    await expect(section(page).getByText('Not verified')).toBeVisible()

    await setRecords({
      [host]: { cname: [`${target}.`] },
      [`_hirepug.${host}`]: { txt: [value] },
    })
    await button(page, 'Check').click()
    await expect(page.getByText(`${host} is verified.`)).toBeVisible()
    await expect(
      section(page).getByText('Verified', { exact: true }),
    ).toBeVisible()
    await expect(notYet(page)).toBeVisible()

    await setRecords({})
    await button(page, 'Check').click()
    await expect(noCname).toBeVisible()
    await expect(
      section(page).getByText(/^We couldn't find your DNS records since/),
    ).toBeVisible()
    await expect(
      section(page).getByText('Verified', { exact: true }),
    ).toBeVisible()

    await remove(page, host)
    await expect(field(page)).toHaveValue('')
    await add(page, host)
    await expect(section(page).getByText('Pending')).toBeVisible()
    expect(await txtValue(page)).not.toBe(value)
    // The new one has not been copied.
    await expect(button(page, 'Copy the value of the TXT record')).toBeVisible()

    await page.goto('/settings/audit')
    await expect(
      page.getByText('exports and changes to the careers domain. Only owners'),
    ).toBeVisible()
    await button(page, 'Careers domain').click()
    await expect(page.locator('tbody tr')).toHaveText(
      ['Added', 'Removed', 'Verified', 'Added'].map(
        (did) => new RegExp(`Dora Owner.*${did} the careers domain ${host}`),
      ),
    )
  })

  test('the button waits for the answer, which is said also on another page', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Wes Owner', 'Domain Wait')
    await open(page)
    await add(page, 'jobs.wait.com')
    await expect(section(page).getByText('Pending')).toBeVisible()
    let checks = 0
    let answer = () => {}
    await page.route('**/_serverFn/**', async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      checks += 1
      await new Promise<void>((resolve) => {
        answer = resolve
      })
      await route.continue()
    })
    await button(page, 'Check').click()
    const waiting = button(page, 'Checking…')
    await expect(waiting).toBeVisible()
    await waiting.click({ force: true })
    await page.getByRole('link', { name: 'Departments' }).click()
    await expect(page).toHaveURL(/departments/)
    await expect(button(page, 'Add department')).toBeVisible()
    answer()
    await expect(
      page.getByText(/No CNAME record found for jobs\.wait\.com\./),
    ).toBeVisible()
    await expect(page).toHaveURL(/departments/)
    expect(checks).toBe(1)
  })

  test('a check that fails after the page was left says so once', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Gus Owner', 'Domain Left')
    await open(page)
    await add(page, 'jobs.left.com')
    await expect(section(page).getByText('Pending')).toBeVisible()
    let answer = () => {}
    await page.route('**/_serverFn/**', async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      await new Promise<void>((resolve) => {
        answer = resolve
      })
      await route.abort()
    })
    await button(page, 'Check').click()
    await expect(button(page, 'Checking…')).toBeVisible()
    await page.getByRole('link', { name: 'Departments' }).click()
    await expect(button(page, 'Add department')).toBeVisible()
    answer()
    const said = page.getByText(/HirePug could not be reached/)
    await expect(said.first()).toBeVisible()
    await expect(said).toHaveCount(1)
  })

  test('a failed press says so, and keeps what was typed', async ({ page }) => {
    await signUpWithCompany(page, 'Fay Owner', 'Domain Fails')
    await open(page)
    await page.route('**/_serverFn/**', (route) =>
      route.request().method() === 'POST' ? route.abort() : route.continue(),
    )
    const unreachable = section(page).getByText(/HirePug could not be reached/)
    await add(page, 'jobs.fails.com')
    await expect(unreachable).toBeVisible()
    await expect(field(page)).toHaveValue('jobs.fails.com')
    page.once('dialog', (question) => question.dismiss())
    await page.getByRole('link', { name: 'Departments' }).click()
    await expect(page).toHaveURL(/careers/)
    await expect(field(page)).toHaveValue('jobs.fails.com')
    await page.unroute('**/_serverFn/**')
    await button(page, 'Add domain').click()
    await expect(section(page).getByText('Pending')).toBeVisible()
    await page.route('**/_serverFn/**', (route) =>
      route.request().method() === 'POST' ? route.abort() : route.continue(),
    )
    await button(page, 'Check').click()
    await expect(unreachable).toBeVisible()
    await expect(section(page).getByText('Pending')).toBeVisible()
  })

  test('a hostname of 60 letters fits on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 720 })
    await signUpWithCompany(page, 'Lena Owner', 'Domain Long')
    await open(page)
    const host = `${'careers'.repeat(6)}-and-jobs.example.com`
    expect(host.length).toBeGreaterThanOrEqual(60)
    await add(page, host)
    await button(page, 'Check').click()
    await expect(page.getByText(`for ${host}.`)).toBeVisible()
    await button(page, `Remove ${host}`).click()
    await expect(page.getByRole('alertdialog')).toBeVisible()
    for (const box of ['html', '[role=alertdialog]']) {
      const { scrollWidth, clientWidth } = await page
        .locator(box)
        .evaluate((element) => ({
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        }))
      expect(scrollWidth, box).toBeLessThanOrEqual(clientWidth)
    }
  })

  test('a member cannot add, check or remove a domain, also not by calling the server', async ({
    page,
    browser,
  }) => {
    await signUpWithCompany(page, 'Mona Owner', 'Domain Members')
    const member = await addTeammate(page, browser, 'Max Member')
    await member.goto('/settings/careers')
    await expect(
      member.getByText('Only owners and admins can do this.'),
    ).toBeVisible()
    await expect(section(member)).toHaveCount(0)

    await open(page)
    const host = 'jobs.members.com'
    const added = await requestOf(page, host, add(page, host))
    await expect(section(page).getByText('Pending')).toBeVisible()
    const checked = await requestOf(page, '', button(page, 'Check').click())
    await expect(section(page).getByText('Not verified')).toBeVisible()
    for (const request of [added, checked]) {
      const answer = await sendAgain(member, request, withDomains)
      expect(answer.status()).toBe(403)
      expect(await answer.text()).toContain('Only owners and admins')
    }
    const removed = await requestOf(page, '', remove(page, host))
    await expect(field(page)).toBeVisible()
    await add(page, host)
    await expect(section(page).getByText('Pending')).toBeVisible()
    expect((await sendAgain(member, removed, withDomains)).status()).toBe(403)
  })

  test('a read-only company can only remove its domain', async ({ page }) => {
    await signUpWithCompany(page, 'Rita Owner', 'Domain Lapsed')
    await open(page)
    const host = 'jobs.lapsed.com'
    await add(page, host)
    await expect(section(page).getByText('Pending')).toBeVisible()
    await queryDatabase(
      'billing',
      `update subscription set trial_ends_at = now() - interval '1 minute'
       where organization_id = (select id from organization where name = $1)`,
      ['Domain Lapsed'],
    )
    const readOnly = section(page).getByText(
      'This account is read-only until an owner chooses a plan.',
    )
    await button(page, 'Check').click()
    await expect(readOnly).toBeVisible()
    await remove(page, host)
    await expect(field(page)).toBeVisible()
    await add(page, host)
    await expect(readOnly).toBeVisible()
  })
})

/** The three requests, as an owner sends them where domains are on. */
async function requestsOfOwner(browser: Browser) {
  const page = await newVisitor(browser, withDomains)
  await signUpWithCompany(page, 'Nora Owner', 'Domain Requests')
  await open(page)
  const host = 'jobs.requests.com'
  const added = await requestOf(page, host, add(page, host))
  await expect(section(page).getByText('Pending')).toBeVisible()
  const checked = await requestOf(page, '', button(page, 'Check').click())
  await expect(section(page).getByText('Not verified')).toBeVisible()
  const removed = await requestOf(page, '', remove(page, host))
  await expect(field(page)).toBeVisible()
  return [added, checked, removed]
}

test('where careers domains are off, there is no trace of them', async ({
  page,
  browser,
}) => {
  const requests = await requestsOfOwner(browser)
  await signUpWithCompany(page, 'Otto Owner', 'Domain Off')
  await page.goto('/settings/careers')
  await expect(
    page.getByRole('heading', { name: 'Your careers page' }),
  ).toBeVisible()
  await expect(section(page)).toHaveCount(0)
  for (const request of requests) {
    const answer = await sendAgain(page, request, 'http://localhost:3100')
    expect(answer.status()).toBe(404)
  }
  await queryDatabase(
    'open',
    `insert into audit_log (organization_id, type)
     select id, 'csv_exported' from organization where name = $1`,
    ['Domain Off'],
  )
  await page.goto('/settings/audit')
  await expect(
    page.getByText(/deletions and exports\. Only owners can see this\./),
  ).toBeVisible()
  await expect(button(page, 'Exports')).toBeVisible()
  await expect(button(page, 'Careers domain')).toHaveCount(0)
})
