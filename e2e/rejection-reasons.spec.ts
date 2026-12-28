import type { Locator, Page } from '@playwright/test'
import {
  addCandidate,
  addTeammate,
  chooseReason,
  createDraft,
  expect,
  reasonField,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const row = (page: Page, name: string) =>
  page.getByRole('main').getByRole('listitem').filter({ hasText: name })
const active = (page: Page) =>
  page.getByRole('main').locator('ol [data-item] > span:first-of-type')
const problem = (page: Page) => page.getByRole('main').getByRole('alert')
// The last one: before it are "No reasons match" and what a teammate did.
const note = (page: Page) => page.getByRole('main').getByRole('status').last()
const news = (page: Page) =>
  page.getByRole('main').getByRole('status').filter({ hasText: 'Someone else' })

async function openReasons(page: Page) {
  await page.goto('/settings/rejection-reasons')
  // Enabled once React is ready.
  await expect(page.getByRole('button', { name: 'Add reason' })).toBeVisible()
  await expect(async () => {
    await page.getByRole('button', { name: 'Add reason' }).click()
    await page.getByRole('button', { name: 'Cancel' }).click({ timeout: 1000 })
  }).toPass()
}

async function addReason(page: Page, name: string) {
  await page.getByRole('button', { name: 'Add reason' }).click()
  await page.getByLabel('Name of the new reason').fill(name)
  await page.keyboard.press('Enter')
}

/** The reasons the open reject dialog offers. */
async function offered(page: Page) {
  await reasonField(page).click()
  await expect(page.getByRole('listbox')).toBeVisible()
  const names = await page.getByRole('option').allTextContents()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('listbox')).toHaveCount(0)
  return names
}

const defaults = [
  'Not enough experience',
  'Missing skills',
  'Salary expectations',
  'Location or availability',
  'Another candidate was chosen',
  'No response',
  'Other',
]

test('a new reason is used, counted, archived and restored', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Reasonable Co')
  await openReasons(page)
  await expect(active(page)).toHaveText(defaults)
  await addReason(page, ' No work permit ')
  await expect(note(page)).toContainText('No work permit added.')
  await expect(row(page, 'No work permit')).toContainText('In use: 0')

  await createDraft(page, 'Baker', 'Bread')
  await addCandidate(page, 'Rosa Rye')
  const application = page.url()
  await page.getByRole('button', { name: 'Reject…' }).click()
  await chooseReason(page, 'No work permit')
  await page.getByLabel('Details').fill('Asked twice')

  // Changed in the tab that the link opens, while this dialog stays open.
  const opened = page.waitForEvent('popup')
  await page.getByRole('link', { name: 'Edit in settings' }).click()
  const settings = await opened
  await openReasons(settings)
  await row(settings, 'No work permit')
    .getByRole('button', { name: 'Archive' })
    .click()
  await expect(note(settings)).toContainText('No work permit archived.')
  await expect(active(settings)).toHaveText(defaults)

  const reject = page.getByRole('button', { name: 'Reject', exact: true })
  await reject.click()
  await expect(
    page.getByText('"No work permit" is no longer in the list.'),
  ).toBeVisible()
  await expect(page.getByLabel('Details')).toHaveValue('Asked twice')

  await row(settings, 'No work permit')
    .getByRole('button', { name: 'Restore' })
    .click()
  await expect(note(settings)).toContainText('No work permit restored.')
  // What the browser does when someone comes back to a tab.
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
  await expect(
    page.getByText('"No work permit" is no longer in the list.'),
  ).toHaveCount(0)
  expect(await offered(page)).toEqual([
    'No reason',
    ...defaults,
    'No work permit',
  ])
  await expect(page.getByLabel('Details')).toHaveValue('Asked twice')
  await reject.click()
  await expect(
    page.getByRole('button', { name: 'Rejection reason: No work permit' }),
  ).toBeVisible()
  await expect(page.getByText('Asked twice', { exact: true })).toBeVisible()

  // The other tab still thinks that nobody has this reason.
  await row(settings, 'No work permit')
    .getByRole('button', { name: 'Delete' })
    .click()
  await expect(note(settings)).toContainText('You can archive it instead.')
  await expect(row(settings, 'No work permit')).toContainText('In use: 1')
  await expect(
    row(settings, 'No work permit').getByRole('button', { name: 'Delete' }),
  ).toHaveCount(0)

  // The new name shows on the application, but not in its timeline.
  await row(settings, 'No work permit')
    .getByRole('button', { name: 'Rename' })
    .click()
  await settings.getByLabel('New name for No work permit').fill('Visa')
  await settings.keyboard.press('Enter')
  await expect(note(settings)).toContainText('is now called Visa.')
  await page.reload()
  await expect(
    page.getByRole('button', { name: 'Rejection reason: Visa' }),
  ).toBeVisible()
  await expect(
    page.getByText('rejected Rosa Rye: No work permit: Asked twice'),
  ).toBeVisible()

  await page.getByRole('button', { name: 'Re-qualify' }).click()
  await expect(page.getByRole('button', { name: 'Reject…' })).toBeVisible()
  await settings.reload()
  await expect(row(settings, 'Visa')).toContainText('In use: 0')
  expect(page.url()).toBe(application)
})

test('names are checked, and a search narrows the list', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tidy Lists')
  await openReasons(page)
  const input = page.getByLabel('Name of the new reason')
  await addReason(page, '  ')
  await expect(problem(page)).toHaveText('Give the reason a name.')
  await expect(input).toHaveAttribute('aria-invalid', 'true')
  await expect(input).toHaveAccessibleDescription('Give the reason a name.')
  await expect(note(page)).toBeEmpty()
  await input.fill('x'.repeat(61))
  await input.press('Enter')
  await expect(problem(page)).toHaveText('Use at most 60 characters.')
  await input.fill('missing SKILLS')
  // With the button, which is disabled while saving. The focus comes back.
  await page.getByRole('button', { name: 'Add reason' }).click()
  await expect(problem(page)).toHaveText(
    'There is already a reason called "Missing skills".',
  )
  await expect(input).toHaveValue('missing SKILLS')
  await expect(input).toBeFocused()
  await expect(note(page)).toBeEmpty()

  // Changing another row leaves the name alone, and can be undone.
  await page.getByRole('button', { name: 'Archive Other' }).click()
  await expect(note(page)).toContainText('Other archived.')
  await expect(input).toHaveValue('missing SKILLS')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(active(page)).toHaveText(defaults)
  await expect(input).toHaveValue('missing SKILLS')
  await input.press('Escape')

  const search = page.getByLabel('Search reasons')
  await search.fill('SAL')
  await expect(active(page)).toHaveText(['Salary expectations'])
  await expect(
    page.getByRole('button', { name: 'Move Salary expectations up' }),
  ).toBeDisabled()
  await expect(page.getByTitle('Drag to reorder')).toHaveCount(0)
  await search.fill('xyz')
  await expect(page.getByText('No reasons match "xyz"')).toBeVisible()
  await page.getByRole('button', { name: 'Clear search' }).click()
  await expect(active(page)).toHaveText(defaults)
  await expect(search).toBeFocused()

  // A new name that does not match ends the search.
  await search.fill('sal')
  await expect(active(page)).toHaveText(['Salary expectations'])
  await page.getByRole('button', { name: 'Rename Salary' }).click()
  await page.getByLabel('New name for Salary expectations').fill('OTHER')
  await page.keyboard.press('Enter')
  await expect(problem(page)).toContainText('already a reason called "Other"')
  await page.getByLabel('New name for Salary expectations').fill('Pay')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: 'Rename Pay' })).toBeFocused()
  await expect(search).toHaveValue('')
})

test('the order is changed by dragging and with the keyboard', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Orderly Co')
  await openReasons(page)
  const handle = (name: string) => row(page, name).getByTitle('Drag to reorder')
  const middle = async (name: string) => {
    const box = (await handle(name).boundingBox())!
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }

  await handle('Not enough experience').scrollIntoViewIfNeeded()
  const from = await middle('Not enough experience')
  const to = await middle('Salary expectations')
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y + 10, { steps: 10 })
  await page.mouse.up()
  await expect(note(page)).toContainText(
    'Not enough experience moved to place 3 of 7.',
  )
  const dragged = [
    'Missing skills',
    'Salary expectations',
    'Not enough experience',
    ...defaults.slice(3),
  ]
  await expect(active(page)).toHaveText(dragged)
  // After undoing, the focus is on the row it was about.
  const undo = page.getByRole('button', { name: 'Undo' })
  const first = page.getByRole('button', { name: `Rename ${defaults[0]}` })
  await undo.click()
  await expect(active(page)).toHaveText(defaults)
  await expect(first).toBeFocused()
  for (const action of ['Archive', 'Delete']) {
    await page.getByRole('button', { name: `${action} ${defaults[0]}` }).click()
    await expect(undo).toBeFocused()
    await undo.click()
    await expect(active(page)).toHaveText(defaults)
    await expect(first).toBeFocused()
  }

  // Letting go right after the last move, before the page shows that move.
  const start = await middle(defaults[0]!)
  const end = await middle('Salary expectations')
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(start.x, start.y + 5)
  await handle(defaults[0]!).evaluate((element, y) => {
    for (const type of ['pointermove', 'pointerup']) {
      element.dispatchEvent(
        new PointerEvent(type, { bubbles: true, isPrimary: true, clientY: y }),
      )
    }
  }, end.y + 10)
  await page.mouse.up()
  await expect(note(page)).toContainText('moved to place 3 of 7.')
  await undo.click()
  await expect(active(page)).toHaveText(defaults)

  // The focus stays on the row, also where a button is no longer possible.
  const up = page.getByRole('button', { name: 'Move Salary expectations up' })
  await up.focus()
  await page.keyboard.press('Enter')
  await expect(note(page)).toContainText('moved to place 2 of 7.')
  await expect(up).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(note(page)).toContainText('moved to place 1 of 7.')
  await expect(
    page.getByRole('button', { name: 'Move Salary expectations down' }),
  ).toBeFocused()
  const sorted = [
    'Salary expectations',
    'Not enough experience',
    'Missing skills',
    ...defaults.slice(3),
  ]
  await page.reload()
  await expect(active(page)).toHaveText(sorted)

  await createDraft(page, 'Baker', 'Bread')
  await addCandidate(page, 'Rosa Rye')
  await page.getByRole('button', { name: 'Reject…' }).click()
  await expect.poll(() => offered(page)).toEqual(['No reason', ...sorted])
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('the list fits, and a finger can change the order', async ({ page }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Pocket Co')
    await openReasons(page)
    const width = await page.evaluate(
      () => document.documentElement.scrollWidth,
    )
    expect(width).toBe(390)

    // A refused name is explained between the field and the buttons.
    await addReason(page, 'other')
    await expect(problem(page)).toContainText('already a reason')
    const top = async (locator: Locator) => (await locator.boundingBox())!.y
    const input = page.getByLabel('Name of the new reason')
    const cancel = page.getByRole('button', { name: 'Cancel' })
    expect(await top(problem(page))).toBeGreaterThan(await top(input))
    expect(await top(problem(page))).toBeLessThan(await top(cancel))
    await cancel.click()

    const handles = page.getByTitle('Drag to reorder')
    await handles.nth(0).scrollIntoViewIfNeeded()
    const start = (await handles.nth(0).boundingBox())!
    const end = (await handles.nth(1).boundingBox())!
    const x = start.x + 22
    const cdp = await page.context().newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: y === undefined ? [] : [{ x, y }],
      })
    await touch('touchStart', start.y + 22)
    for (let step = 1; step <= 10; step++) {
      await touch(
        'touchMove',
        start.y + 22 + ((end.y - start.y + 20) * step) / 10,
      )
    }
    await touch('touchEnd')
    await expect(note(page)).toContainText(
      'Not enough experience moved to place 2 of 7.',
    )
  })
})

test('a slow save leaves the focus in a field that someone went to', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Slow Line')
  await openReasons(page)
  /** Holds the next changes until the returned function is called. */
  const hold = async () => {
    const { promise, resolve } = Promise.withResolvers<void>()
    await page.route('**/_serverFn/**', async (route) => {
      if (route.request().method() === 'POST') await promise
      await route.continue()
    })
    return resolve
  }
  await page.getByRole('button', { name: 'Rename Other' }).click()
  const field = page.getByLabel('New name for Other')
  let release = await hold()
  await page.getByRole('button', { name: 'Archive No response' }).click()
  await field.click()
  await field.fill('Something else')
  release()
  await expect(note(page)).toContainText('No response archived.')
  // Later than the focus would move.
  await page.waitForTimeout(300)
  await expect(field).toBeFocused()
  await expect(field).toHaveValue('Something else')

  const search = page.getByLabel('Search reasons')
  release = await hold()
  await page.getByRole('button', { name: 'Undo' }).click()
  await search.click()
  release()
  await expect(active(page)).toContainText(['No response'])
  await page.waitForTimeout(300)
  await expect(search).toBeFocused()

  // The field that is saved passes on the focus, also when it was left.
  release = await hold()
  await page.getByRole('button', { name: 'Save name' }).click()
  await field.click()
  release()
  await expect(
    page.getByRole('button', { name: 'Rename Something else' }),
  ).toBeFocused()

  // After "Cancel" too, once the button works again.
  await page.keyboard.press('Enter')
  release = await hold()
  await page.getByRole('button', { name: 'Archive No response' }).click()
  await page.getByRole('button', { name: 'Cancel' }).click()
  release()
  await expect(page.getByRole('button', { name: 'Undo' })).toBeFocused()
})

test.describe('in a small window', () => {
  test.use({ viewport: { width: 375, height: 560 } })

  test('the note makes room for a drag, and only a drop saves', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Steady Hands')
    await openReasons(page)
    await page.getByRole('button', { name: 'Archive Other' }).click()
    const undo = page.getByRole('button', { name: 'Undo' })
    await expect(undo).toBeFocused()
    const middle = async (name: string) => {
      const handle = row(page, name).getByTitle('Drag to reorder')
      const box = (await handle.boundingBox())!
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }
    await row(page, defaults[0]!).evaluate((element) =>
      element.scrollIntoView({ block: 'start' }),
    )
    await expect(undo).toBeInViewport({ ratio: 1 })
    const from = await middle(defaults[0]!)
    const to = await middle(defaults[1]!)
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(to.x, to.y + 10, { steps: 10 })
    await expect(note(page)).toContainText('Other archived.')
    await expect(note(page)).not.toBeInViewport()
    await page.mouse.up()
    await expect(note(page)).toContainText('moved to place 2 of 6.')
    await expect(undo).toBeInViewport({ ratio: 1 })

    let sent = 0
    page.on('request', (request) => {
      if (request.method() === 'POST') sent++
    })
    // Without moving the mouse, which is still where the row was dropped.
    for (const button of ['right', 'middle'] as const) {
      await page.mouse.down({ button })
      await page.mouse.up({ button })
      await page.waitForTimeout(300)
    }
    expect(sent).toBe(0)
    await undo.click()
    await expect(active(page)).toHaveText(defaults.slice(0, -1))
  })

  test('the focus and a refused name stay in sight', async ({ page }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Low Window')
    await openReasons(page)
    const atBottom = (locator: Locator) =>
      locator.evaluate((element) =>
        window.scrollBy(
          0,
          element.getBoundingClientRect().bottom + 8 - innerHeight,
        ),
      )
    const add = page.getByRole('button', { name: 'Add reason' })
    await addReason(page, 'No work permit')
    await expect(add).toBeFocused()
    await expect(add).toBeInViewport({ ratio: 1 })
    const box = (await add.boundingBox())!
    const { y } = (await note(page).boundingBox())!
    expect(box.y + box.height).toBeLessThanOrEqual(y)

    await add.click()
    const refused = async (field: Locator) => {
      await field.fill('missing skills')
      // Again with the same name, which gives the same message.
      for (let time = 0; time < 2; time++) {
        await atBottom(field)
        await field.press('Enter')
        await expect(problem(page)).toBeInViewport({ ratio: 1 })
        await expect(problem(page)).toContainText('already a reason')
        await expect(field).toBeFocused()
        await expect(field).toHaveValue('missing skills')
      }
      await field.press('Escape')
    }
    await refused(page.getByLabel('Name of the new reason'))
    await page.getByRole('button', { name: 'Rename Other' }).click()
    await refused(page.getByLabel('New name for Other'))
  })
})

test('rejecting works without any reasons, also in bulk', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'No Comment')
  await openReasons(page)
  for (const name of defaults.slice(1)) {
    await page.getByRole('button', { name: `Delete ${name}` }).click()
    await expect(note(page)).toContainText(`${name} deleted.`)
  }
  await page.getByRole('button', { name: `Archive ${defaults[0]}` }).click()
  await expect(page.getByText('No active reasons')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Archived' })).toBeVisible()
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(active(page)).toHaveText([defaults[0]!])
  await page.getByRole('button', { name: `Delete ${defaults[0]}` }).click()
  await expect(page.getByText('No rejection reasons yet')).toBeVisible()
  await page.reload()
  await expect(page.getByText('No rejection reasons yet')).toBeVisible()

  await createDraft(page, 'Baker', 'Bread')
  for (const name of ['Rosa Rye', 'Wanda Wheat', 'Otto Oat']) {
    await addCandidate(page, name)
    if (name === 'Rosa Rye') {
      await page.getByRole('button', { name: 'Reject…' }).click()
      expect(await offered(page)).toEqual(['No reason'])
      await page.getByRole('button', { name: 'Reject', exact: true }).click()
      await expect(page.getByText('Olga Owner rejected Rosa Rye')).toBeVisible()
    }
    await page.getByRole('link', { name: 'Baker' }).click()
  }
  await page
    .getByRole('group', { name: 'View' })
    .getByRole('button', { name: 'Table' })
    .click()
  await expect(page.getByRole('row', { name: 'Rosa Rye' })).toHaveCount(0)
  await page.getByRole('checkbox', { name: 'Select all on this page' }).check()
  await page.getByRole('button', { name: 'Reject…' }).click()
  await page.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(page.getByText('2 candidates rejected')).toBeVisible()
})

test('a member uses the reasons but cannot change them', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Members Reject')
  const member = await addTeammate(page, browser, 'Mia Mate')
  await openReasons(page)
  const sent = page.waitForRequest((request) => request.method() === 'POST')
  await addReason(page, 'From the owner')
  const request = await sent
  await expect(note(page)).toContainText('From the owner added.')

  // The same request, with another name and the member's own session.
  const {
    cookie: _,
    'x-page-person': __,
    ...headers
  } = await request.allHeaders()
  const response = await member.request.post(request.url(), {
    headers: Object.fromEntries(
      Object.entries(headers).filter(([name]) => !name.startsWith(':')),
    ),
    data: request.postData()!.replace('From the owner', 'From a member'),
  })
  expect(response.status()).toBe(403)
  expect(await response.text()).toContain('Only owners and admins can do this.')
  await page.reload()
  await expect(active(page)).toHaveText([...defaults, 'From the owner'])

  await createDraft(page, 'Baker', 'Bread')
  await addCandidate(page, 'Rosa Rye')
  await shareJobs('Members Reject')
  await member.goto(page.url())
  for (const [person, links] of [
    [page, 1],
    [member, 0],
  ] as const) {
    await person.getByRole('button', { name: 'Reject…' }).click()
    await expect.poll(() => offered(person)).toContain('From the owner')
    await expect(
      person.getByRole('link', { name: 'Edit in settings' }),
    ).toHaveCount(links)
  }
})

test('a teammate deletes a reason while it is renamed', async ({
  page,
  context,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Shared List')
  await openReasons(page)
  for (const name of ['A', 'B', 'C', 'D', 'E']) {
    await addReason(page, `Extra ${name}`)
    await expect(note(page)).toContainText(`Extra ${name} added.`)
  }
  const other = await context.newPage()
  await openReasons(other)
  const undo = page.getByRole('button', { name: 'Undo' })
  const field = page.getByLabel(/^New name for/)
  const press = (name: string) =>
    page.getByRole('button', { name, exact: true }).click()
  const deleteElsewhere = async (name: string) => {
    await other.getByRole('button', { name: `Delete ${name}` }).click()
    await expect(note(other)).toContainText(`${name} deleted.`)
  }
  /** What the browser does when someone comes back to a tab. */
  const comeBack = () =>
    page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
  /** Both messages are there, whichever came first. */
  const expectBoth = async (deleted: string, own: string) => {
    await expect(news(page)).toHaveText(`Someone else deleted "${deleted}".`)
    await expect(note(page)).toContainText(own)
    await expect(field).toHaveCount(0)
  }

  // The new name is refused.
  await press('Rename Extra A')
  await field.fill('Something else')
  await deleteElsewhere('Extra A')
  await page.keyboard.press('Enter')
  await expect(news(page)).toHaveText('Someone else deleted "Extra A".')
  await expect(note(page)).toBeEmpty()
  await expect(field).toHaveCount(0)
  await expect(problem(page)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Add reason' })).toBeFocused()
  // Something new takes the old news away.
  await press('Archive Missing skills')
  await expect(note(page)).toContainText('Missing skills archived.')
  await expect(news(page)).toHaveCount(0)
  await undo.click()
  await expect(row(page, 'Missing skills')).toContainText('Archive')

  // Another row is archived, which brings the news.
  await press('Rename Extra B')
  await deleteElsewhere('Extra B')
  await press('Archive Missing skills')
  await expectBoth('Extra B', 'Missing skills archived.')
  await expect(undo).toBeFocused()
  await undo.click()
  await expect(news(page)).toHaveCount(0)
  await expect(row(page, 'Missing skills')).toContainText('Archive')

  // The same with a deletion that is refused.
  await press('Rename Extra C')
  await deleteElsewhere('Extra C')
  await deleteElsewhere('No response')
  await press('Delete No response')
  await expectBoth('Extra C', 'This reason does not exist any more.')
  await expect(undo).toHaveCount(0)

  // An old error about the name goes with its field.
  await press('Rename Extra D')
  await expect(news(page)).toHaveCount(0)
  await field.fill('other')
  await page.keyboard.press('Enter')
  await expect(problem(page)).toContainText('already a reason called "Other"')
  await deleteElsewhere('Extra D')
  await press('Archive Missing skills')
  await expectBoth('Extra D', 'Missing skills archived.')
  await expect(page.getByText('already a reason called')).toHaveCount(0)
  await expect(undo).toBeFocused()
  await undo.click()
  await expect(row(page, 'Missing skills')).toContainText('Archive')

  // The news comes while the note of an earlier change is there.
  await press('Rename Extra E')
  await press('Archive Missing skills')
  await expect(note(page)).toContainText('Missing skills archived.')
  await expect(news(page)).toHaveCount(0)
  await expect(field).toHaveValue('Extra E')
  await deleteElsewhere('Extra E')
  await comeBack()
  await expectBoth('Extra E', 'Missing skills archived.')
  await expect(undo).toBeFocused()
  await undo.click()
  await expect(row(page, 'Missing skills')).toContainText('Archive')

  // And without any note.
  await press('Rename Salary expectations')
  await deleteElsewhere('Salary expectations')
  await comeBack()
  await expect(news(page)).toHaveText(
    'Someone else deleted "Salary expectations".',
  )
  await expect(note(page)).toBeEmpty()
  await expect(page.getByRole('button', { name: 'Add reason' })).toBeFocused()
  await press('Add reason')
  await expect(news(page)).toHaveCount(0)
})

test('Undo finds the old place in a list that a teammate changed', async ({
  page,
  context,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Old Places')
  const other = await context.newPage()
  await openReasons(other)
  for (const [action, gone] of [
    ['Archive', 'Missing skills'],
    ['Delete', 'Not enough experience'],
  ] as const) {
    await openReasons(page)
    const press = (tab: Page, name: string) =>
      tab.getByRole('button', { name, exact: true }).click()
    await press(other, `Delete ${gone}`)
    await expect(note(other)).toContainText(`${gone} deleted.`)
    const left = (await active(other).allTextContents()).map((name) =>
      name.trim(),
    )
    // The first time the row above is gone, then every row above it.
    const name = action === 'Archive' ? 'Salary expectations' : left[0]!
    await expect(row(page, gone)).toBeVisible()
    await press(page, `${action} ${name}`)
    await expect(row(page, gone)).toHaveCount(0)
    await press(page, 'Undo')
    await expect(active(page)).toHaveText(left)
    await page.reload()
    await expect(active(page)).toHaveText(left)
  }
})

const changedElsewhere =
  'Someone else changed this list, so this was not saved. The list now shows theirs.'

test('an Undo refused because the list has changed loses its button', async ({
  page,
  context,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Changed Lists')
  const other = await context.newPage()
  await openReasons(other)
  await openReasons(page)
  const undo = page.getByRole('button', { name: 'Undo' })
  const control = (name: string) =>
    page.getByRole('button', { name, exact: true })

  await control('Move Missing skills down').click()
  await expect(note(page)).toContainText('Missing skills moved to place 3')
  await addReason(other, 'No work permit')
  await expect(note(other)).toContainText('No work permit added.')
  await undo.click()
  await expect(note(page)).toHaveText(changedElsewhere)
  await expect(undo).toHaveCount(0)
  await expect(active(page)).toContainText(['No work permit'])
  await expect(control('Rename Missing skills')).toBeFocused()

  // The reason itself is gone.
  await control('Move Missing skills up').click()
  await expect(note(page)).toContainText('Missing skills moved to place 2')
  await other.getByRole('button', { name: 'Delete Missing skills' }).click()
  await expect(note(other)).toContainText('Missing skills deleted.')
  await undo.click()
  await expect(note(page)).toHaveText(changedElsewhere)
  await expect(undo).toHaveCount(0)
  await expect(control('Add reason')).toBeFocused()

  // A move is refused in the same way.
  await addReason(other, 'Moved away')
  await expect(note(other)).toContainText('Moved away added.')
  await control('Move Salary expectations down').click()
  await expect(note(page)).toHaveText(changedElsewhere)
  await expect(undo).toHaveCount(0)
  await expect(active(page)).toContainText(['Moved away'])
})

test('a search typed during a save stays', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Slow Search')
  await openReasons(page)
  const search = page.getByLabel('Search reasons')
  const hold = async () => {
    const { promise, resolve } = Promise.withResolvers<void>()
    await page.route('**/_serverFn/**', async (route) => {
      if (route.request().method() === 'POST') await promise
      await route.continue()
    })
    return resolve
  }
  const searchSalary = async () => {
    await search.fill('salary')
    await expect(active(page)).toHaveText(['Salary expectations'])
  }
  const expectKept = async (message: string) => {
    await expect(note(page)).toContainText(message)
    // Later than the focus would move.
    await page.waitForTimeout(300)
    await expect(search).toHaveValue('skills')
    await expect(search).toBeFocused()
    await expect(active(page)).toHaveText(['Missing skills'])
  }
  for (const cancels of [true, false]) {
    const name = `Extra ${cancels}`
    // One that was there before is cleared, as the new reason would not show.
    await searchSalary()
    let release = await hold()
    await addReason(page, name)
    release()
    await expect(note(page)).toContainText(`${name} added.`)
    await expect(search).toHaveValue('')

    await searchSalary()
    release = await hold()
    await addReason(page, `${name} too`)
    if (cancels) await page.getByRole('button', { name: 'Cancel' }).click()
    await search.fill('skills')
    release()
    await expectKept(`${name} too added.`)

    await search.fill('')
    await page.getByRole('button', { name: `Rename ${name} too` }).click()
    await page.getByLabel(`New name for ${name} too`).fill(`${name} new`)
    release = await hold()
    await page.keyboard.press('Enter')
    if (cancels) await page.getByRole('button', { name: 'Cancel' }).click()
    await search.fill('skills')
    release()
    await expectKept(`is now called ${name} new.`)
    await page.unroute('**/_serverFn/**')
  }
})

test('rejecting works when the reasons cannot be loaded', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Bad Line')
  await createDraft(page, 'Baker', 'Bread')
  await addCandidate(page, 'Rosa Rye')
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'GET' ? route.abort() : route.continue(),
  )
  await page.getByRole('button', { name: 'Reject…' }).click()
  await expect(page.getByText('Loading the reasons…')).toBeVisible()
  // After a few more attempts.
  await expect(page.getByText('The reasons could not be loaded.')).toBeVisible({
    timeout: 15_000,
  })
  await page.unroute('**/_serverFn/**')
  await page.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(page.getByText('Olga Owner rejected Rosa Rye')).toBeVisible()
})
