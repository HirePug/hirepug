import type { Page } from '@playwright/test'
import {
  addTeammate,
  createBoard,
  emailedLink,
  expect,
  newVisitor,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const events = '/dashboard/events'
const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' })
const main = (page: Page) => page.getByRole('main')
const title = (page: Page) =>
  page.getByRole('heading', { name: 'Events', level: 1 })
const choice = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const rows = (page: Page) => main(page).getByRole('listitem')
const people = (page: Page) => rows(page).getByRole('link', { name: /^Per / })
const row = (page: Page, name: string) => rows(page).filter({ hasText: name })
const loading = (page: Page) => main(page).getByText('Loading…')
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - innerWidth)

async function expectChosen(page: Page, when: string, who: string) {
  for (const name of ['Upcoming', 'Past', 'Mine', 'All'])
    await expect(choice(page, name)).toHaveAttribute(
      'aria-pressed',
      String(name === when || name === who),
    )
}

/** Gives someone an interview that starts in so many minutes, with these people
 * of the team, by their first names. */
const plan = (
  name: string,
  minutes: number,
  team: string[],
  { status = 'scheduled', includeCandidate = true } = {},
) =>
  queryDatabase(
    'open',
    `with planned as (
       insert into interview (organization_id, application_id, starts_at,
         duration_minutes, time_zone, status, include_candidate)
       select application.organization_id, application.id,
         date_trunc('minute', now()) + make_interval(mins => $2::int), 30,
         'UTC', $4, $5::boolean
       from application join candidate on candidate.id = candidate_id
       where full_name = $1
       returning id, organization_id
     )
     insert into interview_interviewer (organization_id, interview_id, user_id)
     select planned.organization_id, planned.id, user_id
     from planned join member using (organization_id)
     join "user" on "user".id = user_id
     where split_part("user".name, ' ', 1) = any(string_to_array($3, ','))`,
    [name, String(minutes), team.join(','), status, String(includeCandidate)],
  )

/** Holds back or breaks what the page asks for, from now on. */
async function holdAsking(page: Page) {
  const held = Promise.withResolvers<'continue' | 'abort'>()
  await page.route('**/_serverFn/**', async (route) => {
    await route[await held.promise]()
  })
  return {
    release: () => held.resolve('continue'),
    fail: () => held.resolve('abort'),
  }
}

test('everyone finds their interviews, and those of the jobs they share', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Eventful Bakery')
  const mia = await addTeammate(page, browser, 'Mia Member')

  // All four views are empty.
  await page.goto('/dashboard')
  await expect(menu(page).getByRole('link')).toContainText([
    'Candidates',
    'Events',
    'Reports',
  ])
  await menu(page).getByRole('link', { name: 'Events', exact: true }).click()
  await expect(title(page)).toBeVisible()
  await expect(page).toHaveURL(events)
  await expect(page).toHaveTitle('Events · HirePug')
  await expectChosen(page, 'Upcoming', 'Mine')
  await expect(main(page)).toContainText('No interviews coming up')
  await expect(main(page)).toContainText(
    'Interviews where you are an interviewer show up here.',
  )
  const plans = (who: Page) =>
    main(who).getByRole('link', { name: 'Choose someone to interview' })
  await expect(plans(page)).toHaveAttribute('href', '/dashboard/candidates')
  await choice(page, 'All').click()
  await expect(main(page)).toContainText(
    'Interviews for jobs whose candidates you can see show up here.',
  )
  await expect(plans(page)).toBeVisible()
  await choice(page, 'Past').click()
  await expect(main(page)).toContainText('No past interviews')
  await expect(main(page)).toContainText(
    'Interviews show up here once they are over.',
  )
  await expect(plans(page)).toHaveCount(0)
  await choice(page, 'Mine').click()
  await expect(main(page)).toContainText(
    'Interviews where you were an interviewer show up here once they are over.',
  )
  await mia.goto(events)
  await expect(main(mia)).toContainText('No interviews coming up')
  await expect(plans(mia)).toHaveCount(0)

  const long = `Per ${'Wolfeschlegelsteinhausenbergerdorff'.repeat(2)}`
  const board = await createBoard(page, 'Senior'.repeat(20), {
    Applied: [long, 'Per Both', 'Per Olga', 'Per Nobody', 'Per Canceled'],
  })
  await queryDatabase(
    'open',
    `insert into job_member (organization_id, job_id, user_id, role)
     select job.organization_id, job.id, user_id, 'can_review'
     from job join member using (organization_id)
     where job.id = $1 and member.role = 'member'`,
    [board.split('/')[3]!],
  )
  await createBoard(page, 'Secret job', { Applied: ['Per Secret'] })
  for (const sign of [1, -1]) {
    await plan(long, sign * 2000, ['Mia'], { includeCandidate: false })
    await plan('Per Both', sign * 3000, ['Olga', 'Mia'])
    await plan('Per Olga', sign * 4000, ['Olga'])
    await plan('Per Nobody', sign * 5000, [])
    await plan('Per Canceled', sign * 60, ['Olga', 'Mia'], {
      status: 'canceled',
    })
    await plan('Per Secret', sign * 6000, ['Olga', 'Mia'])
  }
  await plan('Per Olga', 90, ['Olga'], { status: 'completed' })

  const upcoming = ['Per Both', 'Per Olga', 'Per Secret']
  await page.goto('/dashboard')
  await expect(people(page)).toHaveText(upcoming)
  await page.goto(events)
  await expect(people(page)).toHaveText(upcoming)
  await expect(row(page, 'Per Both')).toContainText('30 minutes')
  await expect(row(page, 'Per Both')).toContainText(
    'With Mia Member, Olga Owner',
  )
  // Nobody was invited.
  await expect(row(page, 'Per Both')).not.toContainText('answer')
  await expect(row(page, 'Per Both')).toContainText('Video call')
  await choice(page, 'All').click()
  await expect(people(page)).toHaveText([
    long,
    'Per Both',
    'Per Olga',
    'Per Nobody',
    'Per Secret',
  ])
  await expectChosen(page, 'Upcoming', 'All')
  await expect(row(page, long)).toContainText('Team only')
  await expect(row(page, 'Per Nobody')).toContainText('With nobody')
  await choice(page, 'Past').click()
  const past = [
    'Per Olga',
    long,
    'Per Both',
    'Per Olga',
    'Per Nobody',
    'Per Secret',
  ]
  await expect(people(page)).toHaveText(past)
  await expect(rows(page).first()).toContainText('Completed')
  await expect(main(page).getByText('Completed')).toHaveCount(1)
  await expect(main(page)).not.toContainText('Video call')

  // The address keeps the view.
  await page.reload()
  await expectChosen(page, 'Past', 'All')
  await expect(people(page)).toHaveText(past)
  await page.goBack()
  await expectChosen(page, 'Upcoming', 'All')
  await expect(people(page)).toHaveCount(5)
  await page.goBack()
  await expectChosen(page, 'Upcoming', 'Mine')
  await expect(people(page)).toHaveText(upcoming)
  await page.goto(`${events}?when=never&who=them`)
  await expectChosen(page, 'Upcoming', 'Mine')
  await expect(people(page)).toHaveText(upcoming)

  // A member on a phone. Never the job they are not on.
  await mia.setViewportSize({ width: 375, height: 667 })
  await mia.goto('/dashboard/jobs')
  await menu(mia).getByRole('link', { name: 'Events', exact: true }).click()
  await expect(people(mia)).toHaveText([long, 'Per Both'])
  await expectChosen(mia, 'Upcoming', 'Mine')
  expect(await overflow(mia)).toBeLessThanOrEqual(0)
  await choice(mia, 'All').click()
  await expect(people(mia)).toHaveText([
    long,
    'Per Both',
    'Per Olga',
    'Per Nobody',
  ])
  expect(await overflow(mia)).toBeLessThanOrEqual(0)
  await choice(mia, 'Past').click()
  await expect(people(mia)).toHaveCount(5)
  expect(await overflow(mia)).toBeLessThanOrEqual(0)
  await expect(main(mia)).not.toContainText('Secret')
  await people(mia).nth(2).click()
  await expect(
    mia.getByRole('heading', { name: 'Per Both', level: 1 }),
  ).toBeVisible()
  await expect(mia).toHaveURL(/\/dashboard\/applications\/[0-9a-f-]{36}/)
})

test('a row shows what the candidate answered', async ({ page, browser }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Answered Events')
  await createBoard(page, 'Baker', { Applied: ['Per Answer'] })
  await page.getByRole('link', { name: 'Per Answer' }).click()
  await page.getByRole('button', { name: 'Add interview' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Date', { exact: true }).fill('2099-01-06')
  await dialog.getByLabel('Start time').fill('14:00')
  await dialog.getByLabel(/^Email the candidate/).check()
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0)
  await menu(page).getByRole('link', { name: 'Events', exact: true }).click()
  await expect(row(page, 'Per Answer')).toContainText('No answer yet')
  await expect(main(page)).toContainText('6 Jan 2099')

  const accept = await emailedLink(
    'open',
    'Per.Answer@example.com',
    'Your interview',
  )
  const [email] = await queryDatabase<{ text: string }>(
    'open',
    `select data->>'text' as text from pgboss.job
     where name = 'email' and data->>'text' like '%' || $1 || '%'`,
    [accept],
  )
  const visitor = await newVisitor(browser, new URL(accept).origin)
  await visitor.goto(email!.text.match(/Decline interview: (\S+)/)![1]!)
  await visitor.getByRole('button', { name: 'Decline interview' }).click()
  await expect(visitor.getByText('You declined this interview.')).toBeVisible()

  await menu(page).getByRole('link', { name: 'Home' }).click()
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
  await menu(page).getByRole('link', { name: 'Events', exact: true }).click()
  await expect(row(page, 'Per Answer')).toContainText('Declined')
  await expect(main(page)).not.toContainText('No answer yet')
})

test('more than fifty come in parts, and a slow or lost answer is seen', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Fifty Events')
  const number = (n: number) => `Per ${String(n).padStart(3, '0')}`
  const all = Array.from({ length: 104 }, (_, n) => number(n))
  await createBoard(page, 'Cook', { Applied: [...all, 'Per Next'] })
  await plan('Per Next', 60, ['Olga'])
  await queryDatabase(
    'open',
    `with planned as (
       insert into interview (organization_id, application_id, starts_at,
         duration_minutes, time_zone)
       select application.organization_id, application.id,
         date_trunc('minute', now())
           - make_interval(hours => 1 + substr(full_name, 5)::int), 30, 'UTC'
       from application join candidate on candidate.id = candidate_id
       join organization on organization.id = application.organization_id
       where organization.name = $1 and full_name ~ '^Per [0-9]'
       returning id, organization_id
     )
     insert into interview_interviewer (organization_id, interview_id, user_id)
     select planned.organization_id, planned.id, user_id
     from planned join member using (organization_id)`,
    ['Fifty Events'],
  )
  await page.goto(events)
  await expect(people(page)).toHaveText(['Per Next'])

  // A reload that fails leaves the page as it is.
  const entry = menu(page).getByRole('link', { name: 'Events', exact: true })
  await page.route('**/*', (route) => route.abort())
  for (const reload of [
    () => entry.click(),
    () => page.evaluate(() => dispatchEvent(new Event('visibilitychange'))),
  ]) {
    const lost = page.waitForEvent('requestfailed')
    await reload()
    await lost
    await expect(people(page)).toHaveText(['Per Next'])
    await expectChosen(page, 'Upcoming', 'Mine')
  }
  await page.unroute('**/*')

  // The rows of the view before are gone at once, and the switches stay.
  const slow = await holdAsking(page)
  await choice(page, 'Past').click()
  await expect(loading(page)).toBeVisible()
  await expectChosen(page, 'Past', 'Mine')
  await expect(choice(page, 'Past')).toBeFocused()
  await expect(people(page)).toHaveCount(0)
  slow.release()
  await expect(people(page)).toHaveText(all.slice(0, 50))
  await page.unroute('**/_serverFn/**')

  const more = choice(page, 'Show more')
  // Without a connection, the list stays.
  await page.route('**/*', (route) => route.abort())
  await more.click()
  const problem = page.getByText('HirePug could not be reached.')
  await expect(problem).toBeVisible()
  await expect(people(page)).toHaveCount(50)
  await page.unroute('**/*')
  await more.click()
  await expect(people(page)).toHaveText(all.slice(0, 100))
  await expect(problem).toHaveCount(0)
  await expect(people(page).nth(50)).toBeFocused()

  // The last press takes the button away.
  await more.focus()
  await page.keyboard.press('Enter')
  await expect(people(page)).toHaveText(all)
  await expect(more).toHaveCount(0)
  await expect(people(page).nth(100)).toBeFocused()

  // Back from an application, they are all still there.
  await people(page).nth(102).click()
  await expect(
    page.getByRole('heading', { name: number(102), level: 1 }),
  ).toBeVisible()
  await page.goBack()
  await expect(people(page)).toHaveText(all)

  // A view that cannot be loaded.
  await page.route('**/_serverFn/**', (route) => route.abort())
  await choice(page, 'All').click()
  await expect(
    page.getByRole('heading', { name: 'This page could not be loaded' }),
  ).toBeVisible()
  await page.unroute('**/_serverFn/**')
  await page.getByRole('link', { name: 'Try again' }).click()
  await expectChosen(page, 'Past', 'All')
  await expect(people(page)).toHaveText(all.slice(0, 50))
})

test('a press on "Show more" during a reload is not lost', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Reloaded Events')
  await createBoard(page, 'Cook', { Applied: ['Per Often'] })
  for (let n = 1; n <= 51; n++) await plan('Per Often', n * 60, ['Olga'])
  await page.goto('/dashboard')
  await menu(page).getByRole('link', { name: 'Events', exact: true }).click()
  await expect(people(page)).toHaveCount(50)
  await menu(page).getByRole('link', { name: 'Jobs' }).click()
  await expect(
    page.getByRole('heading', { name: 'Jobs', level: 1 }),
  ).toBeVisible()
  // The page opens from memory, and asks for the newest list.
  const slow = await holdAsking(page)
  await menu(page).getByRole('link', { name: 'Events', exact: true }).click()
  await expect(people(page)).toHaveCount(50)
  const more = choice(page, 'Show more')
  await more.click()
  await expect(more).toHaveAttribute('aria-disabled', 'true')
  slow.release()
  await expect(people(page)).toHaveCount(51)
  await expect(more).toHaveCount(0)
})
