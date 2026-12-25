import type { Page } from '@playwright/test'
import { activityTypes } from '#/lib/application.ts'
import {
  createBoard,
  expect,
  openTab,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const applicationId = (page: Page) => page.url().split('/').at(-1)!
const panel = (page: Page, name: string) =>
  page.getByRole('tabpanel', { name, exact: true })
const chosen = (page: Page) => page.getByRole('tab', { selected: true })

test('has tabs for the activity, the notes and the emails', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Three Tabs')
  await createBoard(page, 'Potter', { Applied: ['Ann One', 'Ben Two'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(
    page.getByRole('tablist', { name: 'Timeline' }).getByRole('tab'),
  ).toHaveText(['Activity', 'Notes', 'Emails'])
  await expect(chosen(page)).toHaveText('Activity')
  const note = page.getByLabel('Add a note')
  await expect(note).toHaveCount(1)
  await expect(note).toBeHidden()

  // With the keyboard alone. The arrow keys do not go to the next candidate.
  const address = page.url()
  await page.getByRole('button', { name: 'Add interview' }).focus()
  await page.keyboard.press('Tab')
  for (const name of ['Notes', 'Emails', 'Activity', 'Notes']) {
    await page.keyboard.press('ArrowRight')
    await expect(chosen(page)).toHaveText(name)
    await expect(chosen(page)).toBeFocused()
    await expect(chosen(page)).toHaveCSS('outline-style', 'solid')
    // Roles leave out what is hidden. These people have no activity.
    await expect(panel(page, name)).toHaveCount(1)
  }
  await page.keyboard.press('ArrowRight')
  await expect(panel(page, 'Emails')).toHaveText('No emails yet.')
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByText('No notes yet.')).toBeVisible()
  expect(page.url()).toBe(address)
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()

  for (const text of ['Older', 'Newer']) {
    await note.fill(text)
    await openTab(page, 'Activity')
    await openTab(page, 'Notes')
    await expect(note).toHaveValue(text)
    await page.getByRole('button', { name: 'Add note' }).click()
    await expect(note).toHaveValue('')
    await expect(chosen(page)).toHaveText('Notes')
    await expect(
      panel(page, 'Notes').getByRole('listitem').first(),
    ).toContainText(text)
  }
  await page.getByRole('button', { name: 'Delete note' }).first().click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Delete' })
    .click()
  await expect(page.getByText('Newer')).toHaveCount(0)
  await expect(page.getByText('Older')).toBeVisible()
  await openTab(page, 'Activity')
  await expect(page.getByText('Olga Owner added a note')).toHaveCount(2)
  await openTab(page, 'Notes')
  await page.reload()
  await expect(chosen(page)).toHaveText('Activity')
})

test('shows an icon per kind of event, and only emails to the candidate', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Many Events')
  await createBoard(page, 'Welder', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  const id = applicationId(page)
  await queryDatabase(
    'open',
    `insert into activity (organization_id, application_id, type, data, created_at)
     select organization_id, id, type,
       '{"startsAt": "2099-01-05T10:00:00Z", "from": {"name": "A"}, "to": {"name": "B"}}',
       now() - interval '1 day' - interval '1 minute' * position
     from application, unnest(string_to_array($2, ',')) with ordinality as t (type, position)
     where id = $1`,
    [id, activityTypes.join(',')],
  )
  const long = 'Donaudampfschifffahrtselektrizitätenhauptbetriebswerk'.repeat(3)
  await queryDatabase(
    'open',
    `insert into email_message
       (organization_id, application_id, to_candidate, "to", subject, body, status, created_at)
     select organization_id, id, to_candidate, 'someone@example.com', subject,
       'Hello Ann', t.status, now() - interval '1 hour' * position
     from application, (values
       (true, 'We got it', 'failed', 1),
       (true, $2, 'replaced', 2),
       (false, 'For the team', 'sent', 3)
     ) as t (to_candidate, subject, status, position)
     where id = $1`,
    [id, long],
  )
  await queryDatabase(
    'open',
    `insert into note (organization_id, application_id, body)
     select organization_id, id, $2 from application where id = $1`,
    [id, long],
  )
  await page.reload()

  // Emails and events in one list, the newest first.
  const entries = panel(page, 'Activity').getByRole('listitem')
  await expect(entries).toHaveCount(activityTypes.length + 2)
  await expect(entries.nth(0)).toContainText('Automatic email: We got it')
  await expect(entries.nth(1)).toContainText('Replaced by a newer email')
  await expect(entries.nth(2)).toContainText('Ann One applied')
  await expect(entries.nth(3)).toContainText('moved Ann One from A to B')
  // One email, and one of each kind of event.
  const icons = entries.locator('svg[aria-hidden=true]')
  await expect(icons).toHaveCount(activityTypes.length + 2)
  const drawings = await icons.evaluateAll((all) =>
    all.map((svg) => svg.innerHTML),
  )
  expect(new Set(drawings).size).toBe(activityTypes.length + 1)

  await openTab(page, 'Emails')
  const emails = panel(page, 'Emails').getByRole('listitem')
  await expect(emails).toHaveCount(2)
  await expect(emails.nth(0)).toContainText('Automatic email: We got it')
  await expect(emails.nth(0)).toContainText('Not delivered')
  await expect(emails.nth(0).getByText('Hello Ann')).toBeHidden()
  await emails.nth(0).getByRole('group').click()
  await expect(emails.nth(0).getByText('Hello Ann')).toBeVisible()

  await page.setViewportSize({ width: 375, height: 700 })
  for (const name of ['Activity', 'Notes', 'Emails'] as const) {
    await openTab(page, name)
    await expect(page.getByRole('tab', { name })).toBeInViewport({ ratio: 1 })
    await expect(panel(page, name)).toBeVisible()
    // Long words wrap: nothing sticks out of its tab.
    expect(
      await panel(page, name).evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true)
  }
})
