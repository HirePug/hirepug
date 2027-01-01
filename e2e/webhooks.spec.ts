import type { Page } from '@playwright/test'
import {
  addTeammate,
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

test('the eleventh webhook is refused', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Eleven Hooks')
  const insert = (count: string) =>
    queryDatabase(
      'open',
      `insert into webhook_endpoint (organization_id, url, secret, events)
       select id, 'https://example.com/' || n, 'x', '{application.created}'
       from organization, generate_series(1, $2::int) n where name = $1`,
      ['Eleven Hooks', count],
    )
  await insert('9')
  await open(page)
  await expect(rows(page)).toHaveCount(9)
  await button(page, 'Add webhook').click()
  await address(page).fill(url)
  // A teammate is faster.
  await insert('1')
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
