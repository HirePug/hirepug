import {
  closeJob,
  createDraft,
  fillJobTitle,
  expect,
  invite,
  publishJob,
  signUpWithCompany,
  test,
  uniqueEmail,
  violations,
} from './fixtures.ts'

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

test('uploads that are too large are refused, even without a stated size', async ({
  baseURL,
}) => {
  const chunk = new Uint8Array(1024 * 1024)
  const upload = async (megabytes: number) => {
    let sent = 0
    const response = await fetch(`${baseURL}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // A stream has no known length, so no Content-Length is sent.
      body: new ReadableStream({
        pull(controller) {
          if (sent++ < megabytes) controller.enqueue(chunk)
          else controller.close()
        },
      }),
      duplex: 'half',
    } as RequestInit)
    return response.status
  }
  expect(await upload(12)).toBe(413)
  expect(await upload(1)).not.toBe(413)
})
