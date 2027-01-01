import type { Page } from '@playwright/test'
import {
  addTeammate,
  expect,
  invite,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const pages = [
  ['Organization', '/settings/organization'],
  ['Team', '/settings/team'],
  ['Careers page', '/settings/careers'],
  ['Departments', '/settings/departments'],
  ['Locations', '/settings/locations'],
  ['Billing', '/settings/billing'],
  ['Default stages', '/settings/stages'],
  ['Scorecards', '/settings/scorecards'],
  ['Event templates', '/settings/event-templates'],
  ['Email templates', '/settings/templates'],
  ['Rejection reasons', '/settings/rejection-reasons'],
  ['Sources', '/settings/sources'],
  ['Tags', '/settings/tags'],
  ['Privacy', '/settings/privacy'],
  ['Webhooks', '/settings/webhooks'],
  ['Audit log', '/settings/audit'],
] as const
const everything = [
  'Company',
  ...pages.slice(0, 6).map(([name]) => name),
  'Hiring',
  ...pages.slice(6, 13).map(([name]) => name),
  'Data',
  ...pages.slice(13).map(([name]) => name),
]
const without = (...names: string[]) =>
  everything.filter((name) => !names.includes(name))

const nav = (page: Page) =>
  page.getByRole('navigation', { name: 'Settings', exact: true })
const button = (page: Page) =>
  nav(page).getByRole('button', { name: /, settings menu$/ })
const menu = (page: Page) => page.getByRole('menu')
const resize = (page: Page, width: number, height = 800) =>
  page.setViewportSize({ width, height })

/** What the left menu, or the button in its place, shows. */
const shown = async (page: Page) =>
  (await nav(page).innerText()).split('\n').filter(Boolean)
const menuShown = async (page: Page) =>
  (await menu(page).innerText()).split('\n').filter(Boolean)

/** Opens the menu. The button works once React is ready. */
const openMenu = (page: Page) =>
  expect(async () => {
    await button(page).click({ timeout: 1000 })
    await expect(menu(page)).toBeVisible({ timeout: 1000 })
  }).toPass()

/** At which ends the open menu has a shadow, next to its items. */
async function shadows(page: Page) {
  const box = (await menu(page).boundingBox())!
  const image = await page.screenshot({
    clip: { x: box.x + 4, y: box.y, width: 1, height: box.height },
  })
  return page.evaluate(
    async (bytes) => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)]))
      const context = new OffscreenCanvas(1, bitmap.height).getContext('2d')!
      context.drawImage(bitmap, 0, 0)
      // Below the round corner and the border.
      const isDark = (y: number) =>
        context.getImageData(0, y, 1, 1).data[0]! < 245
      return { top: isDark(6), bottom: isDark(bitmap.height - 7) }
    },
    [...image],
  )
}

const expectCurrent = async (page: Page, name: string) => {
  const marked = nav(page).locator('[aria-current=page]')
  await expect(marked).toHaveCount(1)
  await expect(marked).toHaveText(name)
  await expect(button(page).or(marked).filter({ visible: true })).toHaveText(
    name,
  )
}

test.describe('with billing on', () => {
  test.use({ baseURL: 'http://localhost:3105' })

  test('every page is in the menu for the size of the screen, and marked when open', async ({
    page,
  }) => {
    test.setTimeout(90_000)
    // Nothing is measured halfway through the menu's zoom.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await signUpWithCompany(page, 'Owner', 'Menu Co')
    await page.goto('/settings')
    await expect(page).toHaveURL('/settings/organization')

    for (const width of [1280, 1024]) {
      await resize(page, width)
      await expect(button(page)).toBeHidden()
      expect(await shown(page)).toEqual(everything)
      const left = (await nav(page).boundingBox())!
      const content = (await page
        .getByRole('heading', { name: 'Logo' })
        .boundingBox())!
      expect(left.x + left.width).toBeLessThan(content.x)
    }
    for (const link of await nav(page).getByRole('link').all()) {
      expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    }
    for (const [name, path] of pages) {
      await nav(page).getByRole('link', { name }).click()
      await expect(page).toHaveURL(path)
      await expectCurrent(page, name)
    }
    await page.reload()
    await expectCurrent(page, 'Audit log')
    await page.goBack()
    await expect(page).toHaveURL('/settings/webhooks')
    await expectCurrent(page, 'Webhooks')

    for (const width of [1023, 768, 375]) {
      await resize(page, width, 667)
      expect(await shown(page)).toEqual(['Webhooks'])
      expect((await button(page).boundingBox())!.height).toBeGreaterThanOrEqual(
        44,
      )
      await openMenu(page)
      expect(await menuShown(page)).toEqual(everything)
      await page.keyboard.press('Escape')
      await expect(menu(page)).toHaveCount(0)
    }
    for (const [name, path] of pages) {
      await openMenu(page)
      const item = menu(page).getByRole('menuitem', { name })
      await item.scrollIntoViewIfNeeded()
      await expect(item).toBeInViewport({ ratio: 1 })
      expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await item.click()
      await expect(page).toHaveURL(path)
      await expect(menu(page)).toHaveCount(0)
      await expectCurrent(page, name)
    }
    await openMenu(page)
    await expect(menu(page).locator('[aria-current=page]')).toHaveText(
      'Audit log',
    )
    await page.keyboard.press('Escape')
    await page.reload()
    await expectCurrent(page, 'Audit log')
    await page.goBack()
    await expectCurrent(page, 'Webhooks')
  })

  test('the menu shows that it scrolls', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await signUpWithCompany(page, 'Owner', 'Short Phone')
    await resize(page, 375, 667)
    await page.goto('/settings/organization')
    await expect(page.getByText(/left in your trial/)).toBeVisible()
    await openMenu(page)
    const edges = () => shadows(page)
    await expect.poll(edges).toEqual({ top: false, bottom: true })
    await menu(page).evaluate((element) => element.scrollTo(0, 60))
    await expect.poll(edges).toEqual({ top: true, bottom: true })
    await page.keyboard.press('End')
    const last = menu(page).getByRole('menuitem', { name: 'Audit log' })
    await expect(last).toBeInViewport({ ratio: 1 })
    await expect.poll(edges).toEqual({ top: true, bottom: false })
    // The item with the focus does not cover it either.
    for (const [name] of pages.slice(4, -1).reverse()) {
      await page.keyboard.press('ArrowUp')
      await expect(menu(page).getByRole('menuitem', { name })).toBeFocused()
    }
    await expect.poll(edges).toEqual({ top: true, bottom: true })

    await page.keyboard.press('Escape')
    await resize(page, 375, 1400)
    await openMenu(page)
    await expect.poll(edges).toEqual({ top: false, bottom: false })
  })

  test('no settings page is wider than the screen or cut off', async ({
    page,
    browser,
  }) => {
    test.setTimeout(120_000)
    await signUpWithCompany(page, 'Owner', 'Every Width')
    await addTeammate(page, browser, 'Teammate')
    await invite(page, 'someone.with.a.long.name@subsidiary.example.com')
    const long = 'Research and development of sustainable packaging'
    for (const insert of [
      `insert into audit_log (organization_id, type, data)
       select id, 'sign_in_failed', jsonb_build_object('member', $2::text)`,
      `insert into audit_log (organization_id, type, actor_id, data)
       select id, 'role_changed',
         (select user_id from member where organization_id = organization.id and role = 'owner'),
         jsonb_build_object('member', $2::text, 'to', 'admin')`,
      `insert into department (organization_id, name, position) select id, $2, 0`,
      `insert into location (organization_id, name, position) select id, $2, 0`,
      `insert into tag (organization_id, name, position) select id, $2, 0`,
      `insert into webhook_endpoint (organization_id, url, secret, events)
       select id, 'https://example.com/' || replace($2, ' ', ''), 'x', '{application.created}'`,
    ]) {
      await queryDatabase(
        'billing',
        `${insert} from organization where slug = $1`,
        ['every-width', long],
      )
    }
    await page.goto('/settings/templates')
    const template = (await page
      .getByRole('link', { name: 'Edit Rejection' })
      .getAttribute('href'))!
    const found: string[] = []
    for (const path of [...pages.map(([, to]) => to), template]) {
      await page.goto(path)
      // Not a heading of the menu.
      await expect(page.locator('main h2:not(nav h2)').last()).toBeAttached()
      for (const width of [375, 768, 1024, 1280, 1440]) {
        await resize(page, width)
        const problems = await page.evaluate(() => {
          const wide = document.documentElement
          const main = document.querySelector('main')!
          const edge = main.getBoundingClientRect().right
          // Tables scroll sideways by themselves, but only on small screens.
          const own = '[data-slot=table-container], .sr-only'
          return [
            ...(wide.scrollWidth > wide.clientWidth
              ? ['the page scrolls']
              : []),
            ...[...main.querySelectorAll('[data-slot=table-container]')]
              .filter(
                (table) =>
                  window.innerWidth >= 1024 &&
                  table.scrollWidth > table.clientWidth,
              )
              .map((table) => `a table scrolls: ${table.textContent}`),
            ...[...main.querySelectorAll('*')]
              .filter((part) => !part.closest(own) && part.checkVisibility())
              .filter(
                (part) =>
                  part.getBoundingClientRect().right > edge ||
                  (part.matches('button, a, h2, h3, p, li, label') &&
                    part.scrollWidth > part.clientWidth + 1 &&
                    getComputedStyle(part).display !== 'inline'),
              )
              .map(
                (part) => `${part.tagName} ${part.textContent.slice(0, 40)}`,
              ),
          ]
        })
        found.push(...problems.map((what) => `${path} at ${width}: ${what}`))
      }
    }
    expect(found).toEqual([])
  })

  test('a row of a managed list stays on one line on a laptop', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'One Line')
    await page.goto('/settings/sources')
    const row = page.getByRole('listitem').filter({ hasText: 'LinkedIn' })
    for (const width of [1280, 1366, 1440, 1456, 1512]) {
      await resize(page, width)
      expect((await row.boundingBox())!.height, `at ${width}`).toBeLessThan(80)
    }
  })
})

test('an admin sees no Audit log and no Billing, and an owner no Billing when it is off', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Owner', 'Admin Menu')
  const admin = await addTeammate(page, browser, 'Admin')
  await queryDatabase(
    'open',
    `update member set role = 'admin' where role = 'member' and organization_id =
       (select id from organization where slug = $1)`,
    ['admin-menu'],
  )
  for (const [tab, names] of [
    [page, without('Billing')],
    [admin, without('Billing', 'Audit log')],
  ] as const) {
    await tab.goto('/settings/team')
    await expect(nav(tab)).toBeVisible()
    expect(await shown(tab)).toEqual(names)
    await resize(tab, 768)
    await openMenu(tab)
    expect(await menuShown(tab)).toEqual(names)
  }
})

test('one email template counts as Email templates', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Template Menu')
  for (const width of [1280, 375]) {
    await resize(page, width)
    await page.goto('/settings/templates')
    await page.getByRole('link', { name: 'Edit Rejection' }).click()
    await expect(page).toHaveURL(/\/templates\/.+/)
    await expectCurrent(page, 'Email templates')
    if (width === 1280) {
      await nav(page).getByRole('link', { name: 'Email templates' }).click()
    } else {
      await openMenu(page)
      await menu(page)
        .getByRole('menuitem', { name: 'Email templates' })
        .click()
    }
    await expect(page).toHaveURL('/settings/templates')
  }
})

test('both menus work with the keyboard alone', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Keyboard Menu')
  await page.goto('/settings/organization')
  const organization = nav(page).getByRole('link', { name: 'Organization' })
  await organization.focus()
  await page.keyboard.press('Tab')
  await expect(nav(page).getByRole('link', { name: 'Team' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL('/settings/team')

  await resize(page, 375, 667)
  await button(page).focus()
  await page.keyboard.press('Enter')
  const item = (name: string) => menu(page).getByRole('menuitem', { name })
  await expect(item('Organization')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(menu(page)).toHaveCount(0)
  await expect(button(page)).toBeFocused()

  await page.keyboard.press('Enter')
  await expect(item('Organization')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(item('Team')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(item('Careers page')).toBeFocused()
  await page.keyboard.press('End')
  await expect(item('Audit log')).toBeFocused()
  await expect(item('Audit log')).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL('/settings/audit')
  await expect(button(page)).toHaveText('Audit log')
})

test('the right menu is there before any script runs', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'First Paint')
  const context = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
    storageState: await page.context().storageState(),
  })
  const plain = await context.newPage()
  for (const [width, names] of [
    [1280, without('Billing')],
    [768, ['Team']],
  ] as const) {
    await resize(plain, width)
    await plain.goto('/settings/team')
    await expect(nav(plain)).toBeVisible()
    expect(await shown(plain)).toEqual(names)
  }
  await context.close()
})
