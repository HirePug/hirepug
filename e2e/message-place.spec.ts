import type { Locator, Page } from '@playwright/test'
import {
  keepFor,
  addCandidate,
  composer,
  createBoard,
  createDraft,
  expect,
  openTab,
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
        let atEnd = before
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
          atEnd = await places()
        }
        await expect(message(page).first()).toBeVisible()
        await close(page).click()
        await expect(close(page)).toHaveCount(0)
        if (place === 'end') {
          // The room for the message stays, until the page scrolls up.
          await nextPicture(page)
          expect(await places()).toEqual(atEnd)
          await page.evaluate(() => window.scrollTo(0, 0))
          await nextPicture(page)
          await toEnd(page)
          await expect.poll(places).toEqual(before)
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
  // Who it is differs, because they were added at the same time. Only the last
  // ones can always scroll to above a message.
  const role = dialog.getByRole('combobox', { name: /^Role of / }).last()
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

test('coming back from another window leaves the page where it was', async ({
  page,
}) => {
  await openDetails(page, 'Other Windows')
  await (
    await failLater(page)
  )()
  const text = page.getByRole('textbox', { name: 'Description' })
  await button(page, 'Link').and(page.locator('[title]')).focus()
  await expect(async () => {
    await page.keyboard.press('Tab')
    await expect(text).toBeFocused({ timeout: 100 })
  }).toPass()
  await page.mouse.move(600, 300)
  await page.mouse.wheel(0, -2000)
  await expect.poll(() => scrollY(page)).toBe(0)
  await nextPicture(page)
  await expect(text).not.toBeInViewport({ ratio: 1 })
  // What a browser sends then. Playwright makes each page believe that its
  // window always has the focus.
  await text.evaluate((element) => {
    element.dispatchEvent(new FocusEvent('blur'))
    element.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    window.dispatchEvent(new FocusEvent('blur'))
    window.dispatchEvent(new FocusEvent('focus'))
    element.dispatchEvent(new FocusEvent('focus'))
    element.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
  })
  await nextPicture(page)
  expect(await scrollY(page)).toBe(0)
})

/** What moves someone, on the board and in a table. */
const stageMenu = (page: Page) => page.locator('main button[id^=stage-]')
const undoButton = (page: Page) => button(page, 'Undo')
/** In an open menu. Someone can be in the first one already. */
const otherStage = (page: Page) =>
  page
    .getByRole('menuitem')
    .filter({ hasNot: page.getByLabel('Current') })
    .first()

/** Moves who has the focus to another stage, with the keyboard. */
async function choose(page: Page) {
  await page.keyboard.press('Enter')
  await otherStage(page).focus()
  await page.keyboard.press('Enter')
}

/** What has the focus, on the board its whole card, is above the messages. */
const expectClear = (page: Page) =>
  expect(async () => {
    const focused = page.locator('main :focus')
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
      return expectAbove(message(page).first(), undoButton(page))
    expect(box.top).toBeGreaterThanOrEqual(0)
    expect(box.bottom + 5).toBeLessThanOrEqual(top)
  }).toPass({ timeout: 5000 })

/** Scrolls until it ends this far below the top of the message. */
const toMessage = (locator: Locator, below: number) =>
  locator.evaluate((element, more) => {
    const box = element.closest('main li') ?? element
    const toast = document.querySelector('[data-sonner-toast]')!
    const { top } = toast.getBoundingClientRect()
    window.scrollBy(0, box.getBoundingClientRect().bottom - top - more)
  }, below)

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
  const undo = undoButton(page)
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
    const it = stageMenu(page).nth(6)
    await toMessage(it, below)
    await nextPicture(page)
    await it.evaluate((element) => element.focus({ preventScroll: true }))
    return it
  }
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
          await choose(page)
          await expect(undo).toBeEnabled()
          await expectClear(page)
          await undo.evaluate((element) => {
            element.focus({ preventScroll: true })
          })
          await page.keyboard.press('Enter')
          await expect(undo).toHaveCount(0)
          await expectClear(page)

          await open(path, below)
          refuse = true
          await choose(page)
          await expect(message(page)).toHaveCount(2)
          await expectClear(page)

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
          await otherStage(page).click()
          await expect(undo).toBeEnabled()
          expect(await scrollY(page)).toBe(before)
        }
      })
    }
  }
})

test('the last "Show more" beside a message gives the focus to a name above it', async ({
  page,
}) => {
  test.slow()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signUpWithCompany(page, 'Olga Owner', 'Last Cards')
  const board = await createBoard(page, 'Cook', {
    Applied: Array.from({ length: 55 }, (_, n) => `Person ${n + 1}`),
  })
  const more = button(page, /^Show (\d+ )?more$/)
  for (const size of [phone, { width: 1280, height: 800 }]) {
    await page.setViewportSize(size)
    for (const [path, count] of [
      [board, 50],
      ['/dashboard/candidates?shown=40', 40],
    ] as const) {
      await page.goto(path, { waitUntil: 'networkidle' })
      await (
        await failLater(page)
      )()
      await expect(stageMenu(page)).toHaveCount(count)
      await toMessage(more, -4)
      await nextPicture(page)
      await more.evaluate((element: HTMLElement) =>
        element.focus({ preventScroll: true }),
      )
      await page.keyboard.press('Enter')
      await expect(stageMenu(page)).toHaveCount(55)
      await expect(more).toHaveCount(0)
      await expect(page.locator('main :focus')).toHaveText(/^Person \d+$/)
      await expectClear(page)
    }
  }
})

test('an "Undo" that is refused keeps the focus above its message', async ({
  page,
}) => {
  test.slow()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signUpWithCompany(page, 'Olga Owner', 'Refused Undos')
  const board = await createBoard(page, 'Cook', {
    Applied: Array.from({ length: 12 }, (_, n) => `Person ${n + 1}`),
    Interview: Array.from({ length: 9 }, (_, n) => `Guest ${n + 1}`),
  })
  const undo = undoButton(page)
  for (const size of [phone, { width: 1280, height: 800 }]) {
    await page.setViewportSize(size)
    for (const path of [
      board,
      `${board}?view=table`,
      '/dashboard/candidates',
    ]) {
      // A lost connection, which Undo can try again, and a faster teammate.
      for (const isFinal of [false, true]) {
        await test.step(`${path} at ${size.width}px, ${isFinal}`, async () => {
          await page.goto(path, { waitUntil: 'networkidle' })
          await (
            await failLater(page)
          )()
          const it = stageMenu(page).nth(6)
          const id = (await it.getAttribute('id'))!.replace('stage-', '')
          const [from] = await queryDatabase<{ stage_id: string }>(
            'open',
            'select stage_id from application where id = $1',
            [id],
          )
          await toMessage(it, 20)
          await nextPicture(page)
          await it.evaluate((element) => element.focus({ preventScroll: true }))
          await choose(page)
          await expect(undo).toBeEnabled()
          // Back where it was already.
          if (isFinal)
            await queryDatabase(
              'open',
              'update application set stage_id = $2 where id = $1',
              [id, from!.stage_id],
            )
          else
            await page.route('**/_serverFn/**', (route) =>
              route.request().method() === 'POST'
                ? route.abort()
                : route.fallback(),
            )
          await undo.evaluate((element) =>
            element.focus({ preventScroll: true }),
          )
          await page.keyboard.press('Enter')
          await expect(message(page)).toHaveCount(2)
          await expect(undo).toHaveCount(isFinal ? 0 : 1)
          await expectClear(page)
          await page.unroute('**/_serverFn/**')
        })
      }
    }
  }
})

const reload = 'Nothing was downloaded. Reload this page and try again.'

/** Refuses each export with this answer. */
async function refuseExports(page: Page, body = '') {
  await page.unroute('**/api/export/**')
  await page.route('**/api/export/**', (route) =>
    route.fulfill({ status: 403, body }),
  )
}

/** Scrolls until it ends this far above the end of the window. */
const toBottom = (locator: Locator, below: number) =>
  locator.evaluate((element, room) => {
    const { bottom } = element.getBoundingClientRect()
    window.scrollBy(0, bottom + room - window.innerHeight)
  }, below)

test('a message does not cover the link that was pressed', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Clear Links')
  await createBoard(page, 'Cook', {
    Applied: Array.from({ length: 30 }, (_, n) => `Person ${n + 1}`),
  })
  const [person] = await queryDatabase<{ id: string }>(
    'open',
    `select candidate.id from candidate
     join organization on organization.id = organization_id
     where name = $1 and full_name = 'Person 1'`,
    ['Clear Links'],
  )
  await refuseExports(page)
  const data = page.getByRole('link', { name: 'Download data' })
  const all = page.getByRole('link', { name: 'Export them as CSV' })
  for (const [path, size, link] of [
    [`/dashboard/candidates/${person!.id}`, { width: 1234, height: 500 }, data],
    [`/dashboard/candidates/${person!.id}`, phone, data],
    ['/settings/organization', phone, all],
  ] as const) {
    await page.setViewportSize(size)
    await page.goto(path, { waitUntil: 'networkidle' })
    if (link === all) await button(page, 'Delete organization').click()
    await toBottom(link, 20)
    const start = await boxOf(link)
    expect(start.bottom).toBeGreaterThan(size.height - 100)
    await link.click()
    await expect(message(page)).toHaveText([reload])
    await expectAbove(link, message(page))
    await expectFree(link)
    // Again, without closing or scrolling.
    const before = await boxOf(link)
    const asked = page.waitForRequest('**/api/export/**')
    // On a phone the link has two lines.
    await page.mouse.click(before.left + 20, before.bottom - 12)
    await asked
    await expect(message(page)).toHaveText([reload])
    expect(await boxOf(link)).toEqual(before)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(size.width)
  }

  // For an item of a menu, its button.
  await page.goto('/dashboard/candidates', { waitUntil: 'networkidle' })
  const menu = button(page, /^Export .*CSV$/)
  await toBottom(menu, 20)
  await menu.click()
  await page.getByRole('menuitem', { name: /^Candidates/ }).click()
  await expect(message(page)).toHaveText([reload])
  await expectAbove(menu, message(page))
  await expectFree(menu)
  // Not for someone who has scrolled on.
  await closeMessage(page)
  await menu.click()
  await page.getByRole('menuitem', { name: /^Candidates/ }).focus()
  const held = Promise.withResolvers<void>()
  await page.route('**/api/export/**', async (route) => {
    await held.promise
    await route.fallback()
  })
  const asked = page.waitForRequest('**/api/export/**')
  await page.keyboard.press('Enter')
  await asked
  await page.evaluate(() => window.scrollTo(0, 900))
  const before = await scrollY(page)
  expect(before).toBeGreaterThan(500)
  held.resolve()
  await expect(message(page)).toHaveText([reload])
  await nextPicture(page)
  expect(await scrollY(page)).toBe(before)
})

test('a mouse on two messages does not spread them over the button', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Calm Messages')
  await createBoard(page, 'Cook', {
    Applied: Array.from({ length: 30 }, (_, n) => `Person ${n + 1}`),
  })
  await refuseExports(page)
  const menu = button(page, /^Export .*CSV$/)
  const older = message(page).filter({ hasText: 'Check your connection' })
  const front = message(page).filter({ hasText: reload })
  for (const size of [wide, phone]) {
    await page.setViewportSize(size)
    await page.goto('/dashboard/candidates', { waitUntil: 'networkidle' })
    const fail = await failLater(page)
    await fail()
    await page.unroute('**/api/auth/sign-out')
    await toBottom(menu, 20)
    await menu.click()
    await page.getByRole('menuitem', { name: /^Candidates/ }).click()
    await expect(front).toHaveAttribute('data-front', 'true')
    await expect(front).not.toHaveAttribute('data-moving')
    await expect(older).not.toHaveAttribute('data-moving')
    await expectAbove(menu, older)
    const before = await boxOf(older)
    const place = await boxOf(menu)

    await front.hover()
    // It counts as pointed at, which is what spread them out.
    await expect(older).toHaveAttribute('data-expanded', 'true')
    await page.waitForTimeout(600)
    expect(await boxOf(older)).toEqual(before)
    expect(await boxOf(menu)).toEqual(place)
    // Also right above the messages.
    const { left, right } = await boxOf(front)
    const isReached = await menu.evaluate(
      (element, x) => {
        const {
          left: start,
          right: end,
          bottom,
        } = element.getBoundingClientRect()
        const at = Math.min(Math.max(x, start + 30), end - 30)
        return element.contains(document.elementFromPoint(at, bottom - 2))
      },
      (left + right) / 2,
    )
    expect(isReached).toBe(true)
    await expectFree(menu)

    await front.hover()
    await button(front, 'Close message').click()
    await expect(message(page)).toHaveCount(1)
    await expect(older).toHaveAttribute('data-front', 'true')
    await expect(older.getByText('Check your connection')).toBeVisible()
    await expect(button(older, 'Close message')).toBeVisible()
    await closeMessage(page)
  }
})

/** Nothing covers any part of it, and all of it is in the window. */
async function expectWhole(locator: Locator) {
  await expect(locator).toBeInViewport({ ratio: 1 })
  await expect
    .poll(() =>
      locator.evaluate((element) => {
        const { left, right, top, bottom } = element.getBoundingClientRect()
        const middle = (left + right) / 2
        return [top + 3, (top + bottom) / 2, bottom - 3].every((y) => {
          const found = document.elementFromPoint(middle, y)
          return found !== null && element.contains(found)
        })
      }),
    )
    .toBe(true)
}

const moving = (page: Page) => page.locator('[data-sonner-toast][data-moving]')

for (const size of [wide, phone])
  test(`the keyboard spreads two messages, so that its focus is never hidden, at ${size.width}px`, async ({
    page,
  }) => {
    test.slow()
    await signUpWithCompany(page, 'Olga Owner', `Spread ${size.width}`)
    await createBoard(page, 'Cook', {
      Applied: Array.from({ length: 30 }, (_, n) => `Person ${n + 1}`),
    })
    await refuseExports(page)
    const menu = button(page, /^Export .*CSV$/)
    const older = message(page).filter({ hasText: 'Check your connection' })
    const front = message(page).filter({ hasText: reload })
    const text = older.locator('[data-content]')
    /** Goes on with this key until it is there. */
    const pressUntil = async (key: string, locator: Locator) => {
      await expect(async () => {
        await page.keyboard.press(key)
        await expect(locator).toBeFocused({ timeout: 100 })
      }).toPass({ intervals: [0] })
    }
    const expectSpread = async () => {
      await expect(moving(page)).toHaveCount(0)
      await expectAbove(older, front)
      await expectWhole(older)
      await expectWhole(front)
      await expect(text).toHaveCSS('opacity', '1')
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(size.width)
    }
    await page.setViewportSize(size)
    for (const way of ['Alt+KeyT', 'Tab', 'Shift+Tab', 'mouse'] as const) {
      await page.goto('/dashboard/candidates', { waitUntil: 'networkidle' })
      const fail = await failLater(page)
      await fail()
      await page.unroute('**/api/auth/sign-out')
      await menu.click()
      await page.getByRole('menuitem', { name: /^Candidates/ }).click()
      await expect(front).toHaveAttribute('data-front', 'true')
      // It gets smaller for as long as its text fades out.
      await expect(text).toHaveCSS('opacity', '0')
      await expect(moving(page)).toHaveCount(0)
      const folded = await boxOf(older)
      const expectFolded = async () => {
        await expect.poll(() => boxOf(older)).toEqual(folded)
        await expect(text).toHaveCSS('opacity', '0')
      }

      if (way === 'Tab') {
        await page.locator('main').locator('a, button').last().focus()
        await pressUntil('Tab', older)
      } else if (way === 'Shift+Tab') {
        await page.locator('a, button').first().focus()
        await pressUntil('Shift+Tab', older)
      } else {
        if (way === 'mouse') {
          await front.click()
          await page.waitForTimeout(500)
          await expectFolded()
        }
        await page.keyboard.press('Alt+KeyT')
        await expectSpread()
        await pressUntil('Tab', older)
      }
      await expectSpread()
      // The focus is still there.
      await page.keyboard.press('Escape')
      await expect(older).toBeFocused()
      await page.waitForTimeout(500)
      await expectSpread()

      await menu.focus()
      await expectFolded()
      await page.keyboard.press('Alt+KeyT')
      await pressUntil('Tab', button(older, 'Close message'))
      await expectSpread()
      await expectWhole(button(older, 'Close message'))
      if (way === 'mouse') await button(older, 'Close message').click()
      else await page.keyboard.press('Enter')
      await expect(older).toHaveCount(0)
      await expect(front).toHaveCount(1)
      await expectWhole(front)
      await closeMessage(page)
    }
  })

test('the keyboard spreads the messages beside a question', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Asked Messages')
  await page.goto('/settings/organization', { waitUntil: 'networkidle' })
  await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await queryDatabase(
    'open',
    `update application
     set status = 'rejected', applied_at = now() - interval '1 year'
     from organization where organization.id = organization_id and name = $1`,
    ['Asked Messages'],
  )
  await refuseExports(page)
  const older = message(page).filter({ hasText: 'Check your connection' })
  const front = message(page).filter({ hasText: reload })
  for (const size of [wide, phone]) {
    await page.setViewportSize(size)
    await page.goto('/settings/privacy', { waitUntil: 'networkidle' })
    const fail = await failLater(page)
    await fail()
    await page.unroute('**/api/auth/sign-out')
    await page.getByLabel('Delete them automatically').check()
    await keepFor(page, '1')
    await expect(page.getByText(/1 candidate would be deleted/)).toBeVisible()
    await button(page, 'Save changes').click()
    const question = page.getByRole('alertdialog')
    await question.getByRole('link', { name: 'Export them as CSV' }).click()
    await expect(front).toHaveAttribute('data-front', 'true')
    // It gets smaller for as long as its text fades out.
    await expect(older.locator('[data-content]')).toHaveCSS('opacity', '0')
    await expect(moving(page)).toHaveCount(0)
    const folded = await boxOf(older)
    for (const key of ['Tab', 'Shift+Tab']) {
      await expect(async () => {
        await page.keyboard.press(key)
        await expect(button(front, 'Close message')).toBeFocused({
          timeout: 100,
        })
      }).toPass({ intervals: [0] })
      await expectAbove(older, front)
      await expectWhole(older)
      await expectWhole(front)
      await page.keyboard.press(key)
      await expect(question.locator(':focus')).toHaveCount(1)
      await expect.poll(() => boxOf(older)).toEqual(folded)
    }
    await page.goto('about:blank')
  }
})

test('the keyboard reaches no hidden message among four', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Four Messages')
  await createDraft(page, 'Baker', 'Bread')
  await addCandidate(page, 'Rosa Rye')
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.setViewportSize(phone)
  await page.clock.install()
  await page.reload({ waitUntil: 'networkidle' })
  await page.getByRole('link', { name: /see all applications/ }).click()
  const copy = button(page, 'Copy email address')
  await expect(copy).toBeVisible()
  // They do not go by themselves while this goes on.
  await page.clock.pauseAt(Date.now() + 60_000)
  for (let n = 1; n <= 4; n++) {
    await copy.press('Enter')
    await expect(async () => {
      await page.clock.runFor(20)
      await expect(message(page)).toHaveCount(n, { timeout: 200 })
    }).toPass({ intervals: [0] })
  }
  await page.keyboard.press('Alt+KeyT')
  const place = await scrollY(page)
  for (const one of await message(page).all()) {
    await page.keyboard.press('Tab')
    await expect(one).toBeFocused()
    await expectWhole(one)
  }
  expect(await scrollY(page)).toBe(place)
})

test('"Show more" at the end of a list stays above its message', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'More Room')
  await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await queryDatabase(
    'open',
    `insert into notification
       (organization_id, user_id, application_id, type, created_at)
     select o.id, member.user_id, application.id, 'application',
       now() - n * interval '1 minute'
     from organization o join member on member.organization_id = o.id
     join application on application.organization_id = o.id,
     generate_series(1, 200) n where o.name = $1`,
    ['More Room'],
  )
  await page.setViewportSize(phone)
  await page.goto('/dashboard/feed', { waitUntil: 'networkidle' })
  const more = button(page, 'Show more')
  await toEnd(page)
  let tries = 0
  await page.route('**/_serverFn/**', (route) => {
    if (!decodeURIComponent(route.request().url()).includes('"after"'))
      return route.fallback()
    tries++
    return route.abort()
  })
  await more.click()
  await expect(message(page)).toBeVisible()
  await expectAbove(more, message(page).first())
  await expectFree(more)
  expect(tries).toBe(1)
  const place = await boxOf(more)
  await more.click()
  await expect.poll(() => tries).toBe(2)
  // The messages fade out by themselves, and nothing moves for it.
  await expect(message(page)).toHaveCount(0, { timeout: 15_000 })
  await nextPicture(page)
  expect(await boxOf(more)).toEqual(place)
})

test('at the end of a page nothing moves when a message goes or gets shorter', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Still Ends')
  const roomy = page.locator('html[data-room-below]')
  for (const size of [phone, { width: 1280, height: 600 }]) {
    await page.setViewportSize(size)
    await page.goto('/settings/organization', { waitUntil: 'networkidle' })
    await button(page, 'Delete organization').click()
    const link = page.getByRole('link', { name: 'Export them as CSV' })
    await refuseExports(
      page,
      'Nothing was downloaded. Start this download from its page in HirePug.',
    )
    await link.click()
    await expect(message(page)).toContainText(['did not tell HirePug'])
    await toEnd(page)
    await nextPicture(page)
    const place = await boxOf(link)
    await refuseExports(page)
    await link.dispatchEvent('click')
    await expect(message(page)).toHaveText([reload])
    expect(await boxOf(link)).toEqual(place)
    await closeMessage(page)
    await nextPicture(page)
    expect(await boxOf(link)).toEqual(place)
    await expect(roomy).toHaveCount(1)
    // Without scrolling up to it first.
    await nav(page)
      .getByRole('link', { name: 'Candidates' })
      .dispatchEvent('click')
    await expect(
      page.getByRole('heading', { name: 'Candidates', exact: true }),
    ).toBeVisible()
    // At the top of the new page, before this scrolls down again.
    await expect(roomy).toHaveCount(0)
    await toEnd(page)
    await nextPicture(page)
    await expect(roomy).toHaveCount(0)
  }
})

test('with a question open, Tab reaches the close button of a message', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Keys Only')
  await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await queryDatabase(
    'open',
    `update application
     set status = 'rejected', applied_at = now() - interval '1 year'
     from organization where organization.id = organization_id and name = $1`,
    ['Keys Only'],
  )
  await page.goto('/settings/privacy', { waitUntil: 'networkidle' })
  await page.getByLabel('Delete them automatically').check()
  await keepFor(page, '1')
  await expect(page.getByText(/1 candidate would be deleted/)).toBeVisible()
  await button(page, 'Save changes').click()
  const question = page.getByRole('alertdialog')
  const link = question.getByRole('link', { name: 'Export them as CSV' })
  await refuseExports(page)
  for (const key of ['Tab', 'Shift+Tab']) {
    await link.focus()
    await page.keyboard.press('Enter')
    await expect(message(page)).toHaveText([reload])
    await expect(link).toBeFocused()
    // All the way round, and once more.
    const inside = await question.locator('a, button').count()
    for (let round = 0; round < 2; round++) {
      let steps = 0
      do {
        await page.keyboard.press(key)
        steps++
        await expect(page.locator(':focus')).toHaveCount(1)
      } while (
        !(await close(page).evaluate((it) => it === document.activeElement)) &&
        steps < 10
      )
      expect(steps).toBeLessThanOrEqual(inside + 1)
      if (round) expect(steps).toBe(inside + 1)
    }
    await expectFree(close(page))
    await page.keyboard.press('Enter')
    await expect(message(page)).toHaveCount(0)
    await expect(question).toBeVisible()
    await expect(question.locator(':focus')).toHaveCount(1)
  }
  // It still closes.
  await page.keyboard.press('Escape')
  await expect(question).toHaveCount(0)
  await expect(button(page, 'Save changes')).toBeFocused()
})

test('a press is not lost to a message that slides over the button', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Kept Presses')
  await createDraft(page, 'Baker', 'Bread')
  await addCandidate(page, 'Rosa Rye')
  await page.setViewportSize(phone)
  // Without the messages so far.
  await page.reload({ waitUntil: 'networkidle' })
  await openTab(page, 'Emails')
  // Signing out asks about the email that is not sent.
  page.on('dialog', (question) => question.accept())
  const mail = composer(page)
  const emails = page
    .getByRole('tabpanel', { name: 'Emails' })
    .getByRole('listitem')
  for (let n = 1; n <= 3; n++) {
    await mail.getByLabel('Subject').fill(`Email ${n}`)
    await mail.getByRole('textbox', { name: 'Message' }).fill('Hi')
    await mail.getByRole('button', { name: 'Schedule', exact: true }).click()
    const save = button(mail, 'Schedule email')
    const say = await failLater(page)
    await toBottom(save, 20)
    const { left, right, top, bottom } = await boxOf(save)
    await page.mouse.move((left + right) / 2, (top + bottom) / 2)
    await page.mouse.down()
    const said = say()
    await page.waitForTimeout(100 + 60 * n)
    await page.mouse.up()
    await said
    await expect(emails).toHaveCount(n)
    await page.unroute('**/api/auth/sign-out')
    await closeMessage(page)
  }
})
