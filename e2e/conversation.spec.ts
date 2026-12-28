import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { APIRequestContext, Page } from '@playwright/test'
import {
  addCandidate,
  composer,
  createBoard,
  createDraft,
  emailedLink,
  expect,
  newVisitor,
  openTab,
  password,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const applicationId = (page: Page) =>
  new URL(page.url()).pathname.split('/').at(-1)!
const emailsTab = (page: Page) => page.getByRole('tab', { name: /^Emails/ })
const messages = (page: Page) =>
  page.getByRole('tabpanel', { name: /^Emails/ }).getByRole('listitem')
const newEmail = (page: Page) => page.getByText('New email', { exact: true })
const message = (page: Page) => composer(page).getByLabel('Message')
const subject = (page: Page) => composer(page).getByLabel('Subject')
const send = (page: Page) =>
  composer(page).getByRole('button', { name: 'Send' })
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

/** Stores emails about an application, a minute after each other. */
const addEmails = (
  id: string,
  emails: {
    from?: string
    name?: string
    subject?: string
    body?: string
    read?: boolean
  }[],
  server: 'open' | 'billing' = 'open',
) =>
  queryDatabase(
    server,
    `insert into email_message
       (organization_id, application_id, direction, to_candidate, "to", status,
        from_name, from_address, subject, body, read_at, created_at)
     select organization_id, application.id,
       case when t.from is null then 'out' else 'in' end, t.from is null, '', 'sent',
       t.name, t.from, coalesce(t.subject, 'Hello'), coalesce(t.body, 'Hi'),
       case when t.read then now() end,
       now() - interval '1 day' + interval '1 minute' * t.position
     from application, rows from (
       json_to_recordset($2::json)
         as ("from" text, name text, subject text, body text, read boolean)
     ) with ordinality as t ("from", name, subject, body, read, position)
     where application.id = $1`,
    [id, JSON.stringify(emails)],
  )

const isRead = async (id: string) =>
  (
    await queryDatabase<{ read: boolean }>(
      'open',
      `select read_at is not null as read from email_message
       where application_id = $1 and direction = 'in' order by created_at`,
      [id],
    )
  ).map(({ read }) => read)
const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => `Line ${index + 1}`).join('\n')
const scrollY = (page: Page) => page.evaluate(() => window.scrollY)
/** Long enough for an email on the screen to count as read. */
const lookAtIt = (page: Page) => page.waitForTimeout(500)
/** As on a bad connection. */
const slowDown = (page: Page) =>
  page.route('**/_serverFn/**', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await route.continue()
  })

const site = 'http://localhost:3104'

test.describe('with INBOUND_DOMAIN', () => {
  test.use({ baseURL: site })

  /** What Resend does when something happens to an email. */
  async function report(
    request: APIRequestContext,
    type: string,
    data: Record<string, unknown>,
  ) {
    const body = JSON.stringify({ type, data })
    const id = crypto.randomUUID()
    const timestamp = String(Math.floor(Date.now() / 1000))
    const signature = createHmac(
      'sha256',
      Buffer.from('plJ3nmyCDGBKInavdOK15jsl', 'base64'),
    )
      .update(`${id}.${timestamp}.${body}`)
      .digest('base64')
    const response = await request.post('/api/webhooks/resend', {
      headers: {
        'content-type': 'application/json',
        'svix-id': id,
        'svix-timestamp': timestamp,
        'svix-signature': `v1,${signature}`,
      },
      data: body,
    })
    expect(response.status()).toBe(200)
  }

  /** The fake driver reads the email from its id. */
  const answer = (request: APIRequestContext, email: Record<string, unknown>) =>
    report(request, 'email.received', {
      email_id: Buffer.from(
        JSON.stringify({ created_at: new Date().toISOString(), ...email }),
      ).toString('base64url'),
      to: email.to,
    })

  test('an answer has its files, and an email that bounced says so', async ({
    page,
    request,
  }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Filed Answers')
    await createDraft(page, 'Filer', 'File')
    const address = await addCandidate(page, 'Ann One')
    const id = applicationId(page)
    await page.getByRole('button', { name: 'Send email' }).click()
    await subject(page).fill('Your papers')
    await message(page).fill('Please send them')
    await send(page).click()
    await expect(messages(page)).toContainText(['Please send them'])
    await expect(messages(page).getByText('Sending')).toHaveCount(0, {
      timeout: 10_000,
    })
    const [sent] = await queryDatabase<{ token: string; id: string }>(
      'careers',
      `select reply_token as token, email_message.id from application
       join email_message on application_id = application.id
       where application.id = $1`,
      [id],
    )

    const pdf = Buffer.from('%PDF-1.7 the real one')
    const file = (filename: string, content = pdf) => ({
      id: filename,
      filename,
      content_type: 'application/pdf',
      content: content.toString('base64'),
    })
    const long = 'x'.repeat(200)
    const email = (text: string, attachments: ReturnType<typeof file>[]) => ({
      to: [`reply+${sent!.token}@reply.example.com`],
      from: address,
      subject: 'Re: Your papers',
      text,
      message_id: `<${crypto.randomUUID()}@mail.example>`,
      attachments,
    })
    await answer(
      request,
      email('Here they are\n\nOn 3 Apr 2026, Olga wrote:\n> Please send them', [
        file('cv.pdf'),
        file('false.pdf', Buffer.from('<script>')),
      ]),
    )
    const files = page.getByRole('list', { name: 'Attachments' })
    await expect(async () => {
      await page.reload()
      await openTab(page, 'Emails')
      await expect(files).toHaveCount(1, { timeout: 1000 })
    }).toPass()
    await expect(files.getByRole('listitem')).toHaveText([
      'Download cv.pdf',
      'false.pdf Not saved',
    ])
    await expect(files.getByRole('link')).toHaveCount(1)
    const limits = page.getByText(
      'HirePug could not save every file. It takes PDF, DOC and DOCX files of up to 10 MB, at most 20 per email.',
    )
    await expect(limits).toHaveCount(1)

    const download = async () => {
      // Does not leave the page, or the browser would ask about this.
      const [saved] = await Promise.all([
        page.waitForEvent('download'),
        files.getByRole('link', { name: 'Download cv.pdf' }).click(),
      ])
      expect(saved.suggestedFilename()).toBe('cv.pdf')
      expect(readFileSync(await saved.path())).toEqual(pdf)
    }
    await message(page).fill('A draft')
    await download()
    await expect(message(page)).toHaveValue('A draft')
    await message(page).fill('')

    // Only saved files, with names that try to break out, and no text.
    await answer(
      request,
      email('', [file(`${long}.pdf`), file('<b>cv</b>\u202E.pdf')]),
    )
    await expect(async () => {
      await page.reload()
      await openTab(page, 'Emails')
      await expect(files).toHaveCount(2, { timeout: 1000 })
    }).toPass()
    await expect(page.getByText('This email has no text.')).toHaveCount(1)
    await expect(files.last().getByRole('link')).toHaveText([
      `Download ${long.slice(4)}.pdf`,
      'Download <b>cv</b>.pdf',
    ])
    await expect(limits).toHaveCount(1)
    await page.setViewportSize({ width: 375, height: 700 })
    expect(await fits(page)).toBe(true)
    const link = (await files.last().getByRole('link').first().boundingBox())!
    expect(link.x + link.width).toBeLessThan(375)
    await page.setViewportSize({ width: 1280, height: 700 })

    await report(request, 'email.bounced', { tags: { record: sent!.id } })
    await page.reload()
    await openTab(page, 'Emails')
    await expect(page.getByText('Not delivered')).toHaveCount(1)
    await expect(
      messages(page).filter({ hasText: 'Not delivered' }),
    ).toContainText('Please send them')
    await openTab(page, 'Activity')
    await expect(
      page
        .getByRole('tabpanel', { name: 'Activity' })
        .getByText('Not delivered'),
    ).toHaveCount(1)

    await page.getByRole('link', { name: /see all applications/ }).click()
    await page.getByRole('group').filter({ hasText: '3 emails' }).click()
    await expect(page.getByText('Not delivered')).toHaveCount(1)
    await expect(files).toHaveCount(2)
    await download()
    await page.setViewportSize({ width: 375, height: 700 })
    expect(await fits(page)).toBe(true)
  })

  test('an answer arrives, is marked, and is read', async ({
    page,
    browser,
    request,
  }) => {
    const outside: string[] = []
    page.on('request', (asked) => {
      if (asked.url().includes('evil.example')) outside.push(asked.url())
    })
    const owner = await signUpWithCompany(page, 'Olga Owner', 'Answer Mill')
    await createDraft(page, 'Miller', 'Grind')
    const address = await addCandidate(page, 'Ann One')
    const id = applicationId(page)

    await page.getByRole('button', { name: 'Send email' }).click()
    await expect(emailsTab(page)).toHaveAttribute('aria-selected', 'true')
    await expect(message(page)).toBeFocused()
    await expect(message(page)).toBeInViewport()
    await expect(subject(page)).toHaveValue('')
    await subject(page).fill('Your interview')
    await message(page).fill('Hi [first name], are you free?')
    await send(page).click()
    await expect(page.getByText('Email queued')).toBeVisible()
    await expect(messages(page)).toContainText(['Hi Ann, are you free?'])
    await expect(message(page)).toHaveValue('')
    await expect(message(page)).toBeFocused()
    await expect(subject(page)).toHaveValue('Re: Your interview')
    await expect(messages(page).getByText('Sending')).toHaveCount(0, {
      timeout: 10_000,
    })

    const [sent] = await queryDatabase<{ token: string; message_id: string }>(
      'careers',
      `select reply_token as token, message_id from application
       join email_message on application_id = application.id
       where application.id = $1`,
      [id],
    )
    const email = {
      to: [`reply+${sent!.token}@reply.example.com`],
      from: address,
      subject: 'Re: Your interview',
      html: `<p>Yes, <b>gladly</b> &lt;b&gt;</p><script>document.title = 'x'</script>
        <img src="https://evil.example/a.png" onerror="document.title = 'x'">
        <div>On 3 Apr 2026, Olga &lt;olga@example.com&gt; wrote:</div>
        <blockquote>Are you free?<img src="https://evil.example/b.png"></blockquote>`,
      message_id: `<${crypto.randomUUID()}@mail.example>`,
      headers: { From: `Ann <${address}>`, 'In-Reply-To': sent!.message_id },
    }
    await answer(request, email)
    await answer(request, email)
    const notifications = () =>
      queryDatabase<{ to: string; subject: string }>(
        'careers',
        `select "to", subject from email_message
         where application_id = $1 and direction = 'out' and not to_candidate`,
        [id],
      )
    await expect
      .poll(notifications)
      .toEqual([{ to: owner, subject: 'New answer from Ann One: Miller' }])

    // Everywhere, until someone opens the tab.
    const expectMarks = async (count: number) => {
      // From the application back to its job.
      await page.getByRole('link', { name: 'Miller', exact: true }).click()
      const card = page.getByRole('link', { name: 'Ann One' })
      await expect(card).toBeVisible()
      await expect(newEmail(page)).toHaveCount(count)
      await page.getByRole('button', { name: 'Table' }).click()
      await expect(page.getByRole('row', { name: /Ann One/ })).toBeVisible()
      await expect(newEmail(page)).toHaveCount(count)
      await page
        .getByRole('navigation', { name: 'Main' })
        .getByRole('link', { name: 'Candidates' })
        .click()
      await expect(
        page.getByRole('heading', { name: 'Candidates' }),
      ).toBeVisible()
      await expect(newEmail(page)).toHaveCount(count)
      await page.getByRole('link', { name: 'Ann One' }).click()
      await expect(page.getByRole('heading', { name: 'Emails' })).toBeVisible()
      // On the application and on its emails.
      await expect(newEmail(page)).toHaveCount(count * 2)
    }
    await page.reload()
    await expect(emailsTab(page)).toHaveText('Emails 1 new')
    await expectMarks(1)
    const summary = page.getByRole('group').filter({ hasText: '2 emails' })
    await summary.click()
    await expect(summary).toContainText('Yes, gladly <b>')
    await expect(summary.locator('img, script, textarea')).toHaveCount(0)
    await page.reload()
    await expect(newEmail(page)).toHaveCount(2)

    await page.getByRole('link', { name: 'Miller', exact: true }).click()
    await expect(emailsTab(page)).toHaveText('Emails 1 new')
    await openTab(page, 'Emails')
    await expect(emailsTab(page)).toHaveText('Emails')
    const received = messages(page).nth(1)
    await expect(received.getByText('New', { exact: true })).toBeVisible()
    await expect(received).toContainText('Yes, gladly <b>')
    await expect(received.getByText('Are you free?')).toHaveCount(0)
    await received.getByRole('button', { name: 'Show quoted text' }).click()
    await expect(received.getByText('Are you free?')).toBeVisible()
    await expect(received.locator('img, script')).toHaveCount(0)
    await expect(page.getByText("Not the candidate's address.")).toHaveCount(0)
    await openTab(page, 'Activity')
    await openTab(page, 'Emails')
    await expect(received.getByText('New', { exact: true })).toBeVisible()
    await page.goBack()
    await expect(page.getByRole('heading', { name: 'Emails' })).toBeVisible()
    await expect(newEmail(page)).toHaveCount(0)
    await page.getByRole('link', { name: 'Miller', exact: true }).click()
    await expect(emailsTab(page)).toHaveText('Emails')
    await expectMarks(0)
    await expect(page).not.toHaveTitle('x')
    expect(outside).toEqual([])
    expect(await notifications()).toHaveLength(1)

    // The link in the notification, for someone who has to sign in first.
    const link = await emailedLink('careers', owner, 'New answer')
    for (const width of [1280, 375]) {
      // As if nobody has read it yet.
      await queryDatabase(
        'careers',
        'update email_message set read_at = null where application_id = $1',
        [id],
      )
      const visitor = await newVisitor(browser, site)
      await visitor.setViewportSize({ width, height: 700 })
      await visitor.goto(link)
      await visitor.getByLabel('Email').fill(owner)
      await visitor.getByLabel('Password').fill(password)
      await visitor.getByRole('button', { name: 'Sign in' }).click()
      await expect(
        visitor.getByRole('heading', { name: 'Ann One' }),
      ).toBeVisible()
      await expect(emailsTab(visitor)).toHaveAttribute('aria-selected', 'true')
      await expect(messages(visitor)).toHaveCount(2)
      // The link leads to the new email, not to the top of the page.
      const unread = messages(visitor).nth(1).getByText('Re: Your interview')
      await expect(unread).toBeInViewport()
      await expect(emailsTab(visitor)).toHaveText('Emails')
      await expect(unread).toBeInViewport()
      // And it does not hold on to someone who goes on, also when that is slow.
      await visitor.route('**/_serverFn/**', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 500))
        await route.continue()
      })
      await visitor.getByRole('link', { name: /see all applications/ }).click()
      await expect(visitor).toHaveURL(/\/dashboard\/candidates\/[\w-]+$/)
      await expect(
        visitor.getByRole('heading', { name: 'Applications' }),
      ).toBeVisible()
      await expect(visitor).toHaveURL(/\/dashboard\/candidates\/[\w-]+$/)
      await visitor.context().close()
    }
  })
})

test('a long conversation shows its latest emails, and its new ones', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Long Letters')
  await createBoard(page, 'Baker', { Applied: ['Ann One', 'Ben Two'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  const from = 'Ann.One@Example.com'
  await addEmails(
    applicationId(page),
    Array.from({ length: 8 }, (_, index) => ({
      from: index % 2 ? from : undefined,
      subject: `Email ${index + 1}`,
      body: index === 7 ? 'word '.repeat(20_000) : `Text ${index + 1}`,
      read: true,
    })),
  )
  await page.reload()
  await openTab(page, 'Emails')
  await expect(messages(page)).toContainText(
    [4, 5, 6, 7, 8].map((number) => `Email ${number}`),
  )

  const long = messages(page).last()
  const height = async () => (await long.boundingBox())!.height
  expect(await height()).toBeLessThan(700)
  const all = long.getByRole('button', { name: 'Show all' })
  await all.focus()
  await page.keyboard.press('Enter')
  await expect.poll(height).toBeGreaterThan(5000)
  const less = long.getByRole('button', { name: 'Show less' })
  await expect(less).toBeFocused()
  await less.scrollIntoViewIfNeeded()
  await page.keyboard.press('Enter')
  await expect.poll(height).toBeLessThan(700)
  await expect(all).toBeFocused()
  await expect(all).toBeInViewport()

  const fourth = page.getByText('Text 4', { exact: true })
  await fourth.scrollIntoViewIfNeeded()
  const { y } = (await fourth.boundingBox())!
  await page.getByRole('button', { name: 'Show 3 earlier emails' }).click()
  await expect(messages(page)).toHaveCount(8)
  await expect(messages(page).first()).toBeFocused()
  await expect
    .poll(async () => (await fourth.boundingBox())!.y)
    .toBeCloseTo(y, 0)

  await page.goBack()
  await page.getByRole('link', { name: 'Ben Two' }).click()
  await expect(page.getByRole('heading', { name: 'Ben Two' })).toBeVisible()
  await addEmails(
    applicationId(page),
    Array.from({ length: 14 }, (_, index) => ({ from, read: index < 2 })),
  )
  await page.reload()
  await expect(emailsTab(page)).toHaveText('Emails 12 new')
  // The mark is not cut off on a phone.
  await page.setViewportSize({ width: 375, height: 700 })
  expect(
    await page
      .getByRole('tablist', { name: 'Timeline' })
      .evaluate((row) => row.scrollWidth <= row.clientWidth),
  ).toBe(true)
  await openTab(page, 'Emails')
  await expect(messages(page)).toHaveCount(12)
  await expect(
    page.getByRole('button', { name: 'Show 2 earlier emails' }),
  ).toBeVisible()
})

test('warns about another address, on a phone too', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Odd Senders')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  const word = 'Donaudampfschifffahrtselektrizitaetenhauptbetriebswerk'.repeat(
    3,
  )
  await addEmails(applicationId(page), [
    { from: 'ANN.ONE@EXAMPLE.COM', body: 'Mine' },
    { from: 'other@example.com', name: 'Ann.One@example.com' },
    {
      from: `${word}@example.com`,
      name: word,
      subject: word,
      body: `${word}\n\nOn 3 Apr 2026 Olga wrote:\n> ${word}`,
    },
  ])
  await page.reload()
  await openTab(page, 'Emails')
  const warning =
    "Not the candidate's address. Their details say Ann.One@example.com."
  await expect(messages(page).nth(0)).not.toContainText(warning)
  await expect(messages(page).nth(1)).toContainText(warning)
  await expect(messages(page).nth(1)).toContainText('other@example.com')
  await expect(messages(page).nth(2)).toContainText(warning)
  await expect(page.getByText('It does not prove who wrote it.')).toBeVisible()

  await page.setViewportSize({ width: 375, height: 700 })
  await page.getByRole('button', { name: 'Show quoted text' }).click()
  expect(await fits(page)).toBe(true)
  for (const item of await messages(page).all()) {
    expect(await item.evaluate((li) => li.scrollWidth <= li.clientWidth)).toBe(
      true,
    )
  }
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.getByRole('button', { name: 'Send email' }).click()
  await expect(message(page)).toBeFocused()
  await expect(message(page)).toBeInViewport()

  await page.getByRole('link', { name: /see all applications/ }).click()
  await page.getByRole('group').filter({ hasText: '3 emails' }).click()
  await expect(page.getByText(warning)).toHaveCount(2)
  await expect(page.getByRole('textbox')).toHaveCount(0)
  expect(await fits(page)).toBe(true)
  await page.getByRole('link', { name: 'Answer' }).click()
  await expect(emailsTab(page)).toHaveAttribute('aria-selected', 'true')
  await expect(message(page)).toBeFocused()
  await expect(message(page)).toBeInViewport()
})

test('the Emails tab opens at the first new email', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'First News')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  const id = applicationId(page)
  const from = 'ann.one@example.com'
  await addEmails(id, [
    ...Array.from({ length: 4 }, () => ({ from, body: lines(30), read: true })),
    // Taller than the screen on a phone.
    { from, name: 'Ann', subject: 'The new one', body: lines(30) },
  ])
  const sender = messages(page).last().getByText('Ann', { exact: true })
  for (const [width, height] of [
    [1280, 700],
    [375, 500],
  ] as const) {
    await page.setViewportSize({ width, height })
    await queryDatabase(
      'open',
      `update email_message set read_at = null
       where application_id = $1 and subject = 'The new one'`,
      [id],
    )
    await page.reload()
    await expect(emailsTab(page)).toHaveText('Emails 1 new')
    await openTab(page, 'Emails')
    await expect(sender).toBeInViewport()
    await expect(page.getByText('The new one').last()).toBeInViewport()
    await expect(emailsTab(page)).toHaveText('Emails')
    await expect(sender).toBeInViewport()
    expect(await isRead(id)).toEqual(Array(5).fill(true))

    // With the keyboard, which leaves the focus on the tab.
    await queryDatabase(
      'open',
      `update email_message set read_at = null
       where application_id = $1 and subject = 'The new one'`,
      [id],
    )
    await page.reload()
    await page.getByRole('tab', { name: 'Notes' }).click()
    await page.keyboard.press('ArrowRight')
    await expect(emailsTab(page)).toBeFocused()
    await expect(sender).toBeInViewport()
    await expect(emailsTab(page)).toHaveText('Emails')

    // Nothing new, so nothing moves.
    await page.reload()
    await emailsTab(page).scrollIntoViewIfNeeded()
    const before = await scrollY(page)
    await openTab(page, 'Emails')
    await expect(messages(page)).toHaveCount(5)
    await lookAtIt(page)
    expect(await scrollY(page)).toBe(before)
  }

  // One that arrives now does not move the page either.
  await addEmails(id, [{ from, subject: 'Later', body: lines(30) }])
  // `addEmails` makes it as old as the first one.
  await queryDatabase(
    'open',
    `update email_message set created_at = now()
     where application_id = $1 and subject = 'Later'`,
    [id],
  )
  const before = await scrollY(page)
  // As when someone comes back to the browser tab. Data of less than a second
  // old is not loaded again.
  await expect(async () => {
    await page.evaluate(() =>
      window.dispatchEvent(new Event('visibilitychange')),
    )
    await expect(emailsTab(page)).toHaveText('Emails 1 new', { timeout: 500 })
  }).toPass()
  await expect(messages(page)).toHaveCount(6)
  await lookAtIt(page)
  expect(await scrollY(page)).toBe(before)
  expect(await isRead(id)).toEqual([...Array(5).fill(true), false])
  await messages(page).last().scrollIntoViewIfNeeded()
  await expect(emailsTab(page)).toHaveText('Emails')
})

test('only emails that were on the screen count as read', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Seen Letters')
  await createBoard(page, 'Baker', { Applied: ['Ann One', 'Ben Two'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  const id = applicationId(page)
  await addEmails(
    id,
    Array.from({ length: 12 }, () => ({
      from: 'ann.one@example.com',
      body: lines(12),
    })),
  )
  const unread = async () => (await isRead(id)).filter((read) => !read).length
  const expectUnread = async (count: number) => {
    await expect(emailsTab(page)).toHaveText(`Emails ${count} new`)
    expect(await unread()).toBe(count)
  }
  await page.reload()
  await expect(emailsTab(page)).toHaveText('Emails 12 new')

  // Past it and back.
  await page.getByRole('button', { name: 'Next candidate' }).click()
  await expect(page.getByRole('heading', { name: 'Ben Two' })).toBeVisible()
  await page.getByRole('button', { name: 'Previous candidate' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  await lookAtIt(page)
  await expectUnread(12)

  // To write, which is below all of them.
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 700 })
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.getByRole('button', { name: 'Send email' }).click()
    await expect(message(page)).toBeFocused()
    await expect(message(page)).toBeInViewport()
    await expect(messages(page).first()).not.toBeInViewport()
    await openTab(page, 'Activity')
  }
  await lookAtIt(page)
  const hidden = await unread()
  expect(hidden).toBeGreaterThan(9)

  await page.getByRole('link', { name: /see all applications/ }).click()
  await page.getByRole('group').filter({ hasText: '12 emails' }).click()
  for (const slow of [false, true]) {
    if (slow) await slowDown(page)
    await page.setViewportSize({ width: slow ? 1280 : 375, height: 700 })
    await page.getByRole('link', { name: 'Answer' }).click()
    await expect(message(page)).toBeFocused()
    await expect(message(page)).toBeInViewport()
    await lookAtIt(page)
    await expect(message(page)).toBeFocused()
    await expectUnread(hidden)
    if (slow) break
    await page.goBack()
    await page.getByRole('group').filter({ hasText: '12 emails' }).click()
  }

  // Away and back before the other page is there.
  await page.getByRole('link', { name: /see all applications/ }).click()
  await page.waitForURL(/\/candidates\//)
  await page.goBack()
  await expect(page).toHaveURL(/\/applications\//)
  await expect(emailsTab(page)).toHaveAttribute('aria-selected', 'true')
  await page.waitForTimeout(3000)
  await expect(messages(page).nth(5)).not.toBeInViewport()
  await expectUnread(hidden)
  await page.unrouteAll({ behavior: 'wait' })

  // Without a reload, the lists know that there are more.
  const expectMarks = async (count: number) => {
    await page.getByRole('link', { name: 'Baker', exact: true }).click()
    await expect(page.getByRole('link', { name: 'Ann One' })).toBeVisible()
    await expect(newEmail(page)).toHaveCount(count)
    await page.getByRole('button', { name: 'Table' }).click()
    await expect(page.getByRole('row', { name: /Ann One/ })).toBeVisible()
    await expect(newEmail(page)).toHaveCount(count)
    await page.getByRole('link', { name: 'Ann One' }).click()
    await page.getByRole('link', { name: /see all applications/ }).click()
    await expect(page.getByRole('heading', { name: 'Emails' })).toBeVisible()
    await expect(newEmail(page)).toHaveCount(count * 2)
    await page.getByRole('link', { name: 'Baker', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  }
  await expectMarks(1)
  await openTab(page, 'Emails')
  await expect(messages(page).first()).toBeInViewport()
  await expect(emailsTab(page)).toHaveText(/^Emails \d+ new$/)
  await expect.poll(unread).toBeLessThan(hidden)
  await lookAtIt(page)
  expect((await isRead(id)).slice(4, 9)).toEqual(Array(5).fill(false))
  await expectMarks(1)
  await openTab(page, 'Emails')
  for (const email of await messages(page).all()) {
    await email.scrollIntoViewIfNeeded()
    await lookAtIt(page)
  }
  await expect(emailsTab(page)).toHaveText('Emails')
  expect(await unread()).toBe(0)
  await expectMarks(0)
})

test('the link to new emails works after signing in, and after Back', async ({
  page,
  browser,
}) => {
  const owner = await signUpWithCompany(page, 'Olga Owner', 'Linked News')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  const id = applicationId(page)
  const from = 'ann.one@example.com'
  await addEmails(id, [
    ...Array.from({ length: 4 }, () => ({ from, body: lines(12), read: true })),
    ...Array.from({ length: 6 }, (_, index) => ({
      from,
      subject: `New ${index + 1}`,
      body: lines(12),
    })),
  ])
  const link = `/dashboard/applications/${id}?tab=emails#timeline`
  const makeNew = () =>
    queryDatabase(
      'open',
      `update email_message set read_at = null
       where application_id = $1 and subject like 'New %'`,
      [id],
    )
  for (const width of [1280, 375]) {
    // Signed in already, and with a reload.
    await page.setViewportSize({ width, height: 700 })
    for (const open of [() => page.goto(link), () => page.reload()]) {
      await makeNew()
      await open()
      await expect(emailsTab(page)).toHaveText(/^Emails [1-5] new$/)
      await lookAtIt(page)
      await expect(
        messages(page).getByText('New 1', { exact: true }),
      ).toBeInViewport()
      expect((await isRead(id)).at(-1)).toBe(false)
    }

    await makeNew()
    const visitor = await newVisitor(browser, new URL(page.url()).origin)
    await visitor.setViewportSize({ width, height: 700 })
    await visitor.goto(link)
    await visitor.getByLabel('Email').fill(owner)
    await visitor.getByLabel('Password').fill(password)
    await visitor.getByRole('button', { name: 'Sign in' }).click()
    const first = messages(visitor).getByText('New 1', { exact: true })
    await expect(first).toBeInViewport()
    await expect(emailsTab(visitor)).toHaveText(/^Emails [1-5] new$/)
    await lookAtIt(visitor)
    await expect(first).toBeInViewport()
    expect((await isRead(id)).slice(-3)).toEqual([false, false, false])

    // The sign-in page sends them to it again.
    await visitor.goBack()
    await expect(visitor).toHaveURL(/\/sign-in/)
    await visitor.reload()
    await expect(visitor).toHaveURL(/\/applications\//)
    await expect(emailsTab(visitor)).toHaveText(/^Emails [1-5] new$/)
    await lookAtIt(visitor)
    expect((await isRead(id)).at(-1)).toBe(false)
    await visitor.context().close()
  }
})

test('an email that is not sent is not lost', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Kept Drafts')
  await createBoard(page, 'Baker', { Applied: ['Ann One', 'Ben Two'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  await addEmails(applicationId(page), [{ subject: 'Re: Your [big] day' }])
  await page.reload()
  await page.getByRole('button', { name: 'Send email' }).click()
  await expect(subject(page)).toHaveValue('Re: Your (big) day')

  const questions: string[] = []
  page.on('dialog', async (dialog) => {
    questions.push(dialog.type())
    await dialog.dismiss()
  })
  const next = page.getByRole('button', { name: 'Next candidate' })
  const template = composer(page).getByLabel('Template')
  // Nothing was written yet, or only spaces.
  await message(page).fill('  ')
  await next.click()
  await expect(page.getByRole('heading', { name: 'Ben Two' })).toBeVisible()
  await page.getByRole('button', { name: 'Previous candidate' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  expect(questions).toEqual([])

  await page.getByRole('button', { name: 'Send email' }).click()
  // Also what only comes from a template.
  await template.selectOption('Interview invitation')
  await expect(subject(page)).toHaveValue('Your interview for Baker')
  await expect(message(page)).toHaveValue(/^Hi Ann,/)
  await next.click()
  await expect.poll(() => questions).toEqual(['confirm'])
  await message(page).fill('Wait [nobody]')
  await send(page).click()
  await expect(
    composer(page).getByText("HirePug can't fill in [nobody]."),
  ).toBeVisible()
  await addEmails(applicationId(page), [
    { from: 'ann.one@example.com', subject: 'Newer' },
  ])
  // Loads the data of the page again.
  await openTab(page, 'Notes')
  await page.getByLabel('Add a note').fill('Hm')
  await page.getByRole('button', { name: 'Add note' }).click()
  await expect(emailsTab(page)).toHaveText('Emails 1 new')
  await openTab(page, 'Emails')
  await expect(messages(page)).toHaveCount(2)
  await expect(subject(page)).toHaveValue('Your interview for Baker')
  await expect(message(page)).toHaveValue('Wait [nobody]')
  await page.getByRole('link', { name: /see all applications/ }).click()
  await expect.poll(() => questions).toEqual(['confirm', 'confirm'])
  await page.evaluate(() => window.location.reload())
  await expect
    .poll(() => questions)
    .toEqual(['confirm', 'confirm', 'beforeunload'])
  await expect(message(page)).toHaveValue('Wait [nobody]')
  await message(page).fill('Wait')
  await send(page).click()
  await expect(message(page)).toHaveValue('')
  await expect(template).toHaveValue('')
  await next.click()
  await expect(page.getByRole('heading', { name: 'Ben Two' })).toBeVisible()
  expect(questions).toHaveLength(3)
})

test.describe('with billing on', () => {
  test.use({ baseURL: 'http://localhost:3105' })

  test('answers are marked as read in a read-only company', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Paused Post')
    await createDraft(page, 'Baker', 'Bread')
    await addCandidate(page, 'Ann One')
    await addEmails(
      applicationId(page),
      [{ from: 'other@example.com' }],
      'billing',
    )
    await queryDatabase(
      'billing',
      `update subscription set trial_ends_at = now() - interval '1 day'
       from organization
       where organization.id = organization_id and name = $1`,
      ['Paused Post'],
    )
    await page.reload()
    await expect(page.getByText('This account is read-only')).toBeVisible()
    await expect(emailsTab(page)).toHaveText('Emails 1 new')
    await openTab(page, 'Emails')
    await expect(emailsTab(page)).toHaveText('Emails')
  })
})
