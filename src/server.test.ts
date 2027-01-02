import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { domainCompany } from '#/server/careers-url.ts'
import { getDb } from '#/server/db/client.ts'
import { customDomain, organization } from '#/server/db/schema.ts'
import { getEnv } from '#/server/env.ts'
import { runtime } from '#/server/runtime.ts'
import server from './server.ts'

// The rest of the app: says which company's own domain it was asked on.
vi.mock('@tanstack/react-start/server-entry', () => ({
  createServerEntry: <T>(entry: T) => entry,
  default: {
    fetch: async () => new Response(domainCompany.getStore()?.slug ?? 'app'),
  },
}))

beforeEach(async () => {
  Object.assign(getEnv(), {
    APP_URL: 'https://hire.example.com',
    CAREERS_URL: 'https://careers.example.com',
    CUSTOM_DOMAINS_ENABLED: true,
  })
  await getDb().delete(organization)
  const [acme, other] = await getDb()
    .insert(organization)
    .values([
      { name: 'Acme', slug: 'acme' },
      { name: 'Other', slug: 'other' },
    ])
    .returning()
  await getDb()
    .insert(customDomain)
    .values([
      {
        organizationId: acme!.id,
        hostname: 'jobs.acme.com',
        code: 'a',
        status: 'verified',
      },
      { organizationId: other!.id, hostname: 'jobs.other.com', code: 'b' },
    ])
})

afterEach(() => vi.restoreAllMocks())

const unreachable = () => {
  vi.spyOn(runtime.db!, 'select').mockImplementation(() => {
    throw new Error('connect ECONNREFUSED')
  })
  return vi.spyOn(console, 'error').mockReturnValue()
}

/** What a page that is open already sends with its requests. */
const fromPage = { 'x-tsr-serverFn': 'true' }

/** As behind a proxy, which asks without HTTPS. */
async function ask(
  host: string,
  path = '/',
  headers: Record<string, string> = {},
) {
  const response = await server.fetch(
    new Request(`http://${host}${path}`, {
      headers: { Host: host, ...headers },
    }),
  )
  return `${response.status} ${response.headers.get('Location') ?? (await response.text())}`
}

it('decides by the hostname what a request may reach', async () => {
  for (const host of [
    'jobs.acme.com',
    'JOBS.Acme.com',
    'jobs.acme.com.',
    'jobs.acme.com:8443',
  ]) {
    expect(await ask(host), host).toBe('200 acme')
  }
  for (const host of [
    'hire.example.com',
    'HIRE.example.com.:3000',
    'careers.example.com',
  ]) {
    expect(await ask(host), host).toBe('200 app')
  }
  for (const host of [
    'jobs.other.com',
    'jobs.nobody.com',
    'x.jobs.acme.com',
    'localhost:3000',
    '192.0.2.1',
    '[::1]:3000',
  ]) {
    expect(await ask(host), host).toBe('404 Not found')
    expect(await ask(host, '/sign-in'), host).toBe('404 Not found')
    for (const path of ['/api/health', '/api/internal/domain-check?domain=x']) {
      expect(await ask(host, path), host + path).toBe('200 app')
    }
  }
})

it('tells a page that is open that its hostname is gone', async () => {
  expect(await ask('jobs.acme.com', '/_serverFn/x', fromPage)).toBe('200 acme')
  for (const status of ['pending', 'failed'] as const) {
    await getDb().update(customDomain).set({ status })
    expect(await ask('jobs.acme.com', '/_serverFn/x', fromPage)).toBe(
      '404 This page is no longer available at this address.',
    )
    expect(await ask('jobs.acme.com', '/cook')).toBe('404 Not found')
  }
})

it('leads from the address of the app to CAREERS_URL, and not from a company’s own domain', async () => {
  expect(await ask('hire.example.com', '/jobs/other/cook?source=x')).toBe(
    '301 https://careers.example.com/other/cook?source=x',
  )
  expect(await ask('jobs.acme.com', '/jobs/acme')).toBe('200 acme')
})

/** The same page at each of the usual addresses. */
const usual = (path: string) =>
  [
    ['hire.example.com', `/jobs/acme${path}`],
    ['careers.example.com', `/acme${path}`],
  ] as const

it('leads from the usual addresses to the verified domain of a company, in one step', async () => {
  for (const [path, there] of [
    ['', '/'],
    ['/?source=x', '/?source=x'],
    ['/cook?source=x&a=%20b', '/cook?source=x&a=%20b'],
    ['/sitemap.xml', '/sitemap.xml'],
    // Never to another website.
    ['//evil.example.com', '//evil.example.com'],
  ] as const) {
    for (const [host, address] of usual(path)) {
      const response = await server.fetch(
        new Request(`http://${host}${address}`, { headers: { Host: host } }),
      )
      expect(response.status, host + address).toBe(301)
      expect(response.headers.get('Location')).toBe(
        `https://jobs.acme.com${there}`,
      )
      expect(response.headers.get('Cache-Control')).toBe('no-store')
    }
  }
  getEnv().CAREERS_URL = undefined
  expect(await ask('hire.example.com', '/jobs/acme/cook')).toBe(
    '301 https://jobs.acme.com/cook',
  )
})

it('leads nothing else to the domain', async () => {
  const preview = crypto.randomUUID()
  for (const [host, path] of [
    ...usual(`/${preview}`),
    ['hire.example.com', '/embed/acme'],
    ['hire.example.com', '/api/public/acme/jobs.json'],
    ['hire.example.com', '/_serverFn/x'],
    ['hire.example.com', '/acme'],
    ['careers.example.com', '/_serverFn/x'],
    ['careers.example.com', '/api/logo/x'],
    ['careers.example.com', '/other'],
  ] as const) {
    expect(await ask(host, path), host + path).toBe('200 app')
  }
})

it('shows the page at the usual address without a verified domain', async () => {
  const shown = async () => {
    const answers = [await ask('careers.example.com', '/acme/cook')]
    getEnv().CAREERS_URL = undefined
    answers.push(await ask('hire.example.com', '/jobs/acme/cook'))
    getEnv().CAREERS_URL = 'https://careers.example.com'
    return answers
  }
  const usualOnes = ['200 app', '200 app']
  expect(await shown()).not.toEqual(usualOnes)
  getEnv().CUSTOM_DOMAINS_ENABLED = false
  expect(await shown()).toEqual(usualOnes)
  getEnv().CUSTOM_DOMAINS_ENABLED = true
  // As after a lapse.
  await getDb().update(customDomain).set({ status: 'pending' })
  expect(await shown()).toEqual(usualOnes)
  await getDb().delete(customDomain)
  expect(await shown()).toEqual(usualOnes)
})

it('looks at no hostname while the feature is off', async () => {
  getEnv().CUSTOM_DOMAINS_ENABLED = false
  for (const host of ['jobs.acme.com', 'jobs.nobody.com', 'localhost:3000']) {
    expect(await ask(host), host).toBe('200 app')
  }
})

it('says so when the database does not answer, and still answers health checks', async () => {
  const log = unreachable()
  expect(await ask('jobs.acme.com', '/_serverFn/x', fromPage)).toBe(
    '503 This page could not be loaded. Please try again in a moment.',
  )
  expect(log).toHaveBeenCalledOnce()
  for (const path of ['/api/health', '/api/internal/domain-check?domain=x']) {
    expect(await ask('health.internal', path)).toBe('200 app')
  }
  expect(await ask('hire.example.com')).toBe('200 app')
  // The page itself says what is wrong.
  expect(await ask('careers.example.com', '/acme')).toBe('200 app')
})

it('shows a page with "Try again" on a company’s domain when the database does not answer', async () => {
  unreachable()
  for (const path of ['/', '/cook?source=x', '/jobs/acme']) {
    const response = await server.fetch(
      new Request(`http://jobs.acme.com${path}`, {
        headers: { Host: 'jobs.acme.com' },
      }),
    )
    expect(response.status).toBe(503)
    const headers = Object.fromEntries(response.headers)
    expect(headers).toMatchObject({
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'private, no-store',
      'x-frame-options': 'DENY',
    })
    expect(headers['content-security-policy']).toContain("script-src 'none'")
    const html = await response.text()
    expect(html).toMatch(/<h1[^>]*>This page could not be loaded<\/h1>/)
    expect(html).toContain('Please try again in a moment.')
    // The same address, whatever it is. No other link.
    expect(html.match(/<a [^>]*>.*?<\/a>/g)).toEqual([
      expect.stringMatching(/ href=""[^>]*>Try again<\/a>$/),
    ])
  }
})
