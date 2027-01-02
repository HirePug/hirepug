import AxeBuilder from '@axe-core/playwright'
import type { Browser, Page } from '@playwright/test'
import { formatDay } from '../src/lib/two-factor-policy.ts'
import { totp } from '../test/totp.ts'
import {
  addCandidate,
  addTeammate,
  comeBack,
  createCompany,
  createDraft,
  expect,
  password,
  personId,
  queryDatabase,
  signIn,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const day = 86_400_000
const inAWeek = () => formatDay(new Date(Date.now() + 7 * day), 'UTC')
const setupTitle = 'Set up two-factor sign-in'

// The dates on the screen are those of the viewer.
test.use({ timezoneId: 'UTC' })

/** So that a test can run many times at once. */
const unique = (company: string) =>
  `${company} ${crypto.randomUUID().slice(0, 8)}`

const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const heading = (page: Page, name: string) =>
  page.getByRole('heading', { name, level: 1 })
const section = (page: Page) =>
  page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Two-factor sign-in' }),
  })
const bar = (page: Page) =>
  page.getByRole('status').filter({ hasText: 'Set it up by' })
const setItUp = (page: Page) => page.getByRole('link', { name: 'Set it up' })
const question = (page: Page) => page.getByRole('alertdialog')

/** As if the person had it, without an app. */
const setTwoFactor = (userId: string, enabled: boolean) =>
  queryDatabase(
    'open',
    'update "user" set two_factor_enabled = $2::boolean where id = $1',
    [userId, String(enabled)],
  )

/** As if everyone had joined long ago, and it was required since then. */
const requireSince = (company: string, daysAgo: number) =>
  queryDatabase(
    'open',
    `with company as (
       update organization
       set two_factor_required_since = now() - make_interval(hours => 24 * $2::int)
       where name = $1 returning id
     )
     update member set created_at = now() - interval '90 days'
     where organization_id in (table company)`,
    [company, String(daysAgo)],
  )

/** The emails about it to who is signed in. */
const emailsTo = async (page: Page) =>
  queryDatabase<{ subject: string; body: string }>(
    'open',
    `select data->>'subject' as subject, data->>'text' as body
     from pgboss.job
     where name = 'email' and data->>'subject' like '%requires two-factor sign-in'
       and data->>'to' = (select email from "user" where id = $1)`,
    [await personId(page)],
  )

/** An owner who has it, and a teammate who has not. */
async function team(
  page: Page,
  browser: Browser,
  company: string,
  mateName = 'Mia Mate',
) {
  await signUpWithCompany(page, 'Olga Owner', company)
  await setTwoFactor(await personId(page), true)
  const mate = await addTeammate(page, browser, mateName, 'UTC')
  return mate
}

async function requireIt(page: Page) {
  await page.goto('/settings/organization')
  await button(page, 'Require two-factor sign-in').click()
  await question(page)
    .getByRole('button', { name: 'Require two-factor sign-in' })
    .click()
  await expect(question(page)).toHaveCount(0)
}

/** On the open page, up to the backup codes. */
async function setUp(page: Page) {
  await button(page, 'Turn on').click()
  await page.getByLabel('Your password').fill(password)
  await button(page, 'Continue').click()
  const key = (await section(page).locator('code').innerText()).replaceAll(
    ' ',
    '',
  )
  await page.getByLabel('6-digit code').fill(totp(key))
  await button(page, 'Turn on').click()
  await expect(
    page.getByRole('list', { name: 'Backup codes' }).getByRole('listitem'),
  ).toHaveCount(10)
}

async function signOut(page: Page) {
  await button(page, 'Sign out').click()
  await expect(heading(page, 'Sign in')).toBeVisible()
}

async function expectNoProblems(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .options({ rules: { 'label-content-name-mismatch': { enabled: true } } })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(violations.map(({ id, help }) => `${id}: ${help}`)).toEqual([])
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0)
}

test('an owner requires it and stops again, and each change counts once', async ({
  page,
  browser,
}) => {
  test.slow()
  const company = unique('Required Once')
  await signUpWithCompany(page, 'Olga Owner', company)
  const owner = await personId(page)
  const mate = await addTeammate(page, browser, 'Mia Mate', 'UTC')
  await page.goto('/settings/organization')

  // Not without it themselves.
  const require = button(page, 'Require two-factor sign-in')
  await expect(section(page)).toContainText(
    `If you require it, everyone in ${company} has 7 days to set it up`,
  )
  await expect(section(page)).toContainText(
    'Turn on your own two-factor sign-in first.',
  )
  await expect(require).toBeDisabled()
  await section(page).getByRole('link', { name: 'My profile' }).click()
  await expect(heading(page, 'My profile')).toBeVisible()
  await setTwoFactor(owner, true)
  await page.goto('/settings/organization', { waitUntil: 'networkidle' })
  const old = await page.context().newPage()
  await old.goto('/settings/organization', { waitUntil: 'networkidle' })

  // Refused by the server too, in the dialog, and nothing changes.
  const confirm = question(page).getByRole('button', {
    name: 'Require two-factor sign-in',
  })
  await require.click()
  await expect(question(page)).toContainText(
    'People without it get an email now, and have 7 days to set it up.',
  )
  await setTwoFactor(owner, false)
  await confirm.click()
  await expect(question(page).getByRole('alert')).toHaveText(
    'Turn on your own two-factor sign-in first.',
  )
  await setTwoFactor(owner, true)
  const setRole = (role: string) =>
    queryDatabase('open', 'update member set role = $2 where user_id = $1', [
      owner,
      role,
    ])
  await setRole('member')
  await confirm.click()
  await expect(question(page).getByRole('alert')).toHaveText(
    'Only owners and admins can do this.',
  )
  await setRole('admin')
  expect(await emailsTo(mate)).toEqual([])
  await confirm.click()
  await expect(question(page)).toHaveCount(0)
  await expect(section(page)).toContainText(
    `Everyone in ${company} needs two-factor sign-in. Required since ${formatDay(new Date(), 'UTC', true)}.`,
  )
  await expect(button(page, 'Stop requiring it')).toBeFocused()
  const emails = await emailsTo(mate)
  expect(emails).toMatchObject([
    { subject: `${company} requires two-factor sign-in` },
  ])
  expect(emails[0]!.body).toContain(`Set it up by ${inAWeek()} `)
  expect(await emailsTo(page)).toEqual([])

  // From a page that does not know it yet.
  await requireSince(company, 3)
  await button(old, 'Require two-factor sign-in').click()
  await question(old)
    .getByRole('button', { name: 'Require two-factor sign-in' })
    .click()
  await expect(section(old)).toContainText(
    `Required since ${formatDay(new Date(Date.now() - 3 * day), 'UTC', true)}.`,
  )
  expect(await emailsTo(mate)).toHaveLength(1)

  await button(page, 'Stop requiring it').click()
  await expect(question(page)).toContainText(
    `Everyone can open ${company} without two-factor sign-in again. What people have turned on stays on.`,
  )
  await question(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(button(page, 'Stop requiring it')).toBeFocused()
  await button(page, 'Stop requiring it').click()
  await question(page)
    .getByRole('button', { name: 'Stop requiring it' })
    .click()
  await expect(require).toBeFocused()
  expect(await emailsTo(mate)).toHaveLength(1)

  await setRole('owner')
  await page.goto('/settings/audit')
  await button(page, 'Sign-ins').click()
  await expect(
    page.getByText('Stopped requiring two-factor sign-in', { exact: true }),
  ).toHaveCount(1)
  await expect(
    page.getByText('Required two-factor sign-in', { exact: true }),
  ).toHaveCount(1)
  await mate.context().close()
})

test('a save that fails after its page was left says so', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', unique('Left Policy'))
  await setTwoFactor(await personId(page), true)
  await page.getByRole('link', { name: 'Settings' }).click()
  const held = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'GET') return route.fallback()
    await held.promise
    await route.abort()
  })
  await button(page, 'Require two-factor sign-in').click()
  const confirm = question(page).getByRole('button', {
    name: 'Require two-factor sign-in',
  })
  await confirm.click()
  await expect(confirm).toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Escape')
  await expect(question(page)).toBeVisible()
  await page.goBack()
  await expect(heading(page, 'Home')).toBeVisible()
  held.resolve()
  await expect(
    page.getByText(/^Two-factor sign-in was not changed\./),
  ).toBeVisible()
  await expect(heading(page, 'Home')).toBeVisible()
})

test('a member has 7 days, with a bar until it is set up', async ({
  page,
  browser,
}) => {
  test.slow()
  const company = unique('Seven Days')
  const mate = await team(page, browser, company)
  await requireIt(page)
  await expect(bar(page)).toHaveCount(0)

  await mate.goto('/dashboard/jobs')
  await expect(heading(mate, 'Jobs')).toBeVisible()
  await expect(bar(mate)).toContainText(
    `${company} requires two-factor sign-in. Set it up by ${inAWeek()}, or you cannot open ${company} after that.`,
  )
  await setItUp(mate).click()
  await expect(heading(mate, 'My profile')).toBeVisible()
  await expect(section(mate)).toContainText(`${company} requires it.`)
  await setUp(mate)
  await expect(bar(mate)).toHaveCount(0)
  await button(mate, 'Done').click()

  await button(mate, 'Turn off').click()
  await expect(section(mate)).toContainText(
    `${company} requires two-factor sign-in, so you will not be able to open it after ${inAWeek()}.`,
  )
  await mate.getByLabel('Your password').fill(password)
  await button(mate, 'Turn off').click()
  await expect(section(mate)).toContainText('Two-factor sign-in is off.')
  await expect(bar(mate)).toBeVisible()

  // Someone who joins now has 7 days too.
  const late = await addTeammate(page, browser, 'Lou Late', 'UTC')
  await expect(bar(late)).toContainText(`by ${inAWeek()},`)
  expect(await emailsTo(late)).toHaveLength(1)

  // An admin without it who stops it loses the bar at once.
  await queryDatabase(
    'open',
    `update member set role = 'admin' where user_id = $1`,
    [await personId(mate)],
  )
  await mate.goto('/settings/organization')
  await expect(bar(mate)).toBeVisible()
  await button(mate, 'Stop requiring it').click()
  await question(mate)
    .getByRole('button', { name: 'Stop requiring it' })
    .click()
  // The dialog hides the bar from `getByRole` while it is open.
  await expect(question(mate)).toHaveCount(0)
  await expect(bar(mate)).toHaveCount(0)
  await mate.context().close()
  await late.context().close()
})

test('after 7 days nothing of the organization opens before it is set up', async ({
  page,
  browser,
}) => {
  test.slow()
  const company = unique('Closed Company')
  const mate = await team(page, browser, company, 'Max Mate')
  const mateId = await personId(mate)
  await queryDatabase(
    'open',
    `update member set role = 'admin' where user_id = $1`,
    [mateId],
  )
  const title = unique('Secret Baker')
  await createDraft(page, title, 'Work')
  const jobId = new URL(page.url()).pathname.split('/')[3]!
  await addCandidate(page, 'Cara Hidden', true)
  const resume = await queryDatabase<{ id: string }>(
    'open',
    `select resume_file_id as id from application where job_id = $1`,
    [jobId],
  )
  const [{ slug }] = (await queryDatabase<{ slug: string }>(
    'open',
    'select slug from organization where name = $1',
    [company],
  )) as [{ slug: string }]

  const asked = new Set<string>()
  mate.on('request', (request) => {
    if (request.url().includes('/_serverFn/') && request.method() === 'GET')
      asked.add(request.url())
  })
  await mate.goto('/dashboard')
  for (const name of ['Jobs', 'Candidates', 'Events', 'Reports', 'Settings']) {
    await mate
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name, exact: true })
      .click()
    await mate.waitForLoadState('networkidle')
  }
  const files = [
    `/api/files/${resume[0]!.id}?inline`,
    `/api/export/candidates?person=${mateId}`,
    `/api/export/applications?person=${mateId}`,
    `/jobs/${slug}/${jobId}`,
  ]
  const statuses = async () => {
    const all: number[] = []
    for (const path of files)
      all.push(
        (
          await mate.request.get(path, {
            headers: { 'sec-fetch-site': 'same-origin' },
          })
        ).status(),
      )
    return all
  }
  expect(await statuses()).toEqual([200, 200, 200, 200])

  // The open page keeps what is typed, and says why nothing is saved.
  await mate.goto('/settings/careers', { waitUntil: 'networkidle' })
  const intro = mate.getByLabel('Intro text')
  await intro.fill('Typed before')
  await requireSince(company, 7)
  await button(mate, 'Save changes').click()
  const refused = `${company} requires two-factor sign-in. Reload this page to set it up. Nothing was changed.`
  await expect(mate.getByText(refused)).toBeVisible()
  await expect(intro).toHaveValue('Typed before')

  // Nor does any request that is made by hand.
  expect(await statuses()).toEqual([404, 403, 403, 404])
  const answers = await mate.evaluate(
    (urls) =>
      Promise.all(
        urls.map(async (url) => {
          const response = await fetch(url, {
            headers: { 'x-tsr-serverFn': 'true' },
          })
          return { status: response.status, text: await response.text() }
        }),
      ),
    [...asked],
  )
  expect(answers.length).toBeGreaterThan(8)
  for (const { status, text } of answers) {
    expect(text).not.toMatch(/Secret Baker|Cara|Olga/)
    // Who is signed in, and their own two-factor sign-in.
    if (status !== 403) expect(text).toMatch(/twoFactorDue|hasPassword/)
  }

  // The next page is the one that sets it up.
  mate.once('dialog', (dialog) => dialog.accept())
  await mate.getByRole('link', { name: 'Jobs', exact: true }).click()
  await expect(heading(mate, setupTitle)).toBeVisible()
  await expect(mate.getByRole('navigation')).toHaveCount(0)
  await expect(
    mate.getByText(`${company} requires it. Set it up to open ${company}.`),
  ).toBeVisible()
  expect(await mate.content()).not.toMatch(/Secret Baker/)

  // Also after signing in, and for the profile.
  const email = await queryDatabase<{ email: string }>(
    'open',
    'select email from "user" where id = $1',
    [mateId],
  )
  await signOut(mate)
  await signIn(mate, email[0]!.email)
  await expect(heading(mate, setupTitle)).toBeVisible()
  await mate.goto('/dashboard/profile')
  await expect(heading(mate, setupTitle)).toBeVisible()
  await mate.goto(`/dashboard/jobs/${jobId}/stages`)
  await expect(heading(mate, setupTitle)).toBeVisible()
  await mate.reload()
  await setUp(mate)
  await expect(heading(mate, setupTitle)).toBeVisible()
  await button(mate, 'Done').click()
  await expect(heading(mate, title)).toBeVisible()
  await expect(mate).toHaveURL(`/dashboard/jobs/${jobId}/stages`)
  await expect(bar(mate)).toHaveCount(0)
  expect(await statuses()).toEqual([200, 200, 200, 200])

  // Off again: closed from the next page on.
  await mate.goto('/dashboard/profile', { waitUntil: 'networkidle' })
  await button(mate, 'Turn off').click()
  await expect(section(mate)).toContainText(
    `${company} requires two-factor sign-in, so you will not be able to open it until you set it up again.`,
  )
  await mate.getByLabel('Your password').fill(password)
  await button(mate, 'Turn off').click()
  await expect(section(mate)).toContainText('Two-factor sign-in is off.')
  await mate.getByRole('link', { name: 'Reports' }).click()
  await expect(heading(mate, setupTitle)).toBeVisible()
  // Set up in another tab.
  await setTwoFactor(mateId, true)
  await mate.reload()
  await expect(heading(mate, 'Reports')).toBeVisible()
  await mate.context().close()
})

test('a blocked member works elsewhere, and gets in once it is stopped', async ({
  page,
  browser,
}) => {
  test.slow()
  const company = unique('Strict Company')
  const own = unique('Free Company')
  const mate = await team(page, browser, company)
  await createCompany(mate, own)
  const switcher = mate.getByRole('button', { name: /Switch organization/ })
  const switchTo = async (name: string) => {
    await switcher.click()
    await mate.getByRole('menuitem', { name }).click()
  }
  await requireSince(company, 7)
  await switchTo(company)
  await expect(heading(mate, setupTitle)).toBeVisible()
  await expect(switcher).toContainText(company)
  await switchTo(own)
  await expect(heading(mate, 'Home')).toBeVisible()
  await expect(bar(mate)).toHaveCount(0)
  await createDraft(mate, 'Own Job', 'Work')
  await mate.goto('/dashboard/profile')
  await expect(section(mate)).toContainText(`${company} requires it.`)
  await switchTo(company)
  await expect(heading(mate, setupTitle)).toBeVisible()

  await page.goto('/settings/organization')
  await button(page, 'Stop requiring it').click()
  await question(page)
    .getByRole('button', { name: 'Stop requiring it' })
    .click()
  await expect(question(page)).toHaveCount(0)
  await mate.reload()
  await expect(heading(mate, 'Home')).toBeVisible()
  await expect(switcher).toContainText(company)
  await requireIt(page)
  await mate.reload()
  await expect(bar(mate)).toContainText(`by ${inAWeek()},`)
  await mate.context().close()
})

test('the section, the bar and the screen fit a phone and the keyboard', async ({
  page,
  browser,
}) => {
  test.slow()
  const company = `Donaudampfschifffahrtsgesell${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`
  expect(company).toHaveLength(40)
  const mate = await team(page, browser, company)
  for (const view of [page, mate]) {
    await view.emulateMedia({ reducedMotion: 'reduce' })
    await view.setViewportSize({ width: 375, height: 720 })
  }
  await page.goto('/settings/organization', { waitUntil: 'networkidle' })
  await expectNoProblems(page)
  await button(page, 'Require two-factor sign-in').focus()
  await page.keyboard.press('Enter')
  await expect(question(page)).toBeVisible()
  await expectNoProblems(page)
  await page.keyboard.press('Escape')
  await expect(button(page, 'Require two-factor sign-in')).toBeFocused()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(button(page, 'Stop requiring it')).toBeFocused()
  await expectNoProblems(page)
  await page.keyboard.press('Enter')
  await expect(question(page)).toBeVisible()
  await expectNoProblems(page)

  await mate.goto('/dashboard/profile', { waitUntil: 'networkidle' })
  await expect(bar(mate)).toBeVisible()
  await expectNoProblems(mate)
  await setItUp(mate).focus()
  await mate.keyboard.press('Enter')
  await expect(mate).toHaveURL('/dashboard/profile#two-factor')

  await requireSince(company, 7)
  await createCompany(mate, unique('Second'))
  await mate.getByRole('button', { name: /Switch organization/ }).click()
  await mate.getByRole('menuitem', { name: company }).click()
  await expect(heading(mate, setupTitle)).toBeVisible()
  await expectNoProblems(mate)

  // Turned on in another tab, so this one has no backup codes to show.
  const mateId = await personId(mate)
  const open = button(mate, `Open ${company}`)
  await setTwoFactor(mateId, true)
  await expect(async () => {
    await comeBack(mate)
    await expect(open).toBeVisible({ timeout: 1000 })
  }).toPass()
  await expectNoProblems(mate)
  const card = (await section(mate).boundingBox())!
  const box = (await open.boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width + 1)
  await open.focus()
  await mate.keyboard.press('Enter')
  await expect(heading(mate, 'Home')).toBeVisible()
  await setTwoFactor(mateId, false)
  await mate.goto('/dashboard')
  await expect(heading(mate, setupTitle)).toBeVisible()

  await button(mate, 'Turn on').focus()
  await mate.keyboard.press('Enter')
  await mate.keyboard.type(password)
  await mate.keyboard.press('Enter')
  await expect(section(mate).getByText(/^Scan this QR code/)).toBeFocused()
  await expectNoProblems(mate)
  const key = await section(mate).locator('code').innerText()
  await mate.getByLabel('6-digit code').focus()
  await mate.keyboard.type(totp(key.replaceAll(' ', '')))
  await mate.keyboard.press('Enter')
  await expect(
    section(mate).getByText(/^Two-factor sign-in is on/),
  ).toBeFocused()
  await expectNoProblems(mate)
  await button(mate, 'Done').focus()
  await mate.keyboard.press('Enter')
  await expect(heading(mate, 'Home')).toBeVisible()
  await mate.context().close()
})
