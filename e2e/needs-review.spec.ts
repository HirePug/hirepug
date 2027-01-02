import type { Page } from '@playwright/test'
import {
  addTeammate,
  comeBack,
  createDraft,
  expect,
  holdReload,
  holdSending,
  queryDatabase,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const path = '/dashboard/candidates/needs-review'
const chooseOne = 'Choose an application.'

const toReview = (page: Page) => page.getByRole('main').locator('ol > li[id]')
const attachIn = (page: Page, subject: string) =>
  toReview(page)
    .filter({ hasText: subject })
    .getByRole('button', { name: 'Attach' })
const dialogOf = (page: Page) => {
  const dialog = page.getByRole('dialog')
  return {
    dialog,
    choices: dialog.getByRole('radio'),
    submit: dialog.getByRole('button', { name: 'Attach email' }),
    error: dialog.getByRole('alert'),
  }
}

/** A company with someone who applied to each of these jobs, and with emails of
 * that person under "Needs review". Ends on the list. */
async function openList(
  page: Page,
  company: string,
  jobs: string[],
  subjects: string[],
  name = 'Ann One',
) {
  await signUpWithCompany(page, 'Olga Owner', company)
  for (const job of jobs) await createDraft(page, job, 'Work')
  await queryDatabase(
    'open',
    `with person as (
       insert into candidate (organization_id, full_name, email)
       select id, $2, 'someone@example.com' from organization where name = $1
       returning id, organization_id, full_name, email
     ), applied as (
       insert into application
         (organization_id, job_id, candidate_id, stage_id, origin)
       select person.organization_id, job.id, person.id, stage.id, 'sourced'
       from person join job using (organization_id)
       join stage on stage.job_id = job.id and stage.name = 'Applied'
     )
     insert into email_message
       (organization_id, candidate_id, direction, "to", status, from_name,
        from_address, subject, body, created_at)
     select organization_id, person.id, 'in', '', 'sent', full_name, email,
       subject, 'Hi', now() - interval '1 minute' * position
     from person, json_array_elements_text($3::json)
       with ordinality as t (subject, position)`,
    [company, name, JSON.stringify(subjects)],
  )
  await page.goto(path)
  await expect(toReview(page)).toHaveCount(subjects.length)
}

const deleteApplication = (company: string, job: string) =>
  queryDatabase(
    'open',
    `delete from application using job, organization
     where job.id = job_id and organization.id = job.organization_id
       and organization.name = $1 and job.title = $2`,
    [company, job],
  )

/** The job of the application that has an email. */
const jobWith = async (company: string, subject: string) =>
  (
    await queryDatabase<{ title: string }>(
      'open',
      `select job.title from email_message
       join application on application.id = application_id
       join job on job.id = job_id
       join organization on organization.id = job.organization_id
       where organization.name = $1 and email_message.subject = $2`,
      [company, subject],
    )
  ).map(({ title }) => title)

test('an email that was dealt with closes its dialog, also when opened again', async ({
  page,
}) => {
  const company = 'Reopened Letters'
  await openList(page, company, ['Baker'], ['First', 'Second', 'Third', 'Last'])
  const { dialog, submit } = dialogOf(page)

  // It opens again while the email is sent.
  const sending = await holdSending(page)
  await attachIn(page, 'First').click()
  await submit.click()
  await expect(submit).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await attachIn(page, 'First').click()
  await expect(submit).toBeEnabled()
  sending.release()
  await expect(page.getByText('Attached to Baker')).toBeVisible()
  await expect(dialog).toHaveCount(0)
  await expect(toReview(page)).toHaveCount(3)
  await expect(toReview(page).first()).toBeFocused()
  await page.unrouteAll({ behavior: 'wait' })

  // While the list loads, with the email still on it.
  const loadAgain = await holdReload(page)
  await attachIn(page, 'Second').click()
  await submit.click()
  await expect(dialog).toHaveCount(0)
  await attachIn(page, 'Second').click()
  await expect(dialog).toBeVisible()
  loadAgain()
  await expect(toReview(page)).toHaveCount(2)
  await expect(dialog).toHaveCount(0)
  await expect(toReview(page).first()).toBeFocused()
  await page.unrouteAll({ behavior: 'wait' })

  // A teammate was faster.
  const late = await holdSending(page)
  await attachIn(page, 'Third').click()
  await submit.click()
  await expect(submit).toBeDisabled()
  await page.keyboard.press('Escape')
  await attachIn(page, 'Third').click()
  await queryDatabase(
    'open',
    `delete from email_message using organization
     where organization.id = organization_id and name = $1 and subject = 'Third'`,
    [company],
  )
  late.release()
  await expect(
    page.getByText('This email is no longer on the list.'),
  ).toBeVisible()
  await expect(dialog).toHaveCount(0)
  await expect(toReview(page)).toHaveCount(1)
  await expect(toReview(page).first()).toBeFocused()
})

test('a dialog that was opened again stays when the first try is lost', async ({
  page,
}) => {
  const company = 'Resent Letters'
  await openList(page, company, ['Baker', 'Miller'], ['First'])
  const { dialog, choices, submit, error } = dialogOf(page)
  const baker = dialog.getByRole('radio', { name: 'Baker' })
  const sending = await holdSending(page)
  await attachIn(page, 'First').click()
  await dialog.getByRole('radio', { name: 'Miller' }).check()
  await submit.click()
  await expect(submit).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await attachIn(page, 'First').click()
  await expect(choices).toHaveCount(2)
  await baker.check()
  sending.fail()
  await expect(page.getByText('could not be reached')).toBeVisible()
  await expect(baker).toBeChecked()
  await expect(error).toHaveCount(0)
  await page.unrouteAll({ behavior: 'wait' })
  await submit.click()
  await expect(page.getByText('Attached to Baker')).toBeVisible()
  await expect(dialog).toHaveCount(0)
  expect(await jobWith(company, 'First')).toEqual(['Baker'])
})

test('an application that is gone leaves the dialog', async ({ page }) => {
  const company = 'Vanished Letters'
  await openList(
    page,
    company,
    ['Baker', 'Miller', 'Grocer'],
    ['First', 'Second'],
  )
  const { dialog, choices, submit, error } = dialogOf(page)
  const choice = (name: string) => dialog.getByRole('radio', { name })
  const gone = 'This application does not exist.'
  const expectFocusInside = () =>
    expect
      .poll(() =>
        dialog.evaluate((box) => box.contains(document.activeElement)),
      )
      .toBe(true)

  // Of three. Nothing to send again before the others are there.
  await attachIn(page, 'First').click()
  await expect(choices).toHaveCount(3)
  await submit.click()
  await expect(error).toHaveText(chooseOne)
  await expect(choices.first()).toBeFocused()
  await choice('Miller').check()
  await deleteApplication(company, 'Miller')
  const loadAgain = await holdReload(page)
  const answered = page.waitForResponse(
    (response) => response.request().method() === 'POST',
  )
  const reload = page.waitForRequest(
    (request) =>
      request.method() === 'GET' && request.url().includes('/_serverFn/'),
  )
  await submit.click()
  await answered
  await reload
  await expect(submit).toBeDisabled()
  await expect(error).toHaveCount(0)
  loadAgain()
  await expect(error).toHaveText(gone)
  await expect(choices).toHaveCount(2)
  await expect(choice('Miller')).toHaveCount(0)
  await expect(dialog.getByRole('radio', { checked: true })).toHaveCount(0)
  await expect(submit).toBeFocused()
  await page.unrouteAll({ behavior: 'wait' })
  await choice('Grocer').check()
  await expect(error).toHaveCount(0)
  await submit.click()
  await expect(page.getByText('Attached to Grocer')).toBeVisible()
  expect(await jobWith(company, 'First')).toEqual(['Grocer'])

  // Of two. The one that is left is not chosen for them.
  await attachIn(page, 'Second').click()
  await choice('Baker').check()
  await deleteApplication(company, 'Baker')
  await submit.click()
  await expect(error).toHaveText(gone)
  await expect(choices).toHaveCount(1)
  await expect(choice('Grocer')).not.toBeChecked()
  await expectFocusInside()
  await submit.click()
  await expect(error).toHaveText(chooseOne)
  await expect(choice('Grocer')).toBeFocused()
  await page.keyboard.press('Escape')

  // The only one, which is chosen from the start.
  await attachIn(page, 'Second').click()
  await expect(choice('Grocer')).toBeChecked()
  await deleteApplication(company, 'Grocer')
  await submit.click()
  await expect(dialog).toContainText(
    'Ann One has no application to attach it to, so you can only discard this email.',
  )
  await expect(choices).toHaveCount(0)
  await expect(error).toHaveCount(0)
  // One below the text, and the one in the corner.
  await expect(dialog.getByRole('button')).toHaveText(['Close', 'Close'])
  await expectFocusInside()
})

test('the buttons stay in view below long applications on a phone', async ({
  page,
}) => {
  const long = 'Donaudampfschifffahrt'.repeat(6)
  const jobs = ['A', 'B', 'C'].map((letter) => (letter + long).slice(0, 120))
  await openList(
    page,
    'Lengthy Letters',
    jobs,
    ['Rindfleischetikettierung '.repeat(8).trim()],
    'Wolfeschlegelsteinhausenbergerdorffsso',
  )
  await page.setViewportSize({ width: 375, height: 667 })
  await attachIn(page, 'Rindfleisch').click()
  const { dialog, choices, submit, error } = dialogOf(page)
  const expectButton = async () => {
    await expect(submit).toBeInViewport({ ratio: 0.99 })
    await submit.click({ trial: true })
  }
  const scrollTo = (end: boolean) =>
    dialog.evaluate((box, toEnd) => {
      box.scrollTop = toEnd ? box.scrollHeight : 0
    }, end)
  /** All of an application is in the dialog, with nothing over it. */
  const expectUncovered = (index: number) =>
    expect
      .poll(() =>
        choices.nth(index).evaluate((radio) => {
          const row = radio.closest('label')!
          const { left, width, top, bottom } = row.getBoundingClientRect()
          return [top + 2, (top + bottom) / 2, bottom - 2].every((y) =>
            row.contains(document.elementFromPoint(left + width / 2, y)),
          )
        }),
      )
      .toBe(true)

  await expect(choices).toHaveCount(3)
  await expect(choices.first()).toBeFocused()
  expect(await dialog.evaluate((box) => box.scrollTop)).toBe(0)
  await expectButton()
  await scrollTo(true)
  await expectButton()
  await expectUncovered(2)
  await submit.click()
  await expect(error).toHaveText(chooseOne)
  await expect(error).toBeInViewport({ ratio: 0.99 })
  await expect(choices.first()).toBeFocused()
  await expectButton()
  await expectUncovered(0)
  for (const [key, index] of [
    ['ArrowDown', 1],
    ['ArrowDown', 2],
    ['ArrowUp', 1],
    ['ArrowUp', 0],
  ] as const) {
    await page.keyboard.press(key)
    await expect(choices.nth(index)).toBeFocused()
    await expectUncovered(index)
    await expectButton()
  }
  for (const end of [false, true]) {
    await scrollTo(end)
    await expectButton()
  }
  await expectUncovered(2)
  expect(
    await dialog.evaluate((box) => [
      box.scrollWidth <= box.clientWidth,
      document.documentElement.scrollWidth <= window.innerWidth,
    ]),
  ).toEqual([true, true])

  // Below a longer error, back from the buttons with the keyboard.
  await choices.nth(1).check()
  const sending = await holdSending(page)
  sending.fail()
  await submit.click()
  await expect(error).toContainText('could not be reached')
  const cancel = dialog.getByRole('button', { name: 'Cancel' })
  for (const top of [0, 100]) {
    await cancel.focus()
    await dialog.evaluate((box, to) => {
      box.scrollTop = to
    }, top)
    await page.keyboard.press('Shift+Tab')
    await expect(choices.nth(1)).toBeFocused()
    await expectUncovered(1)
  }
})

test('a member cannot discard an email that needs review', async ({
  page,
  browser,
}) => {
  await openList(page, 'Guarded Letters', ['Baker'], ['First'])
  const member = await addTeammate(page, browser, 'Mia Member')
  await page.goto(path)
  const elsewhere = await page.context().newPage()
  let refused: number | undefined
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'GET') return route.continue()
    const {
      cookie: _,
      'x-page-person': __,
      ...headers
    } = await route.request().allHeaders()
    const answer = await member.request.post(route.request().url(), {
      headers: Object.fromEntries(
        Object.entries(headers).filter(([name]) => !name.startsWith(':')),
      ),
      data: route.request().postData()!,
    })
    refused = answer.status()
    await elsewhere.goto(path)
    await expect(toReview(elsewhere)).toHaveCount(1)
    await route.continue()
  })
  await toReview(page).getByRole('button', { name: 'Discard' }).click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Discard' })
    .click()
  await expect(page.getByText('Email discarded')).toBeVisible()
  expect(refused).toBe(403)
  await expect(page.getByText('No emails to review')).toBeVisible()
})

test('the focus stays on Candidates when a teammate deals with the last email', async ({
  page,
}) => {
  const company = 'Last Letter'
  await openList(page, company, ['Baker'], ['Only'])
  const link = page.getByRole('link', { name: '1 email needs review' })
  const search = page.getByLabel('Search by name or email')
  const title = page.getByRole('heading', { name: 'Candidates', level: 1 })
  for (const place of [link, search]) {
    await page.goto('/dashboard/candidates')
    await page.waitForLoadState('networkidle')
    await place.focus()
    await queryDatabase(
      'open',
      `delete from email_message using organization
       where organization.id = organization_id and name = $1`,
      [company],
    )
    // Back in this window, the page asks again.
    await page.evaluate(() =>
      window.dispatchEvent(new Event('visibilitychange')),
    )
    await expect(link).toHaveCount(0)
    if (place === search) {
      await expect(search).toBeFocused()
      continue
    }
    await expect(title).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: 'Export CSV' })).toBeFocused()
    await queryDatabase(
      'open',
      `insert into email_message
         (organization_id, candidate_id, direction, "to", status, from_address,
          subject, body)
       select organization_id, candidate.id, 'in', '', 'sent', 'a@example.com',
         'Again', 'Hi'
       from candidate join organization on organization.id = organization_id
       where organization.name = $1 and full_name = 'Ann One'`,
      [company],
    )
  }
})

test('the focus stays on Candidates when the right to manage is lost', async ({
  page,
}) => {
  const company = 'Former Letters'
  await openList(page, company, ['Baker'], ['Only'])
  await shareJobs(company)
  const giveRole = (role: string) =>
    queryDatabase(
      'open',
      `update member set role = $2 from organization
       where organization.id = organization_id and name = $1`,
      [company, role],
    )
  const link = page.getByRole('link', { name: '1 email needs review' })
  const search = page.getByLabel('Search by name or email')
  const title = page.getByRole('heading', { name: 'Candidates', level: 1 })
  for (const place of [link, search]) {
    await giveRole('admin')
    await page.clock.setFixedTime(Date.now())
    await page.goto('/dashboard/candidates')
    await page.waitForLoadState('networkidle')
    await place.focus()
    await expect(link).toBeVisible()
    await giveRole('member')
    // The page asks again who it is for after a minute.
    await page.clock.setFixedTime(Date.now() + 61_000)
    await comeBack(page)
    await expect(link).toHaveCount(0)
    await expect(
      page.getByRole('link', { name: 'Recently deleted' }),
    ).toHaveCount(0)
    if (place === search) {
      await expect(search).toBeFocused()
      continue
    }
    await expect(title).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(
      page.getByRole('button', { name: 'Jobs', exact: true }),
    ).toBeFocused()
  }
})
