import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import {
  addTeammate,
  expect,
  holdReload,
  holdSending,
  newVisitor,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const field = (page: Page) => page.getByLabel('Calendar link', { exact: true })
const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const toasts = (page: Page) => page.locator('[data-sonner-toast]')
const resetUnseen =
  'Calendar link reset, but you left before the new link was shown. Reset it again on My profile to get one.'
const madeUnseen =
  'Calendar link made, but you left before it was shown. Reset it on My profile to get a new one.'
const madeEarlier = (page: Page) =>
  page.getByText(/^You have a calendar link, made on/)

/** Opens the profile once React is ready. */
const open = (page: Page) =>
  page.goto('/dashboard/profile', { waitUntil: 'networkidle' })

async function confirmReset(page: Page) {
  await button(page, 'Reset link').click()
  await page
    .getByRole('alertdialog', { name: 'Reset your calendar link?' })
    .getByRole('button', { name: 'Reset link' })
    .click()
}

async function goTo(page: Page, name: string) {
  await page.getByRole('link', { name, exact: true }).click()
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible()
}

/** Goes to the profile without a new load. */
async function goToProfile(page: Page) {
  await button(page, 'Olga Owner, account menu').click()
  await page.getByRole('menuitem', { name: 'My profile' }).click()
  await expect(
    page.getByRole('heading', { name: 'My profile', level: 1 }),
  ).toBeVisible()
}

/** The new link has the focus, and one press copies all of it. */
async function expectReadyToCopy(page: Page) {
  await expect(field(page)).toBeFocused()
  await page.evaluate(() => navigator.clipboard.writeText('Something else'))
  await page.keyboard.press('ControlOrMeta+c')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    await field(page).inputValue(),
  )
}

/** On a phone nothing sticks out, and axe finds nothing. */
async function expectSound(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  )
  const { violations } = await new AxeBuilder({ page })
    .options({ rules: { 'label-content-name-mismatch': { enabled: true } } })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(violations.map(({ id, nodes }) => [id, nodes.length])).toEqual([])
}

test('someone makes a calendar link, which is shown once, and resets it', async ({
  page,
  browser,
  baseURL,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 375, height: 667 })
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await signUpWithCompany(page, 'Olga Owner', 'Calendar Link')
  await open(page)
  await expectSound(page)
  await button(page, 'Create link').focus()
  await page.keyboard.press('Enter')
  await expectReadyToCopy(page)
  await expect(toasts(page)).toHaveCount(0)
  const link = await field(page).inputValue()
  expect(link).toMatch(
    new RegExp(`^${baseURL}/api/calendar/[0-9a-f]{32}\\.ics$`),
  )
  await expect(page.getByText(/^Copy it now\. It is shown only/)).toBeVisible()
  await expectSound(page)
  await button(page, 'Copy link').click()
  await expect(toasts(page)).toHaveText(['Copied the link'])
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link)

  const calendar = await newVisitor(browser, baseURL)
  const ask = (url: string) => calendar.request.get(url)
  const answer = await ask(link)
  expect(answer.status()).toBe(200)
  expect(answer.headers()).toMatchObject({
    'content-type': 'text/calendar; charset=utf-8',
    'cache-control': 'private, no-store',
  })
  expect(await answer.text()).toMatch(/^BEGIN:VCALENDAR\r\n[^]+END:VCALENDAR/)

  // Coming back to the tab loads the data again. The focus stays where it is.
  await field(page).evaluate((input: HTMLInputElement) => {
    input.setSelectionRange(0, 0)
    input.blur()
  })
  await expect(async () => {
    const loaded = page.waitForResponse(
      async (response) => {
        const text = await response.text()
        return text.includes('createdAt') && !text.includes('ipAddress')
      },
      { timeout: 500 },
    )
    await page.evaluate(() =>
      window.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
    )
    await loaded
  }).toPass({ timeout: 5000 })
  await page.waitForTimeout(200)
  await expect(field(page)).not.toBeFocused()
  await expect(field(page)).toHaveJSProperty('selectionEnd', 0)

  const token = link.match(/[0-9a-f]{32}/)![0]
  const loaded = await page.reload({ waitUntil: 'networkidle' })
  expect(await loaded!.text()).not.toContain(token)
  expect(await page.content()).not.toContain(token)
  await expect(field(page)).toHaveCount(0)
  await expect(madeEarlier(page)).toContainText(
    /made on \d+ \w+ \d{4}, \d\d:\d\d\. It was shown only once\./,
  )
  await expectSound(page)

  await button(page, 'Reset link').focus()
  await page.keyboard.press('Enter')
  await expect(button(page, 'Cancel')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(button(page, 'Reset link')).toBeFocused()
  expect((await ask(link)).status()).toBe(200)

  await button(page, 'Reset link').focus()
  await page.keyboard.press('Enter')
  await expect(button(page, 'Cancel')).toBeFocused()
  await page.keyboard.press('Tab')
  const scrolled = await page.evaluate(() => window.scrollY)
  await page.keyboard.press('Enter')
  await expectReadyToCopy(page)
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolled)
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await expect(toasts(page)).toHaveText(['Calendar link reset'])
  const newer = await field(page).inputValue()
  expect((await ask(newer)).status()).toBe(200)
  const wrong = [link, `${baseURL}/api/calendar/x`, `${newer}x`]
  for (const url of wrong) {
    const refused = await ask(url)
    expect(refused.status(), url).toBe(404)
    expect(await refused.text()).toBe('Not found')
  }
  // From one new link to the next.
  await confirmReset(page)
  await expect(field(page)).not.toHaveValue(newer)
  await expectReadyToCopy(page)
  expect((await ask(newer)).status()).toBe(404)
})

test('a link made or replaced in another tab, and a failure', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Calendar Tabs')
  const other = await page.context().newPage()
  await open(page)
  await open(other)
  await button(page, 'Create link').click()
  await expect(field(page)).toBeVisible()
  const link = await field(page).inputValue()

  await button(other, 'Create link').click()
  await expect(toasts(other)).toHaveText([
    'You already have a calendar link. Reset it to get a new one.',
  ])
  await expect(madeEarlier(other)).toBeVisible()
  await expect(button(other, 'Reset link')).toBeFocused()
  const status = async (url: string) => (await page.request.get(url)).status()
  expect(await status(link)).toBe(200)

  // A failure changes nothing, and what is typed elsewhere stays.
  await page.getByLabel('Signature').fill('Not saved yet')
  const sending = await holdSending(page)
  await confirmReset(page)
  await expect(button(page, 'Reset link')).toBeDisabled()
  await expect(button(page, 'Copy link')).toBeDisabled()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  sending.fail()
  await expect(toasts(page)).toHaveText([
    'HirePug could not be reached. Check your connection and try again.',
  ])
  await expect(button(page, 'Reset link')).toBeFocused()
  await expect(field(page)).toHaveValue(link)
  await expect(page.getByLabel('Signature')).toHaveValue('Not saved yet')
  expect(await status(link)).toBe(200)

  // Replaced in the other tab: gone here once the page has newer data.
  await confirmReset(other)
  await expect(field(other)).toBeFocused()
  // Coming back to a tab loads nothing within a second of the last load, which
  // was just now.
  await expect(async () => {
    await page.evaluate(() =>
      window.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
    )
    await expect(madeEarlier(page)).toBeVisible({ timeout: 500 })
  }).toPass({ timeout: 5000 })
  await expect(field(page)).toHaveCount(0)
})

test('someone who left before the new link was shown reads that', async ({
  page,
}) => {
  // Or axe measures the message while it fades in.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 375, height: 667 })
  await page.clock.install()
  await signUpWithCompany(page, 'Olga Owner', 'Calendar Left')
  const close = toasts(page).getByRole('button', { name: 'Close message' })

  /** The answer comes on "Jobs", and what it says stays until it is closed. */
  async function expectToRead(text: string, release: () => void) {
    await goTo(page, 'Jobs')
    release()
    await expect(toasts(page)).toHaveText([text])
    await expect(page).toHaveURL('/dashboard/jobs')
    await page.clock.runFor(10_000)
    await expect(toasts(page)).toHaveText([text])
    await expect(toasts(page)).toBeInViewport({ ratio: 1 })
    await expectSound(page)
    await close.click()
    await expect(toasts(page)).toHaveCount(0)
  }

  await open(page)
  const making = await holdSending(page)
  await button(page, 'Create link').click()
  await expectToRead(madeUnseen, making.release)

  await goToProfile(page)
  await expect(madeEarlier(page)).toBeVisible()
  const resetting = await holdSending(page)
  await confirmReset(page)
  await expectToRead(resetUnseen, resetting.release)

  // They are back before the answer.
  await goToProfile(page)
  const late = await holdSending(page)
  await confirmReset(page)
  await goTo(page, 'Jobs')
  await goToProfile(page)
  // Not twice at once: the server could then do the later one first.
  await expect(button(page, 'Reset link')).toBeDisabled()
  late.release()
  await expect(toasts(page)).toHaveText([resetUnseen])
  await expect(madeEarlier(page)).toBeVisible()
  await expect(field(page)).toHaveCount(0)
  await confirmReset(page)
  await expect(field(page)).toBeFocused()
  await expect(toasts(page)).toHaveText(['Calendar link reset'])

  // The next page still loads.
  const load = await holdReload(page)
  const leaving = await holdSending(page)
  await confirmReset(page)
  await page.getByRole('link', { name: 'Candidates', exact: true }).click()
  await expect(page).toHaveURL(/\/dashboard\/candidates/)
  leaving.release()
  await expect(toasts(page)).toHaveText([resetUnseen])
  const candidates = page.getByRole('heading', { name: 'Candidates', level: 1 })
  await expect(candidates).toHaveCount(0)
  await expect(field(page)).toHaveCount(0)
  load()
  await expect(candidates).toBeVisible()
  await expect(toasts(page)).toHaveText([resetUnseen])

  await goToProfile(page)
  const failing = await holdSending(page)
  await confirmReset(page)
  await goTo(page, 'Jobs')
  failing.fail()
  await expect(toasts(page)).toHaveText([
    'HirePug could not be reached. Check your connection and try again.',
  ])
})

test.describe('with billing on', () => {
  test.use({ baseURL: 'http://localhost:3105' })

  test('a member of a read-only company can make and reset a link', async ({
    page,
    browser,
  }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Lapsed Calendar')
    const mate = await addTeammate(page, browser, 'Mia Mate')
    await queryDatabase(
      'billing',
      `update subscription set trial_ends_at = now() - interval '1 minute'
       where organization_id = (select id from organization where name = $1)`,
      ['Lapsed Calendar'],
    )
    await open(mate)
    await expect(mate.getByText(/This account is read-only/)).toBeVisible()
    await button(mate, 'Create link').click()
    await expect(field(mate)).toBeFocused()
    const link = await field(mate).inputValue()
    await confirmReset(mate)
    await expect(toasts(mate)).toHaveText(['Calendar link reset'])
    await expect(field(mate)).not.toHaveValue(link)
    expect((await mate.request.get(link)).status()).toBe(404)
  })
})
