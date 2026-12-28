import type { Locator } from '@playwright/test'
import {
  createBoard,
  createDraft,
  expect,
  expectConfirmedFocus,
  openTab,
  queryDatabase,
  signUpWithCompany,
  test,
  uniqueEmail,
  watchFocus,
} from './fixtures.ts'

const widths = [1280, 375]

/** With the keyboard alone. */
async function confirm(button: Locator, label: string) {
  await button.press('Enter')
  await button
    .page()
    .getByRole('alertdialog')
    .getByRole('button', { name: label, exact: true })
    .press('Enter')
}

const addMembers = (company: string, names: string[]) =>
  queryDatabase(
    'open',
    `with person as (
       insert into "user" (name, email)
       select name, $3 || name || '@example.com'
       from unnest(string_to_array($2, ',')) as name
       returning id
     )
     insert into member (organization_id, user_id, role)
     select organization.id, person.id, 'member' from organization, person
     where organization.name = $1`,
    [company, names.join(','), uniqueEmail('').split('@')[0]!],
  )

test('the focus stays in the list of members after removing one', async ({
  page,
}) => {
  const company = 'Members Leaving'
  await signUpWithCompany(page, 'Olga Owner', company)
  await addMembers(company, ['Ann', 'Bob', 'Cat', 'Dan'])
  await watchFocus(page)
  await page.goto('/settings/team', { waitUntil: 'networkidle' })
  const members = page.getByRole('table', { name: 'Members' })
  const remove = (name: string) =>
    page.getByRole('button', { name: `Remove ${name}` })

  // Cancel, Escape and a failure leave the row, and the focus on its button.
  const dialog = page.getByRole('alertdialog')
  await remove('Ann').press('Enter')
  await dialog.getByRole('button', { name: 'Cancel' }).press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(remove('Ann')).toBeFocused()
  await remove('Ann').press('Enter')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(remove('Ann')).toBeFocused()
  await page.route('**/organization/remove-member', (route) => route.abort())
  await confirm(remove('Ann'), 'Remove')
  await expect(
    page.locator('[data-sonner-toast][data-type=error]'),
  ).toHaveCount(1)
  await expect(dialog).toHaveCount(0)
  await expect(remove('Ann')).toBeFocused()
  await page.unroute('**/organization/remove-member')

  for (const [width, removed, faster] of [
    [1280, 'Ann', 'Bob'],
    [375, 'Cat', 'Dan'],
  ] as const) {
    await page.setViewportSize({ width, height: 600 })
    await confirm(remove(removed), 'Remove')
    await expect(remove(removed)).toHaveCount(0)
    await expectConfirmedFocus(members)

    // A colleague was faster.
    await queryDatabase(
      'open',
      `delete from member using "user", organization
       where "user".id = user_id and organization.id = organization_id
         and organization.name = $1 and "user".name = $2`,
      [company, faster],
    )
    await confirm(remove(faster), 'Remove')
    await expect(remove(faster)).toHaveCount(0)
    await expect(page.getByText(`${faster} was removed`)).toHaveCount(0)
    await expectConfirmedFocus(members)
  }
})

test('the focus stays beside an interview or a note that is gone', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Notes Leaving')
  await createBoard(page, 'Potter', { Applied: ['Ann One'] })
  await watchFocus(page)
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  const id = page.url().split('/').at(-1)!
  const interviews = page.locator('#interviews')
  const notes = page.getByRole('tabpanel', { name: 'Notes' })

  for (const width of widths) {
    await page.setViewportSize({ width, height: 600 })
    await queryDatabase(
      'open',
      `with planned as (
         insert into interview
           (organization_id, application_id, starts_at, duration_minutes, time_zone)
         select organization_id, id, now() + interval '1 day', 30, 'UTC'
         from application where id = $1
       )
       insert into note (organization_id, application_id, author_id, body)
       select application.organization_id, application.id, user_id, body
       from application join member using (organization_id),
         unnest(array['First', 'Second']) as body
       where application.id = $1`,
      [id],
    )
    await page.reload({ waitUntil: 'networkidle' })

    const cancel = interviews.getByRole('button', { name: 'Cancel interview' })
    await confirm(cancel, 'Cancel interview')
    await expect(cancel).toHaveCount(0)
    await expectConfirmedFocus(
      interviews.locator('li:focus').filter({ hasText: 'Canceled' }),
    )

    await openTab(page, 'Notes')
    const deletes = notes.getByRole('button', { name: 'Delete note' })
    await confirm(deletes.first(), 'Delete')
    await expect(deletes).toHaveCount(1)
    await expectConfirmedFocus(notes.getByRole('list'))
    // The next Tab goes on from there.
    await page.keyboard.press('Tab')
    await expect(notes.getByRole('button', { name: 'Edit note' })).toBeFocused()

    await confirm(deletes, 'Delete')
    await expect(notes.getByText('No notes yet.')).toBeVisible()
    await expectConfirmedFocus(notes.locator(':focus'))
    await page.keyboard.press('Tab')
    await expect(notes.getByRole('switch')).toBeFocused()
  }
})

test('the focus stays beside a question that is gone', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Questions Leaving')
  await createDraft(page, 'Cook', 'Food')
  const job = new URL(page.url()).pathname.split('/')[3]!
  await watchFocus(page)

  for (const width of widths) {
    await page.setViewportSize({ width, height: 600 })
    await queryDatabase(
      'open',
      `insert into job_question
         (organization_id, job_id, label, type, required, position)
       select organization_id, id, label, 'short_text', false, place
       from job, unnest(array['Why us?', 'Why now?'])
         with ordinality as new (label, place)
       where id = $1`,
      [job],
    )
    await page.goto(`/dashboard/jobs/${job}/form`, { waitUntil: 'networkidle' })
    const questions = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Your questions' }) })
    const remove = (label: string) =>
      page.getByRole('button', { name: `Delete: ${label}` })

    await confirm(remove('Why us?'), 'Delete')
    await expect(remove('Why us?')).toHaveCount(0)
    await expect(page.getByText('Question deleted.')).toBeVisible()
    await expectConfirmedFocus(questions.getByRole('list'))

    await confirm(remove('Why now?'), 'Delete')
    await expect(remove('Why now?')).toHaveCount(0)
    await expectConfirmedFocus(questions.locator(':focus'))
    await page.keyboard.press('Tab')
    await expect(
      page.getByRole('button', { name: 'Add question' }),
    ).toBeFocused()
  }
})

test('removing someone in the hiring team dialog focuses its title', async ({
  page,
}) => {
  const company = 'Title Focus'
  await signUpWithCompany(page, 'Olga Owner', company)
  await addMembers(company, ['Mia'])
  await createDraft(page, 'Cook', 'Food')
  await queryDatabase(
    'open',
    `insert into job_member (organization_id, job_id, user_id, role)
     select job.organization_id, job.id, "user".id, 'full_access'
     from job join organization on organization.id = organization_id
     join member on member.organization_id = organization.id
     join "user" on "user".id = member.user_id
     where organization.name = $1 and "user".name = 'Mia'`,
    [company],
  )
  await page.reload({ waitUntil: 'networkidle' })
  await page.getByRole('button', { name: /^Hiring team of / }).click()
  const remove = page.getByRole('button', { name: 'Remove Mia' })
  await confirm(remove, 'Remove')
  await expect(remove).toHaveCount(0)
  await expect(
    page.getByRole('heading', { name: 'Hiring team', exact: true }),
  ).toBeFocused()
})
