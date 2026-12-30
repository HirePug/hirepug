import { expect, signUpWithCompany, test } from './fixtures.ts'

test('the start page leads signed-out visitors to sign-in', async ({
  page,
}) => {
  await page.goto('/')
  await expect(page).toHaveURL('/sign-in')
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
})

test('the health endpoint reports the database and worker', async ({
  request,
}) => {
  await expect(async () => {
    const response = await request.get('/api/health')
    expect(response.status()).toBe(200)
    expect(await response.json()).toEqual({
      status: 'ok',
      db: 'ok',
      worker: 'running',
    })
  }).toPass()
})

test('Google and Microsoft are absent when they are not configured', async ({
  page,
  request,
}) => {
  for (const path of ['/sign-in', '/sign-up']) {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(
      page.getByRole('button', { name: /Google|Microsoft/ }),
    ).toHaveCount(0)
    await expect(page.getByText('or', { exact: true })).toHaveCount(0)
  }
  for (const provider of ['google', 'microsoft']) {
    const callback = await request.get(`/api/auth/callback/${provider}`, {
      maxRedirects: 0,
    })
    expect(callback.status()).toBe(404)
  }
})

test('the running version is public, and linked from the dashboard', async ({
  page,
  request,
}) => {
  const { version } = await (await request.get('/api/version')).json()
  expect(version).toMatch(/^\d+\.\d+\.\d+$/)
  await signUpWithCompany(page, 'Owner', 'Version Check')
  await expect(
    page.getByRole('link', { name: `HirePug ${version}` }),
  ).toHaveAttribute('href', new RegExp(`/releases/tag/v${version}$`))
})
