import {
  addCandidate,
  addTeammate,
  composer,
  createDraft,
  expect,
  openTab,
  queryDatabase,
  recordedEmails,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

test('the team edits templates, and writes to and rejects candidates', async ({
  page,
}) => {
  const owner = await signUpWithCompany(page, 'Olga Owner', 'Letter Press')
  await page.goto('/settings/templates')
  await page.getByRole('link', { name: 'Edit Rejection' }).click()
  const message = page.getByRole('textbox', { name: 'Message' })
  await message.fill('Dear [first_name]')
  await expect(
    page.getByText("HirePug can't fill in [first_name]."),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Save template' }),
  ).toBeDisabled()
  await message.fill('Dear [first name],\nno thanks.')
  // Nobody applied yet, so the preview uses made-up details.
  await expect(page.getByRole('region', { name: 'Preview' })).toContainText(
    'Dear Ada',
  )
  await page.getByRole('button', { name: 'Save template' }).click()
  await expect(page.getByText('Rejection saved')).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Delete Rejection' }),
  ).toHaveCount(0)

  await page.goto('/dashboard')
  await createDraft(page, 'Printer', 'Ink')
  const email = await addCandidate(page, 'Petra Paper')
  await page.getByRole('button', { name: 'Send email' }).click()
  const dialog = page.getByRole('dialog')
  // Nobody should believe that an email went out when it did not.
  await expect(composer(page).getByText('Email is not set up')).toBeVisible()
  await composer(page)
    .getByLabel('Template')
    .selectOption('Interview invitation')
  await expect(message).toHaveValue(/^Hi Petra,/)
  await message.fill('Hi Petra, are you free?')
  await composer(page).getByRole('button', { name: 'Send' }).click()
  const emails = page.getByRole('tabpanel', { name: 'Emails' })
  const sent = emails.getByRole('listitem')
  await expect(sent).toHaveCount(1)
  await expect(sent).toContainText('Olga Owner')
  await expect(sent).toContainText('Your interview for Printer')
  await expect(sent).toContainText('Hi Petra, are you free?')
  // Without reloading the page.
  await expect(sent.getByText('Sending')).toHaveCount(0, { timeout: 10_000 })
  await openTab(page, 'Activity')
  await expect(
    page.getByText('Olga Owner sent an email: Your interview for Printer'),
  ).toBeVisible()
  await expect(page.getByText('are you free?')).toBeHidden()
  await openTab(page, 'Emails')

  await page.getByRole('button', { name: 'Reject…' }).click()
  await dialog.getByLabel('Send rejection email').check()
  await dialog.getByRole('button', { name: 'Next: write email' }).click()
  await expect(message).toHaveValue(/^Dear \[first name\]/)
  await dialog.getByRole('button', { name: 'Reject and send' }).click()
  // The tab stays open, and only has the emails.
  await expect(sent).toHaveCount(2)
  await expect(page.getByText('Olga Owner rejected Petra')).toHaveCount(0)
  await openTab(page, 'Activity')
  await expect(page.getByText('Olga Owner rejected Petra')).toBeVisible()
  await expect(async () => {
    expect(await recordedEmails(email)).toMatchObject([
      { status: 'sent', body: 'Dear Petra,\nno thanks.' },
      { status: 'sent', body: 'Hi Petra, are you free?' },
    ])
  }).toPass()
  // Nobody writes to the team about people it added itself.
  expect(await recordedEmails(owner)).toEqual([])
})

test('mentions and interviews reach teammates, who choose their emails', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Busy Inbox')
  const mate = await addTeammate(page, browser, 'Mia Mate')
  await createDraft(page, 'Clerk', 'Sort')
  await shareJobs('Busy Inbox')
  const candidate = await addCandidate(page, 'Carl Case')

  await openTab(page, 'Notes')
  await page.getByLabel('Add a note').fill('What do you think?')
  await page.getByRole('button', { name: 'Mention' }).click()
  await page.getByRole('menuitem', { name: 'Mia Mate' }).click()
  await expect(page.getByLabel('Add a note')).toHaveValue(
    'What do you think? @Mia Mate ',
  )
  await expect(page.getByLabel('Add a note')).toBeFocused()
  await page.getByRole('button', { name: 'Add note' }).click()
  await expect(page.getByText('Note saved')).toBeVisible()
  await openTab(page, 'Emails')
  const inTab = page
    .getByRole('tabpanel', { name: 'Emails' })
    .getByRole('listitem')

  await page.getByRole('button', { name: 'Add interview' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Date', { exact: true }).fill('2099-01-05')
  await dialog.getByLabel('Start time').fill('10:00')
  await dialog.getByLabel('Mia Mate').check()
  const tell = dialog.getByLabel(/^Email the candidate/)
  await expect(tell).not.toBeChecked()
  await tell.check()
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(inTab).toContainText(['Your interview for Clerk'])
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(tell).toBeChecked()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Cancel interview' }).click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Cancel interview' })
    .click()
  // The latest at the bottom, and not those to Mia.
  await expect(inTab).toContainText([
    'Your interview for Clerk',
    'Canceled: interview for Clerk',
  ])

  const subjects = async (to: string) =>
    (await recordedEmails(to)).map((row) => row.subject)
  expect(await subjects(candidate)).toEqual([
    'Canceled: interview for Clerk at Busy Inbox',
    'Your interview for Clerk',
  ])
  await mate.getByRole('button', { name: 'Account menu' }).click()
  const address = await mate
    .getByRole('menu')
    .getByText('@example.com')
    .innerText()
  expect(await subjects(address)).toEqual([
    'Canceled: Interview with Carl Case for Clerk',
    'Interview with Carl Case for Clerk',
    'Olga Owner mentioned you in a note about Carl Case',
  ])

  await mate.getByRole('menuitem', { name: 'Email notifications' }).click()
  await mate.getByLabel('Once a day, in one email').click()
  await expect(mate.getByText('Changes saved')).toBeVisible()
  await mate.reload()
  await expect(mate.getByLabel('Once a day, in one email')).toBeChecked()
  const atOnce = mate.getByLabel(
    'At once, for each new application to your jobs',
  )
  // Works once React is ready.
  await expect(async () => {
    await atOnce.click()
    await expect(mate.getByText('Changes saved')).toBeVisible({ timeout: 1000 })
  }).toPass()
  await mate.reload()
  await expect(atOnce).toBeChecked()
})

test('a note mentions the hiring team or everyone', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Group Mail')
  await createDraft(page, 'Clerk', 'Sort')
  // More people than fit a phone, the last with one long word as their name.
  const long = 'Wolfeschlegelsteinhausenbergerdorffvor'
  const mates = await queryDatabase<{ name: string; email: string }>(
    'open',
    `with person as (
       insert into "user" (name, email)
       select name, gen_random_uuid() || '@example.com'
       from unnest(string_to_array($2, ',')) as name
       returning id, name, email
     ), joined as (
       insert into member (organization_id, user_id, role, created_at)
       select organization.id, person.id, 'admin',
         now() + interval '1 minute' * length(person.name)
       from organization, person where organization.name = $1
     )
     select name, email from person`,
    [
      'Group Mail',
      [...Array.from('ABCDEFGHIJKLMN', (c) => `${c} Mate`), long].join(','),
    ],
  )
  await shareJobs('Group Mail')
  const boss = mates.pop()!
  await queryDatabase(
    'open',
    `delete from job_member using "user"
     where "user".id = user_id and email = $1`,
    [boss.email],
  )
  await addCandidate(page, 'Carl Case')

  await openTab(page, 'Notes')
  const text = page.getByLabel('Add a note')
  const mention = page.getByRole('button', { name: 'Mention' })
  const items = page.getByRole('menuitem')
  await text.fill('Please look')
  await mention.click()
  await expect(items.nth(0)).toHaveAccessibleName(
    "@team This job's hiring team",
  )
  await expect(items.nth(1)).toHaveAccessibleName(
    '@everyone The hiring team, owners and admins',
  )
  await expect(items.nth(2)).toHaveText('Olga Owner')
  await items.nth(0).click()
  await expect(text).toHaveValue('Please look @team ')
  await expect(text).toBeFocused()
  await page.getByRole('button', { name: 'Add note' }).click()
  await expect(page.getByText('Note saved')).toBeVisible()
  const subject = 'Olga Owner mentioned you in a note about Carl Case'
  expect(await recordedEmails(mates[0]!.email)).toMatchObject([
    { subject, body: 'Please look @team' },
  ])
  expect(await recordedEmails(boss.email)).toEqual([])

  // Editing one of two notes. The cursor starts after its text.
  await text.fill('Second one')
  await page.getByRole('button', { name: 'Add note' }).click()
  await expect(text).toHaveValue('')
  const second = page
    .getByRole('tabpanel', { name: 'Notes' })
    .getByRole('listitem')
    .filter({ hasText: 'Second one' })
    .getByRole('button', { name: 'Edit note' })
  const form = page.getByRole('textbox', { name: 'Edit note' })
  await second.click()
  await expect(form).toBeFocused()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await items.filter({ hasText: 'Olga Owner' }).click()
  await expect(form).toHaveValue('Second one @Olga Owner ')
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(form).toHaveCount(0)
  await expect(second).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(form).toBeFocused()
  await page.keyboard.type(', really')
  await expect(form).toHaveValue('Second one, really')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Second one, really')).toBeVisible()
  await expect(second).toBeFocused()

  // Editing it, with the keyboard and on a phone.
  await page.setViewportSize({ width: 375, height: 700 })
  await page.getByRole('button', { name: 'Edit note' }).last().click()
  const edited = page.getByRole('textbox', { name: 'Edit note' })
  await edited.press('ControlOrMeta+a')
  await mention.last().press('Enter')
  await expect(items.nth(0)).toBeFocused()
  for (const item of [items.nth(0), items.nth(1)]) {
    await expect(item).toBeInViewport({ ratio: 1 })
  }
  await page.keyboard.press('End')
  await expect(items.last()).toHaveText(long)
  await expect(items.last()).toBeFocused()
  await expect(items.last()).toBeInViewport({ ratio: 1 })
  expect(
    await page
      .getByRole('menu')
      .evaluate((menu) => menu.scrollWidth <= menu.clientWidth),
  ).toBe(true)
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true)
  // The focus moves a moment after each key.
  await page.keyboard.press('Home')
  await expect(items.nth(0)).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(items.nth(1)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(edited).toHaveValue('@everyone ')
  await expect(edited).toBeFocused()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(edited).toHaveCount(0)
  expect(await recordedEmails(boss.email)).toMatchObject([
    { subject, body: '@everyone' },
  ])
  expect(await recordedEmails(mates[0]!.email)).toHaveLength(1)
})
