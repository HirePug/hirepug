import type { Browser, Page } from '@playwright/test'
import {
  withoutConsent,
  addCandidate,
  addTeammate,
  chooseDepartment,
  chooseLocation,
  comeBack,
  composer,
  createDraft,
  expect,
  invite,
  openTab,
  queryDatabase,
  recordedEmails,
  signIn,
  signUpWithCompany,
  test,
  uniqueEmail,
} from './fixtures.ts'

// Ada and Bea share a browser. Ada's tabs are still open when Bea signs in from
// another one.

const loadRefused =
  'Someone else is signed in on this browser now. Reload this page.'
const changeRefused =
  'Someone else is signed in on this browser now, so nothing was changed. Reload this page.'

const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const accountMenu = (page: Page, name: string) =>
  button(page, `${name}, account menu`)
const switcher = (page: Page) =>
  page.getByRole('button', { name: /Switch organization/ })
const home = (page: Page) => page.getByRole('heading', { name: 'Home' })
const mainLink = (page: Page, name: string) =>
  page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name, exact: true })

/** Ada, the owner, and Bea, an admin, of one company. */
async function shareBrowser(page: Page, browser: Browser, company: string) {
  const ada = await signUpWithCompany(page, 'Ada Owner', company)
  await addTeammate(page, browser, 'Bea Mate')
  const [bea] = await queryDatabase<{ email: string }>(
    'open',
    `update member set role = 'admin' from "user", organization
     where "user".id = user_id and organization.id = organization_id
       and organization.name = $1 and role = 'member'
     returning email`,
    [company],
  )
  const other = await page.context().newPage()
  await other.goto('/dashboard', { waitUntil: 'networkidle' })
  const signInAs = async (email: string) => {
    await other.getByRole('button', { name: /account menu$/ }).click()
    await other.getByRole('menuitem', { name: 'Sign out' }).click()
    await expect(other.getByRole('heading', { name: 'Sign in' })).toBeVisible()
    await signIn(other, email)
    await expect(home(other)).toBeVisible()
  }
  const open = async (path: string) => {
    const tab = await page.context().newPage()
    await tab.goto(path, { waitUntil: 'networkidle' })
    return tab
  }
  return { ada, bea: bea!.email, other, signInAs, open }
}

/** Everything that the presses in these tests could change in a company. */
const stored = async (company: string) => {
  const tables = [
    'member',
    'invitation',
    'note',
    'email_message',
    'application',
    'job',
    'activity',
    'audit_log',
  ]
  const rows = tables.map(
    (table) =>
      `select '${table}' as name, to_jsonb(one) as data, one.id
       from ${table} one join company on company.id = one.organization_id`,
  )
  return queryDatabase(
    'open',
    `with company as (select * from organization where name = $1)
     ${rows.join(' union all ')}
     union all select 'organization', to_jsonb(company), id from company
     order by name, id`,
    [company],
  )
}

/** Does something that the server must refuse, and that the page must say soon. */
async function expectRefusal(
  tab: Page,
  message: string,
  press: () => Promise<unknown>,
) {
  await expect(tab.getByText(message)).toHaveCount(0, { timeout: 10_000 })
  const answered = tab.waitForResponse((response) => response.status() === 409)
  await press()
  await answered
  await expect(tab.getByText(message).first()).toBeVisible({ timeout: 2000 })
}

test('changes are refused and typed text stays, until the first person is back', async ({
  page,
  browser,
}) => {
  test.slow()
  const company = 'Borrowed Laptop'
  const { ada, bea, signInAs, open } = await shareBrowser(
    page,
    browser,
    company,
  )
  await createDraft(page, 'Baker', 'Bread')
  const candidate = await addCandidate(page, 'Rosa Rye')
  const application = new URL(page.url()).pathname

  const note = await open(application)
  const email = await open(application)
  const reject = await open(application)
  const notifications = await open('/dashboard/notifications')
  const careers = await open('/settings/careers')
  const privacy = await open('/settings/privacy')
  await openTab(note, 'Notes')
  await note.getByLabel('Add a note').fill('Typed by Ada')
  await email.getByRole('button', { name: 'Send email' }).click()
  await composer(email).getByLabel('Subject').fill('A question')
  await composer(email)
    .getByRole('textbox', { name: 'Message' })
    .fill('From Ada')
  await reject.getByRole('button', { name: 'Reject…' }).click()
  const dialog = reject.getByRole('dialog')
  await dialog.getByLabel('Send rejection email').check()
  await dialog.getByRole('button', { name: 'Next: write email' }).click()
  await careers.getByLabel('Intro text').fill('Intro by Ada')
  await privacy.getByLabel('Delete them automatically').check()
  await withoutConsent(privacy).getByRole('button', { name: '90 days' }).click()
  await expect(button(privacy, 'Save changes')).toBeEnabled()

  await signInAs(bea)
  const before = await stored(company)

  await expectRefusal(note, changeRefused, () =>
    button(note, 'Add note').click(),
  )
  await expect(note.getByLabel('Add a note')).toHaveValue('Typed by Ada')

  await expectRefusal(email, changeRefused, () =>
    composer(email).getByRole('button', { name: 'Send' }).click(),
  )
  await expect(composer(email).getByLabel('Subject')).toHaveValue('A question')
  await expect(
    composer(email).getByRole('textbox', { name: 'Message' }),
  ).toHaveValue('From Ada')

  await expectRefusal(reject, changeRefused, () =>
    dialog.getByRole('button', { name: 'Reject and send' }).click(),
  )
  await expect(dialog).toBeVisible()

  const inApp = notifications.getByRole('switch').first()
  const chooseAnother = () => inApp.click()
  await expectRefusal(notifications, changeRefused, chooseAnother)
  await expect(inApp).toBeChecked()

  await expectRefusal(careers, changeRefused, () =>
    button(careers, 'Save changes').click(),
  )
  await expect(careers.getByLabel('Intro text')).toHaveValue('Intro by Ada')

  await expectRefusal(privacy, loadRefused, () =>
    withoutConsent(privacy).getByRole('button', { name: '6 months' }).click(),
  )
  await expect(privacy.getByText(/another organization/)).toHaveCount(0)
  await expect(button(privacy, 'Save changes')).toBeDisabled()

  expect(await stored(company)).toEqual(before)
  expect(await recordedEmails(candidate)).toEqual([])
  for (const tab of [note, email, notifications, careers, privacy]) {
    await expect(accountMenu(tab, 'Ada Owner')).toBeVisible()
    await expect(tab.getByText('Bea Mate')).toHaveCount(0)
  }

  await signInAs(ada)
  await button(note, 'Add note').click()
  await expect(note.getByLabel('Add a note')).toHaveValue('')
  await expect(
    note.getByRole('tabpanel', { name: 'Notes' }).getByRole('listitem'),
  ).toContainText(['Typed by Ada'])
  await chooseAnother()
  await expect(notifications.getByText('Changes saved')).toBeVisible()
  await expect(inApp).not.toBeChecked()
  expect(
    await queryDatabase(
      'open',
      `select "user".name from note join "user" on "user".id = author_id
       join organization on organization.id = organization_id
       where organization.name = $1`,
      [company],
    ),
  ).toEqual([{ name: 'Ada Owner' }])
})

test('the team and the current company stay as they are', async ({
  page,
  browser,
}) => {
  test.slow()
  const company = 'Borrowed Team'
  const second = 'Borrowed Second'
  const { bea, other, signInAs, open } = await shareBrowser(
    page,
    browser,
    company,
  )
  await addTeammate(page, browser, 'Cem Mate')
  const invited = uniqueEmail('invited')
  await invite(page, invited)
  await queryDatabase(
    'open',
    `with second as (
       insert into organization (name, slug) values ($2, 'borrowed-second')
       returning id
     )
     insert into member (organization_id, user_id, role)
     select second.id, user_id, 'owner' from second, member
     join organization on organization.id = organization_id
     where organization.name = $1 and role in ('owner', 'admin')`,
    [company, second],
  )
  const [inviting, role, removing, revoking, switching] = [
    await open('/settings/team'),
    await open('/settings/team'),
    await open('/settings/team'),
    await open('/settings/team'),
    await open('/dashboard'),
  ]
  const details = await open('/settings/organization')
  const elsewhere = await open('/dashboard/notifications')
  await signInAs(bea)
  await expect(switcher(other)).toContainText(company)
  const before = await stored(company)
  const current = () =>
    queryDatabase(
      'open',
      `select organization.name from session
       join "user" on "user".id = user_id
       join organization on organization.id = active_organization_id
       where email = $1 order by session.created_at desc limit 1`,
      [bea],
    )

  const typed = uniqueEmail('typed')
  await inviting.getByLabel('Email').fill(typed)
  await expectRefusal(inviting, changeRefused, () =>
    button(inviting, 'Send invitation').click(),
  )
  await expect(inviting.getByLabel('Email')).toHaveValue(typed)

  const field = role.getByRole('combobox', { name: 'Role of Cem Mate' })
  await field.click()
  await expectRefusal(role, changeRefused, () =>
    role.getByRole('option', { name: 'Admin' }).click(),
  )
  await expect(field).toHaveText('Member')

  await button(removing, 'Remove Cem Mate').click()
  await expectRefusal(removing, changeRefused, () =>
    button(removing, 'Remove').click(),
  )
  await button(revoking, `Revoke invitation for ${invited}`).click()
  await expectRefusal(revoking, changeRefused, () =>
    button(revoking, 'Revoke').click(),
  )
  await details.getByLabel('Company name').fill('Renamed by Ada')
  await expectRefusal(details, changeRefused, () =>
    button(details, 'Save changes').click(),
  )
  expect(await stored(company)).toEqual(before)

  await switcher(switching).click()
  await expectRefusal(switching, changeRefused, () =>
    switching.getByRole('menuitem', { name: second }).click(),
  )
  await expect(switcher(switching)).toContainText(company)
  expect(await current()).toEqual([{ name: company }])

  // Someone else in another company: switching back would not help.
  await switcher(other).click()
  await other.getByRole('menuitem', { name: second }).click()
  await expect(switcher(other)).toContainText(second)
  expect(await current()).toEqual([{ name: second }])
  await expectRefusal(elsewhere, changeRefused, () =>
    elsewhere.getByRole('switch').first().click(),
  )
  await expect(elsewhere.getByText(/another organization/)).toHaveCount(0)
  expect(await stored(company)).toEqual(before)
})

test('another page, a search and an export are refused, but not "Sign out"', async ({
  page,
  browser,
}) => {
  test.slow()
  const company = 'Borrowed Pages'
  const { bea, other, signInAs, open } = await shareBrowser(
    page,
    browser,
    company,
  )
  await createDraft(page, 'Baker', 'Bread')
  await addCandidate(page, 'Rosa Rye')
  await page.getByRole('link', { name: /see all applications/ }).click()
  await expect(page.getByText('Personal data')).toBeVisible()
  const person = await open(new URL(page.url()).pathname)
  const candidates = await open('/dashboard/candidates')
  const old = await open('/dashboard')
  const visited = await open('/dashboard/jobs')
  await expect(
    visited.getByRole('heading', { name: 'Jobs', exact: true }),
  ).toBeVisible()
  await mainLink(visited, 'Home').click()
  await expect(home(visited)).toBeVisible()
  const fresh = await open('/dashboard')
  const [ada] = await queryDatabase<{ id: string }>(
    'open',
    `select user_id as id from member
     join organization on organization.id = organization_id
     where name = $1 and role = 'owner'`,
    [company],
  )

  await signInAs(bea)
  const before = await stored(company)

  for (const tab of [visited, fresh]) {
    await expectRefusal(tab, loadRefused, () => mainLink(tab, 'Jobs').click())
    await expect(
      tab.getByRole('heading', { name: 'You can’t open this page' }),
    ).toBeVisible()
    await tab.getByRole('link', { name: 'Go to the dashboard' }).click()
    await expect(home(tab)).toBeVisible()
    await expect(accountMenu(tab, 'Bea Mate')).toBeVisible()
    // It is Bea's tab now.
    await mainLink(tab, 'Jobs').click()
    await expect(
      tab.getByRole('heading', { name: 'Jobs', exact: true }),
    ).toBeVisible()
  }

  const files: string[] = []
  for (const tab of [candidates, person]) {
    tab.on('download', (file) => files.push(file.suggestedFilename()))
  }
  await candidates.getByRole('button', { name: /^Export .*CSV$/ }).click()
  await expectRefusal(candidates, loadRefused, () =>
    candidates.getByRole('menuitem', { name: /^Candidates/ }).click(),
  )
  const download = person.getByRole('link', { name: 'Download data' })
  await expectRefusal(person, loadRefused, () => download.click())
  expect(files).toEqual([])
  // The server refuses by itself: with the address of Ada's page, and others.
  const address = (await download.getAttribute('href'))!
  expect(address).toContain(`person=${ada!.id}`)
  for (const path of [
    address,
    `/api/export/candidates?person=${ada!.id}`,
    `/api/export/applications?person=${ada!.id}`,
    '/api/export/candidates?person=x',
  ]) {
    const answer = await page.request.get(path, {
      headers: { 'sec-fetch-site': 'same-origin' },
    })
    expect(answer.status(), path).toBe(409)
    expect(await answer.text()).toBe(loadRefused)
  }
  expect(await stored(company)).toEqual(before)

  await button(old, 'Search').click()
  await expectRefusal(old, loadRefused, () =>
    old.getByRole('dialog').getByRole('combobox').fill('Rosa'),
  )
  await old.keyboard.press('Escape')
  await accountMenu(old, 'Ada Owner').click()
  await old.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(old.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await other.goto('/dashboard')
  await expect(other.getByRole('heading', { name: 'Sign in' })).toBeVisible()
})

test('a list that is refused says why, not that it could not be loaded', async ({
  page,
  browser,
}) => {
  test.slow()
  const company = 'Borrowed Lists'
  const { bea, signInAs, open } = await shareBrowser(page, browser, company)
  await createDraft(page, 'Baker', 'Bread')
  // Added to the lists at once. An empty one has nothing that tells it apart.
  await chooseDepartment(page, 'Kitchen')
  await chooseLocation(page, 'Berlin')
  await button(page, 'Save changes').click()
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible()
  const job = new URL(page.url()).pathname.replace(/\/details$/, '')
  await addCandidate(page, 'Rosa Rye')
  const active = new URL(page.url()).pathname
  await page.goto(`${job}/details`)
  await addCandidate(page, 'Remy Oat')
  const rejected = new URL(page.url()).pathname
  await button(page, 'Reject…').click()
  await button(page, 'Reject').click()
  await expect(button(page, 'Add reason')).toBeVisible()

  /** Opens a place whose lists do not arrive. */
  const openWithout = async (
    path: string,
    go: (tab: Page) => Promise<unknown>,
  ) => {
    const tab = await open('/dashboard/reports')
    await tab.route('**/_serverFn/**', async (route) => {
      if (route.request().method() === 'POST') return route.continue()
      const response = await route.fetch()
      // What only the managed lists and the templates have in them.
      const isList = /inUse|application_received/.test(await response.text())
      await (isList ? route.abort() : route.fulfill({ response }))
    })
    await tab.goto(path, { waitUntil: 'networkidle' })
    await go(tab)
    return tab
  }
  const places = [
    {
      failed:
        'The reasons could not be loaded. You can still reject without one.',
      tab: await openWithout(active, (tab) => button(tab, 'Reject…').click()),
    },
    {
      failed: 'The reasons could not be loaded.',
      tab: await openWithout(rejected, (tab) =>
        button(tab, 'Add reason').click(),
      ),
    },
    {
      failed:
        'The sources could not be loaded. You can still choose "Added by the team".',
      tab: await openWithout(`${job}/applicants`, (tab) =>
        button(tab, 'Add candidate').first().click(),
      ),
    },
    {
      failed:
        'The departments could not be loaded. You can still save the job.',
      also: 'The locations could not be loaded. You can still save the job.',
      tab: await openWithout('/settings/team', async (tab) => {
        await mainLink(tab, 'Jobs').click()
        await tab.getByRole('link', { name: 'New job' }).first().click()
      }),
    },
    {
      failed:
        'The templates could not be loaded. Reload the page to try again.',
      tab: await openWithout(`${job}/details`, (tab) =>
        tab.getByRole('link', { name: 'Application form' }).click(),
      ),
    },
  ]
  for (const { tab, failed, also } of places) {
    // The browser tries a few times first.
    for (const text of [failed, also])
      if (text) {
        await expect(tab.getByText(text, { exact: true })).toBeVisible({
          timeout: 20_000,
        })
      }
    await expect(tab.getByText(loadRefused)).toHaveCount(0)
  }

  await signInAs(bea)
  for (const { tab, failed, also } of places) {
    await tab.unrouteAll({ behavior: 'ignoreErrors' })
    await comeBack(tab)
    await expect(tab.getByText(loadRefused), failed).toHaveCount(also ? 2 : 1)
    await expect(tab.getByText(/could not be loaded/), failed).toHaveCount(0)
  }
})
