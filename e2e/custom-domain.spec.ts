import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  APIRequestContext,
  Browser,
  Locator,
  Page,
  Request,
} from '@playwright/test'
import {
  addTeammate,
  agreeBox,
  closeJob,
  comeBack,
  createDraft,
  expect,
  holdSending,
  newVisitor,
  png,
  publishJob,
  queryDatabase,
  script,
  shareDialog,
  signUpWithCompany,
  test,
  uniqueEmail,
  website,
  widget,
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
const hostHeading = (page: Page, hostname: string) =>
  section(page).getByRole('heading', { level: 3, name: hostname, exact: true })
/** Under "Your careers page", and with a verified domain. */
const openPage = (page: Page) =>
  page.getByRole('link', { name: 'Open page', exact: true })
const notYet = (page: Page) =>
  page.getByText(
    'Once your domain is verified, your careers page moves there, and the old address leads to it.',
  )
const shownAt = (page: Page, hostname: string) =>
  page.getByText(
    `Your careers page is at ${hostname}. The links that HirePug makes and its emails use this address, and the old address leads there.`,
  )

async function open(page: Page) {
  await page.goto('/settings/careers')
  await expect(section(page)).toBeVisible()
}

async function add(page: Page, hostname: string) {
  await field(page).fill(hostname)
  await button(page, 'Add domain').click()
}

/** `isShown`: whether the domain is verified, so that its page goes offline. */
async function remove(page: Page, hostname: string, isShown = false) {
  await button(page, `Remove ${hostname}`).click()
  const question = page.getByRole('alertdialog')
  await expect(question).toContainText(`Remove ${hostname}?`)
  await expect(question).toContainText(
    `${
      isShown
        ? `Your careers page is no longer shown at ${hostname}`
        : 'If it has been verified in the meantime, your careers page is no longer shown there'
    }, and links to it stop working. Its records no longer count. To use this domain again, you add it again and create a new TXT record.`,
  )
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
    await expect(hostHeading(page, host)).toBeFocused()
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
    await expect(openPage(page)).toHaveCount(1)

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
    const before = (await button(page, 'Check').boundingBox())!
    await button(page, 'Check').click()
    await expect(page.getByText(`${host} is verified.`)).toBeVisible()
    await expect(
      section(page).getByText('Verified', { exact: true }),
    ).toBeVisible()
    await expect(shownAt(page, host)).toBeVisible()
    await expect(notYet(page)).toHaveCount(0)
    expect((await button(page, 'Check').boundingBox())!.y).toBe(before.y)
    const expectLinks = async () => {
      await expect(openPage(page)).toHaveCount(2)
      const link = section(page).getByRole('link', { name: 'Open page' })
      await expect(link).toHaveAttribute('href', `https://${host}`)
      await expect(link).toHaveAttribute('target', '_blank')
    }
    await expectLinks()

    await setRecords({})
    await button(page, 'Check').click()
    await expect(noCname).toBeVisible()
    await expect(shownAt(page, host)).toBeVisible()
    await expect(
      section(page).getByText(/^We couldn't find your DNS records since/),
    ).toBeVisible()
    await expect(
      section(page).getByText('Verified', { exact: true }),
    ).toBeVisible()
    await expectLinks()

    await remove(page, host, true)
    await expect(field(page)).toHaveValue('')
    await expect(notYet(page)).toBeVisible()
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
    await expect(hostHeading(page, host)).toBeVisible()
    // Verified, both the page and the question have a longer text with it.
    await setRecords({
      [host]: { cname: [target] },
      [`_hirepug.${host}`]: { txt: [await txtValue(page)] },
    })
    await button(page, 'Check').click()
    await expect(shownAt(page, host)).toBeVisible()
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

  const title = (page: Page) =>
    page.getByRole('heading', { name: 'Careers domain' })
  const removedNote = (page: Page) =>
    page.locator('[data-sonner-toast]', { hasText: 'Domain removed' })
  /** Data that is less than a second old does not load again. */
  const comeBackUntil = (page: Page, shown: Locator) =>
    expect(async () => {
      await comeBack(page)
      await expect(shown).toBeVisible({ timeout: 500 })
    }).toPass()

  for (const width of [375, 1280]) {
    test(`after "Remove", the empty field is in sight and has the focus at ${width}px`, async ({
      page,
    }) => {
      const company = `Domain Next ${width}`
      await signUpWithCompany(page, 'Nell Owner', company)
      await page.setViewportSize({ width, height: 720 })
      await giveDomain(company, 'jobs.first.com')
      await open(page)

      const expectForm = async () => {
        await expect(field(page)).toBeFocused()
        await expect(title(page)).toBeInViewport({ ratio: 1 })
        await expect(field(page)).toBeInViewport({ ratio: 1 })
        expect((await title(page).boundingBox())!.y).toBeLessThan(80)
        await expect(removedNote(page)).toBeVisible()
        // It slides in.
        await removedNote(page).evaluate((note) =>
          Promise.all(note.getAnimations().map(({ finished }) => finished)),
        )
        const note = (await removedNote(page).boundingBox())!
        const { y, height } = (await field(page).boundingBox())!
        expect(y + height).toBeLessThan(note.y)
      }

      const scrollDown = (host: string) =>
        button(page, `Remove ${host}`).evaluate((node) =>
          node.scrollIntoView({ block: 'center' }),
        )
      await scrollDown('jobs.first.com')
      await remove(page, 'jobs.first.com', true)
      await expectForm()

      // With the keyboard alone, and a domain that is not verified.
      await page.keyboard.type('jobs.second.com')
      await page.keyboard.press('Enter')
      await expect(hostHeading(page, 'jobs.second.com')).toBeFocused()
      await expect(removedNote(page)).toHaveCount(0)
      await scrollDown('jobs.second.com')
      await button(page, 'Remove jobs.second.com').press('Enter')
      await expect(
        page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }),
      ).toBeFocused()
      await page.keyboard.press('Tab')
      await page.keyboard.press('Enter')
      await expectForm()
      await page.keyboard.type('jobs.third.com')
      await expect(field(page)).toHaveValue('jobs.third.com')
    })
  }

  for (const width of [375, 812]) {
    test(`after "Remove" in a very low window of ${width}px, the whole field is in sight`, async ({
      page,
    }) => {
      const company = `Domain Low ${width}`
      await signUpWithCompany(page, 'Lou Owner', company)
      await page.setViewportSize({ width, height: 375 })
      await giveDomain(company, `jobs.low${width}.com`)
      await open(page)
      await remove(page, `jobs.low${width}.com`, true)
      await expect(field(page)).toBeFocused()
      await expect(field(page)).toBeInViewport({ ratio: 1 })
      await expect(removedNote(page)).toBeVisible()
      await expect(field(page)).toBeInViewport({ ratio: 1 })
    })
  }

  const failReloads = (page: Page) =>
    page.route('**/_serverFn/**', (route) =>
      route.request().method() === 'GET' ? route.abort() : route.continue(),
    )
  const notUpdated = (page: Page) =>
    page.getByText(/This page could not be updated\./)

  for (const focus of ['nothing', 'another button', '"Remove"'] as const) {
    test(`after a "Remove" whose reload failed, newer data moves nothing with the focus on ${focus}`, async ({
      page,
    }) => {
      const company = `Domain Late ${focus.replace(/\W/g, '')}`
      const host = `jobs.late${focus.length}.com`
      await signUpWithCompany(page, 'Lia Owner', company)
      await page.setViewportSize({ width: 375, height: 720 })
      await giveDomain(company, host)
      await open(page)
      await failReloads(page)
      await remove(page, host, true)
      await expect(notUpdated(page)).toBeVisible({ timeout: 20_000 })
      const removeButton = button(page, `Remove ${host}`)
      await expect(removeButton).toBeFocused()
      await page.unroute('**/_serverFn/**')

      const other = button(page, 'Copy link').first()
      if (focus !== '"Remove"') {
        await page.evaluate(() => {
          if (document.activeElement instanceof HTMLElement)
            document.activeElement.blur()
          window.scrollTo(0, 40)
        })
      }
      if (focus === 'another button')
        await other.evaluate((node) => node.focus({ preventScroll: true }))
      await comeBackUntil(page, notYet(page))
      await expect(field(page)).toHaveCount(1)
      await expect(field(page)).not.toBeFocused()
      if (focus === 'another button') await expect(other).toBeFocused()
      else if (focus === 'nothing') {
        await expect(page.locator('body')).toBeFocused()
      } else {
        // It went away, so what is left around it has the focus.
        await expect(
          section(page).getByRole('group', { name: 'Careers domain' }),
        ).toBeFocused()
      }
      if (focus !== '"Remove"')
        expect(await page.evaluate(() => window.scrollY)).toBe(40)
    })
  }

  for (const anchoring of ['auto', 'none']) {
    test(`at 375px, a check that verifies leaves the buttons in place, with overflow-anchor ${anchoring}`, async ({
      page,
    }) => {
      const company = `Domain Keeps Its Place ${anchoring}`
      const host = `jobs.${anchoring}place.com`
      await signUpWithCompany(page, 'Pia Owner', company)
      await page.setViewportSize({ width: 375, height: 720 })
      await open(page)
      await add(page, host)
      await expect(section(page).getByText('Pending')).toBeVisible()
      await setRecords({
        [host]: { cname: [target] },
        [`_hirepug.${host}`]: { txt: [await txtValue(page)] },
      })
      await page.evaluate((value) => {
        document.documentElement.style.setProperty('overflow-anchor', value)
      }, anchoring)
      const places = async () => {
        const [link, check, removal] = await Promise.all(
          [
            openPage(page).first(),
            button(page, 'Check'),
            button(page, `Remove ${host}`),
          ].map(async (part) => (await part.boundingBox())!),
        )
        return { link: link!.y, check: check!.y, remove: removal!.y }
      }
      await button(page, 'Check').evaluate((node) =>
        node.scrollIntoView({ block: 'center' }),
      )
      const before = await places()
      await button(page, 'Check').click()
      await expect(page.getByText(`${host} is verified.`)).toBeVisible()
      await expect(openPage(page)).toHaveCount(2)
      const after = await places()
      // What is above them did get another height.
      expect(Math.abs(after.link - before.link)).toBeGreaterThan(5)
      expect(Math.abs(after.check - before.check)).toBeLessThanOrEqual(1)
      expect(Math.abs(after.remove - before.remove)).toBeLessThanOrEqual(1)
    })
  }

  test('a message after a check whose reload failed stays beside the newer data that it is about', async ({
    page,
  }) => {
    const company = 'Domain Unread'
    const host = 'jobs.unread.com'
    await signUpWithCompany(page, 'Uma Owner', company)
    await open(page)
    await add(page, host)
    await expect(section(page).getByText('Pending')).toBeVisible()
    await setRecords({
      [host]: { cname: [target] },
      [`_hirepug.${host}`]: { txt: [await txtValue(page)] },
    })
    const verified = page.getByText(`${host} is verified.`)
    const badge = (name: string) =>
      section(page).getByText(name, { exact: true })
    await failReloads(page)
    await button(page, 'Check').click()
    await expect(notUpdated(page)).toBeVisible({ timeout: 20_000 })
    await expect(verified).toBeVisible()
    await expect(badge('Pending')).toBeVisible()
    await page.unroute('**/_serverFn/**')
    await comeBackUntil(page, badge('Verified'))
    await expect(notUpdated(page)).toHaveCount(0)
    await expect(verified).toBeVisible()

    // And a check that finds something wrong.
    await setRecords({})
    const missing = page.getByText(`No CNAME record found for ${host}.`)
    const note = page.getByText(/^We couldn't find your DNS records since/)
    await failReloads(page)
    await button(page, 'Check').click()
    await expect(notUpdated(page)).toBeVisible({ timeout: 20_000 })
    await expect(missing).toBeVisible()
    await page.unroute('**/_serverFn/**')
    await comeBackUntil(page, note)
    await expect(notUpdated(page)).toHaveCount(0)
    await expect(missing).toBeVisible()

    // Newer data that says something else comes first.
    await failReloads(page)
    await button(page, 'Check').click()
    await expect(notUpdated(page)).toBeVisible({ timeout: 20_000 })
    await expect(missing).toBeVisible()
    await queryDatabase(
      'billing',
      `update custom_domain set status = 'pending', verified_at = null,
         failing_since = null, last_checked_at = now() where hostname = $1`,
      [host],
    )
    await page.unroute('**/_serverFn/**')
    await comeBackUntil(page, badge('Pending'))
    await expect(missing).toHaveCount(0)
  })

  test('a job that still loads while its link changes never shows the old one', async ({
    page,
  }) => {
    const company = 'Domain Ahead'
    const host = 'jobs.ahead.com'
    await signUpWithCompany(page, 'Aya Owner', company)
    const usual = await publishJob(page, 'Runner')
    const id = await jobId(company, 'Runner')
    await open(page)
    await add(page, host)
    await expect(section(page).getByText('Pending')).toBeVisible()
    await setRecords({
      [host]: { cname: [target] },
      [`_hirepug.${host}`]: { txt: [await txtValue(page)] },
    })
    const jobLink = page.getByRole('link', { name: /^Runner/ }).first()
    const post = page.getByRole('link', { name: 'View job post', exact: true })

    /** Answers the first request for the job only once `release` runs, with what
     * was true when it was asked, and none after the second. */
    const holdFirst = async () => {
      const held = Promise.withResolvers<void>()
      let count = 0
      await page.route('**/_serverFn/**', async (route) => {
        const request = route.request()
        // Of the requests that load a page, `getJob` alone has just the id.
        const isJob =
          request.method() === 'GET' &&
          decodeURIComponent(request.url()).includes(id) &&
          (await route.fetch().then((answer) => answer.text())).includes(
            '/runner',
          )
        if (!isJob) return route.fallback()
        count += 1
        if (count > 2) return
        const response = await route.fetch()
        if (count === 1) await held.promise
        await route.fulfill({ response })
      })
      return { asked: () => count, release: () => held.resolve() }
    }

    // Loading ahead, while the person stays on this page.
    const ahead = await holdFirst()
    await jobLink.hover()
    await expect.poll(ahead.asked).toBe(1)
    await button(page, 'Check').click()
    await expect(page.getByText(`${host} is verified.`)).toBeVisible()
    await expect.poll(ahead.asked).toBe(2)
    ahead.release()
    await jobLink.click()
    await expect(post).toHaveAttribute('href', `https://${host}/runner`)
    await page.unroute('**/_serverFn/**')

    // Opened, and still loading when the answer comes.
    await open(page)
    const removal = await holdSending(page)
    await remove(page, host, true)
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    const opened = await holdFirst()
    await jobLink.click()
    await expect.poll(opened.asked).toBe(1)
    removal.release()
    await expect(post).toHaveAttribute('href', usual)
    await expect(removedNote(page)).toBeVisible()
    opened.release()
    await expect(post).toHaveAttribute('href', usual)
  })

  test('only an own "Remove" that worked moves the page, and nobody is pulled back', async ({
    page,
  }) => {
    const company = 'Domain Stays'
    const host = 'jobs.stays.com'
    await signUpWithCompany(page, 'Sten Owner', company)
    await page.setViewportSize({ width: 375, height: 720 })
    await giveDomain(company, host)
    await open(page)
    const removeButton = button(page, `Remove ${host}`)
    await removeButton.evaluate((node) =>
      node.scrollIntoView({ block: 'center' }),
    )

    const failing = await holdSending(page)
    await remove(page, host, true)
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await expect(title(page)).not.toBeInViewport()
    failing.fail()
    await expect(page.getByText(/HirePug could not be reached/)).toBeVisible()
    await expect(removeButton).toHaveAttribute('aria-disabled', 'false')
    await expect(removeButton).toBeFocused()
    await expect(removeButton).toBeInViewport()
    await expect(title(page)).not.toBeInViewport()
    await page.unroute('**/_serverFn/**')

    // A teammate removes it.
    await queryDatabase(
      'billing',
      'delete from custom_domain where hostname = $1',
      [host],
    )
    await comeBackUntil(page, notYet(page))
    await expect(field(page)).toHaveCount(1)
    await expect(field(page)).not.toBeFocused()
    await expect(title(page)).not.toBeInViewport()

    // The person goes on to another part of the page.
    await giveDomain(company, host)
    await open(page)
    const elsewhere = await holdSending(page)
    await remove(page, host, true)
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    const other = page.getByRole('button', { name: 'Copy link' }).last()
    await other.focus()
    await expect(other).toBeInViewport()
    elsewhere.release()
    await expect(field(page)).toHaveCount(1)
    await expect(removedNote(page)).toBeVisible()
    await expect(other).toBeFocused()
    await expect(other).toBeInViewport()
    await page.unroute('**/_serverFn/**')

    // And to another page.
    await giveDomain(company, host)
    await open(page)
    const left = await holdSending(page)
    await remove(page, host, true)
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await page.getByRole('link', { name: 'Home' }).click()
    await expect(page).toHaveTitle(/^Home/)
    left.release()
    await expect(removedNote(page)).toBeVisible()
    await expect(page).toHaveURL(/dashboard$/)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
  })

  test('the message after a check goes once newer data says something else', async ({
    page,
  }) => {
    const company = 'Domain Newer'
    const host = 'jobs.newer.com'
    await signUpWithCompany(page, 'Nia Owner', company)
    const id = await giveDomain(company, host)
    await setRecords({
      [host]: { cname: [target] },
      [`_hirepug.${host}`]: { txt: ['hirepug-verification=code'] },
    })
    await open(page)
    /** A later check, and someone who comes back to the tab. */
    const change = async (year: number, failingSince: string) => {
      await queryDatabase(
        'billing',
        `update custom_domain set failing_since = ${failingSince},
           last_checked_at = $2::timestamptz where id = $1`,
        [id, `${year}-05-05T12:00Z`],
      )
      await comeBackUntil(
        page,
        section(page).getByText(new RegExp(`^Last checked .*${year}`)),
      )
    }
    const verified = page.getByText(`${host} is verified.`)
    const missing = page.getByText(`No CNAME record found for ${host}.`)
    const note = page.getByText(/^We couldn't find your DNS records since/)

    await button(page, 'Check').click()
    await expect(verified).toBeVisible()
    await change(2021, 'null')
    await expect(verified).toBeVisible()
    await change(2022, 'now()')
    await expect(note).toBeVisible()
    await expect(verified).toHaveCount(0)
    await expect(
      section(page).getByText('Verified', { exact: true }),
    ).toBeVisible()

    await setRecords({})
    await button(page, 'Check').click()
    await expect(missing).toBeVisible()
    await change(2023, 'failing_since')
    await expect(missing).toBeVisible()
    await change(2024, 'null')
    await expect(note).toHaveCount(0)
    await expect(missing).toHaveCount(0)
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

/** Gives a company a verified domain, and returns its id. Browsers open every
 * name under `localhost` on this computer. */
async function giveDomain(company: string, hostname: string) {
  const [domain] = await queryDatabase<{ id: string }>(
    'billing',
    `insert into custom_domain (organization_id, hostname, code, status, verified_at)
     select id, $2, 'code', 'verified', now() from organization where name = $1
     returning id`,
    [company, hostname],
  )
  return domain!.id
}

/** The status of an address on another hostname of the same server. */
const statusOn = async (
  request: APIRequestContext,
  host: string,
  path: string,
  headers: Record<string, string> = {},
) => {
  const response = await request.get(withDomains + path, {
    headers: { Host: host, ...headers },
    maxRedirects: 0,
  })
  return response.status()
}

/** Uploads a logo, and returns its address. */
async function addLogo(page: Page) {
  await page.goto('/settings/organization')
  await page
    .getByLabel('Logo file')
    .setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: png })
  const src = await page
    .getByRole('img', { name: 'Your logo' })
    .getAttribute('src')
  return src!
}

/** Applies for the open job. Returns the email address. */
async function apply(page: Page, name: string) {
  const email = uniqueEmail('domain')
  await page.getByLabel('Full name').fill(name)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel(/Resume/).setInputFiles({
    name: 'cv.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7\nresume'),
  })
  await agreeBox(page).check()
  // Faster than any person, the form counts as spam.
  await page.waitForTimeout(3000)
  await button(page, 'Send application').click()
  return email
}

async function jobId(company: string, title: string) {
  const [job] = await queryDatabase<{ id: string }>(
    'billing',
    `select job.id from job
     join organization on organization.id = job.organization_id
     where organization.name = $1 and job.title = $2`,
    [company, title],
  )
  return job!.id
}

test.describe('on a verified careers domain', () => {
  test.use({ baseURL: withDomains })

  test('a visitor finds a job and applies, and the team gets it', async ({
    page,
    browser,
  }) => {
    await signUpWithCompany(page, 'Vera Owner', 'Domain Shown')
    await addLogo(page)
    const usual = await publishJob(page, 'Juggler')
    expect(usual).toBe(`${withDomains}/jobs/domain-shown/juggler`)
    await giveDomain('Domain Shown', 'jobs.shown.localhost')
    const own = 'http://jobs.shown.localhost:3105'

    const visitor = await newVisitor(browser)
    const answer = await visitor.goto(own)
    expect(answer?.status()).toBe(200)
    expect(answer?.headers()['x-frame-options']).toBe('DENY')
    await expect(
      visitor.getByRole('heading', { name: 'Jobs at Domain Shown' }),
    ).toBeVisible()
    const logo = visitor.getByRole('banner').locator('img')
    await expect
      .poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBe(1)
    const canonical = visitor.locator('link[rel="canonical"]')
    await expect(canonical).toHaveAttribute(
      'href',
      'https://jobs.shown.localhost',
    )
    await visitor
      .getByRole('link', { name: /Juggler/ })
      .last()
      .click()
    await expect(visitor).toHaveURL(`${own}/juggler`)
    await expect(canonical).toHaveAttribute(
      'href',
      'https://jobs.shown.localhost/juggler',
    )
    await visitor.getByRole('link', { name: 'All jobs' }).click()
    await expect(visitor).toHaveURL(`${own}/`)
    await visitor.goBack()
    await visitor.reload()
    await visitor.getByRole('banner').getByRole('link').click()
    await expect(visitor).toHaveURL(`${own}/`)

    await visitor.goto(`${own}/juggler`)
    await apply(visitor, 'Jo Juggler')
    await expect(
      visitor.getByRole('heading', { name: 'Thank you for applying' }),
    ).toBeVisible()
    await expect(visitor).toHaveURL(`${own}/juggler?applied=true`)
    await visitor.getByRole('link', { name: 'See all jobs' }).click()
    await expect(visitor).toHaveURL(`${own}/`)

    await page.goto('/dashboard/candidates')
    await expect(page.getByText('Jo Juggler').first()).toBeVisible()
  })

  test('a form that is open while the domain is removed says so, and keeps what was typed', async ({
    page,
    browser,
  }) => {
    const company = 'Domain Gone'
    const host = 'jobs.gone.localhost'
    await signUpWithCompany(page, 'Gil Owner', company)
    await publishJob(page, 'Glazier')
    const visitor = await newVisitor(browser)
    // Emails are not delivered here, so the page would leave this form out.
    await visitor.route(`http://${host}:3105/glazier`, async (route) => {
      const response = await route.fetch()
      const body = await response.text()
      expect(body).toContain('canEmailLink:!1')
      await route.fulfill({
        response,
        body: body.replace('canEmailLink:!1', 'canEmailLink:!0'),
      })
    })
    const removeDomain = () =>
      queryDatabase(
        'billing',
        'delete from custom_domain where hostname = $1',
        [host],
      )
    const gone = 'This page is no longer available at this address.'

    await giveDomain(company, host)
    await visitor.goto(`http://${host}:3105/glazier`)
    await removeDomain()
    const email = await apply(visitor, 'Gwen Glass')
    await expect(visitor.getByText(gone)).toBeVisible()
    await expect(visitor.getByLabel('Full name')).toHaveValue('Gwen Glass')
    await expect(visitor.getByLabel('Email')).toHaveValue(email)
    await expect(visitor.getByLabel(/Resume/)).toHaveValue(/cv\.pdf$/)
    expect(
      await queryDatabase(
        'billing',
        'select 1 from candidate where email = $1',
        [email],
      ),
    ).toEqual([])

    await giveDomain(company, host)
    await visitor.goto(`http://${host}:3105/glazier`)
    await button(visitor, 'Email me this link').click()
    await removeDomain()
    const mine = visitor.getByLabel('Email address')
    await mine.fill('gwen@example.com')
    await mine.press('Enter')
    await expect(visitor.getByText(gone)).toBeVisible()
    await expect(mine).toHaveValue('gwen@example.com')

    await visitor.unroute(`http://${host}:3105/glazier`)
    const answer = await visitor.goto(`http://${host}:3105/glazier`)
    expect(answer?.status()).toBe(404)
    expect(await answer?.text()).toBe('Not found')
  })

  test('every link uses it, and the usual addresses lead there', async ({
    page,
    browser,
    request,
  }) => {
    await signUpWithCompany(page, 'Lina Owner', 'Domain Links')
    await createDraft(page, 'Secret', 'Not yet')
    await publishJob(page, 'Past')
    await closeJob(page)
    await expect(page.getByText('Job closed')).toBeVisible()
    await publishJob(page, 'Baker')
    const usual = `${withDomains}/jobs/domain-links`
    // Opened before the move, and sent after it.
    const early = await newVisitor(browser)
    await early.goto(`${usual}/baker`)
    await giveDomain('Domain Links', 'jobs.links.localhost')
    const own = 'https://jobs.links.localhost'
    const answer = async (path: string, Host = 'localhost:3105') => {
      const response = await request.get(withDomains + path, {
        headers: { Host },
        maxRedirects: 0,
      })
      const { location, 'cache-control': cache } = response.headers()
      return {
        status: response.status(),
        location,
        cache,
        text: await response.text(),
      }
    }

    await createDraft(page, 'Pilot', 'Join us')
    await button(page, 'Publish job').click()
    const share = shareDialog(page)
    await expect(share).toContainText(`${own}/pilot`)
    for (const name of ['Share on X', 'Share on LinkedIn']) {
      await expect(share.getByRole('link', { name })).toHaveAttribute(
        'href',
        new RegExp(encodeURIComponent(`${own}/pilot`)),
      )
    }
    await page.keyboard.press('Escape')
    await expect(
      page.getByRole('link', { name: 'View job post', exact: true }),
    ).toHaveAttribute('href', `${own}/pilot`)
    await page.goto('/settings/careers')
    await expect(openPage(page)).toHaveCount(2)
    for (const link of await openPage(page).all())
      await expect(link).toHaveAttribute('href', own)

    for (const [path, address] of [
      ['/', own],
      ['/pilot', `${own}/pilot`],
    ] as const) {
      const { text } = await answer(path, 'jobs.links.localhost:3105')
      expect(text).toContain(`<link rel="canonical" href="${address}"`)
      expect(text).toContain(`<meta property="og:url" content="${address}"`)
      expect(text.includes('application/ld+json')).toBe(path !== '/')
      expect(text).not.toContain(usual)
    }
    for (const [path, address] of [
      ['', own],
      ['/pilot', `${own}/pilot`],
    ] as const) {
      const { status, text } = await answer(`/embed/domain-links${path}`)
      expect(status).toBe(200)
      expect(text).toContain(`<link rel="canonical" href="${address}"`)
    }
    const { text: sitemap } = await answer(
      '/sitemap.xml',
      'jobs.links.localhost:3105',
    )
    expect(
      [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map(([, url]) => url).sort(),
    ).toEqual([own, `${own}/baker`, `${own}/pilot`])
    for (const feed of ['jobs.json', 'jobs.xml']) {
      const { status, text } = await answer(`/api/public/domain-links/${feed}`)
      expect(status).toBe(200)
      expect(text).toContain(`${own}/pilot`)
      expect(text).not.toContain(usual)
    }
    using site = await website(
      script(withDomains, 'data-org="domain-links" data-open="new-tab"'),
    )
    const visitor = await newVisitor(browser)
    await visitor.goto(site.url)
    await expect(
      widget(visitor).getByRole('link', { name: /Pilot/ }).last(),
    ).toHaveAttribute('href', `${own}/pilot`)

    for (const [path, there] of [
      ['?source=x', '/?source=x'],
      ['/pilot?source=x', '/pilot?source=x'],
      ['/sitemap.xml', '/sitemap.xml'],
      ['/past', '/past'],
    ] as const) {
      expect(await answer(`/jobs/domain-links${path}`), path).toMatchObject({
        status: 301,
        location: own + there,
        cache: 'no-store',
      })
    }
    // Browsers have no certificate for the address with HTTPS.
    await visitor.goto('http://jobs.links.localhost:3105/past')
    await expect(
      visitor.getByRole('heading', { name: 'Page not found' }),
    ).toBeVisible()
    await expect(
      visitor.getByRole('link', { name: 'See jobs at Domain Links' }),
    ).toBeVisible()
    const draft = `/jobs/domain-links/${await jobId('Domain Links', 'Secret')}`
    expect((await page.goto(draft))?.status()).toBe(200)
    await expect(page.getByText('Preview. This job is a draft')).toBeVisible()

    await apply(early, 'Early Bird')
    await expect(
      early.getByRole('heading', { name: 'Thank you for applying' }),
    ).toBeVisible()
  })

  test('the texts about the address follow the domain, and removing it brings the usual address back', async ({
    page,
    request,
  }) => {
    await signUpWithCompany(page, 'Tess Owner', 'Domain Texts')
    await publishJob(page, 'Tailor')
    const host = 'jobs.texts.localhost'
    const usual = `${withDomains}/jobs/domain-texts`
    await giveDomain('Domain Texts', host)
    expect(
      await statusOn(request, 'localhost:3105', '/jobs/domain-texts'),
    ).toBe(301)

    await page.goto('/settings/organization')
    const address = page.getByLabel('Careers page address')
    await expect(address).toHaveAccessibleDescription(
      `Candidates see your careers page at ${host}. This address leads there.`,
    )
    await expect(address).toHaveValue('domain-texts')
    await address.fill('new-texts')
    await expect(address).toHaveAccessibleDescription(
      `Your page stays at ${host}. Links to localhost:3105/jobs/domain-texts, your widget code and your job feed addresses will stop working.`,
    )
    await address.fill('!')
    await expect(address).toHaveAccessibleDescription(
      'Add at least one letter or number.',
    )
    await address.fill('api')
    await expect(address).toHaveAccessibleDescription(
      'This address is reserved.',
    )
    await button(page, 'Discard').click()

    // From page to page without a new load: nothing old is copied.
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    const copied = async () => {
      await page.getByRole('link', { name: 'Home' }).click()
      await button(page, 'Copy link').click()
      return page.evaluate(() => navigator.clipboard.readText())
    }
    expect(await copied()).toBe(`https://${host}`)
    await page.getByRole('link', { name: 'Settings' }).click()
    await page.getByRole('link', { name: 'Careers page' }).click()
    await expect(shownAt(page, host)).toBeVisible()
    await expect(openPage(page).first()).toHaveAttribute(
      'href',
      `https://${host}`,
    )
    await remove(page, host, true)
    await expect(notYet(page)).toBeVisible()
    await expect(openPage(page)).toHaveAttribute('href', usual)
    expect(await copied()).toBe(usual)

    expect((await page.goto(usual))?.status()).toBe(200)
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      usual,
    )
    await page.goto('/settings/organization')
    await expect(address).toHaveAccessibleDescription(
      'Share this link with candidates.',
    )
  })

  test('nothing else is there, also for someone who is signed in', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Nell Owner', 'Domain Only')
    const host = 'jobs.only.localhost'
    const own = `http://${host}:3105`
    await giveDomain('Domain Only', host)
    await createDraft(page, 'Drafted', 'Not yet')
    await publishJob(page, 'Closed')
    await closeJob(page)
    await expect(page.getByText('Job closed')).toBeVisible()
    // The requests below carry the session. HirePug does not look at it there.
    const session = await page.request.get('/api/auth/get-session')
    expect(await session.text()).toContain('Nell Owner')
    for (const path of [
      `/${await jobId('Domain Only', 'Drafted')}`,
      `/${await jobId('Domain Only', 'Closed')}`,
      '/closed',
      '/dashboard',
      '/settings/team',
      '/sign-in',
      '/jobs/domain-only',
      '/embed/domain-only',
      '/domain-only',
      '/api/auth/get-session',
      '/api/public/domain-only/jobs.json',
      '/api/health',
      `/api/internal/domain-check?domain=${host}`,
      '/%252e%252e/%252e%252e/dashboard',
    ]) {
      expect(await statusOn(page.request, `${host}:3105`, path), path).toBe(404)
    }

    expect((await page.goto(`${own}/gone`))?.status()).toBe(404)
    await page.waitForLoadState('networkidle')
    await expect(
      page.getByRole('heading', { name: 'Page not found' }),
    ).toBeVisible()
    const link = page.getByRole('link')
    await expect(link).toHaveCount(1)
    await expect(link).toHaveAccessibleName('See jobs at Domain Only')
    await link.click()
    await expect(page).toHaveURL(`${own}/`)
    await expect(page.getByText('No open jobs right now')).toBeVisible()
    expect((await page.goto(`${own}/jobs/design-intern`))?.status()).toBe(404)
    await page.waitForLoadState('networkidle')
    await expect(link).toHaveCount(1)
    await expect(link).toHaveAccessibleName('See jobs at Domain Only')
    await link.click()
    await expect(page).toHaveURL(`${own}/`)
  })

  test('nothing of another company is there, also not by calling the server', async ({
    page,
    browser,
  }) => {
    await signUpWithCompany(page, 'Ada Owner', 'Domain Mine')
    await publishJob(page, 'Baker')
    const domain = await giveDomain('Domain Mine', 'jobs.mine.localhost')
    const host = 'jobs.mine.localhost:3105'
    const own = `http://${host}`

    const other = await newVisitor(browser, withDomains)
    await signUpWithCompany(other, 'Bea Owner', 'Domain Theirs')
    const logo = await addLogo(other)
    await publishJob(other, 'Spy')
    const [baker, spy] = [
      await jobId('Domain Mine', 'Baker'),
      await jobId('Domain Theirs', 'Spy'),
    ]

    const visitor = await newVisitor(browser)
    expect((await visitor.goto(`${own}/spy`))?.status()).toBe(404)
    await expect(
      visitor.getByRole('link', { name: 'See jobs at Domain Mine' }),
    ).toBeVisible()
    expect((await visitor.goto(`${own}/${spy}`))?.status()).toBe(404)
    expect(await statusOn(page.request, 'localhost:3105', logo)).toBe(200)
    expect(await statusOn(page.request, host, logo)).toBe(404)

    /** The two that a visitor's browser sends between the pages. */
    const asked = async (list: string, title: string) => {
      const calls = new Set<string>()
      const gather = (request: Request) => {
        if (request.method() === 'GET' && request.url().includes('/_serverFn/'))
          calls.add(request.url())
      }
      visitor.on('request', gather)
      await visitor.goto(list)
      await visitor
        .getByRole('link', { name: new RegExp(title) })
        .last()
        .click()
      await expect(
        visitor.getByRole('heading', { name: title, exact: true }),
      ).toBeVisible()
      const all = visitor.getByRole('link', { name: 'All jobs' })
      await all.click()
      await expect(all).toHaveCount(0)
      visitor.off('request', gather)
      return [...calls].map((url) => url.replace(/^.*(?=\/_serverFn)/, ''))
    }
    const asOnPage = { Host: host, Origin: own, 'X-Tsr-ServerFn': 'true' }
    const replay = (path: string) =>
      visitor.request.get(withDomains + path, { headers: asOnPage })
    const ours = await asked(own, 'Baker')
    expect(ours).toHaveLength(2)
    for (const path of ours) {
      const answer = await replay(path)
      expect(answer.status()).toBe(200)
      expect(await answer.text()).toContain('Baker')
    }
    const theirs = await asked(`${withDomains}/jobs/domain-theirs`, 'Spy')
    expect(theirs).toHaveLength(2)
    for (const path of theirs) {
      // Start sends this with status 200, as on the app's own hostname.
      const answer = await (await replay(path)).text()
      expect(answer).toContain('isNotFound')
      expect(answer).not.toMatch(/Spy|Domain Theirs|"result"/)
    }

    // A server function of the app, also with another spelling of its address.
    await open(page)
    const check = await requestOf(page, domain, button(page, 'Check').click())
    for (const base of ['/_serverFn/', '/%5FserverFn/']) {
      const path = new URL(check.url()).pathname.replace('/_serverFn/', base)
      const answer = await page.request.post(withDomains + path, {
        headers: {
          ...asOnPage,
          'Content-Type': check.headers()['content-type']!,
        },
        data: check.postData()!,
      })
      expect(answer.status(), base).toBe(404)
      expect(await answer.text(), base).toBe('Not found')
    }

    // An application to their job.
    await visitor.goto(`${own}/baker`)
    await visitor.evaluate(`{
      const { set } = FormData.prototype
      FormData.prototype.set = function (name, value) {
        set.call(this, name, value === '${baker}' ? '${spy}' : value)
      }
    }`)
    const email = await apply(visitor, 'Sly Spy')
    await expect(
      visitor.getByText('This job is no longer accepting applications.'),
    ).toBeVisible()
    expect(
      await queryDatabase(
        'billing',
        'select 1 from candidate where email = $1',
        [email],
      ),
    ).toEqual([])
  })
})

test.describe('where careers domains are on', () => {
  test.use({ baseURL: withDomains })

  test('a hostname without a verified domain shows nothing', async ({
    page,
    request,
  }) => {
    await signUpWithCompany(page, 'Una Owner', 'Domain Unknown')
    await open(page)
    const host = 'jobs.unknown.localhost'
    await add(page, host)
    await expect(section(page).getByText('Pending')).toBeVisible()
    const own = `${host}:3105`
    const ask = (domain: string, ip: string) =>
      statusOn(
        request,
        // As the proxy does, by an internal name.
        'hirepug:3105',
        `/api/internal/domain-check?domain=${domain}`,
        { 'X-Forwarded-For': ip },
      )
    const [ip, otherIp] = [1, 2].map(
      () => `2001:db8:${crypto.randomUUID().slice(0, 4)}::1`,
    ) as [string, string]
    expect(await statusOn(request, own, '/')).toBe(404)
    expect(await statusOn(request, own, '/api/health')).toBe(200)
    expect(await ask(host, ip)).toBe(404)

    await setRecords({
      [host]: { cname: [target] },
      [`_hirepug.${host}`]: { txt: [await txtValue(page)] },
    })
    await button(page, 'Check').click()
    await expect(page.getByText(`${host} is verified.`)).toBeVisible()
    expect(await statusOn(request, own, '/')).toBe(200)
    expect(await statusOn(request, own, '/api/health')).toBe(404)

    expect(await ask('jobs.nobody.localhost', ip)).toBe(404)
    for (let n = 2; n < 100; n++) await ask(`made-up-${n}.example.com`, ip)
    expect(await ask('jobs.nobody.localhost', ip)).toBe(429)
    expect(await ask('jobs.nobody.localhost', otherIp)).toBe(404)
    for (const name of [host, 'Jobs.Unknown.LOCALHOST.']) {
      expect(await ask(name, ip)).toBe(200)
    }

    await remove(page, host, true)
    await expect(field(page)).toBeVisible()
    expect(await statusOn(request, own, '/')).toBe(404)
    expect(await ask(host, otherIp)).toBe(404)
  })
})

test('where careers domains are off, every hostname is the app', async ({
  request,
}) => {
  const get = (path: string) =>
    request.get(path, { headers: { Host: 'jobs.nobody.localhost:3100' } })
  expect((await get('/sign-in')).status()).toBe(200)
  expect((await get('/api/health')).status()).toBe(200)
  const check = await get('/api/internal/domain-check?domain=jobs.acme.com')
  expect(check.status()).toBe(404)
  expect(await check.text()).toBe('Not found')
})
