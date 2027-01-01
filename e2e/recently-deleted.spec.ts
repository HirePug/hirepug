import type { Page } from '@playwright/test'
import {
  addCandidate,
  addTeammate,
  createDraft,
  expect,
  holdSending,
  openTab,
  queryDatabase,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const path = '/dashboard/candidates/deleted'

const list = (page: Page) =>
  page.getByRole('list', { name: 'Recently deleted' }).getByRole('listitem')
const restore = (page: Page, name: string) =>
  page.getByRole('button', { name: `Restore ${name}`, exact: true })
const title = (page: Page) =>
  page.getByRole('heading', { name: 'Recently deleted' })

/** People in Recently deleted, the first one deleted last. */
const addDeleted = (
  company: string,
  names: string[],
  server: 'open' | 'billing' = 'open',
) =>
  queryDatabase(
    server,
    `insert into candidate
       (organization_id, full_name, email, deleted_at)
     select id, person, lower(replace(person, ' ', '.')) || '@example.com',
       now() - interval '1 minute' * position
     from organization, json_array_elements_text($2::json)
       with ordinality as t (person, position)
     where organization.name = $1`,
    [company, JSON.stringify(names)],
  )

test('someone who was deleted is restored with their application, note and resume, and then deleted for good', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Green Returns')
  await createDraft(page, 'Gardener', 'Plants')
  const email = await addCandidate(page, 'Flora Field', true)
  const application = page.url()
  const resume = (await page
    .getByRole('link', { name: 'Download cv.pdf' })
    .getAttribute('href'))!
  await openTab(page, 'Notes')
  await page.getByLabel('Add a note').fill('Green fingers')
  await page.getByRole('button', { name: 'Add note' }).click()
  await expect(page.getByText('Green fingers')).toBeVisible()

  const remove = async () => {
    await page.getByRole('link', { name: /see all applications/ }).click()
    await page
      .getByRole('button', { name: 'Delete candidate Flora Field' })
      .click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toContainText(
      'They move to Recently deleted, where owners and admins can restore them for 30 days.',
    )
    await dialog.getByRole('button', { name: 'Delete candidate' }).click()
    await expect(page.getByText('Flora Field was deleted')).toBeVisible()
  }
  await remove()
  await expect(page.getByText('No candidates yet')).toBeVisible()
  expect((await page.request.get(resume)).status()).toBe(404)
  await page.goto(application)
  await expect(
    page.getByRole('heading', { name: 'Page not found' }),
  ).toBeVisible()

  await page.goto('/dashboard/candidates')
  await page.getByRole('link', { name: 'Recently deleted' }).click()
  await expect(list(page)).toHaveCount(1)
  for (const text of [
    'Flora Field',
    email,
    'Gardener',
    'Deleted for good in 30 days',
    'Deleted today by Olga Owner',
  ])
    await expect(list(page)).toContainText(text)
  await expect(restore(page, 'Flora Field')).toBeEnabled()
  await restore(page, 'Flora Field').press('Enter')
  await expect(page.getByText('Flora Field was restored')).toBeVisible()
  await expect(page.getByText('Nothing here')).toBeVisible()
  await expect(title(page)).toBeFocused()

  await page.goto(application)
  await expect(
    page.getByRole('button', { name: /Applied/ }).first(),
  ).toBeVisible()
  await openTab(page, 'Notes')
  await expect(page.getByText('Green fingers')).toBeVisible()
  expect((await page.request.get(resume)).status()).toBe(200)

  await remove()
  await page.getByRole('link', { name: 'Recently deleted' }).click()
  await page
    .getByRole('button', { name: 'Delete permanently Flora Field' })
    .click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('Delete Flora Field permanently?')
  await expect(dialog).toContainText(
    "Their details, applications, notes, reviews, emails and files are deleted now. You can't undo this.",
  )
  await dialog.getByRole('button', { name: 'Delete permanently' }).click()
  await expect(
    page.getByText('Flora Field was permanently deleted'),
  ).toBeVisible()
  await expect(page.getByText('Nothing here')).toBeVisible()
  await expect(title(page)).toBeFocused()
  expect(
    await queryDatabase('open', 'select 1 from candidate where email = $1', [
      email,
    ]),
  ).toEqual([])

  await page.goto('/settings/audit')
  await page.getByRole('button', { name: 'Deletions' }).click()
  const rows = page.getByRole('row')
  for (const [index, text] of [
    'Permanently deleted 1 candidate',
    'Deleted 1 candidate',
    'Restored 1 candidate',
    'Deleted 1 candidate',
  ].entries())
    await expect(rows.nth(index + 1)).toContainText(`Olga Owner${text}`)
  await expect(page.getByText('Flora')).toHaveCount(0)
})

test('only owners and admins get there, also on a page that is open', async ({
  page,
  browser,
}) => {
  const company = 'Members Only Bin'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createDraft(page, 'Gardener', 'Plants')
  const mia = await addTeammate(page, browser, 'Mia Member')
  await shareJobs(company)
  await addDeleted(company, ['Ann One'])
  await mia.goto('/dashboard/candidates')
  await expect(mia.getByRole('group', { name: 'View' })).toBeVisible()
  await expect(mia.getByRole('link', { name: 'Recently deleted' })).toHaveCount(
    0,
  )
  await mia.goto(path)
  const missing = mia.getByRole('heading', { name: 'Page not found' })
  await expect(missing).toBeVisible()

  const become = (role: string) =>
    queryDatabase(
      'open',
      `update member set role = $2 from organization, "user"
       where organization.id = organization_id and organization.name = $1
         and "user".id = user_id and "user".name = 'Mia Member'`,
      [company, role],
    )
  for (const press of [
    () => restore(mia, 'Ann One').click(),
    async () => {
      await mia
        .getByRole('button', { name: 'Delete permanently Ann One' })
        .click()
      await mia
        .getByRole('alertdialog')
        .getByRole('button', { name: 'Delete permanently' })
        .click()
    },
  ]) {
    await become('admin')
    await mia.goto(path)
    await expect(restore(mia, 'Ann One')).toBeEnabled()
    await become('member')
    await press()
    await expect(
      mia.getByText('Only owners and admins can do this.'),
    ).toBeVisible()
    await expect(missing).toBeVisible()
  }
  await page.goto(path)
  await expect(list(page)).toHaveCount(1)
})

test('a failed change leaves the person there and says why', async ({
  page,
}) => {
  const company = 'Refused Returns'
  await signUpWithCompany(page, 'Olga Owner', company)
  await addDeleted(company, ['Ann One', 'Bob Two', 'Cem Three', 'Dee Four'])
  await queryDatabase(
    'open',
    `insert into candidate (organization_id, full_name, email)
     select id, 'Ann New', 'ANN.ONE@example.com' from organization where name = $1`,
    [company],
  )
  await page.goto(path)
  await expect(restore(page, 'Ann One')).toBeEnabled()
  // Not with the mouse: a click on another row right after it is ignored, as the
  // second one of a double click.
  await restore(page, 'Ann One').press('Enter')
  await expect(
    page.getByText(
      'Another candidate has this email address, so Ann One cannot be restored. Delete that one first, or delete this one permanently.',
    ),
  ).toBeVisible()
  await expect(list(page)).toHaveCount(4)

  // A teammate was faster.
  await queryDatabase(
    'open',
    `update candidate set deleted_at = null from organization
     where organization.id = organization_id and organization.name = $1
       and full_name = 'Bob Two'`,
    [company],
  )
  await restore(page, 'Bob Two').press('Enter')
  await expect(
    page.getByText('This candidate is no longer in Recently deleted.'),
  ).toBeVisible()
  await expect(list(page)).toHaveCount(3)
  // The one that took their place.
  await expect(list(page).nth(1)).toBeFocused()

  // A double click is for one person.
  await restore(page, 'Cem Three').dblclick()
  await expect(page.getByText('Cem Three was restored')).toBeVisible()
  await expect(list(page)).toHaveCount(2)
  await expect(list(page).nth(1)).toContainText('Dee Four')

  // Without an answer.
  const sending = await holdSending(page)
  await restore(page, 'Dee Four').press('Enter')
  await expect(restore(page, 'Dee Four')).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  sending.fail()
  await expect(restore(page, 'Dee Four')).toHaveAttribute(
    'aria-disabled',
    'false',
  )
  await expect(list(page)).toHaveCount(2)
})

test('a long list has pages, and long names fit on a phone', async ({
  page,
}) => {
  const company = 'Long Goodbyes'
  await signUpWithCompany(page, 'Olga Owner', company)
  const long = 'Wolfeschlegelsteinhausenbergerdorffson'
  await addDeleted(company, [
    long,
    ...Array.from({ length: 50 }, (_, n) => `Person ${n + 1}`),
  ])
  await queryDatabase(
    'open',
    `update candidate set email = repeat('long', 15) || '@example.com'
     where full_name = $1`,
    [long],
  )
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto(path)
  await expect(list(page)).toHaveCount(50)
  await expect(list(page).first()).toContainText(long)
  await expect(list(page).first()).toContainText('automatically')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  )
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(list(page)).toHaveCount(1)
  await expect(page).toHaveURL(`${path}?page=2`)
  await page.reload()
  await restore(page, 'Person 50').click()
  // The last page is gone.
  await expect(list(page)).toHaveCount(50)
  await expect(page.getByRole('button', { name: 'Next' })).toHaveCount(0)
})

test.describe('a read-only company', () => {
  test.use({ baseURL: 'http://localhost:3105' })

  test('restores nobody, and can still delete permanently', async ({
    page,
  }) => {
    const company = 'Lapsed Keepers'
    await signUpWithCompany(page, 'Olga Owner', company)
    await addDeleted(company, ['Ann One'], 'billing')
    await queryDatabase(
      'billing',
      `update subscription set trial_ends_at = now() - interval '1 minute'
       from organization
       where organization.id = organization_id and organization.name = $1`,
      [company],
    )
    await page.goto(path)
    await restore(page, 'Ann One').click()
    await expect(
      page.getByText(
        'This account is read-only until an owner chooses a plan.',
      ),
    ).toBeVisible()
    await expect(list(page)).toHaveCount(1)
    await page
      .getByRole('button', { name: 'Delete permanently Ann One' })
      .click()
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Delete permanently' })
      .click()
    await expect(
      page.getByText('Ann One was permanently deleted'),
    ).toBeVisible()
    await expect(page.getByText('Nothing here')).toBeVisible()
  })
})
