import { randomUUID } from 'node:crypto'
import type { BrowserContext, Locator, Page } from '@playwright/test'
import {
  addTeammate,
  comeBack,
  createDraft,
  expect,
  holdSending,
  newVisitor,
  publishJob,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==',
  'base64',
)
const photo = { name: 'ann.png', mimeType: 'image/png', buffer: png }

const youtube = 'https://www.youtube.com/watch?v=jNQXAC9IVRw'
const vimeo = 'https://vimeo.com/76979871/8272103f6e'

const button = (at: Page | Locator, name: string) =>
  at.getByRole('button', { name, exact: true })
const entry = (page: Page, name: string) =>
  page.getByRole('group', { name, exact: true })
const show = (page: Page, name: string) =>
  page.getByRole('switch', { name: `Show ${name}` })
const saved = (page: Page, text: string) =>
  expect(
    page.getByRole('status').getByText(text, { exact: true }),
  ).toBeVisible()

/** Opens a page once React is ready. */
const open = (page: Page, path: string) =>
  page.goto(path, { waitUntil: 'networkidle' })

/** Switches a section on, fills it and saves it. */
async function fillTeam(page: Page, ...people: [string, string][]) {
  await show(page, 'Team').click()
  await saved(page, 'The Team section is on.')
  await button(page, 'Add person').click()
  for (const [index, [name, role]] of people.entries()) {
    const form = page.getByRole('form', { name: 'Team' })
    if (index > 0) await button(form, 'Add person').click()
    const person = entry(page, `Person ${index + 1}`)
    await expect(person.getByLabel('Name')).toBeFocused()
    await person.getByLabel('Name').fill(name)
    await person.getByLabel('Role (optional)').fill(role)
  }
}
async function fillPerks(page: Page, ...perks: [string, string][]) {
  await show(page, 'Perks').click()
  await saved(page, 'The Perks section is on.')
  await button(page, 'Add perk').click()
  for (const [index, [title, text]] of perks.entries()) {
    const form = page.getByRole('form', { name: 'Perks' })
    if (index > 0) await button(form, 'Add perk').click()
    const perk = entry(page, `Perk ${index + 1}`)
    await perk.getByLabel('Title').fill(title)
    await perk.getByLabel('Text (optional)').fill(text)
  }
}
/** Adds images to a gallery whose form is open with an empty one. */
async function fillGallery(page: Page, ...descriptions: string[]) {
  const form = page.getByRole('form', { name: 'Gallery' })
  for (const [index, description] of descriptions.entries()) {
    if (index > 0) await button(form, 'Add image').click()
    const image = entry(page, `Image ${index + 1}`)
    await expect(image.getByLabel('Choose image')).toBeFocused()
    await image.getByLabel('Choose image').setInputFiles(photo)
    await expect(image.getByLabel('Replace image')).toBeAttached()
    await image.getByLabel('Description of the image').fill(description)
  }
}
async function save(
  page: Page,
  section: 'Team' | 'Perks' | 'Gallery' | 'Video',
) {
  await button(page, `Save ${section.toLowerCase()}`).click()
  await expect(
    page.getByRole('status').getByText(new RegExp(`^${section} saved\\.`)),
  ).toBeVisible()
  await expect(page.getByRole('form', { name: section })).toHaveCount(0)
}

/** Holds everything that the page sends to change something, until `go`. */
async function holdChanges(page: Page) {
  const { promise, resolve: go } = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'POST') await promise
    await route.fallback()
  })
  return go
}

const headings = (page: Page) => page.getByRole('heading', { level: 2 })

test('a careers page and its jobs show the team and the perks', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Section Bakery')
  const job = new URL(await publishJob(page, 'Baker', 'Bread')).pathname
  const visitor = await newVisitor(browser, baseURL)
  await open(page, '/settings/careers')
  await expect(page.getByText('No people yet.')).toBeVisible()
  await expect(page.getByText('No perks yet.')).toBeVisible()

  // On, but empty: nothing in public.
  await fillTeam(
    page,
    ['Ann Oven', 'Head baker'],
    ['Bo <b>Bun</b>', '<script>alert(1)</script>'],
  )
  await expect(
    page.getByText('This section does not show until it has a person.'),
  ).toBeVisible()
  await visitor.goto('/jobs/section-bakery')
  await expect(headings(visitor)).toHaveCount(0)

  await entry(page, 'Person 1').getByLabel('Choose photo').setInputFiles(photo)
  await expect(
    entry(page, 'Person 1').getByLabel('Replace photo'),
  ).toBeAttached()
  await save(page, 'Team')
  await expect(button(page, 'Edit Team')).toBeFocused()
  await expect(page.getByText('2 people')).toBeVisible()
  await fillPerks(page, ['Free bread', 'Every day.'], ['Bikes', ''])
  await save(page, 'Perks')

  for (const path of ['/jobs/section-bakery', job]) {
    await visitor.goto(path)
    const team = visitor.locator('section', { hasText: 'Meet the team' })
    await expect(team.getByRole('listitem')).toHaveText([
      'Ann OvenHead baker',
      'B<Bo <b>Bun</b><script>alert(1)</script>',
    ])
    const image = team.locator('img')
    await expect(image).toHaveCount(1)
    for (const [name, value] of [
      ['alt', ''],
      ['width', '80'],
      ['height', '80'],
      ['loading', 'lazy'],
    ] as const)
      await expect(image).toHaveAttribute(name, value)
    await image.scrollIntoViewIfNeeded()
    await expect
      .poll(() =>
        image.evaluate(
          (element: HTMLImageElement) =>
            element.complete && element.naturalWidth,
        ),
      )
      .toBe(1)
    const perks = visitor.locator('section', { hasText: 'Perks and benefits' })
    await expect(perks.getByRole('listitem')).toHaveText([
      'Free breadEvery day.',
      'Bikes',
    ])
  }
  // In their place, also without scripts.
  await expect(headings(visitor)).toHaveText([
    'Meet the team',
    'Perks and benefits',
    'Apply',
  ])
  const html = (await (await visitor.request.get(job)).text()).replace(
    /<script[\s\S]*?<\/script>/g,
    '',
  )
  for (const text of ['Ann Oven', 'Head baker', 'Free bread', 'Every day.'])
    expect(html).toContain(text)
  expect(html.indexOf('Bread')).toBeLessThan(html.indexOf('Meet the team'))
  await visitor.goto('/jobs/section-bakery')
  const list = (await visitor.getByText('1 open job').boundingBox())!
  const team = (await headings(visitor).first().boundingBox())!
  expect(team.y).toBeGreaterThan(list.y)

  // The widget and the page after applying have none of it.
  for (const path of [
    '/embed/section-bakery',
    job.replace('/jobs/', '/embed/'),
  ]) {
    const response = await visitor.request.get(path)
    expect(response.status()).toBe(200)
    expect(await response.text()).not.toContain('Ann Oven')
  }
  await visitor.goto(`${job}?applied=true`)
  await expect(
    visitor.getByRole('heading', { name: 'Thank you for applying' }),
  ).toBeVisible()
  await expect(headings(visitor)).toHaveCount(0)

  // Off and on again keeps what is in it.
  await show(page, 'Team').click()
  await saved(page, 'The Team section is off.')
  await visitor.goto(job)
  await expect(headings(visitor)).toHaveText(['Perks and benefits', 'Apply'])
  await show(page, 'Team').click()
  await saved(page, 'The Team section is on.')
  await visitor.reload()
  await expect(visitor.getByText('Ann Oven')).toBeVisible()
})

test('the order changes by dragging and with the keyboard', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Section Order')
  await queryDatabase(
    'open',
    `insert into page_section
       (organization_id, type, position, enabled, content)
     select id, type, position, true, content::jsonb
     from organization, (values
       ('team', 0, '[{"name":"Ann","role":"","photo":null}]'),
       ('perks', 1, '[{"title":"Dogs","text":""}]'),
       ('gallery', 2, $2),
       ('video', 3, $3)
     ) as t (type, position, content)
     where name = $1`,
    [
      'Section Order',
      JSON.stringify([{ photo: randomUUID(), description: 'The shop' }]),
      JSON.stringify([{ photo: randomUUID(), address: youtube }]),
    ],
  )
  const visitor = await page.context().newPage()
  const expectOrder = async (...order: string[]) => {
    await expect(
      page.locator('#page-sections').getByRole('heading', { level: 3 }),
    ).toHaveText(order)
    await visitor.goto('/jobs/section-order')
    await expect(headings(visitor)).toHaveText(
      order.map(
        (name) =>
          ({
            Team: 'Meet the team',
            Perks: 'Perks and benefits',
            Gallery: 'Photos',
          })[name] ?? name,
      ),
    )
  }
  await open(page, '/settings/careers')
  await expectOrder('Team', 'Perks', 'Gallery', 'Video')

  await button(page, 'Move Perks up').focus()
  await page.keyboard.press('Enter')
  await saved(page, 'Perks moved to place 1 of 4.')
  // The other one is off, now that it is the first.
  await expect(button(page, 'Move Perks down')).toBeFocused()
  await expectOrder('Perks', 'Team', 'Gallery', 'Video')
  await button(page, 'Undo').click()
  await expectOrder('Team', 'Perks', 'Gallery', 'Video')
  await button(page, 'Move Video up').focus()
  await page.keyboard.press('Enter')
  await saved(page, 'Video moved to place 3 of 4.')
  await expectOrder('Team', 'Perks', 'Video', 'Gallery')

  const rows = page.getByRole('main').locator('li[data-item]')
  const handle = rows.first().getByTitle('Drag to reorder')
  await handle.scrollIntoViewIfNeeded()
  const from = (await handle.boundingBox())!
  const to = (await rows.last().boundingBox())!
  await page.mouse.move(from.x + 20, from.y + 20)
  await page.mouse.down()
  await page.mouse.move(from.x + 20, to.y + to.height, { steps: 10 })
  await page.mouse.up()
  await saved(page, 'Team moved to place 4 of 4.')
  await page.reload()
  await expectOrder('Perks', 'Video', 'Gallery', 'Team')
})

test('a job shows the sections of the careers page, or its own', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Section Jobs')
  const cook = new URL(await publishJob(page, 'Cook', 'Food')).pathname
  const tab = new URL(page.url()).pathname.replace(/[a-z]+$/, 'sections')
  const waiter = new URL(await publishJob(page, 'Waiter', 'Food')).pathname
  const visitor = await newVisitor(browser, baseURL)
  const own = button(page, 'Its own')
  const same = button(page, 'Same as the careers page')

  await open(page, tab)
  await expect(same).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText(/No section is on/)).toBeVisible()
  await page.getByRole('link', { name: /Change them in Settings/ }).click()
  await show(page, 'Team').click()
  await saved(page, 'The Team section is on.')
  await page.goto(tab)
  await expect(
    page.getByText(
      'This job shows no sections yet. Still empty on the careers page: Team.',
      { exact: true },
    ),
  ).toBeVisible()
  await expect(page.getByText('This job shows the sections')).toHaveCount(0)
  await open(page, '/settings/careers')
  await fillPerks(page, ['Company perk', ''])
  await save(page, 'Perks')
  await page.goto(tab)
  await expect(
    page.getByText('Team (still empty, so not shown) and Perks.'),
  ).toBeVisible()
  await visitor.goto(cook)
  await expect(visitor.getByText('Company perk')).toBeVisible()

  await page.waitForLoadState('networkidle')
  await own.click()
  await expect(
    page.getByText('This job now has its own sections'),
  ).toBeVisible()
  // A copy, so nothing changes in public.
  await expect(show(page, 'Team')).toBeChecked()
  await expect(show(page, 'Perks')).toBeChecked()
  await expect(show(page, 'Gallery')).not.toBeChecked()
  await visitor.reload()
  await expect(headings(visitor)).toHaveText(['Perks and benefits', 'Apply'])
  await expect(visitor.getByText('Company perk')).toBeVisible()
  await button(page, 'Edit Perks').click()
  await page.getByLabel('Title').fill('Kitchen perk')

  // It would drop what is typed.
  page.once('dialog', (dialog) => dialog.dismiss())
  await same.click()
  await expect(own).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByLabel('Title')).toHaveValue('Kitchen perk')
  await save(page, 'Perks')
  await visitor.reload()
  await expect(visitor.getByText('Kitchen perk')).toBeVisible()
  await expect(visitor.getByText('Company perk')).toHaveCount(0)
  for (const path of [waiter, '/jobs/section-jobs']) {
    await visitor.goto(path)
    await expect(visitor.getByText('Company perk')).toBeVisible()
    await expect(visitor.getByText('Kitchen perk')).toHaveCount(0)
  }

  await same.click()
  await expect(page.getByText(/now has the same sections/)).toBeVisible()
  await visitor.goto(cook)
  await expect(visitor.getByText('Company perk')).toBeVisible()
  await own.click()
  await expect(page.getByText('1 perk', { exact: true })).toBeVisible()
  await expect
    .poll(async () => (await visitor.request.get(cook)).text())
    .toContain('Kitchen perk')

  // The copy has them too, also in the preview of a draft.
  await button(page, 'More').click()
  await page.getByRole('menuitem', { name: 'Duplicate job' }).click()
  await expect(page.getByRole('heading', { name: 'Cook (copy)' })).toBeVisible()
  await page.goto(
    (await page
      .getByRole('link', { name: 'Preview job post' })
      .getAttribute('href'))!,
  )
  await expect(page.getByText('Kitchen perk')).toBeVisible()
})

test('a form says what is wrong, and keeps what is typed when a save fails', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Section Slips')
  await open(page, '/settings/careers')
  await button(page, 'Add person').click()
  const person = entry(page, 'Person 1')
  const name = person.getByLabel('Name')
  await expect(name).toBeFocused()
  await person.getByLabel('Role (optional)').fill('x'.repeat(81))
  await button(page, 'Save team').click()
  await expect(name).toBeFocused()
  await expect(name).toHaveAccessibleDescription('Enter a name.')
  await expect(
    person.getByLabel('Role (optional)'),
  ).toHaveAccessibleDescription('Use at most 80 characters.')
  await person.getByLabel('Role (optional)').fill('Chef')

  const choose = person.getByLabel('Choose photo')
  const wrong = 'Use a PNG or JPEG image.'
  const large = 'The image must be 5 MB or smaller.'
  const files = {
    gif: [Buffer.from('GIF89a, and more'), wrong],
    svg: [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), wrong],
    text: [Buffer.from('Just text'), wrong],
    large: [Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024)]), large],
  } as const
  for (const [buffer, message] of Object.values(files)) {
    await choose.setInputFiles({ ...photo, buffer })
    await expect(choose).toHaveAccessibleDescription(message)
  }

  const uploading = page.waitForRequest(
    (request) =>
      request.method() === 'POST' &&
      request.headers()['content-type']!.startsWith('multipart'),
  )
  await choose.setInputFiles(photo)
  const request = await uploading
  await expect(person.getByLabel('Replace photo')).toBeAttached()
  // The same, straight to the server.
  for (const [buffer, message] of Object.values(files)) {
    const answer = await page.request.post(request.url(), {
      headers: Object.fromEntries(
        Object.entries(request.headers()).filter(
          ([key]) => !/^content-/.test(key),
        ),
      ),
      multipart: { photo: { ...photo, buffer } },
    })
    expect(await answer.text()).toContain(message)
  }

  await name.fill('Ann')
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 500 })
      : route.fallback(),
  )
  await button(page, 'Save team').click()
  await expect(page.getByRole('alert').getByText(/went wrong/)).toBeVisible()
  await expect(button(page, 'Save team')).toBeFocused()
  await expect(name).toHaveValue('Ann')
  await expect(person.locator('img')).toHaveCount(1)
  await page.unrouteAll()

  page.once('dialog', (dialog) => dialog.dismiss())
  await page.getByRole('link', { name: 'Audit log' }).click()
  await expect(name).toHaveValue('Ann')

  // Someone else was faster: the second save replaces theirs.
  await queryDatabase(
    'open',
    `insert into page_section
       (organization_id, type, position, enabled, content)
     select id, 'team', 0, false, '[{"name":"Bo","role":"","photo":null}]'
     from organization where name = $1`,
    ['Section Slips'],
  )
  await button(page, 'Save team').click()
  await expect(
    page.getByRole('alert').getByText(/yours replaces/),
  ).toBeVisible()
  await expect(name).toHaveValue('Ann')
  // Not a click, which would count as the rest of a double click.
  await expect(button(page, 'Save team')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Team saved. Switch it on')).toBeVisible()
  await button(page, 'Edit Team').click()
  await expect(entry(page, 'Person 2')).toHaveCount(0)
  await expect(name).toHaveValue('Ann')
  // Nothing to ask about now.
  await page.getByRole('link', { name: 'Audit log' }).click()
  await expect(page).toHaveURL('/settings/audit')
})

test('entries move and go away, and a slow photo changes nothing that is typed', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Section Moves')
  await open(page, '/settings/careers')
  await fillTeam(page, ['Ann', ''], ['Bo', ''])
  const names = page.getByRole('main').getByLabel('Name', { exact: true })
  const expectNames = async (...expected: string[]) => {
    await expect(names).toHaveCount(expected.length)
    for (const [index, name] of expected.entries())
      await expect(names.nth(index)).toHaveValue(name)
  }
  await button(page, 'Move person 2 up').click()
  await expectNames('Bo', 'Ann')
  await expect(button(page, 'Move person 1 down')).toBeFocused()

  const answer = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'POST') await answer.promise
    await route.fallback()
  })
  await entry(page, 'Person 1').getByLabel('Choose photo').setInputFiles(photo)
  await expect(page.getByText('Uploading the photo…')).toBeVisible()
  await expect(button(page, 'Save team')).toBeDisabled()
  await names.first().fill('Bo Bun')
  await button(page, 'Move person 1 down').click()
  answer.resolve()
  await expect(entry(page, 'Person 2').locator('img')).toHaveCount(1)
  await expectNames('Ann', 'Bo Bun')
  await button(page, 'Remove person 1').click()
  await expect(button(page, 'Remove person 1')).toBeFocused()
  await expectNames('Bo Bun')
  await save(page, 'Team')

  await button(page, 'Edit Team').click()
  await button(page, 'Remove photo').click()
  await expect(page.getByLabel('Choose photo')).toBeFocused()
  await save(page, 'Team')
  await expect(page.getByText('1 person', { exact: true })).toBeVisible()
})

test('long names fit a phone, in public and in the form', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Section Widths')
  const job = new URL(await publishJob(page, 'Cook', 'Food')).pathname
  const long = 'Wolfeschlegelsteinhausenbergerdorffwelchevoralternwarengewis'
  await open(page, '/settings/careers')
  await fillTeam(page, [long, long])
  await save(page, 'Team')
  await fillPerks(page, [long, long.repeat(3)])
  await save(page, 'Perks')
  await page.setViewportSize({ width: 375, height: 667 })
  const expectToFit = async (what: string) =>
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
      what,
    ).toBe(375)
  await button(page, 'Edit Team').click()
  await expect(page.getByLabel('Name', { exact: true })).toBeVisible()
  await expectToFit('the form')
  for (const path of ['/jobs/section-widths', job]) {
    await page.goto(path)
    await expect(page.getByText(long).first()).toBeVisible()
    await expectToFit(path)
  }
})

/** What a browser asks of other sites. They answer with an empty page. */
async function watchOthers(context: BrowserContext) {
  const asked: string[] = []
  await context.route(
    (url) => !url.hostname.endsWith('localhost'),
    (route) => {
      asked.push(route.request().url())
      return route.fulfill({
        contentType: 'text/html',
        body: '<button autofocus>Pause</button>',
      })
    },
  )
  return asked
}

/** Gives the careers page a video, with the first image of its gallery as the
 * preview: saving one would ask YouTube. */
const addVideo = (company: string, address: string) =>
  queryDatabase(
    'open',
    `insert into page_section
       (organization_id, type, position, enabled, content)
     select organization_id, 'video', 9, true, jsonb_build_array(
       jsonb_build_object('address', $2::text, 'photo', content->0->'photo'))
     from page_section join organization on organization.id = organization_id
     where name = $1 and type = 'gallery'
     on conflict (organization_id, job_id, type)
     do update set enabled = true, content = excluded.content`,
    [company, address],
  )

test('a careers page and its jobs show photos and a video', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Section Photos')
  const job = new URL(await publishJob(page, 'Baker', 'Bread')).pathname
  const tab = new URL(page.url()).pathname.replace(/[a-z]+$/, 'sections')
  await open(page, '/settings/careers')
  await expect(page.getByText('No images yet.')).toBeVisible()
  await expect(page.getByText('No video yet.')).toBeVisible()
  for (const [name, one] of [
    ['Gallery', 'an image'],
    ['Video', 'a video'],
  ] as const) {
    await show(page, name).click()
    await saved(page, `The ${name} section is on.`)
    await expect(
      page.getByText(`This section does not show until it has ${one}.`),
    ).toBeVisible()
  }
  const long = 'Donaudampfschifffahrtsgesellschaft'.repeat(3)
  await button(page, 'Add image').click()
  await fillGallery(page, 'Our <b>oven</b>', long)
  await save(page, 'Gallery')
  await expect(page.getByText('2 images', { exact: true })).toBeVisible()
  await addVideo('Section Photos', youtube)

  const visitor = await newVisitor(browser, baseURL)
  const asked = await watchOthers(visitor.context())
  const play = visitor.getByRole('button', { name: 'Play video' })
  for (const path of ['/jobs/section-photos', job]) {
    await open(visitor, path)
    const images = visitor
      .locator('section', { hasText: 'Photos' })
      .getByRole('img')
    await expect(images).toHaveCount(2)
    await expect(images.first()).toHaveAttribute('alt', 'Our <b>oven</b>')
    await expect(images.last()).toHaveAttribute('alt', long)
    const poster = visitor
      .locator('section', { hasText: 'Playing loads the video from YouTube.' })
      .locator('img')
    for (const image of [images.first(), images.last(), poster]) {
      await expect(image).toHaveAttribute('width', /^\d+$/)
      await expect(image).toHaveAttribute('height', /^\d+$/)
      await expect(image).toHaveAttribute('loading', 'lazy')
      await expect(image).toHaveAttribute('src', /^\/api\/section-image\//)
      await image.scrollIntoViewIfNeeded()
      await expect
        .poll(() =>
          image.evaluate((element: HTMLImageElement) => element.naturalWidth),
        )
        .toBe(1)
    }
    const shape = (await images.first().boundingBox())!
    expect(shape.width / shape.height).toBeCloseTo(4 / 3, 1)
    await expect(play).toBeVisible()
  }
  await expect(headings(visitor)).toHaveText(['Photos', 'Video', 'Apply'])
  await visitor.setViewportSize({ width: 375, height: 667 })
  expect(
    await visitor.evaluate(() => document.documentElement.scrollWidth),
  ).toBe(375)
  await visitor.waitForLoadState('networkidle')
  expect(asked).toEqual([])

  // With the mouse, then with each key.
  const player = visitor.locator('iframe[title="Video"]')
  for (const [address, url, press] of [
    [
      youtube,
      'https://www.youtube-nocookie.com/embed/jNQXAC9IVRw?autoplay=1&playsinline=1',
      () => play.click(),
    ],
    [
      youtube,
      'https://www.youtube-nocookie.com/embed/jNQXAC9IVRw?autoplay=1&playsinline=1',
      () => play.press('Enter'),
    ],
    [
      vimeo,
      'https://player.vimeo.com/video/76979871?h=8272103f6e&autoplay=1&dnt=1',
      () => play.press(' '),
    ],
  ] as const) {
    await addVideo('Section Photos', address)
    asked.length = 0
    await open(visitor, job)
    await expect(play).toBeVisible()
    expect(asked).toEqual([])
    await press()
    await expect(player).toBeFocused()
    await expect(player.contentFrame().getByText('Pause')).toBeVisible()
    expect(asked).toEqual([url])
    await expect(play).toHaveCount(0)
    expect(visitor.context().pages()).toHaveLength(1)
  }

  // Without scripts, and not in the widget.
  const html = (await (await visitor.request.get(job)).text()).replace(
    /<script[\s\S]*?<\/script>/g,
    '',
  )
  for (const text of [
    'Photos</h2>',
    'Video</h2>',
    'alt="Our &lt;b&gt;oven&lt;/b&gt;"',
    `alt="${long}"`,
    `href="${vimeo}"`,
  ])
    expect(html).toContain(text)
  for (const path of [
    '/embed/section-photos',
    job.replace('/jobs/', '/embed/'),
  ]) {
    const widget = await (await visitor.request.get(path)).text()
    expect(widget).not.toMatch(/section-image|vimeo\.com\/7/)
  }
  const plain = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
  })
  await watchOthers(plain)
  const reader = await plain.newPage()
  await reader.goto(job)
  const opened = plain.waitForEvent('page')
  await reader.getByRole('link', { name: 'Play video' }).click()
  await expect(await opened).toHaveURL(vimeo)
  await plain.close()

  // A job has these sections too, or its own.
  await open(page, tab)
  await expect(page.getByText('Gallery and Video.')).toBeVisible()
  await button(page, 'Its own').click()
  await button(page, 'Edit Gallery').click()
  // The X is enough to remove an image, which an entry cannot do without.
  await expect(
    entry(page, 'Image 2').getByLabel('Replace image'),
  ).toBeAttached()
  await expect(button(page, 'Remove image')).toHaveCount(0)
  await button(page, 'Remove image 2').click()
  await entry(page, 'Image 1')
    .getByLabel('Description of the image')
    .fill('The kitchen')
  await save(page, 'Gallery')
  await visitor.goto(job)
  await expect(headings(visitor)).toHaveText(['Photos', 'Video', 'Apply'])
  await expect(visitor.getByAltText('The kitchen')).toBeVisible()
  await expect(visitor.getByAltText(long)).toHaveCount(0)

  // An empty address takes the video away.
  await open(page, '/settings/careers')
  await button(page, 'Edit Video').click()
  await expect(page.getByLabel('Video address')).toHaveValue(vimeo)
  await page.getByLabel('Video address').fill('')
  await button(page, 'Save video').click()
  await saved(page, 'Video removed.')
  await expect(page.getByText('No video yet.')).toBeVisible()
  await visitor.goto('/jobs/section-photos')
  await expect(headings(visitor)).toHaveText(['Photos'])
  await expect(visitor.getByAltText(long)).toBeVisible()
  await visitor.goto(job)
  await expect(headings(visitor)).toHaveText(['Photos', 'Video', 'Apply'])
})

test('a job gets its editor only once its choice is saved', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Section Choice')
  await createDraft(page, 'Cook', 'Food')
  await open(page, new URL(page.url()).pathname.replace(/[a-z]+$/, 'sections'))
  const own = button(page, 'Its own')
  const same = button(page, 'Same as the careers page')
  const note = page.getByText(/No section is on/)
  const expectNoEditor = async () => {
    await expect(note).toBeVisible()
    await expect(
      page.getByRole('main').getByRole('button', { name: /^(Add|Edit) / }),
    ).toHaveCount(0)
  }
  const answer = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    await answer.promise
    await route.fulfill({ status: 500 })
  })
  await own.click()
  await expect(own).toHaveAttribute('aria-pressed', 'true')
  await expectNoEditor()
  answer.resolve()
  await expect(page.getByText(/went wrong/)).toBeVisible()
  await expect(same).toHaveAttribute('aria-pressed', 'true')
  await expectNoEditor()

  // Two choices at once: only the last one counts.
  await page.unrouteAll()
  const go = await holdChanges(page)
  await own.click()
  await same.click()
  await own.click()
  await expectNoEditor()
  go()
  await expect(button(page, 'Add person')).toBeVisible()
  await expect(note).toHaveCount(0)
  await expect(own).toHaveAttribute('aria-pressed', 'true')
})

const notPublic =
  "It is not public, because this job shows the careers page's sections."

/** A job with a perk of its own, which is public, and its tab in two browser
 * tabs: `switchJob` changes the choice in the other one. */
async function openTwice(page: Page, company: string) {
  await signUpWithCompany(page, 'Owner', company)
  const job = new URL(await publishJob(page, 'Cook', 'Food')).pathname
  await open(page, new URL(page.url()).pathname.replace(/[a-z]+$/, 'sections'))
  await button(page, 'Its own').click()
  await fillPerks(page, ['First perk', ''])
  await save(page, 'Perks')
  const other = await page.context().newPage()
  const switchJob = async (to: 'Its own' | 'Same as the careers page') => {
    await open(other, page.url())
    await button(other, to).click()
    await expect(other.getByText(/^This job now has/)).toBeVisible()
  }
  /** What was loaded less than a second ago is not loaded again. */
  const comeBackTo = (choice: 'Its own' | 'Same as the careers page') =>
    expect(async () => {
      await comeBack(page)
      await expect(button(page, choice)).toHaveAttribute(
        'aria-pressed',
        'true',
        { timeout: 500 },
      )
    }).toPass()
  return { job, switchJob, comeBackTo }
}

test('an open form stays when someone else switches the job', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  const { job, switchJob, comeBackTo } = await openTwice(page, 'Section Kept')
  const visitor = await newVisitor(browser, baseURL)
  const own = button(page, 'Its own')
  const same = button(page, 'Same as the careers page')
  const note = page
    .getByRole('status')
    .getByText(/^This job now shows the same/)
  const atOnce = page.getByText(/Changes are public at once/)
  const perk = page.getByRole('form', { name: 'Perks' }).getByLabel('Title')
  const name = page.getByRole('form', { name: 'Team' }).getByLabel('Name')
  const expectKept = async () => {
    await expect(note).toBeVisible()
    await expect(same).toHaveAttribute('aria-pressed', 'true')
    await expect(atOnce).toHaveCount(0)
  }
  const expectGone = async () => {
    await expect(page.getByText(/No section is on/)).toBeVisible()
    await expect(page.getByRole('link', { name: /in Settings/ })).toBeVisible()
    await expect(note).toHaveCount(0)
    await expect(show(page, 'Perks')).toHaveCount(0)
    await expect(atOnce).toBeVisible()
    await expect(same).toBeFocused()
  }

  // Two forms, and the page loads again when its person comes back.
  await button(page, 'Edit Perks').click()
  await perk.fill('Second perk')
  await button(page, 'Add person').click()
  await name.fill('Ann')
  await switchJob('Same as the careers page')
  await comeBackTo('Same as the careers page')
  await expectKept()
  await expect(name).toBeFocused()
  await expect(name).toHaveValue('Ann')
  await expect(perk).toHaveValue('Second perk')
  await page.setViewportSize({ width: 375, height: 720 })
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(375)

  // Leaving asks.
  page.once('dialog', (dialog) => dialog.dismiss())
  await page.getByRole('link', { name: 'Stages', exact: true }).click()
  await expect(page).toHaveURL(/sections$/)
  await expect(name).toHaveValue('Ann')

  // The other person changes their mind, twice.
  await switchJob('Its own')
  await comeBackTo('Its own')
  await expect(note).toHaveCount(0)
  await expect(atOnce).toBeVisible()
  await expect(name).toHaveValue('Ann')
  await switchJob('Same as the careers page')
  await comeBackTo('Same as the careers page')
  await expectKept()

  // A choice that is being saved, and then fails.
  const sending = await holdSending(page)
  await own.click()
  await expect(own).toHaveAttribute('aria-pressed', 'true')
  await expect(note).toHaveCount(0)
  await expect(name).toHaveValue('Ann')
  sending.fail()
  await expectKept()
  await expect(name).toHaveValue('Ann')
  await expect(perk).toHaveValue('Second perk')

  // A save that fails leaves its form open, with the error.
  await button(page, 'Save perks').click()
  await expect(
    page.getByRole('form', { name: 'Perks' }).getByRole('alert'),
  ).not.toBeEmpty()
  await expectKept()
  await page.unrouteAll()

  // One is saved, the other one stays.
  await button(page, 'Save perks').click()
  await expect(page.getByText(`Perks saved. ${notPublic}`)).toBeVisible()
  await expect(perk).toHaveCount(0)
  await expectKept()
  await expect(name).toHaveValue('Ann')
  await button(page, 'Cancel').click()
  await expectGone()
  await visitor.goto(job)
  await expect(headings(visitor)).toHaveText(['Apply'])

  // What was saved is there, and public again. What was cancelled is not.
  await own.click()
  await expect(button(page, 'Add person')).toBeVisible()
  await visitor.reload()
  await expect(visitor.getByText('Second perk')).toBeVisible()
  await button(page, 'Edit Perks').click()
  await expect(perk).toHaveValue('Second perk')

  // With the form open, the job gets its own sections again.
  await perk.fill('Third perk')
  await switchJob('Same as the careers page')
  await comeBackTo('Same as the careers page')
  await expectKept()
  await own.click()
  await expect(
    page.getByText('This job now has its own sections').last(),
  ).toBeVisible()
  await expect(note).toHaveCount(0)
  await expect(perk).toHaveValue('Third perk')
  await save(page, 'Perks')
  await visitor.reload()
  await expect(visitor.getByText('Third perk')).toBeVisible()

  // Without an open form, the page changes.
  await switchJob('Same as the careers page')
  await comeBackTo('Same as the careers page')
  await expect(show(page, 'Perks')).toHaveCount(0)
  await expect(note).toHaveCount(0)
})

test('a save tells that someone else switched the job', async ({
  page,
  browser,
  baseURL,
}) => {
  const { job, switchJob } = await openTwice(page, 'Section Unaware')
  await button(page, 'Edit Perks').click()
  await page.getByLabel('Title').fill('Second perk')
  await switchJob('Same as the careers page')
  await expect(button(page, 'Its own')).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Save perks').click()
  const message = page.getByText(`Perks saved. ${notPublic}`)
  await expect(message).toBeVisible()
  await expect(show(page, 'Perks')).toHaveCount(0)
  await expect(button(page, 'Same as the careers page')).toBeFocused()
  // It does not go away with the list.
  await page.waitForTimeout(2000)
  await expect(message).toBeVisible()
  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto(job)
  await expect(headings(visitor)).toHaveText(['Apply'])

  // The same with a save that is still under way when its form is closed.
  await button(page, 'Its own').click()
  await button(page, 'Edit Perks').click()
  await page.getByLabel('Title').fill('Third perk')
  await switchJob('Same as the careers page')
  const sending = await holdSending(page)
  await button(page, 'Save perks').click()
  await expect(button(page, 'Save perks')).toBeDisabled()
  await button(page, 'Cancel').click()
  await expect(message).toHaveCount(0)
  sending.release()
  await expect(message).toBeVisible()
  await expect(show(page, 'Perks')).toHaveCount(0)
})

const noteOf = (page: Page) =>
  page.getByRole('status').getByText(/^This job now shows the same/)

/** Holds each request that has this text in it, or those that have not. */
async function holdChange(page: Page, text: string, has = true) {
  const held = Promise.withResolvers<'continue' | 'abort'>()
  await page.route('**/_serverFn/**', async (route) => {
    const body = route.request().postData()
    if (body === null || body.includes(text) !== has) return route.fallback()
    await route[await held.promise]()
  })
  return {
    release: () => held.resolve('continue'),
    fail: () => held.resolve('abort'),
  }
}

/** From now on, nothing can be loaded again. */
const failLoading = (page: Page) =>
  page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'GET' ? route.abort() : route.fallback(),
  )

test('a later switch by someone else does not move the focus', async ({
  page,
}) => {
  const { switchJob, comeBackTo } = await openTwice(page, 'Section Later')
  await page.setViewportSize({ width: 375, height: 400 })
  await button(page, 'Edit Perks').click()
  await switchJob('Same as the careers page')
  await comeBackTo('Same as the careers page')
  await expect(noteOf(page)).toBeVisible()
  await switchJob('Its own')
  await comeBackTo('Its own')
  await expect(noteOf(page)).toHaveCount(0)
  await button(page, 'Cancel').click()
  await expect(button(page, 'Edit Perks')).toBeFocused()

  // On empty space, at the end of the page.
  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  )
  await page.mouse.click(4, 200)
  const focused = () => page.evaluate(() => document.activeElement?.tagName)
  expect(await focused()).toBe('BODY')
  const before = await page.evaluate(() => window.scrollY)
  await switchJob('Same as the careers page')
  await comeBackTo('Same as the careers page')
  await expect(show(page, 'Perks')).toHaveCount(0)
  expect(await focused()).toBe('BODY')
  // The page is shorter now.
  expect(
    await page.evaluate(
      (place) =>
        window.scrollY -
        Math.min(
          place,
          document.documentElement.scrollHeight - window.innerHeight,
        ),
      before,
    ),
  ).toBeCloseTo(0, 0)

  // It does go there when the list goes away with its last form, also when that
  // was closed during a choice that then fails.
  await switchJob('Its own')
  await comeBackTo('Its own')
  await button(page, 'Edit Perks').click()
  await switchJob('Same as the careers page')
  await comeBackTo('Same as the careers page')
  await expect(noteOf(page)).toBeVisible()
  const choice = await holdSending(page)
  await button(page, 'Its own').click()
  await expect(noteOf(page)).toHaveCount(0)
  await button(page, 'Cancel').click()
  await expect(button(page, 'Edit Perks')).toBeFocused()
  choice.fail()
  await expect(show(page, 'Perks')).toHaveCount(0)
  await expect(button(page, 'Same as the careers page')).toBeFocused()
})

test('a reload asks for as long as a section is being saved', async ({
  page,
}) => {
  const { switchJob, comeBackTo } = await openTwice(page, 'Section Reload')
  let asked = 0
  page.on('dialog', async (dialog) => {
    expect(dialog.type()).toBe('beforeunload')
    asked++
    await dialog.dismiss()
  })
  const expectAsked = async () => {
    asked = 0
    await page.evaluate(() => window.location.reload())
    await expect.poll(() => asked).toBe(1)
  }
  const mayReload = () =>
    page.evaluate(() =>
      window.dispatchEvent(new Event('beforeunload', { cancelable: true })),
    )
  const saveAndCancel = async (text: string) => {
    await button(page, 'Edit Perks').click()
    await page.getByLabel('Title').fill(text)
    await switchJob('Same as the careers page')
    await comeBackTo('Same as the careers page')
    await expect(noteOf(page)).toBeVisible()
    const sending = await holdChange(page, text)
    await button(page, 'Save perks').click()
    await expect(button(page, 'Save perks')).toBeDisabled()
    await button(page, 'Cancel').click()
    await expect(show(page, 'Perks')).toHaveCount(0)
    await expectAsked()
    return sending
  }
  const message = page.getByText(`Perks saved. ${notPublic}`)

  const first = await saveAndCancel('Second perk')
  first.release()
  await expect(message).toBeVisible()
  expect(await mayReload()).toBe(true)
  await button(page, 'Its own').click()
  await expect(button(page, 'Edit Perks')).toBeVisible()

  // On another page, which asks nothing on the way.
  const second = await saveAndCancel('Third perk')
  asked = 0
  await page.getByRole('link', { name: 'Stages', exact: true }).click()
  await expect(page).toHaveURL(/stages$/)
  await expect(page.getByRole('heading', { name: 'Stages' })).toBeVisible()
  expect(asked).toBe(0)
  await expectAsked()
  second.release()
  await expect.poll(mayReload).toBe(true)
  await page.getByRole('link', { name: 'Page sections', exact: true }).click()
  await button(page, 'Its own').click()
  await expect(button(page, 'Edit Perks')).toBeVisible()

  // The same in Settings.
  await open(page, '/settings/careers')
  await button(page, 'Add perk').click()
  await page.getByLabel('Title').fill('Fourth perk')
  const third = await holdChange(page, 'Fourth perk')
  await button(page, 'Save perks').click()
  await expect(button(page, 'Save perks')).toBeDisabled()
  await button(page, 'Cancel').click()
  await page.getByRole('link', { name: 'Audit log' }).click()
  await expect(page).toHaveURL(/audit$/)
  await expectAsked()
  third.release()
  await expect.poll(mayReload).toBe(true)
})

test('a save tells what is public when the page cannot be loaded again', async ({
  page,
}) => {
  test.slow()
  const { switchJob, comeBackTo } = await openTwice(page, 'Section Words')
  const message = page.getByText(
    `Perks saved. ${notPublic} This page could not be updated. Reload it to see the change.`,
  )
  // Trying again takes seconds.
  const expectMessage = () => expect(message).toBeVisible({ timeout: 20_000 })

  // The note is there.
  await button(page, 'Edit Perks').click()
  await page.getByLabel('Title').fill('Second perk')
  await switchJob('Same as the careers page')
  await comeBackTo('Same as the careers page')
  await expect(noteOf(page)).toBeVisible()
  await failLoading(page)
  await button(page, 'Save perks').click()
  await expectMessage()
  await page.unrouteAll()

  // Nobody here knows of the switch.
  await switchJob('Its own')
  await page.reload({ waitUntil: 'networkidle' })
  await button(page, 'Edit Perks').click()
  await expect(page.getByLabel('Title')).toHaveValue('Second perk')
  await page.getByLabel('Title').fill('Third perk')
  await switchJob('Same as the careers page')
  await failLoading(page)
  await button(page, 'Save perks').click()
  await expectMessage()
  await page.unrouteAll()

  // A choice that is made and saved during the save.
  await page.reload({ waitUntil: 'networkidle' })
  await switchJob('Its own')
  await comeBackTo('Its own')
  await button(page, 'Edit Perks').click()
  await page.getByLabel('Title').fill('Perk heard of late')
  await switchJob('Same as the careers page')
  await comeBackTo('Same as the careers page')
  const answer = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    if (!route.request().postData()?.includes('Perk heard of late'))
      return route.fallback()
    // Saved before the choice, and heard of after it.
    const response = await route.fetch()
    await answer.promise
    await route.fulfill({ response })
  })
  const isSaved = page.waitForRequest((request) =>
    Boolean(request.postData()?.includes('Perk heard of late')),
  )
  await button(page, 'Save perks').click()
  await isSaved
  await expect
    .poll(async () => {
      const rows = await queryDatabase(
        'open',
        'select id from page_section where content::text like $1',
        ['%Perk heard of late%'],
      )
      return rows.length
    })
    .toBe(1)
  await failLoading(page)
  await button(page, 'Its own').click()
  await expect(
    page.getByText(/^This job now has its own sections\. This page could/),
  ).toBeVisible({ timeout: 20_000 })
  answer.resolve()
  await expect(page.getByText(/^Perks saved\./)).toHaveText(
    'Perks saved. This page could not be updated. Reload it to see the change.',
    { timeout: 20_000 },
  )
})

test('a save waits for a choice that is under way before it tells', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  const { job, switchJob, comeBackTo } = await openTwice(page, 'Section Waits')
  const own = button(page, 'Its own')
  const told = page.getByText(/^Perks saved\./)
  const saveDuringChoice = async (text: string, cancels = false) => {
    await button(page, 'Edit Perks').click()
    await page.getByLabel('Title').fill(text)
    await switchJob('Same as the careers page')
    await comeBackTo('Same as the careers page')
    await expect(noteOf(page)).toBeVisible()
    const saving = await holdChange(page, text)
    const choice = await holdChange(page, text, false)
    await button(page, 'Save perks').click()
    await expect(button(page, 'Save perks')).toBeDisabled()
    if (cancels) await button(page, 'Cancel').click()
    await own.click()
    await expect(own).toHaveAttribute('aria-pressed', 'true')
    const loaded = page.waitForResponse(
      (response) =>
        response.request().postData()?.includes(text) === true && response.ok(),
    )
    saving.release()
    await loaded
    // Nothing tells yet, also not what may be wrong in a moment.
    await page.waitForTimeout(1000)
    await expect(told).toHaveCount(0)
    return choice
  }

  // The choice works.
  const works = await saveDuringChoice('Second perk')
  works.release()
  await expect(told).toHaveText('Perks saved.')
  await expect(button(page, 'Edit Perks')).toBeVisible()
  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto(job)
  await expect(visitor.getByText('Second perk')).toBeVisible()
  await page.unrouteAll()

  // The same, after the form and its list have gone.
  const closed = await saveDuringChoice('Third perk', true)
  closed.release()
  await expect(told).toHaveText('Perks saved.')
  await expect(button(page, 'Edit Perks')).toBeVisible()
  await page.unrouteAll()

  // The choice fails.
  const fails = await saveDuringChoice('Fourth perk')
  fails.fail()
  await expect(told).toHaveText(`Perks saved. ${notPublic}`)
  await expect(show(page, 'Perks')).toHaveCount(0)
  await visitor.goto(job)
  await expect(headings(visitor)).toHaveText(['Apply'])
})

for (const anchors of [true, false])
  test(`an open form stays where it is on the screen, ${anchors ? 'with' : 'without'} help of the browser`, async ({
    page,
  }) => {
    const { switchJob, comeBackTo } = await openTwice(
      page,
      `Section Still ${anchors ? 'One' : 'Two'}`,
    )
    if (!anchors)
      await page.addStyleTag({ content: '* { overflow-anchor: none }' })
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 400 })
      await button(page, 'Edit Perks').click()
      const field = page.getByLabel('Title')
      await expect(field).toBeFocused()
      await field.fill('Half a perk')
      await field.evaluate((input) => input.scrollIntoView({ block: 'center' }))
      const top = (of: Locator) =>
        of.evaluate((element) => element.getBoundingClientRect().top)
      const before = await top(field)
      const expectStill = async () => {
        // What the browser does by itself comes with the next picture.
        await page.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        )
        expect(Math.abs((await top(field)) - before)).toBeLessThanOrEqual(2)
        await expect(field).toBeFocused()
        await expect(field).toHaveValue('Half a perk')
      }
      const note = noteOf(page)
      await switchJob('Same as the careers page')
      await comeBackTo('Same as the careers page')
      await expect(note).toBeVisible()
      await expectStill()
      await switchJob('Its own')
      await comeBackTo('Its own')
      await expect(note).toHaveCount(0)
      await expectStill()

      // Their own choice moves nothing.
      await switchJob('Same as the careers page')
      await comeBackTo('Same as the careers page')
      await expect(note).toBeVisible()
      const own = button(page, 'Its own')
      await own.evaluate((choice) => choice.scrollIntoView({ block: 'center' }))
      const scrolled = () => page.evaluate(() => window.scrollY)
      const [place, scroll] = [await top(own), await scrolled()]
      await own.click()
      await expect(note).toHaveCount(0)
      await expect(
        page.getByText('This job now has its own sections').last(),
      ).toBeVisible()
      if (!anchors) expect(await scrolled()).toBe(scroll)
      // On a phone, "Changes are public at once." comes back above the button,
      // which is a line.
      if (width > 375) expect(await top(own)).toBe(place)
      await button(page, 'Cancel').click()
      await expect(field).toHaveCount(0)
    }
  })

test("unsaved sections turn off the job's actions", async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Section Unsaved')
  await createDraft(page, 'Cook', 'Food')
  await open(page, new URL(page.url()).pathname.replace(/[a-z]+$/, 'sections'))
  const expectActions = async (isOn: boolean) => {
    await expect(page.getByText('Save your changes first.')).toHaveCount(
      isOn ? 0 : 1,
    )
    await expect(button(page, 'Publish job')).toBeEnabled({ enabled: isOn })
    await expect(
      page.getByRole('button', { name: /hiring team/i }),
    ).toBeEnabled({ enabled: isOn })
    await button(page, 'More').click()
    for (const name of ['Duplicate job', 'Archive job'])
      await expect(page.getByRole('menuitem', { name })).toBeEnabled({
        enabled: isOn,
      })
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
  }
  await button(page, 'Its own').click()
  await button(page, 'Add person').click()
  await expectActions(true)
  await page.getByLabel('Name', { exact: true }).fill('Ann')
  await expectActions(false)
  await button(page, 'Add perk').click()
  await page.getByLabel('Title').fill('Dogs')
  await save(page, 'Team')
  await expectActions(false)
  await button(page, 'Cancel').click()
  await expectActions(true)

  // An image that is still on its way counts too.
  await button(page, 'Add image').click()
  const go = await holdChanges(page)
  await page.getByLabel('Choose image').setInputFiles(photo)
  await expect(page.getByText('Uploading the image…')).toBeVisible()
  await expectActions(false)
  go()
  await expect(page.getByLabel('Replace image')).toBeAttached()
  await page.unrouteAll({ behavior: 'wait' })
  await expectActions(false)

  page.on('dialog', (dialog) => dialog.accept())
  await button(page, 'Same as the careers page').click()
  await expect(page.getByText(/now has the same sections/)).toBeVisible()
  await expectActions(true)
  await button(page, 'Its own').click()
  await button(page, 'Add perk').click()
  await page.getByLabel('Title').fill('Dogs')
  await expectActions(false)
  await page.getByRole('link', { name: 'Stages', exact: true }).click()
  await expect(page).toHaveURL(/stages$/)
  await expectActions(true)
})

test('a section that is switched on during its save is not asked to be', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Section Switch')
  await open(page, '/settings/careers')
  await button(page, 'Add perk').click()
  await page.getByLabel('Title').fill('Dogs')
  const answer = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().postData()?.includes('Dogs')) await answer.promise
    await route.fallback()
  })
  await button(page, 'Save perks').click()
  await expect(button(page, 'Save perks')).toBeDisabled()
  await show(page, 'Perks').click()
  await saved(page, 'The Perks section is on.')
  answer.resolve()
  await saved(page, 'Perks saved.')
  await button(page, 'Edit Perks').click()
  await page.getByLabel('Title').fill('Cats')
  await show(page, 'Perks').click()
  await saved(page, 'The Perks section is off.')
  await button(page, 'Save perks').click()
  await saved(page, 'Perks saved. Switch it on to show it.')
})

test('someone who uploads too many photos has to wait', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Section Uploads')
  await queryDatabase(
    'open',
    `insert into application_attempt (ip)
     select 'photo-upload:' || user_id
     from member join organization on organization.id = organization_id,
       generate_series(1, 49)
     where name = $1`,
    ['Section Uploads'],
  )
  await open(page, '/settings/careers')
  await button(page, 'Add person').click()
  await page.getByLabel('Choose photo').setInputFiles(photo)
  const replace = page.getByLabel('Replace photo')
  await expect(replace).toBeAttached()
  await replace.setInputFiles(photo)
  await expect(replace).toHaveAccessibleDescription(
    'Too many uploads in a short time. Try again in a few minutes.',
  )
  expect(
    await queryDatabase(
      'open',
      `select file.id from file
       join organization on organization.id = organization_id
       where name = $1`,
      ['Section Uploads'],
    ),
  ).toHaveLength(1)
})

test('a gallery needs an image and a description for each, and takes eight', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Section Gallery')
  await open(page, '/settings/careers')
  await button(page, 'Add image').click()
  const first = entry(page, 'Image 1')
  const description = first.getByLabel('Description of the image')
  await description.fill('   ')
  await button(page, 'Save gallery').click()
  await expect(first.getByLabel('Choose image')).toBeFocused()
  await expect(first.getByLabel('Choose image')).toHaveAccessibleDescription(
    'Choose an image.',
  )
  await expect(description).toHaveAccessibleDescription('Describe the image.')
  // What is said last is about the last choice.
  for (const [buffer, message] of [
    [Buffer.from('GIF89a, and more'), 'Use a PNG or JPEG image.'],
    [
      Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024)]),
      'The image must be 5 MB or smaller.',
    ],
  ] as const) {
    await first.getByLabel('Choose image').setInputFiles({ ...photo, buffer })
    await expect(first.getByLabel('Choose image')).toHaveAccessibleDescription(
      message,
    )
  }
  await first.getByLabel('Choose image').setInputFiles(photo)
  await expect(first.getByLabel('Replace image')).toBeAttached()
  await button(page, 'Save gallery').click()
  await expect(description).toBeFocused()
  await expect(description).toHaveAccessibleDescription('Describe the image.')
  await description.fill('One')
  const form = page.getByRole('form', { name: 'Gallery' })
  for (let count = 2; count <= 8; count++)
    await button(form, 'Add image').click()
  await expect(button(form, 'Add image')).toBeDisabled()
  await expect(page.getByText('A section has at most 8 images.')).toBeVisible()
  await button(page, 'Save gallery').click()
  await expect(entry(page, 'Image 2').getByLabel('Choose image')).toBeFocused()
  for (let count = 8; count >= 2; count--)
    await button(page, `Remove image ${count}`).press('Enter')
  await save(page, 'Gallery')
  await expect(page.getByText('1 image', { exact: true })).toBeVisible()
})

test('only who may edit the post gets the tab', async ({ page, browser }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Section Rights')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  await createDraft(page, 'Cook', 'Food')
  const tab = new URL(page.url()).pathname.replace(/[a-z]+$/, 'sections')
  const setRole = (role: string) =>
    queryDatabase(
      'open',
      `insert into job_member (organization_id, job_id, user_id, role)
       select job.organization_id, job.id, "user".id, $2
       from job join organization on organization.id = job.organization_id
       join member on member.organization_id = organization.id
       join "user" on "user".id = member.user_id
       where organization.name = $1 and "user".name = 'Mia Mate'
       on conflict (job_id, user_id) do update set role = excluded.role`,
      ['Section Rights', role],
    )
  await setRole('can_hire')
  await mia.goto(tab)
  await expect(mia).toHaveURL(/applicants$/)
  await expect(mia.getByRole('link', { name: 'Page sections' })).toHaveCount(0)
  await setRole('can_create')
  await open(mia, tab)
  await expect(mia.getByText(/No section is on/)).toBeVisible()
  // The settings are for owners and admins.
  await expect(mia.getByRole('link', { name: /in Settings/ })).toHaveCount(0)
  await button(mia, 'Its own').click()
  await expect(show(mia, 'Team')).toBeVisible()
})

test.describe('with careers pages on their own hostname', () => {
  test.use({ baseURL: 'http://localhost:3104' })

  // Nothing here reaches another site, see playwright.config.ts.
  test('a video that cannot be found is not saved', async ({ page }) => {
    await signUpWithCompany(page, 'Owner', 'Section Videos')
    await open(page, '/settings/careers')
    await button(page, 'Add video').click()
    const address = page.getByLabel('Video address')
    await expect(address).toBeFocused()
    await address.fill('https://www.youtube.com/@jawed')
    await button(page, 'Save video').click()
    await expect(address).toBeFocused()
    await expect(address).toHaveAccessibleDescription(
      'Enter the address of a YouTube or Vimeo video.',
    )
    await address.fill('youtu.be/jNQXAC9IVRw')
    const go = await holdChanges(page)
    await button(page, 'Save video').click()
    const saving = page.getByRole('status').getByText('Saving the video…')
    await expect(saving).toBeVisible()
    go()
    await expect(
      page.getByRole('alert').getByText(/^Could not get this video\./),
    ).toBeVisible()
    await expect(saving).toHaveCount(0)
    await expect(address).toHaveValue('youtu.be/jNQXAC9IVRw')
    await page.reload()
    await expect(page.getByText('No video yet.')).toBeVisible()
  })

  test('photos load there too', async ({ page }) => {
    await signUpWithCompany(page, 'Owner', 'Section Hosts')
    const job = await publishJob(page, 'Cook', 'Food')
    await open(page, '/settings/careers')
    await fillTeam(page, ['Ann', ''])
    await page.getByLabel('Choose photo').setInputFiles(photo)
    await expect(page.getByLabel('Replace photo')).toBeAttached()
    await save(page, 'Team')
    expect(new URL(job).host).toBe('jobs.localhost:3104')
    for (const url of [new URL(job).origin + '/section-hosts', job]) {
      await page.goto(url)
      const image = page
        .locator('section', { hasText: 'Meet the team' })
        .locator('img')
      await image.scrollIntoViewIfNeeded()
      await expect
        .poll(() =>
          image.evaluate((element: HTMLImageElement) => element.naturalWidth),
        )
        .toBe(1)
    }
  })
})
