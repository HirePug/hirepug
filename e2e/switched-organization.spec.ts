import type { Page } from '@playwright/test'
import {
  addTeammate,
  expect,
  invite,
  queryDatabase,
  signUpWithCompany,
  test,
  uniqueEmail,
} from './fixtures.ts'

const message =
  'This page was opened for another organization, so nothing was changed. Switch back to it, or reload this page.'

const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const sidebar = (page: Page) => page.getByRole('complementary')
const switcher = (page: Page) =>
  page.getByRole('button', { name: /Switch organization/ })

/** Without trying again for long: people should not wait for it either. */
const expectRefusal = (page: Page) =>
  expect(page.getByText(message)).toBeVisible({ timeout: 2000 })

async function switchTo(page: Page, company: string) {
  await switcher(page).click()
  await page.getByRole('menuitem', { name: company }).click()
  await expect(switcher(page)).toContainText(company)
}

async function createCompany(page: Page, name: string) {
  await page.goto('/create-organization')
  await expect(button(page, 'Continue')).toBeEnabled()
  await page.getByLabel('Company name').fill(name)
  await expect(page.getByText(/is available\./)).toBeVisible()
  await button(page, 'Continue').click()
  await expect(switcher(page)).toContainText(name)
}

/** An owner of both companies, with the first one current. Returns a second
 * tab of the same browser. */
async function ownTwo(page: Page, first: string, second: string) {
  await signUpWithCompany(page, 'Owner', first)
  await createCompany(page, second)
  await switchTo(page, first)
  const other = await page.context().newPage()
  await other.goto('/dashboard')
  return other
}

/** Comes back to a tab. Playwright's are always visible, so tell it. */
async function comeBack(page: Page) {
  await page.bringToFront()
  const refused = page.waitForResponse((response) => response.status() === 409)
  await page.evaluate(() =>
    window.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  )
  await refused
}

const introOf = async (company: string) =>
  (
    await queryDatabase<{ careers_intro: string | null }>(
      'open',
      'select careers_intro from organization where name = $1',
      [company],
    )
  )[0]!.careers_intro

test('a page keeps its organization and what was typed after a switch in another tab', async ({
  page,
}) => {
  const other = await ownTwo(page, 'Tab One', 'Tab Two')
  await page.clock.install()
  await page.goto('/settings/careers')
  const intro = page.getByLabel('Intro text')
  await intro.fill('Written for one')
  await expect(page.getByText('You have unsaved changes.')).toBeVisible()

  await switchTo(other, 'Tab Two')
  // Longer than the name in the sidebar is taken from the cache.
  await page.clock.fastForward(61_000)
  await comeBack(page)
  await expect(switcher(page)).toContainText('Tab One')
  await expect(page.getByText('tab-one').first()).toBeVisible()
  await expect(page.getByText('tab-two')).toHaveCount(0)
  await expect(page.getByText(message)).toHaveCount(0)

  await button(page, 'Save changes').click()
  await expectRefusal(page)
  await expect(
    page.getByText('Saved. Your careers page is up to date.'),
  ).toHaveCount(0)
  await expect(intro).toHaveValue('Written for one')
  expect(await introOf('Tab One')).toBeFalsy()
  expect(await introOf('Tab Two')).toBeFalsy()

  await switchTo(other, 'Tab One')
  await button(page, 'Save changes').click()
  await expect(
    page.getByText('Saved. Your careers page is up to date.'),
  ).toBeVisible()
  expect(await introOf('Tab One')).toBe('Written for one')
  expect(await introOf('Tab Two')).toBeFalsy()

  await switchTo(other, 'Tab Two')
  await page.reload()
  await expect(switcher(page)).toContainText('Tab Two')
  await intro.fill('Written for two')
  await button(page, 'Save changes').click()
  await expect(
    page.getByText('Saved. Your careers page is up to date.'),
  ).toBeVisible()
  expect(await introOf('Tab One')).toBe('Written for one')
  expect(await introOf('Tab Two')).toBe('Written for two')
})

test('two tabs of the same organization both save', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Same Company')
  const other = await page.context().newPage()
  await page.goto('/settings/careers')
  await other.goto('/settings/organization')

  await page.getByLabel('Intro text').fill('From one tab')
  await button(page, 'Save changes').click()
  await expect(
    page.getByText('Saved. Your careers page is up to date.'),
  ).toBeVisible()
  await other.getByLabel('Company name').fill('Same Renamed')
  await button(other, 'Save changes').click()
  await expect(other.getByText('Saved', { exact: true })).toBeVisible()
  await page.getByLabel('Intro text').fill('From one tab again')
  await button(page, 'Save changes').click()
  await expect(
    page.getByText('Saved. Your careers page is up to date.'),
  ).toBeVisible()
  expect(await introOf('Same Renamed')).toBe('From one tab again')
})

test('a time limit for candidates says why it is refused, and then saves', async ({
  page,
}) => {
  const other = await ownTwo(page, 'Limit One', 'Limit Two')
  const limits = () =>
    queryDatabase(
      'open',
      `select candidate_retention_days as days from organization
       where name in ('Limit One', 'Limit Two') order by name`,
      [],
    )
  const saved = page.getByText('Saved. Automatic deletion is on.')
  await page.goto('/settings/privacy')
  await page.getByLabel('Delete them automatically').check()
  await button(page, '90 days').click()
  await expect(button(page, 'Save changes')).toBeEnabled()

  await switchTo(other, 'Limit Two')
  await button(page, 'Save changes').click()
  await expectRefusal(page)
  expect(await limits()).toEqual([{ days: null }, { days: null }])
  await switchTo(other, 'Limit One')
  await button(page, 'Save changes').click()
  await expect(saved).toBeVisible()
  await expect(page.getByText(message)).toHaveCount(0)

  // Another limit is counted first, and that is refused already.
  await switchTo(other, 'Limit Two')
  await button(page, '6 months').click()
  await expectRefusal(page)
  await expect(button(page, 'Save changes')).toBeDisabled()
  await switchTo(other, 'Limit One')
  await button(page, 'Try again').click()
  await button(page, 'Save changes').click()
  await expect(saved).toBeVisible()
  expect(await limits()).toEqual([{ days: 180 }, { days: null }])
})

test('a filter that is not in the address is refused with the message', async ({
  page,
}) => {
  const other = await ownTwo(page, 'Audit One', 'Audit Two')
  // Without anything in it, the log has no filters.
  await queryDatabase(
    'open',
    `insert into audit_log (organization_id, type)
     select id, 'csv_exported' from organization where name = $1`,
    ['Audit One'],
  )
  await page.goto('/settings/audit', { waitUntil: 'networkidle' })
  await switchTo(other, 'Audit Two')
  await page
    .getByRole('group', { name: 'Show' })
    .getByRole('button')
    .last()
    .click()
  await expectRefusal(page)
  await expect(
    page.getByRole('link', { name: 'Go to the dashboard' }),
  ).toBeVisible()
})

test('changes through the sign-in library are refused the same way', async ({
  page,
  browser,
}) => {
  test.slow()
  const other = await ownTwo(page, 'Team One', 'Team Two')
  await addTeammate(page, browser, 'Helper')
  const invited = uniqueEmail('invited')
  await invite(page, invited)
  const details = await page.context().newPage()
  await details.goto('/settings/organization')
  await switchTo(other, 'Team Two')

  // This one loads the team again before it says anything.
  await button(page, `Resend invitation to ${invited}`).click()
  await expectRefusal(page)
  await button(page, `Revoke invitation for ${invited}`).click()
  await button(page, 'Revoke').click()
  await expect(page.getByText(message)).toHaveCount(2, { timeout: 2000 })

  // Without the messages of before.
  await switchTo(other, 'Team One')
  await page.reload()
  await switchTo(other, 'Team Two')
  const role = page.getByRole('combobox', { name: 'Role of Helper' })
  await role.click()
  await page.getByRole('option', { name: 'Admin' }).click()
  await expectRefusal(page)
  await expect(role).toHaveText('Member')
  await button(page, 'Remove Helper').click()
  await button(page, 'Remove').click()
  await expect(page.getByText(message)).toHaveCount(2, { timeout: 2000 })
  expect(
    await queryDatabase(
      'open',
      `select role from member join organization
         on organization.id = organization_id
       where name = 'Team One' order by role`,
      [],
    ),
  ).toEqual([{ role: 'member' }, { role: 'owner' }])

  const second = uniqueEmail('second')
  await page.getByLabel('Email').fill(second)
  await button(page, 'Send invitation').click()
  await expect(page.getByRole('alert').getByText(message)).toBeVisible()
  await expect(page.getByLabel('Email')).toHaveValue(second)
  expect(
    await queryDatabase(
      'open',
      `select email, status from invitation join organization
         on organization.id = organization_id
       where name in ('Team One', 'Team Two') and status = 'pending'`,
      [],
    ),
  ).toEqual([{ email: invited, status: 'pending' }])

  await details.getByLabel('Company name').fill('Renamed')
  await button(details, 'Save changes').click()
  await expectRefusal(details)
  await expect(details.getByLabel('Company name')).toHaveValue('Renamed')
  await switchTo(other, 'Team One')
  await button(details, 'Save changes').click()
  await expect(details.getByText('Saved', { exact: true })).toBeVisible()
  await expect(switcher(details)).toContainText('Renamed')
})

test('settings that save at once, a logo, a job and deleting are refused', async ({
  page,
}) => {
  const other = await ownTwo(page, 'Every One', 'Every Two')
  const open = async (path: string) => {
    const tab = await page.context().newPage()
    await tab.goto(path, { waitUntil: 'networkidle' })
    return tab
  }
  const stages = await open('/settings/stages')
  const departments = await open('/settings/departments')
  const notifications = await open('/dashboard/notifications')
  const organization = await open('/settings/organization')
  const job = await open('/dashboard/jobs/new')
  await switchTo(other, 'Every Two')

  await button(stages, 'Delete Offer').click()
  await expectRefusal(stages)
  await expect(button(stages, 'Delete Offer')).toBeVisible()

  await button(departments, 'Add department').click()
  await departments.getByLabel('Name of the new department').fill('Sales')
  await departments.keyboard.press('Enter')
  await expectRefusal(departments)

  const unchosen = notifications.getByRole('radio', { checked: false }).first()
  const chosen = notifications.getByRole('radio', { checked: true })
  const before = await chosen.locator('..').textContent()
  await unchosen.click()
  await expectRefusal(notifications)
  await expect(chosen.locator('..')).toHaveText(before!)

  await organization.getByLabel('Logo file').setInputFiles({
    name: 'logo.png',
    mimeType: 'image/png',
    buffer: Buffer.from('89504e470d0a1a0a', 'hex'),
  })
  await expectRefusal(organization)
  await button(organization, 'Delete organization').click()
  await organization.getByLabel(/to confirm/).fill('Every One')
  await button(organization, 'Delete for good').click()
  await expect(organization.getByRole('alert')).toHaveText(message)

  await job.getByLabel('Job title').fill('Gardener')
  await job.getByRole('textbox', { name: 'Description' }).fill('Plants')
  await button(job, 'Save draft').click()
  await expectRefusal(job)
  await expect(job.getByLabel('Job title')).toHaveValue('Gardener')

  expect(
    await queryDatabase(
      'open',
      `select name, logo_key, default_stages::text like '%Offer%' as offer,
         (select count(*)::int from job where organization_id = organization.id) as jobs,
         (select count(*)::int from department
          where organization_id = organization.id and name = 'Sales') as added
       from organization where name in ('Every One', 'Every Two') order by name`,
      [],
    ),
  ).toEqual(
    ['Every One', 'Every Two'].map((name) => ({
      name,
      logo_key: null,
      offer: true,
      jobs: 0,
      added: 0,
    })),
  )
})

test('another page does not open until the tab belongs to the organization again', async ({
  page,
}) => {
  const other = await ownTwo(page, 'Link One', 'Link Two')
  await page.goto('/settings/stages')
  const link = (name: string) =>
    page
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('link', { name })
  await link('Team').click()
  await expect(page.getByText('Invite a teammate')).toBeVisible()

  await switchTo(other, 'Link Two')
  // Still in memory from a moment ago.
  await link('Default stages').click()
  await expect(
    page.getByRole('heading', { name: 'You can’t open this page' }),
  ).toBeVisible()
  await expectRefusal(page)

  await switchTo(other, 'Link One')
  await page.goto('/settings/stages')
  await switchTo(other, 'Link Two')
  await link('Departments').click()
  await expectRefusal(page)
  await page.getByRole('link', { name: 'Go to the dashboard' }).click()
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
  await expect(switcher(page)).toContainText('Link Two')

  // Reloading is the other way out, and so is the menu of the old page.
  await switchTo(other, 'Link One')
  await page.reload()
  await expect(switcher(page)).toContainText('Link One')
  await switchTo(other, 'Link Two')
  await switchTo(page, 'Link One')
  await expect(sidebar(page).getByText('Link Two')).toHaveCount(0)
})

test('a new organization, or losing the old one, also makes a page outdated', async ({
  page,
}) => {
  const other = await ownTwo(page, 'Lost One', 'Lost Two')
  await page.goto('/dashboard/notifications')
  const choose = () =>
    page.getByRole('radio', { checked: false }).first().click()

  await createCompany(other, 'Lost Three')
  await choose()
  await expectRefusal(page)

  await switchTo(other, 'Lost One')
  await choose()
  await expect(page.getByText('Changes saved')).toBeVisible()
  await page.reload()

  await queryDatabase(
    'open',
    `delete from member using organization
     where organization.id = organization_id and name = $1`,
    ['Lost One'],
  )
  await choose()
  await expectRefusal(page)
})

test.describe('with billing on', () => {
  test.use({ baseURL: 'http://localhost:3105' })

  test('a plan is not chosen for the other organization', async ({ page }) => {
    const other = await ownTwo(page, 'Plan One', 'Plan Two')
    await page.goto('/settings/billing')
    await button(page, 'Choose Growth').click()
    await expect(page.getByText('Growth, paid monthly')).toBeVisible()

    await switchTo(other, 'Plan Two')
    // This message comes before the ones for read-only and for the role.
    await queryDatabase(
      'billing',
      `with ended as (
         update subscription set trial_ends_at = now() - interval '1 minute'
         from organization where organization.id = organization_id and name = $1
       )
       update member set role = 'member'
       from organization where organization.id = organization_id and name = $1`,
      ['Plan Two'],
    )
    await button(page, 'Choose Scale').click()
    await expectRefusal(page)
    await button(page, 'Manage subscription').click()
    await expect(page.getByText(message)).toHaveCount(2)
    await page.goto('/dashboard')
    await expect(page.getByText(/read-only until a plan/)).toBeVisible()
    expect(
      await queryDatabase(
        'billing',
        `select name, plan from subscription join organization
           on organization.id = organization_id
         where name in ('Plan One', 'Plan Two') order by name`,
        [],
      ),
    ).toEqual([
      { name: 'Plan One', plan: 'growth' },
      { name: 'Plan Two', plan: 'starter' },
    ])
  })
})
