import type { Page } from '@playwright/test'
import {
  addCandidate,
  addTeammate,
  createBoard,
  drag,
  expect,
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
const jobTabs = ['applicants', 'details', 'stages', 'form']

test('Can review sees the candidates, and adds notes and evaluations', async ({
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
  const text = mia.getByText(/^Added \d+ days ago$/).first()
  const dataTransfer = await mia.evaluateHandle(() => new DataTransfer())
  await text.dispatchEvent('dragstart', { dataTransfer })
  await column.dispatchEvent('drop', { dataTransfer })

  await mia.getByRole('button', { name: 'Table' }).click()
  await expect(mia.getByRole('row', { name: /Ann One/ })).toContainText(
    'Applied',
  )
  expect(changes).toEqual([])
  await expect(mia.getByRole('checkbox')).toHaveCount(0)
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
  await mia.getByText('Strong yes', { exact: true }).click()
  await mia.getByRole('button', { name: 'Save evaluation' }).click()
  await expect(mia.getByText('Evaluation saved')).toBeVisible()
  await openTab(mia, 'Notes')
  await expect(
    mia.getByText('Only people who can see this application see these.'),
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

  // The role changed since this page was opened.
  await setRole('Look Only', 'can_hire', 'Waiter')
  await mia.reload()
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
  await dialog.getByLabel('Subject').fill('Hi')
  await dialog.getByLabel('Message').fill('Hello')
  await dialog.getByRole('button', { name: 'Send email' }).click()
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
  await expect(tabLinks(mia)).toHaveText(['Details', 'Application form'])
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
      'You get these for the jobs whose hiring team you are on, if you can see their candidates.',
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
      mia.getByText(`Mia Mate now has the role ${role}`),
    ).toBeVisible()
    await mia.keyboard.press('Escape')
  }
  for (const [from, role, to] of [
    ['details', 'Can review', 'applicants'],
    ['applicants', 'Can create', 'details'],
  ] as const) {
    await setRole('Step Down', 'full_access')
    await mia.goto(board.replace('applicants', from))
    await expect(tabLinks(mia)).toHaveCount(4)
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
    await expect(
      mia.getByRole('heading', { name: 'Page not found' }),
    ).toBeVisible()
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
  await mia.getByText('Strong yes', { exact: true }).click()
  await setRole('Eyes Shut', 'can_create')
  await mia.getByRole('button', { name: 'Save evaluation' }).click()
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
  const dialog = mia.getByRole('dialog')
  await dialog.getByLabel('Subject').fill('Hi')
  await dialog.getByLabel('Message').fill('Hello')
  await setRole('Eyes Shut', 'can_create')
  await dialog.getByRole('button', { name: 'Send email' }).click()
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
  await dialog.getByLabel('Phone').fill('123')
  await setRole('Eyes Shut', 'can_create')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await gone('candidate')
})
