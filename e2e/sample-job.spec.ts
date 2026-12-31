import AxeBuilder from '@axe-core/playwright'
import type { Page, Request } from '@playwright/test'
import {
  addTeammate,
  createDraft,
  expect,
  openTab,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const title = 'Sample job: Office Manager'
const column = (page: Page, name: string) => page.getByRole('region', { name })
const button = (page: Page, name: string) =>
  page.getByRole('main').getByRole('button', { name, exact: true })
const sampleLink = (page: Page) =>
  page.getByRole('link', { name: /^Open the sample job/ })
const notice = (page: Page) =>
  page.getByRole('region', { name: 'About this sample job' })
const remove = (page: Page) => button(page, 'Remove sample data')
const heading = (page: Page, name: string) =>
  page.getByRole('heading', { name, exact: true, level: 1 })
const toast = (page: Page, text: string) =>
  page.locator('[data-sonner-toast]').getByText(text)

/** Signs up, and opens the board of the sample job from Home. */
async function openSample(page: Page, company: string) {
  await signUpWithCompany(page, 'Olga Owner', company, { sample: true })
  await sampleLink(page).click()
  await expect(heading(page, title)).toBeVisible()
  await expect(column(page, 'Applied 2')).toBeVisible()
}

const setRole = (company: string, name: string, role: string) =>
  queryDatabase(
    'open',
    `update member set role = $3 from organization, "user"
     where organization.id = organization_id and organization.name = $1
     and "user".id = user_id and "user".name = $2`,
    [company, name, role],
  )

test('a new company looks around in its sample job', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Sample Tour', { sample: true })
  const list = page.getByRole('region', { name: 'Get started' })
  await expect(list.getByText('0 of 4 done')).toBeVisible()
  await expect(list).toContainText(
    'Want to look around first? Open the sample job.',
  )
  await sampleLink(page).click()
  await expect(page).toHaveURL(/\/applicants$/)
  await expect(notice(page)).toContainText(
    'This is a sample job with made-up candidates. Try anything: they never get an email, and they do not count in reports or exports.',
  )
  await expect(column(page, 'Applied 2')).toContainText('Amara Okafor')
  await expect(column(page, 'Applied 2')).toContainText('Liam Weber')
  await expect(column(page, 'Interview 1')).toContainText('Sofia Rossi')
  await expect(column(page, 'Offer 1')).toContainText('Kenji Tanaka')

  await page.getByRole('button', { name: 'Move Amara Okafor' }).click()
  await page.getByRole('menuitem', { name: 'Screening' }).click()
  await expect(column(page, 'Screening 1')).toContainText('Amara Okafor')
  await button(page, 'Undo').click()
  await expect(column(page, 'Applied 2')).toContainText('Amara Okafor')

  await page.getByRole('link', { name: 'Sofia Rossi' }).click()
  await expect(
    page.getByText('Olga Owner added Sofia Rossi (LinkedIn)'),
  ).toBeVisible()
  await openTab(page, 'Notes')
  await page.getByRole('textbox', { name: /note/i }).fill('A warm welcome')
  await button(page, 'Add note').click()
  await expect(
    page.getByRole('listitem').filter({ hasText: 'A warm welcome' }),
  ).toBeVisible()
})

test('Jobs keeps its first page until there is a real job', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Sample First', { sample: true })
  await page.getByRole('link', { name: 'Jobs', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Post your first job' }),
  ).toBeVisible()
  await sampleLink(page).click()
  await expect(column(page, 'Applied 2')).toBeVisible()

  await createDraft(page, 'Cook', 'Work')
  await page.getByRole('link', { name: 'All jobs' }).click()
  await page.getByRole('link', { name: 'Draft', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Cook' })).toBeVisible()
  await expect(
    page.getByRole('link', { name: title, exact: true }),
  ).toBeVisible()
  await expect(sampleLink(page)).toHaveCount(0)
})

test('nobody is added, emailed or exported', async ({ page }) => {
  test.slow()
  await openSample(page, 'Sample Limits')
  await expect(button(page, 'More')).toBeVisible()
  await expect(button(page, 'Publish job')).toHaveCount(0)
  await expect(button(page, 'Add candidate')).toHaveCount(0)

  const noEmailChoice = async () => {
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('You can re-qualify them later.')
    await expect(dialog.getByRole('checkbox')).toHaveCount(0)
    await expect(dialog).not.toContainText(/email/i)
  }
  await button(page, 'Table').click()
  await page.getByLabel('Select all on this page').check()
  await expect(page.getByRole('button', { name: /^Export/ })).toHaveCount(0)
  await button(page, 'Reject…').click()
  await noEmailChoice()
  await page.keyboard.press('Escape')

  await page.getByRole('link', { name: 'Liam Weber' }).click()
  await expect(heading(page, 'Liam Weber')).toBeVisible()
  await expect(button(page, 'Mark hired')).toBeVisible()
  await expect(button(page, 'Send email')).toHaveCount(0)
  await openTab(page, 'Emails')
  await expect(page.getByRole('tabpanel', { name: 'Emails' })).toHaveText(
    'Sample candidates never get emails.',
  )
  await openTab(page, 'Activity')
  await button(page, 'Reject…').click()
  await noEmailChoice()
  await page.keyboard.press('Escape')

  await button(page, 'Add interview').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Date', { exact: true }).fill('2099-01-05')
  await dialog.getByLabel('Start time').fill('10:00')
  await dialog
    .getByLabel(
      'Email the interviewers, with a calendar file. Sample candidates never get emails.',
    )
    .check()
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(toast(page, 'Interview saved')).toBeVisible()
  await button(page, 'Cancel interview').click()
  await expect(page.getByRole('alertdialog')).toContainText(
    'The interviewers get an email that takes it out of their calendars.',
  )
  await page.keyboard.press('Escape')

  // An empty board says why there is no button.
  await queryDatabase(
    'open',
    `update application set status = 'rejected' from job, organization
     where job.id = job_id and organization.id = job.organization_id
     and organization.name = $1`,
    ['Sample Limits'],
  )
  await page.getByRole('main').getByRole('link', { name: title }).click()
  await button(page, 'Board').click()
  await expect(
    page.getByText('This is a sample job, so nobody can be added to it.'),
  ).toBeVisible()
  await expect(button(page, 'Add candidate')).toHaveCount(0)

  await page.getByRole('link', { name: 'Details', exact: true }).click()
  await expect(notice(page)).toBeVisible()
  await expect(page.getByText(/until you publish it/)).toHaveCount(0)

  await page.goto('/dashboard/candidates?status=rejected')
  await expect(page.getByText('4 candidates match')).toBeVisible()
  await expect(button(page, 'Export CSV')).toBeVisible()
  await page.goto('/dashboard/reports')
  await expect(page.getByLabel('Job', { exact: true })).toBeVisible()
  await expect(page.getByRole('option', { name: title })).toHaveCount(0)
})

test('one click removes the sample, with what is not saved in it', async ({
  page,
}) => {
  await openSample(page, 'Sample Gone')
  // Lists that are in memory by then.
  await page.getByRole('link', { name: 'Candidates', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Sofia Rossi' })).toBeVisible()
  await page.getByRole('link', { name: 'Jobs', exact: true }).click()
  await sampleLink(page).click()
  const address = page.url()
  await page.getByRole('link', { name: 'Details', exact: true }).click()
  await page.getByLabel('Job title').fill('Something else')
  await expect(page.getByText('Save your changes first.')).toBeVisible()

  // When it fails, everything stays and the button works again.
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  )
  await remove(page).click()
  await expect(page.locator('[data-sonner-toast]')).toBeVisible()
  await expect(remove(page)).toBeEnabled()
  await expect(remove(page)).toBeFocused()
  await expect(page.getByLabel('Job title')).toHaveValue('Something else')
  await page.unroute('**/_serverFn/**')

  await remove(page).click()
  await expect(toast(page, 'Sample data removed')).toBeVisible()
  await expect(page).toHaveURL('/dashboard/jobs')
  await expect(
    page.getByRole('heading', { name: 'Post your first job' }),
  ).toBeVisible()
  await expect(heading(page, 'Jobs')).toBeFocused()
  await expect(sampleLink(page)).toHaveCount(0)

  await page.getByRole('link', { name: 'Candidates', exact: true }).click()
  await expect(page.getByText('No candidates yet')).toBeVisible()
  await page.getByRole('link', { name: 'Home', exact: true }).click()
  await expect(page.getByText('0 of 4 done')).toBeVisible()
  await expect(sampleLink(page)).toHaveCount(0)
  await page.goto(address)
  await expect(heading(page, 'Page not found')).toBeVisible()
})

test('removing it twice is no error', async ({ page }) => {
  await openSample(page, 'Sample Twice')
  const other = await page.context().newPage()
  await other.goto(page.url())
  // Its scripts load the job again, which must not be gone by then.
  await other.waitForLoadState('networkidle')
  await expect(column(other, 'Applied 2')).toBeVisible()
  await remove(page).click()
  await expect(toast(page, 'Sample data removed')).toBeVisible()
  await remove(other).click()
  await expect(toast(other, 'Sample data removed')).toBeVisible()
  await expect(other).toHaveURL('/dashboard/jobs')
})

test('leaving while it is removed keeps what is typed elsewhere', async ({
  page,
}) => {
  await openSample(page, 'Sample Leave')
  const { promise: held, resolve: release } = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'POST') await held
    await route.continue()
  })
  await remove(page).click()
  await page.getByRole('link', { name: 'All jobs' }).click()
  await expect(sampleLink(page)).toBeVisible()
  await page.getByRole('link', { name: 'New job' }).click()
  await page.getByLabel('Job title').fill('My real job')
  release()
  await expect(toast(page, 'Sample data removed')).toBeVisible()
  await expect(page.getByLabel('Job title')).toHaveValue('My real job')
  await expect(page.getByLabel('Job title')).toBeFocused()

  // The lists know that it is gone.
  await page.getByLabel('Job title').fill('')
  await page.getByRole('link', { name: 'Jobs', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Post your first job' }),
  ).toBeVisible()
  await expect(sampleLink(page)).toHaveCount(0)
})

test.describe('while it is removed', () => {
  /** The other changes on these pages all send data. */
  const isRemoval = (request: Request) =>
    request.method() === 'POST' && request.postData() === null

  /** Holds back the removal, and what the page loads meanwhile, which is then
   * from before the removal. */
  async function hold(page: Page) {
    const removal = Promise.withResolvers<void>()
    const lists = Promise.withResolvers<void>()
    let asked = 0
    let answered = 0
    await page.route('**/_serverFn/**', async (route) => {
      if (isRemoval(route.request())) await removal.promise
      if (route.request().method() === 'POST') return route.continue()
      asked++
      const response = await route.fetch()
      answered++
      await lists.promise
      await route.fulfill({ response })
    })
    return async () => {
      await expect.poll(() => asked > 0 && asked === answered).toBe(true)
      const removed = page.waitForResponse((response) =>
        isRemoval(response.request()),
      )
      removal.resolve()
      await (await removed).finished()
      // The page handles that answer before the lists arrive.
      await page.waitForTimeout(500)
      lists.resolve()
      // Or a later request is still in hand when the test ends.
      await page.unrouteAll({ behavior: 'wait' })
    }
  }

  /** The board as the first page, so that no other is in memory. */
  async function openAlone(page: Page, company: string) {
    await openSample(page, company)
    await page.reload({ waitUntil: 'networkidle' })
    return hold(page)
  }

  for (const [name, company] of [
    ['Home', 'Sample To Home'],
    ['Jobs', 'Sample To Jobs'],
    ['Candidates', 'Sample To Candidates'],
    ['Reports', 'Sample To Reports'],
  ] as const) {
    test(`leaving for ${name}, which still loads`, async ({ page }) => {
      const release = await openAlone(page, company)
      await remove(page).click()
      await page.getByRole('link', { name, exact: true }).click()
      await release()
      await expect(toast(page, 'Sample data removed')).toBeVisible()
      await expect(heading(page, name)).toBeVisible()
      await expect(sampleLink(page)).toHaveCount(0)
      await expect(page.getByText('Amara Okafor')).toHaveCount(0)
    })
  }

  test('coming back before the other page has loaded', async ({ page }) => {
    const release = await openAlone(page, 'Sample Back')
    await remove(page).click()
    await page.getByRole('link', { name: 'Candidates', exact: true }).click()
    await expect(page).toHaveURL(/candidates$/)
    await page.goBack()
    await expect(page).toHaveURL(/applicants$/)
    await release()
    await expect(toast(page, 'Sample data removed')).toBeVisible()
    await expect(heading(page, 'Jobs')).toBeVisible()
    await expect(sampleLink(page)).toHaveCount(0)
  })

  test('going to another part of the sample job', async ({ page }) => {
    const release = await openAlone(page, 'Sample Parts')
    await remove(page).click()
    await button(page, 'Table').click()
    await page.getByRole('link', { name: 'Details', exact: true }).click()
    await release()
    await expect(toast(page, 'Sample data removed')).toBeVisible()
    await expect(heading(page, 'Jobs')).toBeVisible()
    await expect(sampleLink(page)).toHaveCount(0)
  })

  test('opening one of its people', async ({ page }) => {
    const release = await openAlone(page, 'Sample Person')
    await remove(page).click()
    await page.getByRole('link', { name: 'Sofia Rossi' }).click()
    await release()
    await expect(toast(page, 'Sample data removed')).toBeVisible()
    await expect(heading(page, 'Page not found')).toBeVisible()
  })
})

test('only owners and admins can remove it', async ({ page, browser }) => {
  test.slow()
  const company = 'Sample Members'
  await openSample(page, company)
  const board = page.url()
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const link = mia.getByRole('link', { name: 'Jobs', exact: true })
  await link.click()
  await expect(
    mia.getByRole('heading', { name: 'No jobs to show yet' }),
  ).toBeVisible()
  await expect(sampleLink(mia)).toHaveCount(0)

  // As its lead.
  await queryDatabase(
    'open',
    `update job_member set user_id = "user".id from "user", organization, member
     where organization.id = job_member.organization_id
     and organization.name = $1 and member.organization_id = organization.id
     and member.user_id = "user".id and "user".name = 'Mia Mate'`,
    [company],
  )
  await mia.reload()
  await sampleLink(mia).click()
  await expect(column(mia, 'Applied 2')).toBeVisible()
  await expect(notice(mia)).toBeVisible()
  await expect(remove(mia)).toHaveCount(0)

  // The server refuses a page that still has the button.
  await setRole(company, 'Mia Mate', 'admin')
  await mia.goto(board)
  await expect(remove(mia)).toBeVisible()
  await setRole(company, 'Mia Mate', 'member')
  await remove(mia).click()
  await expect(toast(mia, 'Only owners and admins can do this.')).toBeVisible()
  await expect(remove(mia)).toHaveCount(0)
  await expect(column(mia, 'Applied 2')).toBeVisible()

  await setRole(company, 'Mia Mate', 'admin')
  await mia.reload()
  await remove(mia).click()
  await expect(toast(mia, 'Sample data removed')).toBeVisible()
})

test.describe('on HirePug Cloud', () => {
  test.use({ baseURL: 'http://localhost:3105' })

  test('it can be removed when the plan has lapsed', async ({ page }) => {
    await openSample(page, 'Sample Lapsed')
    await queryDatabase(
      'billing',
      `update subscription set trial_ends_at = now() - interval '1 minute'
       from organization where organization.id = organization_id
       and organization.name = $1`,
      ['Sample Lapsed'],
    )
    await page.reload()
    await expect(page.getByText(/read-only until a plan/)).toBeVisible()
    await remove(page).click()
    await expect(toast(page, 'Sample data removed')).toBeVisible()
  })
})

test('it fits a phone and works with the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 })
  await signUpWithCompany(page, 'Olga Owner', 'Sample Phone', { sample: true })
  const check = async () => {
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375)
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(violations).toEqual([])
  }
  await expect(sampleLink(page)).toBeVisible()
  await check()
  await page.getByRole('link', { name: 'Jobs', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Post your first job' }),
  ).toBeVisible()
  await check()
  await sampleLink(page).focus()
  await page.keyboard.press('Enter')
  await expect(notice(page)).toBeVisible()
  await check()
  await remove(page).focus()
  await page.keyboard.press('Enter')
  await expect(toast(page, 'Sample data removed')).toBeVisible()
  await expect(heading(page, 'Jobs')).toBeFocused()
})
