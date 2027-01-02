import type { Page } from '@playwright/test'
import {
  agreeBox,
  addCandidate,
  addTeammate,
  chooseDepartment,
  closeJob,
  comeBack,
  createDraft,
  departmentField,
  expect,
  locationField,
  loseAnswer,
  newVisitor,
  publishDraft,
  publishJob,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const fields = (page: Page) => ({
  date: page.getByLabel('Date', { exact: true }),
  time: page.getByLabel('Time', { exact: true }),
  zone: page.getByLabel('Time zone'),
})
const saveButton = (page: Page) =>
  page.getByRole('button', { name: 'Save changes' })
const closes = (page: Page) => page.getByText(/^Closes \d/)
/** The list of zones is filled in once React is ready. */
const ready = (page: Page) =>
  expect(fields(page).zone.getByRole('option').nth(5)).toBeAttached()
const jobChanged =
  'Someone else changed this job after you opened it. Copy your changes, then reload the page.'
const jobIdOf = (page: Page) => page.url().match(/jobs\/([0-9a-f-]{36})/)![1]!

/** Moves a job's closing date to the past, as if time went by. */
const expire = (jobId: string) =>
  queryDatabase(
    'open',
    `update job set closes_at = date_trunc('minute', now()) - interval '1 minute',
       closes_at_time_zone = 'UTC' where id = $1`,
    [jobId],
  )

async function choose(page: Page, action: string) {
  await page.getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: action }).click()
}

test('a closing date is set, seen by a teammate elsewhere, and removed', async ({
  page: owner,
  browser,
  baseURL,
  request,
}) => {
  test.setTimeout(90_000)
  await signUpWithCompany(owner, 'Owner', 'Last Call')
  const page = await addTeammate(owner, browser, 'Mate', 'Asia/Kolkata')
  const url = await publishJob(page, 'Barista')
  const { date, time, zone } = fields(page)

  // A fresh load, where the server does not know the viewer's zone.
  await page.reload()
  await ready(page)
  await expect(zone).toHaveValue(/^Asia\/(Kolkata|Calcutta)$/)
  await expect(date).toHaveValue('')
  await expect(time).toHaveValue('23:59')
  await expect(saveButton(page)).toBeDisabled()
  const jsonLd = async () => {
    const html = await (await request.get(url)).text()
    return html.match(/"validThrough":"[^"]+"/)?.[0]
  }
  expect(await jsonLd()).toBeUndefined()

  // Changing it is a change, and Discard takes it back.
  await time.fill('10:00')
  await expect(saveButton(page)).toBeEnabled()
  await time.fill('23:59')
  await expect(saveButton(page)).toBeDisabled()
  await date.fill('2099-01-31')
  await expect(saveButton(page)).toBeEnabled()
  await page.getByRole('button', { name: 'Discard' }).click()
  await expect(date).toHaveValue('')
  await expect(saveButton(page)).toBeDisabled()

  // The errors.
  await date.fill('2099-01-31')
  await time.fill('')
  await saveButton(page).click()
  await expect(page.getByText('Choose a time.')).toBeVisible()
  await expect(time).toBeFocused()
  await time.fill('23:59')
  await date.fill('2020-01-31')
  await saveButton(page).click()
  await expect(page.getByText('Choose a time in the future.')).toBeVisible()
  await expect(
    page.getByText('Fix the closing date before you save.'),
  ).toBeVisible()
  await date.fill('2099-01-31')
  await zone.evaluate((select) => {
    select.append(new Option('Mars', 'Mars/Base'))
  })
  await zone.selectOption('Mars/Base')
  await saveButton(page).click()
  await expect(page.getByText('Choose a time zone.')).toBeVisible()

  await zone.selectOption('America/New_York')
  await saveButton(page).click()
  await expect(closes(page)).toBeVisible()
  // The header has the viewer's time, the form the time as entered.
  await expect(closes(page)).toHaveText('Closes 1 Feb 2099, 10:29')
  // Saving twice in a row is not a conflict.
  await expect(saveButton(page)).toBeDisabled()
  await time.fill('22:59')
  await saveButton(page).click()
  await expect(closes(page)).toHaveText('Closes 1 Feb 2099, 09:29')
  expect(await jsonLd()).toBe('"validThrough":"2099-02-01T03:59:00.000Z"')

  // A date that is only half typed is an error, not a cleared one.
  await date.press('Backspace')
  await expect(date).toHaveValue('')
  await saveButton(page).click()
  await expect(page.getByText('Choose a date.')).toBeVisible()
  await expect(
    page.getByText('Fix the closing date before you save.'),
  ).toBeVisible()
  await expect(date).toBeFocused()
  await page.reload()
  await ready(page)
  await expect(date).toHaveValue('2099-01-31')

  await owner.goto(page.url())
  await expect(closes(owner)).toBeVisible()
  const theirs = fields(owner)
  await expect(theirs.date).toHaveValue('2099-01-31')
  await expect(theirs.time).toHaveValue('22:59')
  await expect(theirs.zone).toHaveValue('America/New_York')

  // It fits on a phone.
  for (const width of [360, 375, 390, 412]) {
    await owner.setViewportSize({ width, height: 740 })
    expect(
      await owner.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true)
    // Enough for a time with AM or PM and the clock icon.
    const box = await theirs.time.boundingBox()
    expect(box?.width, `${width}px`).toBeGreaterThanOrEqual(150)
  }

  await theirs.date.fill('')
  await saveButton(owner).click()
  await expect(owner.getByText('Changes saved')).toBeVisible()
  await expect(closes(owner)).toHaveCount(0)
  expect(await jsonLd()).toBeUndefined()

  // Typing the first part of a date counts as a change.
  await theirs.date.pressSequentially('05')
  await expect(saveButton(owner)).toBeEnabled()
  await expect(owner.getByText('You have unsaved changes.')).toBeVisible()
  await saveButton(owner).click()
  await expect(owner.getByText('Choose a date.')).toBeVisible()
  // Emptying it again leaves nothing to fix.
  await theirs.date.press('Backspace')
  await expect(owner.getByText('Choose a date.')).toHaveCount(0)
  await expect(owner.getByText(/^Fix the closing date/)).toHaveCount(0)
  await expect(saveButton(owner)).toBeDisabled()
  await theirs.date.pressSequentially('05')
  await owner.getByRole('button', { name: 'Discard' }).click()
  await expect(saveButton(owner)).toBeDisabled()

  // The other one still has the form from before.
  await time.fill('21:59')
  await saveButton(page).click()
  await expect(page.getByText(/Someone else changed this job/)).toBeVisible()

  // The server checks the rules again when a browser does not.
  await owner.reload()
  await ready(owner)
  await owner.route('**/_serverFn/**', (route) =>
    route.continue({
      postData: route
        .request()
        .postData()
        ?.replaceAll('2099-05-05', '2020-05-05'),
    }),
  )
  await theirs.date.fill('2099-05-05')
  await saveButton(owner).click()
  await expect(owner.getByText('Choose a time in the future.')).toBeVisible()
  const visitor = await newVisitor(browser, baseURL)
  expect((await visitor.goto(url))?.status()).toBe(200)
})

test('nothing typed is lost while a job is reopened', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Second Chance')
  await publishJob(page, 'Baker')
  await closeJob(page)
  await expect(page.getByText('Job closed')).toBeVisible()
  // Only now, or the background job can close it first.
  await expire(jobIdOf(page))
  await page.reload()
  await ready(page)

  // Reopening takes long, and then starts the form again without the date.
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/_serverFn/**', async (route) => {
    await held
    await route.continue()
  })
  // Tall enough that the bar to save does not cover the description.
  await page.setViewportSize({ width: 1280, height: 1200 })
  const department = departmentField(page)
  const description = page.getByRole('textbox', { name: 'Description' })
  const places = [department, locationField(page), description]
  const boxes = []
  for (const place of places) boxes.push((await place.boundingBox())!)
  await choose(page, 'Reopen job')
  await expect(page.getByRole('menu')).toHaveCount(0)
  // So until then, the form takes no text that would be gone after that.
  for (const box of boxes) {
    await page.mouse.click(box.x + 20, box.y + 20)
    await page.keyboard.type('Bar')
  }
  // Not by role, because the fields are out of reach until then.
  const menus = page.locator('input[role=combobox]')
  await expect(menus.first()).toHaveValue('No department')
  await expect(menus.last()).toHaveValue('No location')
  await expect(page.locator('input[name=description]')).toHaveValue(
    '<p>Join us</p>',
  )
  release()
  await chooseDepartment(page, 'Bar')
  await saveButton(page).click()
  await expect(
    page.getByText('Saved. Your careers page is up to date.'),
  ).toBeVisible()
})

test('the closing date of a reopened job goes once the page is updated', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Late Chance')
  await publishJob(page, 'Baker')
  await closeJob(page)
  await expect(page.getByText('Job closed')).toBeVisible()
  // Only now, or the background job can close it first.
  await expire(jobIdOf(page))
  await page.reload()
  await ready(page)
  const { date } = fields(page)
  await expect(date).not.toHaveValue('')
  let loads = false
  await page.route('**/_serverFn/**', (route) =>
    loads || route.request().method() !== 'GET'
      ? route.fallback()
      : route.abort(),
  )
  await choose(page, 'Reopen job')
  const message = page.locator('[data-sonner-toast]')
  // The page asks a few times before it gives up.
  await expect(message).toContainText(
    /^Job reopened\. .*This page could not be updated\./,
    { timeout: 20_000 },
  )
  const title = page.getByLabel('Job title')
  await title.fill('Night baker')

  loads = true
  await expect(async () => {
    await comeBack(page)
    await expect(message).toHaveCount(0, { timeout: 500 })
  }).toPass()
  await expect(date).toHaveValue('')
  await expect(title).toHaveValue('Night baker')
  await saveButton(page).click()
  await expect(
    page.getByText('Saved. Your careers page is up to date.'),
  ).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Night baker',
  )
})

test('a closing date that someone else removes is not set again unseen', async ({
  page,
}) => {
  test.slow()
  // Each start leaves what was typed.
  page.on('dialog', (question) => question.accept())
  await signUpWithCompany(page, 'Owner', 'Removed Calls')
  await publishJob(page, 'Baker')
  const jobId = jobIdOf(page)
  const { date, time, zone } = fields(page)
  const title = page.getByLabel('Job title')
  const refusal = page.getByText(jobChanged)
  const savedNote = page.getByText('Saved. Your careers page is up to date.')
  /** As a teammate does. */
  const setClosing = (at: string) =>
    queryDatabase(
      'open',
      `update job set closes_at = nullif($2, '')::timestamptz,
         closes_at_time_zone = case when $2 <> '' then 'UTC' end
       where id = $1`,
      [jobId, at],
    )
  const stored = async () =>
    (
      await queryDatabase<{ closes_at: Date | null; title: string }>(
        'open',
        'select closes_at, title from job where id = $1',
        [jobId],
      )
    )[0]
  /** Opens the form with a closing date. */
  const start = async () => {
    await setClosing('2099-01-31 10:00Z')
    await page.reload({ waitUntil: 'networkidle' })
    await ready(page)
    await expect(date).toHaveValue('2099-01-31')
    await expect(closes(page)).toBeVisible()
  }
  const update = () =>
    expect(async () => {
      await comeBack(page)
      await expect(closes(page)).toHaveCount(0, { timeout: 500 })
    }).toPass()
  const expectFields = async (...values: [string, string, string]) => {
    await expect(date).toHaveValue(values[0])
    await expect(time).toHaveValue(values[1])
    await expect(zone).toHaveValue(values[2])
  }

  const changes = [
    {
      change: () => date.fill('2099-02-15'),
      is: ['2099-02-15', '10:00', 'UTC'],
    },
    { change: () => time.fill('11:30'), is: ['2099-01-31', '11:30', 'UTC'] },
    {
      change: () => zone.selectOption('Europe/Paris'),
      is: ['2099-01-31', '10:00', 'Europe/Paris'],
    },
  ] satisfies {
    change: () => Promise<unknown>
    is: Parameters<typeof expectFields>
  }[]
  for (const { change, is } of changes) {
    await start()
    await change()
    await setClosing('')
    // Once before the page has updated itself, and once after.
    await saveButton(page).click()
    await expect(refusal).toBeVisible()
    await expectFields(...is)
    await update()
    await expectFields(...is)
    // The first refusal is still there.
    const answer = page.waitForResponse((response) =>
      Boolean(response.request().postData()?.includes('closingDate')),
    )
    await saveButton(page).click()
    await answer
    await expect(saveButton(page)).toBeEnabled()
    await expect(refusal).toBeVisible()
    await expectFields(...is)
    expect(await stored()).toEqual({ closes_at: null, title: 'Baker' })
  }
  // Starting again from what is stored is a way out.
  await page.getByRole('button', { name: 'Discard' }).click()
  await expect(date).toHaveValue('')
  await date.fill('2099-03-01')
  await saveButton(page).click()
  await expect(savedNote).toBeVisible()
  await expect(closes(page)).toBeVisible()

  // The update comes during the save that is refused.
  await start()
  await date.fill('2099-02-15')
  await setClosing('')
  const held = Promise.withResolvers<void>()
  await page.route(
    '**/_serverFn/**',
    async (route) => {
      await held.promise
      await route.continue()
    },
    { times: 1 },
  )
  await saveButton(page).click()
  await expect(saveButton(page)).toBeDisabled()
  await update()
  held.resolve()
  await expect(refusal).toBeVisible()
  await expectFields('2099-02-15', '10:00', 'UTC')
  expect((await stored())?.closes_at).toBeNull()

  // Without a change there, the form follows.
  await start()
  await title.fill('Night baker')
  await setClosing('')
  await update()
  await expect(date).toHaveValue('')
  await saveButton(page).click()
  await expect(savedNote).toBeVisible()
  expect(await stored()).toEqual({ closes_at: null, title: 'Night baker' })

  // Who removed it too agrees.
  for (const isUpdated of [false, true]) {
    await start()
    await date.fill('')
    await setClosing('')
    if (isUpdated) {
      await update()
      // Nothing is left to save.
      await expect(saveButton(page)).toBeDisabled()
      await title.fill('Baker')
    }
    await saveButton(page).click()
    await expect(savedNote).toBeVisible()
    expect((await stored())?.closes_at).toBeNull()
  }
})

test('a new closing date is saved after reopening a job that could not be loaded again', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Later Chance')
  await publishJob(page, 'Baker')
  await closeJob(page)
  await expect(page.getByText('Job closed')).toBeVisible()
  // Only now, or the background job can close it first.
  await expire(jobIdOf(page))
  await page.reload({ waitUntil: 'networkidle' })
  await ready(page)
  const { date } = fields(page)
  await expect(date).not.toHaveValue('')
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'GET' ? route.abort() : route.fallback(),
  )
  await choose(page, 'Reopen job')
  // The page asks a few times before it gives up.
  await expect(page.locator('[data-sonner-toast]')).toContainText(
    /^Job reopened\. .*This page could not be updated\./,
    { timeout: 20_000 },
  )
  await expect(date).toHaveValue('')
  await date.fill('2099-02-15')
  await saveButton(page).click()
  await expect(page.getByText(/^Saved\./)).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText(/Someone else changed/)).toHaveCount(0)
})

/** What is stored of a job, and what a teammate does to it. */
const jobInDatabase = (jobId: string) => ({
  set: (values: { closesAt: string; status?: string; title?: string }) =>
    queryDatabase(
      'open',
      `update job set closes_at = nullif($2, '')::timestamptz,
         closes_at_time_zone = case when $2 <> '' then 'UTC' end,
         status = coalesce(nullif($3, ''), status),
         title = coalesce(nullif($4, ''), title)
       where id = $1`,
      [jobId, values.closesAt, values.status ?? '', values.title ?? ''],
    ),
  read: async () =>
    (
      await queryDatabase<{
        closes_at: Date | null
        status: string
        title: string
      }>('open', 'select closes_at, status, title from job where id = $1', [
        jobId,
      ])
    )[0],
})

/** Opens a closed job with this closing date, and lets the page load nothing
 * again until the function that it returns is called. */
async function openClosed(
  page: Page,
  job: ReturnType<typeof jobInDatabase>,
  closesAt: string,
) {
  await page.unrouteAll()
  await job.set({ closesAt, status: 'closed', title: 'Baker' })
  await page.reload({ waitUntil: 'networkidle' })
  await ready(page)
  await expect(fields(page).date).toHaveValue(closesAt.slice(0, 10))
  let works = false
  await page.route('**/_serverFn/**', (route) =>
    works || route.request().method() !== 'GET'
      ? route.fallback()
      : route.abort(),
  )
  return () => {
    works = true
  }
}

/** The server reopens the job, but the browser gets no answer. */
async function loseReopening(
  page: Page,
  job: ReturnType<typeof jobInDatabase>,
) {
  await loseAnswer(page, 'reopen')
  await choose(page, 'Reopen job')
  await expect(page.locator('[data-sonner-toast]')).toContainText(
    'HirePug could not be reached.',
  )
  // The page asks a few times before it gives up.
  await expect(page.locator('[inert]')).toHaveCount(0, { timeout: 20_000 })
  expect((await job.read())?.status).toBe('open')
}

const passed = '2020-01-31 10:00Z'

test('a job is saved after "Reopen job" whose answer was lost', async ({
  page,
}) => {
  test.setTimeout(240_000)
  page.on('dialog', (question) => question.accept())
  await signUpWithCompany(page, 'Owner', 'Silent Return')
  await publishJob(page, 'Baker')
  const job = jobInDatabase(jobIdOf(page))
  const { date } = fields(page)
  const title = page.getByLabel('Job title')
  const save = async () => {
    await saveButton(page).click()
    await expect(page.getByText(/^Saved\./)).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText(/Someone else changed/)).toHaveCount(0)
  }
  const update = (allow: () => void) => {
    allow()
    return expect(async () => {
      await comeBack(page)
      await expect(page.getByText('Open', { exact: true })).toBeVisible({
        timeout: 500,
      })
    }).toPass()
  }
  const typed = { closes_at: new Date('2099-02-15T10:00Z'), title: 'Baker' }

  // The page could not be updated, and a second save starts from the first one.
  await openClosed(page, job, passed)
  await loseReopening(page, job)
  await date.fill('2099-02-15')
  await save()
  expect(await job.read()).toMatchObject(typed)
  await title.fill('Night baker')
  await save()
  expect(await job.read()).toMatchObject({ ...typed, title: 'Night baker' })

  // It is updated before or after the date is typed.
  for (const isTypedFirst of [true, false]) {
    const allow = await openClosed(page, job, passed)
    await loseReopening(page, job)
    if (isTypedFirst) await date.fill('2099-02-15')
    await update(allow)
    await expect(date).toHaveValue(isTypedFirst ? '2099-02-15' : '')
    await date.fill('2099-02-15')
    await save()
    expect((await job.read())?.closes_at?.toISOString()).toMatch(/^2099-02-15/)
  }

  // Only another change: the form follows the closing date that is gone.
  await openClosed(page, job, passed)
  await loseReopening(page, job)
  await title.fill('Night baker')
  await save()
  expect(await job.read()).toMatchObject({
    closes_at: null,
    title: 'Night baker',
  })
  await expect(date).toHaveValue('')
  await expect(saveButton(page)).toBeDisabled()
  await date.fill('2099-02-15')
  await save()
  expect((await job.read())?.closes_at?.toISOString()).toMatch(/^2099-02-15/)
})

test('a closing date that someone else changed is not replaced after "Reopen job"', async ({
  page,
}) => {
  test.setTimeout(180_000)
  page.on('dialog', (question) => question.accept())
  await signUpWithCompany(page, 'Owner', 'Careful Return')
  await publishJob(page, 'Baker')
  const job = jobInDatabase(jobIdOf(page))
  const future = '2099-01-31 10:00Z'
  for (const { opened, isReopened, changed } of [
    { opened: passed, isReopened: false, changed: { closesAt: '' } },
    { opened: future, isReopened: true, changed: { closesAt: '' } },
    { opened: passed, isReopened: true, changed: { closesAt: future } },
    {
      opened: passed,
      isReopened: true,
      changed: { closesAt: '', title: 'Cook' },
    },
  ]) {
    await openClosed(page, job, opened)
    if (isReopened) await loseReopening(page, job)
    // Reopening keeps a date that has not passed.
    const isKept = !isReopened || opened === future
    expect((await job.read())?.closes_at !== null).toBe(isKept)
    await job.set(changed)
    const before = await job.read()
    await fields(page).date.fill('2099-02-15')
    await saveButton(page).click()
    await expect(page.getByText(jobChanged)).toBeVisible()
    await expect(fields(page).date).toHaveValue('2099-02-15')
    expect(await job.read()).toEqual(before)
  }
})

test('a menu that is still closing leaves the focus in the next field', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Slow Menus')
  await publishJob(page, 'Baker')
  const more = page.getByRole('button', { name: 'More' })

  // Escape gives the focus back, and a dialog that an item opens keeps it.
  await more.click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(more).toBeFocused()
  await choose(page, 'Close job')
  await expect(page.getByRole('menu')).toHaveCount(0)
  const dialog = page.getByRole('alertdialog')
  await expect(
    dialog.getByRole('button', { name: 'Keep it open' }),
  ).toBeFocused()
  await dialog.getByRole('button', { name: 'Close job' }).click()
  await expect(page.getByText('Job closed')).toBeVisible()
  // Only now, or the background job can close it first.
  await expire(jobIdOf(page))
  await page.reload()
  await ready(page)

  // As on a slow computer: the answer is there before the menu is gone.
  await page.addStyleTag({
    content:
      '[role=menu][data-state=closed] { animation-play-state: paused !important }',
  })
  await choose(page, 'Reopen job')
  await expect(page.getByText(/^Job reopened\./)).toBeVisible()
  await expect(fields(page).date).toHaveValue('')
  const department = departmentField(page)
  await department.fill('Bar')
  const menu = page.locator('[role=menu]')
  await menu.evaluate((element) =>
    element.getAnimations().forEach((animation) => animation.finish()),
  )
  await expect(menu).toHaveCount(0)
  // The focus comes back a moment after the menu is gone.
  await page.waitForTimeout(200)
  await expect(department).toBeFocused()
  await expect(department).toHaveValue('Bar')
  await expect(page.getByRole('option', { name: 'Add "Bar"' })).toBeVisible()
})

test('the background job closes a job after its closing date', async ({
  page,
  browser,
  baseURL,
  request,
}) => {
  // The job runs once a minute.
  test.setTimeout(240_000)
  await signUpWithCompany(page, 'Owner', 'Time Is Up')
  await publishJob(page, 'Night Cook')
  const url = `${baseURL}/jobs/time-is-up/night-cook`
  const details = page.url()
  const jobId = jobIdOf(page)
  await addCandidate(page, 'Ada Lovelace')

  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto(url)
  await visitor.getByLabel('Full name').fill('Late Larry')
  await visitor.getByLabel('Email').fill('larry@example.com')
  await visitor.getByLabel(/Resume/).setInputFiles({
    name: 'cv.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7'),
  })
  await agreeBox(visitor).check()

  await expire(jobId)
  await expect
    .poll(async () => (await request.get(url)).status(), {
      timeout: 150_000,
      intervals: [2000],
    })
    .toBe(404)
  await visitor.getByRole('button', { name: 'Send application' }).click()
  await expect(
    visitor.getByText('This job is no longer accepting applications.'),
  ).toBeVisible()
  for (const path of [
    '/jobs/time-is-up',
    '/embed/time-is-up',
    '/jobs/time-is-up/sitemap.xml',
  ]) {
    const body = await (await request.get(path)).text()
    expect(body, path).not.toContain('night-cook')
  }

  // Its other details can still be changed.
  await page.goto(details)
  await expect(page.getByText('Closed', { exact: true })).toBeVisible()
  await expect(closes(page)).toHaveCount(0)
  await ready(page)
  await chooseDepartment(page, 'Kitchen')
  await saveButton(page).click()
  await expect(page.getByText('Changes saved')).toBeVisible()

  // Reopening removes the date, also from the form that is on the screen.
  await choose(page, 'Reopen job')
  await expect(
    page.getByText(
      'Job reopened. Its closing date has passed, so it was removed.',
    ),
  ).toBeVisible()
  await expect(fields(page).date).toHaveValue('')
  await chooseDepartment(page, 'Bar')
  await saveButton(page).click()
  await expect(
    page.getByText('Saved. Your careers page is up to date.'),
  ).toBeVisible()
  expect((await request.get(url)).status()).toBe(200)

  // A draft whose date has passed cannot be published.
  await createDraft(page, 'Day Cook', 'Cook by day')
  await expire(jobIdOf(page))
  await page.getByRole('button', { name: 'Publish' }).click()
  await expect(
    page.getByText(
      'The closing date has passed. Change or remove it before you publish this job.',
    ),
  ).toBeVisible()
  await page.reload()
  await ready(page)
  await fields(page).date.fill('')
  await saveButton(page).click()
  await expect(page.getByRole('button', { name: 'Publish' })).toBeEnabled()
  await publishDraft(page)
})
