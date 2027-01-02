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

const closeButton = (page: Page, name: string) =>
  refusal(page, name).locator('[data-close-button]')
const row = (page: Page, name: string) =>
  list(page).filter({
    has: page.getByText(name, { exact: true }),
  })
const remove = (page: Page, name: string) =>
  page.getByRole('button', {
    name: `Delete permanently ${name}`,
    exact: true,
  })
const refuse = async (page: Page, name: string) => {
  await restore(page, name).press('Enter')
  await expect(refusal(page, name)).toHaveCount(1)
  await expect(restore(page, name)).toHaveAttribute('aria-disabled', 'false')
}
/** With Tab, from the last button on the page or in a dialog. */
const tabToMessage = async (page: Page, from: Locator, name: string) => {
  await from.focus()
  await expect(async () => {
    await page.keyboard.press('Tab')
    await expect(closeButton(page, name)).toBeFocused({ timeout: 100 })
  }).toPass()
}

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

/** Keeps the requests to change someone until the function is called. */
const hold = async (page: Page, company: string, name: string) => {
  const [person] = await queryDatabase<{ id: string }>(
    'open',
    `select candidate.id from candidate
     join organization on organization.id = organization_id
     where organization.name = $1 and full_name = $2`,
    [company, name],
  )
  const held = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    if (!route.request().postData()?.includes(person!.id))
      return route.fallback()
    await held.promise
    await route.continue()
  })
  return held.resolve
}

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

  const removeFlora = async () => {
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
  await removeFlora()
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

  await removeFlora()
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
}, { repeatEachIndex }) => {
  // Another company each time with --repeat-each.
  const company = `Members Only Bin ${repeatEachIndex}`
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
    // The page asks for its list once more by itself. If the role changes before
    // that answer, the page is gone before the press.
    // The body of what the page before this one asked for cannot be read any more.
    const answered = mia.waitForResponse(
      async (response) =>
        response.url().includes('/_serverFn/') &&
        (await response.text().catch(() => '')).includes('Ann One'),
    )
    await mia.goto(path)
    await answered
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
  const leave = async (name: string) => {
    await removeElsewhere(company, name)
    await comeBack(page)
    await expect(row(page, name)).toHaveCount(0)
    await expect(refusal(page, name)).toHaveCount(0)
  }

  // Back to where it came from, also with another message, which stays.
  await refuse(page, 'Ann One')
  await refuse(page, 'Bob Two')
  await tabToMessage(page, remove(page, 'Fay Six'), 'Ann One')
  await leave('Ann One')
  await expect(remove(page, 'Fay Six')).toBeFocused()
  await expect(refusal(page, 'Bob Two')).toHaveCount(1)
  // Someone who has gone on stays there.
  await restore(page, 'Cem Three').focus()
  await leave('Bob Two')
  await expect(restore(page, 'Cem Three')).toBeFocused()

  // Also with a message that something was done.
  await refuse(page, 'Cem Three')
  await addDeleted(company, ['Gus Seven'])
  await comeBack(page)
  await restore(page, 'Gus Seven').press('Enter')
  const done = page.getByText('Gus Seven was restored')
  // With the mouse on it, it stays.
  await done.hover()
  await tabToMessage(page, remove(page, 'Fay Six'), 'Cem Three')
  await leave('Cem Three')
  await expect(remove(page, 'Fay Six')).toBeFocused()
  await expect(done).toBeVisible()
  await page.mouse.move(0, 0)

  // Also in a dialog.
  await refuse(page, 'Dee Four')
  await remove(page, 'Fay Six').press('Enter')
  const confirm = page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Delete permanently' })
  await tabToMessage(page, confirm, 'Dee Four')
  await removeElsewhere(company, 'Dee Four')
  await comeBack(page)
  await expect(refusal(page, 'Dee Four')).toHaveCount(0)
  await expect(confirm).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(remove(page, 'Fay Six')).toBeFocused()

  // It came from the row that leaves.
  await refuse(page, 'Fay Six')
  await tabToMessage(page, remove(page, 'Fay Six'), 'Fay Six')
  await leave('Fay Six')
  await expect(row(page, 'Eva Five')).toBeFocused()
  await refuse(page, 'Eva Five')
  await tabToMessage(page, remove(page, 'Eva Five'), 'Eva Five')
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
  const press = async (name: string) => {
    await restore(page, name).press('Enter')
    await expect(restore(page, name)).toHaveAttribute('aria-disabled', 'true')
  }
  await page.goto(path)
  await expect(restore(page, 'Ann One')).toBeEnabled()

  // One after the other, with the focus on the one that was pressed first.
  const letAnn = await hold(page, company, 'Ann One')
  const letBob = await hold(page, company, 'Bob Two')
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

test('the focus stays on the page when a delete closes its message, in a list with pages', async ({
  page,
}) => {
  const company = 'Goodbyes With Pages'
  await signUpWithCompany(page, 'Olga Owner', company)
  const people = ['Ann One', 'Bob Two', 'Cem Three', 'Dee Four']
  await addDeleted(company, [
    ...people,
    ...Array.from({ length: 50 }, (_, n) => `Person ${n + 1}`),
  ])
  await takeAddresses(company, people)
  await page.goto(path)
  await expect(restore(page, 'Ann One')).toBeEnabled()
  for (const name of people) await refuse(page, name)
  const next = page.getByRole('button', { name: 'Next' })

  // From a control that stays.
  let release = await hold(page, company, 'Ann One')
  await deletePermanently(page, 'Ann One')
  await expect(remove(page, 'Ann One')).toBeFocused()
  await tabToMessage(page, next, 'Ann One')
  release()
  await expect(refusal(page, 'Ann One')).toHaveCount(0)
  await expect(row(page, 'Ann One')).toHaveCount(0)
  await expect(next).toBeFocused()
  await expect(refusal(page, 'Bob Two')).toHaveCount(1)

  // From their own row, which leaves.
  release = await hold(page, company, 'Bob Two')
  await deletePermanently(page, 'Bob Two')
  await expect(remove(page, 'Bob Two')).toBeFocused()
  await closeButton(page, 'Bob Two').focus()
  release()
  await expect(row(page, 'Bob Two')).toHaveCount(0)
  await expect(refusal(page, 'Bob Two')).toHaveCount(0)
  await expect(row(page, 'Cem Three')).toBeFocused()
  await expect(refusal(page, 'Cem Three')).toHaveCount(1)

  // The same when a teammate was first.
  release = await hold(page, company, 'Cem Three')
  await deletePermanently(page, 'Cem Three')
  await expect(remove(page, 'Cem Three')).toBeFocused()
  await closeButton(page, 'Cem Three').focus()
  await removeElsewhere(company, 'Cem Three')
  release()
  await expect(row(page, 'Cem Three')).toHaveCount(0)
  await expect(refusal(page, 'Cem Three')).toHaveCount(0)
  await expect(row(page, 'Dee Four')).toBeFocused()
  await expect(refusal(page, 'Dee Four')).toHaveCount(1)
})

test('the focus goes back to the last control, not to one from before', async ({
  page,
}) => {
  const company = 'Goodbyes In Turn'
  await signUpWithCompany(page, 'Olga Owner', company)
  const people = ['Ann One', 'Bob Two', 'Cem Three']
  await addDeleted(company, people)
  await takeAddresses(company, people)
  await page.goto(path)
  await expect(restore(page, 'Ann One')).toBeEnabled()
  for (const name of people) await refuse(page, name)
  await restore(page, 'Ann One').focus()
  await closeButton(page, 'Ann One').focus()
  // The viewer closes this one.
  await page.keyboard.press('Enter')
  await expect(refusal(page, 'Ann One')).toHaveCount(0)
  await restore(page, 'Cem Three').focus()
  await closeButton(page, 'Bob Two').focus()
  await removeElsewhere(company, 'Bob Two')
  await comeBack(page)
  await expect(refusal(page, 'Bob Two')).toHaveCount(0)
  await expect(restore(page, 'Cem Three')).toBeFocused()
})

test('the focus goes back to the last control, also when the message was reached from nothing', async ({
  page,
}) => {
  const company = 'Goodbyes From Nowhere'
  await signUpWithCompany(page, 'Olga Owner', company)
  const people = ['Ann One', 'Bob Two', 'Cem Three', 'Dee Four', 'Eva Five']
  await addDeleted(company, [...people, 'Fay Six'])
  await takeAddresses(company, people)
  await page.goto(path)
  await expect(restore(page, 'Ann One')).toBeEnabled()
  for (const name of people) await refuse(page, name)
  const expectNoFocus = () =>
    expect
      .poll(() => page.evaluate(() => document.activeElement?.tagName))
      .toBe('BODY')
  const close = async (name: string) => {
    await closeButton(page, name).focus()
    await page.keyboard.press('Enter')
    await expect(refusal(page, name)).toHaveCount(0)
    await expectNoFocus()
  }
  const leave = async (name: string) => {
    await removeElsewhere(company, name)
    await comeBack(page)
    await expect(row(page, name)).toHaveCount(0)
    await expect(refusal(page, name)).toHaveCount(0)
  }
  /** From the page itself. */
  const tabTo = async (name: string) => {
    await page.keyboard.press('Tab')
    await expect(refusal(page, name)).toBeFocused()
  }

  // The newest message is the first one for Tab.
  await restore(page, 'Bob Two').focus()
  await close('Eva Five')
  await tabTo('Dee Four')
  await leave('Dee Four')
  await expect(restore(page, 'Bob Two')).toBeFocused()

  // The viewer has used another control in between.
  await close('Cem Three')
  const last = remove(page, 'Fay Six')
  await last.focus()
  await last.blur()
  await expectNoFocus()
  await tabTo('Bob Two')
  await leave('Bob Two')
  await expect(last).toBeFocused()

  // Also one that did not get the focus from the click, as in Safari.
  await last.blur()
  await page.evaluate(() =>
    window.addEventListener('mousedown', (event) => event.preventDefault()),
  )
  await restore(page, 'Cem Three').click()
  await expect(refusal(page, 'Cem Three')).toHaveCount(1)
  await expectNoFocus()
  await closeButton(page, 'Ann One').focus()
  await leave('Ann One')
  await expect(restore(page, 'Cem Three')).toBeFocused()
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true })

  const scrollY = (page: Page) => page.evaluate(() => window.scrollY)
  const edges = (locator: Locator) =>
    locator.evaluate((element) => {
      const { top, bottom } = element.getBoundingClientRect()
      return { top, bottom }
    })
  /** Scrolls until someone's row ends here. */
  const putEnd = async (page: Page, name: string, y: number) => {
    const { bottom } = await edges(row(page, name))
    await page.evaluate(
      (top) => window.scrollBy({ top, behavior: 'instant' }),
      bottom - y,
    )
  }
  const message = (page: Page) =>
    page.locator('[data-sonner-toast][data-removed=false]')
  /** All of the row is in the window and above the message, which slides in. */
  const expectAbove = async (page: Page, name: string, of: Locator) => {
    await expect(row(page, name)).toBeFocused()
    await expect(of).toBeVisible()
    await expect
      .poll(async () => {
        const { top, bottom } = await edges(row(page, name))
        return top >= 0 && bottom <= (await edges(of)).top
      })
      .toBe(true)
  }
  const names = Array.from({ length: 10 }, (_, n) => `Person ${n + 1}`)

  test('with the keyboard, the row that gets the focus is above a message', async ({
    page,
  }) => {
    const company = 'Phone Goodbyes'
    await signUpWithCompany(page, 'Olga Owner', company)
    await addDeleted(company, names)
    await takeAddresses(company, ['Person 5', 'Person 6', 'Person 9'])
    await page.goto(path)
    await expect(restore(page, 'Person 1')).toBeEnabled()
    const restored = (name: string) => page.getByText(`${name} was restored`)

    // In sight already.
    await restore(page, 'Person 1').focus()
    await putEnd(page, 'Person 1', 250)
    let before = await scrollY(page)
    await page.keyboard.press('Enter')
    await expectAbove(page, 'Person 2', message(page))
    await expect(restored('Person 1')).toBeVisible()
    expect(await scrollY(page)).toBe(before)
    await expect(message(page)).toHaveCount(0, { timeout: 10_000 })
    expect(await scrollY(page)).toBe(before)

    // Under the message that comes with it.
    await restore(page, 'Person 2').focus()
    await putEnd(page, 'Person 2', 660)
    before = await scrollY(page)
    await page.keyboard.press('Enter')
    await expect(restored('Person 2')).toBeVisible()
    await expectAbove(page, 'Person 3', message(page))
    expect(await scrollY(page)).toBeGreaterThan(before)
    await expect(message(page)).toHaveCount(0, { timeout: 10_000 })

    // Under another message that stays, and that was behind the one that goes.
    await refuse(page, 'Person 6')
    await refuse(page, 'Person 5')
    await restore(page, 'Person 5').focus()
    await closeButton(page, 'Person 5').focus()
    await putEnd(page, 'Person 5', 660)
    await removeElsewhere(company, 'Person 5')
    await comeBack(page)
    await expect(message(page)).toHaveCount(1)
    await expectAbove(page, 'Person 6', refusal(page, 'Person 6'))

    // The last one, at the end of the page, and then below one message more.
    await restore(page, 'Person 10').press('Enter')
    await expect(restored('Person 10')).toBeVisible()
    await expectAbove(page, 'Person 9', restored('Person 10'))
    await expect(message(page)).toHaveCount(1, { timeout: 10_000 })
    await expectAbove(page, 'Person 9', refusal(page, 'Person 6'))
  })

  test('a row under a message that goes away stays where it is', async ({
    page,
  }) => {
    const company = 'Phone Silence'
    await signUpWithCompany(page, 'Olga Owner', company)
    await addDeleted(company, names)
    await takeAddresses(company, ['Person 3'])
    await page.goto(path)
    await expect(restore(page, 'Person 3')).toBeEnabled()
    await refuse(page, 'Person 3')
    await restore(page, 'Person 3').focus()
    await closeButton(page, 'Person 3').focus()
    await putEnd(page, 'Person 3', 640)
    const before = await scrollY(page)
    await removeElsewhere(company, 'Person 3')
    await comeBack(page)
    await expect(row(page, 'Person 4')).toBeFocused()
    await expect(message(page)).toHaveCount(0)
    expect(await scrollY(page)).toBe(before)
  })

  test('the page does not go back to the row after a scroll without a key, press or wheel', async ({
    page,
  }) => {
    const company = 'Phone Scrolls'
    await signUpWithCompany(page, 'Olga Owner', company)
    await addDeleted(company, names)
    await takeAddresses(company, ['Person 3'])
    await page.goto(path)
    await expect(restore(page, 'Person 1')).toBeEnabled()
    const refuseThird = await hold(page, company, 'Person 3')
    await restore(page, 'Person 3').press('Enter')
    await restore(page, 'Person 1').press('Enter')
    const restored = page.getByText('Person 1 was restored')
    await expectAbove(page, 'Person 2', restored)

    // As with the scrollbar or a screen reader.
    const before = await page.evaluate(async () => {
      window.scrollBy({ top: 700, behavior: 'instant' })
      const { scrollY: y } = window
      // The page hears of it with the next frame.
      for (let frame = 0; frame < 3; frame++)
        await new Promise(requestAnimationFrame)
      return y
    })
    const expectStill = async () => {
      expect(await scrollY(page)).toBe(before)
      expect((await edges(row(page, 'Person 2'))).bottom).toBeLessThan(0)
      await expect(row(page, 'Person 2')).toBeFocused()
    }
    await expectStill()
    refuseThird()
    await expect(refusal(page, 'Person 3')).toBeVisible()
    await expectStill()
    await expect(restored).toHaveCount(0, { timeout: 10_000 })
    await expect(refusal(page, 'Person 3')).toBeVisible()
    await expectStill()
    await page.setViewportSize({ width: 375, height: 560 })
    await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(560)
    await expectStill()
  })

  test('the row stays above the messages when the browser scrolls for someone who leaves', async ({
    page,
  }) => {
    const company = 'Phone Departures'
    await signUpWithCompany(page, 'Olga Owner', company)
    await addDeleted(company, names)
    await page.goto(path)
    await expect(restore(page, 'Person 1')).toBeEnabled()
    const restoreFirst = await hold(page, company, 'Person 1')
    await restore(page, 'Person 1').press('Enter')
    await restore(page, 'Person 5').focus()
    await putEnd(page, 'Person 5', 660)
    await page.keyboard.press('Enter')
    await expectAbove(page, 'Person 6', message(page))
    const before = await scrollY(page)
    restoreFirst()
    await expect(row(page, 'Person 1')).toHaveCount(0)
    await expect(page.getByText('Person 1 was restored')).toBeVisible()
    expect(await scrollY(page)).toBeLessThan(before)
    // It is still kept in sight.
    await page.setViewportSize({ width: 375, height: 500 })
    await expectAbove(page, 'Person 6', page.getByText('Person 1 was restored'))
  })

  test('after a click or a tap, the page does not scroll for the focus', async ({
    page,
  }) => {
    const company = 'Phone Taps'
    await signUpWithCompany(page, 'Olga Owner', company)
    await addDeleted(company, names)
    await page.goto(path)
    await expect(restore(page, 'Person 1')).toBeEnabled()
    for (const [press, name, next] of [
      ['click', 'Person 1', 'Person 2'],
      ['tap', 'Person 2', 'Person 3'],
    ] as const) {
      // After a key, which no longer counts.
      await page.keyboard.press('Shift')
      await putEnd(page, name, 660)
      const before = await scrollY(page)
      await restore(page, name)[press]()
      await expect(page.getByText(`${name} was restored`)).toBeVisible()
      await expect(row(page, next)).toBeFocused()
      await expect(message(page)).toHaveCount(0, { timeout: 10_000 })
      expect(await scrollY(page)).toBe(before)
    }
  })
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
