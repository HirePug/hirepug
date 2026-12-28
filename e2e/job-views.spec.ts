import type { FrameLocator, Page } from '@playwright/test'
import {
  closeJob,
  createDraft,
  expect,
  newVisitor,
  publishJob,
  queryDatabase,
  script,
  signUpWithCompany,
  test,
  website,
  widget,
} from './fixtures.ts'

type Server = Parameters<typeof queryDatabase>[0]

/** The views of all of a company's jobs. */
async function viewsOf(company: string, server: Server = 'open') {
  const [row] = await queryDatabase<{ views: number }>(
    server,
    `select coalesce(sum(count), 0)::int as views
     from job_view_daily join organization on organization.id = organization_id
     where organization.name = $1`,
    [company],
  )
  return row!.views
}

/** The page does not wait for its count, so one too many could come later. */
async function expectViews(
  page: Page,
  company: string,
  views: number,
  server?: Server,
) {
  await expect.poll(() => viewsOf(company, server)).toBe(views)
  await page.waitForLoadState('networkidle')
  expect(await viewsOf(company, server)).toBe(views)
}

const chrome =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'
const googlebot =
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'

test('each load of an open job counts, but not those of bots', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Head Count')
  const address = await publishJob(page, 'Usher')
  const visitor = await newVisitor(browser, baseURL)
  for (let n = 0; n < 3; n++) {
    await visitor.goto(address)
    await expect(visitor.getByRole('heading', { name: 'Usher' })).toBeVisible()
  }
  await expectViews(visitor, 'Head Count', 3)
  expect(await visitor.context().cookies()).toEqual([])
  for (let n = 0; n < 3; n++) await visitor.goto('/embed/head-count/usher')
  await expectViews(visitor, 'Head Count', 6)

  const load = (agent: string) =>
    visitor.request.get(address, { headers: { 'User-Agent': agent } })
  for (const agent of [googlebot, '']) {
    const response = await load(agent)
    expect(response.status()).toBe(200)
    expect(await response.text()).toContain('Usher')
  }
  // Three at the same moment, after which the bots would be there too.
  const answers = await Promise.all([1, 2, 3].map(() => load(chrome)))
  for (const answer of answers) {
    expect(answer.headers()['set-cookie']).toBeUndefined()
  }
  await expectViews(visitor, 'Head Count', 9)

  // The list, a closed job and a draft do not count, also for the team.
  await closeJob(page)
  await expect(page.getByText('Job closed')).toBeVisible()
  await page.goto(address)
  await expect(page.getByText('Preview. This job is closed')).toBeVisible()
  await createDraft(page, 'Stagehand', 'Ropes')
  const id = page.url().split('/').at(-2)!
  await page.goto(`/jobs/head-count/${id}`)
  await expect(page.getByText('Preview. This job is a draft')).toBeVisible()
  expect((await visitor.goto(address))!.status()).toBe(404)
  await visitor.goto('/jobs/head-count')
  await expectViews(page, 'Head Count', 9)
})

test('a click on a job counts once, and only looking at its link does not', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Window Lookers')
  const first = await publishJob(page, 'Gazer')
  await publishJob(page, 'Peeker')
  using site = await website(script(baseURL, 'data-org="window-lookers"'))
  const visitor = await newVisitor(browser, baseURL)
  const list = first.replace(/\/gazer$/, '')
  let views = 0
  for (const at of [visitor, widget(visitor)] as (Page | FrameLocator)[]) {
    const isPage = at === visitor
    const link = (name: string) => at.getByRole('link', { name })
    const opened = (name: string) =>
      expect(at.getByRole('heading', { name })).toBeVisible()
    await visitor.goto(isPage ? list : site.url)
    await visitor.waitForLoadState('networkidle')
    const loadsAhead = () =>
      visitor.waitForResponse(
        (response) =>
          response.url().includes('/_serverFn/') &&
          response.request().method() === 'GET',
      )

    // By the pointer, and by the focus.
    let ahead = loadsAhead()
    await link('Gazer').hover()
    await ahead
    ahead = loadsAhead()
    await link('Peeker').focus()
    await ahead
    await expectViews(visitor, 'Window Lookers', views)

    await link('Gazer').click()
    await opened('Gazer')
    await expectViews(visitor, 'Window Lookers', ++views)

    // A click while the page is still being loaded ahead, as every tap does.
    await link('All jobs').or(link('Back to all jobs')).click()
    // That link was where the first job is now, which is then loaded ahead.
    await visitor.mouse.move(0, 0)
    await expect(link('Peeker')).toBeVisible()
    await visitor.waitForLoadState('networkidle')
    const held = Promise.withResolvers<void>()
    const hold = visitor.waitForRequest('**/_serverFn/**')
    await visitor.route('**/_serverFn/**', async (route) => {
      await held.promise
      await route.continue()
    })
    await link('Peeker').hover()
    await hold
    await link('Peeker').click()
    held.resolve()
    await opened('Peeker')
    await visitor.unroute('**/_serverFn/**')
    await expectViews(visitor, 'Window Lookers', ++views)

    // From one job straight to the other. The part of the page that is for
    // applying loads nothing.
    await visitor.evaluate(() => history.go(-2))
    await opened('Gazer')
    await expectViews(visitor, 'Window Lookers', ++views)
    if (isPage) {
      await link('Apply for this job').click()
      await expect(visitor).toHaveURL(/#apply$/)
      await expectViews(visitor, 'Window Lookers', views)
    }
  }
})

test.describe('with a hostname for careers pages', () => {
  test.use({ baseURL: 'http://localhost:3104' })

  test('a job counts once, also after the redirect to it', async ({
    page,
    browser,
    baseURL,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Side Door')
    const address = await publishJob(page, 'Porter')
    const visitor = await newVisitor(browser)
    await visitor.goto(`${baseURL}/jobs/side-door/porter`)
    await expect(visitor).toHaveURL(address)
    await expectViews(visitor, 'Side Door', 1, 'careers')
  })
})

test('a count that cannot be saved stops nobody from applying', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Lost Count')
  const address = await publishJob(page, 'Abacist')
  // Any count for this company is refused.
  const [org] = await queryDatabase<{ id: string }>(
    'open',
    'select id from organization where name = $1',
    ['Lost Count'],
  )
  await queryDatabase(
    'open',
    `alter table job_view_daily add constraint lost_count
     check (organization_id <> '${org!.id}')`,
    [],
  )
  const applyAs = async (name: string) => {
    const visitor = await newVisitor(browser, baseURL)
    await visitor.goto(address)
    await visitor.getByLabel('Full name').fill(name)
    await visitor.getByLabel('Email').fill(`${name}@example.com`)
    await visitor.getByLabel(/Resume/).setInputFiles({
      name: 'cv.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.7'),
    })
    await visitor.getByRole('checkbox').check()
    // Faster than any person, the form counts as spam.
    await visitor.waitForTimeout(3000)
    await visitor.getByRole('button', { name: 'Send application' }).click()
    await expect(
      visitor.getByRole('heading', { name: 'Thank you for applying' }),
    ).toBeVisible()
    return visitor
  }
  try {
    await applyAs('abe')
    expect(await viewsOf('Lost Count')).toBe(0)
  } finally {
    await queryDatabase(
      'open',
      'alter table job_view_daily drop constraint lost_count',
      [],
    )
  }
  // Counted again: only the page, not the sending or the thank-you page.
  await expectViews(await applyAs('ada'), 'Lost Count', 1)
})
