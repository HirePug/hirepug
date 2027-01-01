import type { FrameLocator, Page, Request } from '@playwright/test'
import {
  expect,
  expectToFit,
  newVisitor,
  publishJob,
  queryDatabase,
  script,
  signUpVerified,
  signUpWithCompany,
  test,
  uniqueEmail,
  website,
  widget,
} from './fixtures.ts'

// The server with CAPTCHA_DRIVER=altcha.
const baseURL = 'http://localhost:3104'
const careers = 'http://jobs.localhost:3104'
test.use({
  baseURL,
  // A company's website that has no HTTPS and is not on localhost.
  launchOptions: { args: ['--host-resolver-rules=MAP company.test 127.0.0.1'] },
})

const refused = 'The spam check did not work. Please send it again.'
const pdf = (content: string) => ({
  name: 'cv.pdf',
  mimeType: 'application/pdf',
  buffer: Buffer.from(content),
})

/** Fills in the form, and waits: faster than any person, it counts as spam. */
async function fill(at: Page | FrameLocator, email: string) {
  await at.getByLabel('Full name').fill('Ada Prover')
  await at.getByLabel('Email').fill(email)
  await at.getByLabel(/Resume/).setInputFiles(pdf('%PDF-1.7'))
  await at.getByRole('checkbox').check()
  await new Promise((resolve) => setTimeout(resolve, 3000))
}

const sendButton = (at: Page | FrameLocator) =>
  at.getByRole('button', { name: 'Send application' })
const thanks = (at: Page | FrameLocator) =>
  at.getByRole('heading', { name: 'Thank you for applying' })

const candidates = (email: string) =>
  queryDatabase('careers', 'select 1 from candidate where email = $1', [email])

const isSending = (request: Request) =>
  request.method() === 'POST' && request.url().includes('/_serverFn/')
/** A form, not the request for a challenge. */
const isForm = (request: Request) =>
  isSending(request) &&
  !!request.headers()['content-type']?.startsWith('multipart/')

test('a visitor applies without noticing the check, also after an error', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Owner', 'Proof Bakery')
  const address = await publishJob(page, 'Baker')
  expect(address).toBe(`${careers}/proof-bakery/baker`)
  const visitor = await newVisitor(browser, careers)
  const asked: string[] = []
  visitor.context().on('request', (request) => asked.push(request.url()))
  const policy = (await visitor.goto(address))!.headers()[
    'content-security-policy'
  ]!
  expect(policy.replace(/nonce-[\w-]+/, 'nonce')).toBe(
    "script-src 'self' 'nonce'; default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src 'self' https://www.youtube-nocookie.com https://player.vimeo.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  )

  const email = uniqueEmail('prover')
  await fill(visitor, email)
  await visitor.getByLabel(/Resume/).setInputFiles(pdf('<script>'))
  // Nothing is loaded for the check before the form is sent.
  expect(asked.filter((url) => url.includes('captcha'))).toEqual([])

  // Nothing can be changed while the browser works on it.
  const held = Promise.withResolvers<void>()
  await visitor.route('**/_serverFn/**', async (route) => {
    await held.promise
    await route.continue()
  })
  await sendButton(visitor).click()
  await expect(visitor.getByRole('button', { name: 'Sending…' })).toBeDisabled()
  await expect(visitor.getByLabel('Full name')).toBeDisabled()
  await expect(visitor.getByText(/captcha|robot|spam/i)).toHaveCount(0)
  held.resolve()
  await expect(visitor.getByText(/not a valid PDF/)).toBeVisible()
  await expect(visitor.getByLabel('Full name')).toHaveValue('Ada Prover')
  await visitor.getByLabel('Full name').fill('Ada Typing')

  await visitor.getByLabel(/Resume/).setInputFiles(pdf('%PDF-1.7'))
  await sendButton(visitor).click()
  await expect(thanks(visitor)).toBeVisible()
  expect(await candidates(email)).toHaveLength(1)
  expect(asked.some((url) => url.includes('captcha-worker'))).toBe(true)
  expect(
    asked.filter(
      (url) => !/^(data|blob):/.test(url) && !url.startsWith(careers),
    ),
  ).toEqual([])
})

test('the widget sends an application, and leaves a visitor who went on alone', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Owner', 'Proof Frames')
  await publishJob(page, 'Glazier')
  using site = await website(script(baseURL, 'data-org="proof-frames"'))
  const visitor = await newVisitor(browser)
  const elsewhere: string[] = []
  visitor.context().on('request', (request) => {
    const { origin } = new URL(request.url())
    if (![baseURL, new URL(site.url).origin, 'null'].includes(origin))
      elsewhere.push(request.url())
  })
  await visitor.goto(site.url)
  const frame = widget(visitor)
  const job = frame.getByRole('link', { name: /Glazier/ })
  await job.click()
  const first = uniqueEmail('framed')
  await fill(frame, first)
  await sendButton(frame).click()
  await expect(thanks(frame)).toBeVisible()
  await expectToFit(frame)
  expect(await candidates(first)).toHaveLength(1)

  // Left for the list before it was sent: it still arrives.
  await frame.getByRole('link', { name: 'Back to all jobs' }).click()
  await job.click()
  const second = uniqueEmail('framed')
  await fill(frame, second)
  const held = Promise.withResolvers<void>()
  await visitor.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'POST') await held.promise
    await route.continue()
  })
  await sendButton(frame).click()
  await frame.getByRole('link', { name: 'Back to all jobs' }).click()
  await frame.getByRole('button', { name: 'Leave' }).click()
  await expect(job).toBeVisible()
  const sent = visitor.waitForResponse((response) => isForm(response.request()))
  held.resolve()
  expect((await sent).status()).toBe(200)
  await (await sent).finished()
  expect(await candidates(second)).toHaveLength(1)
  await expect(thanks(frame)).toHaveCount(0)
  await expect(job).toBeVisible()
  expect(elsewhere).toEqual([])
})

test('when the check fails, everything stays and can be sent again', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Owner', 'Proof Reading')
  const address = await publishJob(page, 'Editor')
  const visitor = await newVisitor(browser, careers)
  await visitor.goto(address)
  const email = uniqueEmail('again')
  await fill(visitor, email)
  const typed = async () => {
    await expect(visitor.getByLabel('Full name')).toHaveValue('Ada Prover')
    await expect(visitor.getByLabel(/Resume/)).toHaveValue(/cv\.pdf$/)
    await expect(sendButton(visitor)).toBeEnabled()
  }

  // A browser that cannot solve it.
  await visitor.evaluate(() => {
    const original = window.Worker
    window.Worker = new Proxy(original, {
      construct() {
        window.Worker = original
        throw new Error('No workers here')
      },
    })
  })
  await sendButton(visitor).click()
  await expect(
    visitor.getByText(
      'The spam check did not finish. Try again, or use another browser.',
    ),
  ).toBeVisible()
  await typed()

  // The challenge does not arrive.
  await visitor.route('**/_serverFn/**', (route) => route.abort(), { times: 1 })
  await sendButton(visitor).click()
  await expect(visitor.getByText('HirePug could not be reached.')).toBeVisible()
  await typed()

  // A form without its solution.
  await visitor.evaluate(() => {
    const original = window.fetch
    window.fetch = new Proxy(original, {
      apply(_, self, args: Parameters<typeof fetch>) {
        const body = args[1]?.body
        if (body instanceof FormData) {
          body.delete('captcha')
          window.fetch = original
        }
        return Reflect.apply(original, self, args)
      },
    })
  })
  await sendButton(visitor).click()
  await expect(visitor.getByText(refused)).toBeVisible()
  await typed()
  expect(await candidates(email)).toEqual([])

  await sendButton(visitor).click()
  await expect(thanks(visitor)).toBeVisible()
})

test('the server takes each solution once, for either form', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Proof Once')
  const address = await publishJob(page, 'Notary')
  const jobId = page.url().match(/jobs\/([0-9a-f-]{36})/)![1]!
  const visitor = await newVisitor(browser, careers)
  await visitor.goto(address)
  await fill(visitor, uniqueEmail('solver'))

  // Takes the solutions out of forms that never arrive.
  let form: Request | undefined
  await visitor.route('**/_serverFn/**', async (route) => {
    if (!isForm(route.request())) return route.continue()
    form = route.request()
    await route.abort()
  })
  const solve = async () => {
    form = undefined
    await sendButton(visitor).click()
    await expect
      .poll(() => form?.postData()?.match(/name="captcha"\s+(\{.*\})/)?.[1])
      .toBeDefined()
    await expect(sendButton(visitor)).toBeEnabled()
    return form!.postData()!.match(/name="captcha"\s+(\{.*\})/)![1]!
  }
  const solution = await solve()

  // The other form is only on a server that can send email. The same build
  // gives it the same address here.
  const mail = await newVisitor(browser, 'http://localhost:3102')
  await signUpVerified(mail, 'Proof Post')
  await mail.goto(await publishJob(mail, 'Postman'))
  await mail.getByRole('button', { name: 'Email me this link' }).click()
  await mail.getByLabel('Email address').fill(uniqueEmail('link'))
  const asked = mail.waitForRequest(isForm)
  await mail.getByRole('button', { name: 'Send link' }).click()

  const network = { 'X-Forwarded-For': '10.1.2.3' }
  const email = uniqueEmail('replayed')
  const post = async (to: Request, more: Record<string, string>) => {
    const response = await page.request.post(
      baseURL + new URL(to.url()).pathname,
      {
        headers: {
          ...network,
          Origin: baseURL,
          'x-tsr-serverFn': to.headers()['x-tsr-serverfn'] ?? '',
        },
        multipart: {
          jobId,
          openedAt: '1',
          fullName: 'Ada Replay',
          email,
          consent: 'on',
          ...more,
        },
      },
    )
    return `${response.status()} ${await response.text()}`
  }
  const apply = form!
  const link = await asked
  const changed = solution.replace(/"cost":\d+/, '"cost":1')
  expect(changed).not.toBe(solution)
  const wrongs: Record<string, string>[] = [
    {},
    { captcha: 'x' },
    { captcha: changed },
  ]
  for (const to of [apply, link]) {
    for (const wrong of wrongs) {
      const answer = await post(to, wrong)
      expect(answer).toMatch(/^400 /)
      expect(answer).toContain(refused)
    }
    // The older checks still come first, and leave the solution unused.
    expect(await post(to, { captcha: solution, subject: 'spam' })).toMatch(
      /^400 .*could not send your/,
    )
    expect(
      await post(to, { captcha: solution, openedAt: String(Date.now()) }),
    ).toMatch(/^400 .*very fast/)
  }
  const counted = () =>
    queryDatabase(
      'careers',
      'select 1 from application_attempt where ip like $1',
      ['%10.1.2.3'],
    )
  expect(await candidates(email)).toEqual([])
  expect(await counted()).toEqual([])

  // Past the check: this server has no email. Then it is used up for both.
  expect(await post(link, { captcha: solution })).toMatch(
    /^409 .*could not send the email/,
  )
  for (const to of [link, apply])
    expect(await post(to, { captcha: solution })).toContain(refused)
  expect(await counted()).toEqual([])

  const another = await solve()
  const answers = await Promise.all(
    [apply, apply, link, apply].map((to) => post(to, { captcha: another })),
  )
  expect(answers.filter((answer) => answer.includes(refused))).toHaveLength(3)
})

test('the widget on a website without HTTPS links to the job instead', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Owner', 'Proof Plain')
  const address = await publishJob(page, 'Plasterer')
  using site = await website(script(baseURL, 'data-org="proof-plain"'))
  const visitor = await newVisitor(browser)
  await visitor.goto(site.url.replace('127.0.0.1', 'company.test'))
  const frame = widget(visitor)
  await frame.getByRole('link', { name: /Plasterer/ }).click()
  await expect(frame.getByText("To apply, open this job's page.")).toBeVisible()
  await expect(frame.getByLabel('Full name')).toHaveCount(0)
  await expect(sendButton(frame)).toHaveCount(0)
  await expectToFit(frame)
  const popup = visitor.waitForEvent('popup')
  await frame.getByRole('link', { name: "open this job's page" }).click()
  const job = await popup
  await expect(job).toHaveURL(address)
  await expect(sendButton(job)).toBeEnabled()
})
