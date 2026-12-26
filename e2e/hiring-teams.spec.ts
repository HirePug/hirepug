import type { Page } from '@playwright/test'
import {
  addCandidate,
  addTeammate,
  closeJob,
  createDraft,
  expect,
  openTab,
  publishDraft,
  queryDatabase,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

test('a member sees only the jobs they are on', async ({ page, browser }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Quiet Search')
  const member = await addTeammate(page, browser, 'Mia Mate')
  await createDraft(page, 'New Boss', 'Secret')
  const job = new URL(page.url()).pathname
  const jobId = job.split('/')[3]!
  await addCandidate(page, 'Carl Case', true)
  const application = new URL(page.url()).pathname
  const resume = (await page
    .getByRole('link', { name: 'Download cv.pdf' })
    .getAttribute('href'))!
  await page.getByRole('link', { name: /see all applications/ }).click()
  await expect(page.getByText('Personal data')).toBeVisible()
  const candidate = new URL(page.url()).pathname

  // On no job yet. The page does not tell that there is another one.
  await member.goto('/dashboard/jobs')
  await expect(member.getByText("You're not on any jobs yet.")).toBeVisible()
  await expect(
    member.getByRole('heading', { name: 'No jobs to show yet' }),
  ).toBeVisible()
  await expect(
    member.getByText(
      'You see the jobs you create, and the jobs whose hiring team you are on. Ask an owner or admin to add you.',
    ),
  ).toBeVisible()
  await expect(member.getByText('Post your first job')).toHaveCount(0)

  const preview = `/jobs/quiet-search/${jobId}`
  const board = `/dashboard/jobs/${jobId}/applicants`
  const pages = [job, board, application, candidate]
  for (const path of [...pages, preview, '/dashboard/does-not-exist']) {
    const response = await member.goto(path)
    expect(response?.status(), path).toBe(404)
    await expect(
      member.getByRole('heading', { name: 'Page not found' }),
    ).toBeVisible()
    await expect(goToJobs(member)).toBeVisible()
  }
  await goToJobs(member).click()
  await expect(member).toHaveURL(/\/dashboard\/jobs(\?|$)/)
  await expect(
    member.getByRole('heading', { name: 'No jobs to show yet' }),
  ).toBeVisible()
  expect((await member.request.get(resume)).status()).toBe(404)
  expect((await page.request.get(resume)).status()).toBe(200)

  // Their own job is the only one in the list.
  await createDraft(member, 'Assistant', 'Help')
  await member.goto('/dashboard/jobs?status=draft')
  await expect(member.getByRole('link', { name: 'Assistant' })).toBeVisible()
  await expect(member.getByRole('link', { name: 'New Boss' })).toHaveCount(0)
  await page.goto('/dashboard/jobs?status=draft')
  await expect(page.getByRole('link', { name: 'Assistant' })).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'New Boss', exact: true }),
  ).toBeVisible()

  await shareJobs('Quiet Search')
  for (const path of [...pages, preview]) {
    expect((await member.goto(path))?.status(), path).toBe(200)
  }
  expect((await member.request.get(resume)).status()).toBe(200)

  // On the job, they work as before.
  await member.goto(application)
  await member.getByLabel('Stage').click()
  await member.getByRole('option', { name: 'Screening' }).click()
  await expect(member.getByText('Moved to Screening')).toBeVisible()
  await openTab(member, 'Notes')
  await expect(
    member.getByText('Only people who can see this application see these.'),
  ).toBeVisible()
  await member.getByLabel('Add a note').fill('Looks good')
  await member.getByRole('button', { name: 'Add note' }).click()
  await expect(member.getByText('Looks good')).toBeVisible()
  await member.getByRole('button', { name: 'Add interview' }).click()
  const dialog = member.getByRole('dialog')
  await dialog.getByLabel('Date', { exact: true }).fill('2099-01-05')
  await dialog.getByLabel('Start time').fill('10:00')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(member.getByText('Interview saved')).toBeVisible()
})

test('an open job stays public, also for a member who is not on it', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Public Search')
  const member = await addTeammate(page, browser, 'Mia Mate')
  await createDraft(page, 'Cook', 'Food')
  await publishDraft(page)
  const address = '/jobs/public-search/cook'
  expect((await member.goto(address))?.status()).toBe(200)
  await expect(member.getByRole('heading', { name: 'Cook' })).toBeVisible()
  await closeJob(page)
  await expect(page.getByText('Job closed')).toBeVisible()
  expect((await member.goto(address))?.status()).toBe(404)
  await page.getByRole('link', { name: 'Details' }).click()
  await expect(
    page.getByText(
      'This job is not on your careers page. Only its hiring team, owners and admins see it.',
    ),
  ).toBeVisible()
  expect((await page.goto(address))?.status()).toBe(200)
  await expect(
    page.getByText(
      'Preview. This job is closed, so only its hiring team, owners and admins can see this page.',
    ),
  ).toBeVisible()
})

const goToJobs = (page: Page) => page.getByRole('link', { name: 'Go to Jobs' })
const teamButton = (page: Page) =>
  page.getByRole('button', { name: /^Hiring team of / })
const teamDialog = (page: Page) =>
  page.getByRole('dialog', { name: 'Hiring team' })
const rowOf = (page: Page, name: string) =>
  teamDialog(page).getByRole('listitem').filter({ hasText: name })

async function addPerson(page: Page, name: string, role?: string) {
  const dialog = teamDialog(page)
  const person = dialog.getByLabel('Person', { exact: true })
  const option = person.locator('option', { hasText: name })
  await person.selectOption(await option.getAttribute('value'))
  if (role) await dialog.getByLabel('Role', { exact: true }).selectOption(role)
  await dialog.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(
    page.getByText(`${name} was added to the hiring team`),
  ).toBeVisible()
}

async function setRole(page: Page, name: string, role: string) {
  await page.getByRole('combobox', { name: `Role of ${name}` }).click()
  await page.getByRole('option', { name: role }).click()
}

/** Adds people to a company, and to one of its jobs too if there is an id. */
const addPeople = (company: string, names: string[], jobId = '') =>
  queryDatabase(
    'open',
    `with people as (
       insert into "user" (name, email)
       select name, gen_random_uuid() || '@example.com'
       from unnest(string_to_array($2, ',')) as name
       returning id
     ), members as (
       insert into member (organization_id, user_id, role)
       select organization.id, people.id, 'member'
       from people, organization where organization.name = $1
       returning organization_id, user_id
     )
     insert into job_member (organization_id, job_id, user_id, role)
     select organization_id, job.id, user_id, 'can_review'
     from members join job using (organization_id) where job.id::text = $3`,
    [company, names.join(','), jobId],
  )

test('the hiring team is changed in a dialog', async ({ page, browser }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Team Work')
  const member = await addTeammate(page, browser, 'Mia Mate')
  await addPeople('Team Work', ['Adam Min'])
  await queryDatabase(
    'open',
    `update member set role = 'admin' from "user", organization
     where "user".id = user_id and "user".name = 'Adam Min'
     and organization.id = organization_id and organization.name = $1`,
    ['Team Work'],
  )
  await createDraft(page, 'Cook', 'Food')
  const jobId = page.url().split('/')[5]!

  // A new job shows only its creator, on every tab.
  for (const tab of ['Applicants', 'Details', 'Stages', 'Application form']) {
    await page.getByRole('link', { name: tab, exact: true }).click()
    await expect(page.getByRole('link', { name: tab })).toHaveClass(/font-bold/)
    await expect(teamButton(page)).toHaveAccessibleName(
      'Hiring team of 1 person',
    )
    await expect(teamButton(page)).toHaveText('OOHiring team of 1 person')
  }
  await page.getByRole('link', { name: 'Details', exact: true }).click()
  await page.getByLabel('Job title').fill('Chef')
  await expect(teamButton(page)).toBeDisabled()
  await page.getByLabel('Job title').fill('Cook')
  await expect(teamButton(page)).toBeEnabled()

  await teamButton(page).click()
  const dialog = teamDialog(page)
  const lead = rowOf(page, 'Olga Owner')
  await expect(lead).toContainText('Olga Owner (you)')
  await expect(lead).toContainText('Owner')
  await expect(lead).toContainText('Job lead')
  await expect(lead.getByRole('button')).toHaveCount(0)
  await expect(lead.getByRole('combobox')).toHaveCount(0)
  await expect(
    dialog.getByText(
      'Every job needs a lead. To change it, choose Job lead for someone else.',
    ),
  ).toBeVisible()
  await dialog.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(dialog.getByText('Choose a person.')).toBeVisible()

  await member.goto('/dashboard/jobs')
  await expect(member.getByText("You're not on any jobs yet.")).toBeVisible()
  await addPerson(page, 'Mia Mate')
  await expect(dialog.getByLabel('Person', { exact: true })).toBeFocused()
  await expect(dialog.getByLabel('Person', { exact: true })).toHaveValue('')
  await expect(teamButton(page)).toHaveCount(0) // Behind the dialog.
  await addPerson(page, 'Adam Min', 'can_hire')
  await expect(dialog.getByLabel('Role', { exact: true })).toHaveCount(0)
  await expect(
    dialog.getByText('Everyone in your company is on this team.'),
  ).toBeVisible()
  await expect(
    dialog.getByRole('link', { name: 'Invite a teammate' }),
  ).toHaveAttribute('href', '/settings/team')

  // The first click beside a menu of roles only closes it.
  const role = dialog.getByRole('combobox', { name: 'Role of Mia Mate' })
  const remove = (await dialog
    .getByRole('button', { name: 'Remove Mia Mate' })
    .boundingBox())!
  for (const [x, y] of [
    [remove.x + remove.width / 2, remove.y + remove.height / 2],
    // Outside the dialog.
    [5, 5],
  ] as const) {
    await role.click()
    await expect(page.getByRole('option', { name: 'Can review' })).toBeFocused()
    // Radix listens for clicks a moment after it opens.
    await page.waitForTimeout(300)
    await page.mouse.click(x, y)
    await expect(page.getByRole('option')).toHaveCount(0)
    await expect(role).toBeFocused()
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await expect(dialog).toBeVisible()
  }

  // The member sees the job, and the team without controls.
  await member.goto('/dashboard/jobs?status=draft')
  await member.getByRole('link', { name: 'Cook' }).click()
  await teamButton(member).click()
  await expect(rowOf(member, 'Mia Mate')).toContainText('Can review')
  await expect(teamDialog(member).getByRole('listitem')).toHaveCount(3)
  await expect(teamDialog(member).getByRole('combobox')).toHaveCount(0)
  await expect(teamDialog(member).getByRole('button')).toHaveText(['Close'])
  await expect(teamDialog(member).getByText('Everyone in your')).toHaveCount(0)
  // Everyone reads what the roles mean, but not how to change them.
  await expect(teamDialog(member)).toContainText(
    'Owners and admins can do everything on every job, also when they are not on its team.',
  )
  for (const text of [
    'Job lead and Full access: can do everything on this job.',
    'Can hire: works with the candidates, but cannot change the job.',
    'Can review: sees the candidates, and adds notes and evaluations.',
    'Can create: edits and publishes the job post and its form, but does not see candidates.',
    'Every job needs a lead.',
  ]) {
    await expect(teamDialog(member)).toContainText(text)
  }
  await expect(teamDialog(member)).not.toContainText('To change it')
  await expect(teamDialog(member)).not.toContainText('For now')

  await setRole(page, 'Mia Mate', 'Can hire')
  await expect(
    page.getByText('Mia Mate now has the role Can hire'),
  ).toBeVisible()
  await setRole(page, 'Mia Mate', 'Job lead')
  await expect(
    page.getByText('Mia Mate is now the job lead. Olga Owner has full access.'),
  ).toBeVisible()
  await expect(dialog.getByRole('listitem').first()).toContainText('Mia Mate')
  await expect(
    page.getByRole('combobox', { name: 'Role of Olga Owner' }),
  ).toHaveText('Full access')
  await page.keyboard.press('Escape')
  await expect(teamButton(page)).toHaveText('MMOOAMHiring team of 3 people')
  await expect(teamButton(page)).toBeFocused()

  // Asks before removing someone.
  await teamButton(page).click()
  await page.getByRole('button', { name: 'Remove Adam Min' }).click()
  const question = page.getByRole('alertdialog')
  await expect(question).toContainText(
    'Remove Adam Min from this hiring team?They can still see this job, because owners and admins see every job. They will no longer get emails about its new applications.',
  )
  await question.getByRole('button', { name: 'Remove' }).click()
  await expect(
    page.getByText('Adam Min was removed from the hiring team'),
  ).toBeVisible()
  await expect(rowOf(page, 'Adam Min')).toHaveCount(0)
  await page.getByRole('button', { name: 'Leave this hiring team' }).click()
  await expect(question).toContainText(
    'You can still see this job, because owners and admins see every job. You will no longer get emails about its new applications.',
  )
  await question.getByRole('button', { name: 'Cancel' }).click()

  // The lead gives the job back, and is warned about interviews when leaving.
  await member.reload()
  await teamButton(member).click()
  await expect(rowOf(member, 'Mia Mate').getByRole('button')).toHaveCount(0)
  await setRole(member, 'Olga Owner', 'Job lead')
  await expect(
    member.getByText('Olga Owner is now the job lead. Mia Mate has full'),
  ).toBeVisible()
  await member.getByRole('button', { name: 'Leave this hiring team' }).click()
  const leaving = member.getByRole('alertdialog')
  await expect(leaving).toContainText('Leave this hiring team?')
  await expect(leaving).toContainText(
    'You lose access to this job right away. Your notes and activity stay.',
  )
  await expect(leaving).not.toContainText('interview')
  await leaving.getByRole('button', { name: 'Cancel' }).click()
  await queryDatabase(
    'open',
    `with person as (
       insert into candidate (organization_id, full_name, email)
       select organization_id, 'Carl Case', 'carl@example.com' from job where id = $1
       returning id, organization_id
     ), applied as (
       insert into application (organization_id, job_id, candidate_id, stage_id, origin)
       select person.organization_id, job_id, person.id, stage.id, 'sourced'
       from person, stage where job_id = $1 and position = 0
       returning id, organization_id
     ), planned as (
       insert into interview (organization_id, application_id, starts_at, duration_minutes, time_zone)
       select organization_id, id, now() + days * interval '1 day', 30, 'UTC'
       from applied, unnest(array[-1, 1, 2]) as days
       returning id, organization_id
     )
     insert into interview_interviewer (organization_id, interview_id, user_id)
     select planned.organization_id, planned.id, "user".id
     from planned, "user" join job_member on user_id = "user".id
     where job_id = $1 and name = 'Mia Mate'`,
    [jobId],
  )
  await page.reload()
  await teamButton(page).click()
  await page.getByRole('button', { name: 'Remove Mia Mate' }).click()
  await expect(question).toContainText(
    'They lose access to this job right away. Their notes and activity stay. They are still an interviewer in 2 planned interviews for this job, and will not hear about changes to them. Choose someone else for those first.',
  )
  await question.getByRole('button', { name: 'Cancel' }).click()
  await setRole(page, 'Mia Mate', 'Can create')
  await expect(
    page.getByText(
      'Mia Mate now has the role Can create. They are still an interviewer in 2 planned interviews, and will not hear about changes to them.',
    ),
  ).toBeVisible()
  // The message goes away, the warning stays with the person.
  const warning = teamDialog(page)
    .getByRole('listitem')
    .getByText(
      'They are still an interviewer in 2 planned interviews, and will not hear about changes to them.',
      { exact: true },
    )
  await expect(warning).toBeVisible()
  await setRole(page, 'Mia Mate', 'Full access')
  await expect(warning).toHaveCount(0)
  await expect(
    page.getByText('Mia Mate now has the role Full access'),
  ).toBeVisible()

  await member.getByRole('button', { name: 'Leave this hiring team' }).click()
  await leaving.getByRole('button', { name: 'Leave' }).click()
  await expect(member).toHaveURL(/\/dashboard\/jobs(\?|$)/)
  await expect(
    member.getByText('Mia Mate was removed from the hiring team'),
  ).toBeVisible()
  await expect(
    member.getByRole('heading', { name: 'No jobs to show yet' }),
  ).toBeVisible()
  await expect(member.getByText('Page not found')).toHaveCount(0)
  // The page works, and nothing of the job is left in the browser.
  await member.getByRole('link', { name: 'Candidates' }).click()
  await expect(
    member.getByRole('heading', { name: 'Candidates', exact: true }),
  ).toBeVisible()
  await member.goBack()
  await member.goBack()
  await expect(
    member.getByRole('heading', { name: 'Page not found' }),
  ).toBeVisible()
  await goToJobs(member).click()
  await expect(
    member.getByRole('heading', { name: 'No jobs to show yet' }),
  ).toBeVisible()

  // The owner still has the row, until they try to change it.
  await page.getByRole('button', { name: 'Remove Mia Mate' }).click()
  await question.getByRole('button', { name: 'Remove' }).click()
  await expect(
    page.getByText('This person is not on the hiring team any more.'),
  ).toBeVisible()
  await expect(rowOf(page, 'Mia Mate')).toHaveCount(0)
})

test('someone with full access who lowers their own role loses the controls', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Self Service')
  const member = await addTeammate(page, browser, 'Mia Mate')
  await createDraft(page, 'Cook', 'Food')
  await shareJobs('Self Service')
  await member.goto(new URL(page.url()).pathname)
  await teamButton(member).click()
  await expect(teamDialog(member)).toContainText(
    'Everyone in your company is on this team. Ask an owner or admin to invite someone new.',
  )
  await expect(teamDialog(member).getByRole('link')).toHaveCount(0)
  await setRole(member, 'Mia Mate', 'Can create')
  await expect(
    member.getByText('Mia Mate now has the role Can create'),
  ).toBeVisible()
  await expect(teamDialog(member).getByRole('combobox')).toHaveCount(0)
  await expect(teamDialog(member).getByRole('button')).toHaveText(['Close'])
  await expect(member).toHaveURL(/\/details$/)
})

test('the dialog works with the keyboard and on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 })
  await signUpWithCompany(page, 'Olga Owner', 'Big Team')
  await createDraft(page, 'Cook', 'Food')
  const long = 'Wolfeschlegelsteinhausenbergerdorff'
  await addPeople(
    'Big Team',
    [...Array.from({ length: 11 }, (_, n) => `Person ${n}`), `${long} ${long}`],
    page.url().split('/')[5],
  )
  await addPeople('Big Team', [`Nina ${long} ${long}`])
  await page.reload()
  await expect(teamButton(page)).toHaveAccessibleName(
    'Hiring team of 13 people',
  )
  await expect(teamButton(page)).toContainText('+9')
  await expect(teamButton(page)).toBeEnabled()

  await teamButton(page).focus()
  await page.keyboard.press('Enter')
  const dialog = teamDialog(page)
  await expect(dialog.getByRole('listitem')).toHaveCount(13)
  const box = (await dialog.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(375)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.y + box.height).toBeLessThanOrEqual(667)
  for (const width of [375, 320]) {
    await page.setViewportSize({ width, height: 667 })
    expect(
      await dialog.evaluate((node) => node.scrollWidth - node.clientWidth),
      `${width}px`,
    ).toBe(0)
  }

  // Adds, changes and removes someone without the mouse.
  await dialog.getByLabel('Person', { exact: true }).focus()
  await page.keyboard.type('Nina')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(page.getByText(/^Nina .* was added/)).toBeVisible()
  await expect(dialog.getByRole('listitem')).toHaveCount(14)
  const role = dialog.getByRole('combobox', { name: 'Role of Person 10' })
  await role.focus()
  // A letter alone does not make them the lead.
  await page.keyboard.press('j')
  await expect(role).toHaveText('Can review')
  await page.keyboard.press('Enter')
  await page.getByRole('option', { name: 'Can create' }).press('Enter')
  await expect(role).toHaveText('Can create')
  await expect(role).toBeFocused()
  await expect(
    page.getByText('Person 10 now has the role Can create'),
  ).toBeVisible()
  await dialog.getByRole('button', { name: 'Remove Person 10' }).focus()
  await page.keyboard.press('Enter')
  await page
    .getByRole('alertdialog')
    .getByText('Remove', { exact: true })
    .focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Person 10 was removed')).toBeVisible()
  await expect(dialog.getByRole('listitem')).toHaveCount(13)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(teamButton(page)).toBeFocused()
})

test('the dialog says when the team cannot be loaded', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'No Network')
  await createDraft(page, 'Cook', 'Food')
  await expect(teamButton(page)).toBeEnabled()
  await page.route('**/_serverFn/**', (route) => route.abort())
  await teamButton(page).click()
  const dialog = teamDialog(page)
  await expect(dialog.getByText('Loading…')).toBeVisible()
  const again = dialog.getByRole('button', { name: 'Try again' })
  await expect(again).toBeVisible({ timeout: 15_000 })
  await page.unroute('**/_serverFn/**')
  await again.click()
  await expect(dialog.getByRole('listitem')).toHaveCount(1)
})
