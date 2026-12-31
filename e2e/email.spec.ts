import { createServer } from 'node:net'
import { createInterface } from 'node:readline'
import type { FrameLocator, Page } from '@playwright/test'
import {
  closeJob,
  createDraft,
  emailedLink,
  expect,
  expectToFit,
  fillSignUp,
  invite,
  newVisitor,
  password,
  publishJob,
  queryDatabase,
  script,
  signIn,
  signUpVerified,
  signUpWithCompany,
  test,
  uniqueEmail,
  website,
  widget,
} from './fixtures.ts'

/** Listens where the server `verify` sends its emails, and keeps them. */
async function mailServer() {
  const received: string[] = []
  const server = createServer((socket) => {
    let email: string[] | undefined
    socket.on('error', () => {})
    socket.write('220 test\r\n')
    createInterface({ input: socket }).on('line', (line) => {
      if (email && line !== '.') {
        email.push(line)
      } else if (email) {
        // Undoes the line breaks and escapes of the email's encoding.
        received.push(email.join('\n').replace(/=\n/g, '').replace(/=3D/g, '='))
        email = undefined
        socket.write('250 ok\r\n')
      } else if (line.startsWith('DATA')) {
        email = []
        socket.write('354 go on\r\n')
      } else if (line.startsWith('QUIT')) {
        socket.end('221 bye\r\n')
      } else {
        socket.write('250 ok\r\n')
      }
    })
  })
  await new Promise<void>((resolve) =>
    server.listen(3106, '127.0.0.1', resolve),
  )
  return {
    to: (address: string) =>
      received.filter((email) => email.includes(`To: ${address}\n`)),
    [Symbol.dispose]: () => void server.close(),
  }
}

/** The tables that have this text somewhere, those of the queue included. */
async function tablesWith(text: string) {
  const tables = await queryDatabase<{ name: string }>(
    'verify',
    `select format('%I.%I', table_schema, table_name) as name
     from information_schema.tables
     where table_schema in ('public', 'pgboss') and table_type = 'BASE TABLE'`,
    [],
  )
  expect(tables.length).toBeGreaterThan(20)
  const found: string[] = []
  for (const { name } of tables) {
    const rows = await queryDatabase(
      'verify',
      `select 1 from ${name} as entry
       where strpos(lower(entry::text), lower($1)) > 0 limit 1`,
      [text],
    )
    if (rows.length > 0) found.push(name)
  }
  return found
}

const linkButton = (page: Page | FrameLocator) =>
  page.getByRole('button', { name: 'Email me this link' })
const sendButton = (page: Page | FrameLocator) =>
  page.getByRole('button', { name: 'Send link' })

/** Opens the form, fills it in and sends it. Returns what the browser asked. */
async function askForLink(page: Page, email: string) {
  await linkButton(page).click()
  await expect(page.getByLabel('Email address')).toBeFocused()
  await page.getByLabel('Email address').fill(email)
  // Faster than any person, the form counts as spam.
  await page.waitForTimeout(3000)
  const request = page.waitForRequest((asked) => asked.method() === 'POST')
  await sendButton(page).click()
  return request
}

test('a forgotten password is replaced and other sessions end', async ({
  page,
  browser,
  baseURL,
}) => {
  const email = await signUpWithCompany(page, 'Owner', 'Forgetful')

  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto('/forgot-password')
  await visitor.getByLabel('Email').fill(email)
  await visitor.getByRole('button', { name: 'Send link' }).click()
  await expect(visitor.getByText('Check your inbox')).toBeVisible()

  const link = await emailedLink('open', email, 'Reset')
  await visitor.goto(link)
  await visitor.getByLabel('New password').fill('a brand new password')
  await visitor.getByRole('button', { name: 'Change password' }).click()
  await expect(visitor.getByText('Your password is changed')).toBeVisible()
  // This server does not have Microsoft.
  await expect(
    visitor.getByText('You have been signed out everywhere.', { exact: true }),
  ).toBeVisible()

  await page.goto('/dashboard')
  await expect(page).toHaveURL(/\/sign-in/)
  await signIn(page, email)
  await expect(page.getByText('Invalid email or password')).toBeVisible()
  await signIn(page, email, 'a brand new password')
  await expect(page).toHaveURL('/dashboard')

  await visitor.goto(link)
  await expect(visitor.getByText('This link does not work')).toBeVisible()
})

test('an invited person who forgot their password ends at the invitation', async ({
  page,
  browser,
  baseURL,
}) => {
  const visitor = await newVisitor(browser, baseURL)
  const email = uniqueEmail('forgot')
  await visitor.goto('/sign-up')
  await fillSignUp(visitor, 'Invited', email)
  await expect(visitor).toHaveURL('/create-organization')
  await visitor.context().clearCookies()

  await signUpWithCompany(page, 'Owner', 'Forgotten Invite')
  const invitation = await invite(page, email)
  await visitor.goto(invitation)
  await visitor.getByRole('link', { name: 'I already have an account' }).click()
  await visitor.getByRole('link', { name: 'Forgot your password?' }).click()
  // Sign in has a field with the same name.
  await expect(visitor.getByText('Reset your password')).toBeVisible()
  await visitor.getByLabel('Email').fill(email)
  const back = visitor.getByRole('link', { name: 'Back to sign in' })
  const signInAddress = `/sign-in?redirect=${encodeURIComponent(new URL(invitation).pathname)}`
  await expect(back).toHaveAttribute('href', signInAddress)
  await visitor.getByRole('button', { name: 'Send link' }).click()
  await expect(visitor.getByText('Check your inbox')).toBeVisible()

  const other = await newVisitor(browser, baseURL)
  await other.goto(await emailedLink('open', email, 'Reset'))
  await other.getByLabel('New password').fill('a brand new password')
  await other.getByRole('button', { name: 'Change password' }).click()
  await other.getByRole('link', { name: 'Sign in' }).click()
  await other.getByLabel('Email').fill(email)
  await other.getByLabel('Password').fill('a brand new password')
  await other.getByRole('button', { name: 'Sign in' }).click()
  await expect(other).toHaveURL(invitation)
  await expect(
    other.getByRole('button', { name: 'Accept invitation' }),
  ).toBeVisible()
})

test('the pages for a new password lead to pages of this site only', async ({
  page,
}) => {
  for (const [redirect, search] of [
    ['', ''],
    ['?redirect=https://evil.example', ''],
    ['?redirect=//evil.example', ''],
    ['?redirect=/dashboard/reports', '?redirect=%2Fdashboard%2Freports'],
  ] as const) {
    await page.goto(`/forgot-password${redirect}`)
    await expect(
      page.getByRole('link', { name: 'Back to sign in' }),
    ).toHaveAttribute('href', `/sign-in${search}`)
    await page.goto(`/reset-password${redirect}`)
    await expect(
      page.getByRole('heading', { name: 'This link does not work' }),
    ).not.toBeFocused()
    await expect(
      page.getByRole('link', { name: 'Get a new link' }),
    ).toHaveAttribute('href', `/forgot-password${search}`)
  }
})

test.describe('with a mail server configured', () => {
  const baseURL = 'http://localhost:3102'
  test.use({ baseURL })

  test('a new password says what happened to Microsoft, or what went wrong', async ({
    page,
  }) => {
    const send = async (token: string) => {
      await page.goto(`/reset-password?token=${token}&redirect=/invite/1`)
      await page.getByLabel('New password').fill(password)
      await page.getByRole('button', { name: 'Change password' }).click()
    }
    const change = async (answer: { status: number; json: object }) => {
      await page.route('**/api/auth/reset-password', (route) =>
        route.fulfill(answer),
      )
      await send('made-up')
      await page.unroute('**/api/auth/reset-password')
    }
    const title = page.getByRole('heading', {
      name: 'Your password is changed',
    })

    await change({ status: 200, json: { status: true } })
    await expect(title).toBeFocused()
    await expect(
      page.getByText(
        'You have been signed out everywhere. If Microsoft was connected to your account, it no longer is. Sign in with your new password.',
      ),
    ).toBeVisible()
    await expect(page.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/sign-in?redirect=%2Finvite%2F1',
    )

    await change({ status: 500, json: { code: 'PASSWORD_CHANGED' } })
    await expect(title).toBeFocused()
    await expect(
      page.getByText(
        'But something went wrong after that. Someone could still be signed in, or sign in with Microsoft. Reset your password once more to be sure.',
      ),
    ).toBeVisible()
    await expect(page.getByLabel('New password')).toHaveCount(0)
    await expect(
      page.getByRole('link', { name: 'Get a new link' }),
    ).toHaveAttribute('href', '/forgot-password?redirect=%2Finvite%2F1')

    // A link that was used or expired while the form was open.
    await send('used')
    await expect(
      page.getByRole('heading', { name: 'This link does not work' }),
    ).toBeFocused()
    await expect(
      page.getByText('It may have expired or been used already.'),
    ).toBeVisible()
    await expect(page.getByText('Invalid token')).toHaveCount(0)
    await expect(page.getByLabel('New password')).toHaveCount(0)
    await page.getByRole('link', { name: 'Get a new link' }).click()
    await expect(page).toHaveURL('/forgot-password?redirect=%2Finvite%2F1')
  })

  test('a link to verify that does not work says so, and signing in goes on', async ({
    page,
    browser,
  }) => {
    const email = uniqueEmail('late')
    await page.goto('/sign-up')
    await fillSignUp(page, 'Late', email)
    await expect(page.getByText('Check your inbox')).toBeVisible()
    const link = await emailedLink('verify', email, 'Verify')
    const broken = link
      .replace(/token=[^&]+/, '$&x')
      .replace(/callbackURL=.*/, 'callbackURL=%2Fdashboard%3Ffrom%3Dlink')
    const message = 'This link is not valid. Sign in to get a new one.'
    await page.goto(broken)
    await expect(page.getByText(message)).toBeVisible()
    await page.goto(link)
    await expect(page).toHaveURL('/create-organization')

    // Someone who is signed in goes on without a message.
    const asked = page.waitForRequest('**/dashboard?from=link')
    await page.goto(broken)
    await asked
    await expect(page).toHaveURL('/create-organization')

    const visitor = await newVisitor(browser, baseURL)
    await visitor.goto(broken)
    await expect(visitor.getByText(message)).toBeVisible()
    await visitor.getByLabel('Email').fill(email)
    await visitor.getByLabel('Password').fill(password)
    const next = visitor.waitForRequest('**/dashboard?from=link')
    await visitor.getByRole('button', { name: 'Sign in' }).click()
    await next
    await expect(visitor).toHaveURL('/create-organization')
  })

  test('an email address must be verified before signing in', async ({
    page,
    browser,
  }) => {
    const email = uniqueEmail('new')
    await page.goto('/sign-up')
    await expect(
      page.getByRole('button', { name: 'Continue with Google' }),
    ).toBeVisible()
    await fillSignUp(page, 'New Owner', email)
    await expect(page.getByText('Check your inbox')).toBeVisible()

    // Signing up again must not be a dead end.
    await page.goto('/sign-up')
    await fillSignUp(page, 'New Owner', email)
    await expect(page.getByText('Check your inbox')).toBeVisible()
    expect(await emailedLink('verify', email, 'already have')).toBe(
      `${baseURL}/sign-in`,
    )

    await page.setViewportSize({ width: 375, height: 560 })
    await signIn(page, email)
    const refused = page.getByText(
      'Invalid email or password. If you just signed up, open the link that we sent you first. If that does not help, reset your password.',
      { exact: true },
    )
    await expect(refused).toBeInViewport({ ratio: 0.95 })
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375)
    await page.setViewportSize({ width: 1280, height: 720 })

    await page.goto(await emailedLink('verify', email, 'Verify'))
    await expect(page).toHaveURL('/create-organization')
    await page.getByLabel('Company name').fill('Verified')
    await page.getByRole('button', { name: 'Continue' }).click()
    await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()

    // An invited person returns to the invitation after verifying.
    const invited = uniqueEmail('invited')
    await page.goto('/settings/team')
    await page.getByLabel('Email').fill(invited)
    await page
      .getByRole('button', { name: 'Send invitation', exact: true })
      .click()
    const visitor = await newVisitor(browser, baseURL)
    await visitor.goto(await emailedLink('verify', invited, 'Join Verified'))
    await visitor.getByRole('link', { name: 'Create an account' }).click()
    await fillSignUp(visitor, 'Invited')
    await expect(visitor.getByText('Check your inbox')).toBeVisible()
    await visitor.goto(await emailedLink('verify', invited, 'Verify'))
    await visitor.getByRole('button', { name: 'Accept invitation' }).click()
    await expect(visitor.getByRole('heading', { name: 'Home' })).toBeVisible()
  })

  test('a visitor gets the link to a job by email, and the address is not kept', async ({
    page,
    browser,
  }) => {
    test.slow()
    await signUpVerified(page, 'Later Loaves')
    const address = await publishJob(page, 'Baker')
    const jobId = page.url().match(/jobs\/([0-9a-f-]{36})/)![1]!
    using mail = await mailServer()
    const email = uniqueEmail('later')
    const visitor = await newVisitor(browser, baseURL)
    await visitor.goto(address)
    await visitor.getByLabel('Full name').fill('Ada Later')

    await linkButton(visitor).click()
    const field = visitor.getByLabel('Email address')
    for (const wrong of ['', 'nonsense']) {
      await field.fill(wrong)
      await field.press('Enter')
      await expect(
        visitor.getByText('Enter a valid email address.'),
      ).toBeVisible()
      await expect(field).toBeFocused()
    }
    await linkButton(visitor).click()
    await expect(field).toHaveCount(0)
    await expect(linkButton(visitor)).toBeFocused()

    const request = await askForLink(visitor, email)
    await expect(
      visitor.getByText(`We sent the link to ${email}. Check your inbox.`),
    ).toBeFocused()
    await expect(field).toHaveCount(0)
    await expect(visitor.getByLabel('Full name')).toHaveValue('Ada Later')
    expect(mail.to(email)).toHaveLength(1)
    const [first] = mail.to(email)
    expect(first).toContain(
      'Subject: Your link to apply: Baker at Later Loaves',
    )
    expect(first).toContain(`View the job: ${address}\n`)

    // Whatever else a request says, the email stays the same.
    const { 'x-tsr-serverfn': serverFn = '' } = request.headers()
    const again = (to: string, more = {}) =>
      page.request.post(request.url(), {
        headers: { Origin: baseURL, 'x-tsr-serverFn': serverFn },
        multipart: { jobId, openedAt: '1', email: to, ...more },
      })
    const evil = {
      title: 'evil',
      subject: '',
      url: 'http://evil.example',
      source: 'evil',
    }
    expect((await again(email, evil)).status()).toBe(200)
    expect(mail.to(email)).toHaveLength(2)
    expect(mail.to(email)[1]).toContain(`View the job: ${address}\n`)
    expect(mail.to(email)[1]).not.toContain('evil')
    expect((await again('nonsense')).status()).toBe(400)
    expect((await again(email)).status()).toBe(200)

    // The fourth is refused, also from another network.
    const refused = await again(` ${email.toUpperCase()} `)
    expect(refused.status()).toBe(429)
    await askForLink(visitor, email)
    await expect(
      visitor.getByText(
        'Too many emails to this address. Try again in an hour.',
      ),
    ).toBeVisible()
    await expect(field).toHaveValue(email)
    expect(mail.to(email)).toHaveLength(3)
    expect(await tablesWith('Later Loaves')).toContain('public.organization')
    expect(await tablesWith(email)).toEqual([])
  })

  test('nothing moves when the link has been sent', async ({
    page,
    browser,
  }) => {
    test.slow()
    await signUpVerified(page, 'Steady Shelves')
    const address = await publishJob(page, 'Joiner')
    using mail = await mailServer()
    using site = await website(
      `<input aria-label="Search">${script(baseURL, 'data-org="steady-shelves"')}<div style="height: 1500px">More</div>`,
    )
    for (const place of ['page', 'widget'] as const) {
      const visitor = await newVisitor(browser, baseURL)
      const at = place === 'page' ? visitor : widget(visitor)
      if (place === 'page') {
        await visitor.goto(address)
        // Safari does not correct the scroll position by itself.
        await visitor.evaluate(() => {
          document.documentElement.style.overflowAnchor = 'none'
        })
      } else {
        await visitor.goto(site.url)
        await widget(visitor)
          .getByRole('link', { name: /Joiner/ })
          .click()
      }
      const name = at.getByLabel('Full name')
      const status = at.getByRole('status')
      // On the page before the text arrives, and without a gap.
      await expect(status).toHaveText('')
      const top = async () => (await name.boundingBox())!.y
      const pageHeight = async () =>
        place === 'page'
          ? visitor.evaluate(() => document.documentElement.scrollHeight)
          : (await visitor.locator('iframe').boundingBox())!.height
      const below = async () => {
        const button = (await linkButton(at).boundingBox())!
        const text = (await at.getByText('Join us').boundingBox())!
        return text.y - button.y - button.height
      }
      expect(await below()).toBe(32)
      const closed = await pageHeight()
      // Faster than any person, the form counts as spam.
      await visitor.waitForTimeout(3000)

      let held = Promise.withResolvers<void>()
      await visitor.route('**/_serverFn/**', async (route) => {
        if (route.request().method() === 'POST') await held.promise
        await route.fallback()
      })
      /** Sends the link, and lets the email finish after `meanwhile`. */
      const send = async (meanwhile: () => Promise<void>) => {
        held = Promise.withResolvers<void>()
        const email = uniqueEmail('steady')
        await linkButton(at).click()
        await expect(status).toHaveText('')
        await at.getByLabel('Email address').fill(email)
        await sendButton(at).click()
        await expect(at.getByRole('button', { name: 'Sending…' })).toBeVisible()
        await meanwhile()
        const before = [await top(), await pageHeight()] as const
        held.resolve()
        const sent = `We sent the link to ${email}. Check your inbox.`
        await expect(status).toHaveText(sent)
        await expect(at.getByLabel('Email address')).toHaveCount(0)
        if (place === 'widget') await expectToFit(widget(visitor))
        expect(Math.abs((await top()) - before[0])).toBeLessThanOrEqual(2)
        expect(Math.abs((await pageHeight()) - before[1])).toBeLessThanOrEqual(
          2,
        )
        expect(mail.to(email)).toHaveLength(1)
        return at.getByText(sent)
      }

      await send(async () => {
        await name.click()
        await name.pressSequentially('Ada Steady')
      })
      await expect(name).toBeFocused()
      await expect(name).toHaveValue('Ada Steady')

      const text = await send(async () => {
        await visitor.mouse.move(300, 300)
        await visitor.mouse.wheel(0, 250)
        await expect
          .poll(() => visitor.evaluate(() => window.scrollY))
          .toBeGreaterThan(200)
      })
      await expect(text).toBeFocused()

      if (place === 'widget') {
        const search = visitor.getByLabel('Search')
        await send(() => search.click())
        await expect(search).toBeFocused()
      }

      // The button brings the form back, and then takes the room away.
      await linkButton(at).click()
      await expect(at.getByLabel('Email address')).toBeVisible()
      await expect(status).toHaveText('')
      await linkButton(at).click()
      await expect(at.getByLabel('Email address')).toHaveCount(0)
      if (place === 'widget') await expectToFit(widget(visitor))
      expect(await below()).toBe(32)
      expect(await pageHeight()).toBe(closed)
    }
  })

  test('a link that cannot be emailed is refused with the reason', async ({
    page,
    browser,
  }) => {
    test.slow()
    await signUpVerified(page, 'Lost Letters')
    await createDraft(page, 'Sorter', 'Letters')
    const idOf = (at: Page) => at.url().match(/jobs\/([0-9a-f-]{36})/)![1]!
    const draftId = idOf(page)
    await page.goto(`/jobs/lost-letters/${draftId}`)
    await expect(page.getByText(/This job is a draft/)).toBeVisible()
    await expect(linkButton(page)).toHaveCount(0)
    const address = await publishJob(page, 'Postman')
    const jobId = idOf(page)

    const email = uniqueEmail('lost')
    const visitor = await newVisitor(browser, baseURL)
    await visitor.goto(address)
    await visitor.getByLabel('Full name').fill('Ada Lost')
    const request = await askForLink(visitor, email)
    await expect(
      visitor.getByText(
        'We could not send the email. Try again later, or copy the address of this page.',
      ),
    ).toBeVisible()
    await expect(visitor.getByLabel('Email address')).toHaveValue(email)
    const jobPage = { name: "open this job's page" }
    await expect(visitor.getByRole('link', jobPage)).toHaveCount(0)

    // In the widget, the address of the page is that of the company's website.
    using site = await website(script(baseURL, 'data-org="lost-letters"'))
    const reader = await newVisitor(browser)
    await reader.goto(site.url)
    const frame = widget(reader)
    await frame.getByRole('link', { name: /Postman/ }).click()
    await linkButton(frame).click()
    const field = frame.getByLabel('Email address')
    await field.fill(email)
    await reader.waitForTimeout(3000)
    const link = frame.getByRole('link', jobPage)
    for (let attempt = 2; attempt <= 3; attempt++) {
      await sendButton(frame).click()
      await expect(
        frame.getByText(
          "We could not send the email. Try again later, or open this job's page and copy its address.",
        ),
      ).toBeVisible()
      await expect(link).toHaveAttribute('href', address)
      await expect(sendButton(frame)).toBeEnabled()
    }
    const popup = reader.waitForEvent('popup')
    await link.click()
    await expect(await popup).toHaveURL(address)
    await sendButton(frame).click()
    await expect(
      frame.getByText('Too many emails to this address. Try again in an hour.'),
    ).toBeVisible()
    await expect(link).toHaveCount(0)
    await expect(field).toHaveValue(email)
    expect(await tablesWith(email)).toEqual([])

    const { pathname, search } = new URL(request.url())
    const { 'x-tsr-serverfn': serverFn = '' } = request.headers()
    const refusal = async (origin: string, form: Record<string, string>) => {
      const response = await page.request.post(origin + pathname + search, {
        headers: { Origin: origin, 'x-tsr-serverFn': serverFn },
        multipart: { openedAt: '1', email, ...form },
      })
      return `${response.status()} ${await response.text()}`
    }
    expect(await refusal(baseURL, { jobId: draftId })).toMatch(
      /^409 .*no longer accepting/,
    )
    expect(await refusal(baseURL, { jobId, subject: 'spam' })).toMatch(
      /^400 .*could not send your email/,
    )
    expect(
      await refusal(baseURL, { jobId, openedAt: String(Date.now()) }),
    ).toMatch(/^400 .*very fast/)

    // A server that only prints its emails.
    const open = 'http://localhost:3100'
    const elsewhere = await newVisitor(browser, open)
    await signUpWithCompany(elsewhere, 'Owner', 'Printed Post')
    await publishJob(elsewhere, 'Printer')
    expect(await refusal(open, { jobId: idOf(elsewhere) })).toMatch(
      /^409 .*could not send the email/,
    )

    // A company whose trial has ended.
    const billing = 'http://localhost:3105'
    const lapsed = await newVisitor(browser, billing)
    await signUpWithCompany(lapsed, 'Owner', 'Lapsed Letters')
    await publishJob(lapsed, 'Stamper')
    await queryDatabase(
      'billing',
      `update subscription set trial_ends_at = now() - interval '1 minute'
       where organization_id = (select id from organization where slug = $1)`,
      ['lapsed-letters'],
    )
    expect(await refusal(billing, { jobId: idOf(lapsed) })).toMatch(
      /^409 .*not accepting applications right now/,
    )

    // Closing the job while the form is open.
    await closeJob(page)
    await expect(page.getByText('Job closed')).toBeVisible()
    await sendButton(visitor).click()
    await expect(
      visitor.getByText('This job is no longer accepting applications.'),
    ).toBeVisible()
    await expect(visitor.getByLabel('Full name')).toHaveValue('Ada Lost')
  })
})
