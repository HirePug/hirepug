import type { Page } from '@playwright/test'
import {
  addTeammate,
  chooseLocation,
  closeJob,
  createCompany,
  createDraft,
  expect,
  holdReload,
  holdScripts,
  holdSending,
  locationField,
  publishJob,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const elements = [
  'title',
  'date',
  'referencenumber',
  'requisitionid',
  'url',
  'company',
  'city',
  'state',
  'country',
  'postalcode',
  'salary',
  'jobtype',
  'remotetype',
  'experience',
  'description',
]

const note = (page: Page) =>
  page.getByText(/Job boards need a location|improves visibility/)
const press = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true }).click()
const isTooWide = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
const experience = (page: Page) => page.getByLabel('Experience level')

async function save(page: Page) {
  await press(page, 'Save changes')
  await expect(page.getByText('Changes saved').first()).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Save changes' }),
  ).toBeDisabled()
}

/** Reloads the open job, and waits until its form is ready. */
async function reload(page: Page) {
  await page.reload()
  await expect(
    page.getByLabel('Time zone').getByRole('option').nth(5),
  ).toBeAttached()
}

/** Gives a location an address, or adds one that has it. */
const setAddress = (
  company: string,
  name: string,
  [region, postalCode, country]: [string, string, string],
) =>
  queryDatabase(
    'open',
    `insert into location (organization_id, name, position, address, city,
       region, postal_code, country_code)
     select id, $2, 100, 'Hidden Street 1', 'Berlin', $3, $4, $5
     from organization where name = $1
     on conflict (organization_id, lower(name)) do update
     set region = $3, postal_code = $4, country_code = $5`,
    [company, name, region, postalCode, country],
  )

/** The section "Job boards" in the settings of the careers page. */
const boards = (page: Page) =>
  page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Job boards' }) })
const boardEmail = (page: Page) =>
  page.getByLabel('Email of your account at the job board')
const saveEmail = (page: Page) =>
  page.getByRole('button', { name: 'Save email' })
const publicNote =
  'Optional. It is public: anyone who opens the feed can see it.'

/** What an XML parser reads in the feed. */
async function readFeed(page: Page, slug: string) {
  const response = await page.request.get(`/api/public/${slug}/jobs.xml`)
  expect(response.status()).toBe(200)
  return page.evaluate(
    (xml) => {
      const parsed = new DOMParser().parseFromString(xml, 'application/xml')
      if (parsed.querySelector('parsererror')) throw new Error(xml)
      const [source] = parsed.children
      const children = [...source!.children]
      return {
        root: source!.tagName,
        about: children
          .filter(({ tagName }) => tagName !== 'job')
          .map(({ tagName, textContent }) => [tagName, textContent]),
        jobs: children
          .filter(({ tagName }) => tagName === 'job')
          .map((job) =>
            [...job.children].map(({ tagName, textContent }) => [
              tagName,
              textContent,
            ]),
          ),
      }
    },
    await response.text(),
  )
}

test('the feed has the open, public jobs of one company', async ({
  page,
  request,
}) => {
  const company = 'Boards & Sons'
  await signUpWithCompany(page, 'Owner', company)
  const slug = 'boards-sons'
  const path = `/api/public/${slug}/jobs.xml`
  expect(await readFeed(page, slug)).toEqual({
    root: 'source',
    about: [
      ['publisher', company],
      ['publisherurl', `http://localhost:3100/jobs/${slug}`],
    ],
    jobs: [],
  })

  const title = 'R&D ]]> <Cook>'
  const url = await publishJob(page, title, 'Soup ]]> & <bread>')
  await setAddress(company, 'Office', ['BE', '10115', 'DE'])
  await queryDatabase(
    'open',
    `insert into job (organization_id, location_id, title, slug, status,
       visibility, published_at, workplace_type, employment_type,
       experience_level, salary_min, salary_currency, salary_period,
       description)
     select l.organization_id, l.id, j.title, lower(j.title), j.status,
       j.visibility, now() - j.age * interval '1 day', j.workplace, 'part_time',
       'lead', j.salary, 'EUR', 'year', '<p>Text</p>'
     from location l join organization o on o.id = l.organization_id, (values
       ('Onsite', 'open', 'public', 1, 'onsite', 50000),
       ('Hybrid', 'open', 'public', 2, 'hybrid', null),
       ('Remote', 'open', 'public', 3, 'remote', null),
       ('Unlisted', 'open', 'unlisted', 1, 'onsite', null),
       ('Draft', 'draft', 'public', 1, 'onsite', null),
       ('Closed', 'closed', 'public', 1, 'onsite', null),
       ('Archived', 'archived', 'public', 1, 'onsite', null)
     ) as j (title, status, visibility, age, workplace, salary)
     where o.name = $1`,
    [company],
  )
  const { jobs } = await readFeed(page, slug)
  for (const job of jobs) {
    expect(job.map(([name]) => name)).toEqual(elements)
  }
  const [cook, onsite, hybrid, remote, ...others] = jobs.map(
    (job) => Object.fromEntries(job) as Record<string, string>,
  )
  expect(others).toEqual([])
  expect(cook).toEqual({
    title,
    date: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/) as unknown,
    referencenumber: cook!.requisitionid,
    requisitionid: expect.stringMatching(/^[\da-f-]{36}$/) as unknown,
    url,
    company,
    city: '',
    state: '',
    country: '',
    postalcode: '',
    salary: '',
    jobtype: 'fulltime',
    remotetype: '',
    experience: '',
    description: expect.any(String) as unknown,
  })
  // The description is HTML, which a board shows as it was typed.
  expect(
    await page.evaluate(
      (html) =>
        new DOMParser().parseFromString(html, 'text/html').body.textContent,
      cook!.description!,
    ),
  ).toBe('Soup ]]> & <bread>')
  expect(onsite).toMatchObject({
    title: 'Onsite',
    city: 'Berlin',
    state: 'BE',
    country: 'DE',
    postalcode: '10115',
    salary: 'From €50,000 per year',
    jobtype: 'parttime',
    remotetype: '',
    experience: 'Lead',
    description: '<p>Text</p>',
  })
  expect(hybrid).toMatchObject({ city: 'Berlin', remotetype: 'Hybrid remote' })
  expect(remote).toMatchObject({
    city: 'Remote',
    state: '',
    country: 'DE',
    postalcode: '',
    remotetype: 'Fully remote',
  })

  const feed = await request.get(path)
  expect(await feed.text()).not.toMatch(/Hidden Street|<email/)
  expect(feed.headers()).toMatchObject({
    'content-type': 'application/xml; charset=utf-8',
    'access-control-allow-origin': '*',
    'cache-control': 'public, max-age=300',
  })
  expect((await request.post(path)).status()).toBe(405)
  const nobody = await request.get('/api/public/nobody/jobs.xml')
  expect(nobody.status()).toBe(404)
  expect(nobody.headers()['access-control-allow-origin']).toBe('*')

  // Another company's feed has none of them.
  await createCompany(page, 'Bare Boards')
  expect((await readFeed(page, 'bare-boards')).jobs).toEqual([])
})

test('an experience level is saved, copied, published and cleared', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Level Heads')
  const url = await publishJob(page, 'Cook')
  await expect(experience(page)).toHaveValue('')
  await experience(page).selectOption('Senior level')
  await expect(page.getByText(/^You have unsaved changes/)).toBeVisible()
  await press(page, 'Discard')
  await expect(experience(page)).toHaveValue('')
  await experience(page).selectOption('Senior level')
  await save(page)
  await reload(page)
  await expect(experience(page)).toHaveValue('senior')

  const level = async () => {
    const { jobs } = await readFeed(page, 'level-heads')
    expect(jobs).toHaveLength(1)
    const html = await (await page.request.get(url)).text()
    const [, data] = /<script[^>]*ld\+json[^>]*>(.*?)<\/script>/s.exec(html)!
    const posting = JSON.parse(data!) as Record<string, unknown>
    return [
      jobs[0]!.find(([name]) => name === 'experience')![1],
      posting.experienceRequirements,
    ]
  }
  expect(await level()).toEqual(['Senior level', 'Senior level'])

  const details = page.url()
  await press(page, 'More')
  await page.getByRole('menuitem', { name: 'Duplicate job' }).click()
  await expect(page.getByRole('heading', { name: 'Cook (copy)' })).toBeVisible()
  await expect(experience(page)).toHaveValue('senior')

  await page.goto(details)
  await reload(page)
  await experience(page).selectOption('Not specified')
  await save(page)
  await reload(page)
  await expect(experience(page)).toHaveValue('')
  expect(await level()).toEqual(['', undefined])

  await closeJob(page)
  await expect(page.getByText('Job closed')).toBeVisible()
  expect((await readFeed(page, 'level-heads')).jobs).toEqual([])
})

test('the job form says what job boards miss in the location', async ({
  page,
}) => {
  test.slow()
  const company = 'Missing Places'
  const none = 'Job boards need a location. A full address improves visibility.'
  const full =
    'A full address improves visibility. Add the region, postal code and country of this location in Settings > Locations.'
  const country =
    'A country improves visibility. Add it to this location in Settings > Locations.'
  await signUpWithCompany(page, 'Owner', company, { sample: true })
  for (const [name, address] of [
    ['Complete', ['BE', '10115', 'DE']],
    ['No region', ['', '10115', 'DE']],
    ['No code', ['BE', '', 'DE']],
    ['No country', ['BE', '10115', '']],
  ] as const) {
    await setAddress(company, name, [...address])
  }
  await createDraft(page, 'Cook', 'Food')
  await reload(page)
  await expect(note(page)).toHaveText(none)
  await expect(locationField(page)).toHaveAccessibleDescription(none)

  for (const [name, onsite, remote] of [
    ['No region', full, ''],
    ['No code', full, ''],
    ['No country', full, country],
    ['Complete', '', ''],
    // Added here, so it has no address.
    ['Brand New', full, country],
  ] as const) {
    await chooseLocation(page, name)
    for (const [workplace, text] of [
      ['On-site', onsite],
      ['Remote', remote],
      ['Hybrid', onsite],
    ] as const) {
      await press(page, workplace)
      await expect(note(page)).toHaveText(text ? [text] : [])
    }
  }

  // Only a public job is on job boards. Saving works with the note there.
  await page.getByRole('radio', { name: /^Unlisted/ }).check()
  await expect(note(page)).toHaveCount(0)
  await page.getByRole('radio', { name: /^Public/ }).check()
  await expect(note(page)).toHaveText(full)
  await expect(
    page.getByText(
      'Listed on your careers page, widget and job feed, and search engines can find it.',
    ),
  ).toBeVisible()
  await save(page)
  await expect(note(page)).toHaveText(full)

  // The link asks first when there is something to lose.
  const link = page.getByRole('link', { name: 'Settings > Locations' })
  await page.getByLabel('Job title').fill('Chef')
  page.once('dialog', (dialog) => dialog.dismiss())
  await link.click()
  await expect(page.getByLabel('Job title')).toHaveValue('Chef')
  await press(page, 'Discard')
  await link.click()
  await press(page, 'Edit address of Brand New')
  await page.getByLabel('Region or state').fill('BE')
  await page.getByLabel('Postal code').fill('10115')
  await page.getByLabel('Country', { exact: true }).selectOption('Germany')
  await press(page, 'Save address')
  await expect(page.getByText('Address of Brand New saved.')).toBeVisible()
  await page.goBack()
  await expect(locationField(page)).toHaveValue('Brand New')
  await expect(note(page)).toHaveCount(0)

  // A new job starts without a location. The sample job is never on a board.
  await page.goto('/dashboard/jobs/new')
  await expect(note(page)).toHaveText(none)
  const [sample] = await queryDatabase<{ id: string }>(
    'open',
    `select job.id from job join organization o on o.id = organization_id
     where o.name = $1 and is_sample`,
    [company],
  )
  await page.goto(`/dashboard/jobs/${sample!.id}/details`)
  await expect(experience(page)).toBeVisible()
  await expect(note(page)).toHaveCount(0)
})

test('without the list of locations, only a missing location is noted', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Lost Places')
  await createDraft(page, 'Placeless', 'Food')
  await createDraft(page, 'Placed', 'Food')
  await chooseLocation(page, 'Rome')
  await expect(note(page)).toBeVisible()
  await save(page)

  // Nothing else has a "countryCode".
  await page.route('**/_serverFn/**', async (route) => {
    const response = await route.fetch()
    if ((await response.text()).includes('countryCode')) await route.abort()
    else await route.fulfill({ response })
  })
  for (const [title, place, text] of [
    ['Placed', 'Rome', []],
    ['Placeless', 'No location', [/^Job boards need a location/]],
  ] as const) {
    await page.goto('/dashboard/jobs?status=draft')
    await page.getByRole('link', { name: title, exact: true }).click()
    await page.getByRole('link', { name: 'Details' }).click()
    await expect(
      page.getByText('The locations could not be loaded.'),
    ).toBeVisible({ timeout: 20_000 })
    await expect(locationField(page)).toHaveValue(place)
    await expect(note(page)).toHaveText([...text])
  }
})

test('a member asks an owner or admin for the address', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Owner', 'Asked Places')
  const member = await addTeammate(page, browser, 'Mia Mate')
  await createDraft(member, 'Cook', 'Food')
  await chooseLocation(member, 'Rome')
  await member.setViewportSize({ width: 375, height: 720 })
  const full =
    'A full address improves visibility. Ask an owner or admin to add it.'
  for (const [workplace, text] of [
    ['On-site', full],
    ['Hybrid', full],
    [
      'Remote',
      'A country improves visibility. Ask an owner or admin to add it.',
    ],
  ] as const) {
    await press(member, workplace)
    await expect(note(member)).toHaveText(text)
    await expect(note(member).getByRole('link')).toHaveCount(0)
    expect(await isTooWide(member)).toBe(false)
  }
})

test('the link in the note about the address stays on one line', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Unbroken Places')
  await createDraft(page, 'Cook', 'Food')
  await chooseLocation(page, 'Rome')
  const link = page.getByRole('link', { name: 'Settings > Locations' })
  for (const [workplace, text] of [
    ['On-site', /^A full address/],
    ['Remote', /^A country/],
  ] as const) {
    await press(page, workplace)
    await expect(note(page)).toHaveText(text)
    const broken: number[] = []
    for (let width = 320; width <= 1440; width += 20) {
      await page.setViewportSize({ width, height: 720 })
      const lines = await link.evaluate((node) => node.getClientRects().length)
      if (lines !== 1) broken.push(width)
    }
    expect(broken).toEqual([])
    await page.setViewportSize({ width: 375, height: 720 })
    expect(await isTooWide(page)).toBe(false)
  }
})

for (const anchoring of ['none', 'auto']) {
  test(`the choice of who can find a job stays in place, with scroll anchoring ${anchoring}`, async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', `Steady Places ${anchoring}`)
    await createDraft(page, 'Cook', 'Food')
    await chooseLocation(page, 'Rome')
    // Chrome goes by the body, not by the root.
    await page.evaluate((value) => {
      document.body.style.setProperty('overflow-anchor', value)
    }, anchoring)
    const radios = page
      .getByRole('group', { name: 'Visibility' })
      .getByRole('radio')
    /** Where both are in the window, once the page has stopped moving. */
    const places = () =>
      radios.evaluateAll(async (nodes) => {
        for (let frame = 0; frame < 3; frame++) {
          await new Promise(requestAnimationFrame)
        }
        return nodes.map((node) => node.getBoundingClientRect().top)
      })
    const unlisted = page.getByRole('radio', { name: /^Unlisted/ })
    const shown = page.getByRole('radio', { name: /^Public/ })
    for (const [width, height, top] of [
      [1280, 720, 300],
      [375, 720, 300],
      // With the note in sight, Chrome holds what is above it in place. So high
      // that the arrow keys need not bring the choice out from under the bar.
      [1280, 1050, 720],
    ] as const) {
      await page.setViewportSize({ width, height })
      await unlisted.evaluate((node, to) => {
        window.scrollBy(0, node.getBoundingClientRect().top - to)
      }, top)
      for (const [hide, show] of [
        [() => unlisted.click(), () => shown.click()],
        [
          () => page.keyboard.press('ArrowDown'),
          () => page.keyboard.press('ArrowUp'),
        ],
      ] as const) {
        const before = await places()
        for (const [choose, notes] of [
          [hide, 0],
          [show, 1],
        ] as const) {
          await choose()
          await expect(note(page)).toHaveCount(notes)
          // The page scrolls by whole pixels, and the note is not that high.
          for (const [index, now] of (await places()).entries()) {
            expect(Math.abs(now - before[index]!)).toBeLessThanOrEqual(1)
          }
        }
      }
    }
  })
}

test('the keyboard moves the page to a choice of who can find a job only when the bar covers it', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Seen Places')
  await createDraft(page, 'Cook', 'Food')
  await chooseLocation(page, 'Rome')
  await save(page)
  const unlisted = page.getByRole('radio', { name: /^Unlisted/ })
  const shown = page.getByRole('radio', { name: /^Public/ })
  /** Where the buttons, the end of an explanation and the bar are in the window,
   * once the page has stopped moving. */
  const places = (choice: typeof unlisted) =>
    choice.evaluate(async (node) => {
      for (let frame = 0; frame < 3; frame++) {
        await new Promise(requestAnimationFrame)
      }
      const box = (element: Element) => element.getBoundingClientRect()
      return {
        buttons: [...document.querySelectorAll('input[name="visibility"]')].map(
          (button) => box(button).top,
        ),
        end: box(node.nextElementSibling!).bottom,
        bar: box(document.querySelector('[data-save-bar]')!).top,
      }
    })
  const isUnsaved = (is: boolean) =>
    expect(page.getByRole('button', { name: 'Discard' })).toHaveCount(
      is ? 1 : 0,
    )
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 720 })
    // Away from the end of the page, where the bar is higher up.
    await unlisted.evaluate((node) => node.scrollIntoView({ block: 'center' }))
    // On a phone, the bar grows with the choice.
    await unlisted.click()
    await isUnsaved(true)
    const { bar: grown } = await places(unlisted)
    await shown.click()
    await isUnsaved(false)
    const { bar: low } = await places(shown)
    for (const [choice, from, key, bar] of [
      [unlisted, shown, 'ArrowDown', grown],
      [
        shown,
        page.getByLabel('Period'),
        'Tab',
        // Nothing changes.
        low,
      ],
    ] as const) {
      // How far the explanation ends above the bar.
      for (const room of [
        60, 20, 2, 1, 0.5, 0, -0.5, -2, -10, -30, -60, -100, -300,
      ]) {
        await from.evaluate((node) => node.focus({ preventScroll: true }))
        await choice.evaluate((node, end) => {
          const text = node.nextElementSibling!
          window.scrollBy(0, text.getBoundingClientRect().bottom - end)
        }, bar - room)
        const before = await places(choice)
        expect(Math.abs(before.end - (bar - room))).toBeLessThanOrEqual(1)
        await page.keyboard.press(key)
        await expect(choice).toBeFocused()
        await expect(choice).toBeChecked()
        await isUnsaved(key === 'ArrowDown')
        const now = await places(choice)
        const about = `${key} at ${width}px with ${room}px`
        expect(now.end, about).toBeLessThanOrEqual(now.bar)
        if (before.end <= now.bar) {
          for (const [index, top] of now.buttons.entries()) {
            expect(
              Math.abs(top - before.buttons[index]!),
              about,
            ).toBeLessThanOrEqual(1)
          }
        }
        if (key === 'ArrowDown') {
          await page.keyboard.press('ArrowUp')
          await isUnsaved(false)
          await places(choice)
        }
      }
    }
  }
})

test('the address of the feed is copied in the settings', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', `Boards${'x'.repeat(40)}`)
  const slug = `boards${'x'.repeat(40)}`
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.setViewportSize({ width: 375, height: 700 })
  await page.goto('/settings/careers')
  const section = boards(page)
  await expect(section).toContainText(
    `localhost:3100/api/public/${slug}/jobs.xml`,
  )
  await expect(section).toContainText('look for “XML feed” in the board')
  await expect(
    page.locator('section').filter({ hasText: 'Job boards' }).locator('+ *'),
  ).toContainText('For developers')
  const copied = section.getByRole('button', { name: 'Copied' })
  // Works once React is ready.
  await expect(async () => {
    await section.getByRole('button', { name: 'Copy link' }).click()
    await expect(copied).toBeVisible({ timeout: 1000 })
  }).toPass()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    `http://localhost:3100/api/public/${slug}/jobs.xml`,
  )
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  )

  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error('no'))
  })
  await copied.click()
  await expect(
    section.getByRole('status').getByText(/^Your browser didn't allow copying/),
  ).toBeVisible()
})

test('owners and admins give the feed an email, and take it out', async ({
  page,
  browser,
}) => {
  test.slow()
  const company = 'Mailed Boards'
  await signUpWithCompany(page, 'Owner', company)
  const member = await addTeammate(page, browser, 'Mia Mate')
  const jobs = [await publishJob(page, 'Cook'), await publishJob(page, 'Baker')]
  const emails = async (slug = 'mailed-boards') =>
    (await readFeed(page, slug)).jobs.map((job) =>
      job.filter(([name]) => name === 'email').map(([, text]) => text),
    )
  expect(await emails()).toEqual([[], []])

  const section = boards(page)
  await page.goto('/settings/careers')
  await expect(boardEmail(page)).toHaveValue('')
  await expect(boardEmail(page)).not.toHaveAttribute('placeholder')
  await expect(boardEmail(page)).toHaveAccessibleDescription(publicNote)
  await expect(section).toContainText('Many boards also want the email address')
  await expect(section).not.toContainText('The feed has no email address')
  await expect(saveEmail(page)).toBeDisabled()

  // Works once React is ready.
  await expect(async () => {
    await boardEmail(page).fill('abc')
    await expect(section).toContainText('You have unsaved changes.', {
      timeout: 1000,
    })
  }).toPass()
  await expect(boardEmail(page)).toHaveAccessibleDescription(
    `${publicNote} Enter a valid email address.`,
  )
  await expect(saveEmail(page)).toBeDisabled()
  await boardEmail(page).fill(`a@${'b.'.repeat(98)}com`)
  await expect(section).toContainText('Use at most 200 characters.')
  await expect(saveEmail(page)).toBeDisabled()

  // The form above has its own button, and keeps what is typed in it.
  const intro = page.getByLabel('Intro text')
  const saveLook = page.getByRole('button', { name: 'Save changes' })
  await intro.fill('Not yet')
  await boardEmail(page).fill('  hiring@example.com ')
  await boardEmail(page).press('Enter')
  await expect(boardEmail(page)).toHaveValue('  hiring@example.com ')
  const sent = page.waitForRequest(
    (request) => request.postData()?.includes('hiring@example.com') ?? false,
  )
  await saveEmail(page).click()
  await expect(section).toContainText(
    'Saved. The feed updates within five minutes.',
  )
  await expect(boardEmail(page)).toHaveValue('hiring@example.com')
  await expect(saveEmail(page)).toBeDisabled()
  await expect(intro).toHaveValue('Not yet')
  expect(await emails()).toEqual([
    ['hiring@example.com'],
    ['hiring@example.com'],
  ])

  // And the other way around.
  await boardEmail(page).fill('other@example.com')
  await saveLook.click()
  await expect(
    page.getByText('Saved. Your careers page is up to date.'),
  ).toBeVisible()
  await expect(boardEmail(page)).toHaveValue('other@example.com')
  expect((await emails())[0]).toEqual(['hiring@example.com'])
  await section.getByRole('button', { name: 'Discard' }).click()
  await expect(boardEmail(page)).toHaveValue('hiring@example.com')
  await expect(section).not.toContainText('unsaved')

  // No other public place has it.
  for (const url of [
    '/api/public/mailed-boards/jobs.json',
    '/jobs/mailed-boards',
    '/embed/mailed-boards',
    ...jobs,
  ]) {
    const response = await page.request.get(url)
    expect(response.status(), url).toBe(200)
    const text = await response.text()
    expect(text, url).toMatch(/Cook|Baker/)
    expect(text, url).not.toContain('hiring@example.com')
  }

  // The same request with other text in it, also with the member's session.
  const request = await sent
  const {
    cookie: _,
    'x-page-person': person,
    ...headers
  } = await request.allHeaders()
  const send = (from: Page, email: string) =>
    from.request.post(request.url(), {
      headers: {
        ...Object.fromEntries(
          Object.entries(headers).filter(
            ([name]) => !name.startsWith(':') && name !== 'content-length',
          ),
        ),
        ...(from === page && person && { 'x-page-person': person }),
      },
      data: request.postData()!.replace('hiring@example.com', email),
    })
  const refused = await send(member, 'mia@example.com')
  expect(refused.status()).toBe(403)
  expect(await refused.text()).toContain('Only owners and admins')
  const invalid = await send(page, 'abc')
  expect(await invalid.text()).toContain('Enter a valid email address.')
  expect((await emails())[0]).toEqual(['hiring@example.com'])

  await queryDatabase(
    'open',
    `update member set role = 'admin' where role = 'member' and organization_id =
       (select id from organization where name = $1)`,
    [company],
  )
  await member.setViewportSize({ width: 375, height: 720 })
  await member.goto('/settings/careers')
  await expect(boardEmail(member)).toHaveValue('hiring@example.com')
  const long = `${'recruiting.team.'.repeat(2)}berlin@careers.mailed-boards.com`
  await expect(async () => {
    await boardEmail(member).fill(long)
    await expect(saveEmail(member)).toBeEnabled({ timeout: 1000 })
  }).toPass()
  expect(
    await member.evaluate(() => document.documentElement.scrollWidth),
  ).toBe(375)
  for (const name of ['Save email', 'Discard']) {
    await member.keyboard.press('Tab')
    const control = boards(member).getByRole('button', { name })
    await expect(control).toBeFocused()
    await expect(control).toBeInViewport({ ratio: 1 })
  }
  await saveEmail(member).click()
  await expect(boards(member)).toContainText('Saved.')
  expect((await emails())[0]).toEqual([long])
  await boardEmail(member).fill('')
  await saveEmail(member).click()
  await expect(boards(member)).toContainText('Saved.')
  expect(await emails()).toEqual([[], []])
  await member.reload()
  await expect(boardEmail(member)).toHaveValue('')

  // Another company has its own.
  await createCompany(page, 'Unmailed Boards')
  await publishJob(page, 'Cook')
  await queryDatabase(
    'open',
    `update organization set job_board_email = 'hiring@example.com'
     where name = $1`,
    [company],
  )
  expect(await emails()).toEqual([
    ['hiring@example.com'],
    ['hiring@example.com'],
  ])
  expect(await emails('unmailed-boards')).toEqual([[]])
})

test('what is typed for the email of the feed is not lost', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Kept Boards')
  const section = boards(page)
  const release = await holdScripts(page)
  await page.goto('/settings/careers', { waitUntil: 'commit' })
  await boardEmail(page).fill('early@example.com')
  await boardEmail(page).press('Enter')
  await expect(saveEmail(page)).toBeDisabled()
  await release()
  await expect(saveEmail(page)).toBeEnabled()
  await expect(boardEmail(page)).toHaveValue('early@example.com')

  const failing = await holdSending(page)
  await saveEmail(page).click()
  await expect(saveEmail(page)).toBeDisabled()
  await expect(section.getByRole('button', { name: 'Discard' })).toBeDisabled()
  failing.fail()
  const problem = section.getByText(/HirePug/)
  await expect(problem).toBeVisible()
  await expect(saveEmail(page)).toBeEnabled()
  await expect(boardEmail(page)).toHaveValue('early@example.com')
  await boardEmail(page).fill('first@example.com')
  await expect(problem).toHaveCount(0)
  await page.unrouteAll()

  // Typed during a save.
  const slow = await holdSending(page)
  await saveEmail(page).click()
  await boardEmail(page).fill('second@example.com')
  slow.release()
  await expect(saveEmail(page)).toBeEnabled()
  await expect(boardEmail(page)).toHaveValue('second@example.com')
  await expect(section).toContainText('You have unsaved changes.')
  await section.getByRole('button', { name: 'Discard' }).click()
  await expect(boardEmail(page)).toHaveValue('first@example.com')
  await page.unrouteAll()

  // The page reads its data before a save, and gets the answer after it.
  const read = Promise.withResolvers<void>()
  const late = Promise.withResolvers<void>()
  const arrived = Promise.withResolvers<void>()
  let caught = false
  await page.route('**/_serverFn/**', async (route) => {
    if (caught || route.request().method() !== 'GET') return route.fallback()
    const response = await route.fetch()
    const body = await response.text()
    if (!body.includes('boardsFeed')) return route.fulfill({ response, body })
    caught = true
    expect(body).toContain('first@example.com')
    read.resolve()
    await late.promise
    await route.fulfill({ response, body })
    arrived.resolve()
  })
  await page
    .getByRole('link', { name: 'Careers page', exact: true })
    .first()
    .click()
  await read.promise
  await boardEmail(page).fill('third@example.com')
  await saveEmail(page).click()
  await expect(section).toContainText('Saved.')
  late.resolve()
  await arrived.promise
  await page.evaluate(() => new Promise(requestAnimationFrame))
  await expect(boardEmail(page)).toHaveValue('third@example.com')
  await expect(saveEmail(page)).toBeDisabled()
})

test('a space in the email of the feed keeps no old address', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Spaced Boards')
  const store = (address: string) =>
    queryDatabase(
      'open',
      `update organization set job_board_email = $1 where name = 'Spaced Boards'`,
      [address],
    )
  const ready = () =>
    expect(
      page.getByRole('group', { name: 'Theme' }).getByRole('button').first(),
    ).toBeEnabled()
  /** Makes the page read its data again. */
  const saveIntro = async (text: string) => {
    await page.getByLabel('Intro text').fill(text)
    await press(page, 'Save changes')
    await expect(
      page.getByText('Saved. Your careers page is up to date.'),
    ).toBeVisible()
  }
  await store('old@example.com')
  await page.goto('/settings/careers')
  await ready()
  await boardEmail(page).fill('old@example.com ')
  await expect(boardEmail(page)).toHaveValue('old@example.com ')
  await boardEmail(page).blur()
  await expect(boardEmail(page)).toHaveValue('old@example.com')
  await store('new@example.com')
  await saveIntro('One')
  await expect(boardEmail(page)).toHaveValue('new@example.com')
  await expect(saveEmail(page)).toBeDisabled()

  // A space that was typed before the page was ready.
  const release = await holdScripts(page)
  await page.goto('/settings/careers', { waitUntil: 'commit' })
  await boardEmail(page).fill('new@example.com ')
  await page.getByLabel('Intro text').focus()
  await release()
  await ready()
  await expect(boardEmail(page)).toHaveValue('new@example.com')
  await store('newer@example.com')
  await saveIntro('Two')
  await expect(boardEmail(page)).toHaveValue('newer@example.com')

  // Put back while another address is being saved: that is a change.
  const sending = await holdSending(page)
  await boardEmail(page).fill('other@example.com')
  await saveEmail(page).click()
  await boardEmail(page).fill('newer@example.com ')
  await boardEmail(page).blur()
  sending.release()
  await expect(saveEmail(page)).toBeEnabled()
  await expect(boardEmail(page)).toHaveValue('newer@example.com ')
  await expect(boards(page)).toContainText('You have unsaved changes.')
  await page.unrouteAll()

  // But when that save fails, it is the saved address again.
  await saveEmail(page).click()
  await expect(boards(page)).toContainText('Saved.')
  const failing = await holdSending(page)
  await boardEmail(page).fill('other@example.com')
  await saveEmail(page).click()
  await boardEmail(page).fill('newer@example.com ')
  await boardEmail(page).blur()
  failing.fail()
  await expect(boards(page).getByText(/HirePug/)).toBeVisible()
  await expect(boardEmail(page)).toHaveValue('newer@example.com')
  await page.unrouteAll()
  await store('last@example.com')
  await saveIntro('Three')
  await expect(boardEmail(page)).toHaveValue('last@example.com')

  // Typed while the page reloads after a save.
  await boardEmail(page).fill('ours@example.com')
  const showReload = await holdReload(page)
  const stored = page.waitForResponse((response) =>
    Boolean(response.request().postData()?.includes('ours@example.com')),
  )
  await saveEmail(page).click()
  await stored
  await store('theirs@example.com')
  await boardEmail(page).fill('ours@example.com ')
  await boardEmail(page).blur()
  showReload()
  await expect(boards(page)).toContainText('Saved.')
  await expect(boardEmail(page)).toHaveValue('theirs@example.com')
  await expect(saveEmail(page)).toBeDisabled()
})
