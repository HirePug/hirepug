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

/** As behind a proxy, which asks without HTTPS. */
async function ask(host: string, path = '/') {
  const response = await server.fetch(
    new Request(`http://${host}${path}`, { headers: { Host: host } }),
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

it('leads from the address of the app to CAREERS_URL, and not from a company’s own domain', async () => {
  expect(await ask('hire.example.com', '/jobs/acme')).toBe(
    '301 https://careers.example.com/acme',
  )
  expect(await ask('jobs.acme.com', '/jobs/acme')).toBe('200 acme')
})

it('looks at no hostname while the feature is off', async () => {
  getEnv().CUSTOM_DOMAINS_ENABLED = false
  for (const host of ['jobs.acme.com', 'jobs.nobody.com', 'localhost:3000']) {
    expect(await ask(host), host).toBe('200 app')
  }
})

it('says so when the database does not answer, and still answers health checks', async () => {
  const log = vi.spyOn(console, 'error').mockReturnValue()
  vi.spyOn(runtime.db!, 'select').mockImplementation(() => {
    throw new Error('connect ECONNREFUSED')
  })
  expect(await ask('jobs.acme.com')).toBe(
    '503 This page could not be loaded. Please try again in a moment.',
  )
  expect(log).toHaveBeenCalledOnce()
  expect(await ask('health.internal', '/api/health')).toBe('200 app')
  expect(await ask('hire.example.com')).toBe('200 app')
})
