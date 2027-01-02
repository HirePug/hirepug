import type { Browser, Locator, Page } from '@playwright/test'
import {
  addTeammate,
  createBoard,
  createDraft,
  expect,
  comeBack,
  holdReload,
  holdScripts,
  holdSending,
  personId,
  queryDatabase,
  setStatus,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const pool = '/dashboard/candidates?view=pool'
const button = (at: Page | Locator, name: string) =>
  at.getByRole('button', { name, exact: true })
const add = (at: Page | Locator) => button(at, 'Add to talent pool')
const added = (page: Page) => button(page, 'In talent pool')
const menu = (page: Page) => page.getByRole('dialog', { name: 'Talent pool' })
const question = (page: Page) => page.getByRole('alertdialog')
const view = (page: Page, name: 'Jobs' | 'Talent pool') =>
  button(page.getByRole('group', { name: 'View' }), name)
const switches = (page: Page) => page.getByRole('group', { name: 'View' })
const names = (page: Page) => page.getByRole('rowheader').getByRole('link')
const toast = (page: Page, text: string) =>
  page.locator('[data-sonner-toast]', { hasText: text })
const heading = (page: Page, name: string) =>
  page.getByRole('heading', { name, level: 1 })
const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)

/** The next answer about the jobs, with what someone may do on them. */
const jobsAnswer = (page: Page) =>
  page.waitForResponse(
    async (response) =>
      response.url().includes('/_serverFn/') &&
      (await response.text()).includes('canMove'),
  )

const jobOf = (board: string) => board.split('/')[3]!

/** Puts people in the pool, the first one last, so that they are in this order.
 * Adds those who are not there. */
const fillPool = (board: string, ...people: string[]) =>
  queryDatabase(
    'open',
    `insert into candidate
       (organization_id, full_name, email, pooled_at, pooled_by)
     select job.organization_id, name, replace(name, ' ', '.') || '@example.com',
       now() - interval '1 day' - interval '1 minute' * place, job.created_by
     from job, unnest(string_to_array($2, ',')) with ordinality as t (name, place)
     where job.id = $1
     on conflict (organization_id, lower(email)) where deleted_at is null
     do update
       set pooled_at = excluded.pooled_at, pooled_by = excluded.pooled_by`,
    [jobOf(board), people.join(',')],
  )

/** Gives the members of a job's company a role on it, and no other. */
async function setRole(board: string, role?: 'can_hire' | 'can_review') {
  // At once: the page may ask in between.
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

test('adds someone on their application, and removes them again', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Pool Application')
  const board = await createBoard(page, 'Cook', {
    Interview: ['Ann One', 'Ben Two'],
  })
  await fillPool(board, 'Ben Two')
  await page.goto(board)
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(heading(page, 'Ann One')).toBeVisible()

  // Without a connection. The next time shows nothing of it.
  const sending = await holdSending(page)
  sending.fail()
  await add(page).click()
  const failed = toast(page, 'HirePug could not be reached')
  await expect(failed).toBeVisible()
  await expect(add(page)).toBeEnabled()
  await expect(add(page)).toBeFocused()
  await page.unrouteAll({ behavior: 'wait' })
  await failed.hover()
  await add(page).press('Enter')
  await expect(toast(page, 'Added to the talent pool')).toBeVisible()
  await expect(failed).toHaveCount(0)
  await expect(added(page)).toBeFocused()
  await expect(add(page)).toHaveCount(0)
  // The application is as it was.
  await expect(page.getByRole('combobox', { name: 'Stage' })).toContainText(
    'Interview',
  )
  await expect(page.getByRole('tabpanel')).not.toContainText('talent pool')

  await page.getByRole('link', { name: /see all applications/ }).click()
  await expect(page.getByRole('link', { name: 'All candidates' })).toBeVisible()
  await page.reload()
  await expect(added(page)).toBeEnabled()
  await page.goto(pool)
  await expect(names(page)).toHaveText(['Ann One', 'Ben Two'])
  await expect(page.getByRole('row', { name: 'Ann One' })).toContainText(
    'TodayOlga Owner',
  )

  await names(page).first().click()
  await expect(page.getByRole('link', { name: 'Talent pool' })).toBeVisible()
  await added(page).click()
  const today = new Date().toLocaleDateString('en-GB', { dateStyle: 'long' })
  await expect(menu(page)).toContainText(`Added by Olga Owner on ${today}`)
  const remove = button(menu(page), 'Remove from talent pool')
  await expect(remove).toBeFocused()
  await remove.press('Enter')
  await expect(question(page)).toContainText(
    'Remove Ann One from the talent pool?',
  )
  await expect(question(page)).toContainText(
    'Their applications stay. If your company deletes candidates automatically, the days count from their last contact again.',
  )
  await button(question(page), 'Cancel').click()
  await expect(question(page)).toHaveCount(0)
  await expect(added(page)).toBeFocused()

  await added(page).press('Enter')
  await remove.press('Enter')
  await button(question(page), 'Remove').click()
  await expect(toast(page, 'Removed from the talent pool')).toBeVisible()
  await expect(add(page)).toBeFocused()
  await page.getByRole('link', { name: 'Talent pool' }).click()
  await expect(names(page)).toHaveText(['Ben Two'])
})

test('adds several people from the table of a job', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Pool Bulk')
  const people = ['Ann One', 'Ben Two', 'Cas Three']
  const board = await createBoard(page, 'Cook', { Applied: people })
  for (const name of people) await setStatus(board, name, 'rejected')
  await page.goto(`${board}?view=table&tab=rejected`)
  await page.getByLabel('Select Ann One').check()
  await page.getByLabel('Select Ben Two').check()

  const sending = await holdSending(page)
  sending.fail()
  await add(page).click()
  await expect(toast(page, 'HirePug could not be reached')).toBeVisible()
  await expect(page.getByText('2 candidates selected')).toBeVisible()
  await page.unrouteAll({ behavior: 'wait' })

  await add(page).click()
  await expect(
    toast(page, '2 candidates added to the talent pool'),
  ).toBeVisible()
  await expect(page.getByText('Nobody selected')).toBeVisible()
  await expect(add(page)).toBeFocused()
  await page.getByLabel('Select all on this page').check()
  await add(page).press('Enter')
  await expect(
    toast(
      page,
      '1 of 3 candidates added to the talent pool. The others were in it already.',
    ),
  ).toBeVisible()
  // When nobody is added, it does not count them.
  for (const [who, text] of [
    ['Select all on this page', 'All 3 candidates are'],
    ['Select Ann One', '1 candidate is'],
  ] as const) {
    await expect(page.getByText('Nobody selected')).toBeVisible()
    await page.getByLabel(who).check()
    await add(page).press('Enter')
    await expect(
      toast(page, `${text} in the talent pool already`),
    ).toBeVisible()
  }
  await expect(toast(page, '0 of')).toHaveCount(0)
  await expect(page.getByText('Nobody selected')).toBeVisible()
  await page.goto(pool)
  await expect(page.getByText('3 people in the talent pool')).toBeVisible()
  await expect(names(page).first()).toHaveText('Cas Three')

  // On the board's other tabs it stands before "Reject…".
  await setStatus(board, 'Ann One', 'active')
  await page.goto(`${board}?view=table`)
  await expect(
    page
      .getByRole('group', { name: 'Selected candidates' })
      .getByRole('button'),
  ).toHaveText([
    'Move to…',
    'Add tag…',
    'Send email…',
    'Add to talent pool',
    'Reject…',
  ])
})

test('adds someone who never applied, with the keyboard', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Pool By Hand')
  await page.goto('/dashboard/candidates')
  await expect(page.getByText('No candidates yet')).toBeVisible()
  await expect(async () => {
    await view(page, 'Talent pool').press('Enter')
    await expect(page.getByText('The talent pool is empty')).toBeVisible({
      timeout: 1000,
    })
  }).toPass()
  await expect(view(page, 'Talent pool')).toBeFocused()
  await expect(page).toHaveURL(pool)

  const person = button(page, 'Add person')
  const dialog = page.getByRole('dialog', { name: 'Add to talent pool' })
  await page.keyboard.press('Tab')
  await expect(
    page.getByRole('link', { name: 'Recently deleted' }),
  ).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(person).toBeFocused()
  await person.press('Enter')
  await expect(dialog).toContainText('They do not get an email.')
  await expect(dialog.getByLabel(/Resume|Source/)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(person).toBeFocused()

  await person.press('Enter')
  await dialog.getByLabel('Full name').fill('Nora Never')
  await dialog.getByLabel('Email').fill('Nora@Example.com')
  await dialog.getByLabel('Location').fill('Utrecht')
  await page.keyboard.press('Enter')
  await expect(heading(page, 'Nora Never')).toBeVisible()
  await expect(toast(page, 'Added to the talent pool')).toBeVisible()
  await expect(page.getByText('They are not in a job yet.')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Emails' })).toHaveCount(0)
  await expect(button(page, 'Edit details')).toBeVisible()

  // They can only be deleted.
  await added(page).press('Enter')
  await expect(menu(page)).toContainText(
    'They have no application, so removing them means deleting them. Owners and admins can do that below, under Personal data.',
  )
  await expect(menu(page).getByRole('button')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(added(page)).toBeFocused()

  await button(page, 'Tags of Nora Never').press('Enter')
  await page
    .getByRole('combobox', { name: 'Search or add a tag' })
    .fill('Baker')
  await page.keyboard.press('Enter')
  await expect(
    page.getByRole('option', { name: 'Baker', selected: true }),
  ).toBeVisible()
  await page.keyboard.press('Escape')

  await page.getByRole('link', { name: 'Talent pool' }).press('Enter')
  await expect(page.getByText('1 person in the talent pool')).toBeVisible()
  await expect(
    page.getByText(
      'Owners, admins and everyone who can hire on a job see these people.',
    ),
  ).toBeVisible()
  await expect(page.getByRole('row', { name: 'Nora Never' })).toContainText(
    'Utrecht',
  )
  await page.getByLabel('Tag', { exact: true }).selectOption('Baker')
  await expect(page.getByText('1 person matches')).toBeVisible()
  await page.reload()
  await expect(names(page)).toHaveText(['Nora Never'])

  // A second time, also in other capitals.
  await expect(async () => {
    await person.press('Enter')
    await expect(dialog).toBeVisible({ timeout: 1000 })
  }).toPass()
  await dialog.getByLabel('Full name').fill('Someone Else')
  await dialog.getByLabel('Email').fill('NORA@example.com')
  await page.keyboard.press('Enter')
  await expect(
    dialog.getByText('This person is already in the talent pool.'),
  ).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(names(page)).toHaveText(['Nora Never'])

  await button(page, 'Search').press('Enter')
  await page.keyboard.type('nora')
  const found = page.getByRole('option', { name: 'Nora Never' })
  await expect(found).toContainText('Nora@Example.com · Talent pool')
  await page.keyboard.press('Enter')
  await expect(heading(page, 'Nora Never')).toBeVisible()
  await expect(page.getByRole('link', { name: 'All candidates' })).toBeVisible()

  // They are in the file of all candidates too, and the audit log counts them.
  const csv = await page.request.get(
    `/api/export/candidates?person=${await personId(page)}`,
    { headers: { 'sec-fetch-site': 'same-origin' } },
  )
  expect(await csv.text()).toMatch(/Nora Never,Nora@Example\.com,.*,0,/)
  await page.goto('/settings/audit')
  await expect(page.getByText('Exported 1 candidate as CSV')).toBeVisible()
})

test('a member sees and removes someone of another job', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Pool Member')
  const hidden = await createBoard(page, 'Secret Chef', {
    Interview: ['Ann One'],
  })
  const board = await createBoard(page, 'Cook', { Applied: ['Ben Two'] })
  const mia = await addTeammate(page, browser, 'Mia Mate')
  await setRole(hidden)
  await setRole(board, 'can_hire')
  await fillPool(hidden, 'Ann One', 'Never Applied')
  const url = await queryDatabase<{ id: string }>(
    'open',
    `select candidate_id id from application where job_id = $1`,
    [jobOf(hidden)],
  )

  await mia.goto(pool)
  await expect(names(mia)).toHaveText(['Ann One', 'Never Applied'])
  await expect(button(mia, 'Add person')).toBeVisible()
  await names(mia).last().click()
  await expect(mia.getByText('No applications that you can see.')).toBeVisible()
  await expect(button(mia, 'Edit details')).toBeVisible()
  await added(mia).click()
  await expect(menu(mia)).toContainText(
    'They have no application, so removing them means deleting them. Owners and admins can delete them.',
  )
  await expect(menu(mia).getByRole('button')).toHaveCount(0)
  await expect(mia.getByText('Personal data')).toHaveCount(0)
  await mia.keyboard.press('Escape')
  await mia.getByRole('link', { name: 'Talent pool' }).click()

  await names(mia).first().click()
  await expect(heading(mia, 'Ann One')).toBeVisible()
  await expect(mia.getByText('No applications that you can see.')).toBeVisible()
  await expect(button(mia, 'Edit details')).toHaveCount(0)
  await expect(mia.getByRole('heading', { name: 'Emails' })).toHaveCount(0)
  await expect(mia.getByText('Secret Chef')).toHaveCount(0)

  await added(mia).click()
  await button(menu(mia), 'Remove from talent pool').click()
  // The pool comes without her, also while it still loads.
  const release = await holdReload(mia)
  await button(question(mia), 'Remove').click()
  await expect(mia).toHaveURL(pool)
  await expect(mia.getByText('Loading…')).toBeVisible()
  await expect(mia.getByText('Ann One')).toHaveCount(0)
  release()
  await mia.unrouteAll({ behavior: 'wait' })
  await expect(toast(mia, 'Removed from the talent pool')).toBeVisible()
  await expect(names(mia)).toHaveText(['Never Applied'])
  await expect(heading(mia, 'Candidates')).toBeFocused()
  await mia.goto(`/dashboard/candidates/${url[0]!.id}`)
  await expect(heading(mia, 'Page not found')).toBeVisible()
})

test('nobody else sees it, also not any more', async ({ page, browser }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Pool Hidden')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  const mia = await addTeammate(page, browser, 'Mia Mate')
  await fillPool(board, 'Pat Pool', 'Paul Pool')

  // Without a job, so with "No candidates yet".
  await setRole(board)
  for (const path of ['/dashboard/candidates', pool]) {
    await mia.goto(path)
    await expect(mia.getByText('No candidates yet')).toBeVisible()
    await expect(switches(mia)).toHaveCount(0)
  }
  await setRole(board, 'can_review')
  await mia.goto(pool)
  await expect(names(mia)).toHaveText(['Ann One'])
  await expect(switches(mia)).toHaveCount(0)
  await names(mia).click()
  await expect(heading(mia, 'Ann One')).toBeVisible()
  await expect(add(mia)).toHaveCount(0)

  // They lose the right while the pool is open.
  await setRole(board, 'can_hire')
  await mia.goto(pool, { waitUntil: 'networkidle' })
  await expect(names(mia)).toHaveText(['Pat Pool', 'Paul Pool'])
  await setRole(board, 'can_review')
  const search = mia.getByLabel('Search by name or email')
  await search.fill('pool')
  await expect(mia.getByText('No candidates match')).toBeVisible()
  await expect(mia.getByRole('main').getByText('Pool')).toHaveCount(0)
  // Nor from what was in memory.
  await button(mia, 'Show all candidates').click()
  await expect(names(mia)).toHaveText(['Ann One'])
  await expect(switches(mia)).toHaveCount(0)
})

test('whoever gets the right back sees the switch again', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Pool Regained')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  const mia = await addTeammate(page, browser, 'Mia Mate')
  await fillPool(board, 'Pat Pool')
  const open = (name: string) =>
    mia.getByRole('link', { name, exact: true }).click()
  for (const where of ['the pool', 'a search', 'another page']) {
    await test.step(where, async () => {
      await setRole(board, 'can_hire')
      await mia.goto(pool, { waitUntil: 'networkidle' })
      await expect(names(mia)).toHaveText(['Pat Pool'])
      await setRole(board, 'can_review')
      if (where === 'a search') {
        await mia.getByLabel('Search by name or email').fill('ann')
      } else await comeBack(mia)
      await expect(names(mia)).toHaveText(['Ann One'])
      await expect(switches(mia)).toHaveCount(0)
      await mia.waitForLoadState('networkidle')
      if (where === 'another page') {
        await open('Home')
        await expect(heading(mia, 'Home')).toBeVisible()
      }
      await setRole(board, 'can_hire')
      await open('Candidates')
      await expect(switches(mia)).toBeVisible()
      await view(mia, 'Talent pool').click()
      await expect(names(mia)).toHaveText(['Pat Pool'])
    })
  }
})

test('the switch is there as soon as the page shows', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Pool Prompt')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  const mia = await addTeammate(page, browser, 'Mia Mate')
  await setRole(board, 'can_review')
  const open = (name: string) =>
    mia.getByRole('link', { name, exact: true }).click()
  await mia.goto('/dashboard/candidates', { waitUntil: 'networkidle' })
  await expect(switches(mia)).toHaveCount(0)
  await open('Home')
  await expect(heading(mia, 'Home')).toBeVisible()
  await mia.waitForLoadState('networkidle')
  await setRole(board, 'can_hire')

  // Without an answer, the page opens as it was.
  await mia.route('**/_serverFn/**', (route) => route.abort())
  await open('Candidates')
  await expect(names(mia)).toHaveText(['Ann One'])
  await expect(switches(mia)).toHaveCount(0)
  await open('Home')
  await expect(heading(mia, 'Home')).toBeVisible()
  await mia.unroute('**/_serverFn/**')

  // However long the server takes here, the page is still waiting.
  await mia.evaluate(() => {
    const start = window.setTimeout.bind(window)
    Object.assign(window, {
      setTimeout: (run: TimerHandler, ms = 0) => start(run, ms * 100),
    })
  })
  const shown = mia.evaluate(
    () =>
      new Promise<boolean>((resolve) =>
        new MutationObserver((_, observer) => {
          if (!document.querySelector('[role=group][aria-label=Filters]'))
            return
          observer.disconnect()
          resolve(
            document.querySelector('[role=group][aria-label=View]') !== null,
          )
        }).observe(document, { childList: true, subtree: true }),
      ),
  )
  await open('Candidates')
  expect(await shown).toBe(true)
})

test('the page does not wait for a slow answer about the switch', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Pool Slow')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  const mia = await addTeammate(page, browser, 'Mia Mate')
  await fillPool(board, 'Pat Pool')
  await setRole(board, 'can_review')
  const open = (name: string) =>
    mia.getByRole('link', { name, exact: true }).click()
  const openHome = async () => {
    await open('Home')
    await expect(heading(mia, 'Home')).toBeVisible()
  }
  await mia.goto('/dashboard/candidates', { waitUntil: 'networkidle' })
  await openHome()

  const first = jobsAnswer(mia)
  await open('Candidates')
  const { pathname } = new URL((await first).url())
  await expect(names(mia)).toHaveText(['Ann One'])

  let asked = 0
  let held = Promise.withResolvers<void>()
  await mia.route(
    (url) => url.pathname === pathname,
    async (route) => {
      asked++
      await held.promise
      await route.continue()
    },
  )
  const answer = async () => {
    const answered = mia.waitForResponse(
      (response) => new URL(response.url()).pathname === pathname,
    )
    held.resolve()
    await (await answered).finished()
  }
  /** Whether "Loading…" was there at any time since. */
  const watchLoading = async () => {
    const seen = await mia.evaluateHandle(() => {
      const result = { loading: false }
      new MutationObserver(() => {
        result.loading ||= document.body.innerText.includes('Loading…')
      }).observe(document, { childList: true, subtree: true })
      return result
    })
    return () => seen.evaluate(({ loading }) => loading)
  }
  const opensAtOnce = async (press: () => Promise<unknown>) => {
    held = Promise.withResolvers<void>()
    const wasLoading = await watchLoading()
    await press()
    await expect(heading(mia, 'Candidates')).toBeVisible({ timeout: 1000 })
    await expect(names(mia)).toHaveText(['Ann One'], { timeout: 1000 })
    await expect(switches(mia)).toHaveCount(0)
    expect(await wasLoading()).toBe(false)
  }

  await test.step('with Back', async () => {
    await names(mia).click()
    await expect(heading(mia, 'Ann One')).toBeVisible()
    await opensAtOnce(() => mia.goBack())
    expect(asked).toBe(1)
    // It says that nothing changed.
    await answer()
    await expect(names(mia)).toHaveText(['Ann One'])
    await expect(switches(mia)).toHaveCount(0)
  })
  await test.step('with a quick answer', async () => {
    await openHome()
    await open('Candidates')
    await expect(names(mia)).toHaveText(['Ann One'])
    expect(asked).toBe(2)
  })
  await test.step('through the menu, with the right to hire since', async () => {
    await openHome()
    await setRole(board, 'can_hire')
    await opensAtOnce(() => open('Candidates'))
    expect(asked).toBe(3)
    await answer()
    await expect(switches(mia)).toBeVisible()
    expect(asked).toBe(3)
    await view(mia, 'Talent pool').click()
    await expect(names(mia)).toHaveText(['Pat Pool'])
  })
})

test('an address of the talent pool waits for the answer about the switch', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Pool Awaited')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  const mia = await addTeammate(page, browser, 'Mia Mate')
  await fillPool(board, 'Pat Pool')
  await setRole(board, 'can_hire')
  await mia.goto(pool, { waitUntil: 'networkidle' })
  await expect(names(mia)).toHaveText(['Pat Pool'])

  // Of the list of jobs.
  let pathname = ''
  const openHome = async () => {
    await mia.getByRole('link', { name: 'Home', exact: true }).click()
    await expect(heading(mia, 'Home')).toBeVisible()
  }
  /** They lose the right on the page, and go on to another one. */
  const loseRight = async () => {
    await setRole(board, 'can_review')
    const jobs = jobsAnswer(mia)
    await comeBack(mia)
    pathname = new URL((await jobs).url()).pathname
    await expect(names(mia)).toHaveText(['Ann One'])
    await expect(switches(mia)).toHaveCount(0)
    await openHome()
  }
  /** Goes back while the list of jobs has no answer, and then lets it come. */
  const goBackSlowly = async () => {
    const held = Promise.withResolvers<void>()
    await mia.route(
      (url) => url.pathname === pathname,
      async (route) => {
        await held.promise
        await route.continue()
      },
      { times: 1 },
    )
    const seen = await mia.evaluateHandle(() => {
      const result = { rows: '' }
      new MutationObserver(() => {
        for (const row of document.querySelectorAll('tbody th'))
          result.rows += row.textContent
      }).observe(document, { childList: true, subtree: true })
      return result
    })
    await mia.goBack()
    await expect(mia.getByText('Loading…')).toBeVisible()
    // Longer than the list by job waits.
    await mia.waitForTimeout(500)
    await expect(mia.getByText('Loading…')).toBeVisible()
    expect(await seen.evaluate(({ rows }) => rows)).toBe('')
    held.resolve()
    return () => seen.evaluate(({ rows }) => rows)
  }

  await test.step('with the right to hire since', async () => {
    await loseRight()
    await setRole(board, 'can_hire')
    const rows = await goBackSlowly()
    await expect(names(mia)).toHaveText(['Pat Pool'])
    await expect(switches(mia)).toBeVisible()
    expect(await rows()).not.toContain('Ann One')
  })
  await test.step('still without it', async () => {
    await loseRight()
    await goBackSlowly()
    await expect(names(mia)).toHaveText(['Ann One'])
    await expect(switches(mia)).toHaveCount(0)
  })
  await test.step('without an answer', async () => {
    await openHome()
    await mia.route(
      (url) => url.pathname === pathname,
      (route) => route.abort(),
    )
    await mia.goBack()
    await expect(mia.getByText('Loading…')).toBeVisible()
    // After it has asked three times more.
    await expect(names(mia)).toHaveText(['Ann One'], { timeout: 15_000 })
    await expect(heading(mia, 'Candidates')).toBeVisible()
    await expect(switches(mia)).toHaveCount(0)
  })
})

/** A member who goes back to an address of the talent pool, from a page that
 * knows of no right to hire. */
async function poolTraveller(page: Page, browser: Browser, company: string) {
  await signUpWithCompany(page, 'Olga Owner', company)
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Patty Job'],
  })
  const mia = await addTeammate(page, browser, 'Mia Mate')
  await fillPool(board, 'Pat Pool', 'Zoe Pool')
  // Each address has other rows, by job and in the pool.
  const address = `${pool}&q=pat`
  const everyone = /^(Ann One,Patty Job|Patty Job,Ann One)$/

  let pathname = ''
  const loseRight = async () => {
    await setRole(board, 'can_hire')
    await mia.goto(address, { waitUntil: 'networkidle' })
    await expect(names(mia)).toHaveText(['Pat Pool'])
    await setRole(board, 'can_review')
    const jobs = jobsAnswer(mia)
    await comeBack(mia)
    pathname = new URL((await jobs).url()).pathname
    await expect(names(mia)).toHaveText(['Patty Job'])
    await expect(switches(mia)).toHaveCount(0)
    await mia.waitForLoadState('networkidle')
  }
  const openMenuLink = async () => {
    await mia.getByRole('link', { name: 'Candidates', exact: true }).click()
    await expect(names(mia)).toHaveCount(2)
    await expect(mia).toHaveURL(/\/candidates$/)
    await mia.waitForLoadState('networkidle')
  }
  /** Holds every answer about the jobs. */
  const holdJobs = async () => {
    const held = Promise.withResolvers<void>()
    let asked = 0
    await mia.route(
      (url) => url.pathname === pathname,
      async (route) => {
        asked++
        await held.promise
        await route.continue()
      },
    )
    return {
      asked: () => asked,
      answer: async () => {
        held.resolve()
        await mia.unrouteAll({ behavior: 'wait' })
      },
    }
  }
  /** Each set of rows that the page shows from now on, and whether the switch is
   * there. Without rows while something loads. */
  const watch = async () => {
    const seen = await mia.evaluateHandle(() => {
      const all: { rows: string; hasSwitch: boolean }[] = []
      const look = () => {
        const rows = Array.from(
          document.querySelectorAll('tbody th a'),
          (link) => link.textContent,
        ).join()
        const hasSwitch =
          document.querySelector('[role=group][aria-label=View]') !== null
        const last = all.at(-1)
        if (last?.rows !== rows || last.hasSwitch !== hasSwitch)
          all.push({ rows, hasSwitch })
      }
      look()
      new MutationObserver(look).observe(document, {
        childList: true,
        subtree: true,
        characterData: true,
      })
      return all
    })
    return () => seen.jsonValue()
  }
  /** Goes back while the answer is held, also until "Loading…" has come. */
  const goBackSlowly = async ({ untilLoading = false } = {}) => {
    const jobs = await holdJobs()
    const seen = await watch()
    await mia.goBack()
    await expect.poll(jobs.asked).toBe(1)
    if (untilLoading) await expect(mia.getByText('Loading…')).toBeVisible()
    // For a list that would come without the answer.
    else await mia.waitForTimeout(300)
    for (const { rows, hasSwitch } of await seen()) {
      expect(rows === '' || everyone.test(rows), rows).toBe(true)
      expect(hasSwitch).toBe(false)
    }
    await jobs.answer()
    return seen
  }

  return {
    mia,
    board,
    everyone,
    loseRight,
    openMenuLink,
    holdJobs,
    goBackSlowly,
    abortJobs: () =>
      mia.route(
        (url) => url.pathname === pathname,
        (route) => route.abort(),
      ),
  }
}

test('Back brings the talent pool and its switch together', async ({
  page,
  browser,
}) => {
  const { mia, board, everyone, loseRight, openMenuLink, goBackSlowly } =
    await poolTraveller(page, browser, 'Pool Travelled')
  /** The page before, and then the pool with the switch. */
  const bringsPool = async (options?: { untilLoading: boolean }) => {
    await setRole(board, 'can_hire')
    const seen = await goBackSlowly(options)
    await expect(names(mia)).toHaveText(['Pat Pool'])
    await expect(switches(mia)).toBeVisible()
    await mia.waitForLoadState('networkidle')
    expect((await seen()).filter(({ rows }) => rows)).toEqual([
      { rows: expect.stringMatching(everyone), hasSwitch: false },
      { rows: 'Pat Pool', hasSwitch: true },
    ])
  }

  await test.step('with the right to hire since', async () => {
    await loseRight()
    await openMenuLink()
    await bringsPool()
  })
  await test.step('after "Loading…" has come', async () => {
    await loseRight()
    await openMenuLink()
    await bringsPool({ untilLoading: true })
  })
  await test.step('after a reload, with everything still to load', async () => {
    await loseRight()
    await openMenuLink()
    await mia.reload({ waitUntil: 'networkidle' })
    await bringsPool()
  })
  await test.step('from another address of the pool', async () => {
    await loseRight()
    await button(mia, 'Reset').click()
    await expect(names(mia)).toHaveCount(2)
    await expect(mia).toHaveURL(/\?view=pool$/)
    await mia.waitForLoadState('networkidle')
    await bringsPool()
  })
})

test('Back to the talent pool without the right shows the list by job', async ({
  page,
  browser,
}) => {
  const { mia, loseRight, openMenuLink, holdJobs, goBackSlowly, abortJobs } =
    await poolTraveller(page, browser, 'Pool Untravelled')
  await test.step('with an answer', async () => {
    await loseRight()
    await openMenuLink()
    await goBackSlowly()
    await expect(names(mia)).toHaveText(['Patty Job'])
    await expect(switches(mia)).toHaveCount(0)
    await mia.waitForLoadState('networkidle')
    await expect(names(mia)).toHaveText(['Patty Job'])
    await expect(switches(mia)).toHaveCount(0)
  })
  await test.step('a search and a sort there do not wait', async () => {
    const jobs = await holdJobs()
    await expect(mia).toHaveURL(/view=pool/)
    await mia.getByLabel('Search by name or email').fill('')
    await expect(names(mia)).toHaveCount(2, { timeout: 2000 })
    await button(mia, 'Name').click()
    await expect(
      mia.getByRole('columnheader', { name: 'Name' }),
    ).toHaveAttribute('aria-sort', 'ascending', { timeout: 2000 })
    await expect(names(mia)).toHaveText(['Ann One', 'Patty Job'])
    await expect(mia).toHaveURL(/view=pool/)
    await expect(switches(mia)).toHaveCount(0)
    await jobs.answer()
  })
  await test.step('without an answer', async () => {
    await loseRight()
    await openMenuLink()
    await abortJobs()
    await mia.goBack()
    // After it has asked three times more.
    await expect(names(mia)).toHaveText(['Patty Job'], { timeout: 15_000 })
    await expect(heading(mia, 'Candidates')).toBeVisible()
    await expect(switches(mia)).toHaveCount(0)
  })
})

test('an email address wraps before its @', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Pool Addresses')
  const people = {
    Short: ['a', '@b.example'],
    Usual: ['thandiwe.novak', '@example.com'],
    Hyphens: ['ann-marie', '@north-bay.example'],
    'Wide Name': [
      'wolfeschlegelsteinhausenbergerdorff.maximiliane',
      '@b.example',
    ],
    'Wide Domain': ['ann', '@wolfeschlegelsteinhausenbergerdorff-maxi.example'],
  }
  const order = Object.keys(people)
  const board = await createBoard(page, 'Cook', { Applied: order })
  await fillPool(board, ...order)
  for (const [name, parts] of Object.entries(people))
    await queryDatabase(
      'open',
      `update candidate set email = $3
       from job
       where job.id = $1 and full_name = $2
         and candidate.organization_id = job.organization_id`,
      [jobOf(board), name, parts.join('')],
    )
  const wrapped = new Set<string>()
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 800 })
    for (const path of ['/dashboard/candidates', pool, `${board}?view=table`])
      await test.step(`${path} at ${width}`, async () => {
        await page.goto(path)
        for (const [name, parts] of Object.entries(people)) {
          const email = page.getByText(parts.join(''), { exact: true })
          await expect(email).toBeVisible()
          const { lines, copied, inside } = await email.evaluate((element) => {
            const range = document.createRange()
            range.selectNodeContents(element)
            getSelection()?.removeAllRanges()
            getSelection()?.addRange(range)
            const selected = String(getSelection())
            const column = element.closest('th')!.getBoundingClientRect().right
            const fits = [...range.getClientRects()].every(
              ({ right }) => right <= column,
            )
            const tops = new Map<number, string>()
            const texts = document.createTreeWalker(
              element,
              NodeFilter.SHOW_TEXT,
            )
            while (texts.nextNode()) {
              const text = texts.currentNode as Text
              for (let at = 0; at < text.length; at++) {
                range.setStart(text, at)
                range.setEnd(text, at + 1)
                const top = Math.round(range.getBoundingClientRect().top)
                tops.set(top, (tops.get(top) ?? '') + text.data[at])
              }
            }
            return {
              lines: [...tops.values()],
              copied: selected,
              inside: fits,
            }
          })
          expect(copied).toBe(parts.join(''))
          expect(inside, name).toBe(true)
          if (lines.length === 1) continue
          wrapped.add(name)
          // Too wide for a line of its own, so it breaks inside as well.
          if (name === 'Wide Name') continue
          const [first, ...rest] = lines
          expect([first, rest.join('')]).toEqual(parts)
          if (name !== 'Wide Domain') expect(rest).toHaveLength(1)
        }
        expect(await sideways(page)).toBeLessThanOrEqual(0)
      })
  }
  expect([...wrapped].sort()).toEqual(order.slice(1).sort())
})

test('someone of whom only the sample job has an application', async ({
  page,
}) => {
  const company = 'Pool Sample'
  await signUpWithCompany(page, 'Olga Owner', company, { sample: true })
  const [sample] = await queryDatabase<{ email: string }>(
    'open',
    `select email from candidate join organization on organization.id = organization_id
     where name = $1 and is_sample limit 1`,
    [company],
  )
  await page.goto(pool)
  await button(page, 'Add person').click()
  const dialog = page.getByRole('dialog', { name: 'Add to talent pool' })
  await dialog.getByLabel('Full name').fill('Real Rita')
  await dialog.getByLabel('Email').fill(sample!.email)
  await page.keyboard.press('Enter')
  await expect(heading(page, 'Real Rita')).toBeVisible()
  const why =
    'Their only application is in the sample job, which does not count, so removing them means deleting them. Owners and admins can'
  await added(page).click()
  await expect(menu(page)).toContainText(
    `${why} do that below, under Personal data.`,
  )
  await expect(menu(page).getByRole('button')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByRole('table').getByRole('link').click()
  await expect(page.getByRole('combobox', { name: 'Stage' })).toBeVisible()
  await added(page).click()
  await expect(menu(page)).toContainText(`${why} delete them.`)
  await expect(menu(page).getByRole('button')).toHaveCount(0)
})

test('the switch stays in its place when one view is empty', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Pool Steady')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  const jobs = '/dashboard/candidates'
  const check = async (inJobs: string, inPool: string) => {
    const shown = { Jobs: inJobs, 'Talent pool': inPool }
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 800 })
      const places: unknown[] = []
      const look = async (name: keyof typeof shown) => {
        await expect(page.getByText(shown[name])).toBeVisible()
        places.push(await switches(page).boundingBox())
      }
      for (const [path, here, other] of [
        [jobs, 'Jobs', 'Talent pool'],
        [pool, 'Talent pool', 'Jobs'],
      ] as const) {
        await page.goto(path, { waitUntil: 'networkidle' })
        await look(here)
        await view(page, other).click()
        await look(other)
        await view(page, here).click()
        await look(here)
      }
      expect(new Set(places.map((place) => JSON.stringify(place))).size).toBe(1)
    }
  }
  await check('1 candidate across', 'The talent pool is empty')
  await fillPool(board, 'Pat Pool')
  await queryDatabase('open', 'delete from application where job_id = $1', [
    jobOf(board),
  ])
  await check('No candidates yet', '1 person in the talent pool')
})

test('nothing takes a press before the page is ready', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Pool Early')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  const dialog = page.getByRole('dialog', { name: 'Add to talent pool' })
  for (const text of ['The talent pool is empty', '1 person in']) {
    const release = await holdScripts(page)
    await page.goto(pool, { waitUntil: 'commit' })
    await expect(page.getByText(text)).toBeVisible()
    for (const control of [
      view(page, 'Jobs'),
      view(page, 'Talent pool'),
      button(page, 'Add person'),
    ])
      await expect(control).toBeDisabled()
    await release()
    await button(page, 'Add person').click()
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await view(page, 'Jobs').click()
    await expect(names(page)).toHaveText(['Ann One'])
    await fillPool(board, 'Pat Pool')
  }
})

test('the buttons above the table of a job are on one line', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Pool Bar')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await page.setViewportSize({ width: 1234, height: 800 })
  await page.goto(`${board}?view=table`)
  const bar = page.getByRole('group', { name: 'Selected candidates' })
  const buttons = bar.getByRole('button')
  await expect(buttons).toHaveCount(5)
  const look = async () => ({
    bar: await bar.boundingBox(),
    tops: await buttons.evaluateAll((all) =>
      all.map((one) => one.getBoundingClientRect().top),
    ),
  })
  const before = await look()
  expect(new Set(before.tops).size).toBe(1)
  await page.getByLabel('Select Ann One').check()
  await expect(bar).toContainText('1 candidate selected')
  expect(await look()).toEqual(before)
})

test('switches, filters, shows more and goes back', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Pool Switch')
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two'],
  })
  const people = Array.from(
    { length: 25 },
    (_, index) => `Person ${String.fromCharCode(65 + index)}`,
  )
  await fillPool(board, ...people)
  await page.goto('/dashboard/candidates?q=ann', { waitUntil: 'networkidle' })
  await expect(names(page)).toHaveText(['Ann One'])
  const place = (await switches(page).boundingBox())!

  // While the other view loads, nothing of this one is there.
  let release = await holdReload(page)
  await view(page, 'Talent pool').click()
  await expect(view(page, 'Talent pool')).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(page.getByRole('main').getByText('Loading…')).toBeVisible()
  await expect(names(page)).toHaveCount(0)
  await expect(page.getByText(/matches|across/)).toHaveCount(0)
  expect(await switches(page).boundingBox()).toEqual(place)
  release()
  await page.unrouteAll({ behavior: 'wait' })
  await expect(names(page)).toHaveText(people.slice(0, 20))
  await expect(page).toHaveURL(pool)
  await expect(page.getByText('25 people in the talent pool')).toBeVisible()
  await expect(view(page, 'Talent pool')).toBeFocused()
  expect(await switches(page).boundingBox()).toEqual(place)

  await expect(page.getByText('Showing 20 of 25 people')).toBeVisible()
  await button(page, 'Show 5 more').press('Enter')
  await expect(names(page)).toHaveText(people)
  await expect(names(page).nth(20)).toBeFocused()
  await page.reload({ waitUntil: 'networkidle' })
  await expect(names(page)).toHaveCount(25)

  const search = page.getByLabel('Search by name or email')
  await search.fill('person c')
  await expect(page.getByText('1 person matches')).toBeVisible()
  await expect(names(page)).toHaveText(['Person C'])
  await search.fill('nobody at all')
  await expect(page.getByText('No people match')).toBeVisible()
  await expect(
    page.getByText('Try part of a name or email, or remove a filter.'),
  ).toBeVisible()
  await button(page, 'Show everyone').click()
  await expect(names(page)).toHaveCount(20)
  await search.fill('person')
  await expect(page.getByText('25 people match')).toBeVisible()
  await button(page, 'Reset').press('Enter')
  await expect(page.getByText('25 people in the talent pool')).toBeVisible()
  await expect(search).toBeFocused()

  // The other way, and Back.
  await page.evaluate(() => sessionStorage.clear())
  await page.goto(pool, { waitUntil: 'networkidle' })
  release = await holdReload(page)
  await view(page, 'Jobs').click()
  await expect(view(page, 'Jobs')).toHaveAttribute('aria-pressed', 'true')
  await expect(names(page)).toHaveCount(0)
  await expect(page.getByText(/talent pool$/)).toHaveCount(0)
  release()
  await page.unrouteAll({ behavior: 'wait' })
  await expect(names(page)).toHaveText(['Ben Two', 'Ann One'])
  await expect(page).toHaveURL('/dashboard/candidates')
  await page.goBack()
  await expect(names(page)).toHaveText(people.slice(0, 20))
  await expect(view(page, 'Talent pool')).toHaveAttribute(
    'aria-pressed',
    'true',
  )
})

test('a row without the tag of the filter stays until its tags close', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Pool Tag Leaves')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await fillPool(board, 'Ann One', 'Ben Two')
  await queryDatabase(
    'open',
    `with added as (
       insert into tag (organization_id, name, position)
       select organization_id, 'Dutch', 0 from job where id = $1
       returning id, organization_id
     )
     insert into candidate_tag (organization_id, candidate_id, tag_id)
     select added.organization_id, candidate.id, added.id
     from added join candidate using (organization_id)
     where candidate.pooled_at is not null`,
    [jobOf(board)],
  )
  await page.goto(pool)
  await page.getByLabel('Tag', { exact: true }).selectOption('Dutch')
  await expect(page.getByText('2 people match')).toBeVisible()
  for (const [name, next] of [
    ['Ben Two', page.getByRole('link', { name: 'Ann One' })],
    ['Ann One', button(page, 'Show everyone')],
  ] as const) {
    await button(page, `Tags of ${name}`).click()
    const dutch = page.getByRole('listbox').getByRole('option', {
      name: 'Dutch',
    })
    await dutch.click()
    await expect(dutch).toHaveAttribute('aria-selected', 'false')
    await page.waitForLoadState('networkidle')
    await expect(page.getByRole('row', { name })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('row', { name })).toHaveCount(0)
    await expect(next).toBeFocused()
  }
})

test('fits a phone, also with long names', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Pool Widths')
  const long = 'Wolfeschlegelsteinhausenbergerdorffxyz'
  const usual = 'Maximiliane Oberhauser-Li'
  const board = await createBoard(page, 'Cook', { Applied: [long, usual] })
  await fillPool(board, long, usual)
  await page.setViewportSize({ width: 375, height: 800 })
  const fits = async (what: string) =>
    expect(await sideways(page), what).toBeLessThanOrEqual(0)
  for (const name of [long, usual]) {
    await page.goto(pool)
    await expect(names(page)).toHaveText([long, usual])
    await fits('the pool')
    // It wraps, and ends before the next column.
    const first = names(page).first()
    const lines = await first.evaluate((link) => {
      const text = document.createRange()
      text.selectNodeContents(link)
      const column = link.closest('th')!.getBoundingClientRect()
      return [...text.getClientRects()].map(
        ({ right }) => right <= column.right,
      )
    })
    expect(lines.length).toBeGreaterThan(1)
    expect(lines).not.toContain(false)
    await page.getByRole('link', { name }).click()
    await expect(heading(page, name)).toBeVisible()
    await fits('the candidate')
    await added(page).click()
    await expect(menu(page)).toBeVisible()
    await fits('the menu')
    await button(menu(page), 'Remove from talent pool').click()
    await expect(question(page)).toBeVisible()
    await fits('the question')
    await button(question(page), 'Cancel').click()
    await page.goto(board)
    await page.getByRole('link', { name }).click()
    await expect(added(page)).toBeVisible()
    await fits('the application')
  }
  await page.goto(pool)
  await expect(async () => {
    await button(page, 'Add person').click()
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 1000 })
  }).toPass()
  await fits('the dialog')

  await page.goto(`${board}?view=table`)
  const table = page.getByRole('table')
  const place = () =>
    table.evaluate((element) => {
      const { top, height } = element.getBoundingClientRect()
      return { top: top + window.scrollY, height }
    })
  const before = await place()
  await page.getByLabel(`Select ${long}`).check()
  await expect(page.getByText('1 candidate selected')).toBeVisible()
  expect(await place()).toEqual(before)
  await fits('the table')
})

test.describe('with billing on', () => {
  test.use({ baseURL: 'http://localhost:3105' })

  test('a read-only company can look, and not add or remove', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Pool Lapsed')
    await createDraft(page, 'Cook', 'Work')
    await page.goto(pool)
    const person = button(page, 'Add person')
    const dialog = page.getByRole('dialog', { name: 'Add to talent pool' })
    await expect(async () => {
      await person.click()
      await expect(dialog).toBeVisible({ timeout: 1000 })
    }).toPass()
    await dialog.getByLabel('Full name').fill('Nora Never')
    await dialog.getByLabel('Email').fill('nora@example.com')
    await button(dialog, 'Add to talent pool').click()
    await expect(heading(page, 'Nora Never')).toBeVisible()
    // With an application, so that they can be removed.
    await queryDatabase(
      'billing',
      `insert into application
         (organization_id, job_id, candidate_id, stage_id, origin)
       select organization_id, stage.job_id, candidate.id, stage.id, 'sourced'
       from candidate join stage using (organization_id)
       where candidate.full_name = 'Nora Never' and stage.name = 'Applied'`,
      [],
    )
    await queryDatabase(
      'billing',
      `update subscription set trial_ends_at = now() - interval '1 minute'
       where organization_id = (select id from organization where name = $1)`,
      ['Pool Lapsed'],
    )
    const refused = 'This account is read-only until an owner chooses a plan.'
    await page.reload()
    await added(page).click()
    await button(menu(page), 'Remove from talent pool').click()
    await button(question(page), 'Remove').click()
    await expect(toast(page, refused)).toBeVisible()
    await expect(added(page)).toBeFocused()

    await page.goto(pool)
    await expect(names(page)).toHaveText(['Nora Never'])
    await expect(async () => {
      await person.click()
      await expect(dialog).toBeVisible({ timeout: 1000 })
    }).toPass()
    await dialog.getByLabel('Full name').fill('Someone Else')
    await dialog.getByLabel('Email').fill('else@example.com')
    await button(dialog, 'Add to talent pool').click()
    await expect(dialog.getByText(refused)).toBeVisible()
  })
})
