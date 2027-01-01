import type { Page } from '@playwright/test'
import {
  agreeBox,
  createDraft,
  expect,
  newVisitor,
  publishDraft,
  publishJob,
  queryDatabase,
  shareDialog,
  signUpWithCompany,
  test,
  uniqueEmail,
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

const howToPay = (page: Page, name: 'Monthly' | 'Yearly') =>
  page.getByRole('group', { name: 'How to pay' }).getByRole('button', { name })

async function chooseHowToPay(page: Page, name: 'Monthly' | 'Yearly') {
  const button = howToPay(page, name)
  // Does nothing until React is ready.
  await expect(async () => {
    await button.click()
    await expect(button).toHaveAttribute('aria-pressed', 'true', {
      timeout: 500,
    })
  }).toPass()
}

async function choosePlan(page: Page, plan: string, yearly = false) {
  await page.goto('/settings/billing')
  if (yearly) await chooseHowToPay(page, 'Yearly')
  await page.getByRole('button', { name: `Choose ${plan}` }).click()
  await expect(
    page.getByText(`${plan}, paid ${yearly ? 'yearly' : 'monthly'}`),
  ).toBeVisible()
}

// The bar at the top is a status too, and comes first.
const planMessage = (page: Page) => page.getByRole('status').last()

const roomForThree =
  'You can have 3 open jobs at the moment. Close one, or get room for more in Settings, Billing.'
const brandingShown =
  'It always shows on a trial and on Starter. Growth, Scale and Unlimited can hide it once they are paid for.'
const confirmationNotSent =
  'Not sent during your trial. Once you have paid for a plan, everyone who applies for this job gets it.'
const templateNotSent =
  /^Not sent during your trial\. Once you have paid for a plan, sent as soon as someone applies\.?$/

const thankYou = 'Thank you. Your plan is active.'
const waitingLine =
  'Thank you. Your plan appears here as soon as the payment is confirmed. You do not need to choose a plan again.'

const lateLine =
  'Your payment has not arrived yet. If you completed the checkout, email mohit@hirepug.com before you choose a plan again.'

const barLink = (page: Page) =>
  page.getByRole('link', { name: 'Choose a plan' })
const readOnlyUntil = (page: Page, what: string) =>
  page.getByText(
    `This account is read-only until ${what}. You can still see, export and delete everything.`,
    { exact: true },
  )

const choosePlanButtons = (page: Page) =>
  page.getByRole('button', { name: /^Choose / })

const chooseAgain = (page: Page) =>
  page.getByRole('alertdialog', { name: 'Choose a plan again?' })

/** The question before a running plan is changed. */
const changeQuestion = (page: Page) =>
  page.getByRole('alertdialog', { name: /^Change / })

async function confirmChange(page: Page) {
  const dialog = changeQuestion(page)
  await dialog
    .getByRole('button', { name: /^(Change plan|Switch to \w+)$/ })
    .click()
  // It names the plans too.
  await expect(dialog).toHaveCount(0)
}

const rightAway =
  'The change takes effect right away. If there is more to pay, you are charged now.'

/** Comes back to the tab. Playwright's are always visible, so tell it. */
const lookAgain = (page: Page) =>
  page.evaluate(() =>
    window.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  )

const planCard = (page: Page, plan: string) =>
  page.getByRole('listitem', { name: plan })

/** The card of the running plan, when the other way of paying is chosen. */
async function expectSwitch(
  page: Page,
  plan: string,
  to: 'yearly' | 'monthly',
) {
  const card = planCard(page, plan)
  await expect(card.getByText('Your plan', { exact: true })).toBeVisible()
  await expect(card.getByRole('button')).toHaveText(`Switch to ${to}`)
  await expect(choosePlanButtons(page)).toHaveCount(3)
  await expect(page.getByText('Your plan', { exact: true })).toHaveCount(2)
}

const toasts = (page: Page) => page.locator('[data-sonner-toast]')
const closeButton = (page: Page) =>
  toasts(page).getByRole('button', { name: 'Close message' })

/** Changes the plan behind the back of the open page. */
const setPlan = (
  slug: string,
  { plan, interval, status }: Record<'plan' | 'interval' | 'status', string>,
) =>
  queryDatabase(
    'billing',
    `update subscription set plan = $2, interval = $3, status = $4 where organization_id = ${organizationOf}`,
    [slug, plan, interval, status],
  )

/** A first payment for Growth that did not arrive, with 9 days of the trial left. */
const failFirstPayment = (slug: string, status: 'past_due' | 'canceled') =>
  queryDatabase(
    'billing',
    `update subscription set plan = 'growth', status = $2, has_run = false,
       provider_subscription_id = 'sub_' || $1, provider_customer_id = 'cust_' || $1,
       current_period_end = now() + interval '30 days',
       trial_ends_at = now() + interval '9 days'
     where organization_id = ${organizationOf}`,
    [slug, status],
  )

const endTrial = (slug: string) =>
  queryDatabase(
    'billing',
    `update subscription set trial_ends_at = now() - interval '1 minute' where organization_id = ${organizationOf}`,
    [slug],
  )

/** Back to a page that waits for a payment, where plans can be chosen at once. */
async function comeBackWaiting(page: Page) {
  await page.goto('/settings/billing?checkout=done')
  await page.goto('/dashboard')
  await page.goBack()
  await expect(planMessage(page)).toHaveText(lateLine)
}

async function expectWaiting(page: Page) {
  await expect(planMessage(page)).toHaveText(waitingLine)
  await expect(choosePlanButtons(page)).toHaveCount(4)
  for (const button of await choosePlanButtons(page).all()) {
    await expect(button).toBeDisabled()
  }
}

async function expectNoSidewaysScroll(page: Page) {
  await page.setViewportSize({ width: 375, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  )
}

/** As in a browser that does not keep what is in view in place by itself. */
const stopScrollAnchoring = (page: Page) =>
  page.addStyleTag({ content: '* { overflow-anchor: none !important }' })

const scrollFromBottom = (page: Page, distance: number) =>
  page.evaluate((fromBottom) => {
    const { scrollHeight, clientHeight } = document.documentElement
    window.scrollTo(0, scrollHeight - clientHeight - fromBottom)
  }, distance)

const topOfScale = (page: Page) =>
  planCard(page, 'Scale').evaluate((card) => card.getBoundingClientRect().top)

/** The cards have not moved, or only as far up as the button that was pressed
 * needs to be above the message that came. Returns the new place. */
async function expectInPlace(page: Page, before: number) {
  await expect(async () => {
    const button = await page
      .getByRole('button', { name: 'Choose Scale' })
      .boundingBox()
    const message = await toasts(page).first().boundingBox()
    const lifted = before - (await topOfScale(page))
    const covered = button!.y + button!.height + lifted > message!.y
    const room = message!.y - button!.y - button!.height
    expect(Math.abs(covered ? room - 16 : lifted)).toBeLessThanOrEqual(1)
  }).toPass({ timeout: 3000 })
  return topOfScale(page)
}

/** Opens the page once React is ready, without a press on "How to pay". */
const openBilling = (page: Page) =>
  page.goto('/settings/billing', { waitUntil: 'networkidle' })

/** A payment that HirePug hears of while the page stays as it is. */
async function payElsewhere(
  page: Page,
  interval: 'monthly' | 'annual' = 'monthly',
) {
  const paid = await page.request.get(
    `/api/billing/fake-checkout?product=prod_e2e_growth_${interval}`,
    { maxRedirects: 0 },
  )
  expect(paid.status()).toBe(303)
}

/**
 * Lets the page look for its plan only once a choice has its answer. Returns
 * the checkouts that the page opens.
 */
async function chooseBeforeLooking(page: Page) {
  const answered = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'POST') {
      const response = await route.fetch()
      answered.resolve()
      return route.fulfill({ response })
    }
    await answered.promise
    return route.continue()
  })
  const checkouts: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/fake-checkout')) checkouts.push(request.url())
  })
  return checkouts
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
    await expect(page.getByText(roomForThree)).toBeVisible()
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
    await confirmChange(page)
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
    await confirmChange(page)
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

  test('while a payment is awaited no other plan can be chosen, and its arrival is said', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Wait Co')
    await page.goto('/settings/billing?checkout=done')
    await expectWaiting(page)
    await expectNoSidewaysScroll(page)
    await page.setViewportSize({ width: 1280, height: 720 })
    // Prices can be compared.
    await chooseHowToPay(page, 'Yearly')

    // The link to this page does not end the wait.
    const region = await planMessage(page).elementHandle()
    await page.getByRole('link', { name: 'Billing', exact: true }).click()
    await page.waitForResponse((response) =>
      response.url().includes('/_serverFn/'),
    )
    await expect(page).toHaveURL(/\/settings\/billing\?checkout=done$/)
    await expectWaiting(page)
    await expect(page.getByText('14 days left in your trial.')).toBeVisible()
    await expect(barLink(page)).toHaveCount(0)

    await payElsewhere(page)
    await expect(page.getByText('Growth, paid monthly')).toBeVisible()
    await expect(planMessage(page)).toHaveText(thankYou)
    // Screen readers only announce what changes in an element they know.
    expect(await region.evaluate((element) => element.textContent)).toBe(
      thankYou,
    )
    expect(await region.evaluate((element) => element.isConnected)).toBe(true)
    await expect(page.getByRole('link', { name: 'Choose a plan' })).toHaveCount(
      0,
    )
    await expect(
      page.getByRole('button', { name: 'Choose Starter' }),
    ).toBeEnabled()
    await expectNoSidewaysScroll(page)

    // Seen at once by those who come back later, but only for an active plan.
    await page.reload()
    await expect(planMessage(page)).toHaveText(thankYou)
    for (const status of ['past_due', 'canceled']) {
      await queryDatabase(
        'billing',
        `update subscription set status = $2 where organization_id = ${organizationOf}`,
        ['wait-co', status],
      )
      await page.reload()
      await expect(
        page.getByText(
          status === 'canceled' ? 'Canceled, works until' : 'Payment failed.',
        ),
      ).toBeVisible()
      await expect(page.getByText(thankYou)).toHaveCount(0)
    }
  })

  test('the status asks to choose a plan once the paid plan ends, not while its payment is awaited', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Ending Co')
    await queryDatabase(
      'billing',
      `update subscription set trial_ends_at = now() - interval '1 minute'
       where organization_id = ${organizationOf}`,
      ['ending-co'],
    )
    const asks = page.getByText('Choose a plan to make changes')
    // From the first paint: this is what the server sends.
    const sent = await page.goto('/settings/billing?checkout=done')
    expect(await sent!.text()).not.toMatch(
      /until a plan is chosen|Choose a plan/,
    )
    await expectWaiting(page)
    await expect(readOnlyUntil(page, 'a payment arrives')).toBeVisible()
    await expect(barLink(page)).toHaveCount(0)
    await expectNoSidewaysScroll(page)
    await page.setViewportSize({ width: 1280, height: 720 })
    await expect(
      page.getByText('Read-only. Nothing has been deleted.'),
    ).toBeVisible()
    await expect(asks).toHaveCount(0)

    await payElsewhere(page)
    await expect(planMessage(page)).toHaveText(thankYou)

    // The page still looks for payments, and finds that the plan has ended.
    await queryDatabase(
      'billing',
      `update subscription set status = 'canceled', current_period_end = now()
       where organization_id = ${organizationOf}`,
      ['ending-co'],
    )
    await expect(asks).toBeVisible()
    await expect(readOnlyUntil(page, 'a plan is chosen')).toBeVisible()
    await expect(barLink(page)).toBeVisible()
    await expect(planMessage(page)).toBeEmpty()
    // No payment is awaited any more, so choosing does not ask first.
    await page.route('**/api/billing/fake-checkout*', (route) =>
      route.fulfill({ status: 204 }),
    )
    const checkout = page.waitForRequest(/\/api\/billing\/fake-checkout/)
    await page.getByRole('button', { name: 'Choose Growth' }).click()
    expect((await checkout).url()).toContain('product=prod_e2e_growth_monthly')

    // A later visit after a checkout waits again, and no other page does.
    await page.getByRole('link', { name: 'Home', exact: true }).click()
    // The address changes before the page does.
    await expect(page.getByRole('heading', { level: 1 })).not.toHaveText(
      'Settings',
    )
    await expect(readOnlyUntil(page, 'a plan is chosen')).toBeVisible()
    await page.goBack()
    await expect(readOnlyUntil(page, 'a payment arrives')).toBeVisible()
    await expect(barLink(page)).toHaveCount(0)
    await page.goto('/settings/billing')
    await expect(readOnlyUntil(page, 'a plan is chosen')).toBeVisible()
    await expect(barLink(page)).toBeVisible()

    // Someone who cannot pay is sent to an owner.
    await queryDatabase(
      'billing',
      `update member set role = 'admin' where organization_id = ${organizationOf}`,
      ['ending-co'],
    )
    await page.goto('/dashboard')
    await expect(readOnlyUntil(page, 'a plan is chosen')).toBeVisible()
    await expect(page.getByText('Ask an owner to choose one.')).toBeVisible()
    await expect(barLink(page)).toHaveCount(0)
  })

  test('two minutes without a payment, and plans can be chosen again', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Unpaid Co')
    const growth = page.getByRole('button', { name: 'Choose Growth' })

    await page.clock.install()
    await page.goto('/settings/billing?checkout=done')
    await chooseHowToPay(page, 'Yearly')
    await page.clock.runFor(90_000)
    await expectWaiting(page)
    const region = await planMessage(page).elementHandle()
    await page.clock.runFor(30_000)
    await expect(growth).toBeEnabled()
    await expect(planMessage(page)).toHaveText(lateLine)
    // Screen readers only announce what changes in an element they know.
    expect(await region.evaluate((element) => element.textContent)).toBe(
      lateLine,
    )
    const trial = page.getByText('14 days left in your trial.')
    await expect(trial).toBeVisible()
    await expect(barLink(page)).toHaveCount(0)
    const email = planMessage(page).getByRole('link', {
      name: 'mohit@hirepug.com',
    })
    await expect(email).toHaveAttribute('href', 'mailto:mohit@hirepug.com')
    await howToPay(page, 'Monthly').focus()
    await page.keyboard.press('Shift+Tab')
    await expect(email).toBeFocused()
    await expectNoSidewaysScroll(page)
    await page.setViewportSize({ width: 1280, height: 720 })

    // Choosing asks first, because they may have paid already.
    const sent: string[] = []
    page.on('request', (request) => {
      if (request.method() === 'POST') sent.push(request.url())
    })
    const dialog = chooseAgain(page)
    const cancel = dialog.getByRole('button', { name: 'Cancel' })
    await growth.click()
    await expect(dialog).toHaveAccessibleDescription(lateLine)
    await expect(cancel).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    const dialogEmail = dialog.getByRole('link', { name: 'mohit@hirepug.com' })
    await expect(dialogEmail).toBeFocused()
    await expect(dialogEmail).toHaveAttribute(
      'href',
      'mailto:mohit@hirepug.com',
    )
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(growth).toBeFocused()

    await page.setViewportSize({ width: 375, height: 667 })
    await growth.click()
    const proceed = dialog.getByRole('button', { name: 'Continue to checkout' })
    for (const part of [dialog, dialogEmail, cancel, proceed]) {
      await expect(part).toBeInViewport({ ratio: 1 })
    }
    await expectNoSidewaysScroll(page)
    await cancel.click()
    await expect(dialog).toHaveCount(0)
    await expect(growth).toBeFocused()
    expect(sent).toEqual([])
    await expect(toasts(page)).toHaveCount(0)
    await page.setViewportSize({ width: 1280, height: 720 })

    // Going on starts a checkout, and the browser stays on this page.
    const checkouts: string[] = []
    await page.route('**/api/billing/fake-checkout*', (route) => {
      checkouts.push(route.request().url())
      return route.fulfill({ status: 204 })
    })
    await growth.click()
    await proceed.click()
    await expect(dialog).toHaveCount(0)
    await expect.poll(() => checkouts).toHaveLength(1)
    expect(checkouts[0]).toContain('product=prod_e2e_growth_annual')
    expect(sent).toHaveLength(1)

    // A payment that comes this late still counts.
    await payElsewhere(page)
    await page.clock.runFor(4000)
    await expect(page.getByText('Growth, paid monthly')).toBeVisible()
    await expect(planMessage(page)).toHaveText(thankYou)
    await expect(trial).toHaveCount(0)
    await expect(toasts(page)).toHaveCount(0)
  })

  test('Back from the checkout without paying, a plan can be chosen', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Back Co')
    const growth = page.getByRole('button', { name: 'Choose Growth' })
    let leaves = false
    await page.route('**/api/billing/fake-checkout*', (route) =>
      leaves
        ? route.fulfill({ contentType: 'text/html', body: 'At the checkout' })
        : // The browser stays on the page.
          route.fulfill({ status: 204 }),
    )
    await page.goto('/settings/billing')
    await expect(planMessage(page)).toBeEmpty()
    await chooseHowToPay(page, 'Yearly')
    const left = page.waitForRequest(/\/api\/billing\/fake-checkout/)
    await growth.click()
    await left
    await expect(growth).toBeDisabled()

    // Browsers that keep the page in memory restore it like this.
    await page.evaluate(() =>
      window.dispatchEvent(
        new PageTransitionEvent('pageshow', { persisted: true }),
      ),
    )
    await expect(growth).toBeEnabled()

    leaves = true
    await growth.click()
    await expect(page.getByText('At the checkout')).toBeVisible()
    await page.goBack()
    await expect(growth).toBeEnabled()
    await expect(planMessage(page)).toBeEmpty()

    // Also to a page that waited for an earlier checkout.
    await comeBackWaiting(page)
    await growth.click()
    await expect(chooseAgain(page)).toBeVisible()
    await expect(page.getByText('At the checkout')).toHaveCount(0)

    // It asks every time, also after Back from that checkout.
    await chooseAgain(page)
      .getByRole('button', { name: 'Continue to checkout' })
      .click()
    await expect(page.getByText('At the checkout')).toBeVisible()
    await page.goBack()
    await growth.click()
    await expect(chooseAgain(page)).toBeVisible()
  })

  test('a checkout that does not start after the question can be tried again', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Refused Checkout Co')
    await comeBackWaiting(page)
    await page.route('**/_serverFn/**', (route) =>
      route.request().method() === 'POST' ? route.abort() : route.continue(),
    )
    await page.getByRole('button', { name: 'Choose Growth' }).click()
    await chooseAgain(page)
      .getByRole('button', { name: 'Continue to checkout' })
      .click()
    await expect(toasts(page)).toBeVisible()
    await expect(chooseAgain(page)).toHaveCount(0)
    for (const button of await choosePlanButtons(page).all()) {
      await expect(button).toBeEnabled()
    }
    await expect(page.locator('body')).not.toBeFocused()
  })

  for (const plan of ['Growth', 'Scale']) {
    test(`a payment for Growth that arrives while the page asks about ${plan} closes the question, and a message says so`, async ({
      page,
    }) => {
      const company = `Asked ${plan} Co`
      await signUpWithCompany(page, 'Owner', company)
      await comeBackWaiting(page)
      await page.setViewportSize({ width: 375, height: 667 })
      const pressed = page.getByRole('button', { name: `Choose ${plan}` })
      const card = page.getByRole('listitem', {
        name: plan,
        // Behind the question.
        includeHidden: true,
      })
      await pressed.click()
      await expect(chooseAgain(page)).toBeVisible()
      const before = await card.boundingBox()
      let sent = 0
      page.on('request', (request) => {
        if (request.method() === 'POST') sent++
      })

      await payElsewhere(page)
      await expect(chooseAgain(page)).toHaveCount(0)
      const message = toasts(page)
      await expect(message).toHaveText('Thank you. Your Growth plan is active.')
      await expect(message).toBeInViewport({ ratio: 1 })
      await expect(planMessage(page)).toHaveText(thankYou)
      // The button of Growth is now the disabled "Your plan".
      await expect(plan === 'Growth' ? card : pressed).toBeFocused()
      // The bar at the top, above the plans, has gone.
      await expect(page.getByText('14 days left in your trial.')).toHaveCount(0)
      expect((await card.boundingBox())!.y).toBeCloseTo(before!.y, 0)

      // It does not come back when the page looks for the plan again.
      await expect(message).toHaveCount(0)
      await page.waitForResponse((response) =>
        response.url().includes('/_serverFn/'),
      )
      await expect(message).toHaveCount(0)
      await expect(page.getByRole('alertdialog')).toHaveCount(0)
      expect(sent).toBe(0)
      expect(
        await subscriptionOf(company.toLowerCase().replaceAll(' ', '-')),
      ).toEqual([{ plan: 'growth', interval: 'monthly', status: 'active' }])
    })
  }

  for (const plan of ['Scale', 'Growth']) {
    test(`going on to the checkout for ${plan} changes nothing when Growth has just been paid for`, async ({
      page,
    }) => {
      const company = `Unseen ${plan} Co`
      const slug = company.toLowerCase().replaceAll(' ', '-')
      await signUpWithCompany(page, 'Owner', company)
      await comeBackWaiting(page)
      await page.setViewportSize({ width: 375, height: 667 })
      await page.getByRole('button', { name: `Choose ${plan}` }).click()
      const checkouts = await chooseBeforeLooking(page)
      await payElsewhere(page)
      await chooseAgain(page)
        .getByRole('button', { name: 'Continue to checkout' })
        .click()

      const message = toasts(page)
      await expect(message).toHaveText([
        'Thank you. Your Growth plan is active.',
      ])
      await expect(message).toBeInViewport({ ratio: 1 })
      await expectNoSidewaysScroll(page)
      await expect(page.getByText('Growth, paid monthly')).toBeVisible()
      await expect(planMessage(page)).toHaveText(thankYou)
      await expect(page.getByText('14 days left in your trial.')).toHaveCount(0)
      await expect(chooseAgain(page)).toHaveCount(0)
      const card = page.getByRole('listitem', { name: plan })
      await expect(
        card.or(card.getByRole('button')).and(page.locator(':focus')),
      ).toHaveCount(1)
      expect(await subscriptionOf(slug)).toEqual([
        { plan: 'growth', interval: 'monthly', status: 'active' },
      ])

      // It does not come back when the page looks for the plan again.
      await expect(message).toHaveCount(0)
      await page.waitForResponse((response) =>
        response.url().includes('/_serverFn/'),
      )
      await expect(message).toHaveCount(0)

      // Now the page knows about the plan.
      await page.getByRole('button', { name: 'Choose Scale' }).click()
      await confirmChange(page)
      await expect(message).toHaveText(['Your plan was changed.'])
      await expect(page.getByText('Scale, paid monthly')).toBeVisible()
      expect(await subscriptionOf(slug)).toMatchObject([{ plan: 'scale' }])
      expect(checkouts).toEqual([])
      await page.unrouteAll({ behavior: 'ignoreErrors' })
    })
  }

  // Where "How to pay" is left alone, the prices turn yearly with the plan.
  for (const { company, plan, openJobs, status, turns = false } of [
    { company: 'Tab Co', plan: 'Scale', openJobs: 0, status: 'active' },
    { company: 'Tab Jobs Co', plan: 'Starter', openJobs: 8, status: 'active' },
    { company: 'Tab Card Co', plan: 'Scale', openJobs: 0, status: 'past_due' },
    {
      company: 'Tab Yearly Co',
      plan: 'Scale',
      openJobs: 0,
      status: 'active',
      turns: true,
    },
    {
      company: 'Tab Yearly Card Co',
      plan: 'Scale',
      openJobs: 0,
      status: 'past_due',
      turns: true,
    },
  ]) {
    test(`choosing ${plan} with ${openJobs} open jobs on a page that still shows the trial leaves a plan that is ${status} as it is${turns ? ', and says that the prices turned yearly' : ''}`, async ({
      page,
    }) => {
      const slug = company.toLowerCase().replaceAll(' ', '-')
      await signUpWithCompany(page, 'Owner', company)
      await openBilling(page)
      if (!turns) await chooseHowToPay(page, 'Yearly')
      await page.setViewportSize({ width: 375, height: 667 })
      const checkouts = await chooseBeforeLooking(page)
      const interval = turns ? 'annual' : 'monthly'
      await payElsewhere(page, interval)
      await addOpenJobs('billing', slug, openJobs)
      await queryDatabase(
        'billing',
        `update subscription set status = $2 where organization_id = ${organizationOf}`,
        [slug, status],
      )

      await page.getByRole('button', { name: `Choose ${plan}` }).click()
      await expect(toasts(page)).toHaveText([
        (status === 'active'
          ? 'Thank you. Your Growth plan is active.'
          : 'Nothing was changed. The payment for your Growth plan failed. Update your card under Manage subscription.') +
          (turns ? ' Prices are now shown per year.' : ''),
      ])
      await expect(toasts(page)).toBeInViewport({ ratio: 1 })
      await expectNoSidewaysScroll(page)
      await expect(
        page.getByText(`Growth, paid ${turns ? 'yearly' : 'monthly'}`),
      ).toBeVisible()
      await expect(page.getByText('Payment failed.')).toHaveCount(
        status === 'active' ? 0 : 1,
      )
      await expect(page.getByText('14 days left in your trial.')).toHaveCount(0)
      await expect(
        page.getByRole('button', { name: `Choose ${plan}` }),
      ).toBeEnabled()
      if (turns) {
        await expect(planCard(page, plan)).toContainText('$2,490 a year')
      } else await expectSwitch(page, 'Growth', 'yearly')
      await expect(planCard(page, plan)).toBeFocused()
      expect(await subscriptionOf(slug)).toEqual([
        { plan: 'growth', interval, status },
      ])
      expect(checkouts).toEqual([])
      await page.unrouteAll({ behavior: 'ignoreErrors' })
    })
  }

  // The page shows Growth while a colleague changes the plan. The prices on it
  // follow the new plan only where "How to pay" is left alone.
  for (const {
    company,
    shows = 'monthly',
    untouched = false,
    press,
    now,
    message,
    prices = '',
    price,
    openJobs,
  } of [
    {
      company: 'Old Switch Co',
      press: { plan: 'Growth', button: 'Switch to yearly' },
      now: { plan: 'scale', interval: 'monthly', status: 'active' },
      message: 'Scale, paid monthly',
      openJobs: 0,
    },
    {
      company: 'Old Interval Co',
      press: { plan: 'Scale', button: 'Choose Scale' },
      now: { plan: 'growth', interval: 'annual', status: 'active' },
      message: 'Growth, paid yearly',
      price: '$249 a month',
      openJobs: 0,
    },
    {
      company: 'Turned Yearly Co',
      untouched: true,
      press: { plan: 'Unlimited', button: 'Choose Unlimited' },
      now: { plan: 'scale', interval: 'annual', status: 'active' },
      message: 'Scale, paid yearly',
      prices: ' Prices are now shown per year.',
      price: '$4,990 a year',
      openJobs: 0,
    },
    {
      company: 'Turned Monthly Co',
      shows: 'annual' as const,
      untouched: true,
      press: { plan: 'Unlimited', button: 'Choose Unlimited' },
      now: { plan: 'scale', interval: 'monthly', status: 'active' },
      message: 'Scale, paid monthly',
      prices: ' Prices are now shown per month.',
      price: '$499 a month',
      openJobs: 0,
    },
    {
      company: 'Same Prices Co',
      untouched: true,
      press: { plan: 'Unlimited', button: 'Choose Unlimited' },
      now: { plan: 'scale', interval: 'monthly', status: 'active' },
      message: 'Scale, paid monthly',
      price: '$499 a month',
      openJobs: 0,
    },
    {
      company: 'Old Same Co',
      press: { plan: 'Scale', button: 'Choose Scale' },
      now: { plan: 'scale', interval: 'monthly', status: 'active' },
      message: 'Scale, paid monthly',
      openJobs: 0,
    },
    {
      company: 'Old Jobs Co',
      press: { plan: 'Starter', button: 'Choose Starter' },
      now: { plan: 'scale', interval: 'monthly', status: 'active' },
      message: 'Scale, paid monthly',
      openJobs: 8,
    },
    {
      company: 'Old Card Co',
      press: { plan: 'Unlimited', button: 'Choose Unlimited' },
      now: { plan: 'scale', interval: 'monthly', status: 'past_due' },
      message: 'Scale, paid monthly',
      openJobs: 0,
    },
  ]) {
    test(`"${press.button}" with ${openJobs} open jobs on a page that still shows Growth, paid ${shows === 'annual' ? 'yearly' : 'monthly'}, leaves ${message}, that is ${now.status}, as it is${untouched ? ', with "How to pay" left alone' : ''}`, async ({
      page,
    }) => {
      const slug = company.toLowerCase().replaceAll(' ', '-')
      const switches = press.button === 'Switch to yearly'
      await signUpWithCompany(page, 'Owner', company)
      await payElsewhere(page, shows)
      await openBilling(page)
      if (!untouched) {
        await chooseHowToPay(page, switches ? 'Yearly' : 'Monthly')
      }
      await page.setViewportSize({ width: 375, height: 667 })
      const checkouts = await chooseBeforeLooking(page)
      await addOpenJobs('billing', slug, openJobs)
      await setPlan(slug, now)

      await expect(
        page.getByText(
          `Growth, paid ${shows === 'annual' ? 'yearly' : 'monthly'}`,
        ),
      ).toBeVisible()
      const card = planCard(page, press.plan)
      await card.getByRole('button', { name: press.button }).click()
      await confirmChange(page)
      await expect(toasts(page)).toHaveText([
        `Nothing was changed. Your plan is now ${message}.${prices}`,
      ])
      // Already there when the message is.
      if (price) expect(await card.innerText()).toContain(price)
      await expect(toasts(page)).toBeInViewport({ ratio: 1 })
      await expectNoSidewaysScroll(page)
      await expect(page.getByText(message, { exact: true })).toBeVisible()
      await expect(page.getByText('Payment failed.')).toHaveCount(
        now.status === 'active' ? 0 : 1,
      )
      await expect(card).toBeFocused()
      expect(await subscriptionOf(slug)).toEqual([now])

      if (switches) {
        // Now the page knows about the plan.
        await expectSwitch(page, 'Scale', 'yearly')
        await page.getByRole('button', { name: 'Switch to yearly' }).click()
        await expect(toasts(page)).toHaveCount(0)
        await confirmChange(page)
        await expect(toasts(page)).toHaveText(['Your plan was changed.'])
        await expect(page.getByText('Scale, paid yearly')).toBeVisible()
        expect(await subscriptionOf(slug)).toEqual([
          { ...now, interval: 'annual' },
        ])
      }
      expect(checkouts).toEqual([])
      await page.unrouteAll({ behavior: 'ignoreErrors' })
    })
  }

  for (const { company, path } of [
    { company: 'Just Paid Co', path: '/settings/billing' },
    { company: 'Just Back Co', path: '/settings/billing?checkout=done' },
  ]) {
    test(`a press right after a plan has appeared on ${path} asks before it changes that plan`, async ({
      page,
    }) => {
      const slug = company.toLowerCase().replaceAll(' ', '-')
      await signUpWithCompany(page, 'Owner', company)
      await page.goto(path, { waitUntil: 'networkidle' })
      const choose = page.getByRole('button', { name: 'Choose Scale' })
      await expect(choose).toBeVisible()
      const sent: string[] = []
      const checkouts: string[] = []
      page.on('request', (request) => {
        if (request.method() === 'POST') sent.push(request.url())
        if (request.url().includes('/fake-checkout'))
          checkouts.push(request.url())
      })
      await payElsewhere(page)
      if (path === '/settings/billing') await lookAgain(page)
      await expect(page.getByText('Growth, paid monthly')).toBeVisible()
      await choose.click()

      const dialog = page.getByRole('alertdialog', {
        name: 'Change from Growth to Scale?',
      })
      await expect(dialog).toHaveAccessibleDescription(
        `You now have Growth, paid monthly. You change to Scale, paid monthly, for $249 a month. ${rightAway}`,
      )
      if (path !== '/settings/billing') {
        // The page goes on looking, twice here.
        for (let i = 0; i < 2; i++) {
          await page.waitForResponse((response) =>
            response.url().includes('/_serverFn/'),
          )
        }
        await expect(dialog).toBeVisible()
      }
      const growth = { plan: 'growth', interval: 'monthly', status: 'active' }
      expect(await subscriptionOf(slug)).toEqual([growth])

      // Neither way out changes anything.
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(dialog).toHaveCount(0)
      await expect(choose).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(dialog).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(choose).toBeFocused()
      expect(sent).toEqual([])
      expect(await subscriptionOf(slug)).toEqual([growth])

      await choose.click()
      await dialog.getByRole('button', { name: 'Change plan' }).click()
      await expect(dialog).toHaveCount(0)
      await expect(toasts(page)).toHaveText(['Your plan was changed.'])
      await expect(page.getByText('Scale, paid monthly')).toBeVisible()
      await expect(planCard(page, 'Scale')).toBeFocused()
      expect(sent).toHaveLength(1)
      expect(checkouts).toEqual([])
      expect(await subscriptionOf(slug)).toEqual([{ ...growth, plan: 'scale' }])
    })
  }

  test('a double click on a plan does not confirm the question', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Double Press Co')
    await payElsewhere(page)
    await openBilling(page)
    const choose = page.getByRole('button', { name: 'Choose Starter' })
    const dialog = changeQuestion(page)
    const change = dialog.getByRole('button', { name: 'Change plan' })
    await choose.click()
    // Once it has its full size.
    await change.click({ trial: true })
    const { x, y, width, height } = (await change.boundingBox())!
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)

    // "Change plan" appears right under the mouse.
    await choose.evaluate(
      (button, top) =>
        window.scrollBy({
          top: button.getBoundingClientRect().top - top,
          behavior: 'instant',
        }),
      y,
    )
    expect((await choose.boundingBox())!.y).toBeCloseTo(y, 0)
    await page.mouse.dblclick(x + width / 2, y + height / 2)
    // Fails when the question is closing.
    await change.click({ trial: true })
    await confirmChange(page)
    await expect(toasts(page)).toHaveText(['Your plan was changed.'])
  })

  test('a plan whose payment failed is changed after a question that names the prices on the page, and fits on a phone', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Failed Change Co')
    await payElsewhere(page)
    await queryDatabase(
      'billing',
      `update subscription set status = 'past_due' where organization_id = ${organizationOf}`,
      ['failed-change-co'],
    )
    await openBilling(page)
    await expect(page.getByText('Payment failed.')).toBeVisible()
    await chooseHowToPay(page, 'Yearly')
    await expect(planCard(page, 'Scale')).toContainText('$2,490 a year')
    const dialog = changeQuestion(page)
    const cancel = dialog.getByRole('button', { name: 'Cancel' })
    for (const width of [375, 320]) {
      await page.setViewportSize({ width, height: 568 })
      for (const press of ['Choose Scale', 'Switch to yearly']) {
        await page.getByRole('button', { name: press }).click()
        for (const part of [
          dialog,
          cancel,
          dialog.getByRole('button', { name: /^(Change plan|Switch to)/ }),
        ]) {
          await expect(part).toBeInViewport({ ratio: 1 })
        }
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBe(width)
        await cancel.click()
        await expect(dialog).toHaveCount(0)
      }
    }

    await page.getByRole('button', { name: 'Choose Scale' }).click()
    await expect(dialog).toHaveAccessibleName('Change from Growth to Scale?')
    await expect(dialog).toHaveAccessibleDescription(
      `You now have Growth, paid monthly. You change to Scale, paid yearly, for $2,490 a year. ${rightAway}`,
    )
    await confirmChange(page)
    await expect(toasts(page)).toHaveText(['Your plan was changed.'])
    expect(await subscriptionOf('failed-change-co')).toMatchObject([
      { plan: 'scale', interval: 'annual' },
    ])
  })

  test('a question keeps its words when the plan changes behind it, and then changes nothing', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Changed Behind Co')
    await payElsewhere(page)
    await openBilling(page)
    await page.getByRole('button', { name: 'Choose Scale' }).click()
    const dialog = changeQuestion(page)
    const words = `You now have Growth, paid monthly. You change to Scale, paid monthly, for $249 a month. ${rightAway}`
    await expect(dialog).toHaveAccessibleDescription(words)

    await queryDatabase(
      'billing',
      `update subscription set plan = 'unlimited', interval = 'annual' where organization_id = ${organizationOf}`,
      ['changed-behind-co'],
    )
    await lookAgain(page)
    await expect(page.getByText('Unlimited, paid yearly')).toBeVisible()
    await expect(page.getByText('$2,490 a year')).toBeVisible()
    await expect(dialog).toHaveAccessibleName('Change from Growth to Scale?')
    await expect(dialog).toHaveAccessibleDescription(words)

    await confirmChange(page)
    await expect(toasts(page)).toHaveText([
      'Nothing was changed. Your plan is now Unlimited, paid yearly. Prices are now shown per year.',
    ])
    await expect(planCard(page, 'Scale')).toBeFocused()
    expect(await subscriptionOf('changed-behind-co')).toEqual([
      { plan: 'unlimited', interval: 'annual', status: 'active' },
    ])
  })

  // The question is about Growth, which is canceled before the owner confirms.
  for (const {
    company,
    shows = 'monthly',
    press = { plan: 'Scale', button: 'Choose Scale' },
    seen = false,
    daysLeft = 0,
    prices = '',
  } of [
    { company: 'Ended Unseen Co' },
    { company: 'Ended Behind Co', seen: true },
    { company: 'Ended Later Co', daysLeft: 10 },
    {
      company: 'Ended Yearly Co',
      shows: 'annual' as const,
      prices: ' Prices are now shown per month.',
    },
    {
      company: 'Ended Switch Co',
      press: { plan: 'Growth', button: 'Switch to yearly' },
    },
  ]) {
    test(`confirming "${press.button}" opens no checkout once Growth, ${shows}, is canceled with ${daysLeft} days left, ${seen ? 'as the page behind the question shows' : 'which the page does not know'}`, async ({
      page,
    }) => {
      const slug = company.toLowerCase().replaceAll(' ', '-')
      const switches = press.button === 'Switch to yearly'
      await signUpWithCompany(page, 'Owner', company)
      await payElsewhere(page, shows)
      await openBilling(page)
      if (switches) await chooseHowToPay(page, 'Yearly')
      await page.setViewportSize({ width: 375, height: 667 })
      const card = planCard(page, press.plan)
      await card.getByRole('button', { name: press.button }).click()
      const dialog = changeQuestion(page)
      const title = switches
        ? 'Change Growth from monthly to yearly?'
        : 'Change from Growth to Scale?'
      await expect(dialog).toHaveAccessibleName(title)
      const words = await dialog.innerText()

      await queryDatabase(
        'billing',
        `update subscription set status = 'canceled',
           current_period_end = now() + $2::int * interval '1 day'
         where organization_id = ${organizationOf}`,
        [slug, String(daysLeft)],
      )
      const ended = page.getByText(
        daysLeft > 0
          ? /^Canceled, works until \d+ \w+ \d{4}$/
          : 'Read-only. Choose a plan to make changes and take applications again. Nothing has been deleted.',
      )
      if (seen) {
        await lookAgain(page)
        await expect(ended).toBeVisible()
      } else await expect(page.getByText(/^Active, renews/)).toBeVisible()
      await expect(dialog).toHaveAccessibleName(title)
      expect(await dialog.innerText()).toBe(words)

      const checkouts = await chooseBeforeLooking(page)
      await confirmChange(page)
      await expect(toasts(page)).toHaveText([
        `Nothing was changed. Your Growth plan was canceled.${prices}`,
      ])
      // Already there when the message is.
      expect(await ended.count()).toBe(1)
      expect(await planCard(page, 'Scale').innerText()).toContain(
        switches ? '$2,490 a year' : '$249 a month',
      )
      await expect(toasts(page)).toBeInViewport({ ratio: 1 })
      await expectNoSidewaysScroll(page)
      const bar = page
        .getByRole('status')
        .filter({ has: readOnlyUntil(page, 'a plan is chosen') })
      await expect(bar).toHaveCount(daysLeft > 0 ? 0 : 1)
      if (daysLeft === 0) {
        const yourPlan = page.getByRole('heading', { name: 'Your plan' })
        for (const [size, parts] of [
          [{ width: 1280, height: 900 }, [bar, yourPlan, ended]],
          [{ width: 375, height: 667 }, [bar]],
        ] as const) {
          await page.setViewportSize(size)
          await page.evaluate(() => window.scrollTo(0, 0))
          await expect(async () => {
            const { y } = (await toasts(page).boundingBox())!
            for (const part of parts) {
              const box = (await part.boundingBox())!
              expect(box.y + box.height).toBeLessThan(y)
            }
          }).toPass()
        }
        await barLink(page).click({ trial: true })
      }
      await expect(card).toBeFocused()
      await expect(choosePlanButtons(page)).toHaveCount(4)
      for (const button of await choosePlanButtons(page).all()) {
        await expect(button).toBeEnabled()
      }
      expect(await subscriptionOf(slug)).toEqual([
        { plan: 'growth', interval: shows, status: 'canceled' },
      ])
      expect(checkouts).toEqual([])

      // Now the page knows that no plan runs, so a press buys one.
      await page.route('**/api/billing/fake-checkout*', (route) =>
        route.fulfill({ status: 204 }),
      )
      const checkout = page.waitForRequest(/\/api\/billing\/fake-checkout/)
      await page.getByRole('button', { name: 'Choose Scale' }).click()
      expect((await checkout).url()).toContain(
        `product=prod_e2e_scale_${switches ? 'annual' : 'monthly'}`,
      )
      await expect(toasts(page)).toHaveCount(0)
      await expect(page.getByRole('alertdialog')).toHaveCount(0)
      await page.unrouteAll({ behavior: 'ignoreErrors' })
    })
  }

  const cardFailed =
    'Nothing was changed. The payment for your Growth plan failed. Update your card under Manage subscription. Prices are now shown per year.'

  // The page shows a trial, or Growth, paid monthly.
  for (const { company, trial = false, now, message } of [
    {
      company: 'Stays Card Co',
      trial: true,
      now: { plan: 'growth', interval: 'annual', status: 'past_due' },
      message: cardFailed,
    },
    {
      company: 'Stays Thanks Co',
      trial: true,
      now: { plan: 'growth', interval: 'annual', status: 'active' },
      message:
        'Thank you. Your Growth plan is active. Prices are now shown per year.',
    },
    {
      company: 'Stays Other Co',
      now: { plan: 'unlimited', interval: 'monthly', status: 'active' },
      message: 'Nothing was changed. Your plan is now Unlimited, paid monthly.',
    },
    {
      company: 'Stays Ended Co',
      now: { plan: 'growth', interval: 'monthly', status: 'canceled' },
      message: 'Nothing was changed. Your Growth plan was canceled.',
    },
  ]) {
    test(`"${message}" stays until it is closed`, async ({ page }) => {
      const slug = company.toLowerCase().replaceAll(' ', '-')
      await signUpWithCompany(page, 'Owner', company)
      if (!trial) await payElsewhere(page)
      await page.clock.install()
      for (const way of ['mouse', 'keyboard']) {
        await setPlan(slug, {
          plan: trial ? 'starter' : 'growth',
          interval: 'monthly',
          status: trial ? 'trialing' : 'active',
        })
        if (trial) {
          await queryDatabase(
            'billing',
            `update subscription set provider_subscription_id = null, has_run = false where organization_id = ${organizationOf}`,
            [slug],
          )
        }
        await openBilling(page)
        if (trial) await payElsewhere(page, 'annual')
        await setPlan(slug, now)
        await page.getByRole('button', { name: 'Choose Scale' }).click()
        if (!trial) await confirmChange(page)
        await expect(toasts(page)).toHaveText([message])
        await expect(planCard(page, 'Scale')).toBeFocused()
        await page.clock.runFor(15_000)
        await expect(toasts(page)).toHaveText([message])

        if (way === 'mouse') await closeButton(page).click()
        else {
          // This shortcut goes to the messages.
          await page.keyboard.press('Alt+KeyT')
          await page.keyboard.press('Tab')
          await page.keyboard.press('Tab')
          await expect(closeButton(page)).toBeFocused()
          await page.keyboard.press('Enter')
        }
        await expect(toasts(page)).toHaveCount(0)
        await expect(planCard(page, 'Scale')).toBeFocused()
        await page.clock.runFor(15_000)
        await expect(toasts(page)).toHaveCount(0)
      }
    })
  }

  test('a message that stays goes away once the owner goes on, also after a visit to another page', async ({
    page,
  }) => {
    const slug = 'goes-on-co'
    await signUpWithCompany(page, 'Owner', 'Goes On Co')
    await payElsewhere(page)
    await page.clock.install()
    await openBilling(page)
    const unlimited = {
      plan: 'unlimited',
      interval: 'monthly',
      status: 'active',
    }
    const scale = { ...unlimited, plan: 'scale' }
    /** Confirms a change of a plan that is no longer the one on the page. */
    const refuse = async (now: typeof scale, name: string) => {
      await setPlan(slug, now)
      await page.getByRole('button', { name: 'Choose Starter' }).click()
      await expect(toasts(page)).toHaveCount(0)
      await confirmChange(page)
      await expect(toasts(page)).toHaveText([
        `Nothing was changed. Your plan is now ${name}, paid monthly.`,
      ])
    }

    // Of two refused presses, only the second one's message is left.
    await refuse(scale, 'Scale')
    await refuse(unlimited, 'Unlimited')
    await howToPay(page, 'Yearly').click()
    await expect(toasts(page)).toHaveCount(0)

    await howToPay(page, 'Monthly').click()
    await refuse(scale, 'Scale')
    await page.route('**/_serverFn/**', (route) =>
      route.request().method() === 'POST' ? route.abort() : route.continue(),
    )
    await page.getByRole('button', { name: 'Manage subscription' }).click()
    await expect(toasts(page)).toHaveText([/^HirePug could not be reached/])
    await expect(closeButton(page)).toHaveCount(0)
    await page.clock.runFor(5000)
    await expect(toasts(page)).toHaveCount(0)
    await page.unrouteAll({ behavior: 'ignoreErrors' })

    await refuse(unlimited, 'Unlimited')
    await page.getByRole('link', { name: 'Home', exact: true }).click()
    await expect(page.getByRole('heading', { level: 1 })).not.toHaveText(
      'Settings',
    )
    await page.clock.runFor(15_000)
    await expect(toasts(page)).toHaveCount(1)
    await page.goBack()
    await page.getByRole('button', { name: 'Choose Starter' }).click()
    await expect(changeQuestion(page)).toBeVisible()
    await expect(toasts(page)).toHaveCount(0)
    await confirmChange(page)
    await expect(toasts(page)).toHaveText(['Your plan was changed.'])
    await expect(closeButton(page)).toHaveCount(0)
    await page.clock.runFor(5000)
    await expect(toasts(page)).toHaveCount(0)
  })

  test('a short answer closes an older message that stays', async ({
    page,
  }) => {
    const slug = 'two-presses-co'
    await signUpWithCompany(page, 'Owner', 'Two Presses Co')
    /** Presses, goes to another page and back, and presses again before there is
     * an answer. Returns what lets each press go on, or fail. */
    const pressTwice = async (
      first: () => Promise<unknown>,
      second = first,
    ) => {
      const held = [1, 2].map(() => Promise.withResolvers<boolean>())
      let pressed = 0
      await page.route('**/_serverFn/**', async (route) => {
        if (route.request().method() === 'GET') return route.fallback()
        const works = await held[pressed++]!.promise
        await (works ? route.continue() : route.abort())
      })
      await first()
      await expect.poll(() => pressed).toBe(1)
      await page.getByRole('link', { name: 'Home', exact: true }).click()
      await expect(page.getByRole('heading', { level: 1 })).not.toHaveText(
        'Settings',
      )
      await page.goBack()
      await second()
      await expect.poll(() => pressed).toBe(2)
      await expect(toasts(page)).toHaveCount(0)
      return held.map(({ resolve }) => resolve)
    }
    const growth = { plan: 'growth', interval: 'monthly', status: 'active' }

    // On trial, so without a question. Then a payment arrives that failed first.
    await openBilling(page)
    let [one, two] = await pressTwice(() =>
      page.getByRole('button', { name: 'Choose Scale' }).click(),
    )
    await payElsewhere(page)
    await setPlan(slug, { ...growth, status: 'past_due' })
    one!(true)
    await expect(toasts(page)).toHaveText([
      /^Nothing was changed. The payment for your Growth plan failed./,
    ])
    await setPlan(slug, growth)
    two!(true)
    await expect(toasts(page)).toHaveText([
      'Thank you. Your Growth plan is active.',
    ])

    const change = async () => {
      await page.getByRole('button', { name: 'Choose Starter' }).click()
      await confirmChange(page)
    }
    const manage = () =>
      page.getByRole('button', { name: 'Manage subscription' }).click()
    for (const second of [change, manage]) {
      await page.unrouteAll({ behavior: 'ignoreErrors' })
      await setPlan(slug, growth)
      await openBilling(page)
      await setPlan(slug, { ...growth, plan: 'scale' })
      ;[one, two] = await pressTwice(change, second)
      one!(true)
      await expect(toasts(page)).toHaveText([
        'Nothing was changed. Your plan is now Scale, paid monthly.',
      ])
      two!(false)
      await expect(toasts(page)).toHaveText([/^HirePug could not be reached/])
    }
  })

  test('messages that say all is well, or why a press failed, go away by themselves', async ({
    page,
  }) => {
    const slug = 'brief-co'
    await signUpWithCompany(page, 'Owner', 'Brief Co')
    await page.clock.install()
    await openBilling(page)
    await payElsewhere(page)
    const expectBrief = async (text: string | RegExp) => {
      await expect(toasts(page)).toHaveText([text])
      await expect(closeButton(page)).toHaveCount(0)
      await page.clock.runFor(5000)
      await expect(toasts(page)).toHaveCount(0)
    }
    await page.getByRole('button', { name: 'Choose Scale' }).click()
    await expectBrief('Thank you. Your Growth plan is active.')

    await addOpenJobs('billing', slug, 8)
    await page.getByRole('button', { name: 'Choose Starter' }).click()
    await confirmChange(page)
    await expectBrief('Starter allows 3 open jobs. Close 5 jobs first.')

    await page.route('**/_serverFn/**', (route) =>
      route.request().method() === 'POST' ? route.abort() : route.continue(),
    )
    await page.getByRole('button', { name: 'Choose Scale' }).click()
    await confirmChange(page)
    await expectBrief(/./)
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  })

  test('on a phone, a message that stays is at the bottom, below the account menu', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Christopher Montgomery', 'Phone Card Co')
    await openBilling(page)
    await payElsewhere(page, 'annual')
    await setPlan('phone-card-co', {
      plan: 'growth',
      interval: 'annual',
      status: 'past_due',
    })
    await page.setViewportSize({ width: 375, height: 667 })
    await page.getByRole('button', { name: 'Choose Scale' }).click()
    await expect(toasts(page)).toHaveText([cardFailed])
    await page.evaluate(() => window.scrollTo(0, 0))
    const accountMenu = page.getByRole('button', { name: /account menu$/ })
    // It slides in from below.
    await expect
      .poll(async () => {
        const box = (await toasts(page).boundingBox())!
        const menu = (await accountMenu.boundingBox())!
        return (
          box.x >= 0 &&
          box.x + box.width <= 375 &&
          box.y >= menu.y + menu.height &&
          box.y + box.height <= 667
        )
      })
      .toBe(true)
    await expectNoSidewaysScroll(page)
    // Not its box, which is a hair smaller while the message slides.
    const [width, height] = await closeButton(page).evaluate((button) => [
      button.clientWidth,
      button.clientHeight,
    ])
    expect(width).toBeGreaterThanOrEqual(44)
    expect(height).toBeGreaterThanOrEqual(44)
    await accountMenu.click()
    await expect(
      page.getByRole('menuitem', { name: 'My profile' }),
    ).toBeVisible()
  })

  test('"How to pay" leaves the message that the page could not be updated', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Not Updated Co')
    await payElsewhere(page)
    await page.clock.install()
    await openBilling(page)
    await page.route('**/_serverFn/**', (route) =>
      route.request().method() === 'GET' ? route.abort() : route.continue(),
    )
    await page.getByRole('button', { name: 'Choose Scale' }).click()
    await confirmChange(page)
    const message =
      'Your plan was changed. This page could not be updated. Reload it to see the change.'
    // The page asks a few times before it gives up.
    await expect(async () => {
      await page.clock.runFor(1000)
      await expect(toasts(page)).toHaveText([message], { timeout: 500 })
    }).toPass()
    await howToPay(page, 'Yearly').click()
    await expect(howToPay(page, 'Yearly')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    // Longer than a message takes to fade out.
    await page.clock.runFor(1000)
    await expect(toasts(page)).toHaveText([message])
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  })

  test('the message does not say that the prices are per year when the owner pressed "Monthly" before the answer', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Kept Prices Co')
    await payElsewhere(page)
    await openBilling(page)
    await queryDatabase(
      'billing',
      `update subscription set plan = 'scale', interval = 'annual' where organization_id = ${organizationOf}`,
      ['kept-prices-co'],
    )
    const pressed = Promise.withResolvers<void>()
    await page.route('**/_serverFn/**', async (route) => {
      if (route.request().method() === 'POST') await pressed.promise
      await route.continue()
    })
    const card = planCard(page, 'Unlimited')
    await card.getByRole('button').click()
    await confirmChange(page)
    await expect(card.getByRole('button')).toBeDisabled()
    await howToPay(page, 'Monthly').click()
    pressed.resolve()
    await expect(toasts(page)).toHaveText([
      'Nothing was changed. Your plan is now Scale, paid yearly.',
    ])
    await expect(card).toContainText('$499 a month')
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  })

  test('a running plan that is found after the owner has left the page is said there', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Tab Left Co')
    await page.goto('/settings/billing')
    await chooseHowToPay(page, 'Yearly')
    await payElsewhere(page)
    const left = Promise.withResolvers<void>()
    await page.route('**/_serverFn/**', async (route) => {
      if (route.request().method() === 'POST') await left.promise
      await route.continue()
    })
    await page.getByRole('button', { name: 'Choose Scale' }).click()
    await page.getByRole('link', { name: 'Home', exact: true }).click()
    // The address changes before the page does.
    await expect(page.getByRole('heading', { level: 1 })).not.toHaveText(
      'Settings',
    )
    const trial = page.getByText('14 days left in your trial.')
    await expect(trial).toBeVisible()
    left.resolve()
    await expect(toasts(page)).toHaveText([
      'Thank you. Your Growth plan is active.',
    ])
    await expect(trial).toHaveCount(0)
    await expect(page).toHaveURL(/\/dashboard$/)
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  })

  test('a plan that arrives with a failed payment closes the question without thanks', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Declined Co')
    await comeBackWaiting(page)
    await page.getByRole('button', { name: 'Choose Scale' }).click()
    await expect(chooseAgain(page)).toBeVisible()
    // The page hears of the plan once its payment has failed.
    const failed = Promise.withResolvers<void>()
    await page.route('**/_serverFn/**', async (route) => {
      await failed.promise
      await route.continue()
    })
    await payElsewhere(page)
    await queryDatabase(
      'billing',
      `update subscription set status = 'past_due' where organization_id = ${organizationOf}`,
      ['declined-co'],
    )
    failed.resolve()
    await expect(chooseAgain(page)).toHaveCount(0)
    await expect(page.getByText('Payment failed.')).toBeVisible()
    await expect(toasts(page)).toHaveCount(0)
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  })

  test('the bar at the top follows a payment that arrives after the checkout', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Bar Co')
    const looked = () =>
      page.waitForResponse((response) => response.url().includes('/_serverFn/'))
    const trial = page.getByText('14 days left in your trial.')
    const thanks = page.getByText('Thank you. Your plan appears here')
    await page.goto('/settings/billing?checkout=done')
    // Looks for the payment, and there is none yet.
    await looked()
    await looked()
    await expect(thanks).toBeVisible()
    await expect(trial).toBeVisible()

    await payElsewhere(page)
    await expect(page.getByText('Growth, paid monthly')).toBeVisible()
    await expect(trial).toHaveCount(0)
    await expect(thanks).toHaveCount(0)
    await expect(planMessage(page)).toHaveText(thankYou)

    await page.getByRole('link', { name: 'Home', exact: true }).click()
    await expect(page).toHaveURL(/\/dashboard$/)
    await expect(page.getByRole('heading', { level: 1 })).not.toHaveText(
      'Settings',
    )
    await expect(trial).toHaveCount(0)
  })

  test('the bar at the top says when the open page becomes read-only, and when it no longer is', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Late Co')
    await page.goto('/settings/billing?checkout=done')
    await expect(page.getByText('14 days left in your trial.')).toBeVisible()
    await queryDatabase(
      'billing',
      `update subscription set trial_ends_at = now() - interval '1 minute'
       where organization_id = ${organizationOf}`,
      ['late-co'],
    )
    const readOnly = page.getByText('This account is read-only until')
    await expect(readOnlyUntil(page, 'a payment arrives')).toBeVisible()
    await expect(barLink(page)).toHaveCount(0)

    await payElsewhere(page)
    await expect(page.getByText('Growth, paid monthly')).toBeVisible()
    await expect(readOnly).toHaveCount(0)
  })

  test('the plan appears even when the bar at the top cannot be reloaded', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Stuck Co')
    await page.goto('/settings/billing?checkout=done')
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    // Only the Billing page's own request gets an answer.
    let refused = 0
    await page.route('**/_serverFn/**', async (route) => {
      const response = await route.fetch()
      if ((await response.text()).includes('openJobLimit')) {
        return route.fulfill({ response })
      }
      refused++
      return route.abort()
    })

    await payElsewhere(page)
    await expect(page.getByText('Growth, paid monthly')).toBeVisible()
    // The first try and three more.
    await expect.poll(() => refused, { timeout: 15_000 }).toBe(4)
    await expect(page.getByText('14 days left in your trial.')).toBeVisible()
    await expect(barLink(page)).toHaveCount(0)
    await expect(page.getByText('Growth, paid monthly')).toBeVisible()
    await expect(toasts(page)).toHaveCount(0)
    expect(errors).toEqual([])
    await page.unrouteAll({ behavior: 'ignoreErrors' })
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
      // The browser stays on the page. Blocked, it would still be on its way to
      // an error page when the test goes on.
      return route.fulfill({ status: 204 })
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
    // Only the answer with the plan has this.
    const plan = page.waitForResponse(
      async (response) =>
        response.url().includes('/_serverFn/') &&
        (await response.text()).includes('replacedPlans'),
    )
    await page.clock.runFor(4000)
    await expect(page.getByText('Growth, paid monthly')).toBeVisible()
    await expect(message).toContainText(
      /We canceled Starter, paid monthly, on \d+ \w+ \d{4}\. Your current plan keeps running\. The plan we canceled is not refunded automatically\./,
    )

    // Two minutes after the checkout, the page stops asking for the plan. The
    // menu goes on asking for the number of unread notifications.
    const answer = await plan
    const { pathname } = new URL(answer.url())
    const asks = [answer.request()]
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === pathname) asks.push(request)
    })
    await page.clock.runFor(120_000)
    // The page never asks again before it has its answer, and this clock is much
    // faster than the server.
    await (await asks.at(-1)?.response())?.finished()
    const asked = asks.length
    await page.clock.runFor(30_000)
    expect(asks).toHaveLength(asked)

    await queryDatabase(
      'billing',
      `update replaced_subscription set canceled_at = null
       where organization_id = ${organizationOf}`,
      ['twice-co'],
    )
    await page.goto('/settings/billing')
    await expect(message).toContainText(
      'We are still canceling Starter, paid monthly, so it may renew. Your current plan keeps running. If this message is still here tomorrow, email mohit@hirepug.com.',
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

  test('paying twice for the same plan says that one keeps running', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Same Co')
    const pay = () =>
      page.goto('/api/billing/fake-checkout?product=prod_e2e_growth_monthly')
    await pay()
    await expect(page.getByText('Growth, paid monthly')).toBeVisible()
    await pay()

    const message = page
      .getByRole('status')
      .filter({ hasText: 'You paid for more than one plan.' })
    const keepsRunning = 'Your current plan keeps running.'
    await expect(message).toHaveText(
      /^Thank you\. Your plan is active\.You paid for more than one plan\. We canceled Growth, paid monthly, on \d+ \w+ \d{4}\. Your current plan keeps running\. The plan we canceled is not refunded automatically\. Our Terms of Service say how much you can get back\. To ask for it, email mohit@hirepug\.com\.$/,
    )
    await expect(
      message.getByRole('link', { name: 'mohit@hirepug.com' }),
    ).toHaveAttribute('href', 'mailto:mohit@hirepug.com')
    const terms = message.getByRole('link', { name: 'Terms of Service' })
    await expect(terms).toHaveAttribute('href', 'https://hirepug.com/terms')
    await expect(terms).toHaveAttribute('target', '_blank')
    await terms.focus()
    await page.keyboard.press('Tab')
    await expect(
      message.getByRole('link', { name: 'mohit@hirepug.com' }),
    ).toBeFocused()

    await page.setViewportSize({ width: 375, height: 800 })
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375)

    for (const status of ['past_due', 'canceled']) {
      await queryDatabase(
        'billing',
        `update subscription set status = $2 where organization_id = ${organizationOf}`,
        ['same-co', status],
      )
      await page.goto('/settings/billing')
      await expect(message).toContainText('We canceled Growth')
      await expect(message).not.toContainText(keepsRunning)
    }
    await queryDatabase(
      'billing',
      `update replaced_subscription set canceled_at = null
       where organization_id = ${organizationOf}`,
      ['same-co'],
    )
    await page.goto('/settings/billing')
    await expect(message).toHaveText(
      'You paid for more than one plan. We are still canceling Growth, paid monthly, so it may renew. If this message is still here tomorrow, email mohit@hirepug.com.',
    )
  })

  test('"How to pay" follows the plan until the owner chooses', async ({
    page,
    context,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Follow Co')
    // Looks for a payment every few seconds, as after a checkout.
    await page.goto('/settings/billing?checkout=done')
    const growth = page.getByRole('listitem', { name: 'Growth' })
    const yourPlan = growth.getByRole('button', { name: 'Your plan' })
    await expect(howToPay(page, 'Monthly')).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    const other = await context.newPage()
    await choosePlan(other, 'Growth', true)
    await expect(howToPay(page, 'Yearly')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(yourPlan).toBeDisabled()
    await expect(growth.getByText('$990 a year')).toBeVisible()

    await other.reload()
    await expect(howToPay(other, 'Yearly')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await chooseHowToPay(other, 'Monthly')
    await other.getByRole('button', { name: 'Switch to monthly' }).click()
    await confirmChange(other)
    await expect(other.getByText('Growth, paid monthly')).toBeVisible()
    await expect(howToPay(page, 'Monthly')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(yourPlan).toBeDisabled()

    // A choice stays, and is what is bought.
    await howToPay(page, 'Yearly').click()
    await other.getByRole('button', { name: 'Choose Scale' }).click()
    await confirmChange(other)
    await expect(page.getByText('Scale, paid monthly')).toBeVisible()
    await expect(howToPay(page, 'Yearly')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await page.getByRole('button', { name: 'Switch to yearly' }).click()
    await confirmChange(page)
    await expect(page.getByText('Scale, paid yearly')).toBeVisible()
    expect(await subscriptionOf('follow-co')).toEqual([
      { plan: 'scale', interval: 'annual', status: 'active' },
    ])
  })

  test('the card of the running plan says how a press changes the way of paying', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Switch Co')
    await page.goto('/settings/billing')
    const yourPlan = page
      .getByRole('listitem')
      .getByText('Your plan', { exact: true })
    const expectNoneRuns = async () => {
      for (const name of ['Yearly', 'Monthly'] as const) {
        await chooseHowToPay(page, name)
        await expect(choosePlanButtons(page)).toHaveCount(4)
        await expect(yourPlan).toHaveCount(0)
      }
    }
    await expectNoneRuns()

    await choosePlan(page, 'Growth')
    const checkouts: string[] = []
    page.on('request', (request) => {
      if (request.url().includes('/fake-checkout'))
        checkouts.push(request.url())
    })
    for (const [name, from, to, price, interval] of [
      ['Yearly', 'monthly', 'yearly', '$990 a year', 'annual'],
      ['Monthly', 'yearly', 'monthly', '$99 a month', 'monthly'],
    ] as const) {
      await chooseHowToPay(page, name)
      await expectSwitch(page, 'Growth', to)
      await page.getByRole('button', { name: `Switch to ${to}` }).click()
      const dialog = page.getByRole('alertdialog', {
        name: `Change Growth from ${from} to ${to}?`,
      })
      await expect(dialog).toHaveAccessibleDescription(
        `You now have Growth, paid ${from}. You change to Growth, paid ${to}, for ${price}. ${rightAway}`,
      )
      await dialog.getByRole('button', { name: `Switch to ${to}` }).click()
      await expect(dialog).toHaveCount(0)
      await expect(toasts(page).first()).toHaveText('Your plan was changed.')
      await expect(page.getByText(`Growth, paid ${to}`)).toBeVisible()
      await expect(yourPlan).toHaveCount(1)
      await expect(
        planCard(page, 'Growth').getByRole('button', { name: 'Your plan' }),
      ).toBeDisabled()
      expect(await subscriptionOf('switch-co')).toEqual([
        { plan: 'growth', interval, status: 'active' },
      ])
      await expect(toasts(page)).toHaveCount(0)
    }
    expect(checkouts).toEqual([])

    const setStatus = async (status: string) => {
      await queryDatabase(
        'billing',
        `update subscription set status = $2 where organization_id = ${organizationOf}`,
        ['switch-co', status],
      )
      await page.reload()
    }
    await setStatus('past_due')
    await chooseHowToPay(page, 'Yearly')
    await expectSwitch(page, 'Growth', 'yearly')
    await setStatus('canceled')
    await expectNoneRuns()
  })

  test('the words on the card of the running plan fit on a phone', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Switch Phone Co')
    await choosePlan(page, 'Unlimited')
    const card = planCard(page, 'Unlimited')
    for (const width of [320, 375, 1280]) {
      await page.setViewportSize({ width, height: 667 })
      await chooseHowToPay(page, 'Monthly')
      const heights = () =>
        page
          .getByRole('listitem', { name: /^(Starter|Growth|Scale|Unlimited)$/ })
          .evaluateAll((all) =>
            all.map((item) => item.getBoundingClientRect().height),
          )
      const before = await heights()
      expect(before).toHaveLength(4)
      await chooseHowToPay(page, 'Yearly')
      await expectSwitch(page, 'Unlimited', 'yearly')
      expect(await heights()).toEqual(before)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(width)
      const box = (await card.boundingBox())!
      for (const part of [
        card.getByText('Your plan', { exact: true }),
        card.getByRole('button'),
      ]) {
        const { x, width: wide } = (await part.boundingBox())!
        expect(x + wide).toBeLessThanOrEqual(box.x + box.width - 20)
        expect(
          await part.evaluate((node) => node.scrollWidth - node.clientWidth),
        ).toBeLessThanOrEqual(0)
      }
    }
  })

  test('after a press on a plan, the focus is on its card, or where the owner moved it', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Focus Co')
    await choosePlan(page, 'Growth')
    const starter = planCard(page, 'Starter')
    const scale = planCard(page, 'Scale')
    // Holds the answer to the next press.
    const hold = async (fails = false) => {
      const answer = Promise.withResolvers<void>()
      await page.unrouteAll({ behavior: 'ignoreErrors' })
      await page.route('**/_serverFn/**', async (route) => {
        if (route.request().method() !== 'POST') return route.continue()
        await answer.promise
        return fails ? route.abort() : route.continue()
      })
      return answer.resolve
    }

    const confirmWithKeyboard = async () => {
      await expect(
        changeQuestion(page).getByRole('button', { name: 'Cancel' }),
      ).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(
        changeQuestion(page).getByRole('button', { name: 'Change plan' }),
      ).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(changeQuestion(page)).toHaveCount(0)
    }

    let answer = await hold(true)
    await scale.getByRole('button').press('Enter')
    await confirmWithKeyboard()
    await expect(scale.getByRole('button')).toBeDisabled()
    await expect(scale).toBeFocused()
    answer()
    await expect(toasts(page)).toBeVisible()
    await expect(scale.getByRole('button')).toBeEnabled()
    await expect(scale).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(scale.getByRole('button')).toBeFocused()

    answer = await hold()
    await page.keyboard.press('Enter')
    await confirmWithKeyboard()
    await expect(scale).toBeFocused()
    answer()
    await expect(page.getByText('Scale, paid monthly')).toBeVisible()
    await expect(starter.getByRole('button')).toBeEnabled()
    await expect(scale).toBeFocused()
    // The button of this card is now the disabled "Your plan".
    await page.keyboard.press('Tab')
    await expect(planCard(page, 'Unlimited').getByRole('button')).toBeFocused()

    answer = await hold()
    await starter.getByRole('button').press('Enter')
    await confirmWithKeyboard()
    await expect(starter).toBeFocused()
    await howToPay(page, 'Monthly').focus()
    answer()
    await expect(page.getByText('Starter, paid monthly')).toBeVisible()
    await expect(scale.getByRole('button')).toBeEnabled()
    await expect(howToPay(page, 'Monthly')).toBeFocused()
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  })

  for (const { asked, width, height, fromBottom = 0, anchoring = true } of [
    { asked: false, width: 1280, height: 720 },
    { asked: true, width: 1280, height: 720 },
    // The title of the page is in view too.
    { asked: false, width: 1280, height: 1100 },
    { asked: false, width: 375, height: 667 },
    { asked: true, width: 375, height: 667 },
    // Without scroll anchoring, only the page itself keeps the cards in place.
    ...[{ anchoring: true }, { anchoring: false }].flatMap((browser) => [
      { asked: false, width: 1280, height: 720, fromBottom: 60, ...browser },
      { asked: false, width: 1280, height: 720, fromBottom: 120, ...browser },
      { asked: true, width: 1280, height: 720, fromBottom: 40, ...browser },
      { asked: false, width: 375, height: 667, fromBottom: 90, ...browser },
      { asked: false, width: 375, height: 667, fromBottom: 130, ...browser },
    ]),
  ]) {
    test(`the cards stay in place when a plan appears ${asked ? 'while the page asks' : 'after a press'}, at ${width} x ${height}, ${fromBottom} from the bottom${anchoring ? '' : ', without scroll anchoring'}`, async ({
      page,
    }) => {
      await signUpWithCompany(
        page,
        'Owner',
        `Still ${asked ? 'Asked' : 'Pressed'} ${width} ${height} ${fromBottom} ${anchoring ? '' : 'Loose '}Co`,
      )
      if (asked) await comeBackWaiting(page)
      else await page.goto('/settings/billing')
      if (!anchoring) await stopScrollAnchoring(page)
      await page.setViewportSize({ width, height })
      // Works only once React is ready.
      await chooseHowToPay(page, 'Monthly')
      await scrollFromBottom(page, fromBottom)
      await expect
        .poll(() => page.evaluate(() => window.scrollY))
        .toBeGreaterThan(0)
      const before = await topOfScale(page)
      const choose = page.getByRole('button', { name: 'Choose Scale' })
      if (asked) {
        await choose.click()
        await expect(chooseAgain(page)).toBeVisible()
        await payElsewhere(page)
      } else {
        await payElsewhere(page)
        // Its top, or Playwright first scrolls a button that is cut off.
        await choose.click({ position: { x: 60, y: 8 } })
      }
      await expect(toasts(page)).toHaveText(
        'Thank you. Your Growth plan is active.',
      )
      await expect(page.getByText('14 days left in your trial.')).toHaveCount(0)
      await expect(chooseAgain(page)).toHaveCount(0)
      await expectInPlace(page, before)
    })
  }

  for (const anchoring of [true, false]) {
    test(`the cards stay in place when the bar at the top goes away later than the plan appears${anchoring ? '' : ', without scroll anchoring'}`, async ({
      page,
    }) => {
      await signUpWithCompany(
        page,
        'Owner',
        `Later Bar ${anchoring ? '' : 'Loose '}Co`,
      )
      await page.goto('/settings/billing')
      if (!anchoring) await stopScrollAnchoring(page)
      await chooseHowToPay(page, 'Monthly')
      await scrollFromBottom(page, 60)
      const before = await topOfScale(page)
      // Holds every answer but those of the Billing page's own requests.
      const held = Promise.withResolvers<void>()
      await page.route('**/_serverFn/**', async (route) => {
        if (route.request().method() === 'POST') return route.continue()
        const response = await route.fetch()
        if (!(await response.text()).includes('openJobLimit')) {
          await held.promise
        }
        return route.fulfill({ response })
      })
      await payElsewhere(page)
      await page.getByRole('button', { name: 'Choose Scale' }).click()
      await expect(page.getByText('Growth, paid monthly')).toBeAttached()
      const trial = page.getByText('14 days left in your trial.')
      await expect(trial).toBeAttached()
      const after = await expectInPlace(page, before)
      held.resolve()
      await expect(trial).toHaveCount(0)
      expect(Math.abs((await topOfScale(page)) - after)).toBeLessThanOrEqual(1)
      await page.unrouteAll({ behavior: 'ignoreErrors' })
    })
  }

  test('at the very top, the page stays there when the bar goes away', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Still Top Co')
    await page.goto('/settings/billing?checkout=done')
    const trial = page.getByText('14 days left in your trial.')
    await expect(trial).toBeVisible()
    await payElsewhere(page)
    await expect(page.getByText('Growth, paid monthly')).toBeVisible()
    await expect(trial).toHaveCount(0)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
  })

  test('"How to pay" fits on a narrow phone, and is one row on a wide screen', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Narrow Co')
    await page.goto('/settings/billing')
    const group = page.getByRole('group', { name: 'How to pay' })
    const plans = page.getByRole('list').filter({ hasText: 'Starter' })
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 667 })
      for (const [name, price] of [
        ['Yearly', '$490 a year'],
        ['Monthly', '$49 a month'],
      ] as const) {
        await chooseHowToPay(page, name)
        await expect(page.getByText(price)).toBeVisible()
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBe(width)
        for (const part of [
          group,
          ...(await group.getByRole('button').all()),
        ]) {
          expect((await part.boundingBox())!.height).toBeGreaterThanOrEqual(44)
          expect(
            await part.evaluate((node) => node.scrollWidth - node.clientWidth),
          ).toBe(0)
        }
      }
      const box = (await group.boundingBox())!
      const list = (await plans.boundingBox())!
      expect(box.x).toBe(list.x)
      expect(box.x + box.width).toBeLessThanOrEqual(list.x + list.width)
      if (width === 1280) {
        expect(box.height).toBeLessThan(60)
        expect(box.width).toBeLessThan(400)
      }
    }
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
    await expect(page.getByText(brandingShown)).toBeVisible()
    await expect(
      page.getByRole('group', { name: 'Powered by HirePug' }),
    ).toHaveCount(0)
    // Even set behind HirePug's back, the trial cannot hide it.
    await queryDatabase(
      'billing',
      `update organization set hide_branding = true,
         x_url = 'https://x.com/acme' where slug = $1`,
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
    await expect(
      visitor.getByRole('link', { name: 'X', exact: true }),
    ).toBeVisible()

    await page.goto('/settings/billing', { waitUntil: 'networkidle' })
    await page.getByRole('button', { name: 'Choose Starter' }).click()
    await confirmChange(page)
    await expect(page.getByText('Starter, paid monthly')).toBeVisible()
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

  test('applicants get a confirmation only once there is a plan', async ({
    page,
    browser,
    baseURL,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Quiet Trial')
    const post = await publishJob(page, 'Gardener')
    await page.getByRole('link', { name: 'Application form' }).click()
    const form = page.url()
    const onTrial = page.getByText(confirmationNotSent, { exact: true })
    const onPlan = page.getByText(
      'Sent to everyone who applies for this job.',
      { exact: true },
    )
    await expect(onTrial).toBeVisible()
    await expect(onPlan).toHaveCount(0)
    await expect(page.getByLabel('Template', { exact: true })).toBeEnabled()
    await expectNoSidewaysScroll(page)

    // The templates say so too, in the list and on the template's own page.
    const notSent = page.getByText(templateNotSent)
    const hearBack = page.getByText(
      'HirePug sends these for you, so candidates always hear back.',
      { exact: true },
    )
    await page.goto('/settings/templates')
    await expect(notSent).toBeVisible()
    await expect(
      page.getByText('HirePug sends these for you.', { exact: true }),
    ).toBeVisible()
    await expect(hearBack).toHaveCount(0)
    await expectNoSidewaysScroll(page)
    await page.getByRole('link', { name: 'Edit Application received' }).click()
    await expect(page.getByLabel('Subject')).toBeVisible()
    await expect(notSent).toBeVisible()
    await expectNoSidewaysScroll(page)
    await page.setViewportSize({ width: 1280, height: 720 })

    const visitor = await newVisitor(browser, baseURL)
    const apply = async (name: string) => {
      await visitor.goto(post)
      await visitor.getByLabel('Full name').fill(name)
      await visitor.getByLabel('Email').fill(uniqueEmail('gardener'))
      await visitor.getByLabel(/Resume/).setInputFiles({
        name: 'cv.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-1.7'),
      })
      await agreeBox(visitor).check()
      // Faster than this is a bot.
      await visitor.waitForTimeout(3000)
      await visitor.getByRole('button', { name: 'Send application' }).click()
      await expect(
        visitor.getByRole('heading', { name: /^Thank you/ }),
      ).toBeVisible()
    }
    // The sample candidates have emails of their own.
    const confirmed = () =>
      queryDatabase<{ full_name: string }>(
        'billing',
        `select full_name from email_message
         join application on application.id = application_id
         join job on job.id = job_id
         join candidate on candidate.id = application.candidate_id
         where application.organization_id = ${organizationOf} and to_candidate and not job.is_sample`,
        ['quiet-trial'],
      )
    await apply('Tim Trial')
    expect(await confirmed()).toEqual([])

    await choosePlan(page, 'Starter')
    await page.goto(form)
    await expect(onPlan).toBeVisible()
    await expect(onTrial).toHaveCount(0)
    await page.goto('/settings/templates')
    await expect(hearBack).toBeVisible()
    await expect(
      page.getByText('Sent as soon as someone applies', { exact: true }),
    ).toBeVisible()
    await expect(notSent).toHaveCount(0)
    await apply('Paula Plan')
    await expect.poll(confirmed).toEqual([{ full_name: 'Paula Plan' }])
  })

  test('a company whose first payment failed has what the trial gives, and sees how to pay', async ({
    page,
    browser,
    baseURL,
  }) => {
    const slug = 'first-card-co'
    await signUpWithCompany(page, 'Owner', 'First Card Co')
    await publishJob(page, 'Baker')
    const jobPage = page.url()
    await addOpenJobs('billing', slug, 1)
    await failFirstPayment(slug, 'past_due')
    await queryDatabase(
      'billing',
      `update organization set hide_branding = true where slug = $1`,
      [slug],
    )

    await openBilling(page)
    await expect(page.getByText('Growth, paid monthly')).toBeVisible()
    await expect(page.getByText('2 of 3', { exact: true })).toBeVisible()
    await expect(
      page.getByText(
        'Payment failed. Update your card under Manage subscription. Until the payment arrives, your trial goes on: 9 days left.',
      ),
    ).toBeVisible()
    await expect(page.getByText('9 days left in your trial.')).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Manage subscription' }),
    ).toBeEnabled()
    await expect(
      planCard(page, 'Growth').getByRole('button', { name: 'Your plan' }),
    ).toBeDisabled()
    await expectNoSidewaysScroll(page)
    await page.setViewportSize({ width: 1280, height: 720 })
    const checkouts: string[] = []
    page.on('request', (request) => {
      if (request.url().includes('/fake-checkout')) {
        checkouts.push(request.url())
      }
    })
    await page.getByRole('button', { name: 'Choose Scale' }).click()
    await expect(
      page.getByRole('alertdialog', { name: 'Change from Growth to Scale?' }),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Cancel' }).click()
    expect(checkouts).toEqual([])

    await page.goto(jobPage)
    await page.getByRole('link', { name: 'Application form' }).click()
    await expect(
      page.getByText(confirmationNotSent, { exact: true }),
    ).toBeVisible()
    await page.goto('/settings/templates')
    await expect(page.getByText(templateNotSent)).toBeVisible()
    await page.getByRole('link', { name: 'Edit Application received' }).click()
    await expect(page.getByLabel('Subject')).toBeVisible()
    await expect(page.getByText(templateNotSent)).toBeVisible()
    await page.goto('/settings/careers')
    await expect(page.getByText(brandingShown)).toBeVisible()
    const visitor = await newVisitor(browser, baseURL)
    await visitor.goto(`/jobs/${slug}`)
    await expect(
      visitor.getByRole('link', { name: 'Powered by HirePug' }),
    ).toBeVisible()

    await publishJob(page, 'Third')
    await createDraft(page, 'Fourth', 'Join us')
    await page.getByRole('button', { name: 'Publish' }).click()
    await expect(page.getByText(roomForThree)).toBeVisible()

    await page.goto('/settings/organization')
    await page.getByRole('button', { name: 'Delete organization' }).click()
    await expect(
      page.getByText(/^Your Growth plan is canceled right away/),
    ).toBeVisible()

    await endTrial(slug)
    await openBilling(page)
    await expect(page.getByText('Growth, paid monthly')).toBeVisible()
    await expect(
      page.getByText(
        'Read-only. Your payment failed. Update your card under Manage subscription to make changes and take applications again. Nothing has been deleted.',
      ),
    ).toBeVisible()
    await expect(readOnlyUntil(page, 'a plan is chosen')).toBeVisible()
    await expectNoSidewaysScroll(page)
  })

  test('a company whose first plan was canceled before it was paid for is on trial again', async ({
    page,
  }) => {
    const slug = 'never-paid-co'
    await signUpWithCompany(page, 'Owner', 'Never Paid Co')
    await failFirstPayment(slug, 'canceled')
    await openBilling(page)
    await expect(page.getByText('Trial (Starter)')).toBeVisible()
    await expect(page.getByText('9 days left', { exact: true })).toBeVisible()
    await expect(page.getByText('9 days left in your trial.')).toBeVisible()
    await expect(choosePlanButtons(page)).toHaveCount(4)

    await endTrial(slug)
    await page.reload({ waitUntil: 'networkidle' })
    await expect(page.getByText('Trial (Starter)')).toBeVisible()
    await expect(
      page.getByText('Read-only. Choose a plan to make changes'),
    ).toBeVisible()
    const checkout = page.waitForRequest(/\/api\/billing\/fake-checkout/)
    await page.getByRole('button', { name: 'Choose Growth' }).click()
    expect((await checkout).url()).toContain('product=prod_e2e_growth_monthly')
    await expect(page.getByText('Growth, paid monthly')).toBeVisible()
    await expect(page.getByText('0 of 10')).toBeVisible()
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
