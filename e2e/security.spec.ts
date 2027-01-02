import {
  keepFor,
  addCandidate,
  addTeammate,
  closeJob,
  createBoard,
  createDraft,
  fillJobTitle,
  expect,
  invite,
  password,
  personId,
  publishJob,
  queryDatabase,
  signUpWithCompany,
  test,
  uniqueEmail,
  violations,
  website,
} from './fixtures.ts'

const MEGABYTE = 1024 * 1024

test('every page has security headers, and only its own scripts run', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Safe House')
  const address = await publishJob(page, 'Locksmith')
  const nonces = new Set<string>()
  for (const [path, status] of [
    ['/dashboard/jobs', 200],
    ['/settings/privacy', 200],
    ['/dashboard/nothing-here', 404],
    ['/jobs/nobody', 404],
    ['/jobs/safe-house', 200],
    [address, 200],
    ['/embed/safe-house', 200],
  ] as const) {
    const response = await page.request.get(path)
    expect(response.status(), path).toBe(status)
    const headers = response.headers()
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin')
    expect(headers['x-content-type-options']).toBe('nosniff')
    const policy = headers['content-security-policy']!
    const embed = path.startsWith('/embed/')
    expect(headers['x-frame-options']).toBe(embed ? undefined : 'DENY')
    expect(policy).toContain(`frame-ancestors ${embed ? '*' : "'none'"}`)
    expect(policy).toContain("default-src 'self'")
    nonces.add(/script-src 'self' 'nonce-([\w-]{36})';/.exec(policy)![1]!)
  }
  // Never the same one twice.
  expect(nonces.size).toBe(7)

  await page.goto(address)
  expect(
    await page.evaluate(() => {
      const script = document.createElement('script')
      script.textContent = 'window.injected = true'
      document.body.append(script)
      return 'injected' in window
    }),
  ).toBe(false)
  // The browser reported that script, as it should.
  await expect.poll(() => violations.splice(0).length).toBe(1)
})

test('there is no address for received emails unless they are set up', async ({
  request,
}) => {
  const response = await request.post('/api/webhooks/resend', { data: {} })
  expect(response.status()).toBe(404)
})

test('browsers keep no signed-in pages, and public pages as before', async ({
  page,
  request,
}) => {
  await signUpWithCompany(page, 'Owner', 'Kept Nowhere')
  const address = await publishJob(page, 'Archivist')
  const expectCache = async (path: string, status: number, cache?: string) => {
    const response = await page.request.get(path)
    expect(response.status(), path).toBe(status)
    expect(response.headers()['cache-control'], path).toBe(cache)
  }
  const jobId = () => page.url().match(/jobs\/([0-9a-f-]{36})/)![1]!
  const byId = `/jobs/kept-nowhere/${jobId()}`
  for (const path of [
    '/jobs/kept-nowhere',
    address,
    byId,
    '/embed/kept-nowhere',
  ]) {
    await expectCache(path, 200)
  }
  // Without the session, which would open the dashboard.
  const signIn = await request.get('/sign-in')
  expect(signIn.status()).toBe(200)
  expect(signIn.headers()['cache-control']).toBeUndefined()
  // But Back never takes it from the disk, where it can be an older one.
  expect(signIn.headers()['vary']).toBe('*')
  await closeJob(page)
  await expect(page.getByText('Job closed')).toBeVisible()
  await createDraft(page, 'Bookbinder', 'Glue')
  const draft = `/jobs/kept-nowhere/${jobId()}`
  const invitation = await invite(page, uniqueEmail('teammate'))
  for (const [path, status] of [
    [address, 200],
    [byId, 200],
    [draft, 200],
    [invitation, 200],
    ['/dashboard', 200],
    ['/dashboard/jobs', 200],
    // The same page.
    ['/%64ashboard/jobs', 200],
    ['/Dashboard/jobs', 200],
    ['/settings/privacy', 200],
    ['/create-organization', 200],
    ['/dashboard/nothing-here', 404],
  ] as const) {
    await expectCache(path, status, 'private, no-store')
  }
})

test('signing in is limited per address, whatever the visitor claims', async ({
  baseURL,
}) => {
  const attempt = async (forwardedFor: string) => {
    const response = await fetch(`${baseURL}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseURL!,
        'X-Forwarded-For': forwardedFor,
      },
      body: JSON.stringify({ email: 'x@example.com', password: 'wrong' }),
    })
    return response.status
  }
  // The last entry comes from the proxy, the others from the visitor.
  for (const claimed of ['1.1.1.1', '2.2.2.2', '3.3.3.3']) {
    expect(await attempt(`${claimed}, 10.1.2.3`)).toBe(401)
  }
  expect(await attempt('4.4.4.4, 10.1.2.3')).toBe(429)
  expect(await attempt('4.4.4.4, 10.1.2.4')).toBe(401)
})

test('server functions refuse requests from other sites', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Same Site')
  await page.goto('/dashboard/jobs/new')
  await fillJobTitle(page, 'Real job')
  const saving = page.waitForRequest(
    (request) =>
      request.url().includes('/_serverFn/') && request.method() === 'POST',
  )
  await page.getByRole('button', { name: 'Save draft' }).click()
  const original = await saving
  await expect(page.getByText('Draft saved')).toBeVisible()

  // The same request, with the session cookie, as another site would send it.
  const send = (site: string) =>
    page.request.post(original.url(), {
      data: original.postDataBuffer() ?? undefined,
      headers: { ...original.headers(), 'sec-fetch-site': site },
    })
  expect((await send('cross-site')).status()).toBe(403)
  expect((await send('same-origin')).status()).toBe(200)
})

test('a download starts only from HirePug', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  const company = 'Own Downloads'
  const email = await signUpWithCompany(page, 'Olga Owner', company)
  await addTeammate(page, browser, 'Mia Mate')
  await createBoard(page, 'Cook', { Screening: ['Ann One'] })
  // A review that the owner may not read yet.
  await queryDatabase(
    'open',
    `insert into review (organization_id, application_id, stage_id, stage_name,
       author_id, verdict, takeaways, status, submitted_at)
     select organization.id, application.id, stage.id, stage.name, "user".id,
       4, 'Knows knives', 'submitted', now()
     from organization
     join application on application.organization_id = organization.id
     join stage on stage.id = application.stage_id
     join member on member.organization_id = organization.id
     join "user" on "user".id = member.user_id
     where organization.name = $1 and "user".name = 'Mia Mate'`,
    [company],
  )
  await page.getByRole('link', { name: 'Ann One' }).click()
  const hidden = page.getByText('1 review is hidden until you submit yours.')
  const line = page.getByText(
    "Olga Owner downloaded the candidate's data, with the reviews for Screening",
  )
  await expect(hidden).toBeVisible()
  const application = page.url()
  await page.getByRole('link', { name: /see all applications/ }).click()
  const data = page.getByRole('link', { name: 'Download data' })
  await expect(data).toBeVisible()
  const candidate = page.url()
  const id = candidate.split('/').at(-1)!

  const files: string[] = []
  page.on('download', (file) => files.push(file.suggestedFilename()))
  const refusal =
    'Nothing was downloaded. Start this download from its page in HirePug.'
  // With the right person, so that only the other website is the reason.
  const person = await personId(page)
  const paths = [`candidates/${id}`, 'candidates', 'applications'].map(
    (path) => `/api/export/${path}?person=${person}`,
  )
  using elsewhere = await website(
    paths.map((path) => `<a href="${baseURL}${path}">${path}</a>`).join(' '),
  )
  for (const path of paths) {
    await page.goto(elsewhere.url)
    const answered = page.waitForResponse(
      (response) => response.url() === `${baseURL}${path}`,
    )
    await page.getByRole('link', { name: path, exact: true }).click()
    const answer = await answered
    expect(answer.status(), path).toBe(403)
    // Only HirePug itself may show it in a frame.
    expect(answer.headers()['x-frame-options']).toBe('SAMEORIGIN')
    expect(answer.headers()['content-security-policy']).toBe(
      "frame-ancestors 'self'",
    )
    // The browser is signed in there, so that is not why.
    expect(await answer.request().headerValue('cookie')).toContain('session')
    await expect(page.getByText(refusal, { exact: true })).toBeVisible()

    for (const site of ['cross-site', 'same-site', 'none']) {
      const refused = await page.request.get(path, {
        headers: { 'sec-fetch-site': site, referer: candidate },
      })
      expect(refused.status(), `${path} ${site}`).toBe(403)
      expect(await refused.text()).toBe(refusal)
    }
    for (const referer of [undefined, 'x', elsewhere.url]) {
      const refused = await page.request.get(path, {
        headers: referer ? { referer } : {},
      })
      expect(refused.status(), `${path} ${referer}`).toBe(403)
      expect(await refused.text()).toBe(refusal)
    }
  }

  // Sign in opens an address by itself, also one that another website chose.
  const next = [`/api/export/candidates/${id}`, '/%61pi/export/candidates']
  using signIn = await website(
    next
      .map(
        (path) =>
          `<a href="${baseURL}/sign-in?redirect=${encodeURIComponent(path)}">${path}</a>`,
      )
      .join(' '),
  )
  for (const path of next) {
    await page.context().clearCookies()
    await page.goto(signIn.url)
    await page.getByRole('link', { name: path, exact: true }).click()
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password').fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page.getByText(refusal, { exact: true })).toBeVisible()
  }
  expect(files).toEqual([])
  expect(await recorded(company)).toEqual([])
  await page.goto(application)
  await expect(hidden).toBeVisible()
  await expect(line).toHaveCount(0)

  const unknown = await page.request.get(
    `/api/export/candidates/${crypto.randomUUID()}?person=${person}`,
    { headers: { 'sec-fetch-site': 'same-origin' } },
  )
  expect(unknown.status()).toBe(404)

  // From its own page it is saved, and recorded.
  await page.goto(candidate)
  const started = page.waitForEvent('download')
  await data.click()
  expect(await (await started).failure()).toBeNull()
  expect(await recorded(company)).toEqual([{ type: 'candidate_exported' }])
  await page.goto(application)
  await expect(line).toBeVisible()
  await expect(hidden).toHaveCount(0)
})

/** What downloads have recorded, of any kind. */
const recorded = (company: string) =>
  queryDatabase<{ type: string }>(
    'open',
    `select type from audit_log
     join organization on organization.id = organization_id
     where name = $1 and type like '%exported'`,
    [company],
  )

test('a download that is refused says so on its page', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Told Why')
  await createDraft(page, 'Archivist', 'Files')
  await addCandidate(page, 'Rita Record')
  await page.getByRole('button', { name: 'Reject…' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Reject' }).click()
  await expect(page.getByText('Olga Owner rejected Rita')).toBeVisible()
  const files: string[] = []
  page.on('download', (file) => files.push(file.suggestedFilename()))
  const questions: string[] = []
  page.on('dialog', (dialog) => {
    questions.push(dialog.type())
    void dialog.accept()
  })
  const toasts = page.locator('[data-sonner-toast]')
  const notFromHere =
    'Nothing was downloaded. Your browser did not tell HirePug that you started this here. A privacy setting or an extension can cause that. Turn it off for HirePug, then try again.'
  const other = 'Nothing was downloaded. Reload this page and try again.'

  const exports = '**/api/export/**'
  /** The server gets the request as if another website had made it. Not with
   * `continue`: the browser then puts its own header back. */
  const asElsewhere = () =>
    page.route(exports, async (route) => {
      const headers = {
        ...route.request().headers(),
        'sec-fetch-site': 'cross-site',
      }
      await route.fulfill({ response: await route.fetch({ headers }) })
    })
  const refused = async (click: () => Promise<void>, message: string) => {
    const address = page.url()
    await toasts.evaluateAll((shown) => {
      for (const toast of shown) toast.setAttribute('data-before', '')
    })
    await click()
    await expect(
      page.locator('[data-sonner-toast]:not([data-before])'),
    ).toHaveText([message])
    await expect(toasts).toHaveCount(1)
    expect(page.url()).toBe(address)
    expect(files).toEqual([])
  }
  const saved = async (click: () => Promise<void>, name: RegExp) => {
    const address = page.url()
    const started = page.waitForEvent('download')
    await click()
    expect(await (await started).failure()).toBeNull()
    expect(files.splice(0)).toEqual([expect.stringMatching(name)])
    // Give a wrong message time to appear.
    await page.waitForTimeout(500)
    await expect(toasts).toHaveCount(0)
    expect(page.url()).toBe(address)
  }

  await page.getByRole('link', { name: /see all applications/ }).click()
  const data = () => page.getByRole('link', { name: 'Download data' }).click()
  await asElsewhere()
  await refused(data, notFromHere)
  // Again: the message of before does not take the new one with it.
  await refused(data, notFromHere)
  await page.unroute(exports)
  // Someone else deleted the candidate just now.
  await page.route(exports, (route) =>
    route.continue({
      url: route
        .request()
        .url()
        .replace(/[\w-]{36}\?/, `${crypto.randomUUID()}?`),
    }),
  )
  await refused(data, other)
  await page.unroute(exports)
  for (const body of ['', 'Internal Server Error']) {
    await page.route(exports, (route) => route.fulfill({ status: 500, body }))
    await refused(data, other)
    await page.unroute(exports)
  }
  expect(await recorded('Told Why')).toEqual([])
  await saved(data, /^candidate-[\d-]+\.zip$/)
  expect(await recorded('Told Why')).toHaveLength(1)

  await page.goto('/dashboard/candidates')
  for (const [item, name] of [
    [/^Applications/, /^applications-[\d-]+\.csv$/],
    [/^Candidates/, /^candidates-[\d-]+\.csv$/],
  ] as const) {
    const click = async () => {
      await page.getByRole('button', { name: /^Export .*CSV$/ }).click()
      await page.getByRole('menuitem', { name: item }).click()
    }
    await asElsewhere()
    await refused(click, notFromHere)
    await page.unroute(exports)
    await saved(click, name)
  }

  const all = () =>
    page.getByRole('link', { name: 'Export them as CSV' }).click()
  await page.goto('/settings/organization')
  await page.getByRole('button', { name: 'Delete organization' }).click()
  const typed = page.getByLabel('Type "Told Why" to confirm')
  await typed.fill('Told')
  await asElsewhere()
  await refused(all, notFromHere)
  await expect(typed).toHaveValue('Told')
  await page.unroute(exports)
  await saved(all, /^candidates-[\d-]+\.csv$/)
  await expect(typed).toHaveValue('Told')

  await page.setViewportSize({ width: 375, height: 667 })
  await page.goto('/settings/privacy')
  await page.getByLabel('Delete them automatically').check()
  await keepFor(page, '1')
  await expect(
    page.getByText(/1 candidate would be deleted tonight/),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Save changes' }).click()
  const question = page.getByRole('alertdialog')
  await expect(question).toBeVisible()
  await asElsewhere()
  await refused(all, notFromHere)
  await expect(question).toBeVisible()
  // It stays, so there is time to read it, and all of it shows.
  await expect(toasts).toBeInViewport({ ratio: 1 })
  expect(
    await toasts.evaluate(
      (toast) =>
        toast.scrollWidth <= toast.clientWidth &&
        toast.scrollHeight <= toast.clientHeight &&
        document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true)
  await toasts.getByRole('button', { name: 'Close message' }).click()
  await expect(toasts).toHaveCount(0)
  await expect(question).toBeVisible()
  await page.unroute(exports)
  await saved(all, /^candidates-[\d-]+\.csv$/)
  await expect(question).toBeVisible()
  expect(questions).toEqual([])
})

/** Posts this many bytes, with a stated size or as a stream without one. */
async function upload(url: string, bytes: number, stated = false) {
  let left = bytes
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // A stream has no known length, so no Content-Length is sent.
    body: stated
      ? new Uint8Array(bytes)
      : new ReadableStream({
          pull(controller) {
            if (left <= 0) return controller.close()
            controller.enqueue(new Uint8Array(Math.min(left, MEGABYTE)))
            left -= MEGABYTE
          },
        }),
    duplex: 'half',
  } as RequestInit)
  return response.status
}

test('uploads that are too large are refused, even without a stated size', async ({
  baseURL,
}) => {
  const url = `${baseURL}/api/auth/sign-in/email`
  expect(await upload(url, 12 * MEGABYTE)).toBe(413)
  expect(await upload(url, MEGABYTE)).not.toBe(413)
})

for (const name of ['creem', 'resend']) {
  test(`the ${name} webhook refuses more than 1 MB, and no stated size`, async ({
    baseURL,
  }) => {
    const url = `${baseURL}/api/webhooks/${name}`
    for (const bytes of [2, MEGABYTE, 12 * MEGABYTE]) {
      expect(await upload(url, bytes), `${bytes} bytes`).toBe(411)
    }
    expect(await upload(url, MEGABYTE + 1, true)).toBe(413)
    expect(await upload(url, 12 * MEGABYTE, true)).toBe(413)
    // Within the limit it is answered as before: this server has neither.
    expect(await upload(url, MEGABYTE, true)).toBe(404)
  })
}
