import type { Page } from '@playwright/test'
import {
  addTeammate,
  chooseDepartment,
  chooseLocation,
  createDraft,
  departmentField,
  expect,
  locationField,
  newVisitor,
  publishDraft,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const main = (page: Page) => page.getByRole('main')
const row = (page: Page, name: string) =>
  main(page).getByRole('listitem').filter({ hasText: name })
const active = (page: Page) =>
  main(page).locator('ol [data-item] > span:first-of-type')
const listNote = (page: Page) => main(page).getByRole('status').last()
const press = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true }).click()
const options = (page: Page) => page.getByRole('listbox').getByRole('option')
const save = (page: Page) =>
  page.getByRole('button', { name: /^Save (draft|changes)$/ })
const formNote = (page: Page) => page.getByText('You have unsaved changes.')

async function openDepartments(page: Page) {
  await page.goto('/settings/departments')
  // Works once React is ready.
  await expect(async () => {
    await press(page, 'Add department')
    await page.getByRole('button', { name: 'Cancel' }).click({ timeout: 1000 })
  }).toPass()
}

async function addDepartments(page: Page, ...names: string[]) {
  await openDepartments(page)
  for (const name of names) {
    await press(page, 'Add department')
    await page.getByLabel('Name of the new department').fill(name)
    await page.keyboard.press('Enter')
    await expect(listNote(page)).toContainText(`${name} added.`)
  }
}

/** Reloads the open job, and waits until its form is ready. */
async function reload(page: Page) {
  await page.reload()
  await expect(
    page.getByLabel('Time zone').getByRole('option').nth(5),
  ).toBeAttached()
}

async function saved(page: Page) {
  await save(page).click()
  await expect(page.getByText('Changes saved').first()).toBeVisible()
  await expect(save(page)).toBeDisabled()
}

const change = (company: string, name: string, what: string) =>
  queryDatabase(
    'open',
    `${what} where name = $1 and organization_id =
       (select id from organization where name = $2)`,
    [name, company],
  )

/** The names in a filter, without "All departments". */
const filterNames = async (page: Page, label: string) =>
  (await page.getByLabel(label).locator('option').allTextContents()).slice(1)

test('a department is added in the job form by keyboard, and counted', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Form Adders')
  await page.goto('/settings/departments')
  await expect(page.getByText('No departments yet')).toBeVisible()
  await addDepartments(page, 'Bar')

  await page.goto('/dashboard/jobs')
  await page.getByRole('link', { name: 'New job' }).click()
  await page.getByLabel('Job title').fill('Cook')
  await chooseLocation(page, 'Rome')
  const field = departmentField(page)
  await expect(field).toHaveValue('No department')
  await field.focus()
  await page.keyboard.type(' Kitchen ')
  await expect(options(page)).toHaveText(['Add "Kitchen"'])
  await page.keyboard.press('Enter')
  await expect(field).toHaveValue('Kitchen')
  await expect(field).toBeFocused()
  await expect(
    main(page).getByRole('status').filter({ hasText: 'Kitchen added.' }),
  ).toBeAttached()
  // Everything else that was typed is still there.
  await expect(page.getByLabel('Job title')).toHaveValue('Cook')
  await expect(locationField(page)).toHaveValue('Rome')
  await save(page).click()
  await expect(page.getByRole('heading', { name: 'Cook' })).toBeVisible()
  await expect(page.getByText('Kitchen, Rome')).toBeVisible()
  const details = page.url()
  await reload(page)
  await expect(field).toHaveValue('Kitchen')
  await expect(save(page)).toBeDisabled()

  await openDepartments(page)
  await expect(active(page)).toHaveText(['Bar', 'Kitchen'])
  await expect(row(page, 'Kitchen')).toContainText('In use: 1')
  await expect(
    page.getByRole('button', { name: 'Delete Kitchen' }),
  ).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Delete Bar' })).toBeVisible()

  // An exact name comes first, and the choice of none is found too.
  await addDepartments(page, 'Back Kitchen')
  await press(page, 'Move Back Kitchen up')
  await expect(active(page)).toHaveText(['Bar', 'Back Kitchen', 'Kitchen'])
  await page.goto(details)
  await reload(page)
  await field.fill('kitchen')
  await expect(options(page)).toHaveText(['Kitchen', 'Back Kitchen'])
  await field.fill('no department')
  await expect(options(page)).toHaveText(['No department'])
  await openDepartments(page)
  await press(page, 'Delete Back Kitchen')
  await expect(active(page)).toHaveText(['Bar', 'Kitchen'])

  // An existing one is found by typing, whatever its case.
  await page.goto(details)
  await reload(page)
  await field.fill(' KITCHEN ')
  await expect(options(page)).toHaveText(['Kitchen'])
  await field.fill('ba')
  await expect(options(page)).toHaveText(['Bar', 'Add "ba"'])
  await page.keyboard.press('Enter')
  await expect(field).toHaveValue('Bar')
  await expect(formNote(page)).toBeVisible()
  await press(page, 'Discard')
  await expect(field).toHaveValue('Kitchen')

  // Typing alone chooses nothing.
  await field.fill('Terrace')
  await chooseLocation(page, 'Milan')
  await expect(field).toHaveValue('Kitchen')
  await saved(page)
  await reload(page)
  await expect(field).toHaveValue('Kitchen')

  await field.click()
  await expect(options(page)).toHaveText(['No department', 'Bar', 'Kitchen'])
  await options(page).first().click()
  await saved(page)
  await reload(page)
  await expect(field).toHaveValue('No department')
})

test('a refused name is explained at the field, and nothing is lost', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Refused Names')
  await addDepartments(page, 'Kitchen', 'Old')
  await press(page, 'Archive Old')
  await expect(listNote(page)).toContainText('Old archived.')
  await createDraft(page, 'Cook', 'Food')
  await chooseDepartment(page, 'Kitchen')
  await chooseLocation(page, 'Rome')

  const field = departmentField(page)
  const refuse = async (name: string, message: string | RegExp) => {
    await field.fill(name)
    await options(page).last().click()
    await expect(field).toHaveAccessibleDescription(message)
    await expect(field).toHaveValue('Kitchen')
    await expect(locationField(page)).toHaveValue('Rome')
    await expect(save(page)).toBeEnabled()
  }
  // A teammate added it a moment ago. It can be chosen after that.
  await queryDatabase(
    'open',
    `insert into department (organization_id, name, position)
       select id, 'Terrace', 1 from organization where name = $1`,
    ['Refused Names'],
  )
  await refuse('terrace', 'There is already a department called "Terrace".')
  await field.fill('terrace')
  await expect(options(page)).toHaveText(['Terrace'])
  await refuse(
    'old',
    'There is already an archived department called "Old". An owner or admin can restore it in Settings.',
  )
  await refuse('x'.repeat(61), 'Use at most 60 characters.')
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  )
  await refuse('Bar', /./)
  await page.unroute('**/_serverFn/**')
  await chooseDepartment(page, 'Bar')
  await expect(field).toHaveAccessibleDescription('')
  await saved(page)
})

test('a department that is archived or deleted meanwhile is asked again', async ({
  page,
}) => {
  const company = 'Moving Teams'
  await signUpWithCompany(page, 'Olga Owner', company)
  await addDepartments(page, 'Kitchen', 'Bar')
  await createDraft(page, 'Cook', 'Food')
  const field = departmentField(page)
  for (const [name, what] of [
    ['Kitchen', 'update department set archived = true'],
    ['Bar', 'delete from department'],
  ] as const) {
    await chooseDepartment(page, name)
    await chooseLocation(page, `Near the ${name}`)
    await change(company, name, what)
    await save(page).click()
    await expect(field).toHaveAccessibleDescription(
      `"${name}" is no longer in the list. Choose another department.`,
    )
    await expect(field).toBeFocused()
    await expect(locationField(page)).toHaveValue(`Near the ${name}`)
    await expect(formNote(page)).toBeVisible()
  }
  await chooseDepartment(page, 'Terrace')
  await expect(field).toHaveAccessibleDescription('')
  await saved(page)

  // One the job already has can stay, until another one is chosen.
  await change(company, 'Terrace', 'update department set archived = true')
  await reload(page)
  await expect(field).toHaveValue('Terrace')
  await expect(field).toHaveAccessibleDescription('')
  await chooseLocation(page, 'Outside')
  await saved(page)
  // Enter chooses nothing when nothing is marked.
  await field.focus()
  await page.keyboard.press('Enter')
  await expect(options(page)).toHaveText(['No department'])
  await expect(field).not.toHaveAttribute('aria-activedescendant')
  await page.keyboard.press('Enter')
  await expect(options(page)).toHaveCount(0)
  await expect(field).toHaveValue('Terrace')
  await expect(save(page)).toBeDisabled()
  await page.keyboard.press('Enter')
  await page.keyboard.press('ArrowDown')
  await expect(field).toHaveAttribute('aria-activedescendant')
  await page.keyboard.press('Enter')
  await expect(field).toHaveValue('No department')
  await field.click()
  await expect(options(page)).toHaveText(['No department'])
})

test('a job can be saved when the departments cannot be loaded', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Lost Teams')
  await createDraft(page, 'Cook', 'Food')
  await chooseDepartment(page, 'Kitchen')
  await saved(page)
  await page.goto('/dashboard/jobs?status=draft')
  await expect(page.getByRole('link', { name: 'Cook' })).toBeVisible()
  // The answer to the list, which is the only one with "inUse".
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'POST') return route.continue()
    const response = await route.fetch()
    if ((await response.text()).includes('inUse')) await route.abort()
    else await route.fulfill({ response })
  })
  await page.getByRole('link', { name: 'Cook' }).click()
  await page.getByRole('link', { name: 'Details' }).click()
  const field = departmentField(page)
  await expect(field).toHaveValue('Kitchen')
  await expect(field).toHaveAccessibleDescription(
    'The departments could not be loaded. You can still save the job.',
    { timeout: 20_000 },
  )
  await field.fill('Bar')
  // In the list too.
  await expect(
    page.getByText(
      'The departments could not be loaded. You can still save the job.',
    ),
  ).toHaveCount(3)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Enter')
  await expect(options(page)).toHaveText(['No department'])
  await page.keyboard.press('Enter')
  await expect(options(page)).toHaveCount(0)
  await expect(field).toHaveValue('Kitchen')
  await expect(save(page)).toBeDisabled()
  await page.getByLabel('Job title').fill('Chef')
  await saved(page)
  await expect(page.getByRole('heading', { name: 'Chef' })).toBeVisible()
  await expect(page.getByText('Kitchen', { exact: true })).toBeVisible()
})

test('the list is managed in the settings, by mouse and keyboard', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tidy Teams')
  await addDepartments(page, 'Kitchen', 'Bar', 'Terrace')
  await page.getByText('Who can add a department?').click()
  await expect(page.getByText('Everyone on your team')).toBeVisible()

  await press(page, 'Rename Bar')
  await page.getByLabel('New name for Bar').fill(' ')
  await page.keyboard.press('Enter')
  await expect(main(page).getByRole('alert')).toHaveText(
    'Give the department a name.',
  )
  await page.getByLabel('New name for Bar').fill('KITCHEN')
  await page.keyboard.press('Enter')
  await expect(main(page).getByRole('alert')).toHaveText(
    'There is already a department called "Kitchen".',
  )
  await page.getByLabel('New name for Bar').fill('Drinks')
  await page.keyboard.press('Enter')
  await expect(active(page)).toHaveText(['Kitchen', 'Drinks', 'Terrace'])

  await press(page, 'Archive Drinks')
  await expect(active(page)).toHaveText(['Kitchen', 'Terrace'])
  await press(page, 'Restore Drinks')
  await expect(active(page)).toHaveText(['Kitchen', 'Terrace', 'Drinks'])
  await press(page, 'Delete Terrace')
  await expect(active(page)).toHaveText(['Kitchen', 'Drinks'])
  await press(page, 'Undo')
  await expect(active(page)).toHaveText(['Kitchen', 'Terrace', 'Drinks'])
  await page.getByLabel('Search departments').fill('dri')
  await expect(active(page)).toHaveText(['Drinks'])
  await page.getByLabel('Search departments').fill('')
  await expect(active(page)).toHaveCount(3)

  await page.getByRole('button', { name: 'Move Drinks up' }).focus()
  await page.keyboard.press('Enter')
  await expect(listNote(page)).toContainText('Drinks moved to place 2 of 3.')
  const handle = (name: string) => row(page, name).getByTitle('Drag to reorder')
  await handle('Kitchen').scrollIntoViewIfNeeded()
  const from = (await handle('Kitchen').boundingBox())!
  const to = (await handle('Terrace').boundingBox())!
  await page.mouse.move(from.x + 20, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + 20, to.y + to.height / 2 + 10, { steps: 10 })
  await page.mouse.up()
  await expect(listNote(page)).toContainText('Kitchen moved to place 3 of 3.')
  await page.reload()
  await expect(active(page)).toHaveText(['Drinks', 'Terrace', 'Kitchen'])
})

test('filters follow the saved order, and a new name shows everywhere', async ({
  page,
  browser,
  baseURL,
  request,
}) => {
  test.setTimeout(90_000)
  await signUpWithCompany(page, 'Olga Owner', 'Ordered Teams')
  for (const [title, name] of [
    ['Cook', 'Zoo'],
    ['Waiter', 'Alpha'],
    ['Host', 'Middle'],
  ] as const) {
    await createDraft(page, title, 'Text')
    await chooseDepartment(page, name)
    await saved(page)
    await publishDraft(page)
  }
  const details = page.url()
  await createDraft(page, 'Spy', 'Text')
  await chooseDepartment(page, 'Secret')
  await saved(page)

  await openDepartments(page)
  await press(page, 'Move Middle up')
  await expect(active(page)).toHaveText(['Zoo', 'Middle', 'Alpha', 'Secret'])
  await press(page, 'Archive Zoo')
  await expect(active(page)).toHaveText(['Middle', 'Alpha', 'Secret'])

  // A form that is open while someone gives its department another name.
  const other = await page.context().newPage()
  await other.goto(details)
  await reload(other)
  await chooseLocation(other, 'Rome')
  await press(page, 'Rename Middle')
  await page.getByLabel('New name for Middle').fill('New  Centre')
  await page.keyboard.press('Enter')
  await expect(listNote(page)).toContainText('is now called New Centre.')
  await saved(other)
  await expect(other.getByText('New Centre, Rome')).toBeVisible()
  await expect(departmentField(other)).toHaveValue('New  Centre')

  const order = ['New  Centre', 'Alpha', 'Zoo']
  const visitor = await newVisitor(browser, baseURL)
  for (const path of ['/jobs/ordered-teams', '/embed/ordered-teams']) {
    const body = await (await request.get(path)).text()
    expect(body, path).not.toMatch(/Secret|Middle|departmentId/)
    await visitor.goto(path)
    expect(await filterNames(visitor, 'Department')).toEqual(order)
    await expect(visitor.getByText('New Centre, Rome')).toBeVisible()
    await visitor.goto(`${path}?department=Alpha`)
    await expect(visitor.getByLabel('Department')).toHaveValue('Alpha')
    await expect(visitor.getByRole('link', { name: /Waiter/ })).toBeVisible()
    await expect(visitor.getByRole('link', { name: /Host/ })).toHaveCount(0)
  }
  await visitor.goto('/jobs/ordered-teams/host')
  await expect(visitor.getByText('New Centre, Rome')).toBeVisible()
  const post = await (await request.get('/jobs/ordered-teams/host')).text()
  expect(post).not.toContain('departmentId')
  const feed = (await (
    await request.get('/api/public/ordered-teams/jobs.json')
  ).json()) as { jobs: { department: string }[] }
  expect(feed.jobs.map((job) => job.department)).toEqual([
    'New  Centre',
    'Alpha',
    'Zoo',
  ])

  await page.goto('/settings/careers')
  for (const label of ['Show this department first', 'Preview department']) {
    expect(await filterNames(page, label)).toEqual(order)
  }
  await page
    .getByLabel('Show this department first')
    .selectOption('New  Centre')
  await expect(
    page.getByRole('region', { name: 'Jobs in the preview' }).getByText('Host'),
  ).toBeVisible()
  await page.goto('/dashboard/jobs')
  await expect(
    page.getByRole('main').getByRole('link', { name: 'Host' }),
  ).toBeVisible()
  expect(await filterNames(page, 'Department')).toEqual([
    'New  Centre',
    'Alpha',
    'Secret',
    'Zoo',
  ])
  await page.getByLabel('Department').selectOption('New  Centre')
  await page.getByLabel('Search title or location').fill('centre')
  await expect(
    page.getByRole('main').getByRole('link', { name: 'Host' }),
  ).toBeVisible()
  await expect(
    page.getByRole('main').getByRole('link', { name: 'Waiter' }),
  ).toHaveCount(0)
  await page.getByRole('link', { name: 'Draft' }).click()
  await expect(page.getByText('No draft jobs match')).toBeVisible()
})

test('a member adds departments in the job form, and nothing else', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Members Add')
  const member = await addTeammate(page, browser, 'Mia Mate')
  await createDraft(member, 'Cook', 'Food')
  await chooseDepartment(member, 'Kitchen')
  await saved(member)

  await openDepartments(page)
  await expect(active(page)).toHaveText(['Kitchen'])
  /** The same request, with the member's own session. */
  const asMember = async (act: () => Promise<void>) => {
    const sent = page.waitForRequest((request) => request.method() === 'POST')
    await act()
    const request = await sent
    const {
      cookie: _,
      'x-page-person': __,
      ...headers
    } = await request.allHeaders()
    const response = await member.request.post(request.url(), {
      headers: Object.fromEntries(
        Object.entries(headers).filter(([name]) => !name.startsWith(':')),
      ),
      data: request.postData()!,
    })
    expect(response.status()).toBe(403)
    expect(await response.text()).toContain('Only owners and admins')
  }
  await asMember(async () => {
    await press(page, 'Add department')
    await page.getByLabel('Name of the new department').fill('Bar')
    await page.keyboard.press('Enter')
  })
  await expect(listNote(page)).toContainText('Bar added.')
  await asMember(() => press(page, 'Move Bar up'))
  await expect(listNote(page)).toContainText('Bar moved')
  await asMember(async () => {
    await press(page, 'Rename Bar')
    await page.getByLabel('New name for Bar').fill('Drinks')
    await page.keyboard.press('Enter')
  })
  await expect(listNote(page)).toContainText('is now called Drinks.')
  await asMember(() => press(page, 'Archive Drinks'))
  await expect(listNote(page)).toContainText('Drinks archived.')
  await asMember(() => press(page, 'Restore Drinks'))
  await expect(listNote(page)).toContainText('Drinks restored.')
  await asMember(() => press(page, 'Delete Drinks'))
  await expect(listNote(page)).toContainText('Drinks deleted.')
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true })

  test('a long name fits everywhere', async ({ page }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Long Names')
    const long = 'x'.repeat(60)
    const expectFits = async () => {
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        page.url(),
      ).toBe(375)
    }
    await createDraft(page, 'Cook', 'Food')
    const field = departmentField(page)
    await field.fill(long)
    await expect(options(page)).toHaveText([`Add "${long}"`])
    await expectFits()
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route('**/_serverFn/**', async (route) => {
      if (route.request().method() === 'POST') await held
      await route.continue()
    })
    await options(page).tap()
    await expect(page.getByText(`Adding "${long}"…`)).toBeVisible()
    await expectFits()
    release()
    await expect(field).toHaveValue(long)
    await page.unroute('**/_serverFn/**')
    await field.tap()
    await expect(options(page)).toHaveCount(2)
    for (const part of [page.getByRole('listbox'), options(page).last()]) {
      expect(
        await part.evaluate((e) => e.scrollWidth - e.clientWidth),
      ).toBeLessThanOrEqual(0)
    }
    await page.keyboard.press('Escape')
    await saved(page)
    await publishDraft(page)
    await expect(page.getByText(long, { exact: true })).toBeVisible()
    await expectFits()
    // A second one, so that the filters show.
    await createDraft(page, 'Waiter', 'Food')
    await chooseDepartment(page, 'Bar')
    await saved(page)
    await publishDraft(page)
    for (const path of [
      '/settings/departments',
      '/settings/careers',
      '/dashboard/jobs',
      '/jobs/long-names',
      '/jobs/long-names/cook',
      '/embed/long-names',
      '/embed/long-names/cook',
    ]) {
      await page.goto(path)
      await expect(page.getByText(long).first()).toBeAttached()
      await expectFits()
    }
  })
})
