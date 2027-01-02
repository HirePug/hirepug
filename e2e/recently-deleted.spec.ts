import type { Locator, Page } from '@playwright/test'
import {
  addCandidate,
  addTeammate,
  comeBack,
  createDraft,
  expect,
  holdReload,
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

const deletePermanently = async (page: Page, name: string) => {
  await page
    .getByRole('button', { name: `Delete permanently ${name}`, exact: true })
    .press('Enter')
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Delete permanently' })
    .press('Enter')
}
/** The message that someone cannot be restored. */
const refusal = (page: Page, name: string) =>
  page.locator('[data-sonner-toast]').filter({
    hasText: `Another candidate has this email address, so ${name} cannot be restored.`,
  })

/** Someone else in the company, with the same email address as each of them. */
const takeAddresses = (company: string, names: string[]) =>
  queryDatabase(
    'open',
    `insert into candidate (organization_id, full_name, email)
     select id, person || ' New', lower(replace(person, ' ', '.')) || '@example.com'
     from organization, json_array_elements_text($2::json) as person
     where organization.name = $1`,
    [company, JSON.stringify(names)],
  )

/** As the nightly cleanup, or a teammate. */
const removeElsewhere = (company: string, name: string) =>
  queryDatabase(
    'open',
    `delete from candidate using organization
     where organization.id = organization_id and organization.name = $1
       and full_name = $2`,
    [company, name],
  )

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

test('a refused restore says so until it is closed or no longer true', async ({
  page,
}) => {
  test.slow()
  const company = 'Taken Addresses'
  await signUpWithCompany(page, 'Olga Owner', company)
  await addDeleted(company, ['Ann One', 'Bob Two'])
  await queryDatabase(
    'open',
    `insert into candidate (organization_id, full_name, email)
     select id, person || ' New', lower(person) || '@example.com'
     from organization, unnest(array['Ann.One', 'Bob.Two']) as person
     where organization.name = $1`,
    [company],
  )
  const deleteNew = (name: string) =>
    queryDatabase(
      'open',
      `update candidate set deleted_at = now() - interval '1 hour'
       from organization
       where organization.id = organization_id and organization.name = $1
         and full_name = $2`,
      [company, name],
    )
  const refused = async (name: string) => {
    const answer = page.waitForResponse((response) =>
      Boolean(response.request().postData()?.includes('candidateId')),
    )
    await restore(page, name).press('Enter')
    await answer
    await expect(restore(page, name)).toHaveAttribute('aria-disabled', 'false')
    await expect(refusal(page, name)).toHaveCount(1)
  }
  await page.goto(path)
  await expect(restore(page, 'Ann One')).toBeEnabled()
  await page.mouse.move(0, 0)
  await refused('Ann One')
  await page.waitForTimeout(10_000)
  await expect(refusal(page, 'Ann One')).toBeVisible()
  await refusal(page, 'Ann One')
    .getByRole('button', { name: 'Close message' })
    .click()
  await expect(refusal(page, 'Ann One')).toHaveCount(0)
  await page.mouse.move(0, 0)

  // One for each person, also after a visit to another page.
  await refused('Ann One')
  await refused('Ann One')
  await refused('Bob Two')
  await expect(refusal(page, 'Ann One')).toHaveCount(1)
  await page.getByRole('link', { name: 'All candidates' }).press('Enter')
  await page.getByRole('link', { name: 'Recently deleted' }).press('Enter')
  await refused('Ann One')
  await expect(refusal(page, 'Bob Two')).toHaveCount(1)

  await deleteNew('Ann.One New')
  await restore(page, 'Ann One').press('Enter')
  await expect(page.getByText('Ann One was restored')).toBeVisible()
  await expect(refusal(page, 'Ann One')).toHaveCount(0)
  await expect(refusal(page, 'Bob Two')).toHaveCount(1)

  await deletePermanently(page, 'Bob Two')
  await expect(page.getByText('Bob Two was permanently deleted')).toBeVisible()
  await expect(refusal(page, 'Bob Two')).toHaveCount(0)
})

test('a refused restore is no longer said once that person is gone', async ({
  page,
}) => {
  const company = 'Gone Meanwhile'
  await signUpWithCompany(page, 'Olga Owner', company)
  const people = ['Ann One', 'Bob Two', 'Cem Three', 'Dee Four', 'Eva Five']
  await addDeleted(company, [...people, 'Fay Six'])
  const refused = ['Ann One', 'Bob Two', 'Cem Three', 'Eva Five']
  await takeAddresses(company, refused)
  await page.goto(path)
  await expect(restore(page, 'Ann One')).toBeEnabled()
  for (const name of refused) {
    await restore(page, name).press('Enter')
    await expect(refusal(page, name)).toHaveCount(1)
    await expect(restore(page, name)).toHaveAttribute('aria-disabled', 'false')
  }

  // With a press on them.
  await removeElsewhere(company, 'Ann One')
  await deletePermanently(page, 'Ann One')
  await expect(
    page.getByText('This candidate is no longer in Recently deleted.'),
  ).toBeVisible()
  await expect(list(page)).toHaveCount(5)
  await expect(refusal(page, 'Ann One')).toHaveCount(0)
  await expect(refusal(page, 'Bob Two')).toHaveCount(1)

  // With a press on someone else. Not before the list is there.
  await removeElsewhere(company, 'Bob Two')
  const release = await holdReload(page)
  await restore(page, 'Dee Four').press('Enter')
  await expect
    .poll(() =>
      queryDatabase(
        'open',
        `select deleted_at from candidate
         join organization on organization.id = organization_id
         where organization.name = $1 and full_name = 'Dee Four'`,
        [company],
      ),
    )
    .toEqual([{ deleted_at: null }])
  await expect(refusal(page, 'Bob Two')).toHaveCount(1)
  release()
  await expect(page.getByText('Dee Four was restored')).toBeVisible()
  await expect(list(page)).toHaveCount(3)
  await expect(refusal(page, 'Bob Two')).toHaveCount(0)
  await expect(refusal(page, 'Cem Three')).toHaveCount(1)

  // Away from the page, until the viewer comes back.
  await page.getByRole('link', { name: 'All candidates' }).press('Enter')
  await expect(
    page.getByRole('heading', { name: 'Candidates', exact: true }),
  ).toBeVisible()
  await removeElsewhere(company, 'Eva Five')
  await expect(refusal(page, 'Eva Five')).toHaveCount(1)
  await page.getByRole('link', { name: 'Recently deleted' }).press('Enter')
  await expect(list(page)).toHaveCount(2)
  await expect(refusal(page, 'Eva Five')).toHaveCount(0)
  await expect(refusal(page, 'Cem Three')).toHaveCount(1)
})

test('the focus stays on the page when a refused restore is no longer said', async ({
  page,
}) => {
  const company = 'Silent Goodbyes'
  await signUpWithCompany(page, 'Olga Owner', company)
  const people = [
    'Ann One',
    'Bob Two',
    'Cem Three',
    'Dee Four',
    'Eva Five',
    'Fay Six',
  ]
  await addDeleted(company, people)
  await takeAddresses(company, people)
  await page.goto(path)
  await expect(restore(page, 'Ann One')).toBeEnabled()
  const refuse = async (name: string) => {
    await restore(page, name).press('Enter')
    await expect(refusal(page, name)).toHaveCount(1)
    await expect(restore(page, name)).toHaveAttribute('aria-disabled', 'false')
  }
  const row = (name: string) => list(page).filter({ hasText: name })
  const remove = (name: string) =>
    page.getByRole('button', {
      name: `Delete permanently ${name}`,
      exact: true,
    })
  /** With Tab, from the last button on the page or in a dialog. */
  const tabToMessage = async (from: Locator, name: string) => {
    await from.focus()
    const close = refusal(page, name).locator('[data-close-button]')
    await expect(async () => {
      await page.keyboard.press('Tab')
      await expect(close).toBeFocused({ timeout: 100 })
    }).toPass()
  }
  const leave = async (name: string) => {
    await removeElsewhere(company, name)
    await comeBack(page)
    await expect(row(name)).toHaveCount(0)
    await expect(refusal(page, name)).toHaveCount(0)
  }

  // With another message, which stays.
  await refuse('Ann One')
  await refuse('Bob Two')
  await tabToMessage(remove('Fay Six'), 'Ann One')
  await leave('Ann One')
  await expect(row('Bob Two')).toBeFocused()
  await expect(refusal(page, 'Bob Two')).toHaveCount(1)
  // Someone who has gone on stays there.
  await restore(page, 'Cem Three').focus()
  await leave('Bob Two')
  await expect(restore(page, 'Cem Three')).toBeFocused()

  // Back to where it came from.
  await refuse('Cem Three')
  await tabToMessage(remove('Fay Six'), 'Cem Three')
  await leave('Cem Three')
  await expect(remove('Fay Six')).toBeFocused()

  // Also in a dialog.
  await refuse('Dee Four')
  await remove('Fay Six').press('Enter')
  const confirm = page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Delete permanently' })
  await tabToMessage(confirm, 'Dee Four')
  await removeElsewhere(company, 'Dee Four')
  await comeBack(page)
  await expect(refusal(page, 'Dee Four')).toHaveCount(0)
  await expect(confirm).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(remove('Fay Six')).toBeFocused()

  // It came from the row that leaves.
  await refuse('Fay Six')
  await tabToMessage(remove('Fay Six'), 'Fay Six')
  await leave('Fay Six')
  await expect(row('Eva Five')).toBeFocused()
  await refuse('Eva Five')
  await tabToMessage(remove('Eva Five'), 'Eva Five')
  await leave('Eva Five')
  await expect(page.getByText('Nothing here')).toBeVisible()
  await expect(title(page)).toBeFocused()
})

test('a refused restore is still said on another page of the list', async ({
  page,
}) => {
  const company = 'Gone Elsewhere'
  await signUpWithCompany(page, 'Olga Owner', company)
  const people = Array.from({ length: 51 }, (_, n) => `Person ${n + 1}`)
  await addDeleted(company, people)
  await page.goto(`${path}?page=2`)
  await expect(list(page)).toHaveCount(1)
  // The browser now has a second page that was the only one, without the two who
  // are deleted after it.
  await restore(page, 'Person 51').click()
  await expect(list(page)).toHaveCount(50)
  await expect(page).toHaveURL(`${path}?page=2`)
  await page.getByRole('link', { name: 'All candidates' }).press('Enter')
  await addDeleted(company, ['Ann One', 'Bob Two'])
  await takeAddresses(company, ['Ann One', 'Bob Two'])
  await page.getByRole('link', { name: 'Recently deleted' }).press('Enter')
  for (const name of ['Ann One', 'Bob Two']) {
    await restore(page, name).press('Enter')
    await expect(refusal(page, name)).toHaveCount(1)
    await expect(restore(page, name)).toHaveAttribute('aria-disabled', 'false')
  }
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(page).toHaveURL(`${path}?page=2`)
  await expect(list(page)).toHaveCount(2)
  await expect(refusal(page, 'Ann One')).toHaveCount(1)
  await expect(refusal(page, 'Bob Two')).toHaveCount(1)

  await page.getByRole('button', { name: 'Previous' }).click()
  await expect(list(page)).toHaveCount(50)
  await removeElsewhere(company, 'Ann One')
  await deletePermanently(page, 'Ann One')
  await expect(
    page.getByText('This candidate is no longer in Recently deleted.'),
  ).toBeVisible()
  await expect(refusal(page, 'Ann One')).toHaveCount(0)
  await expect(refusal(page, 'Bob Two')).toHaveCount(1)
})

test('the focus stays in the list when two people leave it', async ({
  page,
}) => {
  const company = 'Two Goodbyes'
  await signUpWithCompany(page, 'Olga Owner', company)
  await addDeleted(company, ['Ann One', 'Bob Two', 'Cem Three', 'Dee Four'])
  const people = await queryDatabase<{ id: string; full_name: string }>(
    'open',
    `select candidate.id, full_name from candidate
     join organization on organization.id = organization_id
     where organization.name = $1`,
    [company],
  )
  /** Keeps the request to restore someone until the function is called. */
  const hold = async (name: string) => {
    const { id } = people.find((person) => person.full_name === name)!
    const held = Promise.withResolvers<void>()
    await page.route('**/_serverFn/**', async (route) => {
      if (!route.request().postData()?.includes(id)) return route.fallback()
      await held.promise
      await route.continue()
    })
    return held.resolve
  }
  const press = async (name: string) => {
    await restore(page, name).press('Enter')
    await expect(restore(page, name)).toHaveAttribute('aria-disabled', 'true')
  }
  await page.goto(path)
  await expect(restore(page, 'Ann One')).toBeEnabled()

  // One after the other, with the focus on the one that was pressed first.
  const letAnn = await hold('Ann One')
  const letBob = await hold('Bob Two')
  await press('Ann One')
  await press('Bob Two')
  await restore(page, 'Ann One').focus()
  letAnn()
  await expect(list(page)).toHaveCount(3)
  await expect(list(page).filter({ hasText: 'Bob Two' })).toBeFocused()
  // Someone who is on another row stays there.
  await restore(page, 'Dee Four').focus()
  letBob()
  await expect(list(page)).toHaveCount(2)
  await expect(page.getByText('Bob Two was restored')).toBeVisible()
  await expect(restore(page, 'Dee Four')).toBeFocused()

  // Both at once, with the focus on the second one.
  await addDeleted(company, ['Eva Five', 'Fay Six'])
  await page.reload()
  await expect(restore(page, 'Cem Three')).toBeEnabled()
  const names = ['Eva Five', 'Fay Six', 'Cem Three', 'Dee Four']
  for (const [index, name] of names.entries())
    await expect(list(page).nth(index)).toContainText(name)
  const release = await holdReload(page)
  await press('Eva Five')
  await press('Fay Six')
  await expect
    .poll(() =>
      queryDatabase(
        'open',
        `select full_name from candidate
         join organization on organization.id = organization_id
         where organization.name = $1 and deleted_at is not null
         order by full_name`,
        [company],
      ),
    )
    .toEqual([{ full_name: 'Cem Three' }, { full_name: 'Dee Four' }])
  await expect(list(page)).toHaveCount(4)
  release()
  await expect(list(page)).toHaveCount(2)
  await expect(list(page).first()).toBeFocused()
  await expect(list(page).first()).toContainText('Cem Three')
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
