import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import {
  createDraft,
  expect,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const next = (page: Page) =>
  page.getByRole('button', { name: 'Next candidate' })
const previous = (page: Page) =>
  page.getByRole('button', { name: 'Previous candidate' })
const stepper = (page: Page) =>
  page.getByRole('group', { name: 'Step through candidates' })

/** On this person's page, at this place in the list. */
async function expectPerson(page: Page, name: string, position: string) {
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible()
  await expect(stepper(page)).toHaveText(position)
}

/** Creates a job with people in its stages. The first of each stage waits the
 * longest. Returns the address of its board. */
async function createBoard(
  page: Page,
  title: string,
  people: Record<string, string[]>,
) {
  await createDraft(page, title, 'Work')
  const jobId = page.url().match(/jobs\/([0-9a-f-]{36})/)![1]!
  for (const [stage, names] of Object.entries(people)) {
    await queryDatabase(
      'open',
      `with people as (
         insert into candidate (organization_id, full_name, email)
         select job.organization_id, name, replace(name, ' ', '.') || '@example.com'
         from job, unnest(string_to_array($2, ',')) as name
         where job.id = $1
         returning id, organization_id, full_name
       )
       insert into application
         (organization_id, job_id, candidate_id, stage_id, source, applied_at)
       select people.organization_id, stage.job_id, people.id, stage.id, 'manual',
         now() - interval '9 days' + interval '1 minute'
           * array_position(string_to_array($2, ','), people.full_name)
       from people join stage on stage.job_id = $1 and stage.name = $3`,
      [jobId, names.join(','), stage],
    )
  }
  const board = `/dashboard/jobs/${jobId}/applicants`
  await page.goto(board)
  return board
}

const four = {
  Applied: ['Ann One', 'Ben Two'],
  // Nobody is in Screening.
  Interview: ['Cas Three', 'Dee Four'],
}

test('steps through the board, column by column', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Step Works')
  const board = await createBoard(page, 'Plumber', four)

  await page.getByRole('link', { name: 'Ben Two' }).click()
  await expectPerson(page, 'Ben Two', '2 of 4')
  await next(page).click()
  await next(page).click()
  await expectPerson(page, 'Dee Four', '4 of 4')
  await expect(page).toHaveTitle(/^Dee Four, Plumber/)
  // The end. The focus goes to the arrow that still works.
  await expect(next(page)).toBeDisabled()
  await expect(previous(page)).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expectPerson(page, 'Dee Four', '4 of 4')

  // Without a mouse, and with the focus staying on the arrow.
  await page.keyboard.press('Enter')
  await expectPerson(page, 'Cas Three', '3 of 4')
  await expect(previous(page)).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expectPerson(page, 'Ben Two', '2 of 4')
  await expect(previous(page)).toBeFocused()

  await page.goBack()
  await expectPerson(page, 'Cas Three', '3 of 4')
  await page.reload()
  await expectPerson(page, 'Cas Three', '3 of 4')

  // The list stays as it was, whatever happens to the person.
  await page.getByLabel('Stage').click()
  await page.getByRole('option', { name: 'Applied' }).click()
  await expect(page.getByText('Moved to Applied')).toBeVisible()
  await expectPerson(page, 'Cas Three', '3 of 4')
  await page.getByRole('button', { name: 'Reject…' }).click()
  // The keys belong to the dialog.
  await page.getByRole('dialog').getByRole('heading').click()
  await page.keyboard.press('ArrowRight')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Reject', exact: true })
    .click()
  await expect(
    page.getByRole('button', { name: 'Undo rejection' }),
  ).toBeVisible()
  await expectPerson(page, 'Cas Three', '3 of 4')
  await next(page).click()
  await expectPerson(page, 'Dee Four', '4 of 4')

  // Opening someone again starts a new list, in the board's order.
  await page.goto(board)
  await page.getByLabel('Order').selectOption('Newest first')
  await page.getByRole('link', { name: 'Ben Two' }).click()
  await expectPerson(page, 'Ben Two', '1 of 3')
  await expect(previous(page)).toBeDisabled()
  await page.keyboard.press('ArrowRight')
  await expectPerson(page, 'Ann One', '2 of 3')

  // A copied link has no list.
  const copy = await page.context().newPage()
  await copy.goto(page.url())
  await expect(copy.getByRole('button', { name: 'Reject…' })).toBeEnabled()
  await expect(copy.getByLabel('Add a note')).toBeVisible()
  await expect(stepper(copy)).toHaveCount(0)
  await copy.keyboard.press('ArrowRight')
  await expect(copy.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  await copy.goto('/dashboard/candidates')
  await copy.getByRole('link', { name: 'Ben Two' }).click()
  await copy.getByRole('link', { name: 'Plumber' }).click()
  await expect(copy.getByRole('button', { name: 'Reject…' })).toBeVisible()
  await expect(stepper(copy)).toHaveCount(0)
})

test('reaches people behind Show more, and follows the table', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Many People')
  const name = (n: number) => `Person ${String(n).padStart(2, '0')}`
  const board = await createBoard(page, 'Cook', {
    Applied: Array.from({ length: 52 }, (_, index) => name(index + 1)),
    Offer: ['Zoe Offer'],
  })
  await page.getByRole('link', { name: name(50) }).click()
  await expectPerson(page, name(50), '50 of 53')
  await next(page).click()
  await expectPerson(page, name(51), '51 of 53')
  await next(page).click()
  await next(page).click()
  await expectPerson(page, 'Zoe Offer', '53 of 53')

  // The table shows the newest first, 50 on a page.
  await page.goto(`${board}?view=table&stage=Applied`)
  await page.getByRole('link', { name: name(3) }).click()
  await expectPerson(page, name(3), '50 of 52')
  await next(page).click()
  await expectPerson(page, name(2), '51 of 52')
  await page.goto(`${board}?view=table&stage=Applied&page=2`)
  await page.getByRole('link', { name: name(2) }).click()
  await expectPerson(page, name(2), '51 of 52')

  await page.goto(`${board}?view=table&q=Person+1`)
  await page.getByRole('link', { name: name(19) }).click()
  await expectPerson(page, name(19), '1 of 10')
  await next(page).click()
  await expectPerson(page, name(18), '2 of 10')

  await page.goto(`${board}?view=table&q=zoe&status=active`)
  await page.getByRole('link', { name: 'Zoe Offer' }).click()
  await expectPerson(page, 'Zoe Offer', '1 of 1')
  await expect(previous(page)).toBeDisabled()
  await expect(next(page)).toBeDisabled()
})

test('keeps unsaved text, and leaves the arrow keys to forms', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Careful Co')
  await createBoard(page, 'Baker', four)
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expectPerson(page, 'Ann One', '1 of 4')

  let asked = 0
  let leave = false
  page.on('dialog', (dialog) => {
    asked++
    return leave ? dialog.accept() : dialog.dismiss()
  })
  const heading = page.getByRole('heading', { level: 1 })
  const note = page.getByLabel('Add a note')

  await note.fill('Good questions')
  await page.keyboard.press('ArrowRight')
  await page.getByLabel('Stage').focus()
  await page.keyboard.press('ArrowRight')
  await heading.click()
  for (const key of ['Shift', 'Control', 'Alt', 'Meta']) {
    // Alt and Meta with an arrow are the browser's own Back and Forward.
    await heading.dispatchEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      [`${key === 'Control' ? 'ctrl' : key.toLowerCase()}Key`]: true,
    })
  }
  await page.getByRole('button', { name: 'Mention' }).click()
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  expect(asked).toBe(0)

  // Staying keeps the text.
  await next(page).click()
  expect(asked).toBe(1)
  await heading.click()
  await page.keyboard.press('ArrowRight')
  expect(asked).toBe(2)
  await expectPerson(page, 'Ann One', '1 of 4')
  await expect(note).toHaveValue('Good questions')

  // Nothing is asked after saving.
  await page.getByRole('button', { name: 'Add note' }).click()
  await expect(note).toHaveValue('')
  await page.getByLabel('Yes', { exact: true }).check()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByLabel('Strong yes')).toBeChecked()
  await next(page).click()
  expect(asked).toBe(3)
  await page.getByLabel('Comment').fill('Knows bread ')
  await page.getByRole('button', { name: 'Save evaluation' }).click()
  await expect(page.getByText('Olga Owner: Strong yes')).toBeVisible()
  await next(page).click()
  await expectPerson(page, 'Ben Two', '2 of 4')
  expect(asked).toBe(3)
  await previous(page).click()
  await expectPerson(page, 'Ann One', '1 of 4')

  // A note being edited. Leaving empties the forms.
  await page.getByRole('button', { name: 'Edit note' }).click()
  const edit = page.getByRole('textbox', { name: 'Edit note' })
  await edit.fill('Changed')
  leave = true
  await next(page).click()
  await expectPerson(page, 'Ben Two', '2 of 4')
  expect(asked).toBe(4)
  await expect(note).toHaveValue('')
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0)
})

test('quick steps on a slow connection add up', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Slow Lines')
  await createBoard(page, 'Driver', four)
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expectPerson(page, 'Ann One', '1 of 4')
  // Longer than it takes for "Loading…" to replace the page.
  await page.route('**/_serverFn/**', async (route) => {
    await new Promise((done) => setTimeout(done, 1500))
    await route.continue()
  })
  await next(page).click()
  await next(page).click()
  await expectPerson(page, 'Ann One', '1 of 4')
  await expect(page.getByText('Loading…')).toBeVisible()
  await expectPerson(page, 'Cas Three', '3 of 4')
  await expect(next(page)).toBeFocused()
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('fits a phone, and has no accessibility problems axe can find', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Small Screens')
  await createBoard(
    page,
    'Senior Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamter for the Night Shift',
    four,
  )
  await page.getByRole('link', { name: 'Ben Two' }).click()
  await expectPerson(page, 'Ben Two', '2 of 4')
  await page.setViewportSize({ width: 375, height: 700 })
  await expect(previous(page)).toBeInViewport({ ratio: 1 })
  await expect(next(page)).toBeInViewport({ ratio: 1 })
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true)
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(violations).toEqual([])
})
