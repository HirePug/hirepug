import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import {
  withoutConsent,
  keepFor,
  addCandidate,
  addTeammate,
  chooseDepartment,
  createCompany,
  createDraft,
  expect,
  expectNoAnswersKept,
  holdScripts,
  invite,
  personId,
  publishDraft,
  publishJob,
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
      `select retention_days_without_consent as days from organization
       where name in ('Limit One', 'Limit Two') order by name`,
      [],
    )
  const saved = page.getByText('Saved. Automatic deletion is on.')
  await page.goto('/settings/privacy')
  await page.getByLabel('Delete them automatically').check()
  await withoutConsent(page).getByRole('button', { name: '90 days' }).click()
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
  await withoutConsent(page).getByRole('button', { name: '6 months' }).click()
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

  const inApp = notifications.getByRole('switch').first()
  await inApp.click()
  await expectRefusal(notifications)
  await expect(inApp).toBeChecked()
  expect(
    await queryDatabase(
      'open',
      `select applications_in_app from member join organization
         on organization.id = organization_id
       where name in ('Every One', 'Every Two')`,
      [],
    ),
  ).toEqual([{ applications_in_app: true }, { applications_in_app: true }])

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
  const choose = () => page.getByRole('switch').first().click()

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

test('Back after a switch opens the page for the current organization', async ({
  page,
}) => {
  await ownTwo(page, 'Back One', 'Back Two')
  await page.goto('/settings/organization')
  await expect(page.getByLabel('Company name')).toHaveValue('Back One')
  await switchTo(page, 'Back Two')
  await page.goBack()
  await expect(page).toHaveURL(/\/settings\/organization$/)
  await expect(page.getByLabel('Company name')).toHaveValue('Back Two')
  await expect(switcher(page)).toContainText('Back Two')
  await sidebar(page).getByRole('link', { name: 'Home', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
  await expect(page.getByText(message)).toHaveCount(0)
})

test('Back after a switch does not fill in the widget of the other organization', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Widget One')
  await createCompany(page, 'Widget Two')
  for (const company of ['Widget One', 'Widget Two']) {
    await switchTo(page, company)
    await createDraft(page, 'Cook', 'Text')
    await chooseDepartment(page, 'Kitchen')
    await button(page, 'Save changes').click()
    await expect(button(page, 'Publish job')).toBeEnabled()
    await publishDraft(page)
  }
  await switchTo(page, 'Widget One')

  // Chosen and left before the scripts have run.
  const accent = page.getByLabel('Accent colour', { exact: true })
  const picker = page.getByLabel('Pick a link colour')
  const first = page.getByLabel('Show this department first')
  const shown = page.getByLabel('Preview department')
  const release = await holdScripts(page)
  await page.goto('/settings/careers', { waitUntil: 'commit' })
  await accent.fill('#14213D')
  await accent.press('Enter')
  await picker.fill('#800080')
  await first.selectOption('Kitchen')
  await shown.selectOption('Kitchen')
  await expect(accent).toHaveValue('#14213D')
  await page.goto('/dashboard/reports', { waitUntil: 'commit' })
  await release()
  await switchTo(page, 'Widget Two')
  // Over the home page of the company and the reports.
  await expect(async () => {
    await page.goBack()
    await expect(page).toHaveURL('/settings/careers', { timeout: 500 })
  }).toPass()
  const theme = page.getByRole('group', { name: 'Theme' }).getByRole('button')
  await expect(theme.first()).toBeEnabled()
  await expect(switcher(page)).toContainText('Widget Two')
  await expect(accent).toHaveValue('')
  await expect(first).toHaveValue('')
  await expect(shown).toHaveValue('')
  const code = page.locator('code').filter({ hasText: 'data-org' })
  await expect(code).toContainText('data-org="widget-two"')
  await expect(code).not.toContainText(/data-(accent|link-color|department)/)

  // Enter in a colour field loads nothing again.
  await accent.fill('#2C715F')
  await accent.press('Enter')
  await expect(code).toContainText('data-accent="#2C715F"')
  await first.selectOption('Kitchen')
  await expect(code).toContainText(
    'data-department="Kitchen" data-accent="#2C715F"',
  )
})

const exportsMenu = (page: Page) =>
  page.getByRole('button', { name: /^Export .*CSV$/ })

/** Clicks an export, which must be refused without a file. */
async function expectNoFile(page: Page, click: () => Promise<void>) {
  let files = 0
  const count = () => files++
  page.on('download', count)
  // Without the message of a refusal before this one.
  await expect(page.getByText(message)).toHaveCount(0, { timeout: 10_000 })
  const refused = page.waitForResponse((response) => response.status() === 409)
  await click()
  // The short time after it is for the page, not for the server to answer.
  await refused
  await expectRefusal(page)
  expect(files).toBe(0)
  page.off('download', count)
}

async function save(page: Page, click: () => Promise<void>) {
  const started = page.waitForEvent('download')
  await click()
  const file = await started
  return {
    name: file.suggestedFilename(),
    text: await readFile(await file.path(), 'utf8'),
  }
}

/** What the audit logs have about exports, the oldest first. */
const exportsOf = (...companies: string[]) =>
  queryDatabase<{ name: string; type: string; filtered: boolean | null }>(
    'open',
    `select name, type, (data->>'filtered')::boolean as filtered
     from audit_log join organization on organization.id = organization_id
     where name = any(string_to_array($1, '|')) and type like '%exported'
     order by audit_log.created_at`,
    [companies.join('|')],
  )

const idOf = async (company: string) =>
  (
    await queryDatabase<{ id: string }>(
      'open',
      'select id from organization where name = $1',
      [company],
    )
  )[0]!.id

test('an export is refused until its organization is the current one again', async ({
  page,
}) => {
  test.slow()
  const other = await ownTwo(page, 'File One', 'File Two')
  await createDraft(page, 'Baker', 'Bread')
  const baker = page.url()
  await addCandidate(page, 'Ada One')
  await page.getByRole('link', { name: /see all applications/ }).click()
  await expect(page.getByText('Personal data')).toBeVisible()
  const candidate = page.url()
  await page.goto(baker)
  await addCandidate(page, 'Ben One')
  await switchTo(other, 'File Two')
  await createDraft(other, 'Painter', 'Colours')
  await addCandidate(other, 'Zoe Two')
  await switchTo(other, 'File One')

  const open = async (path: string) => {
    const tab = await page.context().newPage()
    await tab.goto(path, { waitUntil: 'networkidle' })
    return tab
  }
  const job = await open(baker)
  await job.getByRole('link', { name: 'Applicants', exact: true }).click()
  await job.getByRole('button', { name: 'Table', exact: true }).click()
  await expect(exportsMenu(job)).toBeVisible()
  const person = await open(candidate)
  await page.goto('/dashboard/candidates?q=Ada')
  await expect(page.getByRole('row', { name: 'Ada One' })).toBeVisible()
  const address = page.url()

  await switchTo(other, 'File Two')
  const choose = (tab: Page, name: RegExp) => async () => {
    await exportsMenu(tab).click()
    await tab.getByRole('menuitem', { name }).click()
  }
  for (const tab of [page, job]) {
    for (const name of [/^Applications/, /^Candidates/]) {
      await expectNoFile(tab, choose(tab, name))
      await expect(tab.getByRole('menu')).toHaveCount(0)
      await expect(exportsMenu(tab)).toBeFocused()
    }
    await expect(tab.getByRole('row', { name: 'Ada One' })).toBeVisible()
  }
  const downloadData = () =>
    person.getByRole('link', { name: 'Download data' }).click()
  await expectNoFile(person, downloadData)
  expect(person.url()).toBe(candidate)
  await expect(person.getByRole('heading', { name: 'Ada One' })).toBeVisible()
  expect(page.url()).toBe(address)

  // The server refuses by itself, whatever is asked for.
  const [one, two] = [await idOf('File One'), await idOf('File Two')]
  const id = candidate.split('/').at(-1)!
  const owner = await personId(page)
  for (const path of ['candidates', 'applications', `candidates/${id}`]) {
    for (const organization of [one, crypto.randomUUID(), 'x', '']) {
      const refused = await page.request.get(
        `/api/export/${path}?person=${owner}&organization=${organization}`,
        { headers: { 'sec-fetch-site': 'same-origin' } },
      )
      expect(refused.status(), `${path} ${organization}`).toBe(409)
      expect(await refused.text()).toBe(message)
    }
  }
  expect(await exportsOf('File One', 'File Two')).toEqual([])

  await switchTo(other, 'File One')
  // With the keyboard.
  const again = await save(page, async () => {
    await exportsMenu(page).press('Enter')
    await expect(page.getByRole('menuitem').first()).toBeFocused()
    await page.keyboard.press('Enter')
  })
  expect(again.name).toMatch(/^applications-\d{4}-\d\d-\d\d\.csv$/)
  expect(again.text).toContain('Ada One')
  expect(again.text).not.toMatch(/Ben One|Zoe Two/)
  expect((await save(person, downloadData)).name).toMatch(
    /^candidate-[\d-]+\.zip$/,
  )

  await switchTo(other, 'File Two')
  await page.goto('/dashboard/candidates')
  await expect(page.getByRole('row', { name: 'Zoe Two' })).toBeVisible()
  const second = await save(page, choose(page, /^Candidates/))
  expect(second.text).toContain('Zoe Two')
  expect(second.text).not.toContain('One')
  for (const organization of ['', `&organization=${two}`]) {
    const current = await page.request.get(
      `/api/export/candidates?person=${owner}${organization}`,
      { headers: { 'sec-fetch-site': 'same-origin' } },
    )
    expect(await current.text()).toContain('Zoe Two')
  }
  expect(await exportsOf('File One', 'File Two')).toEqual([
    { name: 'File One', type: 'csv_exported', filtered: true },
    { name: 'File One', type: 'candidate_exported', filtered: null },
    ...Array(3).fill({
      name: 'File Two',
      type: 'csv_exported',
      filtered: false,
    }),
  ])

  // Without a connection, it says so too.
  await page.context().setOffline(true)
  await choose(page, /^Candidates/)()
  await expect(page.locator('[data-sonner-toast]')).toBeVisible()
  await page.context().setOffline(false)

  // This message comes before the one for the role.
  await switchTo(other, 'File One')
  await page.goto('/dashboard/candidates')
  await switchTo(other, 'File Two')
  await queryDatabase(
    'open',
    `update member set role = 'member' where organization_id = $1`,
    [two],
  )
  await expectNoFile(page, choose(page, /^Candidates/))
  const get = async (organization: string) =>
    (
      await page.request.get(
        `/api/export/candidates?person=${owner}${organization}`,
        {
          headers: { 'sec-fetch-site': 'same-origin' },
        },
      )
    ).status()
  expect(await get(`&organization=${one}`)).toBe(409)
  expect(await get('')).toBe(403)
  await queryDatabase('open', 'delete from member where organization_id = $1', [
    one,
  ])
  await expectNoFile(page, choose(page, /^Candidates/))
  expect(await get(`&organization=${one}`)).toBe(409)
})

test('the exports in the settings dialogs are refused above the dialog', async ({
  page,
}) => {
  const other = await ownTwo(page, 'Dialog One', 'Dialog Two')
  await createDraft(page, 'Archivist', 'Files')
  await addCandidate(page, 'Rita Record')
  await page.getByRole('button', { name: 'Reject…' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Reject' }).click()
  await expect(page.getByText('Owner rejected Rita')).toBeVisible()

  const organization = await page.context().newPage()
  await organization.goto('/settings/organization', {
    waitUntil: 'networkidle',
  })
  await button(organization, 'Delete organization').click()
  const confirm = organization.getByLabel(/to confirm/)
  await confirm.fill('Dialog')
  await page.goto('/settings/privacy')
  await page.getByLabel('Delete them automatically').check()
  await keepFor(page, '1')
  await button(page, 'Save changes').click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()

  await switchTo(other, 'Dialog Two')
  // The smallest phone, where the message and the dialog are closest.
  await page.setViewportSize({ width: 375, height: 667 })
  for (const tab of [page, organization]) {
    await expectNoFile(tab, () =>
      tab.getByRole('link', { name: 'Export them as CSV' }).click(),
    )
    // Nothing covers it, once it has slid in from below the window. Behind a
    // dialog nothing takes a click, so look at the order instead.
    await expect
      .poll(() =>
        tab.getByText(message).evaluate((element) => {
          document.body.style.pointerEvents = 'auto'
          const { x, y, width, height } = element.getBoundingClientRect()
          return element.contains(
            document.elementFromPoint(x + width / 2, y + height / 2),
          )
        }),
      )
      .toBe(true)
  }
  await expect(dialog).toBeVisible()
  await expect(confirm).toHaveValue('Dialog')
  expect(await exportsOf('Dialog One', 'Dialog Two')).toEqual([])

  await switchTo(other, 'Dialog One')
  for (const tab of [page, organization]) {
    const { text } = await save(tab, () =>
      tab.getByRole('link', { name: 'Export them as CSV' }).click(),
    )
    expect(text).toContain('Rita Record')
  }
  await expect(dialog).toBeVisible()
})

test.describe('with billing on', () => {
  test.use({ baseURL: 'http://localhost:3105' })

  test('Back after a switch counts the jobs of the current organization', async ({
    page,
  }) => {
    await ownTwo(page, 'Count One', 'Count Two')
    await publishJob(page, 'Counter')
    await switchTo(page, 'Count Two')
    await page.goto('/settings/billing', { waitUntil: 'networkidle' })
    const count = page.getByText(/^\d+ of \d+$/)
    await expect(count).toHaveText(/^0 of/)
    await expectNoAnswersKept(page)
    await switchTo(page, 'Count One')
    await page.goBack()
    await expect(switcher(page)).toContainText('Count One')
    // The page asks again after it has opened.
    await page.waitForLoadState('networkidle')
    await expect(count).toHaveText(/^1 of/)
  })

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
    await button(page, 'Change plan').click()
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
