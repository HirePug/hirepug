import type { Locator, Page } from '@playwright/test'
import {
  createBoard,
  expect,
  newVisitor,
  publishJob,
  queryDatabase,
  signUpWithCompany,
  test,
  uniqueEmail,
} from './fixtures.ts'

// Eleven hours behind the server, where a day read as a moment is the day before.
const timezoneId = 'Pacific/Pago_Pago'
test.use({ timezoneId })

const fields = [
  'Phone',
  'Pronouns',
  'Date of birth',
  'Address',
  'LinkedIn profile',
  'GitHub profile',
  'X profile',
  'Website',
  'Resume',
  'Cover letter',
]
const added = [
  'Pronouns',
  'Date of birth',
  'Address',
  'GitHub profile',
  'X profile',
  'Website',
]
const pdf = {
  name: 'cv.pdf',
  mimeType: 'application/pdf',
  buffer: Buffer.from('%PDF-1.7\nresume'),
}
const long = 'x'.repeat(120)

const choice = (page: Page, field: string, setting: string) =>
  page
    .getByRole('group', { name: field, exact: true })
    .getByRole('button', { name: setting })
const isChosen = (page: Page, field: string, setting: string) =>
  expect(choice(page, field, setting)).toHaveAttribute('aria-pressed', 'true')
const send = (page: Page) =>
  page.getByRole('button', { name: 'Send application' }).click()
const labels = (page: Page) => page.locator('form label[for]')
/** What the page says about someone. */
const detail = (page: Page, label: string) =>
  page
    .getByRole('main')
    .locator('dl > div')
    .filter({ has: page.getByText(label, { exact: true }) })
    .locator('dd')

const expectNothingWider = async (part: Locator) => {
  await expect(part).toBeVisible()
  await expect
    .poll(() =>
      part.evaluate(
        (element) =>
          element.scrollWidth <= element.clientWidth &&
          document.documentElement.scrollWidth <= innerWidth,
      ),
    )
    .toBe(true)
}

test('the new fields go from the settings through the form to the candidate', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Contact Cards')
  const address = await publishJob(page, 'Postman')
  const tab = `${page.url().match(/.*jobs\/[0-9a-f-]{36}/)![0]}/form`
  await page.goto(tab)

  // Nothing changes by itself.
  const names = page.getByRole('group', { name: /./ })
  await expect(names).toHaveCount(fields.length)
  expect(
    await names.evaluateAll((all) =>
      all.map((group) => group.getAttribute('aria-label')),
    ),
  ).toEqual(fields)
  for (const field of added) await isChosen(page, field, 'Off')
  for (const field of ['Phone', 'LinkedIn profile', 'Cover letter'])
    await isChosen(page, field, 'Optional')
  await isChosen(page, 'Resume', 'Required')
  await expect(
    page.getByText('Applicants must fill in 3 things and can skip 3.'),
  ).toBeVisible()
  const visitor = await newVisitor(browser, baseURL, timezoneId)
  await visitor.goto(address)
  await expect(labels(visitor)).toHaveText([
    'Full name',
    'Email',
    'Phone (optional)',
    'LinkedIn URL (optional)',
    'Resume',
    'Cover letter (optional)',
  ])

  // In quick succession, none waits for the one before.
  for (const field of added) await choice(page, field, 'Required').click()
  await expect(
    page.getByText('Applicants must fill in 9 things and can skip 3.'),
  ).toBeVisible()
  await expect(page.getByText('Website is now required')).toBeVisible()
  await page.reload()
  for (const field of added) await isChosen(page, field, 'Required')

  const every = [
    'Full name',
    'Email',
    'Phone (optional)',
    'Pronouns',
    'Date of birth',
    'Address',
    'LinkedIn URL (optional)',
    'GitHub URL',
    'X URL',
    'Website',
    'Resume',
    'Cover letter (optional)',
  ]
  await visitor.goto(address.replace('/jobs/', '/embed/'))
  await expect(labels(visitor)).toHaveText(every)
  await choice(page, 'Pronouns', 'Optional').click()
  await expect(page.getByText('Pronouns is now optional')).toBeVisible()
  await visitor.reload()
  await expect(labels(visitor).nth(3)).toHaveText('Pronouns (optional)')
  await choice(page, 'Pronouns', 'Required').click()
  await expect(page.getByText('Pronouns is now required')).toBeVisible()
  await visitor.goto(address)
  await expect(labels(visitor)).toHaveText(every)

  const field = (label: string) => visitor.getByLabel(label, { exact: true })
  const email = uniqueEmail('ada')
  await field('Full name').fill('Ada Byron')
  await field('Email').fill(email)
  await field('Resume').setInputFiles(pdf)
  await visitor.getByRole('checkbox').check()
  await send(visitor)
  for (const message of [
    'Enter your pronouns.',
    'Enter your date of birth.',
    'Enter your address.',
  ])
    await expect(visitor.getByText(message)).toBeVisible()
  const wrongLink = visitor.getByText(
    'Enter a web address, such as https://example.com.',
  )
  await expect(wrongLink).toHaveCount(3)
  await expect(field('Pronouns')).toBeFocused()
  const applications = () =>
    queryDatabase<{ day: string; website: string | null }>(
      'open',
      `select birth_date::text as day, website_url as website
       from application join candidate on candidate.id = candidate_id
       where candidate.email = $1`,
      [email],
    )
  expect(await applications()).toEqual([])

  // A day without a year reads as empty.
  await field('Date of birth').press('0')
  await field('Date of birth').press('3')
  await field('Pronouns').fill('p'.repeat(41))
  await field('Address').fill('a'.repeat(301))
  await field('GitHub URL').fill('github.com/ada')
  await field('X URL').fill('javascript:alert(1)')
  await field('Website').fill('ada')
  await send(visitor)
  const wrongDay = visitor.getByText('Enter a date between 1900 and today.')
  await expect(wrongDay).toBeVisible()
  await expect(visitor.getByText('Use at most 40 characters.')).toBeVisible()
  await expect(visitor.getByText('Use at most 300 characters.')).toBeVisible()
  await expect(wrongLink).toHaveCount(2)
  await expect(field('X URL')).toHaveValue('javascript:alert(1)')
  for (const day of ['1899-12-31', '2999-01-01']) {
    await field('Date of birth').fill(day)
    await send(visitor)
    await expect(wrongDay).toBeVisible()
  }

  await field('Pronouns').fill('she/her')
  await field('Date of birth').fill('1990-03-04')
  await field('Address').fill(`12 St James's Square\n${long}`)
  await field('X URL').fill(`x.com/${long}`)
  await field('Website').fill('https://ada.example.com')
  await visitor.setViewportSize({ width: 375, height: 800 })
  await expectNothingWider(visitor.locator('form'))
  await visitor.waitForTimeout(3000)
  // Past the checks in the browser, the server refuses them too.
  for (const [name, value] of [
    ['birthDate', '2999-01-01'],
    ['birthDate', '1899-12-31'],
    ['pronouns', 'p'.repeat(41)],
    ['address', 'a'.repeat(301)],
    ['xUrl', 'javascript:alert(1)'],
  ] as const) {
    await visitor.evaluate(
      ([key, wrong]) => {
        const original = window.fetch
        window.fetch = new Proxy(original, {
          apply(_, self, args: Parameters<typeof fetch>) {
            const body = args[1]?.body
            if (body instanceof FormData) body.set(key, wrong)
            window.fetch = original
            return Reflect.apply(original, self, args)
          },
        })
      },
      [name, value] as const,
    )
    const answer = visitor.waitForResponse(
      (response) => response.request().method() === 'POST',
    )
    await send(visitor)
    expect((await answer).status(), `${name} ${value}`).toBe(400)
    await expect(visitor.getByText(/This form has changed/)).toBeVisible()
  }
  expect(await applications()).toEqual([])
  // Turned off after the form was opened.
  await choice(page, 'Website', 'Off').click()
  await expect(page.getByText('Website is now off')).toBeVisible()
  await send(visitor)
  await expect(
    visitor.getByRole('heading', { name: 'Thank you for applying' }),
  ).toBeVisible()
  expect(await applications()).toEqual([{ day: '1990-03-04', website: null }])

  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto(tab.replace(/form$/, 'applicants'))
  await page.getByRole('link', { name: 'Ada Byron' }).click()
  const showsAll = async () => {
    await expect(detail(page, 'Pronouns')).toHaveText('she/her')
    await expect(detail(page, 'Date of birth')).toHaveText('4 Mar 1990')
    // With its line break.
    expect(await detail(page, 'Address').innerText()).toBe(
      `12 St James's Square\n${long}`,
    )
    await expect(
      detail(page, 'GitHub').getByRole('link', { name: 'github.com/ada' }),
    ).toHaveAttribute('href', 'https://github.com/ada')
    await expect(detail(page, 'X').getByRole('link')).toHaveAttribute(
      'href',
      `https://x.com/${long}`,
    )
    await expect(detail(page, 'Website')).toHaveCount(0)
    await expectNothingWider(page.getByRole('main'))
  }
  await expect(page).toHaveURL(/\/dashboard\/applications\//)
  await showsAll()
  await page.getByRole('link', { name: /see all applications$/i }).click()
  await expect(page).toHaveURL(/\/dashboard\/candidates\//)
  await showsAll()
  await page.getByRole('button', { name: 'Edit details' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Date of birth')).toHaveValue('1990-03-04')
  await expectNothingWider(dialog)
})

const details = {
  Pronouns: 'they/them',
  'Date of birth': '1990-03-04',
  Address: 'Main Street 1\nBerlin',
  'GitHub URL': 'https://github.com/ann',
  'X URL': 'https://x.com/ann',
  Website: 'https://ann.example.com',
}

async function fillDetails(dialog: Locator, name: string) {
  await dialog.getByLabel('Full name').fill(name)
  await dialog.getByLabel('Email').fill(uniqueEmail('details'))
  for (const [label, value] of Object.entries(details))
    await dialog.getByLabel(`${label} (optional)`).fill(value)
}

test('the team enters, changes and clears the new details', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Contact Drawer')
  await createBoard(page, 'Cook', {})
  await page.getByRole('button', { name: 'Add candidate' }).first().click()
  const dialog = page.getByRole('dialog')
  await fillDetails(dialog, 'Ann One')
  await dialog.getByRole('button', { name: 'Add candidate' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  const showsLinks = async () => {
    for (const [label, address] of [
      ['GitHub', details['GitHub URL']],
      ['X', details['X URL']],
      ['Website', details.Website],
    ] as const)
      await expect(detail(page, label).getByRole('link')).toHaveAttribute(
        'href',
        address,
      )
  }
  await expect(detail(page, 'Address')).toHaveText('Main Street 1\nBerlin')
  await showsLinks()

  await page.goto('/dashboard/candidates?view=pool')
  await expect(async () => {
    await page.getByRole('button', { name: 'Add person' }).click()
    await expect(dialog).toBeVisible({ timeout: 1000 })
  }).toPass()
  await fillDetails(dialog, 'Ben Two')
  await dialog.getByRole('button', { name: 'Add to talent pool' }).click()
  await expect(page.getByRole('heading', { name: 'Ben Two' })).toBeVisible()
  await expect(detail(page, 'Date of birth')).toHaveText('4 Mar 1990')
  await showsLinks()

  // The form follows newer details, except where someone typed.
  const edit = page.getByRole('button', { name: 'Edit details' })
  const field = (label: string) => dialog.getByLabel(`${label} (optional)`)
  await edit.click()
  await expect(field('Address')).toHaveValue(details.Address)
  await field('Pronouns').fill('he/him')
  await queryDatabase(
    'open',
    `update candidate set address = $2, birth_date = '1991-01-01',
       github_url = null, pronouns = 'she/her' where full_name = $1`,
    ['Ben Two', 'New Street 2\nParis'],
  )
  await page.clock.setFixedTime(Date.now() + 60_000)
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
  await expect(field('Address')).toHaveValue('New Street 2\nParis')
  await expect(field('Date of birth')).toHaveValue('1991-01-01')
  await expect(field('GitHub URL')).toHaveValue('')
  await expect(field('Pronouns')).toHaveValue('he/him')
  await field('Website').fill('')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(detail(page, 'Pronouns')).toHaveText('he/him')
  await expect(detail(page, 'Address')).toHaveText('New Street 2\nParis')
  await expect(detail(page, 'Date of birth')).toHaveText('1 Jan 1991')
  await expect(detail(page, 'X')).toHaveText('x.com/ann')
  await expect(detail(page, 'GitHub')).toHaveCount(0)
  await expect(detail(page, 'Website')).toHaveCount(0)

  await edit.click()
  for (const label of Object.keys(details)) await field(label).fill('')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0)
  for (const label of ['Pronouns', 'Date of birth', 'Address', 'X'])
    await expect(detail(page, label)).toHaveCount(0)
})

for (const [width, height] of [
  [1280, 720],
  [375, 667],
] as const) {
  test(`the buttons and the error stay in sight in a window of ${width} by ${height}`, async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Olga Owner', `Contact Corner ${width}`)
    const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
    await page.setViewportSize({ width, height })
    const dialog = page.getByRole('dialog')
    const button = (name: string) =>
      dialog.getByRole('button', { name, exact: true })

    const staysInSight = async (open: string, save: string) => {
      await expect(async () => {
        await page
          .getByRole('main')
          .getByRole('button', { name: open, exact: true })
          .click()
        await expect(dialog).toBeVisible({ timeout: 1000 })
      }).toPass()
      const inSight = async () => {
        for (const name of ['Cancel', save])
          await expect(button(name)).toBeInViewport({ ratio: 1 })
      }
      await inSight()
      expect(await dialog.evaluate((element) => element.scrollTop)).toBe(0)

      const isUncovered = (input: Locator) =>
        input.evaluate((element) => {
          const { left, right, bottom, top } = element.getBoundingClientRect()
          return [top + 2, bottom - 2].every((y) =>
            element.contains(document.elementFromPoint((left + right) / 2, y)),
          )
        })

      // The bar with the buttons covers no field that the keyboard comes to.
      const inputs = dialog.locator('input, select, textarea')
      await inputs.first().focus()
      const count = await inputs.count()
      for (let at = 0; at < count; at++) {
        const input = inputs.nth(at)
        // A date has a place for the day, the month, the year and the calendar.
        await expect(async () => {
          if (!(await input.evaluate((e) => e === document.activeElement)))
            await page.keyboard.press('Tab')
          await expect(input).toBeFocused({ timeout: 100 })
        }).toPass()
        await expect.poll(() => isUncovered(input)).toBe(true)
      }
      await inSight()

      // Nor what someone types.
      const address = dialog.getByLabel('Address')
      await dialog.evaluate((element) => element.scrollTo({ top: 0 }))
      await address.focus()
      for (const line of ['Flat 1', 'Main Street 2', 'Berlin', 'Germany']) {
        await page.keyboard.type(line)
        await page.keyboard.press('Enter')
      }
      await expect.poll(() => isUncovered(address)).toBe(true)

      // A failed save says so there, wherever the dialog is scrolled to.
      await dialog.getByLabel('Full name').fill('Ann One')
      await dialog.getByLabel('Email').fill('ann.one@example.com')
      await dialog.evaluate((element) => element.scrollTo({ top: 0 }))
      await page.route('**/_serverFn/**', (route) =>
        route.request().method() === 'POST' ? route.abort() : route.fallback(),
      )
      await button(save).click()
      await expect(dialog.getByRole('alert')).toHaveText(/could not be reached/)
      await expect(dialog.getByRole('alert')).toBeInViewport({ ratio: 1 })
      await inSight()
      await page.unroute('**/_serverFn/**')
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
    }

    await staysInSight('Add candidate', 'Add candidate')
    await page.goto('/dashboard/candidates?view=pool')
    await staysInSight('Add person', 'Add to talent pool')
    await page.goto(board)
    await page.getByRole('link', { name: 'Ann One' }).click()
    await page
      .getByRole('link', { name: 'Edit details and see all applications' })
      .click()
    await staysInSight('Edit details', 'Save')
  })
}
