import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { resumeTypes } from '#/lib/application.ts'
import { Route } from '#/routes/api/files.$fileId.ts'
import type { findFileForUser } from '#/server/db/applications.ts'
import server from '#/server.ts'
import { s3Driver } from './s3.ts'

// Who is asking, and what they may see: tested in db/job-access.test.ts.
const { getSession, findFile } = vi.hoisted(() => ({
  getSession: vi.fn<() => Promise<{ user: { id: string } } | null>>(),
  findFile: vi.fn<typeof findFileForUser>(),
}))
vi.mock('#/server/auth.ts', () => ({
  getAuth: () => ({ api: { getSession } }),
}))
vi.mock('#/server/db/applications.ts', () => ({ findFileForUser: findFile }))
// Every page, for the headers that server.ts adds.
vi.mock('@tanstack/react-start/server-entry', () => ({
  default: {
    fetch: async () =>
      new Response('', { headers: { 'Content-Type': 'text/html' } }),
  },
  createServerEntry: <T>(entry: T) => entry,
}))

// A minimal S3: keeps files in memory, by path.
const files = new Map<string, ArrayBuffer>()
const reads: string[] = []
let storage: ReturnType<typeof Bun.serve>

beforeAll(() => {
  storage = Bun.serve({
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url)
      if (request.method === 'PUT') {
        files.set(pathname, await request.arrayBuffer())
        return new Response()
      }
      if (request.method === 'DELETE') {
        files.delete(pathname)
        return new Response(null, { status: 204 })
      }
      reads.push(pathname)
      if (pathname.endsWith('/broken')) {
        return new Response('<Error><Code>InternalError</Code></Error>', {
          status: 500,
        })
      }
      const body = files.get(pathname)
      return body
        ? new Response(body)
        : new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 })
    },
  })
  vi.stubEnv('STORAGE_DRIVER', 's3')
  vi.stubEnv('S3_ENDPOINT', storage.url.origin)
  vi.stubEnv('S3_REGION', 'auto')
  vi.stubEnv('S3_BUCKET', 'bucket')
  vi.stubEnv('S3_ACCESS_KEY_ID', 'id')
  vi.stubEnv('S3_SECRET_ACCESS_KEY', 'secret')
})
afterAll(() => storage.stop(true))

it('stores, reads and deletes a file', async () => {
  const body = new Uint8Array([1, 2, 3])
  await s3Driver.put('org/cv.pdf', body)
  expect([...files.keys()]).toEqual(['/bucket/org/cv.pdf'])
  expect(await s3Driver.get('org/cv.pdf')).toEqual(body)
  await s3Driver.delete('org/cv.pdf')
  expect(await s3Driver.get('org/cv.pdf')).toBeNull()
})

const fileId = '00000000-0000-4000-8000-000000000001'

async function askFor(
  query = '',
  { id = fileId, headers }: { id?: string; headers?: HeadersInit } = {},
) {
  const { handlers } = Route.options.server!
  if (typeof handlers !== 'object') throw new Error('The route has no handlers')
  const response = await handlers.GET?.({
    request: new Request(`http://localhost:3000/api/files/${id}${query}`, {
      headers,
    }),
    params: { fileId: id },
    pathname: '/api/files/$fileId',
    context: undefined,
    next: () => {
      throw new Error('The route must answer by itself')
    },
  })
  if (!(response instanceof Response)) throw new Error('No answer')
  return response
}

it('sends a resume itself, and keeps it out of the cache', async () => {
  const body = new Uint8Array([1, 2, 3])
  await s3Driver.put('org/key', body)
  getSession.mockResolvedValue({ user: { id: 'user' } })
  const answers = [
    [resumeTypes.pdf, '?inline', 'inline'],
    [resumeTypes.pdf, '', 'attachment'],
    [resumeTypes.docx, '', 'attachment'],
  ] as const
  for (const [mimeType, query, disposition] of answers) {
    findFile.mockResolvedValue({
      storageKey: 'org/key',
      originalName: 'Zoë CV.pdf',
      mimeType,
    })
    const response = await askFor(query)
    expect(response.status).toBe(200)
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(body)
    expect(Object.fromEntries(response.headers)).toEqual({
      'content-type': mimeType,
      'content-disposition': `${disposition}; filename*=UTF-8''Zo%C3%AB%20CV.pdf`,
      'cache-control': 'private, no-store',
    })
  }
})

const gone = 'This file is no longer here, or you do not have access to it.'

/** Its status and its text, after checking what every page has in common. */
async function pageFor(...asked: Parameters<typeof askFor>) {
  const response = await askFor(...asked)
  expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  const html = await response.text()
  return {
    status: response.status,
    refresh: response.headers.get('Refresh'),
    text: /<h1[^>]*>(.*)<\/h1>/.exec(html)?.[1],
    link: /<a href="([^"]*)"/.exec(html)?.[1],
    html,
  }
}

it('says so when the storage no longer has the resume', async () => {
  getSession.mockResolvedValue({ user: { id: 'user' } })
  findFile.mockResolvedValue({
    storageKey: 'org/gone',
    originalName: 'cv.pdf',
    mimeType: resumeTypes.pdf,
  })
  expect(await pageFor()).toMatchObject({
    status: 404,
    text: gone,
    link: undefined,
  })
})

it('offers to try again when the storage fails, and logs only that', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  getSession.mockResolvedValue({ user: { id: 'user' } })
  findFile.mockResolvedValue({
    storageKey: 'org/broken',
    originalName: 'Zoë CV.pdf',
    mimeType: resumeTypes.pdf,
  })
  const page = await pageFor('?inline')
  expect(page).toMatchObject({
    status: 500,
    text: 'This file could not be loaded.',
    link: '?inline',
  })
  expect(page.html).not.toMatch(/org\/broken|HTTPError|InternalError/)
  expect(page.html).not.toContain(storage.url.host)
  expect(log).toHaveBeenCalledOnce()
  expect(Bun.inspect(log.mock.calls)).toContain('[files]')
  expect(Bun.inspect(log.mock.calls)).not.toContain('Zoë')
  log.mockRestore()
})

it('offers a download of a resume that browsers cannot show', async () => {
  reads.length = 0
  getSession.mockResolvedValue({ user: { id: 'user' } })
  findFile.mockResolvedValue({
    storageKey: 'org/key',
    originalName: 'cv.docx',
    mimeType: resumeTypes.docx,
  })
  expect(await pageFor('?inline')).toMatchObject({
    status: 200,
    text: 'This file cannot be shown here.',
    link: '?',
  })
  expect(reads).toEqual([])
})

it('reads nothing for someone who may not see the resume', async () => {
  reads.length = 0
  findFile.mockClear()
  getSession.mockResolvedValue(null)
  const signIn = `/sign-in?redirect=${encodeURIComponent(`/api/files/${fileId}?inline`)}`
  for (const query of ['', '?inline']) {
    const signedOut = {
      status: 401,
      text: 'You are signed out. Sign in to see this file.',
      link: signIn,
    }
    // Only an opened address goes on by itself, not a frame, nor a browser that
    // does not say which it is.
    for (const [headers, refresh] of [
      [{ 'Sec-Fetch-Dest': 'document' }, `0; url=${signIn}`],
      [{ 'Sec-Fetch-Dest': 'iframe' }, null],
      [undefined, null],
    ] as const) {
      expect(await pageFor(query, { headers })).toMatchObject({
        ...signedOut,
        refresh,
      })
    }
  }
  expect(findFile).not.toHaveBeenCalled()
  getSession.mockResolvedValue({ user: { id: 'user' } })
  findFile.mockResolvedValue(undefined)
  const missing = { status: 404, text: gone, link: undefined }
  expect(await pageFor()).toMatchObject(missing)
  expect(await pageFor('', { id: 'not-an-id' })).toMatchObject(missing)
  expect(reads).toEqual([])
})

it('leads from the frame on an application back to that application', async () => {
  reads.length = 0
  findFile.mockClear()
  getSession.mockResolvedValue(null)
  const site = 'http://localhost:3000'
  const application = `/dashboard/applications/${fileId}`
  const file = `/api/files/${fileId}?inline`
  const frame = { 'Sec-Fetch-Dest': 'iframe' }
  const opened = { 'Sec-Fetch-Dest': 'document' }
  for (const [query, headers, Referer, next] of [
    ['?inline', frame, site + application, application],
    ['?inline', frame, `${site}${application}?secret=1#a`, application],
    ['?inline', {}, site + application, application],
    ['', {}, site + application, file],
    ['', opened, site + application, file],
    ['?inline', opened, site + application, file],
    // Only the path counts, so it stays on HirePug.
    ['?inline', frame, `https://secret.example${application}`, application],
    ['?inline', frame, 'https://secret.example/', file],
    ['?inline', frame, '', file],
    ['?inline', frame, 'secret', file],
    ['?inline', frame, 'http://[secret', file],
    ['?inline', frame, `${site}/dashboard/candidates`, file],
    ['?inline', frame, `${site}/dashboard/applications/secret`, file],
    ['?inline', frame, `${site}${application}/secret`, file],
    ['?inline', frame, `${site}//secret.example${application}`, file],
    ['?inline', frame, `${site}${application}"><b>secret`, file],
  ] as const) {
    const link = `/sign-in?redirect=${encodeURIComponent(next)}`
    const page = await pageFor(query, { headers: { ...headers, Referer } })
    expect(page, Referer).toMatchObject({
      status: 401,
      link,
      refresh: headers === opened ? `0; url=${link}` : null,
    })
    expect(page.html).not.toContain('secret')
  }
  expect(findFile).not.toHaveBeenCalled()
  expect(reads).toEqual([])
})

it('does not name the storage in the policy of a page', async () => {
  const page = await server.fetch(new Request('http://localhost:3000/'))
  const policy = page.headers.get('Content-Security-Policy')
  expect(policy?.split('; ')).toContain(
    "frame-src 'self' https://www.youtube-nocookie.com https://player.vimeo.com",
  )
  expect(policy).not.toContain(storage.url.host)
})
