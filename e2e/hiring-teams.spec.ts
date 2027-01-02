import type { Browser, Page } from '@playwright/test'
import {
  addCandidate,
  addTeammate,
  closeJob,
  comeBack,
  createDraft,
  expect,
  fillSignUp,
  holdFading,
  holdSending,
  newVisitor,
  openTab,
  pressOnceAsked,
  publishDraft,
  queryDatabase,
  shareJobs,
  signUpWithCompany,
  test,
  uniqueEmail,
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
  await member.getByLabel('Stage', { exact: true }).click()
  await member.getByRole('option', { name: 'Screening' }).click()
  await expect(member.getByText('Moved to Screening')).toBeVisible()
  await openTab(member, 'Notes')
  await expect(
    member.getByText(
      'Everyone who can see this application sees these, except private notes.',
    ),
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
      'This job is not open, so only its hiring team, owners and admins see it.',
    ),
  ).toBeVisible()
  expect((await page.goto(address))?.status()).toBe(200)
  await expect(
    page.getByText(
      'Preview. This job is closed, so only its hiring team, owners and admins can see this page.',
    ),
  ).toBeVisible()
})

test('the form says who sees a job that is not open', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Shut Doors')
  await createDraft(page, 'Cook', 'Food')
  const id = page.url().match(/jobs\/([0-9a-f-]{36})/)![1]!
  const says = {
    draft: 'Nobody sees this job until you publish it.',
    open: 'This job is open, so changes go live as soon as you save.',
    closed:
      'This job is not open, so only its hiring team, owners and admins see it.',
    archived:
      'This job is not open, so only its hiring team, owners and admins see it.',
  }
  for (const visibility of ['public', 'unlisted']) {
    for (const [status, text] of Object.entries(says)) {
      await queryDatabase(
        'open',
        'update job set status = $2, visibility = $3 where id = $1',
        [id, status, visibility],
      )
      await page.reload()
      await expect(page.getByText(text, { exact: true })).toBeVisible()
    }
  }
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

const rolesButLead = ['Full access', 'Can hire', 'Can review', 'Can create']

/** What the menu with someone's role offers. */
async function rolesFor(page: Page, name: string) {
  await page.getByRole('combobox', { name: `Role of ${name}` }).click()
  // Not the options of the form above the list.
  const menu = page.locator('[data-slot=select-content]')
  await expect(menu).toBeVisible()
  const roles = await menu.getByRole('option').allTextContents()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  return roles
}

const invitedRow = (page: Page, email: string) =>
  teamDialog(page)
    .getByRole('list', { name: 'Invited' })
    .getByRole('listitem')
    .filter({ hasText: email })

/** Sends the invitation that the dialog is open for. */
async function inviteFromDialog(page: Page, email: string, role?: string) {
  const dialog = teamDialog(page)
  await dialog.getByLabel('Email').fill(email)
  if (role) await dialog.getByLabel('Role', { exact: true }).selectOption(role)
  await dialog.getByRole('button', { name: 'Send invitation' }).click()
  await expect(invitedRow(page, email)).toBeVisible()
}

const resendButton = (page: Page, email: string) =>
  page.getByRole('button', { name: `Resend invitation to ${email}` })

/** Whether each role in the dialog is below the name or address. */
const rolesAreBelow = (page: Page) =>
  teamDialog(page)
    .getByRole('listitem')
    .evaluateAll((rows) =>
      rows.map(
        ({ children: [who, role] }) =>
          role!.getBoundingClientRect().top >=
          who!.getBoundingClientRect().bottom,
      ),
    )

/** The link of a pending invitation, on the open team page. */
async function copiedLink(page: Page, email: string) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.getByRole('button', { name: `Copy link for ${email}` }).click()
  await expect(page.getByText('Copied the link')).toBeVisible()
  return page.evaluate(() => navigator.clipboard.readText())
}

/** Signs someone new up with their invitation, and accepts it. */
async function joinWith(browser: Browser, link: string, name: string) {
  const visitor = await newVisitor(browser, new URL(link).origin)
  await visitor.goto(link)
  await visitor.getByRole('link', { name: 'Create an account' }).click()
  await fillSignUp(visitor, name)
  await visitor.getByRole('button', { name: 'Accept invitation' }).click()
  await expect(visitor.getByRole('heading', { name: 'Home' })).toBeVisible()
  return visitor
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
  for (const tab of [
    'Applicants',
    'Details',
    'Stages',
    'Application form',
    'Page sections',
  ]) {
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
      'Every job needs a lead. Only the lead, owners and admins can choose another one. To do so, choose Job lead for someone else.',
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
  // Nobody is left to choose, but someone new can be invited.
  await dialog.getByRole('button', { name: 'Invite someone new' }).click()
  await expect(dialog.getByLabel('Email')).toBeFocused()
  await expect(
    dialog.getByText('Everyone in your company is on this team.'),
  ).toBeVisible()
  for (const name of ['Choose a colleague', 'Invite someone new']) {
    await expect(dialog.getByRole('button', { name })).toHaveCount(0)
  }
  const invited = uniqueEmail('ivy')
  await inviteFromDialog(page, invited)
  await expect(invitedRow(page, invited)).toContainText('Can review')
  await page.keyboard.press('Escape')
  await teamButton(page).click()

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
    'Job lead: can do everything on this job, and reads private notes.',
    'Full access: can do everything on this job, except choose the job lead and read the private notes of others.',
    'Can hire: works with the candidates, but cannot change the job.',
    'Can review: sees the candidates but not their emails, and adds notes and reviews.',
    'Can create: edits and publishes the job post and its form, but does not see candidates.',
    'Job leads and people with full access or Can hire also see the talent pool of the whole company.',
    'Every job needs a lead. Only the lead, owners and admins can choose another one.',
  ]) {
    await expect(teamDialog(member)).toContainText(text)
  }
  await expect(teamDialog(member)).not.toContainText('To do so')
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
  // Which they cannot take back.
  await expect(teamDialog(member)).not.toContainText('To do so')
  expect(await rolesFor(member, 'Mia Mate')).toEqual(rolesButLead)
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
  await page.reload()
  await teamButton(page).click()
  await teamDialog(page)
    .getByRole('button', { name: 'Invite someone new' })
    .click()
  await inviteFromDialog(page, uniqueEmail('ivy'))
  await member.goto(new URL(page.url()).pathname)
  await teamButton(member).click()
  await expect(teamDialog(member)).toContainText(
    'Everyone in your company is on this team. Ask an owner or admin to invite someone new.',
  )
  await expect(teamDialog(member).getByRole('link')).toHaveCount(0)
  await expect(teamDialog(member).getByText('Invited')).toHaveCount(0)
  await expect(
    teamDialog(member).getByRole('button', { name: 'Invite someone new' }),
  ).toHaveCount(0)
  await setRole(member, 'Mia Mate', 'Can create')
  await expect(
    member.getByText('Mia Mate now has the role Can create'),
  ).toBeVisible()
  await expect(teamDialog(member).getByRole('combobox')).toHaveCount(0)
  await expect(teamDialog(member).getByRole('button')).toHaveText(['Close'])
  await expect(member).toHaveURL(/\/details$/)
})

test('only the lead, owners and admins choose a new lead', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'New Captain')
  const member = await addTeammate(page, browser, 'Mia Mate')
  await addPeople('New Captain', ['Adam Min'])
  await createDraft(page, 'Cook', 'Food')
  await shareJobs('New Captain')
  await page.reload()
  await teamButton(page).click()

  // With full access: every role except the lead's, also for themselves.
  await member.setViewportSize({ width: 375, height: 667 })
  await member.goto(new URL(page.url()).pathname)
  await teamButton(member).click()
  const dialog = teamDialog(member)
  await expect(dialog).toContainText(
    'Only the lead, owners and admins can choose another one.',
  )
  await expect(dialog).not.toContainText('To do so')
  expect(
    await dialog.evaluate((node) => node.scrollWidth - node.clientWidth),
  ).toBe(0)
  for (const name of ['Mia Mate', 'Adam Min']) {
    expect(await rolesFor(member, name)).toEqual(rolesButLead)
  }
  await setRole(member, 'Adam Min', 'Can hire')
  await expect(
    member.getByText('Adam Min now has the role Can hire'),
  ).toBeVisible()

  // The owner hands the job over, and still chooses with full access.
  await setRole(page, 'Mia Mate', 'Job lead')
  await expect(page.getByText('Mia Mate is now the job lead.')).toBeVisible()
  await expect(teamDialog(page)).toContainText('To do so')
  expect(await rolesFor(page, 'Olga Owner')).toEqual([
    'Job lead',
    ...rolesButLead,
  ])

  // The dialog of the lead is open while the owner chooses another one.
  await member.reload()
  await teamButton(member).click()
  await expect(dialog).toContainText('To do so')
  await setRole(page, 'Adam Min', 'Job lead')
  await expect(page.getByText('Adam Min is now the job lead.')).toBeVisible()
  await setRole(member, 'Adam Min', 'Job lead')
  await expect(
    member.getByText(
      'Only the job lead, owners and admins can choose a new lead.',
    ),
  ).toBeVisible()
  await expect(rowOf(member, 'Adam Min')).toContainText('Job lead')
  await expect(rowOf(member, 'Adam Min').getByRole('combobox')).toHaveCount(0)
  // The menu that had the focus is gone.
  await expect(
    dialog.getByRole('heading', { name: 'Hiring team' }),
  ).toBeFocused()
  await expect(dialog).not.toContainText('To do so')
  expect(await rolesFor(member, 'Mia Mate')).toEqual(rolesButLead)
})

test('the dialog works with the keyboard and on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 })
  await signUpWithCompany(page, 'Olga Owner', 'Crowded Kitchen')
  await createDraft(page, 'Cook', 'Food')
  const long = 'Wolfeschlegelsteinhausenbergerdorff'
  await addPeople(
    'Crowded Kitchen',
    [...Array.from({ length: 11 }, (_, n) => `Person ${n}`), `${long} ${long}`],
    page.url().split('/')[5],
  )
  await addPeople('Crowded Kitchen', [`Nina ${long} ${long}`])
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

test('Tab works right after a role is chosen, also during the save', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Quick Tabs')
  await createDraft(page, 'Cook', 'Food')
  await addPeople('Quick Tabs', ['Ann One'], page.url().split('/')[5])
  await addPeople('Quick Tabs', ['Ben Two'])
  await page.reload({ waitUntil: 'networkidle' })
  await teamButton(page).click()
  const dialog = teamDialog(page)
  const role = dialog.getByRole('combobox', { name: 'Role of Ann One' })
  const remove = dialog.getByRole('button', { name: 'Remove Ann One' })
  const chooseRole = async (name: string) => {
    await role.press('Enter')
    await page.getByRole('option', { name }).press('Enter')
  }
  for (const [name, ends] of [
    ['Can hire', 'release'],
    ['Full access', 'fail'],
  ] as const) {
    await test.step(ends, async () => {
      const sending = await holdSending(page)
      await chooseRole(name)
      // The closed menu gives the focus back a moment later.
      await expect(role).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(remove).toBeFocused()
      // Nothing can be changed until it ends.
      await page.keyboard.press('Enter')
      await remove.click({ force: true })
      await role.click({ force: true })
      await role.press('Enter')
      await expect(page.getByRole('alertdialog')).toHaveCount(0)
      await expect(page.locator('[data-slot=select-content]')).toHaveCount(0)
      expect(
        await dialog
          .getByLabel('Person', { exact: true })
          .evaluate((element) => element.closest('[inert]') !== null),
      ).toBe(true)
      await remove.focus()
      sending[ends]()
      await expect(page.locator('[data-sonner-toast]').first()).toContainText(
        ends === 'release' ? 'now has the role Can hire' : /connect/i,
      )
      await expect(role).toHaveAttribute('aria-disabled', 'false')
      await expect(role).toHaveText('Can hire')
      await expect(remove).toBeFocused()

      // Who does not move on stays on the menu.
      const again = await holdSending(page)
      await chooseRole('Can review')
      await expect(role).toBeFocused()
      again[ends]()
      await expect(role).toHaveAttribute('aria-disabled', 'false')
      await expect(role).toHaveText(
        ends === 'release' ? 'Can review' : 'Can hire',
      )
      await expect(role).toBeFocused()
      if (ends === 'release') {
        await chooseRole('Can hire')
        await expect(role).toHaveText('Can hire')
      }
    })
  }
  await page.unroute('**/_serverFn/**')
  await chooseRole('Job lead')
  await expect(role).toHaveCount(0)
  await expect(
    dialog.getByRole('heading', { name: 'Hiring team' }),
  ).toBeFocused()
})

type TeamQuery = [sql: string, ...values: string[]]

const giveRole = (name: string, newRole: string): TeamQuery => [
  `update job_member set role = $3 from "user"
   where "user".id = user_id and job_id = $1 and name = $2`,
  name,
  newRole,
]

const takeOff = (name: string): TeamQuery => [
  `delete from job_member using "user"
   where "user".id = user_id and job_id = $1 and name = $2`,
  name,
]

/** What a teammate does meanwhile, which the open dialog then loads. */
async function changeMeanwhile(
  page: Page,
  jobId: string,
  ...queries: TeamQuery[]
) {
  for (const [sql, ...values] of queries) {
    await queryDatabase('open', sql, [jobId, ...values])
  }
  await comeBack(page)
}

test('a role menu that went away stays closed when it comes back', async ({
  page,
}) => {
  const company = 'Shut Menus'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createDraft(page, 'Cook', 'Food')
  const jobId = page.url().split('/')[5]!
  await addPeople(company, ['Ann One', 'Ben Two'], jobId)
  await addPeople(company, ['Cam Three'])
  await page.reload({ waitUntil: 'networkidle' })
  await teamButton(page).click()
  const dialog = teamDialog(page)
  const person = dialog.getByLabel('Person', { exact: true })
  const row = rowOf(page, 'Ann One')
  const role = row.getByRole('combobox')
  const menu = page.getByRole('listbox')
  const meanwhile = (...queries: TeamQuery[]) =>
    changeMeanwhile(page, jobId, ...queries)
  const removeAnn = async () => {
    await meanwhile(takeOff('Ann One'))
    await expect(row).toHaveCount(0)
    await expect(menu).toHaveCount(0)
  }
  const openMenu = async () => {
    await role.click()
    await expect(menu).toBeVisible()
  }
  const staysClosed = async () => {
    // Not found by its role while a menu is open.
    await expect(role).toHaveAttribute('aria-expanded', 'false')
    await expect(menu).toHaveCount(0)
    await expect(role).not.toBeFocused()
  }

  await test.step('a teammate removes and adds the person', async () => {
    await openMenu()
    await removeAnn()
    await dialog.getByRole('button', { name: 'Invite someone new' }).click()
    await dialog.getByRole('button', { name: 'Choose a colleague' }).click()
    await expect(person).toBeFocused()
    await meanwhile([
      `insert into job_member (organization_id, job_id, user_id, role)
       select job.organization_id, job.id, "user".id, 'can_review'
       from job join member using (organization_id)
       join "user" on "user".id = member.user_id
       where job.id = $1 and name = 'Ann One'`,
    ])
    await staysClosed()
    await expect(person).toBeFocused()
    await setRole(page, 'Ann One', 'Can hire')
    await expect(
      page.getByText('Ann One now has the role Can hire'),
    ).toBeVisible()
    await expect(role).toHaveText('Can hire')
  })

  await test.step('the viewer adds the person again', async () => {
    await openMenu()
    await removeAnn()
    await addPerson(page, 'Ann One')
    await staysClosed()
    await expect(person).toBeFocused()
    await setRole(page, 'Ann One', 'Full access')
    await expect(role).toHaveText('Full access')
  })

  await test.step('the person is the job lead for a while', async () => {
    await openMenu()
    await meanwhile(
      giveRole('Olga Owner', 'full_access'),
      giveRole('Ann One', 'lead'),
    )
    await expect(row).toContainText('Job lead')
    await expect(role).toHaveCount(0)
    await expect(menu).toHaveCount(0)
    await meanwhile(
      giveRole('Ann One', 'full_access'),
      giveRole('Ben Two', 'lead'),
    )
    await staysClosed()
  })

  await test.step('the viewer may not change the team for a while', async () => {
    await openMenu()
    await meanwhile(
      [
        `update member set role = 'member' from job
         where job.id = $1 and job.organization_id = member.organization_id`,
      ],
      giveRole('Olga Owner', 'can_create'),
    )
    await expect(dialog.getByRole('combobox')).toHaveCount(0)
    await expect(menu).toHaveCount(0)
    await expect(row).toBeVisible()
    await meanwhile(giveRole('Olga Owner', 'full_access'))
    await staysClosed()
  })

  await test.step('Escape closes the dialog after the menu went away', async () => {
    await openMenu()
    await removeAnn()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(teamButton(page)).toBeFocused()
  })
})

test('the title gets the focus when the row that had it goes away', async ({
  page,
}) => {
  const company = 'Gone Rows'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createDraft(page, 'Cook', 'Food')
  const jobId = page.url().split('/')[5]!
  const names = ['Ann', 'Ben', 'Cam', 'Dan', 'Eva', 'Fay', 'Gus', 'Hal', 'Ida']
  await addPeople(company, [...names, 'Jon', 'Kim', 'Zoe'], jobId)
  await addPeople(company, ['Not On It'])
  await page.reload({ waitUntil: 'networkidle' })
  await teamButton(page).click()
  const dialog = teamDialog(page)
  const title = dialog.getByRole('heading', { name: 'Hiring team' })
  const roleOf = (name: string) =>
    dialog.getByRole('combobox', { name: `Role of ${name}` })
  const removeOf = (name: string) =>
    dialog.getByRole('button', { name: `Remove ${name}` })
  const menu = page.getByRole('listbox')
  const question = page.getByRole('alertdialog')
  const removeMeanwhile = async (name: string) => {
    await changeMeanwhile(page, jobId, takeOff(name))
    // First, because nothing in the dialog is found by its role behind them.
    await expect(menu).toHaveCount(0)
    await expect(question).toHaveCount(0)
    await expect(dialog).toBeVisible()
    await expect(rowOf(page, name)).toHaveCount(0)
  }
  const titleKeepsFocusInDialog = async () => {
    await expect(title).toBeFocused()
    for (const key of ['Shift+Tab', 'Shift+Tab', 'Tab']) {
      await page.keyboard.press(key)
      await expect(dialog.locator(':focus')).toHaveCount(1)
    }
  }

  await test.step('menu opened with the keyboard', async () => {
    await roleOf('Ann').press('Enter')
    await expect(menu).toBeVisible()
    await removeMeanwhile('Ann')
    await titleKeepsFocusInDialog()
  })

  await test.step('menu opened with the mouse', async () => {
    await roleOf('Ben').click()
    await expect(menu).toBeVisible()
    await removeMeanwhile('Ben')
    await titleKeepsFocusInDialog()
  })

  await test.step('question of Remove', async () => {
    await removeOf('Cam').press('Enter')
    await expect(question).toBeVisible()
    await removeMeanwhile('Cam')
    await titleKeepsFocusInDialog()
  })

  const closings = [
    ['Cancel', 'Enter', 'Jon'],
    ['Escape', 'Escape', 'Kim'],
  ] as const
  for (const [how, key, name] of closings) {
    await test.step(`question closed with ${how}`, async () => {
      const cancel = question.getByRole('button', { name: 'Cancel' })
      const openAndClose = async () => {
        await removeOf(name).press('Enter')
        await expect(cancel).toBeFocused()
        // Until then the question does not get Escape.
        await expect(page.locator('[data-slot=dialog-content]')).toHaveCSS(
          'pointer-events',
          'none',
        )
        await page.keyboard.press(key)
      }
      await openAndClose()
      await expect(removeOf(name)).toBeFocused()

      // It then only goes away during the test because its row does.
      const slow = await page.addStyleTag({
        content: '[role=alertdialog] { animation-duration: 600s !important }',
      })
      await openAndClose()
      await expect(question).toHaveAttribute('data-state', 'closed')
      await expect(cancel).toBeFocused()
      await removeMeanwhile(name)
      await titleKeepsFocusInDialog()
      await slow.evaluate((style: HTMLStyleElement) => style.remove())
    })
  }

  await test.step('closed menu', async () => {
    await roleOf('Dan').focus()
    await removeMeanwhile('Dan')
    await titleKeepsFocusInDialog()
  })

  await test.step('Remove', async () => {
    await removeOf('Eva').focus()
    await removeMeanwhile('Eva')
    await titleKeepsFocusInDialog()
  })

  await test.step('the focus stays when it is somewhere else', async () => {
    for (const [control, name] of [
      [dialog.getByLabel('Person', { exact: true }), 'Fay'],
      [roleOf('Zoe'), 'Gus'],
    ] as const) {
      await control.focus()
      await removeMeanwhile(name)
      await expect(control).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(control).not.toBeFocused()
      await page.keyboard.press('Shift+Tab')
      await expect(control).toBeFocused()
    }
  })

  await test.step('the person becomes the job lead', async () => {
    await roleOf('Hal').press('Enter')
    await expect(menu).toBeVisible()
    await changeMeanwhile(
      page,
      jobId,
      giveRole('Olga Owner', 'full_access'),
      giveRole('Hal', 'lead'),
    )
    await expect(menu).toHaveCount(0)
    await expect(rowOf(page, 'Hal')).toContainText('Job lead')
    await titleKeepsFocusInDialog()
  })

  await test.step('Escape then still closes the dialog', async () => {
    await roleOf('Ida').press('Enter')
    await expect(menu).toBeVisible()
    await removeMeanwhile('Ida')
    await titleKeepsFocusInDialog()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(teamButton(page)).toBeFocused()
  })
})

test('Escape closes either the question of Remove or the dialog, never both', async ({
  page,
}) => {
  const company = 'Too Quick'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createDraft(page, 'Cook', 'Food')
  await addPeople(company, ['Kim'], page.url().split('/')[5])
  await page.reload({ waitUntil: 'networkidle' })
  // Not by its role, which it has only once the question is gone.
  const dialog = page.locator('[data-slot=dialog-content]')
  const question = page.getByRole('alertdialog')
  const remove = dialog.getByRole('button', { name: 'Remove Kim' })
  /** It can be clicked once it gets Escape. */
  const expectOnTop = () => expect(question).toHaveCSS('pointer-events', 'auto')

  await test.step('just as the question shows', async () => {
    await teamButton(page).click()
    await expect(remove).toBeVisible()
    const pressed = pressOnceAsked(page, 'Escape')
    await remove.click()
    await pressed
    // The question has closed, or the press did nothing.
    if (await question.and(page.locator('[data-state=open]')).count()) {
      await expectOnTop()
      await page.keyboard.press('Escape')
    }
    await expect(question).toHaveCount(0)
    await expect(remove).toBeFocused()
    await expect(rowOf(page, 'Kim')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  })

  await holdFading(page)
  for (const key of ['Escape', 'Enter']) {
    await test.step(`while the question fades out after ${key}`, async () => {
      await teamButton(page).click()
      await remove.click()
      await expect(
        question.getByRole('button', { name: 'Cancel' }),
      ).toBeFocused()
      await expectOnTop()
      await page.keyboard.press(key)
      await expect(question).toHaveAttribute('data-state', 'closed')
      await expect(dialog).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(teamButton(page)).toBeFocused()
    })
  }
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

test('someone new is invited straight into a job', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'One Job')
  await createDraft(page, 'Secret job', 'Hush')
  await createDraft(page, 'Cook', 'Food')
  const job = new URL(page.url()).pathname
  await addCandidate(page, 'Carl Case')
  const application = new URL(page.url()).pathname

  await page.goto(job)
  await teamButton(page).click()
  const dialog = teamDialog(page)
  await dialog.getByRole('button', { name: 'Invite someone new' }).click()
  const email = uniqueEmail('ivy')
  await inviteFromDialog(page, email)
  await expect(
    page.getByText(
      'Invitation created. Copy the link in Settings, Team and share it yourself.',
      { exact: true },
    ),
  ).toBeVisible()
  await expect(dialog.getByLabel('Email')).toHaveValue('')
  await expect(dialog.getByLabel('Email')).toBeFocused()
  await expect(invitedRow(page, email)).toContainText('Can review')
  await expect(
    dialog.getByText(
      'This instance does not send email yet. Copy the link in Settings, Team and share it yourself.',
    ),
  ).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(teamButton(page)).toHaveAccessibleName('Hiring team of 1 person')

  await teamButton(page).click()
  await dialog.getByRole('link', { name: 'Manage invitations' }).click()
  await expect(page).toHaveURL('/settings/team')
  const invitations = page.getByRole('table', { name: 'Pending invitations' })
  await expect(
    invitations.getByRole('row').filter({ hasText: email }),
  ).toContainText('MemberCan review on Cook')

  const ivy = await joinWith(browser, await copiedLink(page, email), 'Ivy New')
  await ivy.goto('/dashboard/jobs?status=draft')
  const main = ivy.getByRole('main')
  await expect(
    main.getByRole('link', { name: 'Cook', exact: true }),
  ).toBeVisible()
  await expect(main.getByText('Secret job')).toHaveCount(0)
  await ivy.goto(application)
  await openTab(ivy, 'Notes')
  await ivy.getByLabel('Add a note').fill('Great knife skills')
  await ivy.getByRole('button', { name: 'Add note' }).click()
  await expect(ivy.getByText('Great knife skills')).toBeVisible()
  for (const name of ['Send email', 'Reject…', 'Mark hired']) {
    await expect(ivy.getByRole('button', { name })).toHaveCount(0)
  }
  await expect(ivy.getByRole('combobox', { name: 'Stage' })).toHaveCount(0)

  await page.reload()
  await expect(page.getByRole('cell', { name: email })).toBeVisible()
  await expect(invitations).toHaveCount(0)
  await page.goto(job)
  await teamButton(page).click()
  await expect(rowOf(page, 'Ivy New')).toContainText('Can review')
  await expect(dialog.getByText('Invited')).toHaveCount(0)
})

test('an invitation that is sent again keeps its job', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Second Try')
  await createDraft(page, 'Cook', 'Food')
  const job = new URL(page.url()).pathname
  const [pending, expired] = [uniqueEmail('pending'), uniqueEmail('expired')]
  await teamButton(page).click()
  await teamDialog(page)
    .getByRole('button', { name: 'Invite someone new' })
    .click()
  await inviteFromDialog(page, pending, 'can_hire')
  await inviteFromDialog(page, expired, 'can_create')
  await queryDatabase(
    'open',
    `update invitation set expires_at = now() - interval '1 day' where email = $1`,
    [expired],
  )
  await page.reload()
  await teamButton(page).click()
  await expect(invitedRow(page, expired)).toContainText('Expired')
  await expect(invitedRow(page, pending)).not.toContainText('Expired')

  await page.goto('/settings/team')
  const row = page.getByRole('row').filter({ hasText: expired })
  await expect(row).toContainText('Expired')
  for (const email of [pending, expired]) {
    const resend = resendButton(page, email)
    await resend.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByText('Invitation renewed').first()).toBeVisible()
    await expect(
      page.getByRole('button', { name: `Copy link for ${email}` }),
    ).toBeVisible()
    await expect(resend).toBeFocused()
  }
  // One that expired since the page was opened. A second press does nothing.
  await queryDatabase(
    'open',
    `update invitation set expires_at = now() - interval '1 day' where email = $1`,
    [pending],
  )
  let answer = () => {}
  const held = new Promise<void>((resolve) => (answer = resolve))
  let sent = 0
  await page.route('**/organization/invite-member', async (route) => {
    sent++
    await held
    await route.continue()
  })
  const resend = resendButton(page, pending)
  await resend.focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => sent).toBe(1)
  await expect(resend).toHaveAttribute('aria-disabled', 'true')
  await expect(resend).toBeFocused()
  await page.keyboard.press('Enter')
  answer()
  await expect(resend).toHaveAttribute('aria-disabled', 'false')
  await expect(resend).toBeFocused()
  expect(sent).toBe(1)
  await expect(page.getByText('also has a newer invitation')).toHaveCount(0)
  const renewed = page.getByRole('row').filter({ hasText: pending })
  await expect(renewed).toHaveCount(1)
  await expect(renewed).toContainText('Can hire on Cook')
  await expect(renewed).not.toContainText('Expired')

  await expect(row).toHaveCount(1)
  await expect(row).toContainText('Can create on Cook')
  await expect(row).not.toContainText('Expired')

  await joinWith(browser, await copiedLink(page, pending), 'Penny Pending')
  await page.reload()
  await joinWith(browser, await copiedLink(page, expired), 'Ed Expired')
  await page.goto(job)
  await teamButton(page).click()
  await expect(rowOf(page, 'Penny Pending')).toContainText('Can hire')
  await expect(rowOf(page, 'Ed Expired')).toContainText('Can create')
})

test('an expired invitation is not sent again beside a newer one', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Two Invitations')
  // 70 letters.
  const email = uniqueEmail('ivy').replace('@', `${'w'.repeat(46)}@`)
  for (const [title, role] of [
    ['Cook', 'can_hire'],
    ['Waiter', 'can_review'],
  ] as const) {
    await createDraft(page, title, 'Food')
    await teamButton(page).click()
    await teamDialog(page)
      .getByRole('button', { name: 'Invite someone new' })
      .click()
    await inviteFromDialog(page, email, role)
    if (title === 'Cook') {
      await queryDatabase(
        'open',
        `update invitation set expires_at = now() - interval '1 day' where email = $1`,
        [email],
      )
    }
  }
  await page.goto('/settings/team')
  const old = page.getByRole('row').filter({ hasText: 'Can hire on Cook' })
  const newer = page
    .getByRole('row')
    .filter({ hasText: 'Can review on Waiter' })
  await expect(newer).not.toContainText('Expired')
  const resend = old.getByRole('button', { name: 'Resend' })
  await resend.focus()
  await page.keyboard.press('Enter')
  await expect(
    page.getByText(
      `${email} also has a newer invitation. Resend that one, or revoke it first.`,
    ),
  ).toBeVisible()
  await expect(page.getByText(/^Invitation (renewed|sent)/)).toHaveCount(0)
  await expect(old).toContainText('Expired')
  await expect(newer).toBeVisible()
  await expect(resend).toBeFocused()

  // The buttons share a line where there is room for it.
  const table = page.getByRole('table', { name: 'Pending invitations' })
  for (const width of [1280, 1380, 1600]) {
    await page.setViewportSize({ width, height: 800 })
    const tops = await newer
      .getByRole('button')
      .evaluateAll((all) => all.map((one) => one.getBoundingClientRect().top))
    expect(tops, `${width}px`).toHaveLength(3)
    expect(new Set(tops).size, `${width}px`).toBe(1)
    expect(
      await table.evaluate(
        ({ parentElement: box }) => box!.scrollWidth - box!.clientWidth,
      ),
      `${width}px`,
    ).toBe(0)
  }
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 800 })
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
      `${width}px`,
    ).toBe(0)
  }

  // An admin does not see the newer one when it is for an owner.
  await queryDatabase(
    'open',
    `with invited as (
       update invitation set role = 'owner'
       where email = $1 and expires_at > now() returning organization_id
     )
     update member set role = 'admin' from invited
     where member.organization_id = invited.organization_id`,
    [email],
  )
  await page.reload()
  await expect(old).toBeVisible()
  await expect(newer).toHaveCount(0)
  await resend.click()
  await expect(
    page.getByText(
      `${email} also has a newer invitation, which only owners see. Ask an owner to revoke it first.`,
    ),
  ).toBeVisible()
  await expect(old).toContainText('Expired')
})

test('someone who joined but could not be put on the job is told so', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Half Way')
  await createDraft(page, 'Cook', 'Food')
  const jobId = page.url().split('/')[5]!
  await teamButton(page).click()
  await teamDialog(page)
    .getByRole('button', { name: 'Invite someone new' })
    .click()
  const email = uniqueEmail('ivy')
  await inviteFromDialog(page, email)
  await page.goto('/settings/team')
  const link = await copiedLink(page, email)
  // One long word, as long as a name can be.
  const long = 'Hafen'.repeat(16)
  await queryDatabase(
    'open',
    'update organization set name = $1 where name = $2',
    [long, 'Half Way'],
  )
  const ivy = await newVisitor(browser, new URL(link).origin)
  await ivy.setViewportSize({ width: 375, height: 667 })
  await ivy.goto(link)
  await ivy.getByRole('link', { name: 'Create an account' }).click()
  await fillSignUp(ivy, 'Ivy New')
  const accept = ivy.getByRole('button', { name: 'Accept invitation' })
  await expect(accept).toBeVisible()
  // Makes the database refuse new people on this job only.
  await queryDatabase(
    'open',
    `alter table job_member add constraint half_way check (job_id <> '${jobId}') not valid`,
    [],
  )
  try {
    await accept.click()
    await expect(
      ivy.getByText(
        `You joined ${long}, but could not be added to the job. Ask an owner or admin to add you.`,
      ),
    ).toBeVisible()
  } finally {
    await queryDatabase(
      'open',
      'alter table job_member drop constraint half_way',
      [],
    )
  }
  await expect(accept).toHaveCount(0)
  const home = ivy.getByRole('link', { name: 'Go to Home' })
  await expect(home).toBeFocused()
  expect(
    await ivy.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBe(0)
  await ivy.setViewportSize({ width: 1280, height: 800 })
  await ivy.keyboard.press('Enter')
  await expect(ivy.getByRole('heading', { name: 'Home' })).toBeVisible()
  await expect(ivy.getByText(long)).toBeVisible()
})

test('inviting works with the keyboard and on a phone, and says what is wrong', async ({
  page,
  browser,
}) => {
  test.slow()
  await page.setViewportSize({ width: 375, height: 667 })
  await signUpWithCompany(page, 'Olga Owner', 'Pocket Invites')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  await createDraft(page, 'Cook', 'Food')
  const [colleague] = await queryDatabase<{ email: string }>(
    'open',
    `select "user".email from "user" join member on user_id = "user".id
     join organization on organization.id = organization_id
     where organization.name = $1 and "user".name = 'Mia Mate'`,
    ['Pocket Invites'],
  )
  await teamButton(page).focus()
  await page.keyboard.press('Enter')
  const dialog = teamDialog(page)
  const email = dialog.getByLabel('Email')
  await dialog.getByRole('button', { name: 'Invite someone new' }).focus()
  await page.keyboard.press('Enter')
  await expect(email).toBeFocused()
  await expect(dialog.getByLabel('Person', { exact: true })).toHaveCount(0)

  await page.keyboard.type('not an address')
  await page.keyboard.press('Enter')
  const invalid = dialog.getByText('Enter a valid email address.')
  await expect(invalid).toBeVisible()
  await expect(email).toHaveValue('not an address')
  await expect(email).toBeFocused()

  await email.fill(colleague!.email)
  await page.keyboard.press('Enter')
  const isColleague = dialog.getByText(
    'This person is already in your company. Choose them from the list, or change their role below.',
  )
  await expect(isColleague).toBeVisible()
  await expect(invalid).toHaveCount(0)
  await expect(email).toHaveValue(colleague!.email)
  await expect(email).toBeFocused()

  // An old message does not come back with the fields.
  await dialog.getByRole('button', { name: 'Choose a colleague' }).focus()
  await page.keyboard.press('Enter')
  await expect(dialog.getByLabel('Person', { exact: true })).toBeFocused()
  await expect(isColleague).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Invite someone new' }).focus()
  await page.keyboard.press('Enter')
  await expect(email).toBeFocused()
  await expect(isColleague).toHaveCount(0)

  const long = `${'wolfeschlegelsteinhausen'.repeat(2)}@${'subsidiary'.repeat(5)}.example.com`
  await page.keyboard.type(long)
  await page.keyboard.press('Enter')
  await expect(invitedRow(page, long)).toBeVisible()
  await expect(email).toHaveValue('')
  await expect(email).toBeFocused()
  await page.keyboard.type(long)
  await page.keyboard.press('Enter')
  await expect(
    dialog.getByText(
      'This person already has an invitation. Add them to this job when they have joined, or revoke it in Settings, Team first.',
    ),
  ).toBeVisible()
  // Sooner than it goes away by itself.
  await expect(page.getByText(/^Invitation created/)).toHaveCount(0, {
    timeout: 2000,
  })
  await expect(email).toHaveValue(long)
  await expect(email).toBeFocused()
  await expect(dialog.getByRole('list', { name: 'Invited' })).toHaveText(
    `${long} Can review`,
  )
  const sideways = () =>
    page.evaluate(() =>
      [document.documentElement, document.querySelector('[role=dialog]')].map(
        (node) => (node ? node.scrollWidth - node.clientWidth : 0),
      ),
    )
  expect(await sideways()).toEqual([0, 0])
  // Short addresses, with a short role and a longer one.
  await inviteFromDialog(page, 'al@x.com', 'can_hire')
  await inviteFromDialog(page, 'bo@x.com')
  // The lead, and the three who are invited.
  expect(await rolesAreBelow(page)).toEqual([true, true, true, true])
  expect(await sideways()).toEqual([0, 0])

  await email.fill(long)
  await page.keyboard.press('Enter')
  await dialog
    .getByRole('alert')
    .getByRole('link', { name: 'Settings, Team' })
    .focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL('/settings/team')
  await expect(dialog).toHaveCount(0)
  await expect(
    page.getByRole('cell', { name: long, exact: true }),
  ).toBeVisible()
  expect(await sideways()).toEqual([0, 0])

  // Someone who was an admin until now does not keep the form.
  await queryDatabase(
    'open',
    `update member set role = 'admin' from "user"
     where "user".id = user_id and "user".email = $1`,
    [colleague!.email],
  )
  await page.goBack()
  const job = new URL(page.url()).pathname
  await shareJobs('Pocket Invites')
  await mia.goto(job)
  await teamButton(mia).click()
  await expect(teamDialog(mia).getByText('Invited')).toBeVisible()
  await teamDialog(mia)
    .getByRole('button', { name: 'Invite someone new' })
    .click()
  await queryDatabase(
    'open',
    `update member set role = 'member' from "user"
     where "user".id = user_id and "user".email = $1`,
    [colleague!.email],
  )
  await teamDialog(mia).getByLabel('Email').fill(uniqueEmail('late'))
  await teamDialog(mia).getByRole('button', { name: 'Send invitation' }).click()
  await expect(
    mia.getByText('You are not allowed to invite users to this organization'),
  ).toBeVisible()
  await expect(teamDialog(mia).getByLabel('Email')).toHaveCount(0)
  await expect(teamDialog(mia).getByText('Invited')).toHaveCount(0)
})

test('a refused invitation is not silent when the dialog was closed', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'In A Hurry')
  await createDraft(page, 'Cook', 'Food')
  await teamButton(page).click()
  const dialog = teamDialog(page)
  await dialog.getByRole('button', { name: 'Invite someone new' }).click()
  const email = uniqueEmail('ivy')
  await inviteFromDialog(page, email)
  await expect(dialog.getByLabel('Email')).toBeFocused()

  let answer = () => {}
  const held = new Promise<void>((resolve) => (answer = resolve))
  await page.route('**/organization/invite-member', async (route) => {
    await held
    await route.continue()
  })
  const request = page.waitForRequest('**/organization/invite-member')
  await page.keyboard.type(email)
  await page.keyboard.press('Enter')
  await request
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  answer()
  await expect(
    page.getByText('This person already has an invitation.'),
  ).toBeVisible()
})
