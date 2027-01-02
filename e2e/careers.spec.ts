import { writeFile } from 'node:fs/promises'
import type { Locator, Page, Route } from '@playwright/test'
import {
  agreeBox,
  addTeammate,
  chooseDepartment,
  closeJob,
  comeBack,
  createDraft,
  emailedLink,
  expect,
  holdReload,
  holdScripts,
  holdSending,
  isHydrated,
  leaveQuestion,
  newVisitor,
  png,
  publishDraft,
  publishJob,
  queryDatabase,
  shareDialog,
  signUpWithCompany,
  test,
  uniqueEmail,
  website,
  widget,
  script,
} from './fixtures.ts'

const pdf = {
  name: 'Léa’s (cv).pdf',
  mimeType: 'application/pdf',
  buffer: Buffer.from('%PDF-1.7\nresume'),
}

/** Fills in what every application needs. */
async function fillApplication(page: Page, name: string, email: string) {
  await page.getByLabel('Full name').fill(name)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel(/Resume/).setInputFiles(pdf)
  await agreeBox(page).check()
}

async function send(page: Page) {
  // Faster than any person, the form counts as spam.
  await page.waitForTimeout(3000)
  await page.getByRole('button', { name: 'Send application' }).click()
}

const thanks = (page: Page) =>
  page.getByRole('heading', { name: 'Thank you for applying' })

test('a visitor finds a job and applies, and the team gets the resume', async ({
  page,
  browser,
  baseURL,
}) => {
  const owner = await signUpWithCompany(page, 'Owner', 'Open Doors')
  await page.goto('/settings/careers')
  await page.getByLabel('Intro text').fill('We build doors.\nAll of them.')
  await page.getByLabel('Brand colour', { exact: true }).fill('#ffcc00')
  await page.getByLabel('Privacy policy').fill('example.com/privacy')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(
    page.getByText('Saved. Your careers page is up to date.'),
  ).toBeVisible()
  await expect(
    page.getByText(`${new URL(baseURL!).host}/jobs/open-doors`),
  ).toBeVisible()

  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto('/jobs/open-doors')
  await expect(visitor.getByText('No open jobs right now')).toBeVisible()
  await publishJob(page, 'Door Designer')

  await visitor.reload()
  await expect(visitor.getByText('We build doors.')).toBeVisible()
  await expect(
    visitor.getByRole('link', { name: 'Powered by HirePug' }),
  ).toHaveAttribute('href', 'https://hirepug.com')
  await visitor.getByRole('link', { name: /Door Designer/ }).click()
  await expect(
    visitor.getByRole('link', { name: 'privacy policy' }),
  ).toHaveAttribute('href', 'https://example.com/privacy')
  const button = visitor.getByRole('button', { name: 'Send application' })
  await expect(button).toHaveCSS('background-color', 'rgb(255, 204, 0)')
  await expect(button).toHaveCSS('color', 'rgb(0, 0, 0)')

  // Without a mail server, the page does not offer to email its link.
  await expect(
    visitor.getByRole('button', { name: 'Email me this link' }),
  ).toHaveCount(0)

  // The browser explains what is missing.
  await button.click()
  await expect(visitor.getByText('Enter your name.')).toBeVisible()
  await expect(visitor.getByText('Add your resume.')).toBeVisible()
  await expect(visitor.getByText('Agree to this to apply.')).toBeVisible()
  await expect(visitor.getByLabel('Full name')).toBeFocused()

  const email = uniqueEmail('candidate')
  await fillApplication(visitor, 'Léa Candidate', email)
  await send(visitor)
  await expect(thanks(visitor)).toBeFocused()

  const address = `${baseURL}/jobs/open-doors/door-designer`
  expect(await emailedLink('open', email, 'We got your application')).toBe(
    address,
  )
  await page.goto(await emailedLink('open', owner, 'New application'))
  await expect(
    page.getByRole('heading', { name: 'Léa Candidate' }),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: email })).toBeVisible()
  const preview = page.locator('iframe[title="Resume of Léa Candidate"]')
  const inline = await page.request.get((await preview.getAttribute('src'))!)
  expect(inline.headers()['content-disposition']).toMatch(/^inline;/)
  expect(inline.headers()['content-security-policy']).toBe(
    "frame-ancestors 'self'",
  )
  const link = page.getByRole('link', { name: `Download ${pdf.name}` })
  const download = page.waitForEvent('download')
  await link.click()
  expect((await download).suggestedFilename()).toBe(pdf.name)

  const resume = (await link.getAttribute('href'))!
  const response = await page.request.get(resume)
  expect(await response.body()).toEqual(pdf.buffer)
  expect(response.headers()['cache-control']).toBe('private, no-store')

  // Nobody else can fetch it.
  expect((await visitor.request.get(resume)).status()).toBe(401)
  const other = await newVisitor(browser, baseURL)
  await signUpWithCompany(other, 'Spy', 'Closed Doors')
  expect((await other.request.get(resume)).status()).toBe(404)

  await page.goto('/dashboard/jobs')
  await expect(page.getByRole('row', { name: /Door Designer/ })).toContainText(
    '1',
  )

  // A second application is refused.
  await visitor.goto(address)
  await fillApplication(visitor, 'Léa Candidate', email.toUpperCase())
  await send(visitor)
  await expect(
    visitor.getByText('You have already applied for this job.'),
  ).toBeVisible()
})

test('files that are not documents, bots and floods are refused', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Spam Filter')
  const address = await publishJob(page, 'Gatekeeper')
  const visitor = await newVisitor(browser, baseURL)

  await visitor.goto(address)
  await fillApplication(visitor, 'Too Fast', uniqueEmail('fast'))
  await visitor.getByRole('button', { name: 'Send application' }).click()
  await expect(visitor.getByText('That was very fast.')).toBeVisible()

  await visitor
    .getByLabel(/Resume/)
    .setInputFiles({ ...pdf, buffer: Buffer.from('<script>') })
  await send(visitor)
  await expect(visitor.getByText(/not a valid PDF/)).toBeVisible()

  await visitor.getByLabel(/Resume/).setInputFiles(pdf)
  const trap = visitor.locator('input[name="subject"]')
  await trap.evaluate((input: HTMLInputElement) => (input.value = 'spam'))
  await send(visitor)
  await expect(visitor.getByText(/could not send/)).toBeVisible()
  await trap.evaluate((input: HTMLInputElement) => (input.value = ''))

  // None of the above counted. Five are fine, the sixth is not.
  for (let n = 1; n <= 6; n++) {
    await visitor.goto(address)
    await fillApplication(visitor, `Person ${n}`, uniqueEmail('person'))
    await send(visitor)
    await expect(
      n <= 5 ? thanks(visitor) : visitor.getByText(/Too many applications/),
    ).toBeVisible()
  }
})

test('the form follows the job settings, also on the server', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Call Centre')
  const address = await publishJob(page, 'Operator')
  await page.getByRole('link', { name: 'Application form' }).click()
  for (const [field, setting] of [
    ['Resume', 'Off'],
    ['Phone', 'Required'],
  ] as const) {
    await page
      .getByRole('group', { name: field })
      .getByRole('button', { name: setting })
      .click()
    await expect(
      page.getByText(`${field} is now ${setting.toLowerCase()}`),
    ).toBeVisible()
  }
  const addQuestion = page.getByRole('button', { name: 'Add question' })
  await addQuestion.click()
  await page.getByLabel('Question', { exact: true }).fill('Night shifts?')
  await page.getByLabel('Answer type').selectOption('Pick one')
  // Browsers show two spaces as one, but the answer must keep both.
  await page.getByLabel('Options').fill('Yes,  please\nNo')
  await page
    .getByRole('group', { name: 'Is an answer needed?' })
    .getByRole('button', { name: 'Required' })
    .click()
  await addQuestion.click()
  await expect(page.getByText('Question added.')).toBeVisible()

  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto(address)
  await expect(visitor.getByLabel(/Resume/)).toHaveCount(0)
  await visitor.getByLabel('Full name').fill('Caller')
  await visitor.getByLabel('Email').fill(uniqueEmail('caller'))
  await agreeBox(visitor).check()
  await visitor.getByRole('button', { name: 'Send application' }).click()
  await expect(visitor.getByText('Enter your phone number.')).toBeVisible()
  await expect(visitor.getByText('Choose an answer.')).toBeVisible()
  await visitor.getByLabel('Night shifts?').selectOption('Yes,  please')

  // Past the checks in the browser, the server refuses it too.
  await visitor.getByLabel('Phone').fill('+49 30 1234')
  await visitor.evaluate(() => {
    const original = window.fetch
    window.fetch = new Proxy(original, {
      apply(_, self, args: Parameters<typeof fetch>) {
        const body = args[1]?.body
        if (body instanceof FormData) body.delete('phone')
        window.fetch = original
        return Reflect.apply(original, self, args)
      },
    })
  })
  await send(visitor)
  await expect(visitor.getByText(/This form has changed/)).toBeVisible()

  await visitor.getByRole('button', { name: 'Send application' }).click()
  await expect(thanks(visitor)).toBeVisible()

  // Closing the job while someone fills in the form.
  await visitor.goto(address)
  await visitor.getByLabel('Full name').fill('Late')
  await visitor.getByLabel('Email').fill(uniqueEmail('late'))
  await visitor.getByLabel('Phone').fill('1')
  await visitor.getByLabel('Night shifts?').selectOption('No')
  await agreeBox(visitor).check()
  await closeJob(page)
  await expect(page.getByText('Job closed')).toBeVisible()
  await send(visitor)
  await expect(
    visitor.getByText('This job is no longer accepting applications.'),
  ).toBeVisible()
})

test('visitors choose whether they are kept for future openings', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Future Openings')
  const address = await publishJob(page, 'Futurist')
  const box = (text: string) =>
    visitor.getByRole('checkbox', { name: text, exact: true })
  const change = (text: string, required: boolean) =>
    queryDatabase(
      'open',
      `update organization
       set retention_consent_text = $1, retention_consent_required = $2
       where name = 'Future Openings'`,
      [text, String(required)],
    )
  const agreed = (email: string) =>
    queryDatabase<{ recently: boolean | null }>(
      'open',
      `select retention_consent_at > now() - interval '1 minute' as recently
       from candidate where email = $1`,
      [email],
    )
  const visitor = await newVisitor(browser, baseURL)
  const usual = 'Keep my details for future openings'

  for (const ticks of [false, true]) {
    await visitor.goto(address)
    const keep = box(`${usual} (optional)`)
    await expect(keep).not.toBeChecked()
    const email = uniqueEmail('kept')
    await fillApplication(visitor, 'Fay Future', email)
    if (ticks) await keep.check()
    await send(visitor)
    await expect(thanks(visitor)).toBeVisible()
    expect(await agreed(email)).toEqual([{ recently: ticks || null }])
  }

  // It becomes mandatory while someone fills in the form.
  await visitor.goto(address)
  const email = uniqueEmail('asked')
  await fillApplication(visitor, 'Ann Asked', email)
  const long = 'x'.repeat(300)
  await change(long, true)
  await send(visitor)
  await expect(
    visitor.getByText(
      'This form has changed since you opened it. Copy your answers, then reload the page.',
    ),
  ).toBeVisible()
  expect(await agreed(email)).toEqual([])

  await visitor.setViewportSize({ width: 375, height: 667 })
  await visitor.reload()
  await fillApplication(visitor, 'Ann Asked', email)
  await send(visitor)
  const problem = visitor.getByText('Tick this box to apply.')
  await expect(problem).toBeVisible()
  await expect(box(long)).toBeFocused()
  await expect(box(long)).toHaveAccessibleDescription('Tick this box to apply.')
  expect(
    await visitor.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true)
  expect(await agreed(email)).toEqual([])
  await box(long).check()
  await send(visitor)
  await expect(thanks(visitor)).toBeVisible()
  expect(await agreed(email)).toEqual([{ recently: true }])
})

test('nothing can be changed while an application is being sent', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Locked Fields')
  const address = await publishJob(page, 'Locksmith', 'Locks. '.repeat(900))
  const jobId = page.url().match(/jobs\/([0-9a-f-]{36})/)![1]!
  await queryDatabase(
    'open',
    `insert into job_question (organization_id, job_id, label, type, options, required, position)
     select organization_id, id, label, type, '{}', true, position
     from job, (values ('Why locks?', 'long_text', 1), ('Own tools?', 'yes_no', 2))
       as added (label, type, position)
     where id = $1`,
    [jobId],
  )
  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto(address)
  const name = visitor.getByLabel('Full name')
  const why = visitor.getByLabel('Why locks?')
  const tools = visitor.getByLabel('Own tools?')
  const resume = visitor.getByLabel(/Resume/)
  const consent = agreeBox(visitor)
  const fields = [
    name,
    visitor.getByLabel('Email'),
    resume,
    why,
    tools,
    consent,
    visitor.getByRole('checkbox', { name: /^Keep my details/ }),
  ]
  const email = uniqueEmail('locked')

  // A mistake locks nothing.
  await visitor.getByRole('button', { name: 'Send application' }).click()
  await expect(name).toBeFocused()
  await fillApplication(visitor, 'Lola Lock', email)
  await why.fill('They click.')
  await tools.selectOption('Yes')
  await visitor.waitForTimeout(3000)

  let sending = await holdSending(visitor)
  await name.press('Enter')
  await expect(visitor.getByRole('button', { name: 'Sending…' })).toBeDisabled()
  for (const field of fields) {
    await expect(field).toBeDisabled()
    await expect(field).toHaveCSS('opacity', '0.5')
  }
  await visitor.keyboard.type('More')
  await visitor.mouse.move(400, 300)
  const before = await visitor.evaluate(() => window.scrollY)
  await visitor.mouse.wheel(0, -300)
  await expect
    .poll(() => visitor.evaluate(() => window.scrollY))
    .toBeLessThan(before)
  sending.fail()
  await expect(visitor.getByText('HirePug could not be reached.')).toBeVisible()
  await expect(name).toBeFocused()
  for (const field of fields) await expect(field).toBeEnabled()
  await expect(name).toHaveValue('Lola Lock')
  await expect(why).toHaveValue('They click.')
  await expect(tools).toHaveValue('Yes')
  await expect(resume).toHaveValue(/cv\)\.pdf$/)
  await expect(consent).toBeChecked()

  // The second try has what was changed since.
  await name.fill('Lola Locke')
  sending = await holdSending(visitor)
  await visitor.getByRole('button', { name: 'Send application' }).click()
  await expect(name).toBeDisabled()
  sending.release()
  await expect(thanks(visitor)).toBeFocused()
  expect(
    await queryDatabase(
      'open',
      `select full_name, consent_given_at is not null as agreed,
         resume_file_id is not null as resume,
         array(select value from application_answer
               where application_id = application.id order by value) as answers
       from candidate join application on candidate_id = candidate.id
       where email = $1`,
      [email],
    ),
  ).toEqual([
    {
      full_name: 'Lola Locke',
      agreed: true,
      resume: true,
      answers: ['They click.', 'Yes'],
    },
  ])
})

for (const [host, baseURL, server, company, path] of [
  ['the job page', 'http://localhost:3100', 'open', 'Still There', '/jobs'],
  [
    'the careers hostname',
    'http://localhost:3104',
    'careers',
    'Still Hosted',
    '',
  ],
] as const) {
  test.describe(`leaving ${host} while an application is being sent`, () => {
    test.use({ baseURL })

    test('asks first, and sending goes on', async ({ page, browser }) => {
      test.slow()
      await signUpWithCompany(page, 'Owner', company)
      const address = await publishJob(page, 'Waiter', 'Wait. '.repeat(900))
      const list = address.replace(/\/waiter$/, '')
      expect(new URL(list).pathname).toBe(
        `${path}/${company.toLowerCase().replace(' ', '-')}`,
      )
      const visitor = await newVisitor(browser)
      const question = leaveQuestion(visitor)
      const stay = question.getByRole('button', { name: 'Stay' })
      const leave = question.getByRole('button', { name: 'Leave' })
      const button = visitor.getByRole('button', { name: 'Sending…' })
      const allJobs = visitor.getByRole('link', { name: 'All jobs' })
      const failed = visitor.getByText('HirePug could not be reached.')
      const browserAsks = () =>
        visitor.evaluate(
          () => !dispatchEvent(new Event('beforeunload', { cancelable: true })),
        )
      const open = async (email: string) => {
        await visitor.goto(list)
        await visitor
          .getByRole('link', { name: /Waiter/ })
          .last()
          .click()
        await fillApplication(visitor, 'Wim Waiter', email)
        await visitor.waitForTimeout(3000)
      }
      const press = async () => {
        const sending = await holdSending(visitor)
        await visitor.getByRole('button', { name: 'Send application' }).click()
        await expect(button).toBeDisabled()
        return sending
      }
      const candidates = (email: string) =>
        queryDatabase(server, 'select 1 from candidate where email = $1', [
          email,
        ])

      const first = uniqueEmail('first')
      await open(first)
      expect(await browserAsks()).toBe(false)
      let sending = await press()

      // Back loads nothing again: without a connection, the form would be gone.
      const offline = (route: Route) =>
        route.request().method() === 'GET' ? route.abort() : route.fallback()
      await visitor.route('**/_serverFn/**', offline)
      // Nothing had the focus, so it goes to where the button is.
      for (let n = 0; n < 2; n++) {
        await visitor.goBack()
        await expect(question).toBeVisible()
        // Once more while it is open.
        if (n > 0) await visitor.goBack()
        await visitor.keyboard.press('Escape')
        await expect(question).toHaveCount(0)
        await expect(visitor).toHaveURL(address)
        await expect(button).toBeDisabled()
        await expect(visitor.locator('div:focus')).toHaveText('Sending…')
      }
      await visitor.unroute('**/_serverFn/**', offline)

      // What stays on the page asks nothing.
      await visitor.getByRole('link', { name: 'Apply for this job' }).click()
      await expect(visitor).toHaveURL(`${address}#apply`)
      await visitor.goBack()
      await expect(visitor).toHaveURL(address)
      await expect(question).toHaveCount(0)

      for (const link of [
        allJobs,
        visitor.getByRole('banner').getByRole('link'),
      ]) {
        await link.click()
        await expect(stay).toBeFocused()
        await stay.click()
        await expect(question).toHaveCount(0)
        await expect(link).toBeFocused()
      }
      const asked = visitor.waitForEvent('dialog')
      await visitor.evaluate(() => void setTimeout(() => location.reload()))
      expect((await asked).type()).toBe('beforeunload')
      await (await asked).dismiss()

      // It fails while the question is open, after Back and after a link.
      await visitor.goBack()
      await expect(question).toBeVisible()
      sending.fail()
      await expect(question).toHaveCount(0)
      await expect(failed).toBeInViewport()
      await expect(visitor).toHaveURL(address)
      const again = visitor.getByRole('button', { name: 'Send application' })
      await expect(again).toBeFocused()
      expect(await browserAsks()).toBe(false)
      sending = await press()
      await allJobs.click()
      await expect(question).toBeVisible()
      sending.fail()
      await expect(question).toHaveCount(0)
      await expect(failed).toBeInViewport()
      await expect(again).toBeInViewport()
      await expect(again).toBeFocused()
      await expect(visitor.getByLabel('Full name')).toHaveValue('Wim Waiter')

      // It fails after Stay, and the visitor is still at the link.
      sending = await press()
      await allJobs.click()
      await stay.click()
      await expect(allJobs).toBeFocused()
      await expect(button).not.toBeInViewport()
      sending.fail()
      await expect(failed).toBeInViewport({ ratio: 1 })
      // Scrolling rounds to whole pixels.
      await expect(again).toBeInViewport({ ratio: 0.95 })
      await expect(again).toBeFocused()
      // The same, but the visitor has moved the focus since.
      sending = await press()
      await allJobs.click()
      await stay.click()
      await expect(allJobs).toBeFocused()
      await visitor.keyboard.press('Tab')
      const next = visitor.getByRole('link', { name: 'Apply for this job' })
      await expect(next).toBeFocused()
      sending.fail()
      await expect(failed).toBeInViewport({ ratio: 1 })
      await expect(next).toBeFocused()
      // Nobody was asked this time. The button gets the focus back, and shows
      // itself and the error to someone who has scrolled away.
      sending = await press()
      await allJobs.scrollIntoViewIfNeeded()
      sending.fail()
      await expect(failed).toBeInViewport({ ratio: 1 })

      // It succeeds while the question is open.
      sending = await press()
      await visitor.goBack()
      await expect(question).toBeVisible()
      sending.release()
      await expect(thanks(visitor)).toBeFocused()
      await expect(question).toHaveCount(0)
      await expect(visitor).toHaveURL(`${address}?applied=true`)
      expect(await browserAsks()).toBe(false)
      expect(await candidates(first)).toHaveLength(1)
      await visitor.goBack()
      await expect(visitor).toHaveURL(address)
      await visitor.goBack()
      await expect(visitor).toHaveURL(list)

      // Leaving, with a link and with Back.
      for (const go of [() => allJobs.click(), () => visitor.goBack()]) {
        const email = uniqueEmail('left')
        await open(email)
        sending = await press()
        await go()
        await leave.click()
        await expect(visitor).toHaveURL(list)
        await expect(button).toHaveCount(0)
        sending.release()
        await expect.poll(() => candidates(email)).toHaveLength(1)
        await expect(visitor).toHaveURL(list)
        await expect(thanks(visitor)).toHaveCount(0)
        await expect(question).toHaveCount(0)
      }
    })

    test('two pages back at once asks too', async ({ page, browser }) => {
      test.slow()
      await signUpWithCompany(page, 'Owner', `${company} Twice`)
      const address = await publishJob(page, 'Waiter')
      const list = address.replace(/\/waiter$/, '')
      const visitor = await newVisitor(browser)
      const question = leaveQuestion(visitor)
      const reloads: string[] = []
      visitor.on('dialog', (dialog) => {
        reloads.push(dialog.type())
        void dialog.dismiss()
      })
      for (const answer of ['Stay', 'Leave']) {
        const email = uniqueEmail('far')
        await visitor.goto(list)
        await visitor
          .getByRole('link', { name: /Waiter/ })
          .last()
          .click()
        await fillApplication(visitor, 'Wim Waiter', email)
        const apply = visitor.getByRole('link', { name: 'Apply for this job' })
        await apply.press('Enter')
        await expect(visitor).toHaveURL(`${address}#apply`)
        await expect(
          visitor.getByRole('heading', { name: 'Apply', exact: true }),
        ).toBeInViewport()
        await expect(visitor.getByLabel('Full name')).toHaveValue('Wim Waiter')
        await visitor.keyboard.press('Tab')
        await expect(visitor.getByLabel('Full name')).toBeFocused()
        await visitor.waitForTimeout(3000)
        const sending = await holdSending(visitor)
        await visitor.getByRole('button', { name: 'Send application' }).click()
        await expect(
          visitor.getByRole('button', { name: 'Sending…' }),
        ).toBeDisabled()
        await visitor.evaluate(() => history.go(-2))
        await expect(question).toBeVisible()
        await question.getByRole('button', { name: answer }).click()
        await expect(question).toHaveCount(0)
        await expect(visitor).toHaveURL(
          answer === 'Stay' ? `${address}#apply` : list,
        )
        sending.release()
        if (answer === 'Stay') await expect(thanks(visitor)).toBeVisible()
        await expect
          .poll(() =>
            queryDatabase(server, 'select 1 from candidate where email = $1', [
              email,
            ]),
          )
          .toHaveLength(1)
        if (answer === 'Leave') await expect(visitor).toHaveURL(list)
      }
      expect(reloads).toEqual([])

      // Pressed again after scrolling up: the address already has #apply.
      const scrolled = () => visitor.evaluate(() => scrollY)
      await visitor.goto(`${address}#apply`)
      await expect(
        visitor.getByRole('button', { name: 'Send application' }),
      ).toBeEnabled()
      await expect.poll(scrolled).toBeGreaterThan(0)
      await visitor.evaluate(() => scrollTo(0, 0))
      await visitor.getByRole('link', { name: 'Apply for this job' }).click()
      await expect.poll(scrolled).toBeGreaterThan(0)
    })

    test('two pages back asks too after an early press', async ({
      page,
      browser,
    }) => {
      test.slow()
      await signUpWithCompany(page, 'Owner', `${company} Hasty`)
      const address = await publishJob(page, 'Waiter')
      const list = address.replace(/\/waiter$/, '')
      const visitor = await newVisitor(browser)
      const question = leaveQuestion(visitor)
      const asked: string[] = []
      visitor.on('dialog', (dialog) => {
        asked.push(dialog.type())
        void dialog.dismiss()
      })
      /** Presses before the scripts have run, sends, and holds that back. */
      const sendEarly = async (load: () => Promise<unknown>, presses = 1) => {
        const release = await holdScripts(visitor)
        await load()
        const apply = visitor.getByRole('link', { name: 'Apply for this job' })
        for (let press = 0; press < presses; press++) {
          await apply.click()
          await expect(visitor).toHaveURL(`${address}#apply`)
          await expect(
            visitor.getByRole('heading', { name: 'Apply', exact: true }),
          ).toBeInViewport()
        }
        await expect(
          visitor.getByRole('button', { name: 'Send application' }),
        ).toBeDisabled()
        await release()
        await fillApplication(visitor, 'Wim Waiter', uniqueEmail('hasty'))
        await visitor.waitForTimeout(3000)
        const sending = await holdSending(visitor)
        await visitor.getByRole('button', { name: 'Send application' }).click()
        await expect(
          visitor.getByRole('button', { name: 'Sending…' }),
        ).toBeDisabled()
        return sending
      }
      const twoBack = () => visitor.evaluate(() => history.go(-2))
      const backTwice = async () => {
        await visitor.goBack()
        await expect(visitor).toHaveURL(address)
        await visitor.evaluate(() => history.back())
      }
      for (const [answer, back, presses] of [
        ['Stay', twoBack, 1],
        ['Leave', twoBack, 2],
        ['Leave', backTwice, 1],
      ] as const) {
        // Until the list is ready, the link loads a new page.
        await expect(async () => {
          await visitor.goto(list)
          const loads: string[] = []
          visitor.once('domcontentloaded', () => loads.push('new'))
          await visitor
            .getByRole('link', { name: /Waiter/ })
            .last()
            .click()
          await expect(visitor).toHaveURL(address)
          await expect(
            visitor.getByRole('button', { name: 'Send application' }),
          ).toBeEnabled()
          expect(loads).toEqual([])
        }).toPass()
        const sending = await sendEarly(
          () => visitor.reload({ waitUntil: 'commit' }),
          presses,
        )
        await back()
        await expect(question).toBeVisible()
        await question.getByRole('button', { name: answer }).click()
        await expect(question).toHaveCount(0)
        if (answer === 'Leave') await expect(visitor).toHaveURL(list)
        sending.release()
        if (answer === 'Stay') await expect(thanks(visitor)).toBeVisible()
        else {
          await visitor.waitForTimeout(500)
          await expect(visitor).toHaveURL(list)
        }
      }
      expect(asked).toEqual([])

      // The list is not part of the same load, so the browser asks.
      await visitor.goto(list)
      const sending = await sendEarly(() =>
        visitor.goto(address, { waitUntil: 'commit' }),
      )
      await twoBack()
      await expect.poll(() => asked).toEqual(['beforeunload'])
      sending.release()
      await expect(thanks(visitor)).toBeVisible()
    })
  })
}

test('a failure after Enter in a field, or after Stay, comes into view', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Enter High')
  const address = await publishJob(page, 'Doorman')
  const visitor = await newVisitor(browser, baseURL)
  const name = visitor.getByLabel('Full name')
  const button = visitor.getByRole('button', { name: 'Send application' })
  const failed = visitor.getByText('HirePug could not be reached.')
  const allJobs = visitor.getByRole('link', { name: 'All jobs' })
  for (const width of [1280, 375]) {
    // So low that the button is not in view from the first field.
    await visitor.setViewportSize({ width, height: 500 })
    await visitor.goto(address)
    await fillApplication(visitor, 'Dora Door', uniqueEmail('enter'))
    await name.scrollIntoViewIfNeeded()
    let sending = await holdSending(visitor)
    await name.press('Enter')
    await expect(name).toBeDisabled()
    await expect(
      visitor.getByRole('button', { name: 'Sending…' }),
    ).not.toBeInViewport()
    sending.fail()
    await expect(failed).toBeInViewport({ ratio: 1 })
    await expect(button).toBeInViewport({ ratio: 1 })
    await expect(name).toBeFocused()
    await expect(name).toHaveValue('Dora Door')

    sending = await holdSending(visitor)
    await button.click()
    await allJobs.click()
    await leaveQuestion(visitor).getByRole('button', { name: 'Stay' }).click()
    await expect(allJobs).toBeFocused()
    sending.fail()
    await expect(failed).toBeInViewport({ ratio: 1 })
    await expect(button).toBeFocused()
    // With its focus ring, which is 5 pixels around it.
    const { y, height } = (await button.boundingBox())!
    expect(y + height).toBeLessThanOrEqual(500 - 5)
  }
})

test('a double click on Leave does nothing on the list', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Leave Twice')
  const address = await publishJob(page, 'Leaver')
  const list = address.replace(/\/leaver$/, '')
  // Enough to be behind the whole dialog.
  await queryDatabase(
    'open',
    `insert into job (organization_id, title, slug, status, published_at,
       workplace_type, employment_type, salary_currency, salary_period)
     select id, 'Extra ' || n, 'extra-' || n, 'open', now(), 'remote',
       'full_time', 'USD', 'year'
     from organization, generate_series(1, 12) n where slug = $1`,
    ['leave-twice'],
  )
  const visitor = await newVisitor(browser, baseURL)
  const row = (at: { x: number; y: number }) =>
    visitor.evaluate(
      ({ x, y }) => !!document.elementFromPoint(x, y)?.closest('li a'),
      at,
    )
  for (const width of [1280, 375]) {
    await visitor.setViewportSize({ width, height: 800 })
    for (const pause of [20, 120, 250]) {
      await visitor.goto(list)
      await visitor.getByRole('link', { name: /Leaver/ }).click()
      await fillApplication(visitor, 'Lea Leaver', uniqueEmail('twice'))
      const sending = await holdSending(visitor)
      await visitor.getByRole('button', { name: 'Send application' }).click()
      await visitor.getByRole('link', { name: 'All jobs' }).click()
      const leave = leaveQuestion(visitor).getByRole('button', {
        name: 'Leave',
      })
      // Not while the dialog still grows.
      await leave.click({ trial: true })
      const box = (await leave.boundingBox())!
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      await visitor.mouse.click(at.x, at.y)
      await visitor.waitForTimeout(pause)
      await visitor.mouse.down({ clickCount: 2 })
      await visitor.mouse.up({ clickCount: 2 })
      await visitor.waitForTimeout(500)
      await expect(visitor).toHaveURL(list)
      await expect(visitor.locator('body')).toBeFocused()
      expect(await row(at)).toBe(true)
      await visitor.mouse.click(at.x, at.y)
      await expect(visitor).toHaveURL(/\/(leaver|extra-\d+)$/)
      sending.fail()
    }
  }
})

test('a jump in the history to another job opens that job anew', async ({
  page,
  browser,
  baseURL,
}, { repeatEachIndex }) => {
  test.slow()
  // Another company each time with --repeat-each.
  const company = `Straight Across ${repeatEachIndex}`
  await signUpWithCompany(page, 'Owner', company)
  const first = await publishJob(page, 'Acrobat', 'Swings high')
  const second = await publishJob(page, 'Baker')
  const list = first.replace(/\/acrobat$/, '')
  const slug = `straight-across-${repeatEachIndex}`
  const change = (set: string) =>
    queryDatabase(
      'open',
      `update job set ${set} where slug = 'acrobat' and organization_id =
         (select id from organization where slug = $1)`,
      [slug],
    )
  using site = await website(script(baseURL, `data-org="${slug}"`))
  const visitor = await newVisitor(browser, baseURL)
  const frame = widget(visitor)

  // The mouse passes over the first job, which starts to load it. That is done
  // before the second job is opened, or only after that one is shown.
  for (const [at, late] of [
    [visitor, false],
    [visitor, true],
    [frame, false],
    [frame, true],
  ] as const) {
    const name = at.getByLabel('Full name')
    /** From the first job over the list to the second, and types there. */
    const toSecond = async () => {
      await change(`title = 'Acrobat', status = 'open'`)
      await visitor.goto(at === visitor ? list : site.url)
      await at.getByRole('link', { name: /Acrobat/ }).click()
      await expect(at.getByRole('heading', { name: 'Acrobat' })).toBeVisible()
      await name.fill('Alma Across')
      const held = Promise.withResolvers<void>()
      const loaded = Promise.withResolvers<void>()
      await visitor.route(/_serverFn.*acrobat/, async (route) => {
        if (late) await held.promise
        const response = await route.fetch()
        await route.fulfill({ response })
        // The widget asks for its company at the same time.
        if ((await response.text()).includes('Swings high')) loaded.resolve()
      })
      const started = visitor.waitForRequest(/_serverFn.*acrobat/)
      await at.getByRole('link', { name: /All jobs|Back to all jobs/ }).click()
      await at.getByRole('link', { name: /Acrobat/ }).hover()
      await started
      if (!late) await loaded.promise
      await at.getByRole('link', { name: /Baker/ }).click()
      await expect(at.getByRole('heading', { name: 'Baker' })).toBeVisible()
      if (at === visitor) await expect(visitor).toHaveURL(second)
      held.resolve()
      await loaded.promise
      await name.fill('Bert Across')
      await agreeBox(at).check()
    }
    const jump = () => visitor.evaluate(() => history.go(-2))

    await toSecond()
    await change(`title = 'Trapeze artist'`)
    await jump()
    await expect(
      at.getByRole('heading', { name: 'Trapeze artist' }),
    ).toBeVisible()
    await expect(name).toHaveValue('')
    await expect(agreeBox(at)).not.toBeChecked()

    await toSecond()
    await change(`status = 'closed'`)
    // Gone after a reload.
    await visitor.evaluate(() => (document.body.dataset.same = 'yes'))
    await jump()
    await expect(
      at.getByText(
        at === visitor ? 'Page not found' : 'This job is no longer open',
      ),
    ).toBeVisible()
    await expect(name).toHaveCount(0)
    if (at === visitor) {
      await expect(visitor.locator('body')).toHaveAttribute('data-same', 'yes')
      await at.getByRole('link', { name: `See jobs at ${company}` }).click()
      await expect(visitor).toHaveURL(list)
      await expect(at.getByRole('link', { name: /Baker/ })).toBeVisible()
    }
  }
})

test('a job that was loaded ahead is never shown as it was then', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Long Lookers')
  const list = (await publishJob(page, 'Acrobat')).replace(/\/acrobat$/, '')
  const change = (set: string) =>
    queryDatabase(
      'open',
      `update job set ${set} where slug = 'acrobat' and organization_id =
         (select id from organization where slug = $1)`,
      ['long-lookers'],
    )
  using site = await website(script(baseURL, 'data-org="long-lookers"'))
  const visitor = await newVisitor(browser, baseURL)
  // Remembers the old text, also as the tab's title, and the form, however short they were there.
  await visitor.addInitScript(() =>
    new MutationObserver(() => {
      const body = document.querySelector('body')
      if (!body) return
      if (
        body.innerText.includes('Swings high') ||
        document.title.startsWith('Acrobat ·')
      )
        body.dataset.old = ''
      if (body.innerText.includes('Full name')) body.dataset.form = ''
    }).observe(document, {
      childList: true,
      subtree: true,
      characterData: true,
    }),
  )
  const asksForJob = /_serverFn.*acrobat/

  for (const at of [visitor, widget(visitor)]) {
    const body = at.locator('body')
    const link = at.getByRole('link', { name: /Acrobat/ })
    const name = at.getByLabel('Full name')
    const openList = async () => {
      await change(
        `title = 'Acrobat', description = 'Swings high', status = 'open'`,
      )
      await visitor.mouse.move(0, 0)
      await visitor.goto(at === visitor ? list : site.url)
      await expect.poll(() => isHydrated(link)).toBe(true)
    }
    /** Opens the list, and loads the job ahead as it is then. */
    const loadAhead = async (by: 'hover' | 'focus') => {
      await openList()
      const loaded = visitor.waitForResponse(
        async (response) =>
          asksForJob.test(response.url()) &&
          (await response.text()).includes('Swings high'),
      )
      await link[by]()
      await loaded
    }
    /** Holds the next answers about the job. */
    const hold = async () => {
      const held = Promise.withResolvers<void>()
      await visitor.route(asksForJob, async (route) => {
        await held.promise
        await route.continue()
      })
      return async () => {
        held.resolve()
        await expect(at.getByText('Loading…')).toHaveCount(0)
        await visitor.unroute(asksForJob)
      }
    }
    const expectNew = async () => {
      await expect(at.getByRole('heading', { name: 'Juggler' })).toBeVisible()
      await expect(at.getByText('Swings low')).toBeVisible()
      await expect(body).not.toHaveAttribute('data-old')
    }
    const toNew = `title = 'Juggler', description = 'Swings low'`

    for (const by of ['hover', 'focus'] as const) {
      await loadAhead(by)
      await change(toNew)
      const release = await hold()
      const asked = visitor.waitForRequest(asksForJob)
      if (by === 'hover') await link.click()
      else await visitor.keyboard.press('Enter')
      await asked
      // The list stays for a second before this.
      await expect(at.getByText('Loading…')).toBeVisible()
      await expect(body).not.toHaveAttribute('data-old')
      await release()
      await expectNew()
    }

    // Right after pointing.
    await openList()
    await change(toNew)
    await link.click()
    await expectNew()
    if (at === visitor) {
      // At the form, nothing is loaded again and nothing is cleared.
      await name.fill('Alma Ahead')
      let asks = 0
      visitor.on('request', (request) => {
        if (asksForJob.test(request.url())) asks++
      })
      await at.getByRole('link', { name: 'Apply for this job' }).click()
      await expect(visitor).toHaveURL(/#apply$/)
      await visitor.waitForLoadState('networkidle')
      await expect(name).toHaveValue('Alma Ahead')
      expect(asks).toBe(0)
      visitor.removeAllListeners('request')
    }

    await loadAhead('hover')
    await change(`status = 'closed'`)
    await link.click()
    await expect(
      at.getByText(
        at === visitor ? 'Page not found' : 'This job is no longer open',
      ),
    ).toBeVisible()
    await expect(body).not.toHaveAttribute('data-old')
    await expect(body).not.toHaveAttribute('data-form')

    await loadAhead('hover')
    await change(toNew)
    await visitor.context().setOffline(true)
    await link.click()
    await expect(
      at.getByRole('heading', { name: 'This page could not be loaded' }),
    ).toBeVisible()
    await expect(body).not.toHaveAttribute('data-old')
    await visitor.context().setOffline(false)
    await at.getByRole('link', { name: 'Try again' }).click()
    await expectNew()
  }
})

test('Back from another website shows the jobs as they are now, and what was typed', async ({
  page,
  browser,
  baseURL,
}, info) => {
  await signUpWithCompany(page, 'Owner', 'Stale Bread')
  const address = await publishJob(page, 'Ropemaker')
  const rename = (from: string, to: string) =>
    queryDatabase('open', 'update job set title = $2 where title = $1', [
      from,
      to,
    ])
  using site = await website('Another website')
  const visitor = await newVisitor(browser, baseURL)
  const heading = (name: string) =>
    visitor.getByRole('heading', { name, exact: true })
  await visitor.goto('/jobs/stale-bread', { waitUntil: 'networkidle' })
  await expect(visitor.getByRole('link', { name: /Ropemaker/ })).toBeVisible()
  await visitor.goto(site.url)
  await rename('Ropemaker', 'Ropewalker')
  await visitor.goBack()
  await expect(visitor.getByRole('link', { name: /Ropewalker/ })).toBeVisible()

  await visitor.goto(address, { waitUntil: 'networkidle' })
  await expect(heading('Ropewalker')).toBeVisible()
  await fillApplication(visitor, 'Rosa Rope', uniqueEmail('rope'))
  // Browsers bring back only a file that is on the disk.
  const resume = info.outputPath('cv.pdf')
  await writeFile(resume, pdf.buffer)
  await visitor.getByLabel(/Resume/).setInputFiles(resume)
  await visitor.goto(site.url)
  await rename('Ropewalker', 'Ropemaker')
  await visitor.goBack()
  await expect(heading('Ropemaker')).toBeVisible()
  await expect(visitor.getByLabel('Full name')).toHaveValue('Rosa Rope')
  await expect(visitor.getByLabel(/Resume/)).toHaveValue(/cv\.pdf$/)
  await expect(agreeBox(visitor)).toBeChecked()
  await visitor.waitForLoadState('networkidle')
  await send(visitor)
  await expect(thanks(visitor)).toBeVisible()

  await visitor.goto(address, { waitUntil: 'networkidle' })
  await expect(visitor.getByLabel('Full name')).toBeVisible()
  await visitor.goto(site.url)
  await closeJob(page)
  await expect(page.getByText('Job closed')).toBeVisible()
  await visitor.goBack()
  await expect(heading('Page not found')).toBeVisible()
  await expect(visitor.getByLabel('Full name')).toHaveCount(0)
})

test('search engines get the full page without JavaScript', async ({
  page,
  request,
}) => {
  await signUpWithCompany(page, 'Owner', 'Search Me')
  const address = await publishJob(
    page,
    'Writer </script><b>',
    'Words & sentences',
  )
  const html = await (await request.get(address)).text()
  expect(html).toContain('Words &amp; sentences')
  expect(html).toContain(`<link rel="canonical" href="${address}"`)
  expect(html).toMatch(/<meta name="description" content="Words &amp; sent/)
  expect(html).toContain('property="og:title"')
  expect(html).not.toContain('content="noindex"')
  const data = html.match(
    /<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/s,
  )![1]!
  expect(JSON.parse(data)).toMatchObject({
    '@type': 'JobPosting',
    title: 'Writer </script><b>',
    description: '<p>Words &amp; sentences</p>',
    hiringOrganization: { name: 'Search Me' },
    employmentType: 'FULL_TIME',
  })

  const sitemap = await request.get('/jobs/search-me/sitemap.xml')
  expect(sitemap.headers()['content-type']).toContain('application/xml')
  expect(await sitemap.text()).toContain(`<loc>${address}</loc>`)
  expect((await request.get('/jobs/nobody/sitemap.xml')).status()).toBe(404)
  expect((await request.get('/jobs/nobody')).status()).toBe(404)
})

test('visitors get no link into the app when a page is not found', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Dead Ends')
  const closed = await publishJob(page, 'Gone Fishing')
  await closeJob(page)
  await expect(page.getByText('Job closed')).toBeVisible()
  await publishJob(page, 'Still Here')
  await createDraft(page, 'Top Secret', 'Not yet')
  const draft = `/jobs/dead-ends/${new URL(page.url()).pathname.split('/')[3]}`
  await createDraft(page, 'Long Past', 'Old')
  await createDraft(page, 'Quiet Exit', 'Hidden')
  const change = (set: string, title: string) =>
    queryDatabase('open', `update job set ${set} where title = $1`, [title])
  await change(`status = 'archived', slug = 'long-past'`, 'Long Past')
  await change(
    `status = 'closed', visibility = 'unlisted', slug = 'quiet-exit'`,
    'Quiet Exit',
  )

  const visitor = await newVisitor(browser, baseURL)
  const links = visitor.getByRole('main').getByRole('link')
  const open = async (path: string) => {
    // Finds out who is signed in, after the page is there.
    const viewer = visitor.waitForResponse(/\/_serverFn\//)
    expect((await visitor.goto(path))?.status(), path).toBe(404)
    await (await viewer).finished()
    await expect(
      visitor.getByRole('heading', { name: 'Page not found' }),
    ).toBeVisible()
    await expect(visitor).toHaveTitle('HirePug')
  }
  for (const path of [
    '/jobs/nobody',
    '/jobs/nobody/some-job',
    '/jobs/nobody/a/b',
    '/nothing',
  ]) {
    await open(path)
    await expect(links).toHaveCount(0)
  }

  /** What the server sends, without what differs between any two requests. */
  const source = async (path: string) => {
    const html = await (await visitor.request.get(path)).text()
    return html
      .replaceAll(path.split('/').pop()!, 'ADDRESS')
      .replace(/[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}/g, 'NONCE')
      .replace(/\d{13}/g, 'TIME')
  }
  const never = await source('/jobs/dead-ends/never-was-a-job')
  expect(never).toMatch(/<a [^>]*href="\/jobs\/dead-ends"/)
  for (const path of [
    '/jobs/dead-ends/never-was-a-job',
    draft,
    '/jobs/dead-ends/long-past',
    '/jobs/dead-ends/quiet-exit',
    closed,
  ]) {
    await open(path)
    await expect(links).toHaveCount(1)
    await expect(links).toHaveAccessibleName('See jobs at Dead Ends')
    // Nothing tells whether there is such a job.
    expect(await source(path), path).toBe(never)
  }
  // Also with more parts, and before any script has run.
  const wrong = await visitor.request.get('/jobs/dead-ends/some/page')
  expect(await wrong.text()).toMatch(
    /<a [^>]*href="\/jobs\/dead-ends"[^>]*>See jobs at /,
  )
  await visitor.goto('/embed/dead-ends/a/b')
  await expect(
    visitor.getByRole('heading', { name: 'Page not found' }),
  ).toBeVisible()
  await expect(links).toHaveCount(0)
  await open('/jobs/dead-ends/still-here/a/b')
  await expect(links).toHaveCount(1)
  await links.click()
  await expect(visitor).toHaveURL('/jobs/dead-ends')
  await expect(visitor.getByRole('link', { name: /Still Here/ })).toBeVisible()
  await expect(visitor.getByText('Gone Fishing')).toHaveCount(0)

  // Its hiring team still gets the preview.
  await page.goto(closed)
  await expect(page.getByText(/This job is closed/)).toBeVisible()

  const long = 'Donaudampfschifffahrtsgesellschaftskapitaensmuetze'
  await queryDatabase(
    'open',
    'update organization set name = $1 where slug = $2',
    [long, 'dead-ends'],
  )
  await visitor.setViewportSize({ width: 375, height: 667 })
  await open(closed)
  await expect(links).toHaveText(`See jobs at ${long}`)
  const sizes = await links.evaluate((link) => {
    const card = link.parentElement!
    const { paddingLeft, paddingRight } = getComputedStyle(card)
    return {
      link: link.getBoundingClientRect().width,
      room:
        card.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight),
      cutOff:
        link.scrollWidth > link.clientWidth ||
        link.scrollHeight > link.clientHeight,
      page: document.documentElement.scrollWidth,
    }
  })
  expect(sizes.link).toBeLessThanOrEqual(sizes.room)
  expect(sizes.cutOff).toBe(false)
  expect(sizes.page).toBe(375)
})

test('a member who may not see a closed job gets both ways on', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Owner', 'Two Ways On')
  const member = await addTeammate(page, browser, 'Mia Mate')
  const closed = await publishJob(page, 'Gatekeeper')
  await closeJob(page)
  await expect(page.getByText('Job closed')).toBeVisible()

  const jobs = member.getByRole('link', { name: 'See jobs at Two Ways On' })
  const app = member.getByRole('link', { name: 'Go to Jobs' })
  for (const width of [1280, 375]) {
    await member.setViewportSize({ width, height: 667 })
    // Who is signed in is known only later.
    const { promise, resolve } = Promise.withResolvers<void>()
    await member.route(/\/_serverFn\//, async (route) => {
      await promise
      await route.continue()
    })
    const asked = member.waitForRequest(/\/_serverFn\//)
    expect((await member.goto(closed))?.status()).toBe(404)
    await asked
    await expect(app).toHaveCount(0)
    const before = await jobs.boundingBox()
    resolve()
    await expect(app).toBeVisible()
    expect(await jobs.boundingBox()).toEqual(before)
    await member.unrouteAll({ behavior: 'wait' })
  }
  await jobs.click()
  await expect(member).toHaveURL('/jobs/two-ways-on')
  await member.goBack()
  await app.click()
  await expect(member).toHaveURL(/\/dashboard\/jobs(\?|$)/)
})

test('the social links of a company are at the bottom of its pages', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Linked Up')
  const job = await publishJob(page, 'Networker')
  await page.goto('/settings/careers')
  const field = (name: string) => page.getByLabel(name, { exact: true })
  const save = page.getByRole('button', { name: 'Save changes' })
  const saved = page.getByText('Saved. Your careers page is up to date.')

  for (const wrong of ['javascript:alert(1)', '@acme']) {
    await field('X').fill(wrong)
    await field('X').blur()
    await expect(field('X')).toHaveAccessibleDescription(
      'Enter a web address, such as x.com/acme.',
    )
    await expect(save).toBeDisabled()
  }
  await page.getByRole('button', { name: 'Discard' }).click()
  await field('Facebook').fill(`facebook.com/${'a'.repeat(200)}`)
  await field('Facebook').blur()
  await expect(page.getByText('Use at most 200 characters.')).toBeVisible()
  await expect(save).toBeDisabled()

  for (const [name, address] of [
    ['Facebook', 'facebook.com/acme'],
    ['Instagram', 'https://instagram.com/acme'],
    ['X', 'x.com/acme'],
    ['LinkedIn', 'linkedin.com/company/acme'],
  ] as const)
    await field(name).fill(address)
  await save.click()
  await expect(saved).toBeVisible()
  await expect(field('LinkedIn')).toHaveValue(
    'https://linkedin.com/company/acme',
  )

  const visitor = await newVisitor(browser, baseURL)
  const links = visitor
    .getByRole('list', { name: 'Social links' })
    .getByRole('link')
  for (const path of ['/jobs/linked-up', job, `${job}?applied=true`]) {
    await visitor.goto(path)
    await expect(links).toHaveText(['LinkedIn', 'X', 'Instagram', 'Facebook'])
    for (const [index, address] of [
      'https://linkedin.com/company/acme',
      'https://x.com/acme',
      'https://instagram.com/acme',
      'https://facebook.com/acme',
    ].entries()) {
      await expect(links.nth(index)).toHaveAttribute('href', address)
      await expect(links.nth(index)).toHaveAttribute('target', '_blank')
    }
  }

  // Only what is typed here is saved, over what was saved elsewhere.
  await page.getByLabel('Intro text').fill('We link things.')
  await queryDatabase(
    'open',
    `update organization set linkedin_url = null, x_url = 'https://x.com/new'
     where slug = 'linked-up'`,
    [],
  )
  await field('Instagram').fill('')
  await field('Facebook').fill('')
  await save.click()
  await expect(saved).toBeVisible()
  await expect(field('LinkedIn')).toHaveValue('')
  await expect(field('X')).toHaveValue('https://x.com/new')
  await visitor.goto('/jobs/linked-up')
  await expect(visitor.getByText('We link things.')).toBeVisible()
  await expect(links).toHaveText(['X'])
  await expect(links).toHaveAttribute('href', 'https://x.com/new')

  await field('X').fill('')
  await save.click()
  await expect(saved).toBeVisible()
  await visitor.reload()
  await expect(visitor.getByText('We link things.')).toBeVisible()
  await expect(links).toHaveCount(0)
})

/** Opens the settings of the careers page, and waits until they are ready. */
async function openSettings(page: Page) {
  await page.goto('/settings/careers')
  await settingsReady(page)
}

/** The buttons in a tray stay disabled until then. */
const settingsReady = (page: Page) =>
  expect(
    page.getByRole('group', { name: 'Theme' }).getByRole('button').first(),
  ).toBeEnabled()

const addresses = [
  ['Privacy policy', 'example.com/privacy'],
  ['LinkedIn', 'linkedin.com/company/acme'],
  ['X', 'x.com/acme'],
  ['Instagram', 'instagram.com/acme'],
  ['Facebook', 'facebook.com/acme'],
] as const
const policyHint = 'Linked where candidates agree to the use of their details.'
const unsavedNote = (page: Page) =>
  page.getByRole('status').getByText(/^You have unsaved changes\./)

for (const width of [1280, 375]) {
  test(`a wrong web address shows once its field is left, and nothing moves: ${width}px`, async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', `Wrong Addresses ${width}`)
    await page.setViewportSize({ width, height: 800 })
    await openSettings(page)
    const field = (name: string) => page.getByLabel(name, { exact: true })
    const save = page.getByRole('button', { name: 'Save changes' })
    const note = unsavedNote(page)
    const top = (item: Locator) =>
      item.evaluate((element) => element.getBoundingClientRect().y + scrollY)
    const places = () =>
      Promise.all([...addresses.map(([name]) => top(field(name))), top(save)])
    const below = page.getByRole('heading', { name: 'Page sections' })
    const start = await places()

    for (const [name, address] of addresses) {
      const hint = name === 'Privacy policy' ? policyHint : ''
      const problem = `Enter a web address, such as ${address}.`
      await field(name).fill('l')
      await expect(note).toHaveText('You have unsaved changes.')
      await expect(save).toBeDisabled()
      await expect(field(name)).toHaveAccessibleDescription(hint)
      await expect(field(name)).not.toHaveAttribute('aria-invalid')
      const under = await top(below)

      await field(name).blur()
      await expect(field(name)).toHaveAccessibleDescription(problem)
      await expect(field(name)).toHaveAttribute('aria-invalid', 'true')
      await expect(note).toHaveText(
        `You have unsaved changes. To save, correct “${name}”.`,
      )
      expect(await places(), name).toEqual(start)
      expect(await top(below), name).toBe(under)

      await field(name).fill('li')
      await expect(field(name)).toHaveAccessibleDescription(problem)
      await field(name).fill(address)
      await expect(field(name)).toHaveAccessibleDescription(hint)
      await expect(field(name)).toBeFocused()
      expect(await places(), name).toEqual(start)
      // Wrong again, but still in the field.
      await field(name).fill('l')
      await expect(save).toBeDisabled()
      await expect(field(name)).toHaveAccessibleDescription(hint)
      await field(name).fill('')
      await field(name).blur()
      await expect(note).toHaveCount(0)
    }

    const code = field('Brand colour')
    for (const name of ['X', 'LinkedIn', 'Privacy policy']) {
      await field(name).fill('l')
      await field(name).blur()
    }
    await expect(note).toHaveText(
      'You have unsaved changes. To save, correct “Privacy policy”, “LinkedIn” and “X”.',
    )
    await field('Privacy policy').fill('')
    await field('LinkedIn').fill('linkedin.com/company/acme')
    await code.fill('#12')
    await expect(note).toHaveText(
      'You have unsaved changes. To save, correct “Brand colour” and “X”.',
    )
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(width)
    await code.fill('#123456')
    await expect(note).toHaveText(
      'You have unsaved changes. To save, correct “X”.',
    )
    await expect(save).toBeDisabled()
    await field('X').fill('x.com/acme')
    await expect(note).toHaveText('You have unsaved changes.')
    await expect(save).toBeEnabled()

    await field('X').fill('l')
    await field('X').blur()
    await expect(field('X')).toHaveAttribute('aria-invalid', 'true')
    await page.getByRole('button', { name: 'Discard' }).click()
    await expect(note).toHaveCount(0)
    await expect(field('X')).toHaveAccessibleDescription('')
    await field('X').fill('l')
    await expect(save).toBeDisabled()
    await expect(field('X')).toHaveAccessibleDescription('')
  })
}

test('a wrong web address typed early shows, unless the cursor is still there', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Early Mistakes')
  const release = await holdScripts(page)
  await page.goto('/settings/careers', { waitUntil: 'commit' })
  const linkedin = page.getByLabel('LinkedIn', { exact: true })
  const x = page.getByLabel('X', { exact: true })
  await linkedin.fill('l')
  await x.fill('l')
  await release()
  await settingsReady(page)
  await expect(linkedin).toHaveAccessibleDescription(/^Enter a web address/)
  await expect(x).toBeFocused()
  await expect(x).toHaveAccessibleDescription('')
  await expect(unsavedNote(page)).toHaveText(
    'You have unsaved changes. To save, correct “LinkedIn”.',
  )
  await x.blur()
  await expect(x).toHaveAccessibleDescription(/^Enter a web address/)
})

test('the brand colour is blue, and not stored, until someone chooses one', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Owner', 'Two Painters')
  const job = await publishJob(page, 'Painter')
  const visitor = await newVisitor(browser)
  const expectButton = async (url: string, colour: string) => {
    await visitor.goto(url)
    await expect(
      visitor.getByRole('button', { name: 'Send application' }),
    ).toHaveCSS('background-color', colour)
  }
  const darkWidget = `${job.replace('/jobs/', '/embed/')}?theme=dark`
  const colour = async () =>
    (
      await queryDatabase<{ brand_color: string | null }>(
        'open',
        `select brand_color from organization where name = 'Two Painters'`,
        [],
      )
    )[0]!.brand_color
  const code = page.getByLabel('Brand colour', { exact: true })
  const saveIntro = async (text: string) => {
    await page.getByLabel('Intro text').fill(text)
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(
      page.getByText('Saved. Your careers page is up to date.'),
    ).toBeVisible()
  }
  const blue = 'rgb(29, 91, 208)'
  const cream = 'rgb(254, 210, 148)'
  await expectButton(job, blue)
  await expectButton(darkWidget, cream)

  await openSettings(page)
  const expectBlue = async () => {
    await expect(code).toHaveValue('#1D5BD0')
    for (const name of ['Pick a brand colour', 'Pick an accent colour'])
      await expect(page.getByLabel(name)).toHaveValue('#1d5bd0')
    const apply = page
      .getByRole('img', { name: 'Preview of your careers page' })
      .getByText('Apply', { exact: true })
    await expect(apply).toHaveCSS('background-color', blue)
    await expect(apply).toHaveCSS('color', 'rgb(255, 255, 255)')
  }
  await expectBlue()
  await saveIntro('We paint.')
  await expectBlue()
  expect(await colour()).toBeNull()
  await expectButton(job, blue)
  await expectButton(darkWidget, cream)

  await code.fill('#2C715F')
  await saveIntro('We paint walls.')
  expect(await colour()).toBe('#2c715f')
  await expectButton(job, 'rgb(44, 113, 95)')

  // A save leaves alone what someone else chose.
  const choose = (value: string) =>
    queryDatabase(
      'open',
      `update organization set brand_color = nullif($1, '') where name = 'Two Painters'`,
      [value],
    )
  await choose('')
  await openSettings(page)
  await choose('#14213d')
  await saveIntro('We paint doors.')
  await expect(code).toHaveValue('#14213D')
  expect(await colour()).toBe('#14213d')
})

test('spaces around the intro keep no old text', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Spaced Intros')
  const store = (text: string) =>
    queryDatabase(
      'open',
      `update organization set careers_intro = $1 where name = 'Spaced Intros'`,
      [text],
    )
  const intro = page.getByLabel('Intro text')
  const save = page.getByRole('button', { name: 'Save changes' })
  const saved = page.getByText('Saved. Your careers page is up to date.')
  /** The page's own link makes it read its data again. */
  const readAgain = () =>
    page
      .getByRole('link', { name: 'Careers page', exact: true })
      .first()
      .click()
  await store('Hello')
  await openSettings(page)

  // Typed and left.
  await intro.fill('Hello \n')
  await expect(save).toBeDisabled()
  await expect(intro).toHaveValue('Hello \n')
  await intro.blur()
  await expect(intro).toHaveValue('Hello')
  await expect(unsavedNote(page)).toHaveCount(0)
  await store('Newer')
  await readAgain()
  await expect(intro).toHaveValue('Newer')

  // Beside a real change they stay, also once another field is left.
  await intro.fill(' Newer text ')
  await intro.blur()
  await page.getByLabel('X', { exact: true }).focus()
  await page.getByLabel('X', { exact: true }).blur()
  await expect(intro).toHaveValue(' Newer text ')
  await expect(unsavedNote(page)).toBeVisible()
  await page.getByRole('button', { name: 'Discard' }).click()

  // Typed before the page was ready, and left before or after that.
  for (const early of [true, false]) {
    await store('Hello')
    const release = await holdScripts(page)
    await page.goto('/settings/careers', { waitUntil: 'commit' })
    await intro.fill('Hello ')
    if (early) await intro.blur()
    await release()
    await settingsReady(page)
    if (!early) {
      await expect(intro).toHaveValue('Hello ')
      await intro.blur()
    }
    await expect(intro).toHaveValue('Hello')
    await store('Newer')
    await readAgain()
    await expect(intro).toHaveValue('Newer')
  }

  // Typed and left while it is being saved, which works or fails.
  const sending = await holdSending(page)
  await intro.fill('One')
  await save.click()
  await intro.fill('One ')
  await intro.blur()
  sending.release()
  await expect(saved).toBeVisible()
  await expect(intro).toHaveValue('One')
  await page.unrouteAll()
  const failing = await holdSending(page)
  await intro.fill('Two')
  await save.click()
  await intro.fill('One ')
  await intro.blur()
  failing.fail()
  await expect(page.getByText(/^HirePug could not be reached/)).toBeVisible()
  await expect(intro).toHaveValue('One')
  await expect(save).toBeDisabled()
  await page.unrouteAll()

  // Typed while the page reloads after a save, and left or not.
  for (const leave of [true, false]) {
    await intro.fill('Three')
    const release = await holdReload(page)
    const stored = page.waitForResponse((response) =>
      Boolean(response.request().postData()?.includes('Three')),
    )
    await save.click()
    await stored
    await store('Four')
    await intro.fill('Three ')
    if (leave) await intro.blur()
    release()
    await expect(saved).toBeVisible()
    await expect(intro).toHaveValue('Four')
    await expect(unsavedNote(page)).toHaveCount(0)
    await page.unrouteAll()
  }

  // Nobody else saved: the cursor is still there, perhaps before the next word.
  const slow = await holdSending(page)
  await intro.fill('We bake')
  await save.click()
  await intro.press('End')
  await intro.pressSequentially(' ')
  slow.release()
  await expect(saved).toBeVisible()
  await expect(intro).toHaveValue('We bake ')
  await intro.pressSequentially('bread')
  await expect(intro).toHaveValue('We bake bread')
  await expect(unsavedNote(page)).toBeVisible()
  await intro.fill('We bake ')
  await intro.blur()
  await expect(intro).toHaveValue('We bake')
  await expect(unsavedNote(page)).toHaveCount(0)
})

test('a new paragraph in the intro outlives a look at another tab, a newer intro replaces it', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Paused Paragraphs')
  const store = (text: string) =>
    queryDatabase(
      'open',
      `update organization set careers_intro = $1 where name = 'Paused Paragraphs'`,
      [text],
    )
  const intro = page.getByLabel('Intro text')
  const save = page.getByRole('button', { name: 'Save changes' })
  /** What a browser does when someone goes to another tab: the field is still
   * the active element. Playwright's tabs never lose the focus. */
  const switchAway = () =>
    intro.evaluate((field) => {
      field.dispatchEvent(new FocusEvent('blur'))
      field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    })
  /** Comes back to the tab, until the page has read `text`. What it read less
   * than a second ago, it does not read again. */
  const comeBackTo = (text: string) =>
    expect(() =>
      Promise.all([
        page.waitForResponse(
          async (response) =>
            (await response.text().catch(() => '')).includes(text),
          { timeout: 1000 },
        ),
        comeBack(page),
      ]),
    ).toPass()
  const typeAtEnd = async (text: string) => {
    await intro.evaluate((field: HTMLTextAreaElement) => {
      field.focus()
      field.setSelectionRange(field.value.length, field.value.length)
    })
    await intro.pressSequentially(text)
  }
  const expectUnchanged = async (text: string) => {
    await expect(intro).toHaveValue(text)
    await expect(unsavedNote(page)).toHaveCount(0)
    await expect(save).toBeDisabled()
  }
  await store('Hello')
  await openSettings(page)

  await typeAtEnd('\n\n')
  await switchAway()
  await comeBackTo('Hello')
  await expectUnchanged('Hello\n\n')
  await intro.pressSequentially('We')
  await expect(intro).toHaveValue('Hello\n\nWe')
  await expect(unsavedNote(page)).toBeVisible()
  await intro.press('Backspace')
  await intro.press('Backspace')
  await expectUnchanged('Hello\n\n')
  await intro.press('Tab')
  await expectUnchanged('Hello')

  // Someone else saves a newer one while the cursor is still there.
  for (const [added, away] of [
    [' ', false],
    ['\n\n', true],
  ] as const) {
    await store('Hello')
    await comeBackTo('Hello')
    await expectUnchanged('Hello')
    await typeAtEnd(added)
    await expectUnchanged(`Hello${added}`)
    if (away) await switchAway()
    await store('Newer')
    await comeBackTo('Newer')
    await expectUnchanged('Newer')
    await expect(intro).toBeFocused()
  }

  // A real change stays, also one back to the old text during a save.
  await intro.fill('Hello world')
  await store('Newest')
  await comeBackTo('Newest')
  await expect(intro).toHaveValue('Hello world')
  await expect(unsavedNote(page)).toBeVisible()
  const sending = await holdSending(page)
  await save.click()
  await intro.fill('Newest ')
  sending.release()
  await expect(save).toBeEnabled()
  await expect(intro).toHaveValue('Newest ')
  await expect(unsavedNote(page)).toBeVisible()
})

test('Enter in a wrong web address shows what is wrong', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Entered Addresses')
  await openSettings(page)
  const posts: string[] = []
  page.on('request', (request) => {
    if (request.postData()?.includes('acme')) posts.push(request.url())
  })
  for (const [name, address] of addresses) {
    const field = page.getByLabel(name, { exact: true })
    const hint = name === 'Privacy policy' ? policyHint : ''
    await field.press('Enter')
    await expect(field).toHaveAccessibleDescription(hint)
    await field.fill('l')
    await field.press('Enter')
    await expect(field).toHaveAccessibleDescription(
      `Enter a web address, such as ${address}.`,
    )
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    await expect(field).toBeFocused()
    await expect(unsavedNote(page)).toHaveText(
      `You have unsaved changes. To save, correct “${name}”.`,
    )
    await field.fill('li')
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    await field.fill(address)
    await expect(field).toHaveAccessibleDescription(hint)
    await expect(unsavedNote(page)).toHaveText('You have unsaved changes.')
    await field.press('Enter')
    await expect(field).toHaveAccessibleDescription(hint)
    await expect(field).toHaveValue(address)
    await expect(field).toBeFocused()
    await page.getByRole('button', { name: 'Discard' }).click()
  }
  expect(posts).toEqual([])
})

test('a refused copy says so once, beside its own button', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'No Clipboard')
  await openSettings(page)
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error('no'))
  })
  await page.getByRole('button', { name: 'Show developer options' }).click()
  const refused = page.getByText(
    "Your browser didn't allow copying. Select the text and copy it yourself.",
  )
  const hint = page.getByText('Paste it into your website, where the jobs')
  for (const [title, name] of [
    ['Your careers page', 'Copy link'],
    ['Embed on your website', 'Copy code'],
    ['Job boards', 'Copy link'],
    ['For developers', 'Copy link'],
  ] as const) {
    const section = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: title, exact: true }) })
    await section.getByRole('button', { name }).click()
    await expect(section.getByText(/^Your browser didn't allow/)).toBeVisible()
    await expect(refused).toHaveCount(1)
    await expect(hint).toHaveCount(name === 'Copy code' ? 0 : 1)
  }
})

test('what is typed while the careers settings are saved stays', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Slow Savers')
  await page.goto('/settings/careers')
  const linkedin = page.getByLabel('LinkedIn', { exact: true })
  const x = page.getByLabel('X', { exact: true })
  await linkedin.fill('linkedin.com/company/acme')
  const sending = await holdSending(page)
  await page.getByRole('button', { name: 'Save changes' }).click()
  await x.fill('x.com/acme')
  sending.release()
  await expect(linkedin).toHaveValue('https://linkedin.com/company/acme')
  await expect(page.getByText('You have unsaved changes.')).toBeVisible()
  await expect(x).toHaveValue('x.com/acme')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(
    page.getByText('Saved. Your careers page is up to date.'),
  ).toBeVisible()
  await page.reload()
  await expect(x).toHaveValue('https://x.com/acme')

  // More of the text that is being saved, and a field put back to what it was.
  const intro = page.getByLabel('Intro text')
  const policy = page.getByLabel('Privacy policy')
  const code = page.getByLabel('Brand colour', { exact: true })
  const again = await holdSending(page)
  await intro.fill('We bake.')
  await policy.fill('example.com/privacy')
  await x.fill('x.com/other')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await intro.fill('We bake bread.')
  await code.fill('#2C715F')
  await x.fill('x.com/acme')
  await x.blur()
  again.release()
  await expect(policy).toHaveValue('https://example.com/privacy')
  await expect(page.getByText('You have unsaved changes.')).toBeVisible()
  await expect(page.getByText(/^Saved\./)).toHaveCount(0)
  await expect(intro).toHaveValue('We bake bread.')
  await expect(code).toHaveValue('#2C715F')
  await expect(x).toHaveValue(/x\.com\/acme$/)
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(
    page.getByText('Saved. Your careers page is up to date.'),
  ).toBeVisible()
  await page.reload()
  await expect(intro).toHaveValue('We bake bread.')
  await expect(code).toHaveValue('#2C715F')
  await expect(x).toHaveValue('https://x.com/acme')
  await expect(policy).toHaveValue('https://example.com/privacy')
})

test('jobs are filtered by department', async ({ page, browser, baseURL }) => {
  await signUpWithCompany(page, 'Owner', 'Two Teams')
  for (const [title, department] of [
    ['Seller', 'Field  Sales'],
    ['Builder', '2024'],
  ] as const) {
    await createDraft(page, title, 'Text')
    await chooseDepartment(page, department)
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('button', { name: 'Publish' })).toBeEnabled()
    await publishDraft(page)
  }
  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto('/jobs/two-teams')
  const seller = visitor.getByRole('link', { name: /Seller/ })
  const builder = visitor.getByRole('link', { name: /Builder/ })
  await visitor.getByLabel('Department').selectOption('2024')
  await expect(seller).toHaveCount(0)
  await expect(builder).toBeVisible()
  await visitor.reload()
  await expect(builder).toBeVisible()
  await expect(seller).toHaveCount(0)
  await visitor.getByLabel('Department').selectOption('Field  Sales')
  await expect(seller).toBeVisible()
  await expect(builder).toHaveCount(0)
})

test.describe('with careers pages on their own hostname', () => {
  const baseURL = 'http://localhost:3104'
  const careers = 'http://jobs.localhost:3104'
  test.use({ baseURL })

  test('that host serves careers pages and nothing else', async ({
    page,
    browser,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Two Hosts')
    await page.goto('/settings/organization')
    await page
      .getByLabel('Logo file')
      .setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: png })
    await expect(page.getByRole('img', { name: 'Your logo' })).toBeVisible()
    await page.goto('/settings/careers')
    await expect(
      page.getByText(`${new URL(careers).host}/two-hosts`),
    ).toBeVisible()
    await createDraft(page, 'Juggler', 'Two balls')
    await page.goto(
      (await page.getByRole('link', { name: 'Preview' }).getAttribute('href'))!,
    )
    await expect(page.getByText(/This job is a draft/)).toBeVisible()
    const address = `${careers}/two-hosts/host`
    await createDraft(page, 'Host', 'Join us')
    await page.getByRole('button', { name: 'Publish' }).click()
    await expect(
      shareDialog(page).getByText(address, { exact: true }),
    ).toBeVisible()

    // No link to the app, which is not there, also for someone signed in.
    expect((await page.goto(`${careers}/nobody`))?.status()).toBe(404)
    await page.waitForLoadState('networkidle')
    await expect(
      page.getByRole('heading', { name: 'Page not found' }),
    ).toBeVisible()
    await expect(page.getByRole('link')).toHaveCount(0)
    for (const path of ['gone', 'host/a/b']) {
      expect((await page.goto(`${careers}/two-hosts/${path}`))?.status()).toBe(
        404,
      )
      await page.waitForLoadState('networkidle')
      const link = page.getByRole('link')
      await expect(link).toHaveCount(1)
      await expect(link).toHaveAccessibleName('See jobs at Two Hosts')
      await link.click()
      await expect(page).toHaveURL(`${careers}/two-hosts`)
    }
    await expect(page.getByRole('link', { name: /Host/ }).last()).toBeVisible()

    const visitor = await newVisitor(browser, baseURL)
    const status = async (url: string) => {
      const response = await visitor.goto(url)
      // Public, whatever the path is called.
      if (url.startsWith(careers))
        expect(response?.headers()['cache-control'], url).toBeUndefined()
      return response?.status()
    }
    expect(await status(`${careers}/two-hosts`)).toBe(200)
    await expect(visitor.getByText('Powered by HirePug')).toHaveCount(0)
    await expect
      .poll(() =>
        visitor
          .getByRole('banner')
          .locator('img')
          .evaluate((img: HTMLImageElement) => img.naturalWidth),
      )
      .toBe(1)
    await expect(visitor.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      `${careers}/two-hosts`,
    )

    // Moving between pages, reloading and applying keep the short addresses.
    await visitor.getByRole('link', { name: /Host/ }).last().click()
    await expect(visitor).toHaveURL(address)
    await visitor.reload()
    await expect(visitor.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      address,
    )
    const email = uniqueEmail('juggler')
    await fillApplication(visitor, 'Juggler', email)
    await send(visitor)
    await expect(thanks(visitor)).toBeVisible()
    await expect(visitor).toHaveURL(`${address}?applied=true`)
    expect(await emailedLink('careers', email, 'We got your application')).toBe(
      address,
    )
    await visitor.getByRole('link', { name: 'See all jobs' }).click()
    await expect(visitor).toHaveURL(`${careers}/two-hosts`)

    for (const path of [
      '/',
      '/dashboard',
      '/settings',
      '/settings/team',
      '/sign-in',
      '/dashboard/jobs',
      '/jobs/two-hosts',
      '/api/health',
      '/api/auth/get-session',
    ]) {
      expect(await status(careers + path), path).toBe(404)
    }
    expect(await status(`${careers}/two-hosts/sitemap.xml`)).toBe(200)

    // The app's own host sends visitors there.
    await visitor.goto('/jobs/two-hosts/host?applied=true')
    await expect(visitor).toHaveURL(`${address}?applied=true`)
  })
})
