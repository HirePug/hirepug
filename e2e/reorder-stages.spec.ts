import type { Locator, Page } from '@playwright/test'
import {
  createBoard,
  createDraft,
  expect,
  queryDatabase,
  signUpWithCompany,
  test,
  watchFocus,
} from './fixtures.ts'

const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const row = (page: Page, name: string) =>
  page
    .getByRole('main')
    .getByRole('listitem')
    .filter({ has: button(page, `Rename ${name}`) })
const handle = (page: Page, name: string) =>
  row(page, name).getByTitle('Drag to reorder')
const note = (page: Page) => page.getByRole('main').getByRole('status')
const highlighted = (page: Page) =>
  page.getByRole('main').locator('li > .bg-cream')

const expectStages = (page: Page, names: string[]) =>
  expect(
    page.getByRole('main').getByRole('listitem').locator('span.font-semibold'),
  ).toHaveText(names)

const five = ['Applied', 'Screening', 'Interview', 'Offer', 'Hired']

const middle = async (locator: Locator) => {
  const box = (await locator.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** Drags the stage by its handle to just past the middle of another row. */
async function drag(page: Page, name: string, to: string, past: number) {
  const from = await middle(handle(page, name))
  const end = await middle(row(page, to))
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x, end.y + past, { steps: 10 })
  await page.mouse.up()
}

/** Opens the page once React is ready: the list reacts to clicks. */
async function openStages(page: Page, path: string) {
  await page.goto(path)
  await expect(async () => {
    await button(page, 'Add stage').click()
    await expect(button(page, 'Cancel')).toBeVisible({ timeout: 500 })
  }).toPass()
  await button(page, 'Cancel').click()
}

/** Adds stages before Hired, without going through the page. */
const addStages = (jobId: string, names: string[]) =>
  queryDatabase(
    'open',
    `with moved as (
       update stage set position = position + 100
       where job_id = $1 and kind = 'hired'
     )
     insert into stage (organization_id, job_id, name, position, kind)
     select job.organization_id, job.id, name, 10 + at, 'in_progress'
     from job, unnest(string_to_array($2, ',')) with ordinality as t (name, at)
     where job.id = $1`,
    [jobId, names.join(',')],
  )

test('a stage is dragged over several places, and back with Undo', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Drag Along')
  await createDraft(page, 'Gardener', 'Plants')
  const job = new URL(page.url()).pathname.replace(/\/[a-z]+$/, '')
  await openStages(page, `${job}/stages`)

  await expect(page.getByTitle('Drag to reorder')).toHaveCount(3)
  for (const name of ['Applied', 'Hired']) {
    await expect(handle(page, name)).toHaveCount(0)
  }

  let sent = 0
  page.on('request', (request) => {
    if (request.method() === 'POST') sent++
  })
  // In its own place, and past Applied where it already is.
  await drag(page, 'Screening', 'Screening', 8)
  await drag(page, 'Screening', 'Applied', -10)
  await expect(note(page)).toBeEmpty()
  await expectStages(page, five)
  expect(sent).toBe(0)

  // Every order the page shows on the way to the new one.
  await page.evaluate(() => {
    const seen: string[] = []
    Object.assign(window, { seen })
    new MutationObserver(() => {
      seen.push(
        [...document.querySelectorAll('main ol li span.font-semibold')]
          .map((name) => name.textContent)
          .join(),
      )
    }).observe(document.querySelector('main ol')!, {
      childList: true,
      subtree: true,
      attributes: true,
    })
  })
  // Below Hired: it lands before it.
  await drag(page, 'Screening', 'Hired', 40)
  const last = ['Applied', 'Interview', 'Offer', 'Screening', 'Hired']
  await expect(note(page)).toContainText('Screening moved down.')
  await expectStages(page, last)
  expect(sent).toBe(1)
  const seen = await page.evaluate(() =>
    String(Object.getOwnPropertyDescriptor(window, 'seen')?.value.join('|')),
  )
  expect([...new Set(seen.split('|'))]).toEqual([five.join(), last.join()])

  await button(page, 'Undo').click()
  await expectStages(page, five)
  await expect(button(page, 'Rename Screening')).toBeFocused()

  // Above Applied: it lands after it.
  await drag(page, 'Offer', 'Applied', -20)
  await expect(note(page)).toContainText('Offer moved up.')
  const first = ['Applied', 'Offer', 'Screening', 'Interview', 'Hired']
  await expectStages(page, first)
  await page.reload()
  await expectStages(page, first)
  await page.getByRole('link', { name: 'Applicants', exact: true }).click()
  for (const [index, name] of first.entries()) {
    await expect(
      page.getByRole('main').getByRole('region').nth(index),
    ).toHaveAccessibleName(`${name} 0`)
  }

  // Letting go right after the last move, before the page shows that move.
  await openStages(page, `${job}/stages`)
  const from = await middle(handle(page, 'Offer'))
  const to = await middle(row(page, 'Interview'))
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x, from.y + 5)
  await handle(page, 'Offer').evaluate((element, y) => {
    for (const type of ['pointermove', 'pointerup']) {
      element.dispatchEvent(
        new PointerEvent(type, { bubbles: true, isPrimary: true, clientY: y }),
      )
    }
  }, to.y + 10)
  await page.mouse.up()
  await expectStages(page, five)

  // The default stages are the same list.
  await openStages(page, '/settings/stages')
  await drag(page, 'Screening', 'Offer', 10)
  await expect(note(page)).toContainText('Screening moved down.')
  await page.reload()
  await expectStages(page, last)
})

test('a stage is moved with the keyboard alone', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Only Keys')
  await createDraft(page, 'Gardener', 'Plants')
  await openStages(page, page.url().replace(/[a-z]+$/, 'stages'))
  const up = button(page, 'Move Offer up')

  // The handle is no stop on the way.
  await button(page, 'Delete Interview').focus()
  await page.keyboard.press('Tab')
  await expect(up).toBeFocused()
  await page.keyboard.press('Enter')
  await expectStages(page, [
    'Applied',
    'Screening',
    'Offer',
    'Interview',
    'Hired',
  ])
  await expect(up).toBeFocused()
  await page.keyboard.press('Enter')
  const first = ['Applied', 'Offer', 'Screening', 'Interview', 'Hired']
  await expectStages(page, first)
  // It cannot go up any more.
  await expect(button(page, 'Move Offer down')).toBeFocused()
  await expect(note(page)).toContainText('Offer moved up.')

  const undo = button(page, 'Undo')
  for (let tabs = 0; tabs < 20; tabs++) {
    if (await undo.evaluate((element) => element === document.activeElement))
      break
    await page.keyboard.press('Tab')
  }
  await page.keyboard.press('Enter')
  await expectStages(page, [
    'Applied',
    'Screening',
    'Offer',
    'Interview',
    'Hired',
  ])
  await expect(button(page, 'Rename Offer')).toBeFocused()

  const down = button(page, 'Move Screening down')
  await down.focus()
  await page.keyboard.press('Enter')
  await expectStages(page, first)
  await expect(down).toBeFocused()

  // With one stage left between the ends, nothing can move.
  for (const name of ['Offer', 'Interview']) {
    await button(page, `Delete ${name}`).click()
    await expect(note(page)).toContainText(`${name} deleted.`)
  }
  await expect(button(page, 'Move Screening up')).toBeDisabled()
  await expect(button(page, 'Move Screening down')).toBeDisabled()
  await expect(page.getByTitle('Drag to reorder')).toHaveCount(0)
})

test('Undo leaves the focus in a name that is being typed', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Slow Undo')
  await createDraft(page, 'Gardener', 'Plants')
  await openStages(page, page.url().replace(/[a-z]+$/, 'stages'))
  await button(page, 'Move Offer up').click()
  await expect(note(page)).toContainText('Offer moved up.')

  const { promise, resolve } = Promise.withResolvers<void>()
  await page.route('**/*', async (route) => {
    if (route.request().method() === 'POST') await promise
    await route.continue()
  })
  await button(page, 'Undo').click()
  await button(page, 'Rename Screening').click()
  const name = page.getByLabel('Stage name')
  await expect(name).toBeFocused()
  resolve()
  await expectStages(page, ['Applied', 'Interview', 'Offer', 'Hired'])
  await expect(button(page, 'Delete Interview')).toBeEnabled()
  // Later than the focus would move.
  await page.waitForTimeout(300)
  await expect(name).toBeFocused()
})

test('the note stays in sight, and never covers the focus', async ({
  page,
}) => {
  test.slow()
  await page.setViewportSize({ width: 375, height: 560 })
  await signUpWithCompany(page, 'Owner', 'Long List')
  await createDraft(page, 'Gardener', 'Plants')
  const jobId = page.url().match(/jobs\/([0-9a-f-]{36})/)![1]!
  const more = ['Call', 'Test task', 'Visit', 'References', 'Talk']
  await addStages(jobId, more)
  await openStages(page, `/dashboard/jobs/${jobId}/stages`)

  const undo = button(page, 'Undo')
  const clear = async (focused: Locator) => {
    await expect(focused).toBeFocused()
    await expect(focused).toBeInViewport({ ratio: 1 })
    const box = (await focused.boundingBox())!
    const { y } = (await note(page).boundingBox())!
    expect(box.y + box.height).toBeLessThanOrEqual(y)
  }
  // All the way down, so the row passes the bottom of the screen.
  const down = button(page, 'Move Screening down')
  await down.focus()
  for (const name of ['Interview', 'Offer', ...more.slice(0, -1)]) {
    await page.keyboard.press('Enter')
    await expect(
      page
        .getByRole('listitem')
        .filter({ has: down })
        .locator('xpath=preceding-sibling::li[1]'),
    ).toContainText(name)
    await expect(undo).toBeInViewport({ ratio: 1 })
    await clear(down)
  }
  await undo.click()
  await expect(note(page)).toBeEmpty()
  await expect(button(page, 'Rename Screening')).toBeFocused()
  await expect(button(page, 'Rename Screening')).toBeInViewport({ ratio: 1 })

  await handle(page, 'Interview').evaluate((element) =>
    element.scrollIntoView({ block: 'center' }),
  )
  await drag(page, 'Interview', 'Offer', 20)
  await expect(note(page)).toContainText('Interview moved down.')
  await expect(undo).toBeInViewport({ ratio: 1 })
})

/** The page scrolls only when the arrow of a moved row is not wholly in view with
 * 8px above the note for its outline, and then only as far as needed. */
async function expectSmallScrolls(page: Page, up: string, down: string) {
  const noteBox = () =>
    page.locator('[data-table-note]').evaluate((element) => {
      const { top, height } = element.getBoundingClientRect()
      return { top, height }
    })
  const html = page.locator('html')
  /** Moves the row, after its arrow was put where it ends `at` this height when
   * the page does not scroll. Returns how far the page scrolled, and the height
   * of the row that it passed. */
  async function move(by: 1 | -1, at?: { top?: number; bottom?: number }) {
    const arrow = button(page, by > 0 ? down : up)
    const { passed, before } = await arrow.evaluate(
      (element, [step, place]) => {
        const item = element.closest('li')!
        const other =
          step > 0 ? item.nextElementSibling! : item.previousElementSibling!
        const { height } = other.getBoundingClientRect()
        const { top, bottom } = element.getBoundingClientRect()
        if (place?.top !== undefined) {
          window.scrollBy(0, top + step * height - place.top)
        }
        if (place?.bottom !== undefined) {
          window.scrollBy(0, bottom + step * height - place.bottom)
        }
        delete document.documentElement.dataset.focusScrolled
        // Not in a step after the tap, when the page can have scrolled already.
        const start = window.scrollY
        // As a tap does, without scrolling.
        if (element instanceof HTMLElement) element.click()
        return { passed: height, before: start }
      },
      [by, at] as const,
    )
    await expect(html).toHaveAttribute('data-focus-scrolled')
    await expect(arrow).toBeFocused()
    const box = (await arrow.boundingBox())!
    const { top, height } = await noteBox()
    expect(box.y).toBeGreaterThanOrEqual(0)
    // The outline reaches 5px outside it.
    expect(box.y + box.height).toBeLessThanOrEqual(top - 5)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375)
    const after = await page.evaluate(() => window.scrollY)
    return { scrolled: after - before, limit: passed + height + 24 }
  }

  const screen = page.viewportSize()!.height
  for (const by of [1, -1] as const) {
    for (const [place, moves] of [
      ['above the note', false],
      ['just above the note', true],
      ['at the top', false],
      ['behind the note', true],
      ['below the screen', true],
      ['above the screen', true],
    ] as const) {
      // The note of this move is as tall as that of the next one.
      await move(by)
      const { top } = await noteBox()
      const { scrolled, limit } = await move(
        by,
        {
          'above the note': { bottom: top - 10 },
          'just above the note': { bottom: top - 2 },
          'at the top': { top: 2 },
          'behind the note': { bottom: top + 30 },
          'below the screen': { bottom: screen + 30 },
          'above the screen': { top: -30 },
        }[place],
      )
      const what = `${place}, ${by > 0 ? 'down' : 'up'}`
      if (moves) {
        expect(Math.abs(scrolled), what).toBeGreaterThan(0)
        expect(Math.abs(scrolled), what).toBeLessThanOrEqual(
          place === 'just above the note' ? 8 : limit,
        )
      } else {
        expect(scrolled, what).toBe(0)
      }
      // Back to the middle of the list.
      await move(by > 0 ? -1 : 1)
      await move(by > 0 ? -1 : 1)
    }
  }
}

/** Where what has the focus is now, and how far the page has scrolled. */
const look = (page: Page) =>
  page.evaluate(() => {
    const focused = document.activeElement!
    const { top, bottom } = focused.getBoundingClientRect()
    const floating = document.querySelector('[data-table-note]')!
    return {
      top,
      bottom,
      end: floating.getBoundingClientRect().top,
      inNote: floating.contains(focused),
      inList: focused.closest('ol') !== null,
      scrolled: window.scrollY,
    }
  })

/** Tab through the rest of the list leaves the whole outline of everything in
 * sight, above the note. */
async function expectClearTabs(page: Page) {
  let reached = 0
  for (;;) {
    await page.keyboard.press('Tab')
    const { top, bottom, end, inNote, inList } = await look(page)
    if (inNote || !inList) break
    expect(top).toBeGreaterThanOrEqual(0)
    expect(bottom).toBeLessThanOrEqual(end - 5)
    reached++
  }
  expect(reached).toBeGreaterThan(5)
}

/** After a move whose arrow ends just above the note, Tab and Shift+Tab scroll
 * the page only to what is not wholly in view and 8px above the note, which is
 * room for its outline of 5px. Browsers look at whole pixels, so what gets the
 * focus can be a part of one lower. */
async function expectStillTabs(page: Page, up: string, down: string) {
  async function move(by: 1 | -1, end?: number) {
    const arrow = button(page, by > 0 ? down : up)
    await arrow.evaluate(
      (element, [step, bottom]) => {
        const item = element.closest('li')!
        const other =
          step > 0 ? item.nextElementSibling! : item.previousElementSibling!
        if (bottom !== undefined)
          window.scrollBy(
            0,
            element.getBoundingClientRect().bottom +
              step * other.getBoundingClientRect().height -
              bottom,
          )
        if (!(element instanceof HTMLElement)) return
        // The focus only follows the row of someone who did not go on.
        element.focus({ preventScroll: true })
        delete document.documentElement.dataset.focusScrolled
        element.click()
      },
      [by, end] as const,
    )
    await expect(page.locator('html')).toHaveAttribute('data-focus-scrolled')
    await expect(arrow).toBeFocused()
  }

  let still = 0
  for (const by of [1, -1] as const) {
    for (const key of ['Tab', 'Shift+Tab']) {
      // The note of this move is as tall as that of the next one.
      await move(by)
      await move(by, (await look(page)).end - 2)
      const before = await look(page)
      await page.keyboard.press(key)
      const after = await look(page)
      const scrolled = after.scrolled - before.scrolled
      const wasInView =
        after.top + scrolled >= 0 && after.bottom + scrolled <= before.end
      if (wasInView) {
        const isClear = after.bottom + scrolled <= before.end - 8
        expect(Math.abs(scrolled), `${key}, ${by}`).toBeLessThanOrEqual(
          isClear ? 0 : 8,
        )
        still++
      }
      expect(after.top).toBeGreaterThanOrEqual(0)
      expect(after.bottom).toBeLessThanOrEqual(after.end - 5)
      // Back to the middle of the list.
      await move(by > 0 ? -1 : 1)
      await move(by > 0 ? -1 : 1)
    }
  }
  // Up and down are beside each other, so this is most of the time.
  expect(still).toBeGreaterThanOrEqual(2)

  await move(1)
  await move(1, (await look(page)).end - 2)
  await expectClearTabs(page)
  await move(-1)
  await move(-1)
}

test.describe('on a phone, a move scrolls no more than needed', () => {
  test.use({ viewport: { width: 375, height: 667 } })
  /** Twelve names, with this one in sixth place. */
  const rows = (sixth: string) =>
    Array.from({ length: 12 }, (_, at) =>
      at === 5 ? sixth : `Row ${at + 1}`,
    ).join(',')
  const text = 'Which of these have you worked with before? '
  const long = text.repeat(7).slice(0, 299) + '?'
  const longName = `${text}And how long?`.padEnd(60, 'W').slice(0, 60)

  test('in the questions', async ({ page }) => {
    test.slow()
    await signUpWithCompany(page, 'Owner', 'Calm Questions')
    await createDraft(page, 'Gardener', 'Plants')
    const jobId = page.url().match(/jobs\/([0-9a-f-]{36})/)![1]!
    await queryDatabase(
      'open',
      `insert into job_question
         (organization_id, job_id, label, type, required, position)
       select organization_id, id, label, 'short_text', false, at
       from job, unnest(string_to_array($2, ',')) with ordinality as q (label, at)
       where id = $1`,
      [jobId, rows(long)],
    )
    await watchFocus(page)
    await page.goto(`/dashboard/jobs/${jobId}/form`, {
      waitUntil: 'networkidle',
    })
    for (const label of ['Row 7', long]) {
      await expectSmallScrolls(page, `Move up: ${label}`, `Move down: ${label}`)
      await expectStillTabs(page, `Move up: ${label}`, `Move down: ${label}`)
    }
    // Without the space before the dots.
    const moved = page.locator('[data-table-note]').getByRole('status')
    await expect(moved).toContainText(
      `“${long.slice(0, 40).trimEnd()}…” moved`,
    )
  })

  test('in the stages', async ({ page }) => {
    test.slow()
    await signUpWithCompany(page, 'Owner', 'Calm Stages')
    await createDraft(page, 'Gardener', 'Plants')
    const jobId = page.url().match(/jobs\/([0-9a-f-]{36})/)![1]!
    await addStages(jobId, rows(longName).split(','))
    await watchFocus(page)
    await page.goto(`/dashboard/jobs/${jobId}/stages`, {
      waitUntil: 'networkidle',
    })
    for (const name of ['Row 7', longName]) {
      await expectSmallScrolls(page, `Move ${name} up`, `Move ${name} down`)
      await expectStillTabs(page, `Move ${name} up`, `Move ${name} down`)
    }
  })

  /** A new company with these reasons after the default ones. */
  async function openReasons(page: Page, company: string) {
    await signUpWithCompany(page, 'Owner', company)
    // The first visit adds the default ones.
    const open = () =>
      page.goto('/settings/rejection-reasons', { waitUntil: 'networkidle' })
    await open()
    await queryDatabase(
      'open',
      `insert into rejection_reason (organization_id, name, position)
       select id, r.name, 100 + at
       from organization,
         unnest(string_to_array($2, ',')) with ordinality as r (name, at)
       where organization.name = $1`,
      [company, rows(longName)],
    )
    await watchFocus(page)
    await open()
  }

  test('in the rejection reasons', async ({ page }) => {
    test.slow()
    await openReasons(page, 'Calm Reasons')
    for (const name of ['Row 7', longName]) {
      await expectSmallScrolls(page, `Move ${name} up`, `Move ${name} down`)
      await expectStillTabs(page, `Move ${name} up`, `Move ${name} down`)
    }
  })

  test('with two notes, Tab leaves the focus above the upper one', async ({
    page,
  }) => {
    const company = 'Calm Pair'
    await openReasons(page, company)
    await button(page, 'Rename Row 8').click()
    await queryDatabase(
      'open',
      `delete from rejection_reason using organization
       where organization_id = organization.id
         and organization.name = $1 and rejection_reason.name = 'Row 8'`,
      [company],
    )
    await button(page, 'Archive Row 9').click()
    const notes = page.locator('[data-table-note]').getByRole('status')
    await expect(notes).toHaveText([
      'Someone else deleted "Row 8".',
      /^Row 9 archived\./,
    ])
    await expect(button(page, 'Undo')).toBeFocused()
    await button(page, 'Rename Row 1').focus()
    await expectClearTabs(page)
    await expect(notes.first()).toBeVisible()
  })
})

test('a quick drag near the bottom of the screen lands where it was let go', async ({
  page,
}) => {
  // High enough for the four rows between the ends.
  await page.setViewportSize({ width: 375, height: 900 })
  await signUpWithCompany(page, 'Owner', 'Quick Hands')
  await createDraft(page, 'Gardener', 'Plants')
  const jobId = page.url().match(/jobs\/([0-9a-f-]{36})/)![1]!
  await addStages(jobId, ['Call'])
  await openStages(page, `/dashboard/jobs/${jobId}/stages`)
  const scrolled = () => page.evaluate(() => window.scrollY)
  /** Puts the bottom of the row this far above the bottom of the screen. */
  const place = (name: string, above: number) =>
    row(page, name).evaluate(
      (element, distance) =>
        window.scrollBy(
          0,
          element.getBoundingClientRect().bottom + distance - innerHeight,
        ),
      above,
    )
  const quick = async (name: string, to: string) => {
    const from = await middle(handle(page, name))
    const end = await middle(row(page, to))
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x, end.y + 20, { steps: 2 })
    await page.mouse.up()
  }

  // With and without the note of the move before, the page stays still.
  for (const [name, to, order] of [
    ['Screening', 'Offer', ['Interview', 'Offer', 'Screening', 'Call']],
    ['Interview', 'Screening', ['Offer', 'Screening', 'Interview', 'Call']],
  ] as const) {
    await place('Call', 10)
    const before = await scrolled()
    await quick(name, to)
    await expect(note(page)).toContainText(`${name} moved down.`)
    await expectStages(page, ['Applied', ...order, 'Hired'])
    expect(await scrolled()).toBe(before)
  }

  // The row after the place is half below the screen, and scrolls into sight.
  await place('Interview', -80)
  const before = await scrolled()
  await quick('Offer', 'Screening')
  await expect(note(page)).toContainText('Offer moved down.')
  expect(await scrolled()).toBeGreaterThan(before)
  await expectStages(page, [
    'Applied',
    'Screening',
    'Offer',
    'Interview',
    'Call',
    'Hired',
  ])
})

test('a refused order goes back to the saved one', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Two Orders')
  await createDraft(page, 'Gardener', 'Plants')
  const jobId = page.url().match(/jobs\/([0-9a-f-]{36})/)![1]!
  await openStages(page, `/dashboard/jobs/${jobId}/stages`)
  await addStages(jobId, ['Test task'])
  await drag(page, 'Screening', 'Offer', 10)
  await expect(note(page)).toContainText(
    'The list has changed meanwhile, so its order was not saved.',
  )
  await expect(button(page, 'Undo')).toHaveCount(0)
  await expectStages(page, [...five.slice(0, 4), 'Test task', 'Hired'])

  // The same for an Undo, which could never work any more.
  const refused = note(page).getByText('The list has changed meanwhile')
  await button(page, 'Move Screening down').click()
  await expect(note(page)).toContainText('Screening moved down.')
  await addStages(jobId, ['Visit'])
  await button(page, 'Undo').click()
  await expect(refused).toBeVisible()
  await expect(button(page, 'Undo')).toHaveCount(0)
  await expect(button(page, 'Rename Visit')).toBeVisible()
  await expect(button(page, 'Rename Screening')).toBeFocused()

  // The stage is gone, by the time of the Undo or of the move itself.
  const remove = (name: string) =>
    queryDatabase('open', 'delete from stage where job_id = $1 and name = $2', [
      jobId,
      name,
    ])
  await button(page, 'Move Screening down').click()
  await expect(note(page)).toContainText('Screening moved down.')
  await remove('Screening')
  await button(page, 'Undo').click()
  await expect(refused).toBeVisible()
  await expect(button(page, 'Rename Screening')).toHaveCount(0)
  await expect(button(page, 'Add stage')).toBeFocused()

  await remove('Interview')
  await button(page, 'Move Interview down').focus()
  await page.keyboard.press('Enter')
  await expect(button(page, 'Rename Interview')).toHaveCount(0)
  await expect(refused).toBeVisible()
  await expect(button(page, 'Add stage')).toBeFocused()
})

test('Edit on a column opens the stage in the list', async ({ page }) => {
  test.slow()
  await page.setViewportSize({ width: 1000, height: 500 })
  await signUpWithCompany(page, 'Owner', 'Edit Here')
  const board = await createBoard(page, 'Gardener', {
    Interview: ['Ada Lovelace'],
  })
  const jobId = board.split('/')[3]!
  const long = 'A stage with quite a long name'
  await addStages(jobId, ['Call', 'Test task', 'Visit', 'References', long])
  await page.goto(`${board}?order=newest`)

  const column = page.getByRole('region', { name: `${long} 0`, exact: true })
  const box = (await column.boundingBox())!
  expect(box.width).toBe(196)
  for (const part of [
    column.getByText('0', { exact: true }),
    column.getByRole('link', { name: `Edit ${long}`, exact: true }),
  ]) {
    const { x, width } = (await part.boundingBox())!
    expect(x).toBeGreaterThan(box.x)
    expect(x + width).toBeLessThanOrEqual(box.x + box.width)
  }

  // The ring is drawn inside the link: the board cuts off what is outside.
  const edit = column.getByRole('link')
  await edit.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(edit).toBeFocused()
  await expect(edit).toHaveCSS('outline-style', 'solid')
  await expect(edit).toHaveCSS('outline-offset', '-3px')

  // A card dropped on the header, right on Edit.
  const target = page.getByRole('link', { name: 'Edit Offer', exact: true })
  const card = page.getByRole('listitem').filter({ hasText: 'Ada Lovelace' })
  await card.scrollIntoViewIfNeeded()
  const from = (await card.boundingBox())!
  await page.mouse.move(from.x + 20, from.y + 50)
  await page.mouse.down()
  await page.mouse.move(from.x + 40, from.y + 55, { steps: 5 })
  const to = await middle(target)
  await page.mouse.move(to.x, to.y, { steps: 10 })
  await page.mouse.up()
  await expect(page.getByRole('region', { name: 'Offer 1' })).toContainText(
    'Ada Lovelace',
  )

  const opened = async (name: string) => {
    await expect(button(page, `Rename ${name}`)).toBeFocused()
    await expect(button(page, `Rename ${name}`)).toBeInViewport({ ratio: 1 })
    await expect(highlighted(page)).toHaveCount(1)
    await expect(highlighted(page)).toContainText(name)
  }
  for (const name of ['Applied', long, 'Hired']) {
    await page.getByRole('link', { name: `Edit ${name}`, exact: true }).click()
    await opened(name)
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.reload()
    await opened(name)
    await page.goBack()
    await expect(page.getByLabel('Order')).toHaveValue('newest')
  }

  // Also in a new tab. The highlight goes away with the first edit.
  const link = page.getByRole('link', { name: 'Edit Hired' })
  const address = (await link.getAttribute('href'))!
  await page.goto('/dashboard')
  await page.goto(address)
  await opened('Hired')
  await expect(async () => {
    await button(page, 'Rename Hired').click()
    await expect(page.getByLabel('Stage name')).toBeVisible({ timeout: 500 })
  }).toPass()
  await expect(highlighted(page)).toHaveCount(0)

  // The tab itself shows no stage in particular.
  await page.goto(address)
  await opened('Hired')
  await page.getByRole('link', { name: 'Stages', exact: true }).click()
  await expect(highlighted(page)).toHaveCount(0)

  for (const stage of [crypto.randomUUID(), 'nonsense', '%22%5D', '7']) {
    await page.goto(`/dashboard/jobs/${jobId}/stages?stage=${stage}`)
    await expect(button(page, 'Rename Hired')).toBeVisible()
    await expect(highlighted(page)).toHaveCount(0)
    await expect(note(page)).toBeEmpty()
  }

  // Another company sees nothing with the same address.
  await page.context().clearCookies()
  await signUpWithCompany(page, 'Stranger', 'Not Yours')
  await page.goto(address)
  await expect(page.getByText(long)).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Rename/ })).toHaveCount(0)
})

test.describe('on a phone', () => {
  // High enough for the row after the place of Screening. The page scrolls to
  // show it, which would move the list under the finger.
  test.use({ viewport: { width: 375, height: 1400 }, hasTouch: true })

  test('the list fits, and a finger drags only by the handle', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Small Screen')
    await createDraft(page, 'Gardener', 'Plants')
    await openStages(page, page.url().replace(/[a-z]+$/, 'stages'))
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375)

    const cdp = await page.context().newCDPSession(page)
    const swipe = async (x: number, from: number, to: number) => {
      for (let step = 0; step <= 10; step++) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: step ? 'touchMove' : 'touchStart',
          touchPoints: [{ x, y: from + ((to - from) * step) / 10 }],
        })
      }
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: [],
      })
    }
    const scrolled = () => page.evaluate(() => window.scrollY)

    // The drag comes first: after a swipe the page coasts on, and the finger
    // would come down beside the handle.
    const from = await middle(handle(page, 'Screening'))
    const to = await middle(row(page, 'Interview'))
    await swipe(from.x, from.y, to.y + 20)
    await expect(note(page)).toContainText('Screening moved down.')
    const order = ['Applied', 'Interview', 'Screening', 'Offer', 'Hired']
    await expectStages(page, order)

    await page.setViewportSize({ width: 375, height: 900 })
    // A little above the row, so there is room to scroll down.
    await row(page, 'Screening').evaluate((element) =>
      window.scrollBy(0, element.getBoundingClientRect().top - 300),
    )
    const before = await scrolled()
    const name = await middle(row(page, 'Screening').getByText('Screening'))
    await swipe(name.x, name.y, name.y - 150)
    await expect.poll(scrolled).toBeGreaterThan(before)
    await expectStages(page, order)
  })
})
