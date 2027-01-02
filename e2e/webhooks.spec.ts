import type { Locator, Page } from '@playwright/test'
import {
  addTeammate,
  createCompany,
  expect,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const path = '/settings/webhooks'
const url = 'https://tools.example.com/hooks/hirepug'

const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const toast = (page: Page, text: string) =>
  page.locator('[data-sonner-toast]').getByText(text, { exact: true })
const rows = (page: Page) =>
  page.getByRole('list', { name: 'Webhooks' }).getByRole('listitem')
const address = (page: Page) => page.getByLabel('Address')
const secretOf = (page: Page) => page.locator('code', { hasText: 'whsec_' })
const activeSwitch = (page: Page, of = url) =>
  page.getByRole('switch', { name: `Active: ${of}` })

async function open(page: Page) {
  await page.goto(path)
  await expect(page.getByRole('heading', { name: 'Webhooks' })).toBeVisible()
}

/** Adds one and returns its secret. */
async function add(page: Page, to = url) {
  await button(page, 'Add webhook').click()
  await address(page).fill(to)
  await button(page, 'Add webhook').click()
  await expect(secretOf(page)).toBeVisible()
  const secret = await secretOf(page).innerText()
  await button(page, 'Done').click()
  return secret
}

const queued = async (company: string) =>
  (
    await queryDatabase<{ type: string }>(
      'open',
      `select (data->>'body')::jsonb->>'type' as type
       from pgboss.job join webhook_endpoint on webhook_endpoint.id::text = data->>'webhookId'
       join organization on organization.id = organization_id
       where pgboss.job.name = 'webhook' and organization.name = $1`,
      [company],
    )
  ).map(({ type }) => type)

const insertWebhooks = (company: string, count: number) =>
  queryDatabase(
    'open',
    `insert into webhook_endpoint (organization_id, url, secret, events)
     select id, 'https://example.com/' || n, 'x', '{application.created}'
     from organization, generate_series(1, $2::int) n where name = $1`,
    [company, String(count)],
  )

test('an owner adds, edits, tests, switches off and deletes a webhook', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Hooked Up')
  const answers: string[] = []
  page.on('response', async (response) => {
    if (response.url().includes('/_serverFn/'))
      answers.push(await response.text().catch(() => ''))
  })
  await open(page)
  await expect(page.getByText('No webhooks yet')).toBeVisible()

  // What is wrong stands at both fields, and what was typed stays.
  await button(page, 'Add webhook').click()
  await expect(address(page)).toBeFocused()
  await address(page).fill('http://tools.example.com')
  const boxes = page.getByRole('checkbox')
  await expect(boxes).toHaveCount(4)
  for (const box of await boxes.all()) {
    await expect(box).toBeChecked()
    await box.uncheck()
  }
  await button(page, 'Add webhook').click()
  await expect(
    page.getByText('Enter an address that starts with https://.'),
  ).toBeVisible()
  await expect(page.getByText('Choose at least one event.')).toBeVisible()
  await expect(address(page)).toBeFocused()
  await expect(address(page)).toHaveValue('http://tools.example.com')

  await address(page).fill(url)
  await page.getByLabel('Someone is hired').check()
  await page.keyboard.press('Enter')
  await expect(secretOf(page)).toBeVisible()
  await expect(rows(page)).toHaveCount(1)
  await expect(page.getByText("You won't see this again.")).toBeVisible()
  const secret = await secretOf(page).innerText()
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await button(page, 'Copy secret').click()
  await expect(toast(page, 'Copied the secret')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(secret)
  await button(page, 'Done').click()
  await expect(button(page, 'Add webhook')).toBeFocused()

  answers.length = 0
  await page.reload()
  await expect(rows(page)).toContainText('Someone is hired')
  await expect(rows(page)).not.toContainText('Someone is rejected')
  expect(await page.content()).not.toContain(secret)

  await button(page, `Edit ${url}`).click()
  await expect(address(page)).toHaveValue(url)
  await page.getByLabel('Someone is rejected').check()
  await button(page, 'Save').click()
  await expect(toast(page, 'Webhook saved')).toBeVisible()
  await expect(button(page, `Edit ${url}`)).toBeFocused()
  await expect(rows(page)).toContainText('Someone is rejected')
  await button(page, `Edit ${url}`).click()
  await button(page, 'Cancel').click()
  await expect(button(page, `Edit ${url}`)).toBeFocused()

  const sendTest = button(page, `Send test event to ${url}`)
  await sendTest.click()
  await expect(
    toast(page, 'Test event queued. Check your receiver.'),
  ).toBeVisible()
  expect(await queued('Hooked Up')).toEqual(['ping'])

  await activeSwitch(page).click()
  await expect(toast(page, 'Webhook switched off')).toBeVisible()
  await expect(sendTest).toBeDisabled()
  expect(await queued('Hooked Up')).toEqual([])
  await page.reload()
  await expect(activeSwitch(page)).not.toBeChecked()
  // `press` does not wait for a page that has just loaded, where it is still off.
  await expect(activeSwitch(page)).toBeEnabled()
  await activeSwitch(page).press('Space')
  await expect(toast(page, 'Webhook switched on')).toBeVisible()
  await expect(activeSwitch(page)).toBeChecked()
  await expect(sendTest).toBeEnabled()

  await button(page, `Delete ${url}`).click()
  const question = page.getByRole('alertdialog')
  await expect(question).toContainText(url)
  await question.getByRole('button', { name: 'Delete' }).click()
  await expect(toast(page, 'Webhook deleted')).toBeVisible()
  await expect(page.getByText('No webhooks yet')).toBeVisible()
  expect(answers.join()).not.toContain(secret)
})

test('a save that fails keeps what was typed, and leaving asks first', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Unhooked')
  await open(page)
  await button(page, 'Add webhook').click()
  await address(page).fill(url)
  await page.context().setOffline(true)
  await button(page, 'Add webhook').click()
  await expect(page.getByRole('alert')).not.toBeEmpty()
  await expect(address(page)).toHaveValue(url)
  await page.context().setOffline(false)

  const privacy = page.getByRole('link', { name: 'Privacy' })
  page.once('dialog', (dialog) => dialog.dismiss())
  await privacy.click()
  await expect(address(page)).toHaveValue(url)

  // Someone who leaves while it is saved hears that the secret is lost.
  let release = () => {}
  const held = new Promise<void>((done) => (release = done))
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'POST') await held
    await route.continue()
  })
  await button(page, 'Add webhook').click()
  await expect(button(page, 'Add webhook')).toBeDisabled()
  await privacy.click()
  await expect(page).toHaveURL('/settings/privacy')
  release()
  await expect(
    page.getByText(/You left before the secret of your new webhook was shown/),
  ).toBeVisible()
  await expect(page).toHaveURL('/settings/privacy')
  await page.getByRole('link', { name: 'Webhooks', exact: true }).click()
  await expect(rows(page)).toHaveCount(1)
  await expect(secretOf(page)).toHaveCount(0)
})

const leaveQuestion = 'You have unsaved changes. Leave without saving?'
const settings = (page: Page, name: string) =>
  page
    .getByRole('navigation', { name: 'Settings', exact: true })
    .getByRole('link', { name, exact: true })

/** Answers what the browser asks, with "Cancel" until `leave`. */
function watchQuestions(page: Page) {
  const asked: string[] = []
  const answer = { leave: false }
  page.on('dialog', (dialog) => {
    asked.push(dialog.type() === 'confirm' ? dialog.message() : dialog.type())
    return answer.leave ? dialog.accept() : dialog.dismiss()
  })
  return { asked, answer }
}

/** Opens the page from another one, and adds a webhook up to its secret. */
async function addUpToSecret(page: Page) {
  await settings(page, 'Webhooks').click()
  await button(page, 'Add webhook').click()
  await address(page).fill(url)
  await button(page, 'Add webhook').click()
  await expect(secretOf(page)).toBeVisible()
}

test('leaving asks first while the new secret is not copied', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Secret First')
  await createCompany(page, 'Secret Second')
  await page.goto('/settings/privacy', { waitUntil: 'networkidle' })
  await addUpToSecret(page)
  const secret = await secretOf(page).innerText()
  const { asked, answer } = watchQuestions(page)
  const expectAsked = async (...questions: string[]) => {
    await expect.poll(() => asked).toEqual(questions)
    asked.length = 0
    await expect(page).toHaveURL(path)
    await expect(secretOf(page)).toHaveText(secret)
  }
  const signOut = async () => {
    await page.getByRole('button', { name: /account menu$/ }).click()
    await page.getByRole('menuitem', { name: 'Sign out' }).click()
  }

  await settings(page, 'Privacy').click()
  await expectAsked(leaveQuestion)
  await page.evaluate(() => window.history.back())
  await expectAsked(leaveQuestion)
  await signOut()
  await expectAsked(leaveQuestion)
  await page.getByRole('button', { name: /Switch organization/ }).click()
  await page.getByRole('menuitem', { name: 'Secret First' }).click()
  await expectAsked(leaveQuestion)
  await page.evaluate(() => window.location.reload())
  await expectAsked('beforeunload')
  await page.close({ runBeforeUnload: true })
  await expectAsked('beforeunload')

  // A copy that fails does not count.
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error('No copy'))
  })
  await button(page, 'Copy secret').click()
  await expect(toast(page, 'No copy')).toBeVisible()
  await settings(page, 'Privacy').click()
  await expectAsked(leaveQuestion)
  // Nor does the box to copy from, as over plain HTTP.
  await page.evaluate(() =>
    Object.defineProperty(window, 'isSecureContext', { value: false }),
  )
  await button(page, 'Copy secret').click()
  await expectAsked('prompt')
  await settings(page, 'Privacy').click()
  await expectAsked(leaveQuestion)

  answer.leave = true
  await settings(page, 'Privacy').click()
  await expect(page).toHaveURL('/settings/privacy')
  expect(asked).toEqual([leaveQuestion])
  asked.length = 0
  await addUpToSecret(page)
  await signOut()
  await expect(page).toHaveURL('/sign-in')
  expect(asked).toEqual([leaveQuestion])
})

test('leaving asks nothing once the new secret is copied, or after "Done"', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Secret Copied')
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/settings/privacy', { waitUntil: 'networkidle' })
  const { asked } = watchQuestions(page)
  const leave = async () => {
    await settings(page, 'Privacy').click()
    await expect(page).toHaveURL('/settings/privacy')
    expect(asked).toEqual([])
  }
  await addUpToSecret(page)
  await button(page, 'Copy secret').click()
  await expect(toast(page, 'Copied the secret')).toBeVisible()
  await leave()
  await addUpToSecret(page)
  await button(page, 'Done').click()
  await leave()

  // That one was copied says nothing about the next one.
  await addUpToSecret(page)
  await button(page, 'Copy secret').click()
  await expect(toast(page, 'Copied the secret')).toBeVisible()
  await button(page, 'Done').click()
  await add(page, 'https://other.example.com')
  await button(page, 'Add webhook').click()
  await address(page).fill(url)
  await button(page, 'Add webhook').click()
  await expect(secretOf(page)).toBeVisible()
  await settings(page, 'Privacy').click()
  await expect.poll(() => asked).toEqual([leaveQuestion])
  await expect(secretOf(page)).toBeVisible()
})

test('the eleventh test event in ten minutes is refused', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Eleven Tests')
  await insertWebhooks('Eleven Tests', 2)
  await queryDatabase(
    'open',
    `insert into application_attempt (ip)
     select 'test-event:' || id from organization, generate_series(1, 9)
     where name = $1`,
    ['Eleven Tests'],
  )
  await open(page)
  await button(page, 'Send test event to https://example.com/1').click()
  await expect(
    toast(page, 'Test event queued. Check your receiver.'),
  ).toBeVisible()
  const other = button(page, 'Send test event to https://example.com/2')
  await other.click()
  await expect(
    toast(
      page,
      'Too many test events in a short time. Try again in a few minutes.',
    ),
  ).toBeVisible()
  await expect(other).toBeEnabled()
  expect(await queued('Eleven Tests')).toEqual(['ping'])
})

test('the eleventh webhook is refused', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Eleven Hooks')
  await insertWebhooks('Eleven Hooks', 9)
  await open(page)
  await expect(rows(page)).toHaveCount(9)
  await button(page, 'Add webhook').click()
  await address(page).fill(url)
  // A teammate is faster.
  await insertWebhooks('Eleven Hooks', 1)
  await button(page, 'Add webhook').click()
  const refusal = page.getByText('You can have up to 10 webhooks.')
  await expect(refusal).toBeVisible()
  await expect(address(page)).toHaveValue(url)
  await button(page, 'Cancel').click()
  await page.reload()
  await expect(rows(page)).toHaveCount(10)
  await expect(refusal).toBeVisible()
  await expect(button(page, 'Add webhook')).toHaveCount(0)
})

const phone = { width: 375, height: 667 }
const wide = { width: 1280, height: 900 }
const message = (page: Page) => page.locator('[data-sonner-toast]')
const secretBox = (page: Page) => page.locator('[data-show-whole]')
const scrollY = (page: Page) => page.evaluate(() => window.scrollY)
const boxOf = async (locator: Locator) => {
  const { x, y, width, height } = (await locator.boundingBox())!
  return { left: x, right: x + width, top: y, bottom: y + height }
}

/** All of the secret is in the window and above the message, and can be pressed. */
async function expectWholeSecret(page: Page, text: string) {
  await expect(toast(page, text)).toBeVisible()
  await expect(secretBox(page).getByText('This is the secret')).toBeVisible()
  await expect(secretBox(page).locator('p:has(strong)')).toBeFocused()
  for (const part of [
    secretBox(page),
    secretOf(page),
    button(page, 'Copy secret'),
    button(page, 'Done'),
  ])
    await expect(part).toBeInViewport({ ratio: 1 })
  // It slides in from below.
  await expect
    .poll(
      async () =>
        (await boxOf(message(page))).top -
        (await boxOf(secretBox(page))).bottom,
    )
    .toBeGreaterThanOrEqual(0)
  await button(page, 'Copy secret').click({ trial: true })
  await button(page, 'Done').click({ trial: true })
  await expect(message(page)).toHaveCount(1)
}

for (const [size, name] of [
  [phone, 'a phone'],
  [wide, 'a computer'],
] as const)
  for (const count of [0, 6])
    test(`the new secret is all in sight on ${name}, after ${count} webhooks`, async ({
      page,
    }) => {
      const company = `Secret Sight ${size.width} ${count}`
      await signUpWithCompany(page, 'Olga Owner', company)
      await insertWebhooks(company, count)
      await page.setViewportSize(size)
      await open(page)
      await button(page, 'Add webhook').click()
      await address(page).fill(url)
      await button(page, 'Add webhook').click()
      await expectWholeSecret(page, 'Webhook added')
      const place = await scrollY(page)
      if (size === wide && count === 0) expect(place).toBe(0)
      // It does not jump back when the message goes.
      await expect(message(page)).toHaveCount(0, { timeout: 10_000 })
      expect(await scrollY(page)).toBe(place)
      await expect(secretBox(page)).toBeInViewport({ ratio: 1 })
    })

test('the new secret is above a message that stays', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Secret Stays')
  await insertWebhooks('Secret Stays', 3)
  await page.setViewportSize(phone)
  await open(page)
  await button(page, 'Add webhook').click()
  await address(page).fill(url)
  // The webhook is saved, and then the list cannot be loaded.
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'GET' ? route.abort() : route.continue(),
  )
  await button(page, 'Add webhook').click()
  await expect(secretBox(page)).toBeVisible({ timeout: 20_000 })
  await expectWholeSecret(
    page,
    'Webhook added. This page could not be updated. Reload it to see the change.',
  )
  const place = await scrollY(page)
  await button(page, 'Close message').click()
  await expect(message(page)).toHaveCount(0)
  expect(await scrollY(page)).toBe(place)
})

test('a low window shows the start of the new secret', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Secret Low')
  await insertWebhooks('Secret Low', 3)
  await page.setViewportSize({ width: 375, height: 260 })
  await open(page)
  await button(page, 'Add webhook').click()
  await address(page).fill(url)
  await button(page, 'Add webhook').click()
  await expect(toast(page, 'Webhook added')).toBeVisible()
  await expect
    .poll(async () => Math.abs((await boxOf(secretBox(page))).top))
    .toBeLessThan(1)
})

test('the switch is below a long address on a phone, and beside it on a computer', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Switch Line')
  const long = `https://tools.example.com/${'a'.repeat(124)}`
  await open(page)
  await add(page, long)
  const row = rows(page)
  const label = row.locator('label')
  const text = row.getByText(long, { exact: true })
  const events = row.getByText('Someone is hired')
  const edit = button(page, `Edit ${long}`)

  await page.setViewportSize(phone)
  const line = await boxOf(row)
  const place = await boxOf(label)
  expect((await boxOf(text)).right - (await boxOf(text)).left).toBe(
    line.right - line.left,
  )
  expect(place.top).toBeGreaterThanOrEqual((await boxOf(events)).bottom)
  expect(place.bottom).toBeLessThanOrEqual((await boxOf(edit)).top)
  expect(place.bottom - place.top).toBeGreaterThanOrEqual(44)
  // "Active" and "Edit" start below the address.
  const padding = (of: Locator) =>
    of.evaluate((one) => parseFloat(getComputedStyle(one).paddingLeft))
  expect(place.left + (await padding(label))).toBe(line.left)
  expect((await boxOf(edit)).left + (await padding(edit))).toBe(line.left)
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375)

  // With the keyboard. The outline is inside the label, which is in sight.
  await activeSwitch(page, long).focus()
  await page.keyboard.press('Space')
  await expect(toast(page, 'Webhook switched off')).toBeVisible()
  await expect(activeSwitch(page, long)).not.toBeChecked()
  await expect(label).toHaveCSS('outline-style', 'solid')
  await expect(label).toHaveCSS('outline-offset', '-3px')
  await expect(label).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Space')
  await expect(toast(page, 'Webhook switched on')).toBeVisible()
  await expect(activeSwitch(page, long)).toBeChecked()
  await page.keyboard.press('Tab')
  await expect(edit).toBeFocused()

  for (const width of [640, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    const beside = await boxOf(label)
    expect(beside.left).toBeGreaterThan((await boxOf(text)).right)
    expect(beside.top).toBeLessThan((await boxOf(text)).bottom)
    expect(beside.right).toBe((await boxOf(row)).right)
  }
})

test('the outline around the events has room, and moves nothing', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Roomy Events')
  await insertWebhooks('Roomy Events', 1)
  await open(page)
  const events = page.getByRole('group', { name: 'Send an event when' })
  const parts = events.locator('legend, label, input')
  for (const size of [phone, wide])
    for (const [opener, save] of [
      ['Add webhook', 'Add webhook'],
      ['Edit https://example.com/1', 'Save'],
    ] as const) {
      await page.setViewportSize(size)
      await button(page, opener).click()
      await address(page).fill(url)
      for (const box of await page.getByRole('checkbox').all())
        await box.uncheck()
      /** Where each part is in the form. */
      const places = () =>
        parts.evaluateAll((all) =>
          all.map((one) => {
            const { x, y } = one.getBoundingClientRect()
            const form = one.closest('form')!.getBoundingClientRect()
            return [x - form.x, y - form.y]
          }),
        )
      const before = await places()
      await button(page, save).focus()
      await page.keyboard.press('Enter')
      await expect(events).toBeFocused()
      await expect(events).toHaveCSS('outline-style', 'solid')
      expect(await places()).toEqual(before)
      const { room, sides, isWide } = await events.evaluate((fieldset) => {
        const { outlineOffset, outlineWidth } = getComputedStyle(fieldset)
        const edge = parseFloat(outlineOffset)
        const box = fieldset.getBoundingClientRect()
        const { scrollWidth, clientWidth } = document.documentElement
        return {
          room: [...fieldset.querySelectorAll('legend, label, input, p')].map(
            (part) => {
              const { left, right, top, bottom } = part.getBoundingClientRect()
              return Math.min(
                left - box.left + edge,
                box.right + edge - right,
                top - box.top + edge,
                box.bottom + edge - bottom,
              )
            },
          ),
          sides: Math.min(
            box.left - edge - parseFloat(outlineWidth),
            clientWidth - box.right - edge - parseFloat(outlineWidth),
          ),
          isWide: scrollWidth > clientWidth,
        }
      })
      expect(Math.min(...room)).toBeGreaterThanOrEqual(6)
      expect(sides).toBeGreaterThanOrEqual(0)
      expect(isWide).toBe(false)
      await button(page, 'Cancel').click()
    }
})

test('a long address fits on a phone', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Long Hooks')
  const long = `https://tools.example.com/${'a'.repeat(150)}`
  await open(page)
  await add(page, long)
  await expect(rows(page)).toHaveCount(1)
  const isWide = () =>
    page.evaluate(() => {
      const { scrollWidth, clientWidth } = document.documentElement
      return scrollWidth > clientWidth
    })
  await page.setViewportSize({ width: 375, height: 667 })
  expect(await isWide()).toBe(false)
  await button(page, `Edit ${long}`).click()
  await expect(address(page)).toBeFocused()
  expect(await isWide()).toBe(false)
  await button(page, 'Cancel').click()
  await button(page, `Delete ${long}`).click()
  const question = (await page.getByRole('alertdialog').boundingBox())!
  expect(question.width).toBeLessThan(375)
  expect(await isWide()).toBe(false)
})

test('a member cannot see, add, change, test or delete webhooks, an admin can', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Hook Rights')
  const member = await addTeammate(page, browser, 'Mia Member')
  await open(page)
  await add(page)

  const closed = await member.goto(path)
  expect(closed!.status()).toBe(403)
  await expect(
    member.getByText('Only owners and admins can do this.'),
  ).toBeVisible()
  await member.goto('/dashboard')

  /** What the owner does, with the session of the member. */
  const refused = async (act: () => Promise<void>, method = 'POST') => {
    const sent = page.waitForRequest(
      (request) =>
        request.url().includes('/_serverFn/') && request.method() === method,
    )
    await act()
    const request = await sent
    const {
      cookie: _,
      'x-page-person': __,
      ...headers
    } = await request.allHeaders()
    const answer = await member.request.fetch(request.url(), {
      method,
      headers: Object.fromEntries(
        Object.entries(headers).filter(
          ([name]) => !name.startsWith(':') && name !== 'content-length',
        ),
      ),
      data: request.postData() ?? undefined,
    })
    expect(answer.status()).toBe(403)
    expect(await answer.text()).toContain('Only owners and admins')
  }
  await refused(async () => {
    await button(page, 'Add webhook').click()
    await address(page).fill('https://second.example.com')
    await button(page, 'Add webhook').click()
  })
  await button(page, 'Done').click()
  await refused(async () => {
    await button(page, `Edit ${url}`).click()
    await page.getByLabel('Someone is hired').uncheck()
    await button(page, 'Save').click()
  })
  await expect(toast(page, 'Webhook saved')).toBeVisible()
  await refused(() => button(page, `Send test event to ${url}`).click())
  await expect(
    toast(page, 'Test event queued. Check your receiver.'),
  ).toBeVisible()
  await refused(() => activeSwitch(page).click())
  await expect(toast(page, 'Webhook switched off')).toBeVisible()
  await refused(async () => {
    await button(page, `Delete ${url}`).click()
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Delete' })
      .click()
  })
  await expect(rows(page)).toHaveCount(1)
  // The list, which the page asks for again after a change.
  await refused(
    () => activeSwitch(page, 'https://second.example.com').click(),
    'GET',
  )

  await queryDatabase(
    'open',
    `update member set role = 'admin' where role = 'member' and organization_id =
       (select id from organization where name = $1)`,
    ['Hook Rights'],
  )
  await open(member)
  await add(member, 'https://admin.example.com')
  await expect(rows(member)).toHaveCount(2)

  // Their role changes back while the page is open.
  await queryDatabase(
    'open',
    `update member set role = 'member' where role = 'admin' and organization_id =
       (select id from organization where name = $1)`,
    ['Hook Rights'],
  )
  await member
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('link', { name: 'Webhooks' })
    .click()
  await expect(
    member.getByText('Only owners and admins can do this.'),
  ).toBeVisible()
  await expect(rows(member)).toHaveCount(0)
})

test.describe('with billing on', () => {
  test.use({ baseURL: 'http://localhost:3105' })

  test('the address must be public, and a read-only company can only delete', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Public Hooks')
    await open(page)
    await button(page, 'Add webhook').click()
    await address(page).fill('https://127.0.0.1/hook')
    await button(page, 'Add webhook').click()
    await expect(
      page.getByText('This address is not on the public internet.'),
    ).toBeVisible()
    await expect(address(page)).toBeFocused()
    // An address that needs no connection to be looked up.
    const publicUrl = 'https://1.1.1.1/hook'
    await address(page).fill(publicUrl)
    await button(page, 'Add webhook').click()
    await button(page, 'Done').click()

    await queryDatabase(
      'billing',
      `update subscription set trial_ends_at = now() - interval '1 minute'
       where organization_id = (select id from organization where name = $1)`,
      ['Public Hooks'],
    )
    await activeSwitch(page, publicUrl).click()
    await expect(
      toast(page, 'This account is read-only until an owner chooses a plan.'),
    ).toBeVisible()
    await expect(activeSwitch(page, publicUrl)).toBeChecked()
    await button(page, `Delete ${publicUrl}`).click()
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Delete' })
      .click()
    await expect(toast(page, 'Webhook deleted')).toBeVisible()
    await expect(rows(page)).toHaveCount(0)
  })
})
