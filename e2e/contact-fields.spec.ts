import type { Locator, Page } from '@playwright/test'
import {
  agreeBox,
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
  await agreeBox(visitor).check()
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

for (const width of [1280, 375])
  test(`nothing below the count moves while someone chooses, at ${width}`, async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', `Contact Rows ${width}`)
    await createBoard(page, 'Cook', {})
    await page.setViewportSize({ width, height: 800 })
    await page.goto(`${page.url().match(/.*jobs\/[0-9a-f-]{36}/)![0]}/form`, {
      waitUntil: 'networkidle',
    })
    const main = page.getByRole('main')
    const places = () =>
      main.evaluate((element) =>
        [...element.querySelectorAll('[role=group], h2')].map(
          (part) =>
            part.getBoundingClientRect().top -
            element.querySelector('h1')!.getBoundingClientRect().top,
        ),
      )
    const count = page
      .getByText('Applicants must fill in')
      .filter({ visible: true })
    const set: Record<string, string> = {
      ...Object.fromEntries(fields.map((field) => [field, 'Off'])),
      Phone: 'Optional',
      'LinkedIn profile': 'Optional',
      Resume: 'Required',
      'Cover letter': 'Optional',
    }
    const before = await places()
    expect(before.length).toBeGreaterThan(fields.length)
    for (const setting of ['Required', 'Optional', 'Off'])
      for (const field of fields) {
        await choice(page, field, setting).click()
        set[field] = setting
        const of = (value: string) =>
          Object.values(set).filter((one) => one === value).length
        const must = of('Required') + 2
        const may = of('Optional')
        await expect(count).toHaveText(
          `Applicants must fill in ${must} things${may ? ` and can skip ${may}` : ''}.${
            must > 8
              ? ' Shorter forms get more applicants, so make some of these optional.'
              : ''
          }`,
        )
        expect(await places(), `${field} ${setting}`).toEqual(before)
      }
    await expectNothingWider(main)
  })

test('the last of several quick choices is the one that stays', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Contact Clicks')
  await createBoard(page, 'Cook', {})
  await page.goto(`${page.url().match(/.*jobs\/[0-9a-f-]{36}/)![0]}/form`, {
    waitUntil: 'networkidle',
  })
  // Each save of a field waits until its function here is called.
  const held: ((then: 'continue' | 'abort') => void)[] = []
  await page.route('**/_serverFn/**', async (route) => {
    if (!route.request().postData()?.includes('formFields'))
      return route.fallback()
    const then = await new Promise<'continue' | 'abort'>((resolve) =>
      held.push(resolve),
    )
    await route[then]()
  })
  const choose = async (field: string, ...settings: string[]) => {
    for (const setting of settings) await choice(page, field, setting).click()
  }

  await choose('Pronouns', 'Required', 'Optional', 'Required')
  // Everything that the field shows from here on.
  const shown = await page
    .getByRole('group', { name: 'Pronouns', exact: true })
    .evaluateHandle((group) => {
      const seen = new Set<string | null | undefined>()
      const look = () =>
        seen.add(group.querySelector('[aria-pressed=true]')?.textContent)
      look()
      new MutationObserver(look).observe(group, {
        subtree: true,
        attributes: true,
      })
      return seen
    })
  await expect.poll(() => held.length).toBe(1)
  // Another field does not wait, and what it loads is from before the others.
  await choose('Address', 'Required')
  await expect.poll(() => held.length).toBe(2)
  held[1]!('continue')
  await expect(page.getByText('Address is now required')).toBeVisible()
  await expect(
    page.getByText('Applicants must fill in 5 things and can skip 3.'),
  ).toBeVisible()
  held[0]!('continue')
  await expect.poll(() => held.length).toBe(3)
  held[2]!('continue')
  await expect(page.getByText('Pronouns is now required')).toHaveCount(1)
  expect(await shown.evaluate((seen) => [...seen])).toEqual(['Required'])
  await page.reload({ waitUntil: 'networkidle' })
  await isChosen(page, 'Pronouns', 'Required')
  await isChosen(page, 'Address', 'Required')

  // The last one fails: the one before it was saved.
  held.length = 0
  await choose('Pronouns', 'Optional', 'Off')
  await expect.poll(() => held.length).toBe(1)
  held[0]!('continue')
  await expect.poll(() => held.length).toBe(2)
  await isChosen(page, 'Pronouns', 'Off')
  held[1]!('abort')
  await expect(page.getByText(/could not be reached/)).toBeVisible()
  await isChosen(page, 'Pronouns', 'Optional')
  // And the next choice is sent.
  await choose('Pronouns', 'Required')
  await expect.poll(() => held.length).toBe(3)
  held[2]!('continue')
  await expect(page.getByText('Pronouns is now required')).toBeVisible()

  // Saved, but the page cannot be loaded again.
  held.length = 0
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'GET' ? route.abort() : route.fallback(),
  )
  await choose('Website', 'Optional')
  await expect.poll(() => held.length).toBe(1)
  held[0]!('continue')
  await expect(
    page.getByText(/Website is now optional\. This page could not be updated/),
  ).toBeVisible({ timeout: 15_000 })
  await isChosen(page, 'Website', 'Optional')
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
    test.slow()
    await signUpWithCompany(page, 'Olga Owner', `Contact Corner ${width}`)
    const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
    await page.setViewportSize({ width, height })
    const dialog = page.getByRole('dialog')
    const button = (name: string) =>
      dialog.getByRole('button', { name, exact: true })

    /** Goes around the dialog with the keyboard, from the focus until it is back
     * there: each control is above the bar, with its error. */
    const goAround = async (key: 'Tab' | 'Shift+Tab') => {
      const look = () =>
        dialog.evaluate((element) => {
          const control = document.activeElement
          const bar = element.querySelector('[role=alert]')?.parentElement
          if (!bar || !(control instanceof HTMLElement)) return
          const error = control.matches('[aria-invalid]')
            ? document.getElementById(control.getAttribute('aria-describedby')!)
            : null
          const { top, bottom } = element.getBoundingClientRect()
          const end = bar.contains(control)
            ? bottom
            : bar.getBoundingClientRect().top
          return {
            name: control.getAttribute('name') ?? control.textContent,
            inSight:
              control.getBoundingClientRect().top >= top &&
              (error ?? control).getBoundingClientRect().bottom <= end,
          }
        })
      const first = (await look())?.name
      const seen = new Set<string | undefined>()
      do {
        await page.keyboard.press(key)
        seen.add((await look())?.name)
        await expect
          .poll(look, `${key} to ${[...seen].at(-1)}`)
          .toMatchObject({ inSight: true })
      } while ((await look())?.name !== first || seen.size < 2)
      // With Close, Cancel and the button that saves.
      expect(seen.size).toBe(
        (await dialog.locator('input, select, textarea').count()) + 3,
      )
    }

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
      // While it still zooms in, Playwright scrolls it before a click.
      await dialog.evaluate((element) =>
        Promise.all(element.getAnimations().map(({ finished }) => finished)),
      )
      const scrolled = () => dialog.evaluate((element) => element.scrollTop)
      expect(await scrolled()).toBe(0)

      /** How far the end of a part is above the bar. */
      const aboveBar = (part: Locator) =>
        part.evaluate((element) => {
          const bar = element
            .closest('[role=dialog]')!
            .querySelector('[role=alert]')!.parentElement!
          return (
            bar.getBoundingClientRect().top -
            element.getBoundingClientRect().bottom
          )
        })
      const putAboveBar = async (input: Locator) => {
        const by = 8 - (await aboveBar(input))
        await dialog.evaluate((element, y) => element.scrollBy(0, y), by)
      }

      // Nothing moves when someone types just above the bar.
      for (const name of ['Location', 'LinkedIn URL', 'Address']) {
        const input = dialog.getByLabel(`${name} (optional)`)
        await putAboveBar(input)
        const at = await scrolled()
        // Not with `click`, which scrolls by itself.
        const box = (await input.boundingBox())!
        await page.mouse.click(box.x + 30, box.y + 20)
        await expect(input).toBeFocused()
        await page.keyboard.type('a')
        await expect(input).toHaveValue('a')
        // Once the browser has drawn it.
        await page.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        )
        expect(await scrolled(), name).toBe(at)
        await input.fill('')
      }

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
      await expect(button(save)).toBeFocused()
      await goAround('Tab')
      await goAround('Shift+Tab')
      await page.unroute('**/_serverFn/**')

      // An error moves neither the label nor the box beside it.
      const field = (label: string) => dialog.getByLabel(`${label} (optional)`)
      const top = async (part: Locator) => (await part.boundingBox())?.y
      const wrong = { 'Date of birth': '2999-01-01', 'X URL': 'ada' }
      for (const [label, beside] of [
        ['Date of birth', 'Location'],
        ['X URL', 'Website'],
      ] as const) {
        await field(label).fill(wrong[label])
        await putAboveBar(field(label))
        await button(save).click()
        await expect(field(label)).toHaveAttribute('aria-invalid')
        await expect(dialog.locator('[aria-invalid]')).toHaveCount(1)
        const error = dialog.getByText(/^Enter a (date|web address)/)
        await expect.poll(() => aboveBar(error)).toBeGreaterThanOrEqual(0)
        if (width === 1280) {
          expect(await top(field(beside))).toBe(await top(field(label)))
          const name = (text: string) =>
            dialog.locator('label').filter({ hasText: text })
          expect(await top(name(beside))).toBe(await top(name(label)))
        }
        await field(label).fill('')
      }
      for (const [label, value] of Object.entries(wrong))
        await field(label).fill(value)
      await field('Website').fill('ada')
      await button(save).click()
      await expect(dialog.locator('[aria-invalid]')).toHaveCount(3)
      await button(save).focus()
      await goAround('Tab')
      await goAround('Shift+Tab')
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
