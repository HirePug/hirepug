import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type {
  APIRequestContext,
  Locator,
  Page,
  Request,
} from '@playwright/test'
import {
  addCandidate,
  addTeammate,
  comeBack,
  composer,
  createBoard,
  createDraft,
  emailedLink,
  expect,
  holdScripts,
  loseAnswer,
  newVisitor,
  openTab,
  password,
  queryDatabase,
  shareJobs,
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

const reviewPath = '/dashboard/candidates/needs-review'
/** On the Candidates page. */
const reviewLink = (page: Page) =>
  page.getByRole('link', { name: /emails? needs? review$/ })
const toReview = (page: Page) => page.getByRole('main').locator('ol > li[id]')
const attachIn = (page: Page, text: string) =>
  toReview(page)
    .filter({ hasText: text })
    .getByRole('button', { name: 'Attach' })

/** Stores emails under "Needs review" from candidates of a company, by name. The
 * first is the newest. */
const addToReview = (
  company: string,
  emails: { of: string; subject: string; name?: string; body?: string }[],
  server: 'open' | 'billing' = 'open',
) =>
  queryDatabase(
    server,
    `insert into email_message
       (organization_id, candidate_id, direction, "to", status, from_name,
        from_address, subject, body, created_at)
     select candidate.organization_id, candidate.id, 'in', '', 'sent', t.name,
       candidate.email, t.subject, coalesce(t.body, 'Hi'),
       now() - interval '1 minute' * t.position
     from organization
     join candidate on candidate.organization_id = organization.id
     join rows from (
       json_to_recordset($2::json) as ("of" text, subject text, name text, body text)
     ) with ordinality as t ("of", subject, name, body, position)
       on candidate.full_name = t."of"
     where organization.name = $1`,
    [company, JSON.stringify(emails)],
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

    await queryDatabase(
      'careers',
      'update notification set read_at = null where application_id = $1',
      [id],
    )
    await page.goto('/dashboard/feed')
    await expect(page).toHaveTitle('(1) Notifications · HirePug')
    await page.getByRole('link', { name: 'New answer from Ann One' }).click()
    await expect(emailsTab(page)).toHaveAttribute('aria-selected', 'true')
    await expect(received).toBeInViewport()
    await expect(page).toHaveTitle('Ann One, Miller · HirePug')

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

  test('a new email from a candidate is attached by hand', async ({
    page,
    browser,
    request,
  }) => {
    const outside: string[] = []
    page.on('request', (asked) => {
      if (asked.url().includes('evil.example')) outside.push(asked.url())
    })
    await signUpWithCompany(page, 'Olga Owner', 'Unsorted Mail')
    const member = await addTeammate(page, browser, 'Mia Member')
    await createDraft(page, 'Baker', 'Bread')
    await createDraft(page, 'Miller', 'Grind')
    const address = await addCandidate(page, 'Ann One')
    const inMiller = applicationId(page)
    const [other] = await queryDatabase<{ id: string }>(
      'careers',
      `insert into application
         (organization_id, job_id, candidate_id, stage_id, origin)
       select job.organization_id, job.id, candidate_id, stage.id, 'sourced'
       from application
       join job on job.organization_id = application.organization_id
         and job.title = 'Baker'
       join stage on stage.job_id = job.id and stage.name = 'Applied'
       where application.id = $1
       returning id`,
      [inMiller],
    )
    // Leads the job, and still has nothing to do with the list.
    await queryDatabase(
      'careers',
      `update job_member set user_id = member.user_id
       from member where member.organization_id = job_member.organization_id
         and member.role = 'member'
         and job_id = (select job_id from application where id = $1)`,
      [inMiller],
    )

    const pdf = Buffer.from('%PDF-1.7 the real one')
    await answer(request, {
      to: ['hello@reply.example.com'],
      from: address.toUpperCase(),
      subject: 'A question <b>',
      html: `<p>Is it <b>far</b>? &lt;i&gt;</p><script>document.title = 'x'</script>
        <img src="https://evil.example/a.png" onerror="document.title = 'x'">`,
      message_id: `<${crypto.randomUUID()}@mail.example>`,
      headers: { From: `Ann <${address}>` },
      attachments: [
        {
          id: '1',
          filename: 'cv.pdf',
          content_type: 'application/pdf',
          content: pdf.toString('base64'),
        },
      ],
    })
    await expect(async () => {
      await page.goto('/dashboard/candidates')
      await expect(reviewLink(page)).toHaveText('1 email needs review', {
        timeout: 1000,
      })
    }).toPass()

    await member.goto('/dashboard/candidates')
    await expect(member.getByRole('row', { name: /Ann One/ })).toBeVisible()
    await expect(reviewLink(member)).toHaveCount(0)
    await member.goto(reviewPath)
    await expect(
      member.getByRole('heading', { name: 'Page not found' }),
    ).toBeVisible()
    await expect(member.getByText('Ann')).toHaveCount(0)

    await reviewLink(page).click()
    const email = toReview(page)
    await expect(email).toContainText('A question <b>')
    await expect(email).toContainText('Is it far? <i>')
    await expect(email.locator('img, script')).toHaveCount(0)
    await expect(email.getByRole('link', { name: 'Ann One' })).toBeVisible()
    const file = email.getByRole('link', { name: 'Download cv.pdf' })
    const path = (await file.getAttribute('href'))!
    expect((await page.request.get(path)).status()).toBe(200)
    expect((await member.request.get(path)).status()).toBe(404)

    // Without a choice, nothing happens.
    await attachIn(page, 'A question').click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('radio')).toHaveCount(2)
    await dialog.getByRole('button', { name: 'Attach email' }).click()
    await expect(dialog.getByRole('alert')).toHaveText('Choose an application.')
    const sent: Request[] = []
    page.on('request', (asked) => {
      if (asked.method() === 'POST') sent.push(asked)
    })
    // One that the member may not send either.
    await page.route(
      '**/_serverFn/**',
      async (route) => {
        const {
          cookie: _,
          'x-page-person': __,
          ...headers
        } = await route.request().allHeaders()
        const refused = await member.request.post(route.request().url(), {
          headers: Object.fromEntries(
            Object.entries(headers).filter(([name]) => !name.startsWith(':')),
          ),
          data: route.request().postData()!,
        })
        expect(refused.status()).toBe(403)
        await route.continue()
      },
      { times: 1 },
    )
    await dialog.getByRole('radio', { name: 'Miller' }).check()
    await expect(dialog.getByRole('alert')).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Attach email' }).click()
    await expect(page.getByText('Attached to Miller')).toBeVisible()
    expect(sent).toHaveLength(1)
    await expect(page.getByText('No emails to review')).toBeVisible()
    await expect(
      page.getByRole('heading', { name: 'Needs review' }),
    ).toBeFocused()
    await page.getByRole('link', { name: 'All candidates' }).click()
    await expect(page.getByRole('row', { name: /Ann One/ })).toHaveCount(2)
    await expect(reviewLink(page)).toHaveCount(0)
    await expect(newEmail(page)).toHaveCount(1)

    await page.goto(`/dashboard/applications/${other!.id}`)
    await expect(emailsTab(page)).toHaveText('Emails')
    await page.goto(`/dashboard/applications/${inMiller}`)
    await expect(emailsTab(page)).toHaveText('Emails 1 new')
    await openTab(page, 'Emails')
    await expect(messages(page)).toContainText(['Is it far? <i>'])
    await expect(messages(page).getByText('New', { exact: true })).toBeVisible()
    expect((await member.request.get(path)).status()).toBe(200)
    await expect(page).not.toHaveTitle('x')
    expect(outside).toEqual([])
  })
})

test('emails under "Needs review" leave the list one by one', async ({
  page,
  browser,
}) => {
  test.slow()
  const company = 'Sorted Mail'
  await signUpWithCompany(page, 'Olga Owner', company)
  await page.goto('/dashboard/candidates')
  await expect(page.getByText('No candidates yet')).toBeVisible()
  await expect(reviewLink(page)).toHaveCount(0)
  await page.goto(reviewPath)
  const heading = page.getByRole('heading', { name: 'Needs review' })
  await expect(heading).toBeVisible()
  await expect(page.getByText('No emails to review')).toBeVisible()

  // Long words, on a phone.
  const name = 'Wolfeschlegelsteinhausenbergerdorffsson'.slice(0, 38)
  const job = 'Donaudampfschifffahrt'.repeat(6).slice(0, 120)
  await createBoard(page, job, { Applied: [name, 'Ann One'] })
  await addToReview(company, [
    { of: name, subject: 'First', name, body: lines(60) },
    { of: 'Ann One', subject: 'Second' },
    { of: 'Ann One', subject: 'Third' },
    { of: 'Ann One', subject: 'Fourth' },
  ])
  await page.setViewportSize({ width: 375, height: 700 })
  await page.goto('/dashboard/candidates')
  await expect(reviewLink(page)).toHaveText('4 emails need review')
  expect(await fits(page)).toBe(true)
  await reviewLink(page).click()
  await expect(toReview(page)).toHaveCount(4)
  expect(await fits(page)).toBe(true)

  const dialog = page.getByRole('dialog')
  const attach = (index: number) =>
    toReview(page).nth(index).getByRole('button', { name: 'Attach' })
  const discard = (index: number) =>
    toReview(page).nth(index).getByRole('button', { name: 'Discard' })
  const question = page.getByRole('alertdialog', {
    name: 'Discard this email?',
  })
  await attach(0).click()
  // The only application is chosen, but not attached to yet.
  await expect(dialog.getByRole('radio', { name: job })).toBeChecked()
  expect(
    await dialog.evaluate((box) => box.scrollWidth <= box.clientWidth),
  ).toBe(true)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(attach(0)).toBeFocused()

  // Nothing is lost when it fails.
  await attach(0).click()
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  )
  const submit = dialog.getByRole('button', { name: 'Attach email' })
  await submit.click()
  await expect(dialog.getByRole('alert')).toContainText('could not be reached')
  await expect(dialog.getByRole('radio', { name: job })).toBeChecked()
  await page.unrouteAll({ behavior: 'wait' })
  await submit.click()
  await expect(page.getByText(`Attached to ${job}`)).toBeVisible()
  await expect(toReview(page)).toHaveCount(3)
  // The next email has its place, and is in view from its start.
  await expect(toReview(page).first()).toBeFocused()
  await expect(toReview(page).first().getByText('Second')).toBeInViewport()

  await page.setViewportSize({ width: 1280, height: 700 })
  await discard(1).click()
  await question.getByRole('button', { name: 'Cancel' }).click()
  await expect(question).toHaveCount(0)
  await expect(discard(1)).toBeFocused()
  await expect(toReview(page)).toHaveCount(3)

  // Someone else was faster, with the dialog open and with only the list.
  const second = await browser.newContext({
    storageState: await page.context().storageState(),
    baseURL: new URL(page.url()).origin,
  })
  const elsewhere = await second.newPage()
  await elsewhere.goto(reviewPath)
  await expect(attachIn(elsewhere, 'Second')).toBeEnabled()
  await attachIn(elsewhere, 'Second').click()
  await discard(0).click()
  await question.getByRole('button', { name: 'Discard' }).click()
  await expect(page.getByText('Email discarded')).toBeVisible()
  await expect(toReview(page)).toHaveCount(2)
  await expect(toReview(page).first()).toBeFocused()
  await elsewhere
    .getByRole('dialog')
    .getByRole('button', { name: 'Attach email' })
    .click()
  await expect(
    elsewhere.getByText('This email is no longer on the list.'),
  ).toBeVisible()
  await expect(elsewhere.getByRole('dialog')).toHaveCount(0)
  await expect(toReview(elsewhere)).toHaveCount(2)
  await expect(toReview(elsewhere).first()).toBeFocused()
  await second.close()

  // The last one in the list, and then the last one of all.
  for (const left of [1, 0]) {
    await discard(left).click()
    await question.getByRole('button', { name: 'Discard' }).click()
    await expect(toReview(page)).toHaveCount(left)
    await expect(left ? toReview(page).first() : heading).toBeFocused()
  }
  await expect(page.getByText('No emails to review')).toBeVisible()
  await page.getByRole('link', { name: 'All candidates' }).click()
  await expect(page.getByRole('heading', { name: 'Candidates' })).toBeVisible()
  await expect(reviewLink(page)).toHaveCount(0)
})

test('a slow answer about one email leaves the dialog of the next open', async ({
  page,
}) => {
  const company = 'Slow Stamps'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Baker', { Applied: ['Ann One', 'Ben Two'] })
  const dialog = page.getByRole('dialog')
  const submit = dialog.getByRole('button', { name: 'Attach email' })
  for (const works of [true, false]) {
    await addToReview(company, [
      { of: 'Ann One', subject: 'First' },
      { of: 'Ben Two', subject: 'Second' },
    ])
    await page.goto(reviewPath)
    const held = Promise.withResolvers<void>()
    await page.route('**/_serverFn/**', async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      await held.promise
      await (works ? route.continue() : route.abort())
    })
    await attachIn(page, 'First').first().click()
    await submit.click()
    await expect(submit).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await attachIn(page, 'Second').first().click()
    held.resolve()
    await expect(
      page.getByText(works ? 'Attached to Baker' : 'could not be reached'),
    ).toBeVisible()
    await expect(dialog).toContainText('Second')
    await expect(dialog.getByRole('radio', { name: 'Baker' })).toBeChecked()
    await expect(submit).toBeEnabled()
    await page.unrouteAll({ behavior: 'wait' })
  }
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
  await page.getByRole('button', { name: 'Show older emails' }).click()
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
    page.getByRole('button', { name: 'Show older emails', exact: true }),
  ).toBeVisible()
})

/** Opens the application of Ann One with emails from her: "Mail 1." and so on,
 * the last one the newest. Returns its id. */
async function openLong(
  page: Page,
  company: string,
  count: number,
  read: boolean,
) {
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Baker', { Applied: ['Ann One', 'Ben Two'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  const id = applicationId(page)
  await addEmails(
    id,
    Array.from({ length: count }, (_, index) => ({
      from: 'ann.one@example.com',
      subject: `Mail ${index + 1}.`,
      body: lines(3),
      read,
    })),
  )
  await page.reload()
  return id
}
const olderButton = (page: Page) =>
  page.getByRole('button', { name: /^Show older emails/ })
/** The subjects "Mail <from>." to "Mail <to>.", one after the other. */
const mails = (from: number, to: number) =>
  Array.from(
    { length: to - from + 1 },
    (_, index) => new RegExp(`Mail ${from + index}\\.`),
  )

test('a very long conversation loads in parts, and stays', async ({ page }) => {
  test.slow()
  const id = await openLong(page, 'Endless Letters', 60, true)
  // Something else that happened, between two of the emails.
  await queryDatabase(
    'open',
    `insert into activity (organization_id, application_id, type, created_at)
     select organization_id, application_id, 'withdrawn',
       created_at + interval '30 seconds'
     from email_message where application_id = $1 and subject = 'Mail 10.'`,
    [id],
  )
  const html = await (
    await page.request.get(`/dashboard/applications/${id}`)
  ).text()
  expect(html).toContain('Mail 41.')
  expect(html).not.toContain('Mail 40.')

  await openTab(page, 'Emails')
  await expect(messages(page)).toHaveText(mails(56, 60))
  // The 50th of them came at a time that the page names.
  const [{ at } = { at: '' }] = await queryDatabase<{ at: string }>(
    'open',
    `select created_at::text as at from email_message
     where application_id = $1 and subject = 'Mail 50.'`,
    [id],
  )
  const time = await page.evaluate(
    (moment) =>
      new Date(moment).toLocaleString('en-GB', {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
    at,
  )
  const limit = page.getByText('This application reached the limit of 50')
  await expect(limit).toContainText(time)
  await expect(limit).toContainText('so an answer may be missing.')

  await olderButton(page).click()
  await expect(messages(page)).toHaveText(mails(41, 60))
  await expect(messages(page).first()).toBeFocused()

  // Without a connection it fails at once, and can be pressed again.
  const top = messages(page).first()
  await olderButton(page).focus()
  await page.context().setOffline(true)
  await page.keyboard.press('Enter')
  const error = page.getByText('Could not load older emails. Try again.')
  await expect(error).toBeVisible()
  await expect(olderButton(page)).toBeFocused()
  await expect(messages(page)).toHaveCount(20)
  await page.setViewportSize({ width: 375, height: 700 })
  expect(await fits(page)).toBe(true)
  await page.setViewportSize({ width: 1280, height: 700 })
  await page.context().setOffline(false)

  // Slowly, while the page loads its data again.
  const held = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    await held.promise
    await route.continue()
  })
  await olderButton(page).focus()
  await page.keyboard.press('Enter')
  await expect(error).toHaveCount(0)
  await expect(page.getByText('Loading…', { exact: true })).toBeVisible()
  await expect(olderButton(page)).toBeFocused()
  await page.keyboard.press('Enter')
  const { y } = (await top.boundingBox())!
  const oldTop = messages(page).filter({ hasText: 'Mail 41.' })
  held.resolve()
  await expect(messages(page)).toHaveText(mails(21, 60))
  await expect(messages(page).first()).toBeFocused()
  await expect
    .poll(async () => Math.abs((await oldTop.boundingBox())!.y - y))
    .toBeLessThan(2)
  await page.unrouteAll({ behavior: 'wait' })

  // One arrives, and one is sent. Both reload the page's data.
  await addEmails(id, [{ from: 'ann.one@example.com', subject: 'Mail 61.' }])
  await queryDatabase(
    'open',
    `update email_message set created_at = now()
     where application_id = $1 and subject = 'Mail 61.'`,
    [id],
  )
  await subject(page).fill('Mail 62.')
  await message(page).fill('Mine')
  await send(page).click()
  await expect(message(page)).toHaveValue('')
  await expect(messages(page)).toHaveText(mails(21, 62))

  // The other tab has the same ones, among what else happened.
  await openTab(page, 'Activity')
  const entries = page
    .getByRole('tabpanel', { name: 'Activity' })
    .getByRole('listitem')
  await expect(entries).toHaveText([...mails(21, 62).reverse(), /withdrawn/])
  const missing = page.getByText('Older emails are not in this list yet.')
  await expect(missing).toBeVisible()
  await olderButton(page).focus()
  await page.keyboard.press('Enter')
  await expect(entries).toHaveText([
    ...mails(11, 62).reverse(),
    /withdrawn/,
    ...mails(1, 10).reverse(),
  ])
  await expect(missing).toHaveCount(0)
  await expect(olderButton(page)).toHaveCount(0)
  await expect(entries.filter({ hasText: 'Mail 20.' })).toBeFocused()
  await openTab(page, 'Emails')
  await expect(messages(page)).toHaveText(mails(1, 62))
  await expect(olderButton(page)).toHaveCount(0)

  // On the way back from another candidate, it starts again.
  await page.getByRole('button', { name: 'Next candidate' }).click()
  await expect(page.getByRole('heading', { name: 'Ben Two' })).toBeVisible()
  await page.getByRole('button', { name: 'Previous candidate' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  await expect(missing).toBeVisible()
  await expect(entries).toHaveCount(21)

  await page.getByRole('link', { name: /see all applications/ }).click()
  const conversation = page.getByRole('group').filter({ hasText: '62 emails' })
  await conversation.locator('summary').click()
  const shown = conversation.locator('ol > li[id]')
  await expect(shown).toHaveText(mails(58, 62))
  await expect(limit).toBeVisible()
  await page.setViewportSize({ width: 375, height: 700 })
  expect(await fits(page)).toBe(true)
  for (const from of [43, 23, 3, 1]) {
    await olderButton(page).click()
    await expect(shown).toHaveText(mails(from, 62))
    await expect(shown.first()).toBeFocused()
  }
  await expect(olderButton(page)).toHaveCount(0)
})

test('new emails that are not loaded stay new, and are counted', async ({
  page,
}) => {
  test.slow()
  const id = await openLong(page, 'Unread Heaps', 50, false)
  await expect(emailsTab(page)).toHaveText('Emails 50 new')
  await openTab(page, 'Emails')
  await expect(messages(page)).toHaveText(mails(31, 50))
  await expect(messages(page).first()).toBeInViewport()
  await expect(olderButton(page)).toHaveText('Show older emails (30 new)')
  await page.setViewportSize({ width: 375, height: 700 })
  expect(await fits(page)).toBe(true)
  await page.setViewportSize({ width: 1280, height: 700 })

  const readAll = async () => {
    for (const email of await messages(page).all()) {
      await email.scrollIntoViewIfNeeded()
      await page.waitForTimeout(100)
    }
  }
  await readAll()
  await expect(emailsTab(page)).toHaveText('Emails 30 new')
  await expect(olderButton(page)).toHaveText('Show older emails (30 new)')
  const expectMark = async (count: number) => {
    await page.getByRole('link', { name: 'Baker', exact: true }).click()
    await expect(page.getByRole('link', { name: 'Ann One' })).toBeVisible()
    await expect(newEmail(page)).toHaveCount(count)
    await page.getByRole('link', { name: 'Ann One' }).click()
    await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  }
  await expectMark(1)

  await openTab(page, 'Emails')
  await expect(messages(page)).toHaveText(mails(46, 50))
  // On a phone, "Loading…" has a line of its own beside this button.
  await page.setViewportSize({ width: 375, height: 700 })
  const seen = messages(page).filter({ hasText: 'Mail 47.' })
  await seen.scrollIntoViewIfNeeded()
  await olderButton(page).scrollIntoViewIfNeeded()
  const { y } = (await seen.boundingBox())!
  await slowDown(page)
  await olderButton(page).click()
  await expect(page.getByText('Loading…', { exact: true })).toBeVisible()
  expect(await fits(page)).toBe(true)
  await expect(messages(page)).toHaveText(mails(11, 50))
  await expect(messages(page).first()).toBeFocused()
  const moved = async () => Math.abs((await seen.boundingBox())!.y - y)
  // Not further than the line that it came with.
  await expect.poll(moved).toBeLessThan(40)
  await page.unrouteAll({ behavior: 'wait' })
  await page.setViewportSize({ width: 1280, height: 700 })
  await olderButton(page).click()
  await expect(messages(page)).toHaveText(mails(1, 50))
  await readAll()
  await expect(emailsTab(page)).toHaveText('Emails')
  expect(await isRead(id)).toEqual(Array(50).fill(true))
  await expectMark(0)
})

/** The request of "Show older emails". */
const isForOlder = (url: URL) => url.href.includes('oldestId')
const olderNote = (page: Page) => page.getByText(/still unread\./)
const limitLine = (page: Page) =>
  page.getByText('This application reached the limit of 50')
/** Goes to another page, which marks none of them as read again. */
const makeUnread = async (page: Page, id: string) => {
  await page.goto('/dashboard')
  await queryDatabase(
    'open',
    `update email_message set read_at = null
     where application_id = $1 and direction = 'in'`,
    [id],
  )
}

test('the Emails tab opens with the button for older new emails in view', async ({
  page,
}) => {
  test.slow()
  const id = await openLong(page, 'Flooded Letters', 50, false)
  const expectStart = async () => {
    await expect(emailsTab(page)).toHaveAttribute('aria-selected', 'true')
    await expect(olderButton(page)).toHaveText('Show older emails (30 new)')
    // The page is where it stays.
    await lookAtIt(page)
    await expect(limitLine(page)).toBeInViewport({ ratio: 1 })
    await expect(olderButton(page)).toBeInViewport({ ratio: 1 })
    const oldest = messages(page).first()
    await expect(oldest).toContainText('Mail 31.')
    await expect(
      oldest.getByText('ann.one@example.com', { exact: true }),
    ).toBeInViewport({ ratio: 1 })
  }
  // All of it is on the screen already, so nothing moves.
  await page.setViewportSize({ width: 1280, height: 2500 })
  await openTab(page, 'Emails')
  await expectStart()
  expect(await scrollY(page)).toBe(0)

  for (const [width, height] of [
    [1280, 700],
    [375, 667],
  ] as const) {
    await page.setViewportSize({ width, height })
    await makeUnread(page, id)
    await page.goto(`/dashboard/applications/${id}`)
    await openTab(page, 'Emails')
    await expectStart()

    await makeUnread(page, id)
    await page.goto(`/dashboard/applications/${id}?tab=emails#timeline`)
    await expectStart()

    // With the keyboard, the focus goes along.
    await makeUnread(page, id)
    await page.goto(`/dashboard/applications/${id}`)
    await openTab(page, 'Notes')
    await page.keyboard.press('ArrowRight')
    await expectStart()
    await expect(messages(page).first()).toBeFocused()
  }
})

test('the Emails tab opens at the button without the limit, and only for new emails', async ({
  page,
}) => {
  const id = await openLong(page, 'Trickling Letters', 30, false)
  const top = async (of: Locator) => (await of.boundingBox())!.y
  for (const width of [1280, 375]) {
    // Too low for all of it, or nothing would move.
    await page.setViewportSize({ width, height: 500 })
    await makeUnread(page, id)
    await page.goto(`/dashboard/applications/${id}`)
    await openTab(page, 'Emails')
    await expect(olderButton(page)).toHaveText('Show older emails (10 new)')
    await expect(limitLine(page)).toHaveCount(0)
    await expect.poll(() => top(olderButton(page))).toBeLessThan(20)
    await expect(olderButton(page)).toBeInViewport({ ratio: 1 })
    await expect(messages(page).first()).toBeInViewport({ ratio: 1 })
    await expect(messages(page).first()).toContainText('Mail 11.')

    // Older ones that are read are not worth it.
    await makeUnread(page, id)
    await queryDatabase(
      'open',
      `update email_message set read_at = now() where application_id = $1
       and substring(subject from '[0-9]+')::int <= 10`,
      [id],
    )
    await page.goto(`/dashboard/applications/${id}`)
    await openTab(page, 'Emails')
    await expect(olderButton(page)).toHaveText('Show older emails')
    await expect(olderButton(page)).not.toBeInViewport()
    await expect.poll(() => top(messages(page).first())).toBeLessThan(20)
    expect(await top(messages(page).first())).toBeGreaterThan(0)
    await expect(olderNote(page)).toHaveCount(0)
  }
})

test('a note by the reply box says that older emails are unread', async ({
  page,
  browser,
}, { repeatEachIndex }) => {
  test.slow()
  const company = `Footnote Letters ${repeatEachIndex}`
  const id = await openLong(page, company, 50, false)
  const thirty =
    '30 older emails are still unread. "Show older emails" above loads them.'
  const expectNote = async () => {
    await expect(message(page)).toBeFocused()
    await lookAtIt(page)
    await expect(olderNote(page)).toHaveText(thirty)
    await expect(olderNote(page)).toBeInViewport({ ratio: 1 })
    await expect(message(page)).toBeFocused()
    // With its first line, at least.
    await expect(message(page)).toBeInViewport({ ratio: 0.2 })
    expect(await fits(page)).toBe(true)
  }
  for (const [width, height] of [
    [1280, 700],
    [375, 667],
  ] as const) {
    await page.setViewportSize({ width, height })
    await page.goto(`/dashboard/applications/${id}`)
    await page.getByRole('link', { name: /see all applications/ }).click()
    await page.getByRole('group').filter({ hasText: '50 emails' }).click()
    await expect(olderNote(page)).toHaveCount(0)
    await page.getByRole('link', { name: 'Answer' }).click()
    await expectNote()
    await page.goto(`/dashboard/applications/${id}`)
    await page.getByRole('button', { name: 'Send email' }).click()
    await expectNote()
  }

  // Someone whose role does not include the emails.
  const teammate = await addTeammate(page, browser, 'Mia Member')
  await shareJobs(company)
  await queryDatabase(
    'open',
    `update job_member set role = 'can_review' from application
     where application.id = $1 and job_member.job_id = application.job_id`,
    [id],
  )
  await teammate.goto(`/dashboard/applications/${id}?tab=emails`)
  await expect(
    teammate.getByText('does not include reading emails.'),
  ).toBeVisible()
  await expect(olderNote(teammate)).toHaveCount(0)

  // The ones that are loaded do not count, read or not.
  await page.setViewportSize({ width: 1280, height: 700 })
  await page.goto(`/dashboard/applications/${id}?tab=emails#timeline`)
  for (const email of await messages(page).all()) {
    await email.scrollIntoViewIfNeeded()
    await page.waitForTimeout(100)
  }
  await expect(emailsTab(page)).toHaveText('Emails 30 new')
  await page.reload()
  await expect(emailsTab(page)).toHaveText('Emails 30 new')
  await expect(olderNote(page)).toHaveText(thirty)

  // One press shows the rest of those that are loaded, and brings the next.
  await expect(messages(page)).toHaveText(mails(46, 50))
  const error = page.getByText('Could not load older emails. Try again.')
  await page.route(isForOlder, (route) => route.abort())
  await olderButton(page).click()
  await expect(error).toBeVisible()
  await expect(messages(page)).toHaveText(mails(46, 50))
  await page.unrouteAll({ behavior: 'wait' })
  await olderButton(page).click()
  await expect(messages(page)).toHaveText(mails(11, 50))
  await expect(messages(page).first()).toBeFocused()
  await expect(error).toHaveCount(0)
  await expect(olderNote(page)).toHaveText(/^10 older/)
  await expect(olderButton(page)).toHaveText('Show older emails (10 new)')
  await olderButton(page).click()
  await expect(messages(page)).toHaveText(mails(1, 50))
  await expect(olderNote(page)).toHaveCount(0)

  // The same on the page of the candidate. With all of them on the screen, this
  // page marks each one as read, and after that none of them again.
  await page.setViewportSize({ width: 1280, height: 15_000 })
  await expect(emailsTab(page)).toHaveText('Emails')
  await page.setViewportSize({ width: 1280, height: 700 })
  await queryDatabase(
    'open',
    `update email_message set read_at = null where application_id = $1
     and substring(subject from '[0-9]+')::int <= 30`,
    [id],
  )
  await page.getByRole('link', { name: /see all applications/ }).click()
  const conversation = page.getByRole('group').filter({ hasText: '50 emails' })
  await conversation.locator('summary').click()
  const shown = conversation.locator('ol > li[id]')
  await expect(shown).toHaveText(mails(46, 50))
  await expect(olderButton(page)).toHaveText('Show older emails (30 new)')
  await olderButton(page).click()
  await expect(shown).toHaveText(mails(11, 50))
  await expect(shown.first()).toBeFocused()
  await expect(olderButton(page)).toHaveText('Show older emails (10 new)')
})

// With 40, so many come above the form that it is off the screen for a moment.
for (const [total, company, text] of [
  [
    21,
    'Calm Letters',
    '1 older email is still unread. "Show older emails" above loads it.',
  ],
  [
    40,
    'Tranquil Letters',
    '20 older emails are still unread. "Show older emails" above loads them.',
  ],
] as const) {
  test(`the note by the reply box goes without moving what someone writes, with ${total} unread`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 905 })
    const id = await openLong(page, company, total, false)
    await page.goto(`/dashboard/applications/${id}?tab=emails#timeline`)
    await expect(olderNote(page)).toHaveText(text)
    const held = Promise.withResolvers<void>()
    await page.route('**/_serverFn/**', async (route) => {
      await held.promise
      await route.continue()
    })
    // As in Safari, which does not hold the page by itself.
    await page.addStyleTag({ content: '* { overflow-anchor: none }' })
    await olderButton(page).click()
    await message(page).fill('Dear Ann')
    await olderNote(page).evaluate((note) => note.scrollIntoView())
    await expect(message(page)).toBeInViewport({ ratio: 1 })
    const { y } = (await message(page).boundingBox())!
    held.resolve()
    await expect(messages(page)).toHaveText(mails(1, total))
    await expect(olderNote(page)).toHaveCount(0)
    // All of them are still new.
    await expect(emailsTab(page)).toHaveText(/new$/)
    await expect
      .poll(async () => Math.abs((await message(page).boundingBox())!.y - y))
      .toBeLessThan(2)
    await expect(message(page)).toBeFocused()
    await expect(message(page)).toHaveValue('Dear Ann')
    await page.unrouteAll({ behavior: 'wait' })
  })
}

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

test('a file that HirePug could not fetch is not called refused', async ({
  page,
}) => {
  const company = 'Lost Papers'
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  const application = page.url()
  await addEmails(applicationId(page), [
    { from: 'ann.one@example.com', subject: 'Both' },
  ])
  await addToReview(company, [{ of: 'Ann One', subject: 'Lost' }])
  const long = `${'x'.repeat(196)}.pdf`
  await queryDatabase(
    'open',
    `insert into email_attachment
       (organization_id, email_message_id, name, not_fetched, position)
     select email_message.organization_id, email_message.id, t.name, t.lost, t.position
     from email_message
     join organization on organization.id = organization_id
     join (values ('Lost', 'cv.pdf', true, 0), ('Both', $2, true, 0),
       ('Both', 'photo.png', false, 1)) as t (subject, name, lost, position)
       on t.subject = email_message.subject
     where organization.name = $1`,
    [company, long],
  )
  const files = page.getByRole('list', { name: 'Attachments' })
  const limits = page.getByText('HirePug could not save every file.')
  const notFetched = page.getByText(
    'HirePug could not fetch every file. Those marked “Not fetched” may be fine: ask for them to be sent again.',
  )
  const expectBoth = async () => {
    await expect(files.getByRole('listitem')).toHaveText([
      `${long} Not fetched`,
      'photo.png Not saved',
    ])
    await expect(files.getByRole('link')).toHaveCount(0)
    await expect(limits).toHaveCount(1)
    await expect(notFetched).toHaveCount(1)
    const [first, second] = [limits, notFetched].map((line) =>
      line.boundingBox(),
    )
    expect((await first)!.y).toBeLessThan((await second)!.y)
    await page.setViewportSize({ width: 375, height: 700 })
    expect(await fits(page)).toBe(true)
    await page.setViewportSize({ width: 1280, height: 700 })
  }
  const expectLost = async () => {
    await expect(files.getByRole('listitem')).toHaveText(['cv.pdf Not fetched'])
    await expect(files.getByRole('link')).toHaveCount(0)
    await expect(notFetched).toHaveCount(1)
    await expect(limits).toHaveCount(0)
  }

  await page.reload()
  await openTab(page, 'Emails')
  await expectBoth()
  await page.getByRole('link', { name: /see all applications/ }).click()
  await page.getByRole('group').filter({ hasText: '1 email' }).click()
  await expectBoth()

  await page.goto(reviewPath)
  await expectLost()
  await attachIn(page, 'Lost').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Attach email' }).click()
  await expect(page.getByText('Attached to Baker')).toBeVisible()
  await page.goto(application)
  await openTab(page, 'Emails')
  await expect(files.filter({ hasText: 'cv.pdf' })).toHaveText(
    'cv.pdf Not fetched',
  )
  await expect(notFetched).toHaveCount(2)
  await expect(limits).toHaveCount(1)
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

    // With the keyboard. The tab is above the screen then, so the focus goes
    // along.
    await queryDatabase(
      'open',
      `update email_message set read_at = null
       where application_id = $1 and subject = 'The new one'`,
      [id],
    )
    await page.reload()
    await page.getByRole('tab', { name: 'Notes' }).click()
    await page.keyboard.press('ArrowRight')
    await expect(messages(page).last()).toBeFocused()
    await expect(sender).toBeInViewport()
    await expect(emailsTab(page)).not.toBeInViewport()
    await expect(emailsTab(page)).toHaveText('Emails')

    // Nothing new, so nothing moves.
    await page.reload()
    await page.getByRole('tab', { name: 'Notes' }).click()
    await page.keyboard.press('ArrowRight')
    await expect(messages(page)).toHaveCount(5)
    await expect(emailsTab(page)).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await expect(page.getByRole('tab', { name: 'Notes' })).toBeFocused()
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

test('"Answer" and "Send email" show the message and its button below long emails', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 905 })
  await signUpWithCompany(page, 'Olga Owner', 'Tall Letters')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  const application = page.url()
  await addEmails(
    applicationId(page),
    Array.from({ length: 3 }, () => ({
      from: 'ann.one@example.com',
      body: lines(30),
    })),
  )
  const expectForm = async (ratio: number) => {
    await expect(message(page)).toBeFocused()
    await expect(page.getByRole('button', { name: 'Show all' })).toHaveCount(3)
    await lookAtIt(page)
    await expect(message(page)).toBeInViewport({ ratio })
    if (ratio === 1) await expect(send(page)).toBeInViewport({ ratio })
  }
  // The second one is lower than the form from the message on.
  for (const height of [905, 500]) {
    await page.setViewportSize({ width: 1280, height })
    const ratio = height > 800 ? 1 : 0.9
    await page.goto(application)
    await page.getByRole('link', { name: /see all applications/ }).click()
    await page.getByRole('group').filter({ hasText: '3 emails' }).click()
    await page.getByRole('link', { name: 'Answer' }).click()
    await expectForm(ratio)
    await page.goto(application)
    await page.getByRole('button', { name: 'Send email' }).click()
    await expectForm(ratio)
  }
})

test('whoever writes before the page has arrived stays there', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 905 })
  await signUpWithCompany(page, 'Olga Owner', 'Eager Letters')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  const id = applicationId(page)
  await addEmails(
    id,
    Array.from({ length: 4 }, () => ({
      from: 'ann.one@example.com',
      body: lines(30),
    })),
  )
  // Scripts that come later than the first press.
  const release = await holdScripts(page)
  await page.goto(`/dashboard/applications/${id}?tab=emails`, {
    waitUntil: 'commit',
  })
  await message(page).fill('Dear Ann')
  await release()
  await expect(page).toHaveURL(/#timeline$/)
  await lookAtIt(page)
  await expect(message(page)).toBeFocused()
  await expect(message(page)).toHaveValue('Dear Ann')
  await expect(send(page)).toBeInViewport({ ratio: 1 })

  // Data that comes later than "Send email".
  await slowDown(page)
  await page.goto(`/dashboard/applications/${id}?tab=emails`)
  await page.getByRole('button', { name: 'Send email' }).click()
  await expect(message(page)).toBeFocused()
  await expect(page).toHaveURL(/#timeline$/)
  await page.waitForTimeout(2000)
  await expect(message(page)).toBeFocused()
  await expect(send(page)).toBeInViewport({ ratio: 1 })
  expect(await isRead(id)).toContain(false)
  await page.unrouteAll({ behavior: 'wait' })
})

test('the buttons at the top of an application are off until the page is ready', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Eager Endings')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  const path = `/dashboard/applications/${applicationId(page)}`
  const button = (name: string) =>
    page.getByRole('main').getByRole('button', { name, exact: true })
  const expectOffUntilReady = async (...names: string[]) => {
    const release = await holdScripts(page)
    await page.goto(path, { waitUntil: 'commit' })
    for (const name of names) await expect(button(name)).toBeDisabled()
    await release()
    for (const name of names) await expect(button(name)).toBeEnabled()
  }

  await expectOffUntilReady('Mark withdrawn', 'Reject…', 'Mark hired')
  await button('Reject…').click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(button('Reject…')).toBeFocused()
  await button('Mark hired').click()
  await expect(page.getByRole('combobox', { name: 'Stage' })).toHaveText(
    'Hired',
  )
  await button('Mark withdrawn').click()
  await expect(button('Undo withdrawal')).toBeVisible()

  await expectOffUntilReady('Undo withdrawal')
  await button('Undo withdrawal').click()
  await expect(button('Mark withdrawn')).toBeVisible()

  await button('Reject…').click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Reject', exact: true })
    .click()
  await expect(button('Add reason')).toBeVisible()
  await expectOffUntilReady('Add reason')
})

test('an email that could not be marked as read is tried again', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Stubborn Letters')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  const id = applicationId(page)
  await addEmails(id, [{ from: 'ann.one@example.com' }])
  await page.reload()
  let failed = 0
  await page.route('**/_serverFn/**', (route) => {
    if (!route.request().postData()?.includes('emailIds'))
      return route.fallback()
    failed++
    return route.abort()
  })
  await openTab(page, 'Emails')
  await expect.poll(() => failed).toBe(1)
  await lookAtIt(page)
  await expect(emailsTab(page)).toHaveText('Emails 1 new')
  await page.unroute('**/_serverFn/**')
  await comeBack(page)
  await expect(emailsTab(page)).toHaveText('Emails')
  expect(await isRead(id)).toEqual([true])
})

test('the line about the limit leaves the email on the screen in its place', async ({
  page,
}) => {
  const id = await openLong(page, 'Level Letters', 49, true)
  await queryDatabase(
    'open',
    `update email_message set created_at = created_at + interval '2 hours'
     where application_id = $1`,
    [id],
  )
  // The left column goes on, so that the browser keeps that one in place.
  await queryDatabase(
    'open',
    `update application set cover_letter = $2 where id = $1`,
    [id, lines(200)],
  )
  await page.reload()
  await openTab(page, 'Emails')
  const email = messages(page).filter({ hasText: 'Mail 48.' })
  await email.scrollIntoViewIfNeeded()
  const y = async () => (await email.boundingBox())!.y
  const before = await y()
  await addEmails(id, [{ from: 'ann.one@example.com', subject: 'Mail 50.' }])
  await queryDatabase(
    'open',
    `update email_message set created_at = now()
     where application_id = $1 and subject = 'Mail 50.'`,
    [id],
  )
  await expect(async () => {
    await comeBack(page)
    await expect(messages(page)).toHaveCount(6, { timeout: 500 })
  }).toPass()
  await expect(
    page.getByText('This application reached the limit of 50'),
  ).toBeAttached()
  await lookAtIt(page)
  expect(Math.abs((await y()) - before)).toBeLessThan(2)
})

test('the line about the limit does not move what someone writes below all emails', async ({
  page,
}) => {
  const id = await openLong(page, 'Unmoved Letters', 49, true)
  await queryDatabase(
    'open',
    `update email_message set created_at = created_at + interval '2 hours'
     where application_id = $1`,
    [id],
  )
  await page.reload()
  await openTab(page, 'Emails')
  // As in Safari, which does not hold the page by itself.
  await page.addStyleTag({ content: '* { overflow-anchor: none }' })
  await message(page).fill('Dear Ann')
  await composer(page).evaluate((form) => form.scrollIntoView())
  await expect(messages(page).last()).not.toBeInViewport()
  await expect(message(page)).toBeInViewport({ ratio: 1 })
  const y = async () => (await message(page).boundingBox())!.y
  const before = await y()
  await addEmails(id, [{ from: 'ann.one@example.com', subject: 'Mail 50.' }])
  await queryDatabase(
    'open',
    `update email_message set created_at = now()
     where application_id = $1 and subject = 'Mail 50.'`,
    [id],
  )
  await expect(async () => {
    await comeBack(page)
    await expect(messages(page)).toHaveCount(6, { timeout: 500 })
  }).toPass()
  await expect(limitLine(page)).toBeAttached()
  await lookAtIt(page)
  expect(Math.abs((await y()) - before)).toBeLessThan(2)
  await expect(message(page)).toBeFocused()
  await expect(message(page)).toHaveValue('Dear Ann')
})

test('the error about older emails stays when another email comes', async ({
  page,
}) => {
  const id = await openLong(page, 'Lasting Letters', 45, true)
  await openTab(page, 'Emails')
  await olderButton(page).click()
  await expect(messages(page)).toHaveText(mails(26, 45))
  const error = page.getByText('Could not load older emails. Try again.')
  const held = Promise.withResolvers<void>()
  await page.route(isForOlder, async (route) => {
    await held.promise
    await route.abort()
  })
  await olderButton(page).click()
  await expect(page.getByText('Loading…', { exact: true })).toBeVisible()

  // Attached by hand, they can be older than all that are loaded.
  const comes = async (count: number) => {
    const old = `Old ${count}.`
    await addEmails(id, [{ from: 'ann.one@example.com', subject: old }])
    await queryDatabase(
      'open',
      `update email_message set created_at = created_at - interval '2 days'
       where application_id = $1 and subject = $2`,
      [id, old],
    )
    await expect(async () => {
      await comeBack(page)
      await expect(olderButton(page)).toHaveText(
        `Show older emails (${count} new)`,
        { timeout: 500 },
      )
    }).toPass()
  }
  await comes(1)
  held.resolve()
  await expect(error).toBeVisible()
  await comes(2)
  await expect(error).toBeVisible()
  await addEmails(id, [{ from: 'ann.one@example.com', subject: 'Mail 46.' }])
  await queryDatabase(
    'open',
    `update email_message set created_at = now()
     where application_id = $1 and subject = 'Mail 46.'`,
    [id],
  )
  await expect(async () => {
    await comeBack(page)
    await expect(messages(page)).toHaveText(mails(26, 46), { timeout: 500 })
  }).toPass()
  await expect(error).toBeVisible()

  await page.unrouteAll({ behavior: 'wait' })
  await olderButton(page).click()
  await expect(messages(page)).toHaveText(mails(6, 46))
  await expect(error).toHaveCount(0)
})

test('older emails that come on Activity are found, and end an old error', async ({
  page,
}) => {
  const id = await openLong(page, 'Buried Letters', 45, true)
  await queryDatabase(
    'open',
    `insert into activity (organization_id, application_id, type, created_at)
     select organization_id, application_id, 'withdrawn',
       created_at - interval '1 hour' * n
     from email_message, generate_series(1, 20) n
     where application_id = $1 and subject = 'Mail 1.'`,
    [id],
  )
  await page.reload()
  await page.setViewportSize({ width: 375, height: 700 })
  await openTab(page, 'Emails')
  await olderButton(page).click()
  await expect(messages(page)).toHaveText(mails(26, 45))
  await page.context().setOffline(true)
  await olderButton(page).click()
  const error = page.getByText('Could not load older emails. Try again.')
  await expect(error).toBeVisible()
  await page.context().setOffline(false)

  await openTab(page, 'Activity')
  await olderButton(page).click()
  const first = page
    .getByRole('tabpanel', { name: 'Activity' })
    .getByRole('listitem')
    .filter({ hasText: 'Mail 25.' })
  await expect(first).toBeFocused()
  await expect(first).toBeInViewport({ ratio: 1 })
  await lookAtIt(page)
  await expect(first).toBeInViewport({ ratio: 1 })

  await openTab(page, 'Emails')
  await expect(messages(page)).toHaveText(mails(6, 45))
  await expect(error).toHaveCount(0)

  // Attached by hand, until as many are not loaded as when it failed.
  await addEmails(
    id,
    Array.from({ length: 20 }, () => ({
      from: 'ann.one@example.com',
      subject: 'Old.',
    })),
  )
  await queryDatabase(
    'open',
    `update email_message set created_at = created_at - interval '2 days'
     where application_id = $1 and subject = 'Old.'`,
    [id],
  )
  await expect(async () => {
    await comeBack(page)
    await expect(olderButton(page)).toHaveText('Show older emails (20 new)', {
      timeout: 500,
    })
  }).toPass()
  await expect(error).toHaveCount(0)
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

    // Back asks for the sign-in page, which sends them to it again.
    await makeNew()
    const back = await visitor.goBack()
    expect(back?.request().redirectedFrom()?.url()).toContain('/sign-in?')
    await expect(visitor).toHaveURL(link)
    await expect(first).toBeInViewport()
    await expect(emailsTab(visitor)).toHaveText(/^Emails [1-5] new$/)
    await lookAtIt(visitor)
    await expect(first).toBeInViewport()
    expect((await isRead(id)).slice(-3)).toEqual([false, false, false])
    await visitor.context().close()
  }
})

test('a second press after a lost answer sends one email', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Echoless Drafts')
  await createDraft(page, 'Baker', 'Bread')
  await addCandidate(page, 'Rosa Rye')
  await openTab(page, 'Emails')
  const alert = composer(page).getByRole('alert')
  const lost =
    'HirePug could not be reached. Check your connection and try again. Trying again does not send it twice.'
  const press = (name = 'Send') =>
    composer(page).getByRole('button', { name, exact: true }).click()

  await subject(page).fill('Hello')
  await message(page).fill('First text')
  await loseAnswer(page, 'First text')
  await press()
  await expect(alert.last()).toHaveText(lost)
  await press()
  await expect(page.getByText('Email queued', { exact: true })).toBeVisible()
  await expect(message(page)).toHaveValue('')
  await expect(messages(page)).toHaveCount(1)
  await page.unroute('**/_serverFn/**')

  await subject(page).fill('Again')
  await message(page).fill('Second text')
  // A proxy answers instead.
  await loseAnswer(page, 'Second text', () => ({
    status: 502,
    body: '<h1>Bad gateway</h1>',
  }))
  await press()
  await expect(alert.last()).toHaveText(lost)
  await message(page).fill('Changed text')
  await press()
  await expect(alert.last()).toHaveText(
    'The first version was already sent. Your changes were not. To send them as a new email, send it again.',
  )
  await expect(message(page)).toHaveValue('Changed text')
  await expect(messages(page)).toHaveCount(2)
  await press()
  await expect(message(page)).toHaveValue('')
  await expect(messages(page)).toHaveCount(3)
  await expect(messages(page).filter({ hasText: 'Changed text' })).toHaveCount(
    1,
  )
  await page.unroute('**/_serverFn/**')

  // Also when its time has come by the second press.
  await subject(page).fill('Later')
  await message(page).fill('Third text')
  await composer(page)
    .getByRole('button', { name: 'Schedule', exact: true })
    .click()
  await loseAnswer(page, 'Third text')
  await press('Schedule email')
  await expect(alert.last()).toHaveText(lost)
  await page.clock.setFixedTime(Date.now() + 3 * 86_400_000)
  await press('Schedule email')
  await expect(page.getByText('Email scheduled', { exact: true })).toBeVisible()
  await expect(messages(page)).toHaveCount(4)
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

  test('a read-only company can discard emails, but not attach them', async ({
    page,
  }) => {
    const company = 'Sealed Post'
    await signUpWithCompany(page, 'Olga Owner', company)
    await createDraft(page, 'Baker', 'Bread')
    await addCandidate(page, 'Ann One')
    await addToReview(company, [{ of: 'Ann One', subject: 'Hello' }], 'billing')
    await queryDatabase(
      'billing',
      `update subscription set trial_ends_at = now() - interval '1 day'
       from organization
       where organization.id = organization_id and name = $1`,
      [company],
    )
    await page.goto(reviewPath)
    await attachIn(page, 'Hello').click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Attach email' }).click()
    await expect(dialog.getByRole('alert')).toHaveText(
      'This account is read-only until an owner chooses a plan.',
    )
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await toReview(page).getByRole('button', { name: 'Discard' }).click()
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Discard' })
      .click()
    await expect(page.getByText('Email discarded')).toBeVisible()
    await expect(page.getByText('No emails to review')).toBeVisible()
  })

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

test('an email that comes into a closed conversation does not move the page', async ({
  page,
}) => {
  const id = await openLong(page, 'Closed Letters', 1, true)
  await page.setViewportSize({ width: 375, height: 300 })
  await page.getByRole('link', { name: /see all applications/ }).click()
  const conversation = page.getByRole('group').filter({ hasText: /\d emails?/ })
  await expect(conversation).toBeVisible()
  // Room to scroll past the end of the closed conversation, which has its size
  // all the same.
  await page.addStyleTag({ content: 'body { padding-bottom: 100vh }' })
  const last = conversation.locator('ol > li[id]').last()
  await last.evaluate((element) =>
    window.scrollBy(0, element.getBoundingClientRect().bottom + 5),
  )
  await expect
    .poll(() => last.evaluate((li) => li.getBoundingClientRect().bottom))
    .toBeLessThan(0)
  // Not the scroll position, which the browser changes when something above gets
  // taller.
  const below = page.getByRole('heading', { name: 'Personal data' })
  const y = async () => (await below.boundingBox())!.y
  const before = await y()
  await addEmails(id, [
    { from: 'ann.one@example.com', subject: 'Mail 2.', read: true },
  ])
  await expect(async () => {
    await comeBack(page)
    await expect(conversation).toContainText('2 emails', { timeout: 500 })
  }).toPass()
  await lookAtIt(page)
  expect(Math.abs((await y()) - before)).toBeLessThan(2)
})

test('the line about the limit does not move the page for a closed conversation', async ({
  page,
}) => {
  const id = await openLong(page, 'Shut Letters', 49, true)
  await queryDatabase(
    'open',
    `update email_message set created_at = created_at + interval '2 hours'
     where application_id = $1`,
    [id],
  )
  await page.setViewportSize({ width: 375, height: 300 })
  await page.getByRole('link', { name: /see all applications/ }).click()
  const conversation = page.getByRole('group').filter({ hasText: /\d emails?/ })
  await expect(conversation).toContainText('49 emails')
  await page.addStyleTag({ content: 'body { padding-bottom: 100vh }' })
  // Its emails have a place on the screen all the same, over what is below it.
  await conversation.evaluate((element) =>
    window.scrollBy(0, element.getBoundingClientRect().bottom + 5),
  )
  const place = () =>
    conversation.evaluate((element) => {
      const last = element.querySelector('ol > li[id]:last-child')!
      return {
        closed: element.getBoundingClientRect().bottom < 0,
        emails: last.getBoundingClientRect().bottom > 0,
      }
    })
  await expect.poll(place).toEqual({ closed: true, emails: true })
  const below = page.getByRole('heading', { name: 'Personal data' })
  const y = async () => (await below.boundingBox())!.y
  const before = await y()
  await addEmails(id, [
    { from: 'ann.one@example.com', subject: 'Mail 50.', read: true },
  ])
  await queryDatabase(
    'open',
    `update email_message set created_at = now()
     where application_id = $1 and subject = 'Mail 50.'`,
    [id],
  )
  await expect(async () => {
    await comeBack(page)
    await expect(conversation).toContainText('50 emails', { timeout: 500 })
  }).toPass()
  await expect(limitLine(page)).toBeAttached()
  await lookAtIt(page)
  expect(Math.abs((await y()) - before)).toBeLessThan(2)

  await conversation.locator('summary').click()
  await expect(limitLine(page)).toBeVisible()
})
