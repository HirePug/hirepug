import { randomUUID } from 'node:crypto'
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import {
  addCandidate,
  createDraft,
  departmentField,
  expect,
  invite,
  locationField,
  newVisitor,
  openStage,
  openNewFilter,
  openTab,
  queryDatabase,
  shareDialog,
  signIn,
  signUpWithCompany,
  test,
} from './fixtures.ts'

// WCAG 2.1 A and AA, as far as axe can check them automatically. Keyboard use
// and focus are covered by the other tests, which use roles and labels.
const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']

/** The page's violations, one line each. */
async function problems(page: Page, label: string) {
  const { violations } = await new AxeBuilder({ page })
    // Off by default, as axe calls it experimental.
    .options({ rules: { 'label-content-name-mismatch': { enabled: true } } })
    .withTags(tags)
    .analyze()
  return violations.map(
    (v) =>
      `${label}: ${v.id} (${v.impact}) ${v.help}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  )
}

const addAuditEntry = (company: string) =>
  queryDatabase(
    'open',
    `insert into audit_log (organization_id, type, data)
     select id, 'sign_in_failed', jsonb_build_object('member', 'Someone')
     from organization where name = $1`,
    [company],
  )

test('the main pages have no accessibility problems axe can find', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000)
  const found: string[] = []

  const visitor = await newVisitor(browser, baseURL)
  // No colours halfway through a fade: buttons fade in once React is ready.
  for (const tab of [page, visitor]) {
    await tab.emulateMedia({ reducedMotion: 'reduce' })
  }
  await visitor.goto('/sign-in')
  await expect(visitor.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await expect(visitor.getByRole('button', { name: 'Sign in' })).toBeEnabled()
  found.push(...(await problems(visitor, 'sign in')))

  const email = await signUpWithCompany(page, 'Owner', 'Accessible Co')
  found.push(...(await problems(page, 'home')))

  await createDraft(page, 'Gardener', 'Join us')
  await page.getByRole('button', { name: 'Publish' }).click()
  await expect(shareDialog(page)).toBeVisible()
  found.push(...(await problems(page, 'share dialog')))
  await page.keyboard.press('Escape')
  const jobUrl = (await page
    .getByRole('link', { name: 'View job post' })
    .getAttribute('href'))!
  const jobPage = page.url()
  found.push(...(await problems(page, 'job details')))
  await departmentField(page).fill('Garden')
  const add = page.getByRole('option', { name: 'Add "Garden"' })
  await expect(add).toBeVisible()
  found.push(...(await problems(page, 'the department menu')))
  await add.click()
  await expect(departmentField(page)).toHaveValue('Garden')
  found.push(...(await problems(page, 'a new department')))
  await locationField(page).fill('Greenhouse')
  const addLocation = page.getByRole('option', { name: 'Add "Greenhouse"' })
  await expect(addLocation).toBeVisible()
  found.push(...(await problems(page, 'the location menu')))
  await addLocation.click()
  await expect(locationField(page)).toHaveValue('Greenhouse')
  await page.getByRole('button', { name: 'Discard' }).click()
  await page.getByRole('link', { name: 'Applicants', exact: true }).click()
  await expect(page.getByText('The board is empty')).toBeVisible()
  found.push(...(await problems(page, 'an empty board')))
  await addCandidate(page, 'Ada Lovelace', true)
  await expect(
    page.getByRole('link', { name: 'Download cv.pdf' }),
  ).toBeVisible()
  found.push(...(await problems(page, 'application')))
  await page.getByRole('button', { name: 'Tags of Ada Lovelace' }).click()
  await page.getByRole('combobox', { name: 'Search or add a tag' }).fill('Math')
  await page.getByRole('option', { name: 'Add "Math"' }).click()
  await expect(
    page.getByRole('option', { name: 'Math', selected: true }),
  ).toBeVisible()
  found.push(...(await problems(page, 'the tags of a person')))
  await page.keyboard.press('Escape')
  for (const tab of ['Notes', 'Emails'] as const) {
    await openTab(page, tab)
    found.push(...(await problems(page, `application, ${tab}`)))
  }
  await page.getByRole('button', { name: 'Send email' }).click()
  const message = page.getByRole('textbox', { name: 'Message' })
  await message.pressSequentially('[')
  await expect(page.getByRole('listbox')).toBeVisible()
  found.push(...(await problems(page, 'placeholders in an email')))
  await page.keyboard.press('Escape')
  await message.fill('')
  const applicationId = page.url().split('/').at(-1)!
  await queryDatabase(
    'open',
    `insert into email_message
       (organization_id, application_id, direction, to_candidate, "to", status,
        from_name, from_address, subject, body)
     select organization_id, id, direction, direction = 'out', '', t.status,
       'Ada', address, 'Hello', $2
     from application, (values
       ('out', 'failed', null),
       ('in', 'sent', 'ada@example.com'),
       ('in', 'sent', 'other@example.com')
     ) as t (direction, status, address)
     where id = $1`,
    [applicationId, `${'Line\n'.repeat(30)}\nOn 3 Apr 2026 Olga wrote:\n> Hi`],
  )
  await page.reload()
  found.push(...(await problems(page, 'application with a new email')))
  await openTab(page, 'Emails')
  await page.getByRole('button', { name: 'Show quoted text' }).first().click()
  await expect(page.getByText("Not the candidate's address.")).toHaveCount(2)
  found.push(...(await problems(page, 'a conversation')))
  await page.getByRole('link', { name: /see all applications/ }).click()
  await expect(
    page.getByRole('button', { name: 'Copy email address' }),
  ).toBeVisible()
  await page.getByRole('group').filter({ hasText: '3 emails' }).click()
  await expect(page.getByRole('link', { name: 'Answer' })).toBeVisible()
  found.push(...(await problems(page, 'candidate')))
  const pooled = page.getByRole('button', { name: 'In talent pool' })
  await page.getByRole('button', { name: 'Add to talent pool' }).click()
  await expect(pooled).toBeFocused()
  await pooled.click()
  const remove = page.getByRole('button', { name: 'Remove from talent pool' })
  await expect(remove).toBeVisible()
  found.push(...(await problems(page, 'the menu of the talent pool')))
  await remove.click()
  await expect(page.getByRole('alertdialog')).toBeVisible()
  found.push(...(await problems(page, 'leaving the talent pool')))
  await page.keyboard.press('Escape')
  await page.goto('/dashboard/candidates')
  await openNewFilter(page, 'Tags')
  await page.getByRole('menuitemcheckbox', { name: 'Math' }).click()
  await expect(page.getByText('1 candidate matches')).toBeVisible()
  found.push(...(await problems(page, 'the choices of a filter')))
  await page.keyboard.press('Escape')
  await openNewFilter(page, 'Applied date')
  await expect(page.getByLabel('From')).toBeFocused()
  found.push(...(await problems(page, 'the days of a filter')))
  await page.goto('/dashboard/candidates?view=pool')
  await expect(page.getByText('1 person in the talent pool')).toBeVisible()
  found.push(...(await problems(page, 'the talent pool')))
  await expect(async () => {
    await page.getByRole('button', { name: 'Add person' }).click()
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 1000 })
  }).toPass()
  found.push(...(await problems(page, 'adding to the talent pool')))
  await page.keyboard.press('Escape')
  await page.goto('/dashboard/feed')
  await expect(page.getByText('No notifications yet')).toBeVisible()
  found.push(...(await problems(page, 'no notifications')))
  await queryDatabase(
    'open',
    `insert into notification
       (organization_id, user_id, application_id, type, read_at)
     select a.organization_id, member.user_id, a.id, 'application', t.read_at
     from application a join member using (organization_id),
       (values (null), (now())) as t (read_at)
     where a.id = $1`,
    [applicationId],
  )

  // One that waits.
  const tellAgain = () =>
    queryDatabase(
      'open',
      `insert into notification
         (organization_id, user_id, application_id, type)
       select a.organization_id, member.user_id, a.id, 'application'
       from application a join member using (organization_id) where a.id = $1`,
      [applicationId],
    )
  const comeBack = () =>
    page.evaluate(() =>
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
    )
  await comeBack()
  await page.getByRole('button', { name: 'Show 1 new' }).click()
  await expect(page.getByRole('button', { name: /new$/ })).toHaveCount(0)
  await tellAgain()
  await comeBack()
  await expect(page.getByRole('button', { name: 'Show 1 new' })).toBeVisible()
  found.push(...(await problems(page, 'a new notification waits')))

  await invite(page, 'someone.with.a.long.name@subsidiary.example.com')
  await addAuditEntry('Accessible Co')
  // For the buttons on the profile.
  const elsewhere = await newVisitor(browser, baseURL)
  await signIn(elsewhere, email)
  await expect(elsewhere.getByRole('heading', { name: 'Home' })).toBeVisible()
  const pages = [
    ['/dashboard/jobs', 'Jobs'],
    [
      `${new URL(jobPage).pathname.replace(/\/[a-z]+$/, '')}/applicants`,
      'Gardener',
    ],
    ['/dashboard/candidates', 'Candidates'],
    ['/dashboard/events', 'Events'],
    ['/dashboard/events?when=past&who=all', 'Events'],
    ['/dashboard/reports', 'Reports'],
    ['/dashboard/profile', 'My profile'],
    ['/dashboard/feed', 'Notifications'],
    ['/dashboard/notifications', 'Notification settings'],
    ['/settings/organization', 'Settings'],
    ['/settings/careers', 'Settings'],
    ['/settings/team', 'Settings'],
    ['/settings/stages', 'Settings'],
    ['/settings/scorecards', 'Settings'],
    ['/settings/event-templates', 'Settings'],
    ['/settings/templates', 'Settings'],
    ['/settings/departments', 'Settings'],
    ['/settings/locations', 'Settings'],
    ['/settings/rejection-reasons', 'Settings'],
    ['/settings/sources', 'Settings'],
    ['/settings/privacy', 'Settings'],
    ['/settings/webhooks', 'Settings'],
    ['/settings/audit', 'Settings'],
  ] as const
  for (const [path, heading] of pages) {
    await page.goto(path)
    await expect(
      page.getByRole('heading', { name: heading, level: 1 }),
    ).toBeVisible()
    found.push(...(await problems(page, path)))
  }
  await queryDatabase(
    'open',
    `insert into email_message
       (organization_id, candidate_id, direction, "to", subject, body,
        from_name, from_address)
     select organization_id, candidate_id, 'in', '', 'Hello', 'Hi', 'Ada',
       'ada@example.com'
     from application where id = $1`,
    [applicationId],
  )
  await page.goto('/dashboard/candidates/needs-review')
  await page.getByRole('button', { name: 'Attach' }).click()
  await expect(page.getByRole('radio')).toBeChecked()
  found.push(...(await problems(page, 'attaching an email')))
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  found.push(...(await problems(page, 'emails to review')))

  await page.goto(new URL(jobPage).pathname.replace(/[a-z]+$/, 'stages'))
  const stages = page.getByRole('heading', { name: 'Pipeline stages' })
  await expect(stages).toBeVisible()
  found.push(...(await problems(page, 'stages')))
  await page.getByRole('link', { name: 'Applicants', exact: true }).click()
  await page.getByRole('link', { name: 'Edit Interview' }).click()
  await expect(
    page.getByRole('button', { name: 'Rename Interview' }),
  ).toBeFocused()
  found.push(...(await problems(page, 'a highlighted stage')))
  await page.getByRole('button', { name: 'Scorecard of Applied' }).click()
  await page.getByLabel('Start from').selectOption('Skills interview')
  found.push(...(await problems(page, 'the scorecard of a stage')))
  await page.getByRole('button', { name: 'Save scorecard' }).click()
  await expect(page.getByText('Scorecard of Applied saved.')).toBeVisible()
  await page.getByRole('button', { name: 'Event template of Applied' }).click()
  await page
    .getByLabel('Event template', { exact: true })
    .selectOption('Phone screen')
  found.push(...(await problems(page, 'the event template of a stage')))
  await page.getByRole('button', { name: 'Save event template' }).click()
  await expect(page.getByText('Event template of Applied saved.')).toBeVisible()

  await page.goto('/settings/event-templates')
  await page
    .getByRole('button', { name: 'Edit details of Phone screen' })
    .click()
  await page.getByLabel('Length in minutes').fill('4')
  await page.keyboard.press('Enter')
  await expect(page.getByText('Enter at least 5 minutes.')).toBeVisible()
  found.push(...(await problems(page, 'the details of an event template')))

  await page.goto('/settings/locations')
  await page.getByRole('button', { name: 'Edit address of Greenhouse' }).click()
  await expect(page.getByLabel('Street and number')).toBeFocused()
  await page.getByLabel('Postal code').fill('1'.repeat(21))
  await page.keyboard.press('Enter')
  await expect(page.getByText('Use at most 20 characters.')).toBeVisible()
  found.push(...(await problems(page, 'the address of a location')))

  await page.goto('/settings/templates')
  await page.getByRole('link', { name: 'Edit Rejection' }).click()
  await page.getByRole('textbox', { name: 'Message' }).pressSequentially('[')
  await expect(page.getByRole('listbox')).toBeVisible()
  found.push(...(await problems(page, 'placeholders in a template')))

  await page.setViewportSize({ width: 375, height: 667 })
  await page.goto('/settings/organization')
  await page
    .getByRole('button', { name: 'Organization, settings menu' })
    .click()
  await expect(page.getByRole('menu')).toBeVisible()
  found.push(...(await problems(page, 'the settings menu on a phone')))

  for (const [path, width] of [
    ['/dashboard/feed', 375],
    ['/settings/team', 375],
    ['/settings/audit', 375],
    ['/settings/audit', 768],
  ] as const) {
    await page.setViewportSize({ width, height: 667 })
    await page.goto(path)
    await expect(
      path === '/dashboard/feed'
        ? page.getByRole('button', { name: 'Mark all as read' })
        : path === '/settings/team'
          ? page.getByRole('table', { name: 'Pending invitations' })
          : page.getByRole('region', { name: 'Audit log' }),
    ).toBeVisible()
    found.push(...(await problems(page, `${path} at ${width}`)))
  }

  // Late: it reads the notification that the page above is about.
  await page.goto(`/dashboard/applications/${applicationId}`)
  await expect(page.getByRole('group', { name: 'Stages' })).toBeVisible()
  found.push(...(await problems(page, 'the stages of an application')))
  await openStage(page, 'Applied')
  await page.getByRole('radio', { name: '4 stars' }).first().check()
  await page
    .getByRole('button', { name: /^Add note about/ })
    .first()
    .click()
  await page
    .getByLabel('Scorecard', { exact: true })
    .selectOption('Values interview')
  await expect(page.getByText('Not on this scorecard')).toBeVisible()
  found.push(...(await problems(page, 'a review with stars')))
  await page.getByRole('radio', { name: 'Yes', exact: true }).check()
  await page.getByRole('button', { name: 'Submit review' }).click()
  await expect(
    page.getByText('Set this scorecard as the default for this stage?'),
  ).toBeVisible()
  // In the summary and in the review.
  await expect(page.getByText('4 of 5')).toHaveCount(2)
  found.push(...(await problems(page, 'the summary of a stage')))

  await visitor.goto(jobUrl)
  await expect(visitor.getByRole('heading', { name: 'Gardener' })).toBeVisible()
  found.push(...(await problems(visitor, 'job page')))
  await queryDatabase(
    'open',
    `with company as (
       update organization set linkedin_url = 'https://linkedin.com/company/acme'
       where name = $1 returning id
     )
     update job set department_id = department.id
     from department join company on organization_id = company.id
     where job.organization_id = company.id and department.name = 'Garden'`,
    ['Accessible Co'],
  )
  await visitor.goto('/jobs/accessible-co')
  found.push(...(await problems(visitor, 'careers page')))
  for (const theme of ['light', 'dark']) {
    await visitor.goto(
      `/embed/accessible-co?group-by=department&layout=compact&theme=${theme}`,
    )
    await expect(
      visitor.getByRole('heading', { name: 'Garden', exact: true }),
    ).toBeVisible()
    // The website behind it.
    if (theme === 'dark')
      await visitor.evaluate(() => {
        document.documentElement.style.background = '#1e2329'
      })
    found.push(...(await problems(visitor, `grouped jobs, ${theme}`)))
  }

  expect(found).toEqual([])
})

test('page sections have no accessibility problems axe can find', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signUpWithCompany(page, 'Owner', 'Accessible Sections')
  await createDraft(page, 'Gardener', 'Join us')
  const jobPage = new URL(page.url()).pathname
  const preview = await page
    .getByRole('link', { name: 'Preview job post' })
    .getAttribute('href')
  // For the careers page, and the job's own.
  await queryDatabase(
    'open',
    `insert into page_section
       (organization_id, job_id, type, position, enabled, content)
     select organization.id, job_id, type, position, true, content::jsonb
     from organization join job on organization_id = organization.id,
       unnest(array[null, job.id]) as job_id, (values
         ('team', 0, '[{"name":"Ann One","role":"Head","photo":null}]'),
         ('perks', 1, '[{"title":"Dogs","text":"Bring yours."}]'),
         ('gallery', 2, $2),
         ('video', 3, $3)
       ) as t (type, position, content)
     where name = $1`,
    [
      'Accessible Sections',
      JSON.stringify([{ photo: randomUUID(), description: 'The shop' }]),
      JSON.stringify([
        { photo: randomUUID(), address: 'https://vimeo.com/76979871' },
      ]),
    ],
  )
  const found: string[] = []
  const checkEditor = async (label: string) => {
    for (const name of [
      'Edit Team',
      'Edit Perks',
      'Edit Gallery',
      'Edit Video',
    ])
      await page.getByRole('button', { name }).click()
    await page.getByLabel('Name', { exact: true }).fill('')
    await page.getByRole('button', { name: 'Save team' }).click()
    await expect(page.getByText('Enter a name.')).toBeVisible()
    await page.getByLabel('Description of the image').fill('')
    await page.getByRole('button', { name: 'Save gallery' }).click()
    await expect(page.getByText('Describe the image.')).toBeVisible()
    await page.getByLabel('Video address').fill('x')
    await page.getByRole('button', { name: 'Save video' }).click()
    await expect(page.getByText('Enter the address of')).toBeVisible()
    found.push(...(await problems(page, label)))
  }
  await page.goto('/settings/careers', { waitUntil: 'networkidle' })
  await checkEditor('the sections of the careers page')
  page.on('dialog', (dialog) => dialog.accept())
  await page.goto(jobPage.replace(/[a-z]+$/, 'sections'), {
    waitUntil: 'networkidle',
  })
  await expect(page.getByText('Team, Perks, Gallery, and Video.')).toBeVisible()
  found.push(...(await problems(page, 'a job without its own sections')))
  await page.getByRole('button', { name: 'Its own' }).click()
  await checkEditor('the sections of a job')
  for (const path of ['/jobs/accessible-sections', preview!]) {
    await page.goto(path)
    await expect(
      page.getByRole('heading', { name: 'Meet the team' }),
    ).toBeVisible()
    found.push(...(await problems(page, path)))
  }
  expect(found).toEqual([])
})

test('a table that is too wide is scrolled with the keyboard', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Wide Tables')
  await addAuditEntry('Wide Tables')
  await page.setViewportSize({ width: 768, height: 800 })
  await page.goto('/settings/audit')
  const table = page.getByRole('region', { name: 'Audit log' })
  await expect(table).toBeVisible()
  await page.getByLabel('Person').focus()
  await page.keyboard.press('Tab')
  await expect(table).toBeFocused()
  await expect(table).toHaveCSS('outline-style', 'solid')
  const last = page.getByRole('columnheader', { name: 'Type' })
  await expect(last).not.toBeInViewport({ ratio: 1 })
  for (let time = 0; time < 12; time++) await page.keyboard.press('ArrowRight')
  // The last pixel may be rounded.
  await expect(last).toBeInViewport({ ratio: 0.99 })

  // No extra stop when it fits.
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(table).toHaveCount(0)
  await page.getByLabel('Person').focus()
  await page.keyboard.press('Tab')
  await expect(page.locator('[data-slot=table-container]')).not.toBeFocused()

  await invite(page, 'someone.with.a.long.name@subsidiary.example.com')
  await page.setViewportSize({ width: 320, height: 667 })
  for (const name of ['Members', 'Pending invitations']) {
    const box = page.locator('[data-slot=table-container]', {
      has: page.getByRole('table', { name }),
    })
    const wide = await box.evaluate((e) => e.scrollWidth > e.clientWidth)
    await expect(page.getByRole('region', { name })).toHaveCount(wide ? 1 : 0)
  }
})

test.describe('with billing on', () => {
  test.use({ baseURL: 'http://localhost:3105' })

  test('the plans have no accessibility problems axe can find', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await signUpWithCompany(page, 'Owner', 'Accessible Plans')
    await page.goto('/settings/billing')
    await expect(page.getByRole('heading', { name: 'Plans' })).toBeVisible()
    expect(await problems(page, 'billing')).toEqual([])
  })
})
