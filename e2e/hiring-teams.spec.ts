import {
  addCandidate,
  addTeammate,
  closeJob,
  createDraft,
  expect,
  openTab,
  publishDraft,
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
      'You see the jobs you create, and the jobs whose hiring team you are on.',
    ),
  ).toBeVisible()
  await expect(member.getByText('Post your first job')).toHaveCount(0)

  const preview = `/jobs/quiet-search/${jobId}`
  const board = `/dashboard/jobs/${jobId}/applicants`
  const pages = [job, board, application, candidate]
  for (const path of [...pages, preview]) {
    const response = await member.goto(path)
    expect(response?.status(), path).toBe(404)
    await expect(
      member.getByRole('heading', { name: 'Page not found' }),
    ).toBeVisible()
  }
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
  expect((await page.goto(address))?.status()).toBe(200)
})
