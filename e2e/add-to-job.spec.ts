import type { Page } from '@playwright/test'
import {
  addCandidate,
  addTeammate,
  comeBack,
  createBoard,
  expect,
  holdReload,
  holdSending,
  openTab,
  queryDatabase,
  setStatus,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const another = (page: Page) => button(page, 'Add to another job')
const dialog = (page: Page) => page.getByRole('dialog')
const field = (page: Page) => dialog(page).getByLabel('Job', { exact: true })
const send = (page: Page) => button(page, 'Add to job')
const choices = (page: Page) => field(page).locator('option')
const chosen = (page: Page) => field(page).locator('option:checked')
const toast = (page: Page, text: string) =>
  page.locator('[data-sonner-toast]', { hasText: text })
const heading = (page: Page, name: string) =>
  page.getByRole('heading', { name, level: 1 })
const banner = (page: Page) => page.getByText('Also applied to')
const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
const jobOf = (board: string) => board.split('/')[3]!
const peopleIn = (board: string) =>
  queryDatabase('open', 'select id from application where job_id = $1', [
    jobOf(board),
  ])

/** Gives the members of a job's company a role on it, and no other. */
async function setRole(
  board: string,
  role?: 'can_hire' | 'can_review' | 'can_create',
) {
  await queryDatabase(
    'open',
    role
      ? `insert into job_member (organization_id, job_id, user_id, role)
         select organization_id, job.id, member.user_id, $2
         from job join member using (organization_id)
         where job.id = $1 and member.role = 'member'
         on conflict (job_id, user_id) do update set role = excluded.role`
      : `delete from job_member using member
         where job_id = $1 and member.user_id = job_member.user_id
           and member.role = 'member'`,
    role ? [jobOf(board), role] : [jobOf(board)],
  )
}

const setJobStatus = (board: string, status: string) =>
  queryDatabase('open', 'update job set status = $2 where id = $1', [
    jobOf(board),
    status,
  ])

/** Someone on one board gets into the job of another without this page. */
const join = (board: string, name: string) =>
  queryDatabase(
    'open',
    `insert into application
       (organization_id, job_id, candidate_id, stage_id, origin)
     select job.organization_id, job.id, candidate.id, stage.id, 'applied'
     from job join candidate using (organization_id)
     join stage on stage.job_id = job.id and stage.kind = 'applied'
     where job.id = $1 and candidate.full_name = $2`,
    [jobOf(board), name],
  )

/** Deletes the applications for a job without this page. */
const empty = (board: string) =>
  queryDatabase('open', 'delete from application where job_id = $1', [
    jobOf(board),
  ])

/** The open page finds out about a change. Within a second after it was loaded, it
 * does not load again. */
const see = (page: Page, check: () => Promise<void>) =>
  expect(async () => {
    await comeBack(page)
    await check()
  }).toPass({ timeout: 10_000 })

const seeJoined = (page: Page, title: string) =>
  see(page, () => expect(banner(page)).toContainText(title, { timeout: 500 }))

const seeChoices = (page: Page, texts: string[]) =>
  see(page, () => expect(choices(page)).toHaveText(texts, { timeout: 500 }))

async function openPerson(page: Page, board: string, name: string) {
  await page.goto(board)
  await page.getByRole('link', { name }).click()
  await expect(heading(page, name)).toBeVisible()
}

test('adds someone to another job with their resume', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Adding Alder')
  const waiter = await createBoard(page, 'Waiter', {})
  await setJobStatus(waiter, 'open')
  const closed = await createBoard(page, 'Baker', {})
  await setJobStatus(closed, 'closed')
  const archived = await createBoard(page, 'Old Job', {})
  await setJobStatus(archived, 'archived')
  await createBoard(page, 'Cook', {})
  await addCandidate(page, 'Ann One', true)
  const first = page.url()
  await expect(banner(page)).toHaveCount(0)
  await openTab(page, 'Notes')
  await page.getByLabel('Add a note').fill('Good with knives')
  await button(page, 'Add note').click()
  await expect(page.getByText('Good with knives')).toBeVisible()
  await setStatus(
    `/dashboard/jobs/${await jobId(page)}/x`,
    'Ann One',
    'rejected',
  )
  await page.reload()

  // With the keyboard.
  await expect(another(page)).toBeEnabled()
  await another(page).press('Enter')
  await expect(dialog(page)).toContainText(
    'Ann One starts in the first stage, with the same resume. They do not get an email.',
  )
  await expect(field(page)).toBeFocused()
  await expect(choices(page)).toHaveText([
    'Choose a job',
    'Baker · Closed',
    'Cook · Draft · Already added',
    'Waiter',
  ])
  await expect(field(page)).toHaveValue('')
  await expect(choices(page).nth(2)).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await expect(another(page)).toBeFocused()
  await another(page).press('Enter')
  await button(page, 'Cancel').click()
  await expect(another(page)).toBeFocused()

  await another(page).press('Enter')
  await send(page).click()
  await expect(dialog(page).getByText('Choose a job.')).toBeVisible()
  await expect(field(page)).toBeFocused()
  await field(page).selectOption({ label: 'Waiter' })
  await expect(dialog(page).getByText('Choose a job.')).toHaveCount(0)
  await send(page).press('Enter')
  await expect(toast(page, 'Added to Waiter')).toBeVisible()
  await expect(page).not.toHaveURL(first)
  await expect(dialog(page)).toHaveCount(0)
  await expect(heading(page, 'Ann One')).toBeVisible()
  await expect(
    page.getByRole('main').getByRole('link', { name: 'Waiter' }),
  ).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Stage' })).toContainText(
    'Applied',
  )
  await expect(
    page.getByText(/^Added .*, Added by the team$/).first(),
  ).toBeVisible()
  await expect(page.getByRole('tabpanel')).toContainText(
    'Olga Owner added Ann One (Added by the team)',
  )
  await expect(page.getByText('Good with knives')).toHaveCount(0)
  const link = page.getByRole('link', { name: 'Download cv.pdf' })
  const file = await page.request.get((await link.getAttribute('href'))!)
  expect(await file.text()).toBe('%PDF-1.7')

  // Each leads to the other.
  await expect(banner(page)).toHaveText('Also applied to Cook')
  await banner(page).getByRole('link', { name: 'Cook' }).click()
  await expect(page).toHaveURL(first)
  await expect(banner(page)).toHaveText('Also applied to Waiter')
  await openTab(page, 'Notes')
  await expect(page.getByText('Good with knives')).toBeVisible()
  await expect(button(page, 'Re-qualify')).toBeVisible()
  await page.getByRole('link', { name: /see all applications/ }).click()
  await expect(page.getByText('In 2 jobs.', { exact: true })).toBeVisible()
})

/** The id of the job of the application that is open. */
async function jobId(page: Page) {
  // Not one of "Your jobs", in the menu.
  const link = page.getByRole('main').locator('a[href$="/applicants"]')
  return (await link.getAttribute('href'))!.split('/')[3]!
}

test('says why someone is not added', async ({ page, browser }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Refused Rowan')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const waiter = await createBoard(page, 'Waiter', {})
  const cook = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await setRole(cook, 'can_review')
  await setRole(waiter, 'can_create')
  await openPerson(mia, cook, 'Ann One')
  await expect(mia.getByRole('tab', { name: 'Notes' })).toBeVisible()
  await expect(another(mia)).toHaveCount(0)
  await expect(button(mia, 'Add to talent pool')).toHaveCount(0)

  await setRole(waiter, 'can_hire')
  await mia.reload()
  await another(mia).click()
  await expect(choices(mia)).toHaveText(['Choose a job', 'Waiter · Draft'])

  // The page updates behind the dialog, which goes on saying why.
  await field(mia).selectOption({ label: 'Waiter · Draft' })
  await setRole(waiter, 'can_review')
  await send(mia).click()
  const role = 'Your role on this job does not allow this.'
  await expect(dialog(mia).getByText(role)).toBeVisible()
  await expect(
    dialog(mia).getByText('There is no other job you can add them to.'),
  ).toBeVisible()
  await expect(
    mia.getByText('Add to another job', { exact: true }),
  ).toHaveCount(1)
  await expect(dialog(mia).getByText(role)).toBeVisible()
  await send(mia).click()
  await expect(dialog(mia).getByText('Choose a job.')).toHaveCount(0)
  // Also not once there is a job to choose.
  await setRole(waiter, 'can_hire')
  await comeBack(mia)
  await expect(choices(mia)).toHaveText(['Choose a job', 'Waiter · Draft'])
  await expect(dialog(mia).getByText('Choose a job.')).toHaveCount(0)

  // Taken off the job.
  await field(mia).selectOption({ label: 'Waiter · Draft' })
  await setRole(waiter)
  await send(mia).click()
  const off = 'You can no longer add people to this job.'
  await expect(dialog(mia).getByText(off)).toBeVisible()
  await expect(choices(mia)).toHaveText(['Choose a job'])
  await expect(dialog(mia).getByText(off)).toBeVisible()
  expect(await peopleIn(waiter)).toHaveLength(0)
  await mia.keyboard.press('Escape')
  await expect(dialog(mia)).toHaveCount(0)
  await expect(heading(mia, 'Ann One')).toBeFocused()

  // A teammate was faster.
  await setRole(waiter, 'can_hire')
  await mia.reload()
  await another(mia).click()
  await field(mia).selectOption({ label: 'Waiter · Draft' })
  await join(waiter, 'Ann One')
  await send(mia).click()
  const already = 'This candidate already has an application for this job.'
  await expect(dialog(mia).getByText(already)).toBeVisible()
  await expect(choices(mia).last()).toHaveText('Waiter · Draft · Already added')
  await expect(banner(mia)).toHaveText('Also applied to Waiter')
  await expect(dialog(mia).getByText(already)).toBeVisible()
  await expect(chosen(mia)).toHaveText('Choose a job')
  expect(await peopleIn(waiter)).toHaveLength(1)
})

test('a job that turns "Already added" is no longer chosen', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Emptied Elm')
  const waiter = await createBoard(page, 'Waiter', {})
  const baker = await createBoard(page, 'Baker', {})
  await createBoard(page, 'Runner', {})
  const cook = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await openPerson(page, cook, 'Ann One')
  await another(page).click()

  // The page updates itself.
  await field(page).selectOption({ label: 'Waiter · Draft' })
  await join(waiter, 'Ann One')
  await seeJoined(page, 'Waiter')
  await expect(choices(page).last()).toHaveText(
    'Waiter · Draft · Already added',
  )
  await expect(chosen(page)).toHaveText('Choose a job')
  await expect(dialog(page).getByText('Choose a job.')).toHaveCount(0)

  // During a save, the choice stays until the answer.
  await field(page).selectOption({ label: 'Baker · Draft' })
  await join(baker, 'Ann One')
  const sending = await holdSending(page)
  await send(page).click()
  await seeJoined(page, 'Baker')
  await expect(chosen(page)).toHaveText('Baker · Draft')
  sending.release()
  const already = 'This candidate already has an application for this job.'
  await expect(dialog(page).getByText(already)).toBeVisible()
  await expect(chosen(page)).toHaveText('Choose a job')
  await expect(choices(page).nth(1)).toHaveText('Baker · Draft · Already added')
  await send(page).click()
  await expect(dialog(page).getByText('Choose a job.')).toBeVisible()
  await expect(field(page)).toBeFocused()
  await expect(dialog(page).getByText(already)).toHaveCount(0)
  expect(await peopleIn(baker)).toHaveLength(1)
})

test('a job that can be chosen again does not choose itself', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Chosen Cedar')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const waiter = await createBoard(page, 'Waiter', {})
  const baker = await createBoard(page, 'Baker', {})
  const cook = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await setRole(cook, 'can_review')
  await setRole(baker, 'can_hire')
  await setRole(waiter, 'can_hire')
  await openPerson(mia, cook, 'Ann One')
  await another(mia).click()
  const all = ['Choose a job', 'Baker · Draft', 'Waiter · Draft']

  const addsNothing = async () => {
    await expect(chosen(mia)).toHaveText('Choose a job')
    await send(mia).click()
    await expect(dialog(mia).getByText('Choose a job.')).toBeVisible()
    await expect(field(mia)).toBeFocused()
    expect(await peopleIn(waiter)).toHaveLength(0)
  }

  // Added by a teammate, who deletes that application again.
  await field(mia).selectOption({ label: 'Waiter · Draft' })
  await join(waiter, 'Ann One')
  await seeChoices(mia, [...all.slice(0, 2), 'Waiter · Draft · Already added'])
  await expect(chosen(mia)).toHaveText('Choose a job')
  await empty(waiter)
  await seeChoices(mia, all)
  await addsNothing()

  // Taken off the job, and put back.
  await field(mia).selectOption({ label: 'Waiter · Draft' })
  await setRole(waiter)
  await seeChoices(mia, all.slice(0, 2))
  await expect(chosen(mia)).toHaveText('Choose a job')
  await setRole(waiter, 'can_hire')
  await seeChoices(mia, all)
  await addsNothing()

  await field(mia).selectOption({ label: 'Waiter · Draft' })
  await send(mia).click()
  await expect(toast(mia, 'Added to Waiter')).toBeVisible()
  await expect(dialog(mia)).toHaveCount(0)
  await expect(banner(mia)).toHaveText('Also applied to Cook')
  expect(await peopleIn(waiter)).toHaveLength(1)
})

test('without a connection, nothing is added until it is there again', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Offline Oak')
  const waiter = await createBoard(page, 'Waiter', {})
  const cook = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two'],
  })
  await openPerson(page, cook, 'Ann One')
  const release = await holdReload(page)
  await another(page).click()
  await expect(choices(page)).toHaveText(['Loading the jobs…'])
  await send(page).click()
  await expect(dialog(page)).toBeVisible()
  await expect(dialog(page).getByText('Choose a job.')).toHaveCount(0)
  release()
  await expect(choices(page)).toHaveCount(3)
  await expect(dialog(page).getByText('Choose a job.')).toHaveCount(0)
  await page.unrouteAll({ behavior: 'wait' })
  expect(await peopleIn(waiter)).toHaveLength(0)
  await send(page).click()
  await expect(dialog(page).getByText('Choose a job.')).toBeVisible()

  const sending = await holdSending(page)
  sending.fail()
  await field(page).selectOption({ label: 'Waiter · Draft' })
  await send(page).click()
  await expect(
    dialog(page).getByText(/HirePug could not be reached/),
  ).toBeVisible()
  await expect(send(page)).toBeFocused()
  await expect(chosen(page)).toHaveText('Waiter · Draft')
  await page.unrouteAll({ behavior: 'wait' })

  // Whoever is somewhere else by the time of the answer stays there.
  const late = await holdSending(page)
  await send(page).click()
  await expect(send(page)).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await page.getByRole('link', { name: 'Cook' }).click()
  await page.getByRole('link', { name: 'Ben Two' }).click()
  await expect(heading(page, 'Ben Two')).toBeVisible()
  const there = page.url()
  late.release()
  await expect(toast(page, 'Added to Waiter')).toBeVisible()
  await expect(page).toHaveURL(there)
  await expect(heading(page, 'Ben Two')).toBeVisible()
  await expect(banner(page)).toHaveCount(0)
})

test('the list of jobs can fail', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Failing Fir')
  await createBoard(page, 'Waiter', {})
  const cook = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await openPerson(page, cook, 'Ann One')
  await page.route('**/_serverFn/**', (route) => route.abort())
  await another(page).click()
  await expect(
    dialog(page).getByText('The jobs could not be loaded.'),
  ).toBeVisible({ timeout: 20_000 })
  await send(page).click()
  await expect(
    dialog(page).getByText('The jobs could not be loaded.'),
  ).toBeVisible()
  await expect(dialog(page).getByText('Choose a job.')).toHaveCount(0)
  await page.unrouteAll({ behavior: 'wait' })
  await comeBack(page)
  await expect(choices(page)).toHaveText([
    'Choose a job',
    'Cook · Draft · Already added',
    'Waiter · Draft',
  ])
  await expect(dialog(page).getByText('Choose a job.')).toHaveCount(0)
})

test('someone in the talent pool gets a first job', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'First Fig')
  await createBoard(page, 'Waiter', {})
  await page.goto('/dashboard/candidates?view=pool')
  await expect(async () => {
    await button(page, 'Add person').click()
    await expect(dialog(page)).toBeVisible({ timeout: 1000 })
  }).toPass()
  await dialog(page).getByLabel('Full name').fill('Nora Never')
  await dialog(page).getByLabel('Email').fill('nora@example.com')
  await page.keyboard.press('Enter')
  await expect(heading(page, 'Nora Never')).toBeVisible()
  await expect(page.getByText('They are not in a job yet.')).toBeVisible()
  await expect(another(page)).toHaveCount(0)

  await button(page, 'Add to a job').click()
  await expect(
    dialog(page).getByRole('heading', { name: 'Add to a job' }),
  ).toBeVisible()
  await expect(dialog(page)).toContainText(
    'Nora Never starts in the first stage, without a resume.',
  )
  await field(page).selectOption({ label: 'Waiter · Draft' })
  await send(page).click()
  await expect(page).toHaveURL(/\/dashboard\/applications\//)
  await expect(page.getByText('This candidate has no resume.')).toBeVisible()
  await expect(button(page, 'In talent pool')).toBeVisible()
  await expect(banner(page)).toHaveCount(0)
  await page.getByRole('link', { name: /see all applications/ }).click()
  await expect(page.getByText('In 1 job.', { exact: true })).toBeVisible()
  await expect(another(page)).toBeVisible()
})

test('a member finds no trace of a job they are not on', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Traceless Thyme')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const secret = await createBoard(page, 'Secret Chef', {
    Applied: ['Ann One'],
  })
  const waiter = await createBoard(page, 'Waiter', {})
  await setRole(secret)
  await setRole(waiter, 'can_hire')
  await openPerson(page, secret, 'Ann One')
  await another(page).click()
  await field(page).selectOption({ label: 'Waiter · Draft' })
  await send(page).click()
  await expect(banner(page)).toHaveText('Also applied to Secret Chef')

  await mia.goto(page.url())
  await expect(heading(mia, 'Ann One')).toBeVisible()
  await expect(banner(mia)).toHaveCount(0)
  await another(mia).click()
  await expect(choices(mia)).toHaveText([
    'Choose a job',
    'Waiter · Draft · Already added',
  ])
  await mia.reload()
  expect(await mia.content()).not.toContain('Secret Chef')
})

test('long names and titles fit a phone', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Narrow Nettle')
  const name = 'Wolfeschlegelsteinhausenbergerdorffson'
  const title = `${'Donaudampfschifffahrt'.repeat(3)} and more words to make it as long as a title can be`
  await createBoard(page, title, {})
  const cook = await createBoard(page, 'Cook', { Applied: [name] })
  await openPerson(page, cook, name)
  await page.setViewportSize({ width: 375, height: 700 })
  expect(await sideways(page)).toBeLessThanOrEqual(0)
  await another(page).press('Enter')
  await field(page).selectOption({ label: `${title} · Draft` })
  expect(
    await dialog(page).evaluate((box) => box.scrollWidth - box.clientWidth),
  ).toBe(0)
  await send(page).press('Enter')
  await expect(banner(page)).toHaveText('Also applied to Cook')
  await banner(page).getByRole('link').click()
  await expect(banner(page)).toHaveText(`Also applied to ${title}`)
  expect(await sideways(page)).toBeLessThanOrEqual(0)
  await page.getByRole('link', { name: /see all applications/ }).click()
  await expect(page.getByText('In 2 jobs.', { exact: true })).toBeVisible()
  expect(await sideways(page)).toBeLessThanOrEqual(0)
})
