import {
  addCandidate,
  addTeammate,
  createDraft,
  expect,
  openTab,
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
  await expect(dialog.getByText('Email is not set up')).toBeVisible()
  await dialog.getByLabel('Template').selectOption('Interview invitation')
  await expect(message).toHaveValue(/^Hi Petra,/)
  await message.fill('Hi Petra, are you free?')
  await dialog.getByRole('button', { name: 'Send email' }).click()
  const entry = page
    .getByRole('group')
    .filter({ hasText: 'Olga Owner sent an email: Your interview for Printer' })
  await entry.click()
  await expect(entry).toContainText('Hi Petra, are you free?')
  // Without reloading the page.
  await expect(entry.getByText('Sending')).toHaveCount(0, { timeout: 10_000 })
  await openTab(page, 'Emails')
  await expect(entry).toBeVisible()
  await entry.click()
  await expect(entry).toContainText('Hi Petra, are you free?')

  await page.getByRole('button', { name: 'Reject…' }).click()
  await dialog.getByLabel('Send rejection email').check()
  await dialog.getByRole('button', { name: 'Next: write email' }).click()
  await expect(message).toHaveValue(/^Dear \[first name\]/)
  await dialog.getByRole('button', { name: 'Reject and send' }).click()
  // The tab stays open, and only has the emails.
  const emails = page.getByRole('tabpanel', { name: 'Emails' })
  await expect(emails.getByRole('listitem')).toHaveCount(2)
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

  await page.getByRole('button', { name: 'Add interview' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Date', { exact: true }).fill('2099-01-05')
  await dialog.getByLabel('Start time').fill('10:00')
  await dialog.getByLabel('Mia Mate').check()
  const tell = dialog.getByLabel(/^Email the candidate/)
  await expect(tell).not.toBeChecked()
  await tell.check()
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(
    page.getByText('Olga Owner sent an email: Your interview for Clerk'),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(tell).toBeChecked()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Cancel interview' }).click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Cancel interview' })
    .click()
  await expect(
    page.getByText('sent an email: Canceled: interview for Clerk'),
  ).toBeVisible()
  // Not those to Mia.
  await expect(
    page.getByRole('tabpanel', { name: 'Emails' }).getByRole('listitem'),
  ).toHaveCount(2)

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
