import type { Locator, Page } from '@playwright/test'
import {
  addCandidate,
  createBoard,
  createDraft,
  expect,
  queryDatabase,
  reasonField,
  signUpWithCompany,
  test,
} from './fixtures.ts'

type Point = { x: number; y: number }

const button = (within: Page | Locator, name: string) =>
  within.getByRole('button', { name, exact: true })

const middle = async (locator: Locator): Promise<Point> => {
  const { x, y, width, height } = (await locator.boundingBox())!
  return { x: x + width / 2, y: y + height / 2 }
}

/** Two quick clicks of a mouse, or two taps. A slow double click is one that only
 * the settings of the computer make a double click. */
async function pressTwice(
  page: Page,
  { x, y }: Point,
  how: 'mouse' | 'slow mouse' | 'finger' = 'mouse',
) {
  if (how === 'finger') {
    await page.touchscreen.tap(x, y)
    await page.waitForTimeout(150)
    // A finger does not land on the same spot twice.
    await page.touchscreen.tap(x + 4, y + 4)
    return
  }
  await page.mouse.click(x, y)
  await page.waitForTimeout(how === 'mouse' ? 150 : 700)
  await page.mouse.down({ clickCount: 2 })
  await page.mouse.up({ clickCount: 2 })
}

/** Puts the middle of a button at this place of the screen, above the page. */
async function pin(control: Locator, at: Point) {
  const onTop = await control.evaluate((element, { x, y }) => {
    if (!(element instanceof HTMLElement)) return false
    const { width, height } = element.getBoundingClientRect()
    Object.assign(element.style, {
      position: 'fixed',
      margin: '0',
      left: `${x - width / 2}px`,
      top: `${y - height / 2}px`,
    })
    for (
      let box: HTMLElement | null = element;
      box && box !== document.body;
      box = box.parentElement
    )
      box.style.zIndex = '40'
    return element.contains(document.elementFromPoint(x, y))
  }, at)
  expect(onTop).toBe(true)
  const now = await middle(control)
  expect(now.x).toBeCloseTo(at.x, 0)
  expect(now.y).toBeCloseTo(at.y, 0)
}

/** The first click opened it, and what came after did nothing. */
async function expectOpen(page: Page, dialog: Locator, focused: Locator) {
  // Later than it would have closed.
  await page.waitForTimeout(300)
  await expect(dialog).toHaveAttribute('data-state', 'open')
  await expect(focused).toBeFocused()
}

async function openQuestions(page: Page, company: string, labels: string[]) {
  await signUpWithCompany(page, 'Olga Owner', company)
  await createDraft(page, 'Cook', 'Food')
  const job = new URL(page.url()).pathname.split('/')[3]!
  await queryDatabase(
    'open',
    `insert into job_question
       (organization_id, job_id, label, type, required, position)
     select organization_id, id, label, 'short_text', false, place
     from job, unnest(string_to_array($2, ','))
       with ordinality as new (label, place)
     where id = $1`,
    [job, labels.join(',')],
  )
  await page.goto(`/dashboard/jobs/${job}/form`, { waitUntil: 'networkidle' })
}

/** How many changes the page sends from now on. */
function countChanges(page: Page) {
  const sent = { count: 0 }
  page.on('request', (request) => {
    if (request.method() === 'POST') sent.count++
  })
  return sent
}

for (const how of ['mouse', 'finger'] as const) {
  test.describe(`on a phone, with a ${how}`, () => {
    test.use({
      viewport: { width: 375, height: 667 },
      hasTouch: how === 'finger',
    })

    test('a double click on Delete deletes nothing', async ({ page }) => {
      const labels = Array.from({ length: 10 }, (_, at) => `Question ${at}`)
      await openQuestions(page, `Twice Deleted ${how}`, labels)
      const remove = button(page, 'Delete: Question 5')
      const dialog = page.getByRole('alertdialog')
      const confirm = button(dialog, 'Delete')
      await remove.click()
      // Once it has its full size.
      await confirm.click({ trial: true })
      const box = (await confirm.boundingBox())!
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)

      // The one in the dialog appears under the pointer.
      const y = box.y + box.height / 2
      await remove.evaluate((element, to) => {
        const { top, height } = element.getBoundingClientRect()
        window.scrollBy({ top: top + height / 2 - to, behavior: 'instant' })
      }, y)
      const own = (await remove.boundingBox())!
      const x =
        (Math.max(own.x, box.x) +
          Math.min(own.x + own.width, box.x + box.width)) /
        2
      expect(own.y + own.height / 2).toBeCloseTo(y, 0)
      const sent = countChanges(page)
      await pressTwice(page, { x, y }, how)
      await expectOpen(page, dialog, button(dialog, 'Cancel'))
      expect(
        await confirm.evaluate(
          (element, at) =>
            element.contains(document.elementFromPoint(at.x, at.y)),
          { x, y },
        ),
      ).toBe(true)
      expect(sent.count).toBe(0)

      // Later than a double click would be.
      await page.waitForTimeout(300)
      if (how === 'finger') await page.touchscreen.tap(x, y)
      else await page.mouse.click(x, y)
      await expect(page.getByText('Question deleted.')).toBeVisible()
      await expect(remove).toHaveCount(0)
      expect(sent.count).toBe(1)
      await expect(button(page, 'Delete: Question 6')).toBeVisible()
    })
  })
}

test('a double click that opens a question neither closes it nor takes its focus', async ({
  page,
}) => {
  await openQuestions(page, 'Twice Asked', ['Why us?', 'Why now?'])
  const remove = button(page, 'Delete: Why us?')
  const dialog = page.getByRole('alertdialog')
  const cancel = button(dialog, 'Cancel')
  await remove.click()
  await cancel.click({ trial: true })
  const places = {
    cancel: await middle(cancel),
    beside: { x: 100, y: 60 },
  }
  const confirm = await middle(button(dialog, 'Delete'))
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  for (const how of ['mouse', 'slow mouse'] as const) {
    for (const at of Object.values(places)) {
      await pin(remove, at)
      await pressTwice(page, at, how)
      await expectOpen(page, dialog, cancel)
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
    }
  }

  // A third click belongs to the first two.
  await pressTwice(page, places.beside)
  await page.waitForTimeout(150)
  await page.mouse.down({ clickCount: 3 })
  await page.mouse.up({ clickCount: 3 })
  await expectOpen(page, dialog, cancel)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  // But a quick click somewhere else is a new one.
  await page.mouse.click(places.beside.x, places.beside.y)
  await page.mouse.click(confirm.x, confirm.y)
  await expect(page.getByText('Question deleted.')).toBeVisible()
  await expect(remove).toHaveCount(0)
})

test('a double click that opens a form leaves the focus in its first field', async ({
  page,
}) => {
  // The whole dialog fits, so nothing in it scrolls.
  await page.setViewportSize({ width: 1280, height: 1200 })
  await signUpWithCompany(page, 'Olga Owner', 'Twice Opened')
  await createBoard(page, 'Potter', { Applied: ['Ann One'] })
  await page.waitForLoadState('networkidle')
  const open = button(page, 'Add candidate')
  const dialog = page.getByRole('dialog')
  const name = dialog.getByLabel('Full name')
  const place = dialog.getByLabel('Location (optional)')
  await open.click()
  await name.click({ trial: true })
  expect(
    await dialog.evaluate((element) => [
      element.scrollTop,
      element.scrollHeight - element.clientHeight,
    ]),
  ).toEqual([0, 0])
  const box = (await dialog.boundingBox())!
  const heading = await middle(
    dialog.getByRole('heading', { name: 'Add candidate' }),
  )
  const places = {
    empty: { x: box.x + box.width / 2, y: heading.y },
    label: await middle(dialog.getByText('Email', { exact: true })),
    field: await middle(dialog.getByLabel('Email')),
    cross: await middle(button(dialog, 'Close')),
    cancel: await middle(button(dialog, 'Cancel')),
    beside: { x: box.x / 2, y: box.y + box.height / 2 },
  }
  for (const [what, at] of Object.entries(places)) {
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await pin(open, at)
    await pressTwice(page, at)
    await page.keyboard.type('Ada')
    await expect(name, what).toHaveValue('Ada')
    await expectOpen(page, dialog, name)
  }

  // From then on, every click counts again.
  await place.fill('Lisbon Portugal')
  const field = (await place.boundingBox())!
  await page.mouse.dblclick(field.x + 30, field.y + field.height / 2)
  expect(
    await place.evaluate((input) =>
      input instanceof HTMLInputElement
        ? input.value
            .slice(input.selectionStart ?? 0, input.selectionEnd ?? 0)
            .trim()
        : '',
    ),
  ).toBe('Lisbon')
  await page.mouse.click(places.beside.x, places.beside.y)
  await expect(dialog).toHaveCount(0)
})

test('Enter leaves a form open that a slow double click opened', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Twice Slowly')
  await createBoard(page, 'Potter', { Applied: ['Ann One'] })
  await page.waitForLoadState('networkidle')
  const open = button(page, 'Add candidate')
  const dialog = page.getByRole('dialog')
  const name = dialog.getByLabel('Full name')
  const beside = { x: 100, y: 300 }
  await pin(open, beside)
  await pressTwice(page, beside, 'slow mouse')
  await expectOpen(page, dialog, name)
  await page.keyboard.type('Ada Lovelace')
  await page.keyboard.press('Enter')
  // Later than it would have closed.
  await page.waitForTimeout(300)
  await expect(dialog).toHaveAttribute('data-state', 'open')
  await expect(name).toHaveValue('Ada Lovelace')
  await expect(dialog.getByLabel('Email')).toHaveAttribute(
    'aria-invalid',
    'true',
  )
  // One separate click beside it closes it.
  await page.mouse.click(beside.x, beside.y)
  await expect(dialog).toHaveCount(0)

  // So does a second click that the browser does not count as a double click.
  await page.mouse.click(beside.x, beside.y)
  await expect(name).toBeFocused()
  await page.waitForTimeout(700)
  await page.mouse.click(beside.x, beside.y)
  await expect(dialog).toHaveCount(0)
})

test('a click beside a list that typing opened leaves the form open', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'List Closers')
  await createDraft(page, 'Baker', 'Bread')
  await addCandidate(page, 'Rosa Rye')
  await button(page, 'Reject…').click()
  const dialog = page.getByRole('dialog')
  const reason = reasonField(page)
  const options = page.getByRole('option')
  await expect(reason).toBeFocused()
  await page.keyboard.type('sal')
  await expect(options).toHaveText(['Salary expectations'])
  // The first press since the click that opened the form.
  await page.mouse.click(5, 300)
  await expect(options).toHaveCount(0)
  await expectOpen(page, dialog, reason)
  await page.mouse.click(5, 300)
  await expect(dialog).toHaveCount(0)
})

test('a double click on "Hiring team" leaves the dialog open', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Twice Teamed')
  await createDraft(page, 'Cook', 'Food')
  await page.reload({ waitUntil: 'networkidle' })
  const open = page.getByRole('button', { name: /^Hiring team of / })
  const dialog = page.getByRole('dialog', { name: 'Hiring team' })
  const close = button(dialog, 'Close')
  const own = await middle(open)
  await open.click()
  await close.click({ trial: true })
  const box = (await dialog.boundingBox())!
  const places = [
    own,
    await middle(close),
    { x: box.x + box.width / 2, y: box.y + 12 },
  ]
  // The team is there at once from now on.
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await open.click()
  const first = button(dialog, 'Invite someone new')
  await expect(first).toBeFocused()
  for (const at of places) {
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await pin(open, at)
    await pressTwice(page, at)
    await expectOpen(page, dialog, first)
  }
})
