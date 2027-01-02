import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.doUnmock('#/server/auth.ts')
  vi.doUnmock('#/server/db/organizations.ts')
})

/** The answer to someone who is signed out: 401 only if the request may come
 * from this page. The app itself sees http, as behind a proxy. */
async function ask(headers: Record<string, string>, query = '?person=x') {
  vi.resetModules()
  vi.stubEnv('APP_URL', 'https://hire.example.com')
  const { requireManager } = await import('./require-manager.ts')
  const answer = await requireManager(
    new Request(`http://hire.example.com/api/export/candidates${query}`, {
      headers,
    }),
  )
  if (!(answer instanceof Response)) throw new Error('Nobody is signed in')
  return [answer.status, await answer.text()]
}

const page = 'https://hire.example.com/dashboard/candidates'
const refused = [
  403,
  'Nothing was downloaded. Start this download from its page in HirePug.',
]
const allowed = [401, 'Sign in first']

it.each(['cross-site', 'same-site', 'none'])(
  'refuses a download that is %s, whatever the Referer says',
  async (site) => {
    expect(await ask({ 'Sec-Fetch-Site': site })).toEqual(refused)
    expect(await ask({ 'Sec-Fetch-Site': site, Referer: page })).toEqual(
      refused,
    )
  },
)

it('allows a download from the same origin', async () => {
  expect(await ask({ 'Sec-Fetch-Site': 'same-origin' })).toEqual(allowed)
})

it('refuses an address that names no person, as after signing in', async () => {
  for (const query of ['', '?organization=x']) {
    expect(await ask({ 'Sec-Fetch-Site': 'same-origin' }, query)).toEqual(
      refused,
    )
    expect(await ask({ Referer: page }, query)).toEqual(refused)
  }
})

it('looks at the Referer when the browser says nothing else', async () => {
  expect(await ask({ Referer: page })).toEqual(allowed)
  expect(await ask({})).toEqual(refused)
  for (const Referer of [
    'x',
    'null',
    'http://hire.example.com/dashboard',
    'https://hire.example.com:8443/',
    'https://hire.example.com.evil.example/',
    'https://hire.example.com@evil.example/',
    'https://jobs.example.com/',
    `https://evil.example/?${page}`,
  ]) {
    expect(await ask({ Referer }), Referer).toEqual(refused)
  }
})

it('refuses who still has to set up two-factor sign-in', async () => {
  const session = { user: { id: 'x' }, session: {} }
  vi.doMock('#/server/auth.ts', () => ({
    getAuth: () => ({ api: { getSession: () => session } }),
  }))
  const membership = { orgId: 'o', name: 'Acme', role: 'owner' }
  vi.doMock('#/server/db/organizations.ts', () => ({
    findMembership: () => ({ ...membership, twoFactorDue: new Date() }),
  }))
  expect(await ask({ 'Sec-Fetch-Site': 'same-origin' })).toEqual([
    403,
    'Acme requires two-factor sign-in. Reload this page to set it up.',
  ])
})
