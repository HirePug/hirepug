import type { Locator, Page } from '@playwright/test'
import {
  addCandidate,
  composer,
  addTeammate,
  closeStage,
  createBoard,
  drag,
  expect,
  openStage,
  openTab,
  publishDraft,
  queryDatabase,
  setStatus,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

/** Changes Mia's role on all jobs of a company, or on one of them. */
const setRole = (company: string, role: string, title = '%') =>
  queryDatabase(
    'open',
    `update job_member set role = $2 from "user", organization, job
     where "user".id = user_id and "user".name = 'Mia Mate'
     and organization.id = job_member.organization_id and organization.name = $1
     and job.id = job_id and job.title like $3`,
    [company, role, title],
  )

const tabLinks = (page: Page) =>
  page.getByRole('navigation', { name: 'Job sections' }).getByRole('link')
const header = (page: Page, name: string) =>
  page.getByRole('main').getByRole('button', { name, exact: true })
/** The message on the page. A form shows it too, until it goes away. */
const refusal = (page: Page) =>
  page
    .locator('[data-sonner-toast]')
    .getByText('Your role on this job does not allow this.')
const jobTabs = ['applicants', 'details', 'stages', 'form', 'sections']

test('Can review sees the candidates, and adds notes and reviews', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Look Only')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Cam Three'],
    Screening: ['Ben Two'],
  })
  await publishDraft(page)
  await setStatus(board, 'Cam Three', 'rejected')
  await page.getByRole('link', { name: 'Ann One' }).click()
  await page.getByRole('button', { name: 'Add interview' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Date', { exact: true }).fill('2099-01-05')
  await dialog.getByLabel('Start time').fill('10:00')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Interview saved')).toBeVisible()
  await queryDatabase(
    'open',
    `insert into email_message (organization_id, application_id, direction,
       to_candidate, "to", status, from_address, subject, body)
     select application.organization_id, application.id, direction,
       direction = 'out', '', 'sent', 'ann@example.com', 'Our talk', 'Hello'
     from application join candidate on candidate.id = candidate_id
     join organization on organization.id = application.organization_id,
       unnest(array['in', 'out']) as direction
     where organization.name = $1 and full_name = 'Ann One'`,
    ['Look Only'],
  )
  await page.reload()
  // In Activity and in Emails.
  await expect(page.getByText('Our talk')).toHaveCount(4)
  await shareJobs('Look Only')
  await setRole('Look Only', 'can_review')

  await mia.goto('/dashboard/jobs')
  await mia
    .getByRole('main')
    .getByRole('link', { name: 'Cook', exact: true })
    .click()
  await expect(mia).toHaveURL(new RegExp(`${board}$`))
  await expect(mia.getByRole('link', { name: 'Ann One' })).toBeVisible()
  await expect(tabLinks(mia)).toHaveCount(0)
  await expect(mia.getByRole('link', { name: 'View job post' })).toBeVisible()
  for (const name of ['More', 'Add candidate']) {
    await expect(header(mia, name)).toHaveCount(0)
  }
  await expect(mia.getByRole('link', { name: /^Edit / })).toHaveCount(0)
  await expect(mia.getByRole('button', { name: /^Move / })).toHaveCount(0)
  await expect(mia.locator('[draggable=true]')).toHaveCount(0)
  const column = mia.getByRole('region', { name: 'Offer 0' })
  await drag(mia, mia.getByRole('listitem').filter({ hasText: 'Ann' }), column)
  await expect(column).toBeVisible()
  await expect(mia.getByText('moved to')).toHaveCount(0)
  await expect(mia.getByText('Move people here')).toHaveCount(0)
  // Selected text can be dragged from any card, but moves nobody.
  const changes: string[] = []
  mia.on('request', (request) => {
    if (request.method() === 'POST') changes.push(request.url())
  })
  const text = mia.getByText(/^Added \d+d ago$/).first()
  const dataTransfer = await mia.evaluateHandle(() => new DataTransfer())
  await text.dispatchEvent('dragstart', { dataTransfer })
  await column.dispatchEvent('drop', { dataTransfer })

  await mia.getByRole('button', { name: 'Table' }).click()
  await expect(mia.getByRole('row', { name: /Ann One/ })).toContainText(
    'Applied',
  )
  expect(changes).toEqual([])
  await expect(mia.getByRole('checkbox')).toHaveCount(0)
  await expect(mia.getByText('Nobody selected')).toHaveCount(0)
  await expect(mia.getByRole('button', { name: /stage of/ })).toHaveCount(0)
  await mia.getByRole('link', { name: /^Rejected/ }).click()
  await mia.getByRole('link', { name: 'Cam Three' }).click()
  await expect(mia.getByText('Rejected', { exact: true })).toBeVisible()
  const actions = [
    'Send email',
    'Mark withdrawn',
    'Reject…',
    'Mark hired',
    'Re-qualify',
    'Add reason',
    'Add interview',
    'Mark completed',
    'Cancel interview',
  ]
  const expectNone = async () => {
    for (const name of actions) {
      await expect(header(mia, name), name).toHaveCount(0)
    }
    await expect(mia.getByRole('combobox', { name: 'Stage' })).toHaveCount(0)
  }
  await expectNone()
  await expect(mia.getByText('No interviews yet.')).toBeVisible()

  await mia.goto(board)
  await mia.getByRole('link', { name: 'Ann One' }).click()
  await expect(mia.getByText('60 minutes with Olga Owner')).toBeVisible()
  await expect(mia.getByText('Stage: Applied')).toBeVisible()
  await expectNone()
  await expect(mia.getByText('Olga Owner scheduled an interview')).toBeVisible()
  await expect(mia.getByText('Our talk')).toHaveCount(0)
  await openTab(mia, 'Emails')
  await expect(
    mia.getByText('Your role on this job does not include reading emails.'),
  ).toBeVisible()
  await expect(composer(mia)).toHaveCount(0)
  await openTab(mia, 'Activity')
  await openStage(mia, 'Applied')
  await mia.getByText('Strong yes', { exact: true }).click()
  await mia.getByRole('button', { name: 'Submit review' }).click()
  await expect(mia.getByText('Review submitted')).toBeVisible()
  await closeStage(mia)
  await openTab(mia, 'Notes')
  await expect(
    mia.getByText(
      'Everyone who can see this application sees these, except private notes.',
    ),
  ).toBeVisible()
  await mia.getByLabel('Add a note').fill('Looks good')
  await mia.getByRole('button', { name: 'Add note' }).click()
  await expect(mia.getByText('Note saved')).toBeVisible()

  await mia
    .getByRole('link', { name: 'See all applications', exact: true })
    .click()
  await expect(mia.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  await expect(mia.getByText('What your team knows')).toBeVisible()
  await expect(header(mia, 'Edit details')).toHaveCount(0)
  await expect(mia.getByRole('heading', { name: 'Applications' })).toBeVisible()
  await expect(mia.getByRole('heading', { name: 'Emails' })).toHaveCount(0)
  await mia.getByRole('link', { name: 'All candidates' }).click()
  await expect(mia.getByRole('row', { name: /Ann One/ })).toBeVisible()
  await expect(mia.getByRole('button', { name: /stage of/ })).toHaveCount(0)

  for (const tab of jobTabs) {
    await mia.goto(board.replace('applicants', tab))
    await expect(mia, tab).toHaveURL(new RegExp(`${board}$`))
    await expect(mia.getByRole('link', { name: 'Ann One' })).toBeVisible()
  }

  // An empty board does not offer to add people.
  const empty = await createBoard(page, 'Waiter', {})
  await shareJobs('Look Only')
  await setRole('Look Only', 'can_review', 'Waiter')
  await mia.goto(empty)
  await expect(
    mia.getByText('People who apply appear here once the job is published.', {
      exact: true,
    }),
  ).toBeVisible()
  await expect(header(mia, 'Add candidate')).toHaveCount(0)

  const interviewSomeone = mia.getByRole('link', {
    name: 'Choose someone to interview',
  })
  await mia.goto('/dashboard')
  await expect(mia.getByText('No interviews coming up')).toBeVisible()
  await expect(interviewSomeone).toHaveCount(0)

  // The role changed since this page was opened.
  await setRole('Look Only', 'can_hire', 'Waiter')
  await mia.reload()
  await expect(interviewSomeone).toBeVisible()
  await mia.goto(empty)
  await mia.getByRole('button', { name: 'Add candidate' }).first().click()
  const add = mia.getByRole('dialog')
  await add.getByLabel('Full name').fill('Dee Four')
  await add.getByLabel('Email').fill('dee@example.com')
  await setRole('Look Only', 'can_review', 'Waiter')
  await add.getByRole('button', { name: 'Add candidate' }).click()
  await expect(refusal(mia)).toBeVisible()
  await expect(add).toHaveCount(0)
  await expect(header(mia, 'Add candidate')).toHaveCount(0)
})

test('Can hire works with the candidates, but not on the job', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'People Person')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await shareJobs('People Person')
  await setRole('People Person', 'can_hire')

  await mia.goto(board.replace('/applicants', ''))
  await expect(mia).toHaveURL(new RegExp(`${board}$`))
  await expect(mia.getByRole('link', { name: 'Ann One' })).toBeVisible()
  await expect(tabLinks(mia)).toHaveCount(0)
  for (const name of ['More', 'Publish job']) {
    await expect(header(mia, name)).toHaveCount(0)
  }
  await expect(mia.getByRole('link', { name: /^Edit / })).toHaveCount(0)
  await mia.getByRole('button', { name: 'Move Ann One' }).click()
  await mia.getByRole('menuitem', { name: 'Hired' }).click()
  await expect(mia.getByText('Ann One is hired!')).toBeVisible()
  await expect(header(mia, 'Close job')).toHaveCount(0)

  await mia.getByRole('button', { name: 'Add candidate' }).click()
  const dialog = mia.getByRole('dialog')
  await dialog.getByLabel('Full name').fill('Ben Two')
  await dialog.getByLabel('Email').fill('ben@example.com')
  await dialog.getByRole('button', { name: 'Add candidate' }).click()
  await expect(mia.getByRole('heading', { name: 'Ben Two' })).toBeVisible()

  await mia.getByRole('button', { name: 'Add interview' }).click()
  await dialog.getByLabel('Date', { exact: true }).fill('2099-01-05')
  await dialog.getByLabel('Start time').fill('10:00')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(mia.getByText('Interview saved')).toBeVisible()
  await mia.getByRole('button', { name: 'Send email' }).click()
  await composer(mia).getByLabel('Subject').fill('Hi')
  await composer(mia).getByLabel('Message').fill('Hello')
  await composer(mia).getByRole('button', { name: 'Send' }).click()
  await expect(mia.getByText('Email queued')).toBeVisible()
  await mia.getByRole('button', { name: 'Reject…' }).click()
  await dialog.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(header(mia, 'Re-qualify')).toBeVisible()
  await mia
    .getByRole('link', { name: 'Edit details and see all applications' })
    .click()
  await expect(header(mia, 'Edit details')).toBeVisible()

  for (const tab of jobTabs) {
    await mia.goto(board.replace('applicants', tab))
    await expect(mia, tab).toHaveURL(new RegExp(`${board}$`))
  }
})

test('Can create edits and publishes the post, without candidates', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Word Smith')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await addCandidate(page, 'Ben Two', true)
  const application = new URL(page.url()).pathname
  const resume = (await page
    .getByRole('link', { name: 'Download cv.pdf' })
    .getAttribute('href'))!
  await page.getByRole('link', { name: /see all applications/ }).click()
  await expect(page.getByText('Personal data')).toBeVisible()
  const candidate = new URL(page.url()).pathname
  await shareJobs('Word Smith')
  await setRole('Word Smith', 'can_create')

  const details = board.replace('applicants', 'details')
  for (const tab of ['applicants', 'stages', '']) {
    await mia.goto(board.replace('applicants', tab))
    await expect(mia, tab).toHaveURL(new RegExp(`${details}$`))
  }
  await expect(tabLinks(mia)).toHaveText([
    'Details',
    'Application form',
    'Page sections',
  ])
  await expect(header(mia, 'Add candidate')).toHaveCount(0)
  // A preview is for everyone on the job, whatever their role.
  const preview = await mia
    .getByRole('link', { name: 'Preview job post' })
    .getAttribute('href')
  expect((await mia.request.get(preview!)).status()).toBe(200)
  await mia.getByLabel('Job title').fill('Chef')
  await mia.getByRole('button', { name: 'Save changes' }).click()
  await expect(mia.getByText('Changes saved')).toBeVisible()
  await tabLinks(mia).nth(1).click()
  await mia
    .getByRole('radiogroup', { name: 'Phone' })
    .or(mia.getByRole('group', { name: 'Phone' }))
    .getByText('Required')
    .click()
  await expect(mia.getByText('Phone is now required')).toBeVisible()
  await publishDraft(mia)
  await mia.getByRole('button', { name: 'More' }).click()
  await expect(mia.getByRole('menuitem')).toHaveText(['Duplicate job'])
  await mia.keyboard.press('Escape')

  // The link in the sidebar goes to the applicants for everyone else.
  await mia.goto('/dashboard')
  await expect(
    mia.getByRole('heading', { name: 'No interviews coming up' }),
  ).toBeVisible()
  await expect(mia.getByText('waiting for a first look')).toHaveCount(0)
  await mia
    .getByRole('navigation', { name: 'Your jobs' })
    .getByRole('link', { name: 'Chef' })
    .click()
  await expect(mia).toHaveURL(new RegExp(`${details}$`))
  await expect(mia.getByLabel('Job title')).toHaveValue('Chef')

  await mia
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Jobs' })
    .click()
  const row = mia.getByRole('row', { name: /Chef/ })
  await expect(row.getByText('Not shown for your role')).toHaveCount(4)
  await expect(row.getByRole('link', { name: /^Review/ })).toHaveCount(0)
  await expect(mia.getByText('1 open job', { exact: true })).toBeVisible()
  await expect(mia.getByText("You're all caught up")).toHaveCount(0)

  for (const path of [application, candidate]) {
    expect((await mia.goto(path))?.status(), path).toBe(404)
    await expect(
      mia.getByRole('heading', { name: 'Page not found' }),
    ).toBeVisible()
  }
  expect((await mia.request.get(resume)).status()).toBe(404)
  await mia.goto('/dashboard/candidates')
  await expect(mia.getByText('No candidates yet')).toBeVisible()
  await expect(
    mia.getByText(
      'You see the people who apply to a job when your role on it includes candidates.',
    ),
  ).toBeVisible()
  await mia.goto('/dashboard/reports')
  await expect(mia.getByRole('option', { name: 'Chef' })).toHaveCount(0)
  await expect(
    mia.getByRole('heading', { name: 'Reports', exact: true }),
  ).toBeVisible()

  await mia.goto('/dashboard/notifications')
  await expect(
    mia.getByText(
      'For the jobs whose hiring team you are on, if you can see their candidates.',
    ),
  ).toBeVisible()

  // Jobs with numbers come first, in both directions.
  await createBoard(page, 'Waiter', {})
  await publishDraft(page)
  await shareJobs('Word Smith')
  await mia.goto('/dashboard/jobs')
  await expect(mia.getByText("You're all caught up")).toBeVisible()
  const titles = mia.getByRole('rowheader')
  for (const direction of ['descending', 'ascending']) {
    await expect(
      mia.getByRole('columnheader', { name: 'Applied' }),
    ).toHaveAttribute('aria-sort', direction)
    await expect(titles).toHaveText([/Waiter/, /Chef/])
    await mia.getByRole('button', { name: 'Applied' }).click()
  }
  expect(
    (await mia.goto(board.replace('applicants', 'nothing')))?.status(),
  ).toBe(404)
  await expect(
    mia.getByRole('heading', { name: 'Page not found' }),
  ).toBeVisible()
  await expect(mia.getByRole('heading', { name: 'Chef' })).toHaveCount(0)
})

test('lowering your own role ends on a tab that you still have', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Step Down')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await shareJobs('Step Down')
  const lower = async (role: string) => {
    await mia.getByRole('button', { name: /^Hiring team of / }).click()
    await mia.getByRole('combobox', { name: 'Role of Mia Mate' }).click()
    await mia.getByRole('option', { name: role }).click()
    await expect(
      mia.getByText(`Mia Mate now has the role ${role}`, { exact: true }),
    ).toBeVisible()
    await mia.keyboard.press('Escape')
  }
  for (const [from, role, to] of [
    ['details', 'Can review', 'applicants'],
    ['applicants', 'Can create', 'details'],
  ] as const) {
    await setRole('Step Down', 'full_access')
    await mia.goto(board.replace('applicants', from))
    await expect(tabLinks(mia)).toHaveCount(5)
    await lower(role)
    await expect(mia).toHaveURL(new RegExp(`/${to}$`))
    await expect(
      to === 'details'
        ? mia.getByLabel('Job title')
        : mia.getByRole('link', { name: 'Ann One' }),
    ).toBeVisible()
    await expect(mia.getByText('Something went wrong')).toHaveCount(0)
  }

  // Someone else lowers it while Mia types.
  await setRole('Step Down', 'full_access')
  await mia.goto(board.replace('applicants', 'details'))
  await mia.getByLabel('Job title').fill('Chef')
  await setRole('Step Down', 'can_review')
  await mia.getByRole('button', { name: 'Save changes' }).click()
  await expect(refusal(mia)).toBeVisible()
  await expect(mia).toHaveURL(new RegExp(`${board}$`))
  await expect(mia.getByRole('heading', { name: 'Cook' })).toBeVisible()
})

test('an open application goes away when the role no longer shows candidates', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Eyes Shut')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await shareJobs('Eyes Shut')
  const gone = async (
    what: string,
    message = `This ${what} does not exist.`,
  ) => {
    // Beside each other: the page does not take the message with it.
    const title = mia.getByRole('heading', { name: 'Page not found' })
    await expect(title).toBeVisible()
    await expect(title).toBeFocused()
    await expect(
      mia.locator('[data-sonner-toast]').getByText(message),
    ).toBeVisible()
    await expect(mia.getByRole('dialog')).toHaveCount(0)
    await expect(
      mia.getByRole('main').getByText('Ann One', { exact: true }),
    ).toHaveCount(0)
    await expect(mia.getByRole('navigation', { name: 'Main' })).toBeVisible()
  }
  const open = async () => {
    await setRole('Eyes Shut', 'can_hire')
    await mia.goto(board)
    await mia.getByRole('link', { name: 'Ann One' }).click()
    await expect(mia.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  }

  // A button, a form on the page, and one in a dialog.
  await open()
  await setRole('Eyes Shut', 'can_create')
  await mia.getByRole('button', { name: 'Mark withdrawn' }).click()
  await gone('application')

  await open()
  await openStage(mia, 'Applied')
  await mia.getByText('Strong yes', { exact: true }).click()
  await expect(mia.getByText('Draft saved')).toBeVisible()
  await setRole('Eyes Shut', 'can_create')
  await mia.getByRole('button', { name: 'Submit review' }).click()
  await gone('application')

  await open()
  await openTab(mia, 'Notes')
  await mia.getByLabel('Add a note').fill('Looks good')
  await setRole('Eyes Shut', 'can_create')
  await mia.getByRole('button', { name: 'Add note' }).click()
  await gone('application')

  await open()
  await openTab(mia, 'Notes')
  await mia.getByLabel('Add a note').fill('Looks good')
  await mia.getByRole('button', { name: 'Add note' }).click()
  await mia.getByRole('button', { name: 'Edit note' }).click()
  await setRole('Eyes Shut', 'can_create')
  await mia.getByRole('button', { name: 'Save', exact: true }).click()
  await gone('application', 'You can only edit your own notes.')

  await open()
  await mia.getByRole('button', { name: 'Send email' }).click()
  await composer(mia).getByLabel('Subject').fill('Hi')
  await composer(mia).getByLabel('Message').fill('Hello')
  await setRole('Eyes Shut', 'can_create')
  await composer(mia).getByRole('button', { name: 'Send' }).click()
  await gone('application')

  // The browser keeps nothing of them, and shows them again with the role.
  await mia.getByRole('link', { name: 'Go to Jobs' }).click()
  await expect(
    mia.getByRole('heading', { name: 'Jobs', exact: true }),
  ).toBeVisible()
  await mia.goBack()
  await expect(
    mia.getByRole('heading', { name: 'Page not found' }),
  ).toBeVisible()
  await mia.getByRole('link', { name: 'Go to Jobs' }).click()
  await expect(
    mia.getByRole('heading', { name: 'Jobs', exact: true }),
  ).toBeVisible()
  await setRole('Eyes Shut', 'can_hire')
  await mia.goBack()
  await expect(mia.getByRole('heading', { name: 'Ann One' })).toBeVisible()

  await mia.getByRole('link', { name: /see all applications/ }).click()
  await mia.getByRole('button', { name: 'Edit details' }).click()
  const dialog = mia.getByRole('dialog')
  await dialog.getByLabel('Phone').fill('123')
  await setRole('Eyes Shut', 'can_create')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await gone('candidate')
})

test('an open job goes away for someone who was taken off it', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000)
  await signUpWithCompany(page, 'Olga Owner', 'Off Board')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two'],
  })
  await publishDraft(page)
  await page.goto(board.replace('applicants', 'form'))
  for (const question of ['Why us?', 'Why now?']) {
    await page.getByRole('button', { name: 'Add question' }).click()
    await page.getByLabel('Question', { exact: true }).fill(question)
    await page.getByRole('button', { name: 'Add question' }).click()
    await expect(page.getByText('Question added.')).toBeVisible()
  }
  const draft = await createBoard(page, 'Waiter', { Applied: ['Cam Three'] })
  const closed = await createBoard(page, 'Runner', { Applied: ['Dan Four'] })
  await queryDatabase(
    'open',
    `update job set status = 'closed' where id = $1`,
    [closed.split('/')[3]!],
  )
  const takeOff = () =>
    queryDatabase(
      'open',
      `delete from job_member using "user"
       where "user".id = user_id and name = 'Mia Mate' and organization_id =
         (select id from organization where name = 'Off Board')`,
      [],
    )

  // Without the mouse: resting on a link can already reload the job.
  const follow = (link: Locator) => link.press('Enter')
  const button = (name: string | RegExp) => () =>
    mia.getByRole('button', { name }).first().click()
  const item = (name: string) => () =>
    mia.getByRole('menuitem', { name }).click()
  const inDialog = (name: string) => () =>
    mia
      .getByRole('dialog')
      .or(mia.getByRole('alertdialog'))
      .getByRole('button', { name, exact: true })
      .click()
  const fill = (label: string, text: string) => () =>
    mia.getByLabel(label, { exact: true }).fill(text)
  const noJob = 'This job does not exist.'
  const noPerson = 'This application does not exist.'
  type Case = {
    what: string
    at: string
    before?: (() => Promise<unknown>)[]
    act: () => Promise<unknown>
    message?: string
  }
  const table = `${board}?view=table`
  const details = board.replace('applicants', 'details')
  const stages = board.replace('applicants', 'stages')
  const form = board.replace('applicants', 'form')
  const cases: Case[] = [
    {
      what: 'coming back to the browser tab',
      at: board,
      act: () =>
        mia.evaluate(() => window.dispatchEvent(new Event('visibilitychange'))),
    },
    {
      what: 'move a card',
      at: board,
      before: [button('Move Ann One')],
      act: item('Screening'),
      message: noPerson,
    },
    {
      what: 'reject from a card',
      at: board,
      before: [button('Move Ann One')],
      act: item('Reject'),
      message: noPerson,
    },
    { what: 'show the table', at: board, act: button('Table') },
    {
      what: 'edit a stage from the board',
      at: board,
      act: () => follow(mia.getByRole('link', { name: 'Edit Screening' })),
    },
    {
      what: 'open another stage in the table',
      at: table,
      act: () => follow(mia.getByRole('link', { name: /^Screening/ })),
    },
    {
      what: 'search in the table',
      at: table,
      act: fill('Search by name or email', 'Ann'),
    },
    {
      what: 'move from a row',
      at: table,
      before: [button(/stage of Ann One/i)],
      act: item('Screening'),
      message: noPerson,
    },
    {
      what: 'move several people',
      at: table,
      before: [
        () => mia.getByRole('checkbox', { name: /Ann One/ }).check(),
        button('Move to…'),
      ],
      act: item('Screening'),
      message: noPerson,
    },
    {
      what: 'add a candidate',
      at: board,
      before: [
        button('Add candidate'),
        fill('Full name', 'Dee Four'),
        fill('Email', 'dee@example.com'),
      ],
      act: inDialog('Add candidate'),
      message: 'You can no longer add people to this job.',
    },
    { what: 'open the team', at: board, act: button(/^Hiring team of /) },
    {
      what: 'change the team',
      at: board,
      before: [
        button(/^Hiring team of /),
        () => mia.getByRole('combobox', { name: 'Role of Mia Mate' }).click(),
      ],
      act: () => mia.getByRole('option', { name: 'Can hire' }).click(),
      message: noJob,
    },
    {
      what: 'duplicate',
      at: board,
      before: [button('More')],
      act: item('Duplicate job'),
      message: noJob,
    },
    ...['Close job', 'Archive job'].map((name) => ({
      what: name,
      at: board,
      before: [button('More'), item(name)],
      act: inDialog(name),
      message: noJob,
    })),
    {
      what: 'reopen',
      at: closed,
      before: [button('More')],
      act: item('Reopen job'),
      message: noJob,
    },
    { what: 'publish', at: draft, act: button('Publish job'), message: noJob },
    {
      what: 'save the details',
      at: details,
      before: [fill('Job title', 'Chef')],
      act: button('Save changes'),
      message: noJob,
    },
    {
      what: 'open another tab',
      at: details,
      act: () => follow(tabLinks(mia).last()),
    },
    {
      what: 'add a stage',
      at: stages,
      before: [button('Add stage'), fill('Name of the new stage', 'Test')],
      act: button('Add stage'),
      message: noJob,
    },
    {
      what: 'rename a stage',
      at: stages,
      before: [button('Rename Screening'), fill('Stage name', 'Test')],
      act: button('Save name'),
      message: 'This stage does not exist.',
    },
    {
      what: 'move a stage',
      at: stages,
      act: button('Move Screening down'),
      message: noJob,
    },
    {
      what: 'delete a stage',
      at: stages,
      act: button('Delete Screening'),
      message: noJob,
    },
    {
      what: 'change a standard field',
      at: form,
      act: () =>
        mia
          .getByRole('radiogroup', { name: 'Phone' })
          .or(mia.getByRole('group', { name: 'Phone' }))
          .getByText('Required')
          .click(),
      message: noJob,
    },
    {
      what: 'add a question',
      at: form,
      before: [button('Add question'), fill('Question', 'Why not?')],
      act: button('Add question'),
      message: noJob,
    },
    {
      what: 'change a question',
      at: form,
      before: [button('Edit: Why us?'), fill('Question', 'Why not?')],
      act: button('Save question'),
      message: noJob,
    },
    {
      what: 'move a question',
      at: form,
      act: button('Move down: Why us?'),
      message: noJob,
    },
    {
      what: 'delete a question',
      at: form,
      before: [button('Delete: Why us?')],
      act: inDialog('Delete'),
    },
  ]
  for (const { what, at, before = [], act, message } of cases) {
    await test.step(what, async () => {
      await shareJobs('Off Board')
      // Then nothing but the action itself can reload the job.
      await mia.goto(at, { waitUntil: 'networkidle' })
      await expect(
        mia.getByRole('heading', { name: /^(Cook|Waiter|Runner)$/ }),
      ).toBeVisible()
      for (const step of before) await step()
      await takeOff()
      await act()
      const title = mia.getByRole('heading', { name: 'Page not found' })
      // Within a moment, not after trying again for seconds.
      await expect(title).toBeVisible({ timeout: 3000 })
      await expect(title).toBeFocused()
      await expect(mia.getByRole('navigation', { name: 'Main' })).toBeVisible()
      await expect(mia.getByRole('heading', { name: 'Cook' })).toHaveCount(0)
      await expect(mia.getByText('The board is empty')).toHaveCount(0)
      if (message) {
        await expect(
          mia.locator('[data-sonner-toast]').getByText(message),
        ).toBeVisible()
      }
    })
  }
  const added = await queryDatabase(
    'open',
    `select candidate.id from candidate
     join organization on organization.id = organization_id
     where organization.name = 'Off Board' and email = 'dee@example.com'`,
    [],
  )
  expect(added).toHaveLength(0)
})
