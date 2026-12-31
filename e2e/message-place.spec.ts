import type { Locator, Page } from '@playwright/test'
import {
  createBoard,
  createDraft,
  expect,
  queryDatabase,
  signUpWithCompany,
  test,
  withoutSample,
} from './fixtures.ts'

const phone = { width: 375, height: 667 }
const wide = { width: 1280, height: 900 }

const message = (page: Page) => page.locator('[data-sonner-toast]')
const button = (at: Page | Locator, name: string | RegExp) =>
  at.getByRole('button', { name })
const close = (page: Page) => button(message(page), 'Close message')
const accountMenu = (page: Page) => button(page, /account menu$/)
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' })
const saveBar = (page: Page) => page.locator('[data-save-bar]')
const scrollY = (page: Page) => page.evaluate(() => window.scrollY)
const toEnd = (page: Page) =>
  page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))

/** Tries to sign out. That fails, with a message that stays, once the function
 * it returns runs. */
async function failLater(page: Page) {
  const held = Promise.withResolvers<void>()
  await page.route('**/api/auth/sign-out', async (route) => {
    await held.promise
    await route.abort()
  })
  await accountMenu(page).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(page.getByRole('menu')).toHaveCount(0)
  return async () => {
    held.resolve()
    await expect(close(page)).toBeVisible()
  }
}

/** The message follows a page that scrolls with the next picture. */
const nextPicture = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  )

async function closeMessage(page: Page) {
  await close(page).click()
  await expect(message(page)).toHaveCount(0)
}

const boxOf = async (locator: Locator) => {
  const { x, y, width, height } = (await locator.boundingBox())!
  return { left: x, right: x + width, top: y, bottom: y + height }
}

/** It is in the window, and a click on its middle reaches it. */
async function expectFree(locator: Locator) {
  await expect(locator).toBeInViewport({ ratio: 1 })
  await locator.click({ trial: true })
}

/** Not at once: a message follows the page with the next picture. */
const expectAbove = (upper: Locator, lower: Locator) =>
  expect
    .poll(async () => (await boxOf(lower)).top - (await boxOf(upper)).bottom)
    .toBeGreaterThanOrEqual(0)

/** A long page of a company with one job. */
async function openDetails(page: Page, company: string) {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signUpWithCompany(page, 'Christopher Montgomery', company)
  await createDraft(page, 'Archivist', 'Files')
  await page.reload({ waitUntil: 'networkidle' })
}

/** Everyone is on the team of every job. */
const addTeam = (company: string, names: string[]) =>
  queryDatabase(
    'open',
    `with people as (
       insert into "user" (name, email)
       select name, gen_random_uuid() || '@example.com'
       from unnest(string_to_array($2, ',')) as name
       returning id
     ), members as (
       insert into member (organization_id, user_id, role)
       select organization.id, people.id, 'member'
       from people, organization where organization.name = $1
       returning organization_id, user_id
     )
     insert into job_member (organization_id, job_id, user_id, role)
     select organization_id, job.id, user_id, 'can_review'
     from members join job using (organization_id)`,
    [company, names.join(',')],
  )

test('a message covers neither the menu nor the title at the top of a page', async ({
  page,
}) => {
  await openDetails(page, 'Free Tops')
  const job = page.url()
  await page.goto('/create-organization')
  await expect(button(page, 'Continue')).toBeEnabled()
  await page.getByLabel('Company name').fill('Free Tops Too')
  await expect(page.getByText(/is available\./)).toBeVisible()
  await withoutSample(page, 'Free Tops Too')
  await button(page, 'Continue').click()
  const switcher = button(page, /Switch organization$/)
  await expect(switcher).toContainText('Free Tops Too')
  await switcher.click()
  await page.getByRole('menuitem', { name: 'Free Tops', exact: true }).click()
  await expect(switcher).toHaveText('Free Tops')
  await page.goto(job, { waitUntil: 'networkidle' })

  await page.setViewportSize(phone)
  await (
    await failLater(page)
  )()
  await expect(message(page)).toBeInViewport({ ratio: 1 })
  const onPhone = await boxOf(message(page))
  expect(onPhone.left).toBe(16)
  expect(onPhone.right).toBe(375 - 16)
  await expectFree(page.getByRole('link', { name: 'HirePug', exact: true }))
  await expectFree(accountMenu(page))
  await expectFree(switcher)
  for (const entry of await nav(page).locator('a, button').all()) {
    // The row scrolls sideways.
    await entry.evaluate((link) => {
      const row = link.closest('nav')!
      row.scrollLeft += link.getBoundingClientRect().left - 40
    })
    await expectFree(entry)
  }
  await switcher.click()
  await expect(page.getByRole('menuitem')).toHaveCount(2)
  await page.keyboard.press('Escape')

  for (const width of [768, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    const box = await boxOf(message(page))
    const main = await boxOf(page.getByRole('main'))
    expect(box.left).toBeGreaterThanOrEqual(main.left)
    expect(box.right).toBeLessThanOrEqual(main.right)
    const middle = (main.left + main.right) / 2
    expect(Math.abs((box.left + box.right) / 2 - middle)).toBeLessThan(1)
    await expectFree(page.getByRole('heading', { name: 'Archivist' }))
    await expectFree(button(page, 'More'))
    await expectFree(button(page, 'Publish'))
    // The account menu at the bottom left opens in full, to try again.
    await accountMenu(page).click()
    const again = page.getByRole('menuitem', { name: 'Sign out' })
    await expectFree(page.getByRole('menuitem', { name: 'My profile' }))
    await expectFree(again)
    await page.keyboard.press('Escape')
  }
})

for (const size of [phone, wide]) {
  test(`a message is above the bar with "Save changes", and nothing moves for it, at ${size.width}px`, async ({
    page,
  }) => {
    test.slow()
    await openDetails(page, `Still Bars ${size.width}`)
    await page.setViewportSize(size)
    // Signing out asks about what is not saved.
    page.on('dialog', (question) => question.accept())
    const title = page.getByLabel('Job title')
    const last = page.getByLabel('Time zone')
    for (const discard of [false, true]) {
      if (discard) await title.fill('Head archivist')
      await expect(button(page, 'Discard')).toHaveCount(discard ? 1 : 0)
      for (const place of ['top', 'middle', 'end']) {
        const say = await failLater(page)
        // On a phone, the form with the bar starts below the header.
        if (place === 'top') await page.evaluate(() => window.scrollTo(0, 150))
        if (place === 'middle')
          await page.evaluate(() => window.scrollTo(0, 500))
        if (place === 'end') await toEnd(page)
        const places = async () =>
          [
            await scrollY(page),
            await boxOf(saveBar(page)),
            await boxOf(title),
            await boxOf(last),
          ] as const
        const before = await places()
        await say()
        expect(await places()).toEqual(before)
        // "Changes saved" of the time before can be behind it.
        await expectAbove(message(page).first(), saveBar(page))
        if (discard) await expectFree(button(page, 'Discard'))
        if (discard) {
          await button(page, 'Save changes').click()
          // The page can load again, and nothing is left to save.
          await expect(button(page, 'Discard')).toHaveCount(0)
          await title.fill(`Head archivist ${place}`)
          await expect(button(page, 'Discard')).toBeVisible()
        }

        if (place === 'end') {
          // What is before the bar scrolls on, and the bar stays.
          await toEnd(page)
          expect((await boxOf(saveBar(page))).top).toBeCloseTo(before[1].top, 0)
          const front = message(page).first()
          await expectAbove(front, saveBar(page))
          await expectAbove(last, front)
        }
        await expect(message(page).first()).toBeVisible()
        await close(page).click()
        await expect(close(page)).toHaveCount(0)
        if (place === 'end') {
          await expect.poll(async () => (await places())[0]).toBe(before[0])
          expect(await boxOf(saveBar(page))).toEqual(before[1])
        }
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBe(size.width)
      }
    }
  })

  test(`the end of a long page scrolls to above a message, and Tab never leaves the focus behind it, at ${size.width}px`, async ({
    page,
  }) => {
    await openDetails(page, `Long Pages ${size.width}`)
    await page.setViewportSize(size)
    const job = page.url()
    for (const path of [
      '/settings/careers',
      '/settings/templates',
      '/settings/privacy',
      job,
    ]) {
      await page.goto(path, { waitUntil: 'networkidle' })
      await (
        await failLater(page)
      )()
      await toEnd(page)
      const controls = page.locator(
        'main :is(a, button, input, select, textarea, summary):visible',
      )
      if (path !== job) await expectAbove(controls.last(), message(page))

      await page.evaluate(() => window.scrollTo(0, 0))
      // A menu gives the focus back where it is, also behind the message.
      await accountMenu(page).click()
      await page.keyboard.press('Escape')
      await expect(accountMenu(page)).toBeFocused()
      expect(await scrollY(page)).toBe(0)

      for (const key of ['Tab', 'Shift+Tab']) {
        let steps = 0
        for (; steps < 120; steps++) {
          await page.keyboard.press(key)
          // Or the next press hides that the message came over the focus.
          await nextPicture(page)
          const at = await page.evaluate(() => {
            const focused = document.activeElement
            if (!focused?.closest('main')) return
            const toast = document
              .querySelector('[data-sonner-toast]')!
              .getBoundingClientRect()
            const box = focused.getBoundingClientRect()
            return {
              what: focused.outerHTML.slice(0, 200),
              behind:
                box.bottom > toast.top &&
                box.top < toast.bottom &&
                box.right > toast.left &&
                box.left < toast.right &&
                // The editor of the description can be higher than the window.
                box.height < 200,
              seen: box.top < window.innerHeight && box.bottom > 0,
            }
          })
          if (at) {
            expect(at, `${path} ${key}`).toMatchObject({
              behind: false,
              seen: true,
            })
          } else if (steps > 25) break
        }
        expect(steps).toBeLessThan(120)
        if (key === 'Tab') await controls.last().focus()
      }
      await closeMessage(page)
    }
  })
}

test('a menu behind a message gives the focus back without scrolling', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signUpWithCompany(page, 'Olga Owner', 'Quiet Menus')
  await createBoard(page, 'Cook', {
    Applied: Array.from({ length: 12 }, (_, n) => `Person ${n + 1}`),
  })
  await page.setViewportSize(phone)
  await page.reload({ waitUntil: 'networkidle' })
  const say = await failLater(page)
  const menu = button(page, 'Move Person 6')
  await say()
  // Its button is partly behind the message.
  await menu.evaluate((element) => {
    const toast = document.querySelector('[data-sonner-toast]')!
    window.scrollBy(
      0,
      element.getBoundingClientRect().bottom -
        toast.getBoundingClientRect().top -
        20,
    )
  })
  const before = await scrollY(page)
  await menu.click({ position: { x: 10, y: 5 } })
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toBeFocused()
  expect(await scrollY(page)).toBe(before)
})

test('a message is above the note with "Undo"', async ({ page }) => {
  test.slow()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signUpWithCompany(page, 'Olga Owner', 'Two Notes')
  const board = await createBoard(page, 'Cook', {
    Applied: Array.from({ length: 12 }, (_, n) => `Person ${n + 1}`),
  })
  const note = page.locator('[data-table-note]')
  const undo = button(note, 'Undo')
  const moveDown = async (list: string) => {
    await page.goto(list, { waitUntil: 'networkidle' })
    await button(page, /^Move .* down$/)
      .and(page.locator(':enabled'))
      .first()
      .click()
  }
  const people = async (path: string) => {
    await page.goto(path, { waitUntil: 'networkidle' })
    await button(page, /^Move Person 3 |, stage of Person 3/).click()
    await page.getByRole('menuitem', { name: /Interview/ }).click()
  }
  for (const size of [phone, wide]) {
    await page.setViewportSize(size)
    for (const change of [
      () => people(board),
      () => people(`${board}?view=table`),
      () => people('/dashboard/candidates'),
      () => moveDown('/settings/rejection-reasons'),
      () => moveDown('/settings/stages'),
      () => moveDown(board.replace('applicants', 'stages')),
    ]) {
      await change()
      await expect(undo).toBeEnabled()
      const say = await failLater(page)
      await toEnd(page)
      const atEnd = await boxOf(note)
      // To where the list is, also on a phone.
      await page.evaluate(() => window.scrollTo(0, 300))
      const before = await boxOf(note)
      await say()
      expect(await boxOf(note)).toEqual(before)
      // Below a short list, the note does not float.
      const floats = before.bottom > size.height - 60
      if (size === phone) expect(floats).toBe(true)
      if (floats) await expectAbove(message(page), note)
      await expectFree(undo)
      // At every place of the page, up to its end.
      for (let step = 0; step < 12; step++) {
        const apart = await page.evaluate(() => {
          const toast = document
            .querySelector('[data-sonner-toast]')!
            .getBoundingClientRect()
          const { top, bottom } = document
            .querySelector('[data-table-note]')!
            .getBoundingClientRect()
          return bottom <= toast.top || top >= toast.bottom
        })
        expect(apart).toBe(true)
        await page.mouse.wheel(0, 150)
        await nextPicture(page)
      }
      await toEnd(page)
      // A list in the settings has questions below it.
      if (await page.locator('main details').count())
        await page.evaluate(() => window.scrollTo(0, 0))
      else expect((await boxOf(note)).top).toBeCloseTo(atEnd.top, 0)
      // The message comes down when the note goes.
      await undo.click()
      await expect(undo).toHaveCount(0)
      await expect
        .poll(async () => (await boxOf(message(page).last())).bottom)
        .toBeGreaterThan(size.height - 20)
      await closeMessage(page)
    }
  }
})

test('a note that comes after a message is in sight in a lower window', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signUpWithCompany(page, 'Olga Owner', 'Later Notes')
  await createBoard(page, 'Cook', {
    Applied: Array.from({ length: 12 }, (_, n) => `Person ${n + 1}`),
  })
  await page.setViewportSize(phone)
  await page.reload({ waitUntil: 'networkidle' })
  const undo = button(page, 'Undo')
  const move = async () => {
    await button(page, 'Move Person 3').click()
    await page.getByRole('menuitem', { name: /Interview/ }).click()
    await expect(undo).toBeEnabled()
  }
  await move()
  await (
    await failLater(page)
  )()
  await undo.click()
  await expect(undo).toHaveCount(0)
  await closeMessage(page)
  await page.setViewportSize({ width: 375, height: 450 })
  await move()
  await expectFree(undo)
})

test('a dialog ends above a message, and its top stays where it is', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Short Dialogs')
  await createDraft(page, 'Cook', 'Food')
  await addTeam(
    'Short Dialogs',
    Array.from({ length: 14 }, (_, n) => `Person ${n + 10}`),
  )
  await page.setViewportSize(phone)
  await page.reload({ waitUntil: 'networkidle' })
  const dialog = page.getByRole('dialog')
  const zoomedIn = () =>
    dialog.evaluate((box) =>
      Promise.all(box.getAnimations().map(({ finished }) => finished)),
    )
  const openTeam = async () => {
    await button(page, /^Hiring team of /).click()
    await expect(dialog.getByText('Person 23')).toBeAttached()
  }
  const expectEndsAbove = () =>
    expect
      .poll(async () => {
        const { bottom } = await boxOf(dialog)
        const { top } = await boxOf(message(page).first())
        return top - bottom
      })
      .toBeGreaterThan(0)

  // Opened first, with a message that goes away by itself.
  await openTeam()
  await zoomedIn()
  const full = await boxOf(dialog)
  const role = dialog.getByRole('combobox', { name: 'Role of Person 12' })
  await role.scrollIntoViewIfNeeded()
  await role.click()
  await page.getByRole('option', { name: 'Full access' }).click()
  const row = await boxOf(role)
  await expect(message(page)).toBeVisible()
  await expectEndsAbove()
  expect((await boxOf(dialog)).top).toBeCloseTo(full.top, 0)
  expect((await boxOf(role)).top).toBeCloseTo(row.top, 0)
  await expect(message(page)).toHaveCount(0, { timeout: 10_000 })
  expect(await boxOf(dialog)).toEqual(full)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  // Opened while a message stays.
  for (const open of [
    openTeam,
    async () => {
      await button(page, /^Search/).click()
      await dialog.getByRole('combobox').fill('Cook')
      await expect(dialog.getByRole('option').first()).toBeVisible()
    },
  ]) {
    await open()
    await zoomedIn()
    const alone = await boxOf(dialog)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await (
      await failLater(page)
    )()
    await open()
    await expectEndsAbove()
    await zoomedIn()
    await expectEndsAbove()
    expect((await boxOf(dialog)).top).toBeCloseTo(alone.top, 0)
    const lastControl = dialog.locator('button, [role=option]').last()
    const lastRow = dialog.locator('li button, [role=option]').last()
    for (const control of [lastRow, lastControl]) {
      await control.scrollIntoViewIfNeeded()
      await expectFree(control)
    }
    await closeMessage(page)
    await expect(dialog).toBeVisible()
    await expect.poll(() => boxOf(dialog)).toEqual(alone)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  }
})

test('a short question stays in its place beside a message', async ({
  page,
}) => {
  await openDetails(page, 'Same Questions')
  await page.setViewportSize(phone)
  const question = page.getByRole('alertdialog')
  const ask = async () => {
    await button(page, 'More').click()
    await page.getByRole('menuitem', { name: 'Archive job' }).click()
    await expect(question).toBeVisible()
  }
  await ask()
  const alone = await boxOf(question)
  await button(question, 'Cancel').click()
  await expect(question).toHaveCount(0)
  await (
    await failLater(page)
  )()
  await ask()
  expect(await boxOf(question)).toEqual(alone)
  await expectAbove(question, message(page))
  for (const choice of await question.getByRole('button').all())
    await expectFree(choice)
  await closeMessage(page)
  await expect(question).toBeVisible()
})

test('"Discard" leaves the page and the focus where they are', async ({
  page,
}) => {
  test.slow()
  await openDetails(page, 'Still Discards')
  await page
    .getByRole('textbox', { name: 'Description' })
    .fill(Array.from({ length: 30 }, (_, n) => `Line ${n + 1}`).join('\n'))
  await button(page, 'Save changes').click()
  await expect(page.getByText(/^Saved/)).toBeVisible()
  const job = page.url()
  const title = page.getByLabel('Job title')
  const discard = button(page, 'Discard')
  // Where the button was.
  const place = saveBar(page).locator('> div')
  const press = {
    click: () => discard.click(),
    enter: () => discard.press('Enter'),
  }
  for (const size of [{ width: 1280, height: 800 }, phone]) {
    await page.setViewportSize(size)
    for (const stays of [false, true]) {
      for (const how of ['click', 'enter'] as const) {
        await page.goto(job, { waitUntil: 'networkidle' })
        if (stays) await (await failLater(page))()
        await title.fill('Head archivist')
        await expect(discard).toBeVisible()
        await toEnd(page)
        await nextPicture(page)
        const before = await scrollY(page)
        expect(before).toBeGreaterThan(300)
        await press[how]()
        await expect(title).toHaveValue('Archivist')
        await expect(place).toBeFocused()
        await expect(place).toHaveCSS(
          'outline-style',
          how === 'enter' ? 'solid' : 'none',
        )
        // The editor starts a moment later.
        await page.waitForTimeout(500)
        expect(await scrollY(page)).toBe(before)
        await page.keyboard.press('Shift+Tab')
        await expect(page.getByLabel('Time zone')).toBeFocused()
      }
    }
  }

  // A new change can be saved, and leaving asks nothing.
  let asked = 0
  page.on('dialog', (question) => {
    asked++
    void question.accept()
  })
  await title.fill('Head archivist')
  await button(page, 'Save changes').click()
  await expect(page.getByText(/^Saved/)).toBeVisible()
  await title.fill('Archivist')
  await discard.press('Enter')
  await expect(title).toHaveValue('Head archivist')
  await page.goto('/dashboard/jobs/new', { waitUntil: 'networkidle' })
  await title.fill('Cook')
  await discard.press('Enter')
  await expect(title).toHaveValue('')
  await expect(place).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(page.getByLabel('Time zone')).toBeFocused()
  await page.getByRole('link', { name: 'All jobs' }).click()
  await expect(page).toHaveURL('/dashboard/jobs')
  expect(asked).toBe(0)
})

test('Tab into the description shows all of it above a message, if it fits', async ({
  page,
}) => {
  await openDetails(page, 'Whole Editors')
  const text = page.getByRole('textbox', { name: 'Description' })
  await text.fill(
    Array.from({ length: 13 }, (_, n) => `Line ${n + 1}`).join('\n'),
  )
  await button(page, 'Save changes').click()
  await expect(page.getByText(/^Saved/)).toBeVisible()
  const ways = {
    Tab: button(page, 'Link').and(page.locator('[title]')),
    'Shift+Tab': page.getByLabel('From', { exact: true }),
  }
  for (const size of [
    { width: 1280, height: 800 },
    { width: 1374, height: 857 },
    { width: 1440, height: 900 },
    phone,
  ]) {
    await page.setViewportSize(size)
    for (const [key, from] of Object.entries(ways)) {
      await page.reload({ waitUntil: 'networkidle' })
      await (
        await failLater(page)
      )()
      if (key === 'Shift+Tab') await toEnd(page)
      await from.focus()
      await expect(async () => {
        await page.keyboard.press(key)
        await expect(text).toBeFocused({ timeout: 100 })
      }).toPass()
      await nextPicture(page)
      const box = await boxOf(text)
      const { top } = await boxOf(message(page))
      expect(box.top).toBeGreaterThanOrEqual(0)
      if (size === phone) expect(box.top).toBeLessThan(top - 40)
      // With its outline.
      else expect(box.bottom + 6).toBeLessThanOrEqual(top)
      const before = await scrollY(page)
      await page.keyboard.type('a')
      await nextPicture(page)
      expect(await scrollY(page)).toBe(before)
      page.once('dialog', (question) => question.accept())
    }
  }
})

test('a change with the keyboard keeps its focus above a message', async ({
  page,
}) => {
  test.setTimeout(240_000)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signUpWithCompany(page, 'Olga Owner', 'Clear Moves')
  const board = await createBoard(page, 'Cook', {
    Applied: Array.from({ length: 12 }, (_, n) => `Person ${n + 1}`),
    Interview: Array.from({ length: 9 }, (_, n) => `Guest ${n + 1}`),
  })
  const menu = page.locator('main button[id^=stage-]')
  const undo = button(page, 'Undo')
  const focused = page.locator('main :focus')
  let refuse = false
  await page.route('**/_serverFn/**', (route) =>
    refuse && route.request().method() === 'POST'
      ? route.abort()
      : route.continue(),
  )
  /** Has a menu partly behind the message, or just above it. */
  const open = async (path: string, below: number) => {
    refuse = false
    await page.goto(path, { waitUntil: 'networkidle' })
    await (
      await failLater(page)
    )()
    const it = menu.nth(6)
    await it.evaluate((element, more) => {
      const box = element.closest('main li') ?? element
      const toast = document.querySelector('[data-sonner-toast]')!
      const { top } = toast.getBoundingClientRect()
      window.scrollBy(0, box.getBoundingClientRect().bottom - top - more)
    }, below)
    await nextPicture(page)
    await it.evaluate((element) => element.focus({ preventScroll: true }))
    return it
  }
  // Someone can be there already.
  const otherStage = page
    .getByRole('menuitem')
    .filter({ hasNot: page.getByLabel('Current') })
    .first()
  const choose = async () => {
    await page.keyboard.press('Enter')
    await otherStage.focus()
    await page.keyboard.press('Enter')
  }
  const expectClear = () =>
    expect(async () => {
      await expect(focused).toHaveCount(1)
      const box = await focused.evaluate((element) => {
        const shown = element.closest('main li') ?? element
        const { top, bottom } = shown.getBoundingClientRect()
        return { top, bottom, undo: element.textContent === 'Undo' }
      })
      const tops = await message(page).evaluateAll((all) =>
        all.map((one) => one.getBoundingClientRect().top),
      )
      const top = Math.min(...tops)
      // The message is above the note with "Undo".
      if (box.undo && box.bottom > top)
        return expectAbove(message(page).first(), undo)
      expect(box.top).toBeGreaterThanOrEqual(0)
      expect(box.bottom + 5).toBeLessThanOrEqual(top)
    }).toPass({ timeout: 5000 })

  for (const size of [phone, { width: 1280, height: 800 }]) {
    await page.setViewportSize(size)
    for (const path of [
      board,
      `${board}?view=table`,
      '/dashboard/candidates',
    ]) {
      await test.step(`${path} at ${size.width}px`, async () => {
        for (const below of [-4, 20]) {
          await open(path, below)
          await choose()
          await expect(undo).toBeEnabled()
          await expectClear()
          await undo.evaluate((element) => {
            element.focus({ preventScroll: true })
          })
          await page.keyboard.press('Enter')
          await expect(undo).toHaveCount(0)
          await expectClear()

          await open(path, below)
          refuse = true
          await choose()
          await expect(message(page)).toHaveCount(2)
          await expectClear()

          // Without a change, nothing scrolls.
          const it = await open(path, below)
          const before = await scrollY(page)
          await page.keyboard.press('Enter')
          await expect(page.getByRole('menu')).toBeVisible()
          await page.keyboard.press('Escape')
          await expect(it).toBeFocused()
          expect(await scrollY(page)).toBe(before)
          if (path !== board) {
            await page.keyboard.press('Enter')
            await page.getByLabel('Current').locator('..').focus()
            await page.keyboard.press('Enter')
            await expect(it).toBeFocused()
            expect(await scrollY(page)).toBe(before)
          }
          // Nor with the mouse.
          await it.click({ position: { x: 10, y: 5 } })
          await otherStage.click()
          await expect(undo).toBeEnabled()
          expect(await scrollY(page)).toBe(before)
        }
      })
    }
  }
})
