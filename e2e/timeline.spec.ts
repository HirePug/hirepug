import type { Page } from '@playwright/test'
import { activityTypes } from '#/lib/application.ts'
import {
  addCandidate,
  composer,
  createBoard,
  createDraft,
  expect,
  openTab,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const applicationId = (page: Page) => page.url().split('/').at(-1)!
/** Not the exact name: "Emails" can have "1 new" after it. */
const panel = (page: Page, name: string) => page.getByRole('tabpanel', { name })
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
  await expect(panel(page, 'Emails')).toContainText('No emails yet.')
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

test('shows what the candidate answers, as plain text', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Answer Desk')
  await createBoard(page, 'Tailor', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  const long = 'Donaudampfschifffahrtselektrizitätenhauptbetriebswerk'.repeat(3)
  const markup =
    '<img src="https://evil.example/a.png" onerror="document.title=1"><script>document.title=2</script>'
  await queryDatabase(
    'open',
    `insert into email_message
       (organization_id, application_id, direction, to_candidate, "to", status,
        from_name, from_address, subject, body, created_at)
     select organization_id, id, direction, direction = 'out', '', 'sent',
       from_name, from_address, subject, t.body, now() - interval '1 hour' * position
     from application, (values
       ('in', 'Ann One', 'ann@example.com', 'Re: Your interview', E'First line\n\nSecond line', 1),
       ('out', null, null, 'Your interview', 'Hello', 2),
       ('in', null, 'bare@example.com', '', '', 3),
       ('in', $2, $2 || '@example.com', $3, $3 || $2, 4)
     ) as t (direction, from_name, from_address, subject, body, position)
     where id = $1`,
    [applicationId(page), long, markup],
  )
  const outside: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('evil.example')) outside.push(request.url())
  })
  await page.reload()

  const activity = panel(page, 'Activity').getByRole('listitem')
  await expect(activity.locator('p:first-child')).toHaveText([
    'Email from Ann One (ann@example.com): Re: Your interview',
    'Automatic email: Your interview',
    'Email from bare@example.com: (no subject)',
    `Email from ${long} (${long}@example.com): ${markup}`,
  ])
  // Reading is for the Emails tab.
  await expect(page.getByText('First line')).toBeHidden()

  await openTab(page, 'Emails')
  // The latest at the bottom.
  const emails = panel(page, 'Emails').getByRole('listitem')
  await expect(emails).toContainText([
    long,
    'bare@example.com',
    'Automatic email',
    'Ann One ann@example.com',
  ])
  const text = emails.nth(3).getByText('First line')
  expect(await text.innerText()).toBe('First line\n\nSecond line')
  await expect(emails.nth(2)).toContainText('Your interview')
  await expect(emails.nth(1)).toContainText('(no subject)')
  await expect(emails.nth(1)).toContainText('This email has no text.')
  await expect(
    emails.nth(0).getByText(markup + long, { exact: true }),
  ).toBeVisible()

  for (const name of ['Activity', 'Emails'] as const) {
    await openTab(page, name)
    await expect(panel(page, name).locator('img, script, a')).toHaveCount(0)
    await page.setViewportSize({ width: 375, height: 700 })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true)
    for (const item of await panel(page, name).getByRole('listitem').all()) {
      expect(
        await item.evaluate((li) => li.scrollWidth <= li.clientWidth),
      ).toBe(true)
    }
    await page.setViewportSize({ width: 1280, height: 720 })
  }
  await expect(page).toHaveTitle(/^Ann One/)
  expect(outside).toEqual([])

  await page.getByRole('button', { name: 'Send email' }).click()
  await expect(composer(page)).toContainText('Answers go to your own inbox.')
})

test.describe('with INBOUND_DOMAIN', () => {
  test.use({ baseURL: 'http://localhost:3104' })

  test('says that answers appear in HirePug', async ({ page, request }) => {
    const post = (server = '') =>
      request.post(`${server}/api/webhooks/resend`, { data: {} })
    expect((await post()).status()).toBe(401)
    expect((await post('http://localhost:3100')).status()).toBe(404)

    await signUpWithCompany(page, 'Olga Owner', 'Mail Room')
    await createDraft(page, 'Porter', 'Carry')
    const email = await addCandidate(page, 'Ann One')
    await page.getByRole('button', { name: 'Send email' }).click()
    await expect(composer(page)).toContainText(
      `To ${email}. Answers appear here.`,
    )
  })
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
       '{"startsAt": "2099-01-05T10:00:00Z", "from": {"name": "A"}, "to": {"name": "B"}, "stage": "C"}',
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
    `insert into email_message
       (organization_id, application_id, direction, "to", subject, body, status,
        from_address, created_at)
     select organization_id, id, 'in', '', 'Hi', 'Hi', 'sent', 'ann.one@example.com',
       now() - interval '3 hours'
     from application where id = $1`,
    [id],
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
  await expect(entries).toHaveCount(activityTypes.length + 3)
  await expect(entries.nth(0)).toContainText('Automatic email: We got it')
  await expect(entries.nth(1)).toContainText('Replaced by a newer email')
  await expect(entries.nth(2)).toContainText('Email from ann.one@example.com')
  await expect(entries.nth(3)).toContainText('Ann One applied')
  await expect(entries.nth(4)).toContainText('moved Ann One from A to B')
  // One of each kind of event, of sent emails and of received ones.
  const icons = entries.locator('svg[aria-hidden=true]')
  await expect(icons).toHaveCount(activityTypes.length + 3)
  const drawings = await icons.evaluateAll((all) =>
    all.map((svg) => svg.innerHTML),
  )
  expect(new Set(drawings).size).toBe(activityTypes.length + 2)

  await openTab(page, 'Emails')
  const emails = panel(page, 'Emails').getByRole('listitem')
  await expect(emails).toContainText([
    'ann.one@example.com',
    'Replaced by a newer email',
    'Not delivered',
  ])
  await expect(emails.nth(0)).not.toContainText(/Sending|Sent|Not delivered/)
  await expect(emails.nth(2)).toContainText('Automatic email')
  await expect(emails.nth(2)).toContainText('Hello Ann')

  // A teammate with a long name, who wrote and planned everything.
  await queryDatabase(
    'open',
    `with person as (
       insert into "user" (name, email)
       values ($2, gen_random_uuid() || '@example.com')
       returning id
     ), member as (
       insert into member (organization_id, user_id, role)
       select organization_id, person.id, 'admin'
       from application, person where application.id = $1
     ), notes as (
       update note set author_id = person.id from person
       where application_id = $1
     ), reviews as (
       insert into review (organization_id, application_id, stage_name, author_id, verdict, takeaways, status)
       select organization_id, application.id, $2, person.id, 3, $2, 'submitted'
       from application, person where application.id = $1
     ), planned as (
       insert into interview (organization_id, application_id, starts_at,
         duration_minutes, time_zone, location_or_link, notes)
       select organization_id, id, '2099-01-05T10:00:00Z', 45, 'UTC', $2, $2
       from application where id = $1
       returning id, organization_id
     )
     insert into interview_interviewer (organization_id, interview_id, user_id)
     select planned.organization_id, planned.id, person.id from planned, person`,
    [id, long],
  )
  await page.reload()
  await expect(page.getByText(`45 minutes with ${long}`)).toBeVisible()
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

  await openTab(page, 'Notes')
  await page.getByRole('button', { name: 'Mention' }).click()
  await expect(page.getByRole('menuitem', { name: long })).toBeInViewport({
    ratio: 1,
  })
  await page.keyboard.press('Escape')

  // The tabs stay where they are when a shorter one opens, also where the
  // timeline is beside the rest of the page.
  const tabs = page.getByRole('tablist')
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 700 })
    for (const [from, to] of [
      ['Activity', 'Notes'],
      ['Emails', 'Notes'],
      ['Emails', 'Activity'],
    ] as const) {
      await openTab(page, from)
      await tabs.evaluate((element) => element.scrollIntoView())
      const { y } = (await tabs.boundingBox())!
      expect(y).toBeLessThan(100)
      await openTab(page, to)
      expect((await tabs.boundingBox())!.y).toBeCloseTo(y, 0)
    }
  }
})
