import type { Locator, Page } from '@playwright/test'
import {
  addTeammate,
  createDraft,
  expect,
  expectConfirmedFocus,
  fillSignUp,
  invite,
  newVisitor,
  queryDatabase,
  signIn,
  signUpWithCompany,
  test,
  uniqueEmail,
  watchFocus,
} from './fixtures.ts'

test('a founder creates a company and a new teammate joins it', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Ada Founder', 'Analytical Engines')
  await expect(
    page.getByRole('link', { name: 'Choose someone to interview' }),
  ).toBeVisible()
  const email = uniqueEmail('grace')
  const link = await invite(page, email)

  const teammate = await newVisitor(browser, baseURL)
  await teammate.goto(link)
  await expect(
    teammate.getByRole('heading', { name: 'Join Analytical Engines' }),
  ).toBeVisible()
  await teammate.getByRole('link', { name: 'Create an account' }).click()
  await expect(teammate.getByLabel('Work email')).toHaveValue(email)
  await fillSignUp(teammate, 'Grace Teammate')
  await teammate.getByRole('button', { name: 'Accept invitation' }).click()

  await expect(teammate).toHaveURL('/dashboard')
  await expect(teammate.getByText('Analytical Engines')).toBeVisible()

  await page.reload()
  await expect(page.getByRole('cell', { name: email })).toBeVisible()
  await expect(page.getByText('Pending invitations')).toHaveCount(0)

  await teammate.goto(link)
  await expect(
    teammate.getByText('This invitation does not work'),
  ).toBeVisible()
})

test('a member cannot open settings', async ({ page, browser }) => {
  await signUpWithCompany(page, 'Owner', 'Members Only')
  const member = await addTeammate(page, browser, 'Plain Member')

  await expect(member.getByRole('link', { name: 'Settings' })).toHaveCount(0)
  for (const path of [
    '/settings/team',
    '/settings/organization',
    '/settings/careers',
    '/settings/templates',
    '/settings/departments',
    '/settings/rejection-reasons',
    '/settings/sources',
    '/settings/tags',
    '/settings/stages',
    '/settings/scorecards',
    '/settings/event-templates',
  ]) {
    const response = await member.goto(path)
    expect(response?.status()).toBe(403)
    await expect(
      member.getByText('Only owners and admins can do this.'),
    ).toBeVisible()
  }
})

test('someone with an account joins a second company and switches', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'First Owner', 'First Company')
  const other = await newVisitor(browser, baseURL)
  const email = await signUpWithCompany(other, 'Second Owner', 'Second Company')

  await other.goto(await invite(page, email))
  await other.getByRole('button', { name: 'Accept invitation' }).click()
  const menu = other.getByRole('button', { name: /Switch organization/ })
  await expect(menu).toContainText('First Company')

  await menu.click()
  await other.getByRole('menuitem', { name: 'Second Company' }).click()
  await expect(menu).toContainText('Second Company')
  await other.goto('/settings/team')
  await expect(other.getByRole('cell', { name: email })).toBeVisible()
})

test('an owner changes a role, resends, revokes and removes', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Busy Team')
  const helper = await addTeammate(page, browser, 'Helper')

  await page.reload()
  await page.getByRole('combobox', { name: 'Role of Helper' }).click()
  await page.getByRole('option', { name: 'Admin' }).click()
  await expect(
    page.getByText('Helper is now Admin', { exact: true }),
  ).toBeVisible()
  await helper.goto('/settings/team')
  await expect(helper.getByText('Invite a teammate')).toBeVisible()
  await page.getByRole('combobox', { name: 'Role of Helper' }).click()
  await page.getByRole('option', { name: 'Member' }).click()
  await expect(
    page.getByText(
      'Helper is now Member. They now see only the jobs they are on.',
      { exact: true },
    ),
  ).toBeVisible()

  const pending = uniqueEmail('pending')
  const pendingLink = await invite(page, pending)
  await page
    .getByRole('button', { name: `Resend invitation to ${pending}` })
    .click()
  await expect(page.getByText('Invitation renewed')).toBeVisible()
  await page
    .getByRole('button', { name: `Revoke invitation for ${pending}` })
    .click()
  await page.getByRole('button', { name: 'Revoke', exact: true }).click()
  await expect(page.getByText('Invitation revoked')).toBeVisible()
  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto(pendingLink)
  await expect(visitor.getByText('This invitation does not work')).toBeVisible()

  await expect(
    page.getByText(
      'Members see the jobs they are on, and their role on each job decides what they can do. Admins can do everything on every job, and also manage the team and settings.',
    ),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Remove Helper' }).click()
  await expect(page.getByRole('alertdialog')).toContainText(
    'They lose access right away. Their notes and activity stay. An owner becomes the lead of the jobs they lead.',
  )
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(page.getByText('Helper was removed')).toBeVisible()
  await helper.goto('/dashboard')
  await expect(helper).toHaveURL('/create-organization')
})

test('a letter on a closed menu of roles changes nobody', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Owner', 'Stray Keys')
  await addTeammate(page, browser, 'Helper')
  await page.reload()
  const role = page.getByRole('combobox', { name: 'Role of Helper' })
  // Works once React is ready.
  await expect(async () => {
    await role.press('Enter')
    await expect(page.getByRole('option')).toHaveCount(3, { timeout: 1000 })
  }).toPass()
  await page.keyboard.press('Escape')
  await expect(role).toBeFocused()
  let sent = 0
  page.on('request', (request) => {
    if (request.method() === 'POST') sent++
  })
  await page.keyboard.press('a')
  await expect(role).toHaveText('Member')
  await page.waitForTimeout(300)
  expect(sent).toBe(0)
  await page.reload()
  await expect(role).toHaveText('Member')

  // Typing chooses in the open menu, and in a form that is not sent yet.
  await expect(async () => {
    await role.press('Enter')
    await expect(page.getByRole('option')).toHaveCount(3, { timeout: 1000 })
  }).toPass()
  await page.keyboard.press('a')
  await expect(page.getByRole('option', { name: 'Admin' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Helper is now Admin')).toBeVisible()
  const invited = page.getByRole('combobox', { name: 'Role', exact: true })
  await invited.press('a')
  await expect(invited).toHaveText('Admin')
})

test('signing out and in again returns to the requested page', async ({
  page,
}) => {
  const email = await signUpWithCompany(page, 'Owner', 'Round Trip')
  await page.getByRole('button', { name: 'Account menu' }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(page).toHaveURL('/sign-in')

  await signIn(page, email, 'wrong password')
  await expect(page.getByText('Invalid email or password')).toBeVisible()

  await page.goto('/settings/team')
  await expect(page).toHaveURL(/\/sign-in\?redirect=/)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill('correct horse battery')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL('/settings/team')
})

/** Adds pending invitations, each newer than the one before it. */
const addInvitations = (company: string, emails: string[], days = 5) =>
  queryDatabase(
    'open',
    `insert into invitation
       (organization_id, email, role, status, expires_at, created_at, inviter_id)
     select member.organization_id, email, 'member', 'pending',
       now() + $3::int * interval '1 day',
       clock_timestamp() + place * interval '1 millisecond', member.user_id
     from unnest(string_to_array($2, ',')) with ordinality as new (email, place),
       member join organization on organization.id = organization_id
     where organization.name = $1 and member.role = 'owner'`,
    [company, emails.join(','), String(days)],
  )

const revoke = (email: string) =>
  queryDatabase(
    'open',
    `update invitation set status = 'canceled' where email = $1`,
    [email],
  )

const invitationsOf = (email: string) =>
  queryDatabase<{ status: string; expires: string }>(
    'open',
    `select status, expires_at::text as expires from invitation
     where email = $1 order by created_at`,
    [email],
  )

const pendingTable = (page: Page) =>
  page.getByRole('table', { name: 'Pending invitations' })
const pendingRow = (page: Page, email: string) =>
  pendingTable(page).getByRole('row').filter({ hasText: email })
const resendTo = (page: Page, email: string) =>
  page.getByRole('button', { name: `Resend invitation to ${email}` })
const emailField = (page: Page) => page.getByLabel('Email')
const sendButton = (page: Page) =>
  page.getByRole('button', { name: 'Send invitation', exact: true })

const changed = (page: Page) =>
  page.getByText('The invitations have just changed. Try again.', {
    exact: true,
  })

/** The addresses of the invitations that the page has asked for. */
function countInvites(page: Page) {
  const sent: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/organization/invite-member')) {
      sent.push((request.postDataJSON() as { email: string }).email)
    }
  })
  return sent
}

/** Makes the owner of a company an admin. */
const demoteOwner = (company: string) =>
  queryDatabase(
    'open',
    `update member set role = 'admin' from organization
     where organization.id = organization_id and organization.name = $1`,
    [company],
  )

test('an invitation that is gone is not sent again', async ({ page }) => {
  const company = 'Revoked Meanwhile'
  await signUpWithCompany(page, 'Owner', company)
  const [ivy, ada, max, joined, other] = [
    uniqueEmail('ivy'),
    uniqueEmail('ada'),
    uniqueEmail('max'),
    uniqueEmail('joined'),
    uniqueEmail('other'),
  ]
  await addInvitations(company, [other, joined, ivy])
  await addInvitations(company, [ada, max], -1)
  await page.goto('/settings/team')
  await expect(sendButton(page)).toBeEnabled()
  const sent = countInvites(page)
  const gone = (email: string) =>
    page.getByText(
      `The invitation for ${email} was revoked or accepted in the meantime.`,
      { exact: true },
    )
  async function resend(email: string) {
    await resendTo(page, email).focus()
    await page.keyboard.press('Enter')
  }

  // One that worked, and one that had expired.
  for (const email of [ivy, ada]) {
    await expect(pendingRow(page, email)).toBeVisible()
    await revoke(email)
    await resend(email)
    await expect(gone(email)).toBeVisible()
    await expect(pendingRow(page, email)).toHaveCount(0)
    await expect(pendingTable(page)).toBeFocused()
    expect(await invitationsOf(email)).toMatchObject([{ status: 'canceled' }])
  }

  // A colleague has renewed it.
  await revoke(max)
  await addInvitations(company, [max])
  const before = await invitationsOf(max)
  await expect(pendingRow(page, max)).toContainText('Expired')
  await resend(max)
  await expect(
    page.getByText(
      `${max} also has a newer invitation. Resend that one, or revoke it first.`,
    ),
  ).toBeVisible()
  await expect(pendingRow(page, max)).toHaveCount(1)
  await expect(pendingRow(page, max)).not.toContainText('Expired')
  await expect(pendingTable(page)).toBeFocused()
  expect(await invitationsOf(max)).toEqual(before)

  await queryDatabase(
    'open',
    `with accepted as (
       update invitation set status = 'accepted' where email = $1
       returning organization_id, email
     ), person as (
       insert into "user" (name, email) select 'Jo Joined', email from accepted
       returning id
     )
     insert into member (organization_id, user_id, role)
     select organization_id, id, 'member' from accepted, person`,
    [joined],
  )
  await resend(joined)
  await expect(gone(joined)).toBeVisible()
  await expect(pendingRow(page, joined)).toHaveCount(0)
  await expect(
    page.getByRole('table', { name: 'Members' }).getByText('Jo Joined'),
  ).toBeVisible()

  // The last ones: no list is left.
  await revoke(max)
  await revoke(other)
  await resend(other)
  await expect(gone(other)).toBeVisible()
  await expect(pendingTable(page)).toHaveCount(0)
  await expect(emailField(page)).toBeFocused()
  expect(sent).toEqual([])
  await expect(page.getByText(/^Invitation (renewed|sent)/)).toHaveCount(0)
})

test('a second click after Resend does not hit another person', async ({
  page,
}) => {
  const company = 'Second Clicks'
  // All rows are on the screen.
  await page.setViewportSize({ width: 1280, height: 1000 })
  await signUpWithCompany(page, 'Owner', company)
  const [ann, bob, cat] = [
    uniqueEmail('ann'),
    uniqueEmail('bob'),
    uniqueEmail('cat'),
  ]
  await addInvitations(company, [ann, bob])
  await page.clock.install()
  await page.goto('/settings/team')
  // Once React is ready.
  await expect(sendButton(page)).toBeEnabled()
  // From here the page's time stands still, or a slow machine clicks too late.
  await page.clock.pauseAt(Date.now() + 60_000)
  async function waitFor(message: string) {
    const text = page.getByText(message).first()
    while (!(await text.isVisible())) await page.clock.runFor(20)
  }
  const sent = countInvites(page)
  const opacity = (button: Locator) =>
    button.evaluate((node) => Number(getComputedStyle(node).opacity))
  /** Whether the button is what a click at this place hits. */
  const isAt = async (button: Locator, { x, y }: { x: number; y: number }) => {
    const box = (await button.boundingBox())!
    return (
      x > box.x && x < box.x + box.width && y > box.y && y < box.y + box.height
    )
  }
  async function clickOn(button: Locator) {
    const box = (await button.boundingBox())!
    const place = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await page.mouse.click(place.x, place.y)
    return place
  }

  /** Clicks where the pointer still is, right after the message, and waits until
   * the buttons can be used again. */
  async function clickAgain(
    message: string,
    place: { x: number; y: number },
    under: Locator,
  ) {
    await waitFor(message)
    await page.mouse.click(place.x, place.y)
    expect(await isAt(under, place)).toBe(true)
    await expect.poll(() => opacity(under)).toBeLessThan(1)
    // Why it failed shows before the page has loaded the team again. Only after
    // that does the last second start.
    while ((await under.getAttribute('aria-disabled')) === 'true')
      await page.clock.runFor(20)
    await page.clock.runFor(1000)
    await expect.poll(() => opacity(under)).toBe(1)
  }

  // A new row above pushes the row of Bob to where the one of Ann was.
  await addInvitations(company, [cat])
  let place = await clickOn(resendTo(page, ann))
  await clickAgain('Invitation renewed', place, resendTo(page, bob))
  expect(sent).toEqual([ann])

  // The row of Bob goes away, and the one of Ann takes its place.
  await revoke(bob)
  place = await clickOn(resendTo(page, bob))
  await clickAgain('was revoked or accepted', place, resendTo(page, ann))
  expect(sent).toEqual([ann])

  // Then the mouse works again. The keyboard does not have to wait.
  await page.clock.runFor(5000)
  await expect(page.getByText('Invitation renewed')).toHaveCount(0)
  await page.mouse.click(place.x, place.y)
  await waitFor('Invitation renewed')
  await resendTo(page, cat).focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => sent).toEqual([ann, ann, cat])
})

test('people are invited one after the other', async ({ page }) => {
  const company = 'One By One'
  await signUpWithCompany(page, 'Owner', company)
  await page.goto('/settings/team')
  const send = sendButton(page)
  const [ann, bob, cat] = [
    uniqueEmail('ann'),
    uniqueEmail('bob'),
    uniqueEmail('cat'),
  ]
  await expect(send).toBeEnabled()
  await emailField(page).click()
  for (const [email, press] of [
    [ann, () => page.keyboard.press('Enter')],
    [bob, () => send.click()],
  ] as const) {
    await page.keyboard.type(email)
    await press()
    await expect(pendingRow(page, email)).toBeVisible()
    await expect(emailField(page)).toHaveValue('')
    await expect(emailField(page)).toBeFocused()
  }

  // Twice, also in capitals, and one that a colleague invited meanwhile.
  const alert = page.getByRole('main').getByRole('alert')
  await addInvitations(company, [cat])
  for (const email of [ann.toUpperCase(), cat]) {
    await emailField(page).fill(email)
    await send.click()
    await expect(alert).toHaveText(
      'This person already has an invitation. Resend it below, or revoke it first.',
    )
    await expect(emailField(page)).toHaveValue(email)
    await expect(emailField(page)).toBeFocused()
  }
  await expect(pendingRow(page, cat)).toBeVisible()

  // Who went elsewhere meanwhile stays there.
  let answer = () => {}
  const held = new Promise<void>((resolve) => (answer = resolve))
  await page.route('**/organization/invite-member', async (route) => {
    await held
    await route.continue()
  })
  const role = page.getByRole('combobox', { name: 'Role', exact: true })
  const dan = uniqueEmail('dan')
  await emailField(page).fill(dan)
  const request = page.waitForRequest('**/organization/invite-member')
  await page.keyboard.press('Enter')
  await request
  await role.focus()
  answer()
  await expect(pendingRow(page, dan)).toBeVisible()
  await expect(emailField(page)).toHaveValue('')
  await expect(send).toBeEnabled()
  await expect(role).toBeFocused()
})

test('on a phone, the buttons of an invitation are under its address', async ({
  page,
}) => {
  const company = 'Stacked Invites'
  await signUpWithCompany(page, 'Owner', company)
  await createDraft(page, 'Cook', 'Food')
  const job = new URL(page.url()).pathname.split('/')[3]!
  const [plain, reviewer, late] = [
    uniqueEmail('plain'),
    uniqueEmail('reviewer'),
    uniqueEmail('late'),
  ]
  const long = `${'wolfeschlegel'.repeat(4)}${uniqueEmail('x')}`
  await addInvitations(company, [plain, reviewer, long])
  await addInvitations(company, [late], -1)
  await queryDatabase(
    'open',
    `update invitation set job_id = $2, job_role = 'can_review' where email = $1`,
    [reviewer, job],
  )
  await page.goto('/settings/team')
  await expect(sendButton(page)).toBeEnabled()
  const table = pendingTable(page)

  for (const width of [375, 320]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(table.getByText('Email', { exact: true })).not.toBeInViewport()
    for (const node of [page.locator('html'), table.locator('..')]) {
      expect(
        await node.evaluate((e) => e.scrollWidth - e.clientWidth),
        `${width}px`,
      ).toBe(0)
    }
    await expect(table.getByRole('row')).toHaveCount(5)
    let end = 0
    for (const row of await table.getByRole('row').all()) {
      if (!(await row.getByRole('button').count())) continue
      const cells = await row.getByRole('cell').evaluateAll((all) =>
        all.map((one) => {
          const { top, bottom } = one.getBoundingClientRect()
          return { top: top + scrollY, bottom: bottom + scrollY }
        }),
      )
      expect(cells).toHaveLength(3)
      for (const { top, bottom } of cells) {
        expect(top).toBeGreaterThanOrEqual(end)
        end = bottom
      }
      for (const button of await row.getByRole('button').all()) {
        await button.scrollIntoViewIfNeeded()
        await expect(button).toBeInViewport({ ratio: 1 })
      }
    }
    await expect(pendingRow(page, reviewer)).toContainText('Can review on Cook')
    await expect(
      pendingRow(page, late).getByRole('button', { name: /^Copy/ }),
    ).toHaveCount(0)
    // The question fits as well.
    const ask = page.getByRole('button', {
      name: `Revoke invitation for ${long}`,
    })
    await ask.click()
    const dialog = page.getByRole('alertdialog')
    for (const name of ['Cancel', 'Revoke']) {
      await expect(
        dialog.getByRole('button', { name, exact: true }),
      ).toBeInViewport({ ratio: 1 })
    }
    expect(
      await dialog.evaluate((node) => node.scrollWidth - node.clientWidth),
      `${width}px`,
    ).toBe(0)
    await page.keyboard.press('Escape')
    await expect(ask).toBeFocused()
  }

  for (const width of [640, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(
      table.getByRole('columnheader', { name: 'Email' }),
    ).toBeVisible()
    const tops = await pendingRow(page, plain)
      .getByRole('cell')
      .evaluateAll((all) => all.map((one) => one.getBoundingClientRect().top))
    expect(new Set(tops).size, `${width}px`).toBe(1)
  }

  await page.setViewportSize({ width: 375, height: 800 })
  await resendTo(page, late).click()
  await expect(page.getByText('Invitation renewed')).toBeVisible()
  await expect(pendingRow(page, late)).not.toContainText('Expired')
  await expect(resendTo(page, late)).toBeFocused()
  await page
    .getByRole('button', { name: `Revoke invitation for ${plain}` })
    .press('Enter')
  await page.getByRole('button', { name: 'Revoke', exact: true }).click()
  // The open dialog hides the rows as well.
  await expect(page.getByText('Invitation revoked')).toBeVisible()
  await expect(pendingRow(page, plain)).toHaveCount(0)
  await revoke(reviewer)
  await resendTo(page, reviewer).press('Enter')
  await expect(pendingRow(page, reviewer)).toHaveCount(0)
  await expect(table).toBeFocused()
})

test('what is typed while an invitation is sent stays', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Next Address')
  await page.goto('/settings/team')
  await expect(sendButton(page)).toBeEnabled()
  let answer = () => {}
  let answered = Promise.resolve()
  await page.route('**/organization/invite-member', async (route) => {
    await answered
    await route.continue()
  })
  const [ann, bob] = [uniqueEmail('ann'), uniqueEmail('bob')]
  const role = page.getByRole('combobox', { name: 'Role', exact: true })
  async function send(email: string) {
    // Before the request, which is seen here before the route gets it.
    answered = new Promise((resolve) => (answer = resolve))
    await emailField(page).fill(email)
    const request = page.waitForRequest('**/organization/invite-member')
    await page.keyboard.press('Enter')
    return (await request).postDataJSON() as { email: string; role: string }
  }

  await send(ann)
  await role.press('Enter')
  await page.getByRole('option', { name: 'Admin' }).click()
  // The menu gives the focus back when it has closed.
  await expect(role).toBeFocused()
  await emailField(page).fill(bob)
  await page.keyboard.press('ArrowLeft')
  answer()
  await expect(
    page.getByText(
      'Invitation created. Copy the link below and share it yourself.',
      { exact: true },
    ),
  ).toBeVisible()
  await expect(sendButton(page)).toBeEnabled()
  await expect(emailField(page)).toHaveValue(bob)
  await expect(emailField(page)).toBeFocused()
  await expect(role).toHaveText('Admin')
  // The cursor is still before the last letter.
  await page.keyboard.press('Delete')
  await expect(emailField(page)).toHaveValue(bob.slice(0, -1))

  expect(await send(bob)).toMatchObject({ email: bob, role: 'admin' })
  answer()
  await expect(pendingRow(page, bob)).toContainText('Admin')
  await expect(emailField(page)).toHaveValue('')
  await expect(emailField(page)).toBeFocused()
})

test('the error about an invitation goes away with that invitation', async ({
  page,
}) => {
  const company = 'Old Refusal'
  await signUpWithCompany(page, 'Owner', company)
  const [ivy, bob, cat] = [
    uniqueEmail('ivy'),
    uniqueEmail('bob'),
    uniqueEmail('cat'),
  ]
  await addInvitations(company, [bob, ivy])
  await page.goto('/settings/team')
  await expect(sendButton(page)).toBeEnabled()
  const error = page.getByText(
    'This person already has an invitation. Resend it below, or revoke it first.',
    { exact: true },
  )
  async function refuse(email: string) {
    await emailField(page).fill(email)
    await page.keyboard.press('Enter')
    await expect(error).toBeVisible()
    await expect(sendButton(page)).toBeEnabled()
  }
  async function revokeWithButton(email: string) {
    await page
      .getByRole('button', { name: `Revoke invitation for ${email}` })
      .press('Enter')
    await page.getByRole('button', { name: 'Revoke', exact: true }).click()
    // The open dialog hides the rows as well.
    await expect(page.getByText('Invitation revoked').first()).toBeVisible()
  }
  const capitals = ivy.replace('ivy', 'Ivy')

  await refuse(capitals)
  // Someone else's, and one that fails.
  await resendTo(page, bob).press('Enter')
  await expect(page.getByText('Invitation renewed')).toBeVisible()
  await expect(error).toBeVisible()
  await page.route('**/organization/invite-member', (route) => route.abort())
  await resendTo(page, ivy).press('Enter')
  await expect(
    page.locator('[data-sonner-toast][data-type=error]'),
  ).toHaveCount(1)
  await expect(error).toBeVisible()
  await page.unroute('**/organization/invite-member')

  await resendTo(page, ivy).press('Enter')
  await expect(error).toHaveCount(0)
  await expect(pendingRow(page, ivy)).toBeVisible()
  await expect(emailField(page)).toHaveValue(capitals)

  // It leaves the screen together with the row.
  await refuse(ivy)
  await page.evaluate((email) => {
    const seen = new Set<string>()
    const look = () => {
      const { innerText } = document.querySelector('main')!
      seen.add(
        `${innerText.includes('Resend it below')} ${innerText.includes(email)}`,
      )
      requestAnimationFrame(look)
    }
    look()
    Object.assign(window, { seen })
  }, ivy)
  await revokeWithButton(ivy)
  await expect(pendingRow(page, ivy)).toHaveCount(0)
  await expect(error).toHaveCount(0)
  await expect
    .poll(() =>
      page.evaluate(() => [
        ...(window as unknown as { seen: Set<string> }).seen,
      ]),
    )
    .toEqual(['true true', 'false false'])
  await expect(emailField(page)).toHaveValue(ivy)
  await sendButton(page).click()
  await expect(pendingRow(page, ivy)).toBeVisible()

  // A colleague was faster.
  await refuse(capitals)
  await revoke(ivy)
  await resendTo(page, ivy).press('Enter')
  await expect(
    page.getByText(
      `The invitation for ${ivy} was revoked or accepted in the meantime.`,
    ),
  ).toBeVisible()
  await expect(error).toHaveCount(0)

  // The last one.
  await refuse(bob)
  await revokeWithButton(bob)
  await expect(pendingTable(page)).toHaveCount(0)
  await expect(error).toHaveCount(0)

  // The list that would show it cannot be loaded.
  await addInvitations(company, [cat])
  await page.route('**/_serverFn/**', (route) => route.abort())
  await emailField(page).fill(cat)
  await page.keyboard.press('Enter')
  await expect(changed(page)).toBeVisible()
  await expect(pendingTable(page)).toHaveCount(0)
  await expect(error).toHaveCount(0)
})

test('an invitation that a colleague revokes meanwhile can be sent again', async ({
  page,
}) => {
  const company = 'Faster Colleague'
  await signUpWithCompany(page, 'Owner', company)
  const [ivy, bob] = [uniqueEmail('ivy'), uniqueEmail('bob')]
  await addInvitations(company, [ivy, bob])
  await page.goto('/settings/team')
  await expect(sendButton(page)).toBeEnabled()
  // Between the refusal and the reload of the list.
  await page.route(
    '**/organization/invite-member',
    async (route) => {
      const response = await route.fetch()
      await revoke(ivy)
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  await emailField(page).fill(ivy)
  await page.keyboard.press('Enter')
  await expect(changed(page)).toBeVisible()
  await expect(page.getByText('Resend it below')).toHaveCount(0)
  await expect(pendingRow(page, ivy)).toHaveCount(0)
  await expect(emailField(page)).toHaveValue(ivy)
  await sendButton(page).click()
  await expect(pendingRow(page, ivy)).toBeVisible()
  await expect(changed(page)).toHaveCount(0)
})

test('after Revoke, the focus goes to what is left', async ({ page }) => {
  const company = 'Focus After Revoke'
  await signUpWithCompany(page, 'Owner', company)
  await watchFocus(page)
  const revokeButton = (email: string) =>
    page.getByRole('button', { name: `Revoke invitation for ${email}` })
  const confirming = page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Revoke' })
  for (const width of [1280, 375]) {
    const [ann, bob] = [uniqueEmail('ann'), uniqueEmail('bob')]
    await addInvitations(company, [ann, bob])
    await page.setViewportSize({ width, height: 600 })
    await page.goto('/settings/team')
    await expect(sendButton(page)).toBeEnabled()

    await revokeButton(ann).press('Enter')
    await expect(page.getByRole('alertdialog')).toContainText(
      'The link stops working.',
    )
    await confirming.press('Enter')
    await expect(pendingRow(page, ann)).toHaveCount(0)
    await expectConfirmedFocus(pendingTable(page))

    await revokeButton(bob).press('Enter')
    await confirming.press('Enter')
    await expect(pendingTable(page)).toHaveCount(0)
    await expectConfirmedFocus(emailField(page))
  }
})

test('after Resend finds the last invitation gone, the page stays', async ({
  page,
}) => {
  const company = 'Focus After Resend'
  await signUpWithCompany(page, 'Owner', company)
  // Enough people to have "Email" above the screen.
  await queryDatabase(
    'open',
    `with person as (
       insert into "user" (name, email)
       select 'Mate ' || at, $2 || at || '@example.com'
       from generate_series(1, 12) as at
       returning id
     )
     insert into member (organization_id, user_id, role)
     select organization.id, person.id, 'member' from organization, person
     where organization.name = $1`,
    [company, uniqueEmail('mate').split('@')[0]!],
  )
  await watchFocus(page)
  for (const width of [1280, 375]) {
    const ann = uniqueEmail('ann')
    await addInvitations(company, [ann])
    await page.setViewportSize({ width, height: 600 })
    await page.goto('/settings/team')
    await expect(sendButton(page)).toBeEnabled()
    await revoke(ann)
    await resendTo(page, ann).click()
    await expect(pendingTable(page)).toHaveCount(0)
    await expectConfirmedFocus(emailField(page))
  }
})

test('Revoke runs once, and leaves the focus of who went on', async ({
  page,
}) => {
  const company = 'Revoked Once'
  await signUpWithCompany(page, 'Owner', company)
  const [ann, bob] = [uniqueEmail('ann'), uniqueEmail('bob')]
  await addInvitations(company, [ann, bob])
  await page.goto('/settings/team')
  await expect(sendButton(page)).toBeEnabled()
  const address = '**/organization/cancel-invitation'
  let requests = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/organization/cancel-invitation')) requests++
  })
  const revokeButton = (email: string) =>
    page.getByRole('button', { name: `Revoke invitation for ${email}` })
  const dialog = page.getByRole('alertdialog')
  const confirming = dialog.getByRole('button', { name: 'Revoke' })

  // A failure can be tried again.
  await page.route(address, (route) => route.abort())
  await revokeButton(ann).click()
  await confirming.dblclick()
  await expect(
    page.locator('[data-sonner-toast][data-type=error]'),
  ).toHaveCount(1)
  await expect(dialog).toHaveCount(0)
  await expect(revokeButton(ann)).toBeFocused()
  expect(requests).toBe(1)
  await page.unroute(address)

  let answer = () => {}
  const held = new Promise<void>((resolve) => (answer = resolve))
  await page.route(address, async (route) => {
    await held
    await route.continue()
  })
  await revokeButton(ann).click()
  await confirming.dblclick()
  await expect(dialog).toHaveCount(0)
  await emailField(page).fill('someone')
  await page.keyboard.press('ArrowLeft')
  answer()
  await expect(pendingRow(page, ann)).toHaveCount(0)
  await expect(page.getByText('Invitation revoked')).toHaveCount(1)
  expect(requests).toBe(2)
  await expect(emailField(page)).toBeFocused()
  // The cursor is still before the last letter.
  await page.keyboard.press('Delete')
  await expect(emailField(page)).toHaveValue('someon')

  // Nor does a second Enter, or one right after Cancel.
  await revokeButton(bob).press('Enter')
  await dialog.getByRole('button', { name: 'Cancel' }).evaluate((cancel) => {
    const click = () => new MouseEvent('click', { bubbles: true })
    const action = cancel.nextElementSibling!
    cancel.dispatchEvent(click())
    setTimeout(() => action.dispatchEvent(click()), 50)
  })
  await expect(dialog).toHaveCount(0)
  await revokeButton(bob).press('Enter')
  await confirming.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await expect(pendingTable(page)).toHaveCount(0)
  expect(requests).toBe(3)
})

test('all buttons dim together in the pause after Resend', async ({ page }) => {
  const company = 'Even Dimming'
  await signUpWithCompany(page, 'Owner', company)
  const [ann, bob, cat, dan] = [
    uniqueEmail('ann'),
    uniqueEmail('bob'),
    uniqueEmail('cat'),
    uniqueEmail('dan'),
  ]
  await addInvitations(company, [ann, bob])
  await page.goto('/settings/team')
  await expect(sendButton(page)).toBeEnabled()

  // A quick answer, and one that comes after "Resend" has dimmed.
  for (const [added, wait] of [
    [cat, 0],
    [dan, 600],
  ] as const) {
    await addInvitations(company, [added])
    await page.route('**/_serverFn/**', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, wait))
      await route.continue()
    })
    // The opacities of each frame from the new list on, until all is back.
    const frames = page.evaluate(
      (email) =>
        new Promise<string[][]>((resolve) => {
          const all: string[][] = []
          const look = () => {
            const buttons = [
              ...document.querySelectorAll(
                '[aria-label="Pending invitations"] tbody button',
              ),
            ]
            const isNew = buttons.some((one) =>
              one.getAttribute('aria-label')!.endsWith(email),
            )
            if (isNew) {
              const now = buttons.map((one) => getComputedStyle(one).opacity)
              all.push([...new Set(now)])
              if (all.length > 9 && now.every((one) => one === '1')) {
                resolve(all)
                return
              }
            }
            requestAnimationFrame(look)
          }
          look()
        }),
      added,
    )
    await resendTo(page, ann).click()
    const seen = await frames
    expect(seen.filter((one) => one.length > 1)).toEqual([])
    expect(seen[0]).toEqual(['0.5'])
    await page.unroute('**/_serverFn/**')
  }
})

test('an admin is told about an invitation that only owners see', async ({
  page,
}) => {
  const company = 'Hidden Invites'
  await signUpWithCompany(page, 'Owner', company)
  await createDraft(page, 'Cook', 'Food')
  const job = new URL(page.url()).pathname
  const [owner, member] = [uniqueEmail('boss'), uniqueEmail('member')]
  await addInvitations(company, [owner, member])
  await queryDatabase(
    'open',
    `update invitation set role = 'owner' where email = $1`,
    [owner],
  )
  await demoteOwner(company)

  await page.goto('/settings/team')
  await expect(pendingRow(page, member)).toBeVisible()
  await expect(pendingRow(page, owner)).toHaveCount(0)
  await emailField(page).fill(owner)
  await sendButton(page).click()
  await expect(page.getByRole('main').getByRole('alert')).toHaveText(
    'This person already has an invitation, which only owners see. Ask an owner to revoke it first.',
  )
  await expect(emailField(page)).toHaveValue(owner)
  await expect(emailField(page)).toBeFocused()

  await page.goto(job)
  await page.getByRole('button', { name: /^Hiring team of / }).click()
  const dialog = page.getByRole('dialog', { name: 'Hiring team' })
  await dialog.getByRole('button', { name: 'Invite someone new' }).click()
  const alert = dialog.getByRole('alert')
  for (const [email, text, links] of [
    [
      owner,
      'This person already has an invitation, which only owners see. Add them to this job when they have joined, or ask an owner to revoke it first.',
      0,
    ],
    [
      member,
      'This person already has an invitation. Add them to this job when they have joined, or revoke it in Settings, Team first.',
      1,
    ],
  ] as const) {
    await emailField(page).fill(email)
    await page.keyboard.press('Enter')
    await expect(alert).toHaveText(text)
    await expect(alert.getByRole('link')).toHaveCount(links)
    await expect(emailField(page)).toHaveValue(email)
    await expect(emailField(page)).toBeFocused()
  }
})

test('a long company name ends in dots', async ({ page, browser, baseURL }) => {
  const long = 'w'.repeat(80)
  const other = await newVisitor(browser, baseURL)
  await signUpWithCompany(other, 'Other Owner', 'Other Long Name')
  const email = await signUpWithCompany(page, 'Owner', 'Long Name')
  const invitation = await invite(other, email)
  await queryDatabase(
    'open',
    `update organization set name = $1 where name = 'Long Name'`,
    [long],
  )

  async function expectFits(companies: number) {
    for (const width of [375, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      await page.goto('/dashboard')
      const sidebar = page.getByRole('complementary')
      const name = sidebar.getByText(long)
      await expect(name).toBeVisible()
      for (const box of [page.locator('html'), sidebar]) {
        expect(
          await box.evaluate((node) => node.scrollWidth - node.clientWidth),
          `${width}px`,
        ).toBe(0)
      }
      // Cut off, and inside the sidebar.
      expect(
        await name.evaluate((node) => {
          const { right } = node.getBoundingClientRect()
          const aside = node.closest('aside')!.getBoundingClientRect()
          return node.scrollWidth > node.clientWidth && right < aside.right
        }),
        `${width}px`,
      ).toBe(true)
      const account = sidebar.getByRole('button', { name: /account menu/ })
      await expect(account).toBeInViewport({ ratio: 1 })
      await expect(async () => {
        await account.click()
        await expect(
          page.getByRole('menuitem', { name: 'Sign out' }),
        ).toBeInViewport({ ratio: 1, timeout: 1000 })
      }).toPass()
      await page.keyboard.press('Escape')
      if (companies > 1) {
        await expect(switcher.locator('svg')).toBeInViewport({ ratio: 1 })
      }
    }
  }
  const switcher = page.getByRole('button', { name: /Switch organization/ })
  await expectFits(1)

  await page.goto(invitation)
  await page.getByRole('button', { name: 'Accept invitation' }).click()
  await expect(switcher).toContainText('Other Long Name')
  await switcher.click()
  await page.getByRole('menuitem', { name: long }).click()
  await expect(switcher).toContainText(long)
  await expectFits(2)
  await switcher.click()
  await page.getByRole('menuitem', { name: 'Other Long Name' }).click()
  await expect(switcher).toContainText('Other Long Name')
})
