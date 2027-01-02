import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import {
  chooseReason,
  createBoard,
  expect,
  holdReload,
  holdSending,
  queryDatabase,
  recordedEmails,
  signUpWithCompany,
  test,
  watchFocus,
} from './fixtures.ts'

const heading = (page: Page) => page.getByRole('heading', { level: 1 })
const chip = (page: Page) =>
  page.getByRole('button', { name: /^(Rejection reason: |Add reason)/ })
const requalify = (page: Page) =>
  page.getByRole('button', { name: 'Re-qualify' })
const struck = (page: Page) => heading(page).locator('s')

async function reject(page: Page, reason?: string, details = '') {
  await page.getByRole('button', { name: 'Reject…' }).click()
  if (reason) {
    await chooseReason(page, reason)
  }
  await page.getByLabel('Details').fill(details)
  await page.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(requalify(page)).toBeVisible()
}

async function choose(page: Page, reason: string) {
  // Not while the last choice is being saved, or its menu fades out.
  await expect(chip(page)).toHaveAttribute('aria-disabled', 'false')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await chip(page).click()
  await page.getByRole('menuitem', { name: new RegExp(`^${reason}`) }).click()
}

/** Opens someone who is in Interview. */
async function openPerson(page: Page, company: string, stage = 'Interview') {
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Baker', { [stage]: ['Rosa Rye', 'Wanda Wheat'] })
  await page.getByRole('link', { name: 'Rosa Rye' }).click()
  await expect(heading(page)).toHaveText('Rosa Rye')
}

test('the banner says why, and the reason can be changed', async ({ page }) => {
  await openPerson(page, 'Better Reasons')
  await expect(struck(page)).toHaveCount(0)
  await expect(requalify(page)).toHaveCount(0)
  await reject(page, 'Missing skills', 'No sourdough')
  await expect(struck(page)).toHaveText('Rosa Rye')
  await expect(page.getByText('Was in Interview')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Send email' })).toBeVisible()
  await expect(
    page.getByRole('main').getByText('Rejected', { exact: true }),
  ).toHaveCount(1)
  await expect(
    page.getByRole('main').getByText('Missing skills', { exact: true }),
  ).toHaveCount(1)
  const details = page.getByText('No sourdough', { exact: true })
  await expect(details).toBeVisible()

  // Without a mouse. The arrow keys do not go to the next candidate.
  await chip(page).focus()
  await page.keyboard.press('Enter')
  const items = page.getByRole('menuitem')
  await expect(items).toHaveText([
    'No reason',
    'Not enough experience',
    'Missing skills',
    'Salary expectations',
    'Location or availability',
    'Another candidate was chosen',
    'No response',
    'Other',
  ])
  await expect(items.getByLabel('Current')).toHaveCount(1)
  await expect(items.nth(2).getByLabel('Current')).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await expect(items.first()).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(items.nth(1)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(chip(page)).toHaveText('Not enough experience')
  await expect(chip(page)).toBeFocused()
  await expect(details).toBeVisible()
  await expect(
    page.getByText('Olga Owner set the rejection reason to Not enough'),
  ).toBeVisible()
  await expect(
    page.getByText('rejected Rosa Rye: Missing skills: No sourdough'),
  ).toBeVisible()
  await page.reload()
  await expect(chip(page)).toHaveText('Not enough experience')

  // The current one changes nothing.
  await choose(page, 'Not enough experience')
  await expect(items).toHaveCount(0)
  await choose(page, 'No reason')
  await expect(chip(page)).toHaveText('Add reason')
  await expect(details).toBeVisible()
  await expect(
    page.getByText('Olga Owner removed the rejection reason'),
  ).toBeVisible()
  await expect(page.getByText('set the rejection reason to')).toHaveCount(1)
  await choose(page, 'Other')
  await expect(chip(page)).toHaveText('Other')
  expect(await recordedEmails('Rosa.Rye@example.com')).toEqual([])

  const application = page.url()
  await page.goto('/settings/rejection-reasons')
  await expect(
    page.getByRole('listitem').filter({ hasText: /^Other/ }),
  ).toContainText('In use: 1')
  await page.goto(application)
  await expect(requalify(page)).toBeEnabled()
  await requalify(page).focus()
  await page.keyboard.press('Enter')
  const stage = page.getByRole('combobox', { name: 'Stage' })
  await expect(stage).toHaveText('Interview')
  await expect(stage).toBeFocused()
  await expect(struck(page)).toHaveCount(0)
  await expect(chip(page)).toHaveCount(0)
  await expect(details).toHaveCount(0)
})

test('the stage waits for the page to reload', async ({ page }) => {
  await openPerson(page, 'Patient Stages')
  await page.waitForLoadState('networkidle')
  const stage = page.getByRole('combobox', { name: 'Stage' })
  const options = page.getByRole('option')
  const expectLocked = async () => {
    await expect(stage).toHaveAttribute('aria-disabled', 'true')
    // Forced, as it is disabled.
    await stage.click({ force: true })
    await expect(options).toHaveCount(0)
    await stage.press('Enter')
    await expect(options).toHaveCount(0)
    await expect(stage).toBeFocused()
  }
  let release = await holdReload(page)
  await stage.focus()
  await page.keyboard.press('Enter')
  await options.filter({ hasText: 'Offer' }).press('Enter')
  await expect(options).toHaveCount(0)
  await expect(stage).toBeFocused()
  await expectLocked()
  release()
  await expect(stage).toHaveText('Offer')
  await expect(stage).toHaveAttribute('aria-disabled', 'false')
  await expect(stage).toBeFocused()
  await page.unroute('**/_serverFn/**')
  await page.keyboard.press('Enter')
  await options.filter({ hasText: 'Screening' }).press('Enter')
  await expect(stage).toHaveText('Screening')
  await expect(stage).toHaveAttribute('aria-disabled', 'false')

  release = await holdReload(page)
  await page.getByRole('button', { name: 'Reject…' }).click()
  await page.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expectLocked()
  release()
  await expect(requalify(page)).toBeVisible()
})

test('the stage menu stays closed after someone comes back', async ({
  page,
}) => {
  await openPerson(page, 'Closed Menus')
  await page.waitForLoadState('networkidle')
  const stage = page.getByRole('combobox', { name: 'Stage' })
  const options = page.getByRole('option')
  await stage.click()
  await expect(options).toHaveCount(5)
  await queryDatabase(
    'open',
    `update application set status = 'rejected' where id = $1`,
    [page.url().split('/').at(-1)!],
  )
  // Data of less than a second old is not loaded again.
  await expect(async () => {
    await page.evaluate(() =>
      window.dispatchEvent(new Event('visibilitychange')),
    )
    await expect(requalify(page)).toBeVisible({ timeout: 500 })
  }).toPass()
  await expect(options).toHaveCount(0)
  await requalify(page).click()
  await expect(stage).toBeFocused()
  await expect(stage).toHaveAttribute('aria-disabled', 'false')
  await expect(stage).toHaveAttribute('aria-expanded', 'false')
  await expect(options).toHaveCount(0)
  await stage.click()
  await expect(options).toHaveCount(5)
})

test('a long stage name fits the page', async ({ page }) => {
  await openPerson(page, 'Long Stages')
  const long = 'Offer and salary negotiation with founders'
  await queryDatabase(
    'open',
    `update stage set name = $2
     where id = (select stage_id from application where id = $1)`,
    [page.url().split('/').at(-1)!, long],
  )
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 700 })
    await page.reload()
    await page.waitForLoadState('networkidle')
    const stage = page.getByRole('combobox', { name: 'Stage' })
    await expect(stage).toHaveText(long)
    // Cut off with "…" where there is no room.
    expect(
      await stage
        .getByText(long)
        .evaluate((e) => [
          e.scrollWidth > e.clientWidth,
          getComputedStyle(e).textOverflow,
        ]),
    ).toEqual([width === 375, 'ellipsis'])
    const fits = () =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      )
    expect(await fits()).toBe(true)
    await stage.click()
    const option = page.getByRole('option', { name: long })
    await expect(option).toBeInViewport({ ratio: 1 })
    expect(await option.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(
      true,
    )
    expect(await fits()).toBe(true)
    await page.keyboard.press('Escape')
  }
})

test('someone hired is hired again, and withdrawing has no banner', async ({
  page,
}) => {
  await openPerson(page, 'Hired Twice', 'Offer')
  await page.getByRole('button', { name: 'Mark hired' }).click()
  await expect(page.getByText('Moved to Hired')).toBeVisible()
  await reject(page)
  await expect(chip(page)).toHaveText('Add reason')
  await requalify(page).click()
  await expect(page.getByRole('combobox', { name: 'Stage' })).toHaveText(
    'Hired',
  )
  await expect(page.getByRole('button', { name: 'Mark hired' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Mark withdrawn' }).click()
  await expect(
    page.getByRole('button', { name: 'Undo withdrawal' }),
  ).toBeVisible()
  await expect(page.getByText('Withdrawn', { exact: true })).toBeVisible()
  await expect(struck(page)).toHaveCount(0)
  await expect(requalify(page)).toHaveCount(0)
})

test('the focus stays in the header after withdrawing, and after undoing it', async ({
  page,
}) => {
  await openPerson(page, 'Withdrawn Focus')
  const stage = page.getByRole('combobox', { name: 'Stage' })
  const undo = page.getByRole('button', { name: 'Undo withdrawal' })
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 600 })
    await page.reload({ waitUntil: 'networkidle' })
    const withdraw = page.getByRole('button', { name: 'Mark withdrawn' })
    await expect(withdraw).toBeEnabled()
    await withdraw.focus()
    const scrolled = await page.evaluate(() => window.scrollY)
    const expectNotScrolled = async () =>
      expect(await page.evaluate(() => window.scrollY)).toBe(scrolled)
    await page.keyboard.press('Enter')
    await expect(undo).toBeVisible()
    await expect(heading(page)).toBeFocused()
    await expectNotScrolled()

    await undo.press('Enter')
    await expect(stage).toBeFocused()
    await expect(stage).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByRole('option')).toHaveCount(0)
    await expectNotScrolled()
  }

  // Someone who is somewhere else by then stays there.
  const release = await holdReload(page)
  await page.getByRole('button', { name: 'Mark withdrawn' }).click()
  const details = page.getByRole('link', { name: /^Edit details/ })
  await details.focus()
  release()
  await expect(undo).toBeVisible()
  await expect(details).toBeFocused()
})

test('the focus stays in the header after someone is hired', async ({
  page,
}) => {
  await watchFocus(page)
  await openPerson(page, 'Hired Focus', 'Offer')
  const stage = page.getByRole('combobox', { name: 'Stage' })
  const hire = page.getByRole('button', { name: 'Mark hired' })
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 600 })
    await page.reload({ waitUntil: 'networkidle' })
    await expect(hire).toBeEnabled()
    await hire.focus()
    const scrolled = await page.evaluate(() => window.scrollY)
    await page.keyboard.press('Enter')
    await expect(stage).toHaveText('Hired')
    await expect(stage).toBeFocused()
    await expect(stage).toHaveAttribute('aria-disabled', 'false')
    await expect(stage).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByRole('option')).toHaveCount(0)
    expect(await page.evaluate(() => window.scrollY)).toBe(scrolled)
    await stage.press('Enter')
    await page.getByRole('option', { name: 'Offer' }).press('Enter')
    await expect(stage).toHaveText('Offer')
  }

  // Someone who is somewhere else by then stays there.
  const release = await holdReload(page)
  await hire.click()
  const details = page.getByRole('link', { name: /^Edit details/ })
  await details.focus()
  release()
  await expect(hire).toHaveCount(0)
  await expect(details).toBeFocused()
})

test('a button of the header keeps the focus while it saves, and saves once', async ({
  page,
}) => {
  await openPerson(page, 'Held Headers', 'Offer')
  await page.waitForLoadState('networkidle')
  let sent = 0
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/_serverFn/'))
      sent++
  })
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const press = async (name: string, others: string[]) => {
    const { release, fail } = await holdSending(page)
    const before = sent
    await expect(button(name)).toBeEnabled()
    await button(name).focus()
    await page.keyboard.press('Enter')
    for (const one of [name, ...others]) {
      await expect(button(one)).toHaveAttribute('aria-disabled', 'true')
      // Forced, as it is disabled.
      await button(one).click({ force: true })
      await expect(button(one)).toBeFocused()
    }
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await button(name).focus()
    await page.keyboard.press('Enter')
    fail()
    await expect(button(name)).toHaveAttribute('aria-disabled', 'false')
    await expect(button(name)).toBeFocused()
    expect(sent).toBe(before + 1)
    await page.unrouteAll({ behavior: 'wait' })
    release()
  }
  await press('Mark hired', ['Mark withdrawn', 'Reject…'])
  await press('Mark withdrawn', ['Mark hired', 'Reject…'])
  await button('Mark withdrawn').click()
  await expect(button('Undo withdrawal')).toBeVisible()
  await press('Undo withdrawal', [])
})

test('says what went wrong, and shows what is saved', async ({
  page,
  context,
}) => {
  await openPerson(page, 'Bad Luck')
  await reject(page, 'Missing skills')
  const problem = (text: string | RegExp) =>
    page.locator('[data-sonner-toast][data-type="error"]').getByText(text)

  await chip(page).click()
  await expect(
    page.getByRole('menuitem', { name: 'Other', exact: true }),
  ).toBeVisible()
  const other = await context.newPage()
  await other.goto('/settings/rejection-reasons')
  await expect(async () => {
    await other
      .getByRole('button', { name: 'Archive Other' })
      .click({ timeout: 500 })
    await expect(other.getByText('Other archived.')).toBeVisible()
  }).toPass()
  await page.getByRole('menuitem', { name: 'Other', exact: true }).click()
  await expect(problem('Choose another one.')).toBeVisible()
  await expect(chip(page)).toHaveText('Missing skills')

  // One that is archived later stays, but is not offered.
  await other.getByRole('button', { name: 'Archive Missing skills' }).click()
  await expect(other.getByText('Missing skills archived.')).toBeVisible()
  await page.reload()
  await expect(chip(page)).toHaveText('Missing skills')
  await chip(page).click()
  await expect(page.getByRole('menuitem', { name: 'No resp' })).toBeVisible()
  await expect(
    page.getByRole('menuitem', { name: /^(Missing skills|Other)$/ }),
  ).toHaveCount(0)

  await context.setOffline(true)
  await page.getByRole('menuitem', { name: 'No response' }).click()
  await expect(problem(/./).last()).toBeVisible()
  await expect(chip(page)).toHaveText('Missing skills')
  await expect(chip(page)).toHaveAttribute('aria-disabled', 'false')
  await context.setOffline(false)

  await page.reload()
  await chip(page).click()
  await expect(page.getByRole('menuitem', { name: 'No resp' })).toBeVisible()
  await page.waitForLoadState('networkidle')
  await queryDatabase(
    'open',
    `update application set status = 'active', rejected_reason_id = null where id = $1`,
    [page.url().split('/').at(-1)!],
  )
  await page.getByRole('menuitem', { name: 'No response' }).click()
  await expect(
    problem('Someone else changed this application first.'),
  ).toBeVisible()
  await expect(chip(page)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Reject…' })).toBeVisible()
})

test('Re-qualify works when the reasons cannot be loaded', async ({ page }) => {
  await openPerson(page, 'No Reasons')
  await reject(page)
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'GET' ? route.abort() : route.continue(),
  )
  await page.reload()
  await expect(async () => {
    await chip(page).click()
    await expect(page.getByRole('menu')).toBeVisible({ timeout: 500 })
  }).toPass()
  await expect(page.getByRole('menuitem', { name: 'No reason' })).toBeVisible()
  await expect(page.getByText('Loading the reasons…')).toBeVisible()
  // After a few more attempts.
  await expect(page.getByText('The reasons could not be loaded.')).toBeVisible({
    timeout: 15_000,
  })
  await page.unroute('**/_serverFn/**')
  await page.keyboard.press('Escape')
  await requalify(page).click()
  await expect(page.getByRole('button', { name: 'Reject…' })).toBeVisible()
})

test('fits a phone, and has no accessibility problems axe can find', async ({
  page,
}) => {
  // Colours that fade have less contrast.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openPerson(page, 'Pocket Banner')
  const long = 'Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbau'
  await reject(page, 'Missing skills', long.repeat(3))
  await queryDatabase(
    'open',
    `with a as (select * from application where id = $1),
       s as (update stage set name = $2 where id = (select stage_id from a)),
       r as (update rejection_reason set name = $2
             where id = (select rejected_reason_id from a))
     update candidate set full_name = $2 where id = (select candidate_id from a)`,
    [page.url().split('/').at(-1)!, long],
  )
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 800 })
    await page.reload()
    await expect(chip(page)).toHaveText(long)
    for (const open of [false, true]) {
      if (open) {
        await chip(page).click()
        await expect(page.getByRole('menuitem')).toHaveCount(8)
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true)
      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
      expect(violations).toEqual([])
    }
  }
})
