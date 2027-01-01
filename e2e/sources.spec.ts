import AxeBuilder from '@axe-core/playwright'
import type { Page, Request } from '@playwright/test'
import {
  agreeBox,
  addCandidate,
  addTeammate,
  createDraft,
  expect,
  newVisitor,
  publishJob,
  queryDatabase,
  shareJobs,
  signUpWithCompany,
  test,
  uniqueEmail,
} from './fixtures.ts'

const defaults = ['LinkedIn', 'GitHub', 'Indeed', 'Referral', 'Event']

const row = (page: Page, name: string) =>
  page.getByRole('main').getByRole('listitem').filter({ hasText: name })
const active = (page: Page) =>
  page.getByRole('main').locator('ol [data-item] > span:first-of-type')
const group = (page: Page, name: string) => page.getByRole('region', { name })
const press = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true }).click()
// The last one: before it are "No sources match" and what a teammate did.
const note = (page: Page) => page.getByRole('main').getByRole('status').last()

async function openSources(page: Page) {
  await page.goto('/settings/sources')
  // Works once React is ready.
  await expect(async () => {
    await press(page, 'Add source')
    await page.getByRole('button', { name: 'Cancel' }).click({ timeout: 1000 })
  }).toPass()
}

async function addSource(page: Page, name: string) {
  await press(page, 'Add source')
  await page.getByLabel('Name of the new source').fill(name)
  await page.keyboard.press('Enter')
}

async function renameSource(page: Page, name: string, next: string) {
  await press(page, `Rename ${name}`)
  await page.getByLabel(`New name for ${name}`).fill(next)
  await page.keyboard.press('Enter')
}

const picker = (page: Page) =>
  page.getByRole('dialog').getByLabel('Source', { exact: true })

/** Opens the dialog on the open job's page, and fills in who it is. */
async function startAdding(page: Page, name: string) {
  await page.getByRole('link', { name: 'Applicants', exact: true }).click()
  // In the header. An empty board can have a second one.
  await page.getByRole('button', { name: 'Add candidate' }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Full name').fill(name)
  await dialog.getByLabel('Email').fill(uniqueEmail('candidate'))
  return dialog
}

/** No problems axe can find, and nothing wider than a phone. */
async function expectToFitEveryone(page: Page) {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375)
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([])
  await page.setViewportSize({ width: 1280, height: 720 })
}

test('the team says where a candidate came from, and reports count it', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Source Works')
  await createDraft(page, 'Plumber', 'Pipes')
  const job = page.url()
  const dialog = await startAdding(page, 'Grace Hopper')
  await expect(picker(page).locator('option')).toHaveText([
    'Added by the team',
    ...defaults,
  ])
  await expect(picker(page)).toHaveValue('')
  await expect(
    dialog.getByText('The candidate does not get an email.', { exact: true }),
  ).toBeVisible()
  await expectToFitEveryone(page)
  await picker(page).selectOption('LinkedIn')
  await dialog.getByRole('button', { name: 'Add candidate' }).click()
  await expect(
    page.getByText('Olga Owner added Grace Hopper (LinkedIn)'),
  ).toBeVisible()
  await expect(page.getByText(/^Added .*, LinkedIn$/)).toBeVisible()

  await page.goto(job)
  await addCandidate(page, 'Alan Turing')
  await expect(page.getByText(/^Added .*, Added by the team$/)).toBeVisible()
  await page.getByRole('link', { name: 'Candidates' }).click()
  await expect(page.getByRole('row', { name: 'Grace Hopper' })).toContainText(
    'LinkedIn',
  )
  await expect(page.getByRole('row', { name: 'Alan Turing' })).toContainText(
    'Added by the team',
  )

  await page.goto(job)
  await startAdding(page, 'Mary Shaw')
  await picker(page).selectOption('LinkedIn')
  await dialog.getByRole('button', { name: 'Add candidate' }).click()
  await expect(page.getByRole('heading', { name: 'Mary Shaw' })).toBeVisible()

  await page.getByRole('link', { name: 'Reports' }).click()
  await expect(
    page.getByText('More than half came from the source "LinkedIn".'),
  ).toBeVisible()
  const section = (name: string) =>
    page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name, exact: true }) })
  const origins = section('Applied or sourced')
  const sources = section('Sources')
  await expect(origins.getByRole('listitem')).toHaveText([
    /^Applied0.*0% of applications$/,
    /^Sourced3.*100% of applications$/,
  ])
  await expect(sources.getByRole('listitem')).toHaveText([
    /^LinkedIn2.*67% of applications$/,
    /^Added by the team1.*33% of applications$/,
  ])
  await expectToFitEveryone(page)
  for (const part of [origins, sources]) {
    await part.getByRole('button', { name: /between chart and table$/ }).click()
  }
  await expect(origins.getByRole('row')).toHaveText([
    'OriginApplicationsShare',
    'Applied00%',
    'Sourced3100%',
  ])
  await expect(sources.getByRole('row')).toHaveText([
    'SourceApplicationsShare',
    'LinkedIn267%',
    'Added by the team133%',
  ])
  await expectToFitEveryone(page)

  // The other sentences, as if everyone had come from there.
  for (const [system, sentence] of [
    ['careers_page', 'All came from your careers page.'],
    ['embed', 'All came from the widget on your website.'],
    ['', 'All were added by your team.'],
  ] as const) {
    await queryDatabase(
      'open',
      `update application set source_id = (
         select id from source where system = $1
           and organization_id = application.organization_id)
       where organization_id = (
         select id from organization where slug = 'source-works')`,
      [system],
    )
    await page.reload()
    await expect(page.getByText(sentence)).toBeVisible()
  }

  await page.goto(
    '/dashboard/reports?period=custom&from=2020-01-01&to=2020-02-01',
  )
  for (const part of [origins, sources]) {
    await expect(part).toContainText('Nothing to show for this period.')
  }
})

test('a candidate can be added when the sources are gone or do not load', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Lost Sources')
  await createDraft(page, 'Plumber', 'Pipes')
  const job = page.url()
  const dialog = await startAdding(page, 'Grace Hopper')
  await picker(page).selectOption('Event')
  await queryDatabase(
    'open',
    `delete from source where name = $1 and organization_id = (
       select id from organization where slug = 'lost-sources')`,
    ['Event'],
  )
  const add = dialog.getByRole('button', { name: 'Add candidate' })
  await add.click()
  await expect(
    dialog.getByText(
      'This source is no longer in the list. Choose another one.',
    ),
  ).toBeVisible()
  await expect(
    dialog.getByText(
      '"Event" is no longer in the list. Choose another source.',
    ),
  ).toBeVisible()
  await expect(dialog.getByLabel('Full name')).toHaveValue('Grace Hopper')
  await picker(page).selectOption('GitHub')
  await add.click()
  await expect(page.getByText(/^Added .*, GitHub$/)).toBeVisible()

  // Without a connection while the list loads.
  await page.goto(job)
  await page.getByRole('link', { name: 'Applicants', exact: true }).click()
  await expect(page.getByText('Grace Hopper')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.route('**/_serverFn/**', (route) => route.abort())
  await startAdding(page, 'Alan Turing')
  await expect(dialog.getByText(/^Loading the sources…/)).toBeVisible()
  await expect(
    dialog.getByText(/^The sources could not be loaded\./),
  ).toBeVisible({ timeout: 20_000 })
  // The message does not wait until the lists give up loading as well.
  await add.click()
  await expect(dialog.getByRole('alert')).toBeVisible({ timeout: 3000 })
  await page.unroute('**/_serverFn/**')
  await add.click()
  await expect(page.getByText(/^Added .*, Added by the team$/)).toBeVisible()
})

test('applying records the page, which a changed form cannot fake', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Honest Origins')
  await publishJob(page, 'Glazier')
  const [own] = await queryDatabase<{ id: string }>(
    'open',
    `insert into source (organization_id, name)
     select id, 'My own' from organization where slug = $1 returning id`,
    ['honest-origins'],
  )

  const visitor = await newVisitor(browser, baseURL)
  const apply = async (path: string, name: string) => {
    await visitor.goto(path)
    await visitor.getByLabel('Full name').fill(name)
    await visitor.getByLabel('Email').fill(uniqueEmail('visitor'))
    await visitor.getByLabel(/Resume/).setInputFiles({
      name: 'cv.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.7'),
    })
    await agreeBox(visitor).check()
    // Faster than any person, the form counts as spam.
    await visitor.waitForTimeout(3000)
    await visitor.getByRole('button', { name: 'Send application' }).click()
    await expect(
      visitor.getByRole('heading', { name: 'Thank you for applying' }),
    ).toBeVisible()
  }
  await apply('/jobs/honest-origins/glazier', 'Cara Careers')
  await apply('/embed/honest-origins/glazier', 'Wendy Widget')
  await visitor.addInitScript((id) => {
    FormData.prototype.set = new Proxy(FormData.prototype.set, {
      apply(set, form: FormData, [name, value]: [string, string]) {
        if (name === 'source') {
          form.append('origin', 'sourced')
          form.append('sourceId', id)
          document.documentElement.dataset.tampered = 'yes'
        }
        Reflect.apply(set, form, [name, name === 'source' ? id : value])
      },
    })
  }, own!.id)
  await apply('/jobs/honest-origins/glazier', 'Mallory Tamper')
  await expect(visitor.locator('html[data-tampered]')).toBeAttached()

  const rows = await queryDatabase<{
    name: string
    origin: string
    source: string
  }>(
    'open',
    `select c.full_name as name, a.origin, s.name as source
     from application a join candidate c on c.id = a.candidate_id
     join organization o on o.id = a.organization_id
     left join source s on s.id = a.source_id
     where o.slug = $1 order by c.full_name`,
    ['honest-origins'],
  )
  expect(rows).toEqual([
    { name: 'Cara Careers', origin: 'applied', source: 'Careers page' },
    { name: 'Mallory Tamper', origin: 'applied', source: 'Careers page' },
    { name: 'Wendy Widget', origin: 'applied', source: 'Widget' },
  ])

  await page.goto('/dashboard/candidates')
  await page.getByRole('link', { name: 'Cara Careers' }).click()
  await page.getByRole('main').getByRole('link', { name: 'Glazier' }).click()
  await expect(page.getByText(/^Applied \d.*, Careers page$/)).toBeVisible()
})

test('a new source is used, counted, renamed, archived and restored', async ({
  page,
  context,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Sourcing Co')
  await openSources(page)
  await expect(active(page)).toHaveText(defaults)
  await addSource(page, ' Local board ')
  await expect(note(page)).toContainText('Local board added.')
  await expect(row(page, 'Local board')).toContainText('In use: 0')

  const other = await context.newPage()
  await createDraft(other, 'Baker', 'Bread')
  const job = other.url()
  const dialog = await startAdding(other, 'Rosa Rye')
  await picker(other).selectOption('Local board')
  await dialog.getByRole('button', { name: 'Add candidate' }).click()
  await expect(other.getByText(/^Added .*, Local board$/)).toBeVisible()
  const application = other.url()

  // The settings may still think that nobody has it.
  await press(page, 'Delete Local board')
  await expect(note(page)).toContainText('You can archive it instead.')
  await expect(row(page, 'Local board')).toContainText('In use: 1')
  const remove = row(page, 'Local board').getByRole('button', {
    name: 'Delete',
  })
  await expect(remove).toHaveCount(0)
  await page.reload()
  await expect(row(page, 'Local board')).toContainText('In use: 1')
  await expect(remove).toHaveCount(0)
  await openSources(page)

  await renameSource(page, 'Local board', 'Town board')
  await expect(note(page)).toContainText('is now called Town board.')
  await other.reload()
  await expect(other.getByText(/^Added .*, Town board$/)).toBeVisible()
  await expect(
    other.getByText('Olga Owner added Rosa Rye (Local board)'),
  ).toBeVisible()

  // Archived while someone is choosing it.
  await other.goto(job)
  await startAdding(other, 'Otto Oat')
  await picker(other).selectOption('Town board')
  await press(page, 'Archive Town board')
  await expect(group(page, 'Archived')).toContainText('Town board')
  const add = dialog.getByRole('button', { name: 'Add candidate' })
  await add.click()
  await expect(
    dialog.getByText('"Town board" is no longer in the list.'),
  ).toBeVisible()
  await expect(dialog.getByLabel('Full name')).toHaveValue('Otto Oat')
  await picker(other).selectOption('')
  await expect(picker(other).locator('option')).toHaveText([
    'Added by the team',
    ...defaults,
  ])
  await other.goto(application)
  await expect(other.getByText(/^Added .*, Town board$/)).toBeVisible()

  await press(page, 'Restore Town board')
  await expect(note(page)).toContainText('Town board restored.')
  await other.goto(job)
  await startAdding(other, 'Otto Oat')
  await expect(picker(other).locator('option').last()).toHaveText('Town board')
})

test('reports show the new name of a source', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Renamed Sources')
  await createDraft(page, 'Baker', 'Bread')
  const dialog = await startAdding(page, 'Rosa Rye')
  await picker(page).selectOption('Event')
  await dialog.getByRole('button', { name: 'Add candidate' }).click()
  await expect(page.getByText(/^Added .*, Event$/)).toBeVisible()
  await openSources(page)
  await renameSource(page, 'Event', 'Job fair')
  await expect(note(page)).toContainText('Event is now called Job fair.')
  await page.getByRole('link', { name: 'Reports' }).click()
  const sources = page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Sources', exact: true }),
  })
  await expect(sources.getByRole('listitem')).toHaveText([/^Job fair1/])
  await expect(page.getByRole('main')).not.toContainText('Event')
})

test('the order of the sources is the order in "Add candidate"', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Ordered Sources')
  await openSources(page)
  const middle = async (name: string) => {
    const box = (await row(page, name)
      .getByTitle('Drag to reorder')
      .boundingBox())!
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }
  await row(page, 'Indeed').scrollIntoViewIfNeeded()
  const from = await middle('LinkedIn')
  const to = await middle('Indeed')
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y + 10, { steps: 10 })
  await page.mouse.up()
  await expect(note(page)).toContainText('LinkedIn moved to place 3 of 5.')
  await page.getByRole('button', { name: 'Move Event up' }).focus()
  await page.keyboard.press('Enter')
  await expect(note(page)).toContainText('Event moved to place 4 of 5.')
  const sorted = ['GitHub', 'Indeed', 'LinkedIn', 'Event', 'Referral']
  await page.reload()
  await expect(active(page)).toHaveText(sorted)

  await createDraft(page, 'Baker', 'Bread')
  await startAdding(page, 'Rosa Rye')
  await expect(picker(page).locator('option')).toHaveText([
    'Added by the team',
    ...sorted,
  ])
})

test('system sources, search, refused names and an empty list', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'System Sources')
  await openSources(page)
  const system = group(page, 'Set by HirePug')
  await expect(system.getByRole('listitem')).toHaveCount(2)
  await expect(system.getByRole('button')).toHaveText(['Rename', 'Rename'])
  await expect(system.getByTitle('Drag to reorder')).toHaveCount(0)
  await renameSource(page, 'Widget', 'Our website')
  await expect(note(page)).toContainText('Widget is now called Our website.')
  await expect(system).toContainText('Our website')

  await press(page, 'Archive Event')
  await expect(group(page, 'Archived')).toContainText('Event')
  await press(page, 'Add source')
  const input = page.getByLabel('Name of the new source')
  const problem = page.getByRole('main').getByRole('alert')
  for (const [name, message] of [
    [' ', 'Give the source a name.'],
    ['x'.repeat(61), 'Use at most 60 characters.'],
    ['our WEBSITE', 'There is already a source called "Our website".'],
    ['event', 'There is already an archived source called "Event".'],
    ['added by the team', 'is shown for candidates without a source'],
  ] as const) {
    await input.fill(name)
    await input.press('Enter')
    await expect(problem).toContainText(message)
    await expect(input).toHaveValue(name)
  }
  await input.press('Escape')

  const search = page.getByLabel('Search sources')
  const items = page.getByRole('main').locator('[data-item]')
  await search.fill('EVE')
  await expect(items).toHaveCount(1)
  await expect(group(page, 'Archived')).toContainText('Event')
  await search.fill('careers')
  await expect(items).toHaveCount(1)
  await expect(system).toContainText('Careers page')
  await search.fill('git')
  await expect(items).toHaveCount(1)
  await expect(active(page)).toHaveText(['GitHub'])
  await expect(page.getByTitle('Drag to reorder')).toHaveCount(0)
  await search.fill('xyz')
  await expect(page.getByText('No sources match "xyz"')).toBeVisible()
  await expect(items).toHaveCount(0)
  await press(page, 'Clear search')

  for (const name of defaults) {
    await press(page, `Delete ${name}`)
    await expect(note(page)).toContainText(`${name} deleted.`)
  }
  for (const reload of [false, true]) {
    if (reload) await page.reload()
    await expect(page.getByText('No sources yet')).toBeVisible()
    await expect(system.getByRole('listitem')).toHaveCount(2)
    await expect(items).toHaveCount(2)
  }
  await createDraft(page, 'Baker', 'Bread')
  const dialog = await startAdding(page, 'Rosa Rye')
  await expect(picker(page).locator('option')).toHaveText(['Added by the team'])
  await dialog.getByRole('button', { name: 'Add candidate' }).click()
  await expect(page.getByText(/^Added .*, Added by the team$/)).toBeVisible()
})

test('a member uses the sources but cannot change them', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Members Source')
  const member = await addTeammate(page, browser, 'Mia Mate')
  await openSources(page)
  const sent: Request[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST') sent.push(request)
  })
  await addSource(page, 'From the owner')
  await expect(note(page)).toContainText('From the owner added.')
  await renameSource(page, 'From the owner', 'Fair')
  await expect(note(page)).toContainText('is now called Fair.')
  await press(page, 'Move Fair up')
  await expect(note(page)).toContainText('Fair moved to place 5 of 6.')
  await press(page, 'Archive Fair')
  await expect(note(page)).toContainText('Fair archived.')
  await press(page, 'Delete Fair')
  await expect(note(page)).toContainText('Fair deleted.')

  // The same requests, with the member's own session.
  expect(sent).toHaveLength(5)
  for (const request of sent) {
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
    expect(await response.text()).toContain(
      'Only owners and admins can do this.',
    )
  }
  await page.reload()
  await expect(active(page)).toHaveText(defaults)

  await createDraft(page, 'Baker', 'Bread')
  await shareJobs('Members Source')
  await member.goto(page.url())
  const dialog = await startAdding(member, 'Rosa Rye')
  await picker(member).selectOption('Referral')
  await dialog.getByRole('button', { name: 'Add candidate' }).click()
  await expect(member.getByText(/^Added .*, Referral$/)).toBeVisible()
})

test('a long name without spaces fits on a phone', async ({ page }) => {
  test.slow()
  const long = 'W'.repeat(60)
  await signUpWithCompany(page, 'Olga Owner', 'Long Sources')
  await openSources(page)
  await addSource(page, long)
  await expect(note(page)).toContainText('added.')
  await expectToFitEveryone(page)

  await createDraft(page, 'Baker', 'Bread')
  const job = page.url()
  for (const name of ['Rosa Rye', 'Otto Oat']) {
    await page.goto(job)
    const dialog = await startAdding(page, name)
    await picker(page).selectOption(long)
    await page.setViewportSize({ width: 375, height: 800 })
    expect(
      await dialog.evaluate((box) => box.scrollWidth - box.clientWidth),
    ).toBe(0)
    await expectToFitEveryone(page)
    await dialog.getByRole('button', { name: 'Add candidate' }).click()
    await expect(page.getByRole('heading', { name })).toBeVisible()
  }
  await expect(
    page.getByText(`Olga Owner added Otto Oat (${long})`),
  ).toBeVisible()
  await expectToFitEveryone(page)

  await page.goto('/dashboard/reports')
  const sources = page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Sources', exact: true }),
  })
  await expect(sources.getByRole('listitem')).toContainText(long)
  await expect(
    page.getByText(`All came from the source "${long}".`),
  ).toBeVisible()
  await expectToFitEveryone(page)
  await page.setViewportSize({ width: 375, height: 800 })
  const count = sources.getByText('2', { exact: true })
  await count.scrollIntoViewIfNeeded()
  await expect(count).toBeInViewport({ ratio: 1 })
  await sources
    .getByRole('button', { name: /between chart and table$/ })
    .click()
  await expect(sources.getByRole('row').last()).toContainText(long)
  await expectToFitEveryone(page)
})
