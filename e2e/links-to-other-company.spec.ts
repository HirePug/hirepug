import type { Page } from '@playwright/test'
import {
  addCandidate,
  createCompany,
  createDraft,
  expect,
  newVisitor,
  password,
  publishDraft,
  queryDatabase,
  signIn,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const outdated =
  'This page was opened for another organization, so nothing was changed. Switch back to it, or reload this page.'

const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const switcher = (page: Page) =>
  page.getByRole('button', { name: /Switch organization/ })
const yourJobs = (page: Page) =>
  page.getByRole('navigation', { name: 'Your jobs' })

async function switchTo(page: Page, company: string) {
  await switcher(page).click()
  await page.getByRole('menuitem', { name: company }).click()
  await expectHome(page, company)
}

/** Someone in one company has no menu to switch, only its name. */
async function expectHome(page: Page, company: string) {
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
  await expect(page.getByRole('complementary')).toContainText(company)
}

/** Which company a page that every company has opens for. */
async function expectCurrent(page: Page, company: string) {
  await page.goto('/dashboard')
  await expectHome(page, company)
}

const only = async (text: string, value: string) =>
  (await queryDatabase<{ id: string }>('open', text, [value]))[0]!.id

const organizationId = (company: string) =>
  only('select id from organization where name = $1', company)

/** A job with one candidate in the current company, and their addresses. */
async function addPages(page: Page, title: string, name: string) {
  await createDraft(page, title, 'Work')
  await publishDraft(page)
  const job = new URL(page.url()).pathname.replace(/\/details$/, '')
  await addCandidate(page, name)
  const { pathname: application } = new URL(page.url())
  const candidateId = await only(
    'select id from candidate where full_name = $1',
    name,
  )
  await page.goto('/settings/templates')
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible()
  const templateId = await only(
    `select email_template.id from email_template
     join job using (organization_id) where job.id = $1 limit 1`,
    job.split('/').at(-1)!,
  )
  return {
    job,
    application,
    candidate: `/dashboard/candidates/${candidateId}`,
    template: `/settings/templates/${templateId}`,
  }
}

async function expectNotFound(page: Page, path: string) {
  const response = await page.goto(path)
  await expect(
    page.getByRole('heading', { name: 'Page not found' }),
  ).toBeVisible()
  return {
    status: response!.status(),
    text: await page.getByRole('main').innerText(),
  }
}

const fillSignIn = async (page: Page, email: string) => {
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await button(page, 'Sign in').click()
}

test('a link opens in its company, signed in or after signing in again', async ({
  page,
}) => {
  test.slow()
  const email = await signUpWithCompany(page, 'Owner', 'Harbor One')
  const inOne = await addPages(page, 'Harbor Cook', 'Hana Harbor')
  await createCompany(page, 'Harbor Two')
  const inTwo = await addPages(page, 'Harbor Pilot', 'Pia Harbor')

  // The session ends while they work in the second company.
  await page.context().clearCookies()
  await page.goto(`${inTwo.application}?tab=emails`)
  await fillSignIn(page, email)
  await expect(page.getByRole('heading', { name: 'Pia Harbor' })).toBeVisible()
  await expect(page).toHaveURL(`${inTwo.application}?tab=emails#timeline`)
  await expect(switcher(page)).toContainText('Harbor Two')

  // The same for the company that they did not use last.
  await page.context().clearCookies()
  await page.goto(inOne.application)
  await fillSignIn(page, email)
  await expect(page.getByRole('heading', { name: 'Hana Harbor' })).toBeVisible()
  await expect(switcher(page)).toContainText('Harbor One')

  const addresses: [string, string][] = [
    [`${inTwo.application}?tab=emails`, 'Pia Harbor'],
    [inTwo.candidate, 'Pia Harbor'],
    [inTwo.job, 'Harbor Pilot'],
    ...['applicants', 'details', 'stages', 'form'].map(
      (tab): [string, string] => [`${inTwo.job}/${tab}`, 'Harbor Pilot'],
    ),
    [inTwo.template, 'Settings'],
  ]
  for (const [path, heading] of addresses) {
    await expectCurrent(page, 'Harbor One')
    // Nothing of the first company comes along, not even in the source.
    const response = await page.goto(path)
    expect(await response!.text(), path).not.toContain('Harbor Cook')
    await expect(
      page.getByRole('heading', { name: heading, exact: true }),
    ).toBeVisible()
    await expect(switcher(page)).toContainText('Harbor Two')
    await expect(yourJobs(page)).toContainText('Harbor Pilot')
    await expect(yourJobs(page)).not.toContainText('Harbor Cook')
    if (path.includes('?tab=emails')) {
      await expect(page.getByRole('tab', { name: 'Emails' })).toHaveAttribute(
        'aria-selected',
        'true',
      )
    }
    await switchTo(page, 'Harbor One')
  }

  // Back counts as opening the page.
  await page.goto(`${inOne.job}/details`)
  await switchTo(page, 'Harbor Two')
  await page.goBack()
  await expect(page.getByRole('heading', { name: 'Harbor Cook' })).toBeVisible()
  await expect(switcher(page)).toContainText('Harbor One')

  // A link is a switch too, so the next session starts there.
  await page.goto(inTwo.candidate)
  await page.context().clearCookies()
  await signIn(page, email)
  await expectHome(page, 'Harbor Two')

  // A filter in the address is no page of its own.
  const jobId = inOne.job.split('/').at(-1)!
  await page.goto(`/dashboard/candidates?job=${jobId}`)
  await expect(
    page.getByRole('heading', { name: 'Candidates', exact: true }),
  ).toBeVisible()
  await expect(switcher(page)).toContainText('Harbor Two')
})

test('on a phone, a link to a tab of the timeline ends up there after signing in', async ({
  page,
}) => {
  const email = await signUpWithCompany(page, 'Owner', 'Jetty One')
  const { application } = await addPages(page, 'Jetty Cook', 'Jo Jetty')
  await page.setViewportSize({ width: 375, height: 700 })
  for (const [tab, name] of [
    ['emails', 'Emails'],
    ['notes', 'Notes'],
  ] as const) {
    await page.context().clearCookies()
    await page.goto(`${application}?tab=${tab}`)
    await fillSignIn(page, email)
    await expect(page).toHaveURL(`${application}?tab=${tab}#timeline`)
    await expect(page.getByRole('tab', { name })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(
      page.getByRole('heading', { name: 'Timeline' }),
    ).toBeInViewport()
  }
})

test('two pages of different companies that load at once each show their own', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Meadow One')
  const inOne = await addPages(page, 'Meadow Cook', 'Mia Meadow')
  await createCompany(page, 'Meadow Two')
  const inTwo = await addPages(page, 'Meadow Pilot', 'Max Meadow')
  const other = await page.context().newPage()
  for (let time = 0; time < 5; time++) {
    await Promise.all([
      page.goto(inOne.application),
      other.goto(inTwo.application),
    ])
    await expect(
      page.getByRole('heading', { name: 'Mia Meadow' }),
    ).toBeVisible()
    await expect(switcher(page)).toContainText('Meadow One')
    await expect(yourJobs(page)).toContainText('Meadow Cook')
    await expect(
      other.getByRole('heading', { name: 'Max Meadow' }),
    ).toBeVisible()
    await expect(switcher(other)).toContainText('Meadow Two')
    await expect(yourJobs(other)).toContainText('Meadow Pilot')
  }
})

test('what someone may not see is not found, and nothing switches', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Orchard Two')
  const hidden = await addPages(page, 'Orchard Pilot', 'Olga Orchard')

  const member = await newVisitor(browser, new URL(page.url()).origin)
  await signUpWithCompany(member, 'Member', 'Orchard One')
  // Not on their team yet: the same answer as for what never was.
  const missing = `/dashboard/applications/${crypto.randomUUID()}`
  const answers = [
    await expectNotFound(member, hidden.application),
    await expectNotFound(member, missing),
    await expectNotFound(member, '/dashboard/applications/nothing'),
  ]
  expect(answers[1]).toEqual(answers[0])
  expect(answers[2]).toEqual(answers[0])
  expect(answers[0]!.status).toBe(404)
  await expectCurrent(member, 'Orchard One')

  // In the company, but not on the job.
  await queryDatabase(
    'open',
    `insert into member (organization_id, user_id, role)
     select organization.id, member.user_id, 'member'
     from organization, member join organization own
       on own.id = member.organization_id
     where organization.name = $1 and own.name = $2`,
    ['Orchard Two', 'Orchard One'],
  )
  await member.goto('/dashboard')
  for (const path of [
    hidden.application,
    hidden.candidate,
    hidden.job,
    `${hidden.job}/applicants`,
    hidden.template,
  ]) {
    expect((await expectNotFound(member, path)).status, path).toBe(404)
    await expectCurrent(member, 'Orchard One')
  }
})

test('with two companies, an address that the browser loads ahead of time gets its page when it is opened, not before', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Lagoon One')
  const inOne = await addPages(page, 'Lagoon Cook', 'Lena Lagoon')
  await createCompany(page, 'Lagoon Two')
  const inTwo = await addPages(page, 'Lagoon Pilot', 'Lars Lagoon')
  await switchTo(page, 'Lagoon One')
  const ahead = async (visitor: Page, path: string, purpose = 'prefetch') => {
    const response = await visitor.request.get(path, {
      headers: { 'Sec-Purpose': purpose },
      maxRedirects: 0,
    })
    return { status: response.status(), text: await response.text() }
  }

  const list = '/dashboard/candidates'
  const addresses: [string, string][] = [
    [inTwo.application, 'Lars Lagoon'],
    [inTwo.candidate, 'Lars Lagoon'],
    [inTwo.job, 'Lagoon Pilot'],
    [`${inTwo.job}/applicants`, 'Lagoon Pilot'],
    [inTwo.template, 'Settings'],
    [
      `${list}?organization=${await organizationId('Lagoon Two')}`,
      'Candidates',
    ],
  ]
  const expectNoPage = async (path: string) => {
    for (const purpose of ['prefetch', 'prefetch;prerender']) {
      expect(await ahead(page, path, purpose), path).toEqual({
        status: 503,
        text: '',
      })
    }
  }
  for (const [path, heading] of addresses) {
    await expectNoPage(path)
    await expectCurrent(page, 'Lagoon One')
    expect((await ahead(page, path)).status, path).toBe(503)
    await page.goto(path)
    await expect(
      page.getByRole('heading', { name: heading, exact: true }),
    ).toBeVisible()
    await expect(switcher(page)).toContainText('Lagoon Two')
    await switchTo(page, 'Lagoon One')
  }

  // The same for pages of the current company, and of none in particular: another
  // tab can switch before they are opened.
  for (const [path, heading] of [
    ['/dashboard', 'Home'],
    [list, 'Candidates'],
    ['/settings/careers', 'Settings'],
    [inOne.application, 'Lena Lagoon'],
    [inOne.template, 'Settings'],
  ] as const) {
    await expectNoPage(path)
    await page.goto(path)
    await expect(
      page.getByRole('heading', { name: heading, exact: true }),
    ).toBeVisible()
    await expect(switcher(page)).toContainText('Lagoon One')
  }

  // Nothing switches for an address that is no page, or no template of theirs.
  for (const path of [
    `${inTwo.job}/nothing`,
    `/settings/templates/${crypto.randomUUID()}`,
  ]) {
    expect((await expectNotFound(page, path)).status, path).toBe(404)
    await expectCurrent(page, 'Lagoon One')
  }

  const single = await newVisitor(browser, new URL(page.url()).origin)
  await signUpWithCompany(single, 'Single', 'Lagoon Three')
  const own = await addPages(single, 'Lagoon Diver', 'Dora Lagoon')
  const answer = await ahead(single, own.application)
  expect(answer.status).toBe(200)
  expect(answer.text).toContain('Dora Lagoon')
  expect((await ahead(single, inTwo.application)).status).toBe(404)
  const home = await ahead(single, '/dashboard')
  expect(home.status).toBe(200)
  expect(home.text).toContain('Lagoon Diver')

  // Signed out, the header makes no difference.
  await single.context().clearCookies()
  const signedOut = async (headers?: Record<string, string>) => {
    const response = await single.request.get('/dashboard', {
      headers,
      maxRedirects: 0,
    })
    return { status: response.status(), to: response.headers()['location'] }
  }
  const without = await signedOut()
  expect(without.to).toContain('/sign-in')
  expect(await signedOut({ 'Sec-Purpose': 'prefetch' })).toEqual(without)
})

test('a page that the browser loaded ahead shows the company that is current when it opens', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Owner', 'Glacier One')
  await createCompany(page, 'Glacier Two')
  // The policy of our pages refuses the rules below. The browser also loads ahead
  // by itself, such as from its address bar, which no test can make it do.
  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    storageState: await page.context().storageState(),
    bypassCSP: true,
  })
  const tab = await context.newPage()
  await tab.goto('/settings/careers')
  await expect(switcher(tab)).toContainText('Glacier Two')
  const loadedAhead = tab.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/dashboard' &&
      response.request().headers()['sec-purpose'] === 'prefetch',
  )
  await tab.evaluate(() => {
    const rules = document.createElement('script')
    rules.type = 'speculationrules'
    rules.textContent = JSON.stringify({
      prefetch: [{ urls: ['/dashboard'], eagerness: 'immediate' }],
    })
    document.head.append(rules)
  })
  await (await loadedAhead).finished()

  await page.goto('/dashboard')
  await switchTo(page, 'Glacier One')
  await tab.evaluate(() => location.assign('/dashboard'))
  await expectHome(tab, 'Glacier One')
  await context.close()
})

test('an email template that is not found keeps the menus', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Owner', 'Prairie Two')
  const theirs = await addPages(page, 'Prairie Pilot', 'Paul Prairie')
  const visitor = await newVisitor(browser, new URL(page.url()).origin)
  await signUpWithCompany(visitor, 'Visitor', 'Prairie One')
  for (const path of [
    `/settings/templates/${crypto.randomUUID()}`,
    '/settings/templates/nothing',
    theirs.template,
  ]) {
    const { status, text } = await expectNotFound(visitor, path)
    expect(status, path).toBe(404)
    expect(text, path).toContain(
      'It may have been removed, or you may no longer have access to it.',
    )
    await expect(visitor).toHaveTitle('Page not found · HirePug')
    await expect(visitor.getByRole('complementary')).toContainText(
      'Prairie One',
    )
    await expect(
      visitor.getByRole('navigation', { name: 'Settings' }),
    ).toBeVisible()
  }
  await visitor.setViewportSize({ width: 375, height: 800 })
  expect(
    await visitor.evaluate(() => document.documentElement.scrollWidth),
  ).toBe(375)
  await visitor
    .getByRole('main')
    .getByRole('link', { name: 'All templates' })
    .click()
  await expect(visitor).toHaveURL(/\/settings\/templates$/)
  await expect(visitor).toHaveTitle('Email templates · HirePug')
})

test('a new session starts in the company used last', async ({
  page,
  browser,
}) => {
  test.slow()
  const email = await signUpWithCompany(page, 'Owner', 'Quarry One')
  await createCompany(page, 'Quarry Two')
  const origin = new URL(page.url()).origin
  const phone = await newVisitor(browser, origin)
  await signIn(phone, email)
  await expectHome(phone, 'Quarry Two')

  await switchTo(phone, 'Quarry One')
  await switchTo(phone, 'Quarry Two')
  // The other browser stays where it is.
  await switchTo(page, 'Quarry One')
  await phone.goto('/settings/organization')
  await expect(phone.getByLabel('Company name')).toHaveValue('Quarry Two')
  await phone.reload()
  await expect(phone.getByLabel('Company name')).toHaveValue('Quarry Two')

  await switchTo(page, 'Quarry Two')
  await page.getByRole('button', { name: /account menu/ }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await fillSignIn(page, email)
  await expectHome(page, 'Quarry Two')
  await page.context().clearCookies()
  await page.goto('/settings/organization')
  await fillSignIn(page, email)
  await expect(page.getByLabel('Company name')).toHaveValue('Quarry Two')

  await queryDatabase('open', 'delete from organization where name = $1', [
    'Quarry Two',
  ])
  const later = await newVisitor(browser, origin)
  await signIn(later, email)
  await expect(later.getByRole('heading', { name: 'Home' })).toBeVisible()
  await expect(later.getByRole('complementary')).toContainText('Quarry One')
})

test('a link in another tab keeps what was typed, and nothing an open page asks for switches', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Willow One')
  const inOne = await addPages(page, 'Willow Cook', 'Wes Willow')
  await createCompany(page, 'Willow Two')
  const inTwo = await addPages(page, 'Willow Pilot', 'Wim Willow')
  await switchTo(page, 'Willow One')
  const intros = () =>
    queryDatabase<{ careers_intro: string }>(
      'open',
      `select careers_intro from organization
       where name in ('Willow One', 'Willow Two') order by name`,
      [],
    )

  await page.goto('/settings/careers')
  const intro = page.getByLabel('Intro text')
  await intro.fill('Written for one')
  await expect(page.getByText('You have unsaved changes.')).toBeVisible()
  const other = await page.context().newPage()
  await other.goto(inTwo.application)
  await expect(switcher(other)).toContainText('Willow Two')
  await button(page, 'Save changes').click()
  await expect(page.getByText(outdated)).toBeVisible()
  await expect(intro).toHaveValue('Written for one')
  expect(await intros()).toEqual([{ careers_intro: '' }, { careers_intro: '' }])
  await switchTo(other, 'Willow One')
  await button(page, 'Save changes').click()
  await expect(
    page.getByText('Saved. Your careers page is up to date.'),
  ).toBeVisible()
  expect(await intros()).toEqual([
    { careers_intro: 'Written for one' },
    { careers_intro: '' },
  ])

  // An open page that asks for something of the other company, while the mouse
  // rests on a link and with a change.
  let swapped: string[] = []
  const swap = async (path: string, by: string) => {
    const [mine, theirs] = [path, by].map((each) => each.split('/').at(-1)!)
    swapped = []
    await page.route('**/_serverFn/**', async (route) => {
      const request = route.request()
      const [url, body] = [request.url(), request.postData()].map((text) =>
        text?.replaceAll(mine!, theirs!),
      )
      if (url === request.url() && (body ?? null) === request.postData()) {
        return route.continue()
      }
      const response = await route.fetch({
        url,
        ...(body && { postData: body }),
      })
      await route.fulfill({ response })
      swapped.push(request.method())
    })
  }
  await page.goto('/dashboard/candidates', { waitUntil: 'networkidle' })
  await swap(inOne.candidate, inTwo.candidate)
  await page.getByRole('link', { name: 'Wes Willow' }).hover()
  await expect.poll(() => swapped).toContain('GET')
  await page.unrouteAll({ behavior: 'wait' })
  await expectCurrent(page, 'Willow One')

  await page.goto(inOne.application, { waitUntil: 'networkidle' })
  await swap(inOne.application, inTwo.application)
  await page.getByRole('tab', { name: 'Notes' }).click()
  await page.getByLabel('Add a note').fill('For someone else')
  await button(page, 'Add note').click()
  // The form says it too, but only until "Page not found" takes its place.
  await expect(
    page
      .locator('[data-sonner-toast]')
      .getByText('This application does not exist.'),
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'Page not found' }),
  ).toBeVisible()
  expect(swapped).toContain('POST')
  await page.unrouteAll({ behavior: 'wait' })
  await expectCurrent(page, 'Willow One')
  expect(
    await queryDatabase('open', 'select id from note where body like $1', [
      '%For someone else%',
    ]),
  ).toEqual([])
})

test('the daily email opens the candidates of its company', async ({
  page,
}) => {
  const email = await signUpWithCompany(page, 'Owner', 'Bramble One')
  await addPages(page, 'Bramble Cook', 'Bo Bramble')
  await createCompany(page, 'Bramble Two')
  await addPages(page, 'Bramble Pilot', 'Bea Bramble')
  await switchTo(page, 'Bramble One')
  const list = '/dashboard/candidates'
  const link = `${list}?organization=${await organizationId('Bramble Two')}`

  const expectList = async (company: string, name: string) => {
    await expect(page.getByRole('row', { name })).toBeVisible()
    await expect(switcher(page)).toContainText(company)
    expect(new URL(page.url()).search).toBe('')
  }
  await page.goto(link)
  await expectList('Bramble Two', 'Bea Bramble')
  // Nothing switches again later.
  await switchTo(page, 'Bramble One')
  await page.goBack()
  await expectList('Bramble One', 'Bo Bramble')
  await page.reload()
  await expectList('Bramble One', 'Bo Bramble')

  await page.context().clearCookies()
  await page.goto(link)
  await fillSignIn(page, email)
  await expectList('Bramble Two', 'Bea Bramble')

  await switchTo(page, 'Bramble One')
  for (const id of [crypto.randomUUID(), 'nothing', '']) {
    await page.goto(`${list}?organization=${id}`)
    await expectList('Bramble One', 'Bo Bramble')
  }
})
