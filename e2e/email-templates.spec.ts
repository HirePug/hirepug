import type { Locator, Page } from '@playwright/test'
import {
  createDraft,
  expect,
  holdSending,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const sizes = [
  { width: 1280, height: 720 },
  { width: 375, height: 667 },
]
const long = 'Wolfe'.repeat(16)
const names = ['First', 'Two', 'Three', 'Four', 'Middle', 'Six', long, 'Last']
const own =
  'A job can send another template instead. Choose it on the job\'s "Application form" tab.'
const inUse =
  'Sailor uses this as its confirmation email. Choose another one there first.'

const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const link = (page: Page, name: string) =>
  page.getByRole('link', { name, exact: true })
const add = (page: Page) => link(page, 'Add template')
const undo = (page: Page) => button(page, 'Undo')
const note = (page: Page) => page.locator('[data-table-note] [role=status] > *')

/** Opens a page once React is ready. */
const open = (page: Page, path: string) =>
  page.goto(path, { waitUntil: 'networkidle' })

const addTemplates = (company: string, list = names) =>
  queryDatabase(
    'open',
    `insert into email_template (organization_id, kind, name, subject, body, created_at)
     select id, 'custom', t.name, 'Hi', 'Hi', now() + at * interval '1 second'
     from organization, unnest(string_to_array($2, ',')) with ordinality as t (name, at)
     where organization.name = $1`,
    [company, list.join()],
  )

/** Lets the company's only job send this template, or its usual one. */
const useForJob = (company: string, name: string) =>
  queryDatabase(
    'open',
    `update job set confirmation_template_id =
       (select t.id from email_template t
        where t.organization_id = job.organization_id and t.name = $2)
     from organization
     where organization.id = job.organization_id and organization.name = $1`,
    [company, name],
  )

const deleteElsewhere = (company: string, name: string) =>
  queryDatabase(
    'open',
    `delete from email_template using organization
     where organization.id = organization_id and organization.name = $1
       and email_template.name = $2`,
    [company, name],
  )

/** Where things are on the screen. */
const places = (parts: Locator) =>
  parts.evaluateAll((nodes) =>
    nodes.map((node) => {
      const { x, y } = node.getBoundingClientRect()
      return [x, y]
    }),
  )
const scrolled = (page: Page) => page.evaluate(() => window.scrollY)
const toEnd = (page: Page) =>
  page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))

const expectNoSidewaysScroll = async (page: Page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0)

/** The control with the focus is there, and not behind the note. */
const expectFocusInSight = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(() => {
        const box = document.querySelector('[data-table-note]')!
        const at = document.activeElement!
        const { top, bottom } = at.getBoundingClientRect()
        if (box.contains(at)) return 'in the note'
        // The browser scrolls by whole pixels.
        return top > -1 && bottom < box.getBoundingClientRect().top + 1
          ? 'above the note'
          : `${at.textContent}: ${top} to ${bottom}`
      }),
    )
    .toMatch(/^(in|above) the note$/)

for (const viewport of sizes) {
  test(`the answer to "Delete" is in sight on a long list, ${viewport.width} wide`, async ({
    page,
  }) => {
    test.slow()
    const company = `Sighted Letters ${viewport.width}`
    await signUpWithCompany(page, 'Olga Owner', company)
    await createDraft(page, 'Sailor', 'Sail')
    // HirePug adds its own when someone first opens the list.
    await open(page, '/settings/templates')
    await addTemplates(company)
    await page.setViewportSize(viewport)
    await open(page, '/settings/templates')
    const rows = page.locator('[data-item]')

    for (const name of ['First', 'Middle', long, 'Last']) {
      await useForJob(company, name)
      const press = button(page, `Delete ${name}`)
      await press.scrollIntoViewIfNeeded()
      const before = await places(rows)
      await press.click()
      await expect(note(page)).toHaveText(inUse)
      await expect(note(page)).toBeInViewport({ ratio: 1 })
      expect(await places(rows)).toEqual(before)
      await expectNoSidewaysScroll(page)
    }

    // By keyboard, through the whole list and back.
    await page.evaluate(() => window.scrollTo(0, 0))
    await link(page, 'Edit Application received').focus()
    while (!(await add(page).evaluate((at) => at.matches(':focus')))) {
      await page.keyboard.press('Tab')
      await expectFocusInSight(page)
    }
    const first = link(page, 'Edit Application received')
    while (!(await first.evaluate((at) => at.matches(':focus')))) {
      await page.keyboard.press('Shift+Tab')
      await expectFocusInSight(page)
    }

    await useForJob(company, '')
    for (const name of ['First', 'Middle', long, 'Last']) {
      await button(page, `Delete ${name}`).click()
      await expect(note(page)).toContainText(`${name} deleted.`)
      await expect(button(page, `Delete ${name}`)).toHaveCount(0)
      await expect(note(page)).toBeInViewport({ ratio: 1 })
      await expectNoSidewaysScroll(page)
    }

    // At the end of the list it has its place below the button.
    await toEnd(page)
    const end = (await add(page).boundingBox())!
    const box = (await note(page).boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(end.y + end.height)
    expect(box.x).toBeCloseTo(end.x)
  })
}

test('the focus after "Delete" goes to where the list goes on', async ({
  page,
}) => {
  test.slow()
  const company = 'Focused Letters'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createDraft(page, 'Sailor', 'Sail')
  await open(page, '/settings/templates')
  await addTemplates(company)
  await open(page, '/settings/templates')

  // A second press before the answer changes nothing.
  let held = await holdSending(page)
  await button(page, 'Delete Two').press('Enter')
  await page.keyboard.press('Enter')
  held.release()
  await expect(undo(page)).toBeFocused()
  await expect(note(page)).toContainText('Two deleted.')
  await page.keyboard.press('Enter')
  await expect(link(page, 'Edit Two')).toBeFocused()

  await useForJob(company, 'Three')
  await button(page, 'Delete Three').press('Enter')
  await expect(note(page)).toHaveText(inUse)
  await expect(button(page, 'Delete Three')).toBeFocused()
  await expectFocusInSight(page)

  // In Safari, a click on a button leaves the focus on nothing. The page would
  // scroll to show the button.
  held = await holdSending(page)
  await button(page, 'Delete Three').click()
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  const reloaded = page.waitForResponse(
    (answer) =>
      answer.url().includes('/_serverFn/') &&
      answer.request().method() === 'GET',
  )
  held.release()
  await reloaded
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)))
  await expect(page.locator('body')).toBeFocused()

  await deleteElsewhere(company, 'Four')
  await button(page, 'Delete Four').press('Enter')
  await expect(note(page)).toHaveText('This template cannot be deleted.')
  await expect(button(page, 'Delete Four')).toHaveCount(0)
  await expect(add(page)).toBeFocused()

  held = await holdSending(page)
  await button(page, 'Delete Six').press('Enter')
  await link(page, 'Edit First').focus()
  held.release()
  await expect(note(page)).toContainText('Six deleted.')
  await expect(button(page, 'Delete Six')).toHaveCount(0)
  // The focus would move in a timeout after the list is there.
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)))
  await expect(link(page, 'Edit First')).toBeFocused()

  // Without a connection.
  await page.context().setOffline(true)
  await undo(page).press('Enter')
  await expect(note(page)).toContainText('HirePug could not be reached.')
  await expect(undo(page)).toBeFocused()
  await page.context().setOffline(false)
  await page.keyboard.press('Enter')
  await expect(link(page, 'Edit Six')).toBeFocused()

  // The next template comes under the pointer, or is behind "Undo".
  await button(page, 'Delete First').dblclick()
  await expect(note(page)).toContainText('First deleted.')
  await undo(page).dblclick()
  await expect(link(page, 'Edit First')).toBeVisible()
  await expect(page).toHaveURL(/\/settings\/templates$/)
  await expect(link(page, 'Edit Middle')).toBeVisible()
})

test('a template whose file is gone cannot be brought back', async ({
  page,
}) => {
  const company = 'Expired Letters'
  await signUpWithCompany(page, 'Olga Owner', company)
  await open(page, '/settings/templates')
  await add(page).click()
  await page.getByLabel('Template name').fill('Visit')
  await page.getByLabel('Subject').fill('Your visit')
  await page.getByRole('textbox', { name: 'Message' }).fill('Hi')
  const chooser = page.waitForEvent('filechooser')
  await button(page, 'Add files').click()
  await (
    await chooser
  ).setFiles({
    name: 'map.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7'),
  })
  await button(page, 'Save template').click()
  await button(page, 'Delete Visit').press('Enter')
  await expect(undo(page)).toBeFocused()
  // What the nightly clean-up leaves after a day.
  await queryDatabase(
    'open',
    `with taken as (
       delete from email_template_file using organization
       where organization.id = organization_id and organization.name = $1
       returning file_id
     )
     delete from file using taken where file.id = file_id`,
    [company],
  )
  await page.keyboard.press('Enter')
  await expect(note(page)).toHaveText(
    "Visit can't be brought back, because map.pdf is no longer there.",
  )
  await expect(undo(page)).toHaveCount(0)
  await expect(add(page)).toBeFocused()
  await expect(page.getByText('Remove it from the list.')).toHaveCount(0)
})

test('a menu that is disabled looks like it', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Faded Letters')
  await createDraft(page, 'Sailor', 'Sail')
  await page.route('**/_serverFn/**', async (route) => {
    const answer = await route.fetch()
    const text = await answer.text()
    return text.includes('We got your application')
      ? route.abort()
      : route.fulfill({ response: answer, body: text })
  })
  await link(page, 'Application form').click()
  const menu = page.getByLabel('Template', { exact: true })
  await expect(menu).toBeDisabled()
  await expect(menu).toHaveCSS('opacity', '0.5')
  await expect(menu).toHaveCSS('cursor', 'not-allowed')
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await page.reload()
  await expect(menu).toBeEnabled()
  await expect(menu).toHaveCSS('opacity', '1')
  await expect(menu).not.toHaveCSS('cursor', 'not-allowed')
})

for (const [when, baseURL, sent] of [
  ['on a plan', 'http://localhost:3100', 'Sent as soon as someone applies'],
  ['during a trial', 'http://localhost:3105', /^Not sent during your trial\./],
] as const) {
  test.describe(when, () => {
    test.use({ baseURL })
    test('the templates say that a job can send another one', async ({
      page,
    }) => {
      await signUpWithCompany(page, 'Olga Owner', 'Honest Letters')
      await open(page, '/settings/templates')
      await expect(page.getByText(sent)).toBeVisible()
      await expect(page.getByText(own, { exact: true })).toHaveCount(1)
      for (const text of [
        'Pick one of these when you write to a candidate.',
        'A job can also send one of your own as its confirmation email.',
      ])
        await expect(page.getByText(text, { exact: true })).toBeVisible()
      await link(page, 'Edit Application received').click()
      await expect(page.getByLabel('Subject')).toBeVisible()
      await expect(page.getByText(sent)).toBeVisible()
      await expect(page.getByText(own, { exact: true })).toBeVisible()
      await button(page, 'All templates').click()
      await link(page, 'Edit Rejection').click()
      await expect(page.getByLabel('Subject')).toBeVisible()
      await expect(page.getByText(own)).toHaveCount(0)
    })
  })
}

test('the buttons of a template stay where they are, and "Discard" keeps the focus there', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Steady Letters')
  await open(page, '/settings/templates')
  await link(page, 'Edit Blank').click()
  const message = page.getByRole('textbox', { name: 'Message' })
  await page.getByLabel('Subject').fill('Changed')
  const buttons = page.getByRole('button', {
    name: /^(Save template|Discard|Send me a test)$/,
  })
  /** Types without scrolling to the field, and waits until it is drawn: nobody
   * sees or types two texts within one picture of the screen. */
  const type = (text: string) =>
    message.evaluate(async (field: HTMLTextAreaElement, value) => {
      field.focus({ preventScroll: true })
      field.setSelectionRange(0, field.value.length)
      const at = window.scrollY
      document.execCommand('insertText', false, value)
      window.scrollTo(0, at)
      await new Promise((drawn) =>
        requestAnimationFrame(() => requestAnimationFrame(drawn)),
      )
    }, text)
  const problem = page.getByText(/^HirePug can't fill in/)

  for (const viewport of sizes) {
    await page.setViewportSize(viewport)
    await type('Hi [nme]')
    await expect(problem).toBeVisible()
    await toEnd(page)
    const before = await places(buttons)
    expect(before).toHaveLength(3)
    for (const text of [
      'Hi [first name]',
      'Hi [nme]',
      `Hi [${'nme '.repeat(30)}]`,
      'Hi [first name]',
    ]) {
      await type(text)
      await expect(problem).toHaveCount(text.includes('nme') ? 1 : 0)
      expect(await places(buttons)).toEqual(before)
    }
  }

  const at = await scrolled(page)
  await button(page, 'Discard').focus()
  await page.keyboard.press('Enter')
  await expect(button(page, 'Discard')).toHaveCount(0)
  expect(await scrolled(page)).toBe(at)
  const bar = page.locator('main [tabindex="-1"]:focus')
  await expect(bar).toHaveCSS('outline-style', 'solid')
  await page.keyboard.press('Tab')
  await expect(button(page, 'Send me a test')).toBeFocused()
  // A click beside the buttons does not find something to focus there.
  await expect(bar).toHaveCount(0)
  await expect(page.locator('main div[tabindex="-1"]')).toHaveCount(0)
})

test('"Discard" keeps the focus at the bar of every settings page', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tidy Letters')
  const discard = async () => {
    await button(page, 'Discard').press('Enter')
    await expect(button(page, 'Discard')).toHaveCount(0)
    await page.keyboard.press('Shift+Tab')
  }
  await open(page, '/settings/organization')
  await page.getByLabel('Company name').fill('Other')
  await discard()
  await expect(page.getByLabel('Website')).toBeFocused()

  await open(page, '/settings/privacy')
  await page.getByRole('radio').last().check()
  await discard()
  await expect(page.getByRole('radio').first()).toBeFocused()

  await open(page, '/settings/careers')
  const fields = page.locator('main textarea')
  await fields.first().fill('Other')
  // The last control before the bar, whatever it is.
  const last = await button(page, 'Save changes').evaluateHandle((save) =>
    [
      ...document.querySelectorAll<HTMLElement>(
        'main :is(a[href], button, input, select, textarea):not(:disabled)',
      ),
    ]
      .filter(
        (at) =>
          at.checkVisibility() &&
          at.tabIndex >= 0 &&
          at.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING,
      )
      .at(-1),
  )
  await discard()
  expect(await last.evaluate((at) => at === document.activeElement)).toBe(true)
})
