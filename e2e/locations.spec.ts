import type { Page } from '@playwright/test'
import {
  addTeammate,
  chooseDepartment,
  chooseLocation,
  closeJob,
  comeBack,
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

// What locations share with departments is mostly tested in departments.spec.ts.

const main = (page: Page) => page.getByRole('main')
const row = (page: Page, name: string) =>
  main(page).getByRole('listitem').filter({ hasText: name })
/** The names in the settings, each with its address right after it. */
const active = (page: Page) =>
  main(page).locator('ol [data-item] > span:first-of-type')
const listNote = (page: Page) => main(page).getByRole('status').last()
const press = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true }).click()
const options = (page: Page) => page.getByRole('listbox').getByRole('option')
const save = (page: Page) =>
  page.getByRole('button', { name: /^Save (draft|changes)$/ })

async function openLocations(page: Page) {
  await page.goto('/settings/locations')
  // Works once React is ready.
  await expect(async () => {
    await press(page, 'Add location')
    await page.getByRole('button', { name: 'Cancel' }).click({ timeout: 1000 })
  }).toPass()
}

async function addLocations(page: Page, ...names: string[]) {
  await openLocations(page)
  for (const name of names) {
    await press(page, 'Add location')
    await page.getByLabel('Name of the new location').fill(name)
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

/** Gives a location an address in the settings, which are open. */
async function saveAddress(
  page: Page,
  name: string,
  parts: Record<string, string>,
  country: string,
) {
  await press(page, `Edit address of ${name}`)
  for (const [label, value] of Object.entries(parts)) {
    await page.getByLabel(label).fill(value)
  }
  await page.getByLabel('Country').selectOption(country)
  await press(page, 'Save address')
  await expect(listNote(page)).toContainText(`Address of ${name} saved.`)
}

const change = (company: string, name: string, what: string) =>
  queryDatabase(
    'open',
    `${what} where name = $1 and organization_id =
       (select id from organization where name = $2)`,
    [name, company],
  )

const filterNames = async (page: Page, label: string) =>
  (await page.getByLabel(label).locator('option').allTextContents()).slice(1)

test('a location is added in the job form by keyboard, and counted', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Place Adders')
  await page.goto('/settings/locations')
  await expect(page.getByText('No locations yet')).toBeVisible()
  await expect(
    page.getByText(
      "Search engines and job sites use it to show your jobs to people nearby. It is not shown on your careers page, but it is public: it is in the data of the page of each open, listed job, and in your job feed (without the street). For a remote job only the country is used. Don't enter a private address.",
    ),
  ).toBeAttached()
  await addLocations(page, 'Bonn')

  await page.goto('/dashboard/jobs')
  await page.getByRole('link', { name: 'New job' }).click()
  await page.getByLabel('Job title').fill('Cook')
  // A department and a location, one right after the other.
  await departmentField(page).focus()
  await page.keyboard.type('Kitchen')
  await page.keyboard.press('Enter')
  const field = locationField(page)
  await expect(field).toHaveValue('No location')
  await field.focus()
  await page.keyboard.type(' Berlin ')
  await expect(options(page)).toHaveText(['Add "Berlin"'])
  await page.keyboard.press('Enter')
  await expect(field).toHaveValue('Berlin')
  await expect(field).toBeFocused()
  await expect(departmentField(page)).toHaveValue('Kitchen')
  await expect(page.getByLabel('Job title')).toHaveValue('Cook')
  await save(page).click()
  await expect(page.getByText('Kitchen, Berlin')).toBeVisible()
  const details = page.url()
  await reload(page)
  await expect(field).toHaveValue('Berlin')
  await expect(departmentField(page)).toHaveValue('Kitchen')

  // An existing one is found by typing, whatever its case.
  await field.fill(' BERLIN ')
  await expect(options(page)).toHaveText(['Berlin'])
  await field.fill('bon')
  await options(page).first().click()
  await expect(field).toHaveValue('Bonn')
  await press(page, 'Discard')
  await expect(field).toHaveValue('Berlin')
  // Typing alone chooses nothing.
  await field.fill('Paris')
  await page.getByLabel('Job title').fill('Chef')
  await expect(field).toHaveValue('Berlin')
  await saved(page)

  await openLocations(page)
  await expect(active(page)).toHaveText(['BonnNo address', 'BerlinNo address'])
  await expect(row(page, 'Berlin')).toContainText('In use: 1')
  await expect(page.getByRole('button', { name: 'Delete Berlin' })).toHaveCount(
    0,
  )

  await page.goto(details)
  await reload(page)
  await field.click()
  await expect(options(page)).toHaveText(['No location', 'Bonn', 'Berlin'])
  await options(page).first().click()
  await saved(page)
  await reload(page)
  await expect(field).toHaveValue('No location')
})

test('the department and the location do not affect each other', async ({
  page,
}) => {
  const company = 'Two Fields'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createDraft(page, 'Cook', 'Food')
  await reload(page)
  const department = departmentField(page)
  const location = locationField(page)

  // A refused name is explained at its own field, and stays there.
  const long = 'x'.repeat(61)
  await location.fill(long)
  await options(page).click()
  const tooLong = /^Use at most 60 characters\./
  await expect(location).toHaveAccessibleDescription(tooLong)
  await expect(department).toHaveAccessibleDescription('')
  await department.click()
  await options(page).first().click()
  await expect(save(page)).toBeDisabled()
  await expect(location).toHaveAccessibleDescription(tooLong)
  await chooseDepartment(page, 'Kitchen')
  await expect(location).toHaveAccessibleDescription(tooLong)

  // Both are added at the same time, and saving waits for both.
  const releases: (() => void)[] = []
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'POST') {
      await new Promise<void>((resolve) => releases.push(resolve))
    }
    await route.continue()
  })
  await department.fill('Bar')
  await options(page).last().click()
  await location.fill('Rome')
  await options(page).last().click()
  await expect(department).toHaveAccessibleDescription('Adding "Bar"…')
  await expect(location).toHaveAccessibleDescription('Adding "Rome"…')
  await expect(save(page)).toBeDisabled()
  releases[0]!()
  await expect(department).toHaveValue('Bar')
  await expect(location).toHaveAccessibleDescription('Adding "Rome"…')
  await expect(save(page)).toBeDisabled()
  releases[1]!()
  await expect(location).toHaveValue('Rome')
  await page.unroute('**/_serverFn/**')
  await saved(page)
  await expect(page.getByText('Bar, Rome')).toBeVisible()

  // Someone takes the choice away before it is saved.
  for (const [name, what] of [
    ['Milan', 'update location set archived = true'],
    ['Paris', 'delete from location'],
  ] as const) {
    await chooseLocation(page, name)
    await change(company, name, what)
    await save(page).click()
    await expect(location).toHaveAccessibleDescription(
      `"${name}" is no longer in the list. Choose another location.`,
    )
    await expect(location).toBeFocused()
    await expect(department).toHaveValue('Bar')
    await expect(department).toHaveAccessibleDescription('')
  }
  await chooseLocation(page, 'Rome')
  await expect(save(page)).toBeDisabled()

  // Only the locations cannot be loaded: nothing else has a "countryCode".
  await page.goto('/dashboard/jobs?status=draft')
  await expect(page.getByRole('link', { name: 'Cook' })).toBeVisible()
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'POST') return route.continue()
    const response = await route.fetch()
    if ((await response.text()).includes('countryCode')) await route.abort()
    else await route.fulfill({ response })
  })
  await page.getByRole('link', { name: 'Cook' }).click()
  await page.getByRole('link', { name: 'Details' }).click()
  await expect(location).toHaveAccessibleDescription(
    'The locations could not be loaded. You can still save the job.',
    { timeout: 20_000 },
  )
  await expect(location).toHaveValue('Rome')
  await expect(department).toHaveAccessibleDescription('')
  await chooseDepartment(page, 'Terrace')
  await saved(page)
  await expect(page.getByText('Terrace, Rome')).toBeVisible()
})

test('the list is managed in the settings, by mouse and keyboard', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tidy Places')
  await addLocations(page, 'Berlin', 'Bonn', 'Rome')
  await page.getByText('What is the address for?').click()
  await expect(page.getByText("Don't enter a private address.")).toBeVisible()

  await press(page, 'Rename Bonn')
  await page.getByLabel('New name for Bonn').fill('ROME')
  await page.keyboard.press('Enter')
  await expect(main(page).getByRole('alert')).toHaveText(
    'There is already a location called "Rome".',
  )
  await page.getByLabel('New name for Bonn').fill('Cologne')
  await page.keyboard.press('Enter')
  const names = (...all: string[]) =>
    expect(active(page)).toHaveText(all.map((name) => new RegExp(`^${name}`)))
  await names('Berlin', 'Cologne', 'Rome')

  // Archived ones keep their address, and it can be changed.
  await press(page, 'Archive Cologne')
  await names('Berlin', 'Rome')
  await saveAddress(page, 'Cologne', { City: 'Köln' }, 'Germany')
  await expect(row(page, 'Cologne')).toContainText('Köln, Germany')
  await press(page, 'Restore Cologne')
  await names('Berlin', 'Rome', 'Cologne')

  // Undoing a deletion brings back the place and the address.
  await saveAddress(page, 'Rome', { 'Street and number': 'Via 1' }, 'Italy')
  await press(page, 'Delete Rome')
  await names('Berlin', 'Cologne')
  await press(page, 'Undo')
  await expect(active(page)).toHaveText([
    'BerlinNo address',
    'RomeVia 1, Italy',
    'CologneKöln, Germany',
  ])

  await page.getByLabel('Search locations').fill('col')
  await names('Cologne')
  await page.getByLabel('Search locations').fill('')
  await names('Berlin', 'Rome', 'Cologne')
  await page.getByRole('button', { name: 'Move Cologne up' }).focus()
  await page.keyboard.press('Enter')
  await expect(listNote(page)).toContainText('Cologne moved to place 2 of 3.')
  const handle = (name: string) => row(page, name).getByTitle('Drag to reorder')
  await handle('Berlin').scrollIntoViewIfNeeded()
  const from = (await handle('Berlin').boundingBox())!
  const to = (await handle('Rome').boundingBox())!
  await page.mouse.move(from.x + 20, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + 20, to.y + to.height / 2 + 10, { steps: 10 })
  await page.mouse.up()
  await expect(listNote(page)).toContainText('Berlin moved to place 3 of 3.')
  await page.reload()
  await names('Cologne', 'Rome', 'Berlin')
})

test('an address is entered, changed and cleared by keyboard', async ({
  page,
}) => {
  const company = 'Key Places'
  await signUpWithCompany(page, 'Olga Owner', company)
  await addLocations(page, 'Office', 'Depot')
  const edit = page.getByRole('button', { name: 'Edit address of Office' })
  const street = page.getByLabel('Street and number')
  const type = async (...parts: string[]) => {
    for (const part of parts) {
      await page.keyboard.type(part)
      await page.keyboard.press('Tab')
    }
  }
  await edit.focus()
  await page.keyboard.press('Enter')
  await expect(street).toBeFocused()
  await expect(
    page.getByRole('form', { name: 'Address of Office' }),
  ).toHaveAccessibleDescription(
    'Search engines and job sites can see this address when an open, listed job here is not remote. For a remote job they see only the country.',
  )
  await expect(page.getByLabel('City')).toHaveAccessibleDescription(
    /the name of the location as the city/,
  )
  // The last one ends on the country, where typing chooses.
  await type('Main Street 1', '10115', 'Berlin', 'BE')
  await expect(page.getByLabel('Country')).toBeFocused()
  await page.keyboard.type('Germany')
  await expect(page.getByLabel('Country')).toHaveValue('DE')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(listNote(page)).toContainText('Address of Office saved.')
  await expect(edit).toBeFocused()
  const full = 'Main Street 1, 10115 Berlin, BE, Germany'
  await expect(row(page, 'Office')).toContainText(full)
  await page.reload()
  await expect(row(page, 'Office')).toContainText(full)

  // Works once React is ready. Escape and "Cancel" keep the old one.
  await expect(async () => {
    await edit.press('Enter')
    await expect(street).toBeFocused({ timeout: 1000 })
  }).toPass()
  await street.fill('Elsewhere')
  page.once('dialog', (dialog) => dialog.accept())
  await page.keyboard.press('Escape')
  await expect(edit).toBeFocused()
  await edit.press('Enter')
  await expect(street).toHaveValue('Main Street 1')
  await street.fill('Elsewhere')
  // A search does not take away what is typed.
  await page.getByLabel('Search locations').fill('depot')
  await expect(page.getByText('Clear the search to change')).toBeVisible()
  await expect(street).toHaveValue('Elsewhere')
  await press(page, 'Cancel')
  await expect(edit).toBeFocused()
  await expect(page.getByLabel('Search locations')).toHaveValue('')
  await expect(row(page, 'Office')).toContainText(full)

  // Only one thing is edited at a time.
  await edit.click()
  await press(page, 'Rename Depot')
  await expect(street).toHaveCount(0)
  await edit.click()
  await expect(page.getByLabel('New name for Depot')).toHaveCount(0)

  // What is too long, or cannot be saved, is not lost.
  await page.getByLabel('Postal code').fill('1'.repeat(21))
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('Postal code')).toHaveAccessibleDescription(
    'Use at most 20 characters.',
  )
  await expect(page.getByLabel('Postal code')).toBeFocused()
  await page.getByLabel('Postal code').fill('10117')
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  )
  await press(page, 'Save address')
  await expect(main(page).getByRole('alert')).toHaveText(/./)
  await expect(page.getByRole('button', { name: 'Save address' })).toBeFocused()
  await expect(page.getByLabel('Postal code')).toHaveValue('10117')
  await page.unroute('**/_serverFn/**')
  await page.getByLabel('Postal code').press('Enter')
  await expect(row(page, 'Office')).toContainText('10117 Berlin')

  await edit.press('Enter')
  for (let part = 0; part < 4; part++) {
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Delete')
    await page.keyboard.press('Tab')
  }
  await page.keyboard.type('No country')
  await expect(page.getByLabel('Country')).toHaveValue('')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(row(page, 'Office')).toContainText('No address')

  // Someone else deletes the location meanwhile.
  await edit.click()
  await street.fill('Nowhere')
  await change(company, 'Office', 'delete from location')
  await page.keyboard.press('Enter')
  await expect(page.getByText('Someone else deleted "Office".')).toBeVisible()
  await expect(listNote(page)).toBeEmpty()
  await expect(street).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Add location' })).toBeFocused()
})

test('a typed address is not dropped unasked', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Asking Places')
  await addLocations(page, 'Berlin', 'Bonn')
  await saveAddress(page, 'Berlin', { City: 'Berlin' }, 'Germany')
  let leave = false
  let asked: string[] = []
  page.on('dialog', (dialog) => {
    asked.push(dialog.message())
    return leave ? dialog.accept() : dialog.dismiss()
  })
  const question = 'You have unsaved changes. Leave without saving?'
  const city = page.getByLabel('City')
  const country = page.getByLabel('Country')
  const jobs = page.getByRole('link', { name: 'Jobs', exact: true })
  const open = () => press(page, 'Edit address of Berlin')

  // Also when only the country is another one.
  for (const [edit, isKept] of [
    [() => city.fill('Potsdam'), () => expect(city).toHaveValue('Potsdam')],
    [
      () => country.selectOption('Austria'),
      () => expect(country).toHaveValue('AT'),
    ],
  ] as const) {
    for (const [opener, opened] of [
      ['Rename Bonn', page.getByLabel('New name for Bonn')],
      [
        'Edit address of Bonn',
        page.getByRole('form', { name: 'Address of Bonn' }),
      ],
      ['Add location', page.getByLabel('Name of the new location')],
    ] as const) {
      await open()
      await edit()
      asked = []
      leave = false
      await press(page, opener)
      expect(asked).toEqual([question])
      await isKept()
      await expect(opened).toHaveCount(0)
      leave = true
      await press(page, opener)
      await expect(opened).toBeVisible()
      await expect(city).toHaveCount(opener.startsWith('Edit') ? 1 : 0)
      await page.keyboard.press('Escape')
    }
  }

  // Put back, or not changed at all.
  asked = []
  await open()
  await city.fill('Potsdam')
  await city.fill('Berlin ')
  await country.selectOption('Austria')
  await country.selectOption('Germany')
  await press(page, 'Rename Bonn')
  await expect(page.getByLabel('New name for Bonn')).toBeVisible()
  expect(asked).toEqual([])

  await open()
  await city.fill('Potsdam')
  leave = false
  await jobs.click()
  await expect.poll(() => asked).toEqual([question])
  await expect(city).toHaveValue('Potsdam')

  // The save goes on elsewhere, and says there that it failed.
  asked = []
  const { promise, resolve } = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    await promise
    await route.abort()
  })
  await press(page, 'Save address')
  await jobs.click()
  await expect(
    page.getByRole('heading', { name: 'Post your first job' }),
  ).toBeVisible()
  resolve()
  await expect(
    page.getByText(/^The address of Berlin was not saved\. ./),
  ).toBeVisible()
  expect(asked).toEqual([])
})

test('an address stays as it was sent while it is saved', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Held Places')
  await addLocations(page, 'Berlin')
  await press(page, 'Edit address of Berlin')
  const country = page.getByLabel('Country')
  const sent = {
    'Street and number': 'Main Street 1',
    'Postal code': '14467',
    City: 'Potsdam',
    'Region or state': 'BB',
  }
  for (const [label, value] of Object.entries(sent))
    await page.getByLabel(label).fill(value)
  await country.selectOption('Germany')
  for (const works of [false, true]) {
    const held = Promise.withResolvers<void>()
    await page.route('**/_serverFn/**', async (route) => {
      if (route.request().method() === 'GET') return route.continue()
      await held.promise
      await (works ? route.continue() : route.abort())
    })
    await press(page, 'Save address')
    for (const [label, value] of Object.entries(sent)) {
      await expect(page.getByLabel(label)).not.toBeEditable()
      await page.getByLabel(label).focus()
      await page.keyboard.type('x')
      await expect(page.getByLabel(label)).toHaveValue(value)
    }
    await expect(country).toBeDisabled()
    // The way out is still there, and the save goes on.
    if (works) {
      await page.keyboard.press('Escape')
      await expect(country).toHaveCount(0)
    }
    held.resolve()
    if (!works) {
      await expect(main(page).getByRole('alert')).toHaveText(/./)
      for (const [label, value] of Object.entries(sent)) {
        await expect(page.getByLabel(label)).toBeEditable()
        await expect(page.getByLabel(label)).toHaveValue(value)
      }
      await expect(country).toBeEnabled()
      await expect(country).toHaveValue('DE')
    }
    await page.unrouteAll({ behavior: 'wait' })
  }
  await expect(listNote(page)).toContainText('Address of Berlin saved.')
  await expect(row(page, 'Berlin')).toContainText('14467 Potsdam')
})

test('an open address follows a teammate who clears it', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Cleared Places')
  await addLocations(page, 'Berlin')
  const full = {
    'Street and number': 'Main Street 1',
    'Postal code': '10115',
    City: 'Berlin',
    'Region or state': 'BE',
  }
  await saveAddress(page, 'Berlin', full, 'Germany')
  await press(page, 'Edit address of Berlin')
  await page.getByLabel('City').fill('Potsdam')

  const other = await page.context().newPage()
  await openLocations(other)
  const nothing = Object.fromEntries(Object.keys(full).map((key) => [key, '']))
  await saveAddress(other, 'Berlin', nothing, 'No country')
  // This one always follows, so it says when the new data is there. The page does
  // not ask again within a second.
  await expect(async () => {
    await comeBack(page)
    await expect(page.getByLabel('Country')).toHaveValue('', { timeout: 500 })
  }).toPass()
  for (const label of ['Street and number', 'Postal code', 'Region or state'])
    await expect(page.getByLabel(label)).toHaveValue('')
  await expect(page.getByLabel('City')).toHaveValue('Potsdam')
})

test('nothing can be opened while a change is being saved', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Slow Places')
  await addLocations(page, 'Berlin', 'Bonn', 'Rome')
  await press(page, 'Archive Rome')
  await expect(listNote(page)).toContainText('Rome archived.')
  const openers = main(page).getByRole('button', {
    name: /^(Rename|Edit address|Add location)/,
  })
  await expect(openers).toHaveCount(7)
  for (const fails of [true, false]) {
    const { promise, resolve } = Promise.withResolvers<void>()
    await page.route('**/_serverFn/**', async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      await promise
      await (fails ? route.abort() : route.continue())
    })
    await press(page, 'Move Bonn up')
    for (const opener of await openers.all())
      await expect(opener).toBeDisabled()
    resolve()
    for (const opener of await openers.all()) await expect(opener).toBeEnabled()
    await page.unroute('**/_serverFn/**')
  }
  await expect(listNote(page)).toContainText('Bonn moved to place 1 of 2.')

  for (const name of ['Berlin', 'Bonn']) await press(page, `Archive ${name}`)
  await expect(page.getByText('No active locations')).toBeVisible()
  await expect(page.getByText('No locations yet')).toHaveCount(0)
  for (const name of ['Berlin', 'Bonn', 'Rome']) {
    await press(page, `Delete ${name}`)
  }
  await expect(page.getByText('No locations yet')).toBeVisible()
  await expect(page.getByText('No active locations')).toHaveCount(0)
})

test('filters follow the saved order, and only search engines get the address', async ({
  page,
  browser,
  baseURL,
  request,
}) => {
  test.setTimeout(120_000)
  await signUpWithCompany(page, 'Olga Owner', 'Ordered Places')
  for (const [title, place, workplace] of [
    ['Cook', 'Zoo', 'On-site'],
    ['Waiter', 'Alpha', 'Remote'],
    ['Host', 'Middle', 'On-site'],
  ] as const) {
    await createDraft(page, title, 'Text')
    await chooseLocation(page, place)
    await chooseDepartment(page, title === 'Host' ? 'Hall' : 'Food')
    await press(page, workplace)
    await saved(page)
    await publishDraft(page)
  }
  const details = page.url()
  await createDraft(page, 'Spy', 'Text')
  await chooseLocation(page, 'Secret')
  await saved(page)

  await openLocations(page)
  const parts = {
    'Street and number': 'Hidden Street 1',
    'Postal code': 'PC-10115',
    City: 'Citytown',
    'Region or state': 'Regionia',
  }
  await press(page, 'Move Middle up')
  await expect(active(page).nth(1)).toContainText('Middle')
  await press(page, 'Archive Zoo')
  await expect(active(page)).toHaveCount(3)

  // A form that is open while its location gets another name and an address.
  const other = await page.context().newPage()
  await other.goto(details)
  await reload(other)
  await other.getByLabel('Job title').fill('Host')
  await press(page, 'Rename Middle')
  await page.getByLabel('New name for Middle').fill('Centre')
  await page.keyboard.press('Enter')
  await expect(listNote(page)).toContainText('is now called Centre.')
  for (const name of ['Centre', 'Alpha', 'Zoo']) {
    await saveAddress(page, name, parts, 'Germany')
  }
  await other
    .getByRole('textbox', { name: 'Description' })
    .fill('A better text')
  await saved(other)
  await expect(other.getByText('Hall, Centre')).toBeVisible()
  await expect(locationField(other)).toHaveValue('Centre')

  const html = async (path: string) => (await request.get(path)).text()
  const inAddress = /Hidden Street|PC-10115|Citytown|Regionia/
  const order = ['Centre', 'Alpha', 'Zoo']
  const visitor = await newVisitor(browser, baseURL)
  for (const path of ['/jobs/ordered-places', '/embed/ordered-places']) {
    const body = await html(path)
    expect(body, path).not.toMatch(inAddress)
    expect(body, path).not.toMatch(/Secret|Middle|locationId|countryCode/)
    await visitor.goto(path)
    expect(await filterNames(visitor, 'Location')).toEqual(order)
    await expect(visitor.getByText('Hall, Centre')).toBeVisible()
    await visitor.goto(`${path}?location=Alpha&department=Food`)
    await expect(visitor.getByLabel('Location')).toHaveValue('Alpha')
    await expect(visitor.getByRole('link', { name: /Waiter/ })).toBeVisible()
    await expect(visitor.getByRole('link', { name: /Cook|Host/ })).toHaveCount(
      0,
    )
    await visitor.getByLabel('Location').selectOption('Zoo')
    await expect(visitor.getByRole('link', { name: /Cook/ })).toBeVisible()
    await visitor.reload()
    await expect(visitor.getByRole('link', { name: /Cook/ })).toBeVisible()
    await expect(visitor.getByRole('link', { name: /Waiter/ })).toHaveCount(0)
  }
  const feed = await html('/api/public/ordered-places/jobs.json')
  expect(feed).not.toMatch(inAddress)
  const { jobs } = JSON.parse(feed) as { jobs: { location: string }[] }
  expect(jobs.map((job) => job.location)).toEqual(['Centre', 'Alpha', 'Zoo'])

  /** The data for search engines in a page, or nothing. */
  const posting = async (path: string) => {
    const [, data] =
      /<script[^>]*application\/ld\+json[^>]*>(.*?)<\/script>/s.exec(
        await html(path),
      ) ?? []
    return data && (JSON.parse(data) as Record<string, unknown>)
  }
  const host = '/jobs/ordered-places/host'
  expect(await posting(host)).toMatchObject({
    jobLocation: {
      '@type': 'Place',
      address: {
        '@type': 'PostalAddress',
        streetAddress: 'Hidden Street 1',
        postalCode: 'PC-10115',
        addressLocality: 'Citytown',
        addressRegion: 'Regionia',
        addressCountry: 'DE',
      },
    },
  })
  expect(await posting('/jobs/ordered-places/waiter')).toMatchObject({
    applicantLocationRequirements: { '@type': 'Country', name: 'Germany' },
  })
  for (const path of [
    '/jobs/ordered-places/waiter',
    '/embed/ordered-places/host',
    '/embed/ordered-places/waiter',
  ]) {
    expect(await html(path), path).not.toMatch(inAddress)
  }

  await page.goto('/settings/careers')
  for (const label of ['Show this location first', 'Preview location']) {
    expect(await filterNames(page, label)).toEqual(order)
  }
  await page.getByLabel('Show this location first').selectOption('Centre')
  await expect(page.getByText('data-location="Centre"')).toBeVisible()
  await expect(
    page.getByRole('region', { name: 'Jobs in the preview' }).getByText('Host'),
  ).toBeVisible()
  await page.goto('/dashboard/jobs?q=centre%20hall%20host')
  await expect(
    page.getByRole('main').getByRole('link', { name: 'Host' }),
  ).toBeVisible()
  await expect(
    page.getByRole('main').getByRole('link', { name: 'Waiter' }),
  ).toHaveCount(0)

  // Not for a job that is unlisted, or that only the team can see.
  await reload(other)
  await other.getByRole('radio', { name: /^Unlisted/ }).check()
  await saved(other)
  expect(await html(host)).toContain('Hall, Centre')
  expect(await html(host)).not.toMatch(inAddress)
  expect(await html('/jobs/ordered-places')).not.toContain('Centre')
  await closeJob(other)
  await expect(other.getByText('Job closed')).toBeVisible()
  const preview = await (await page.request.get(host)).text()
  expect(preview).toContain('Hall, Centre')
  expect(preview).not.toMatch(inAddress)
})

test('a member adds locations in the job form, and nothing else', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Places Members')
  const member = await addTeammate(page, browser, 'Mia Mate')
  await createDraft(member, 'Cook', 'Food')

  /** The same request, with the member's own session. */
  const asMember = async (
    act: () => Promise<void>,
    from = page,
    edit = (data: string) => data,
  ) => {
    const sent = from.waitForRequest((request) => request.method() === 'POST')
    await act()
    const request = await sent
    const {
      cookie: _,
      'x-page-person': __,
      ...headers
    } = await request.allHeaders()
    return member.request.post(request.url(), {
      headers: Object.fromEntries(
        Object.entries(headers).filter(
          ([name]) => !name.startsWith(':') && name !== 'content-length',
        ),
      ),
      data: edit(request.postData()!),
    })
  }
  const refused = async (act: () => Promise<void>) => {
    const response = await asMember(act)
    expect(response.status()).toBe(403)
    expect(await response.text()).toContain('Only owners and admins')
  }

  // Adding in the job form cannot set an address.
  await chooseLocation(member, 'Office')
  await saved(member)
  await openLocations(page)
  await expect(active(page)).toHaveText(['OfficeNo address'])
  let sent = ''
  const sneaky = await asMember(
    () => chooseLocation(member, 'Depot'),
    member,
    (data) =>
      (sent = data
        .replace('"k":["name"]', '"k":["name","address"]')
        .replace(
          /"v":\[(\{[^{}]*)"Depot"([^{}]*\})\]/,
          '"v":[$1"Barn"$2,{"t":10,"i":9,"p":{"k":["city"],"v":[{"t":1,"s":"Secret City"}]},"o":0}]',
        )),
  )
  expect(sent).toMatch(/"name","address".*"Barn".*"Secret City"/)
  expect(sneaky.status()).toBe(200)
  await page.reload()
  await expect(row(page, 'Barn')).toContainText('No address')

  await openLocations(page)
  await refused(async () => {
    await press(page, 'Add location')
    await page.getByLabel('Name of the new location').fill('Bar')
    await page.keyboard.press('Enter')
  })
  await expect(listNote(page)).toContainText('Bar added.')
  await refused(() => press(page, 'Move Bar up'))
  await expect(listNote(page)).toContainText('Bar moved')
  await refused(async () => {
    await press(page, 'Rename Bar')
    await page.getByLabel('New name for Bar').fill('Pub')
    await page.keyboard.press('Enter')
  })
  await expect(listNote(page)).toContainText('is now called Pub.')
  await refused(async () => {
    await press(page, 'Edit address of Pub')
    await page.getByLabel('City').fill('London')
    await page.keyboard.press('Enter')
  })
  await expect(listNote(page)).toContainText('Address of Pub saved.')
  await refused(() => press(page, 'Archive Pub'))
  await expect(listNote(page)).toContainText('Pub archived.')
  await refused(() => press(page, 'Restore Pub'))
  await expect(listNote(page)).toContainText('Pub restored.')
  await refused(() => press(page, 'Delete Pub'))
  await expect(listNote(page)).toContainText('Pub deleted.')

  await member.goto('/settings/locations')
  await expect(member.getByText(/Only owners and admins/)).toBeVisible()
  await expect(member.getByText('Office')).toHaveCount(0)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true })

  test('a long name and address fit everywhere', async ({ page }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Long Places')
    const long = 'x'.repeat(60)
    const expectFits = async () => {
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        page.url(),
      ).toBe(375)
    }
    await createDraft(page, 'Cook', 'Food')
    await locationField(page).fill(long)
    await expect(options(page)).toHaveText([`Add "${long}"`])
    await expectFits()
    await options(page).tap()
    await expect(locationField(page)).toHaveValue(long)
    await saved(page)
    await publishDraft(page)
    await expectFits()
    // A second one, so that the filters show.
    await createDraft(page, 'Waiter', 'Food')
    await chooseLocation(page, 'Bonn')
    await saved(page)
    await publishDraft(page)

    await openLocations(page)
    await press(page, `Edit address of ${long}`)
    await page.getByLabel('Street and number').fill('s'.repeat(120))
    await page.getByLabel('Postal code').fill('p'.repeat(20))
    await page.getByLabel('City').fill('c'.repeat(80))
    await page.getByLabel('Region or state').fill('r'.repeat(80))
    await page.getByLabel('Country').selectOption({ value: 'GS' })
    await expectFits()
    await press(page, 'Save address')
    await expect(listNote(page)).toContainText('saved.')
    await expectFits()
    for (const path of [
      '/settings/locations',
      '/settings/careers',
      '/dashboard/jobs',
      '/jobs/long-places',
      '/jobs/long-places/cook',
      '/embed/long-places',
      '/embed/long-places/cook',
    ]) {
      await page.goto(path)
      await expect(page.getByText(long).first()).toBeAttached()
      await expectFits()
    }
  })
})
