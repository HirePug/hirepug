import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import {
  addCandidate,
  createDraft,
  expect,
  newVisitor,
  publishJob,
  queryDatabase,
  signUpWithCompany,
  test,
  uniqueEmail,
} from './fixtures.ts'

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
    'Event',
    'GitHub',
    'Indeed',
    'LinkedIn',
    'Referral',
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
  await expect(page.getByText(/^Applied .*, LinkedIn$/)).toBeVisible()

  await page.goto(job)
  await addCandidate(page, 'Alan Turing')
  await expect(page.getByText(/^Applied .*, Added by the team$/)).toBeVisible()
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
    'OriginPeopleShare',
    'Applied00%',
    'Sourced3100%',
  ])
  await expect(sources.getByRole('row')).toHaveText([
    'SourcePeopleShare',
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
  await expect(page.getByText(/^Applied .*, GitHub$/)).toBeVisible()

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
  await expect(page.getByText(/^Applied .*, Added by the team$/)).toBeVisible()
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
    await visitor.getByRole('checkbox').check()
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
})
