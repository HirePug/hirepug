import type { Page } from '@playwright/test'
import {
  createDraft,
  expect,
  newVisitor,
  publishDraft,
  publishJob,
  queryDatabase,
  shareDialog,
  signUpWithCompany,
  test,
} from './fixtures.ts'

// HirePug Cloud, with the fake payment driver: its checkout always succeeds
// and reaches the real webhook code as Creem's event.

const organizationOf = `(select id from organization where slug = $1)`

const subscriptionOf = (slug: string) =>
  queryDatabase<{ plan: string; interval: string; status: string }>(
    'billing',
    `select plan, interval, status from subscription where organization_id = ${organizationOf}`,
    [slug],
  )

/** Open jobs straight in the database, faster than publishing each. */
const addOpenJobs = (server: 'billing' | 'open', slug: string, n: number) =>
  queryDatabase(
    server,
    `insert into job (organization_id, title, slug, status, published_at, description,
       workplace_type, employment_type, salary_currency, salary_period)
     select ${organizationOf}, 'Extra ' || n, 'extra-' || n, 'open', now(),
       '<p>Work</p>', 'remote', 'full_time', 'USD', 'year'
     from generate_series(1, $2::int) n`,
    [slug, String(n)],
  )

async function choosePlan(page: Page, plan: string, yearly = false) {
  await page.goto('/settings/billing')
  if (yearly) {
    await page.getByRole('button', { name: 'Yearly: 2 months free' }).click()
  }
  await page.getByRole('button', { name: `Choose ${plan}` }).click()
  await expect(
    page.getByText(`${plan}, paid ${yearly ? 'yearly' : 'monthly'}`),
  ).toBeVisible()
}

test.describe('with billing on', () => {
  test.use({ baseURL: 'http://localhost:3105' })

  test('a trial has room for 3 open jobs, and a plan makes room for more', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Trial Jobs')
    await expect(page.getByText('14 days left in your trial.')).toBeVisible()
    for (const title of ['One', 'Two', 'Three']) await publishJob(page, title)

    await createDraft(page, 'Four', 'Join us')
    const fourth = page.url()
    await page.getByRole('button', { name: 'Publish' }).click()
    await expect(page.getByText(/Your plan allows 3 open jobs/)).toBeVisible()
    await expect(shareDialog(page)).toHaveCount(0)

    await page.getByRole('link', { name: 'Choose a plan' }).click()
    await expect(page.getByText('Trial (Starter)')).toBeVisible()
    await page.getByRole('button', { name: 'Choose Growth' }).click()
    await expect(page.getByText('Growth, paid monthly')).toBeVisible()
    await expect(page.getByText('3 of 10')).toBeVisible()
    await expect(page.getByText(/left in your trial/)).toBeHidden()

    await page.goto(fourth)
    await publishDraft(page)
  })

  test('a smaller plan waits until enough jobs are closed', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Big Team')
    await choosePlan(page, 'Growth')
    await addOpenJobs('billing', 'big-team', 8)
    await page.reload()
    await expect(page.getByText('8 of 10')).toBeVisible()

    await page.getByRole('button', { name: 'Choose Starter' }).click()
    await expect(
      page.getByText('Starter allows 3 open jobs. Close 5 jobs first.'),
    ).toBeVisible()
    expect(await subscriptionOf('big-team')).toMatchObject([{ plan: 'growth' }])

    await queryDatabase(
      'billing',
      `update job set status = 'closed'
       where organization_id = ${organizationOf} and slug in ('extra-1', 'extra-2', 'extra-3', 'extra-4', 'extra-5')`,
      ['big-team'],
    )
    await page.reload()
    await page.getByRole('button', { name: 'Choose Starter' }).click()
    await expect(page.getByText('Your plan was changed.')).toBeVisible()
    await expect(page.getByText('Starter, paid monthly')).toBeVisible()
  })

  test('paying yearly checks out the yearly product', async ({ page }) => {
    await signUpWithCompany(page, 'Owner', 'Yearly Co')
    await page.goto('/settings/billing')
    await page.getByRole('button', { name: 'Yearly: 2 months free' }).click()
    await expect(
      page.getByRole('listitem', { name: 'Growth' }).getByText('$990'),
    ).toBeVisible()

    const checkout = page.waitForRequest(/\/api\/billing\/fake-checkout/)
    await page.getByRole('button', { name: 'Choose Growth' }).click()
    const product = new URL((await checkout).url()).searchParams.get('product')
    expect(product).toBe('prod_e2e_growth_annual')

    await expect(page.getByText('Growth, paid yearly')).toBeVisible()
    expect(await subscriptionOf('yearly-co')).toEqual([
      { plan: 'growth', interval: 'annual', status: 'active' },
    ])
  })

  test('of two paid checkouts the last one stays, and owners are told', async ({
    page,
    context,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Twice Co')
    // Opens a checkout without paying.
    let opened = ''
    const checkouts = '**/api/billing/fake-checkout*'
    await page.route(checkouts, (route) => {
      opened = route.request().url()
      return route.abort()
    })
    const openCheckout = async (plan: string) => {
      opened = ''
      await page.goto('/settings/billing')
      // Does nothing until React is ready.
      await expect(async () => {
        await page
          .getByRole('button', { name: `Choose ${plan}` })
          .click({ timeout: 1000 })
        await expect.poll(() => opened, { timeout: 2000 }).not.toBe('')
      }).toPass()
      return opened
    }
    const starter = await openCheckout('Starter')
    const growth = await openCheckout('Growth')
    await page.unroute(checkouts)
    expect(await subscriptionOf('twice-co')).toMatchObject([
      { status: 'trialing' },
    ])

    await page.clock.install()
    await page.goto(starter)
    await expect(page.getByText('Starter, paid monthly')).toBeVisible()
    const message = page
      .getByRole('status')
      .filter({ hasText: 'You paid for more than one plan.' })
    await expect(message).toHaveCount(0)

    // The second payment reaches HirePug while the first tab is open.
    const second = await context.newPage()
    await second.goto(growth)
    await expect(second.getByText('Growth, paid monthly')).toBeVisible()
    await page.bringToFront()
    await page.clock.runFor(4000)
    await expect(page.getByText('Growth, paid monthly')).toBeVisible()
    await expect(message).toContainText(
      /We canceled Starter, paid monthly, on \d+ \w+ \d{4}\. That payment is not refunded automatically\./,
    )
    await expect(
      message.getByRole('link', { name: 'mohit@hirepug.com' }),
    ).toHaveAttribute('href', 'mailto:mohit@hirepug.com')

    // Two minutes after the checkout, the page stops asking.
    await page.clock.runFor(120_000)
    let asked = 0
    page.on('request', (request) => {
      if (request.url().includes('/_serverFn/')) asked++
    })
    await page.clock.runFor(30_000)
    expect(asked).toBe(0)

    await queryDatabase(
      'billing',
      `update replaced_subscription set canceled_at = null
       where organization_id = ${organizationOf}`,
      ['twice-co'],
    )
    await page.goto('/settings/billing')
    await expect(message).toContainText(
      'We are still canceling Starter, paid monthly, so it may renew. If this message is still here tomorrow, email mohit@hirepug.com.',
    )
    await expect(message).not.toContainText('We canceled')

    // Nobody but owners gets this, from the server either.
    await queryDatabase(
      'billing',
      `update member set role = 'admin' where organization_id = ${organizationOf}`,
      ['twice-co'],
    )
    const refused = await page.goto('/settings/billing')
    expect(await refused!.text()).not.toContain('replacedPlans')
    await expect(page.getByText('Only owners can do this.')).toBeVisible()
    await expect(message).toHaveCount(0)
  })

  test.describe('far from the server', () => {
    test.use({ timezoneId: 'Pacific/Kiritimati' })

    test('the day a plan was canceled is the same on the server and in the browser', async ({
      page,
    }) => {
      await signUpWithCompany(page, 'Owner', 'Far Co')
      await queryDatabase(
        'billing',
        `insert into replaced_subscription
           (id, organization_id, plan, interval, was_running, canceled_at)
         select 'sub_far', ${organizationOf}, 'starter', 'monthly', true,
           date_trunc('day', now(), 'UTC') - interval '12 hours'`,
        ['far-co'],
      )
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.goto('/settings/billing')
      // Answers only once React is ready.
      await expect(async () => {
        await page
          .getByRole('button', { name: 'Yearly: 2 months free' })
          .click()
        await expect(page.getByText('a year').first()).toBeVisible({
          timeout: 500,
        })
      }).toPass()
      await expect(page.getByText('We canceled Starter')).toBeVisible()
      expect(errors).toEqual([])
    })
  })

  test('after the trial, nothing changes and no one can apply until a plan is chosen', async ({
    page,
    browser,
    baseURL,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Expired Co')
    const jobUrl = await publishJob(page, 'Gardener')
    await queryDatabase(
      'billing',
      `update subscription set trial_ends_at = now() - interval '1 minute'
       where organization_id = ${organizationOf}`,
      ['expired-co'],
    )

    await page.goto('/dashboard/jobs/new')
    await expect(
      page.getByText(/read-only until a plan is chosen/),
    ).toBeVisible()
    await page.getByLabel('Job title').fill('Florist')
    await page.getByRole('textbox', { name: 'Description' }).fill('Flowers')
    await page.getByRole('button', { name: 'Save draft' }).click()
    await expect(
      page.getByText(
        'This account is read-only until an owner chooses a plan.',
      ),
    ).toBeVisible()

    await page.goto('/settings/stages')
    const remove = page.getByRole('button', { name: 'Delete Offer' })
    // Does nothing until React is ready.
    await expect(async () => {
      await remove.click()
      await expect(
        page.getByText(
          'This account is read-only until an owner chooses a plan.',
        ),
      ).toBeVisible({ timeout: 1000 })
    }).toPass()
    await expect(remove).toBeVisible()

    const visitor = await newVisitor(browser, baseURL)
    await visitor.goto(jobUrl)
    await expect(
      visitor.getByText('This job is not accepting applications right now.'),
    ).toBeVisible()
    await expect(
      visitor.getByRole('button', { name: 'Send application' }),
    ).toHaveCount(0)

    await choosePlan(page, 'Starter')
    await page.goto('/dashboard')
    await expect(
      page.getByText(/read-only until a plan is chosen/),
    ).toBeHidden()
    await visitor.reload()
    await expect(
      visitor.getByRole('button', { name: 'Send application' }),
    ).toBeVisible()
  })

  test('"Powered by HirePug" can be hidden on Growth, not on Starter or in the trial', async ({
    page,
    browser,
    baseURL,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Brand Co')
    await publishJob(page, 'Painter')
    const visitor = await newVisitor(browser, baseURL)
    const poweredBy = visitor.getByRole('link', { name: 'Powered by HirePug' })

    await page.goto('/settings/careers')
    await expect(page.getByText('Your plan always shows it.')).toBeVisible()
    await expect(
      page.getByRole('group', { name: 'Powered by HirePug' }),
    ).toHaveCount(0)
    // Even set behind HirePug's back, the trial cannot hide it.
    await queryDatabase(
      'billing',
      `update organization set hide_branding = true where slug = $1`,
      ['brand-co'],
    )
    await visitor.goto('/jobs/brand-co')
    await expect(poweredBy).toBeVisible()

    await choosePlan(page, 'Growth')
    await page.goto('/settings/careers')
    await page
      .getByRole('group', { name: 'Powered by HirePug' })
      .getByRole('button', { name: 'Show' })
      .click()
    await expect(page.getByText('"Powered by HirePug" is shown.')).toBeVisible()
    await visitor.reload()
    await expect(poweredBy).toBeVisible()
    await page
      .getByRole('group', { name: 'Powered by HirePug' })
      .getByRole('button', { name: 'Hide' })
      .click()
    await expect(
      page.getByText('"Powered by HirePug" is hidden.'),
    ).toBeVisible()
    await visitor.reload()
    await expect(visitor.getByText('Painter')).toBeVisible()
    await expect(poweredBy).toHaveCount(0)

    await choosePlan(page, 'Starter')
    await visitor.reload()
    await expect(poweredBy).toBeVisible()
  })

  test('deleting the company cancels its plan, and says so first', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Leaving Co')
    await choosePlan(page, 'Growth')
    const notice = page.getByText(
      'Your Growth plan is canceled right away, and no further payments are taken. What you already paid is not refunded automatically.',
    )
    const open = async () => {
      await page.goto('/settings/organization')
      await page.getByRole('button', { name: 'Delete organization' }).click()
      await expect(
        page.getByRole('heading', { name: 'Delete Leaving Co?' }),
      ).toBeVisible()
    }
    const setStatus = (status: string) =>
      queryDatabase(
        'billing',
        `update subscription set status = $2 where organization_id = ${organizationOf}`,
        ['leaving-co', status],
      )
    await setStatus('canceled')
    await open()
    await expect(notice).toHaveCount(0)
    await setStatus('past_due')
    await open()
    await expect(notice).toBeVisible()
    await setStatus('active')
    await open()
    await expect(notice).toBeVisible()

    await page.getByLabel('Type "Leaving Co" to confirm').fill('Leaving Co')
    const remove = page.getByRole('button', { name: 'Delete for good' })
    // After a failure, the box stays open with the name.
    await page.route('**/_serverFn/**', (route) => route.abort(), { times: 1 })
    await remove.click()
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(remove).toBeEnabled()

    let send = () => {}
    const held = new Promise<void>((resolve) => (send = resolve))
    await page.route('**/_serverFn/**', async (route) => {
      await held
      await route.continue()
    })
    await remove.click()
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByText('Deleting the organization…')).toBeVisible()
    await expect(remove).toBeDisabled()
    await expect(
      page.getByRole('button', { name: 'Keep organization' }),
    ).toBeDisabled()
    send()
    await expect(page).toHaveURL(/\/create-organization$/)
    expect((await page.request.get('/jobs/leaving-co')).status()).toBe(404)
  })

  test('a read-only company without a plan can be deleted', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Lapsed Co')
    await queryDatabase(
      'billing',
      `update subscription set trial_ends_at = now() - interval '1 minute'
       where organization_id = ${organizationOf}`,
      ['lapsed-co'],
    )
    await page.goto('/settings/organization')
    await page.getByRole('button', { name: 'Delete organization' }).click()
    await page.getByLabel('Type "Lapsed Co" to confirm').fill('Lapsed Co')
    await expect(page.getByText(/plan is canceled/)).toHaveCount(0)
    await page.getByRole('button', { name: 'Delete for good' }).click()
    await expect(page).toHaveURL(/\/create-organization$/)
  })
})

test('with billing off, there is no billing page and no limit', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'No Billing')
  await expect(page.getByText(/left in your trial/)).toHaveCount(0)
  await page.goto('/settings/billing')
  await expect(
    page.getByRole('heading', { name: 'Page not found' }),
  ).toBeVisible()

  await addOpenJobs('open', 'no-billing', 19)
  await publishJob(page, 'Number Twenty')
  const counted = await queryDatabase<{ open: string }>(
    'open',
    `select count(*) as open from job where organization_id = ${organizationOf} and status = 'open'`,
    ['no-billing'],
  )
  expect(counted).toEqual([{ open: '20' }])
})
