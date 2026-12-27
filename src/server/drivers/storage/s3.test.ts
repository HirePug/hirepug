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

async function askFor(query = '') {
  const { handlers } = Route.options.server!
  if (typeof handlers !== 'object') throw new Error('The route has no handlers')
  const pathname = '/api/files/$fileId'
  const response = await handlers.GET?.({
    request: new Request(`http://localhost:3000/api/files/${fileId}${query}`),
    params: { fileId },
    pathname,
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
    [resumeTypes.docx, '?inline', 'attachment'],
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

it('says so when the storage no longer has the resume', async () => {
  getSession.mockResolvedValue({ user: { id: 'user' } })
  findFile.mockResolvedValue({
    storageKey: 'org/gone',
    originalName: 'cv.pdf',
    mimeType: resumeTypes.pdf,
  })
  expect((await askFor()).status).toBe(404)
})

it('reads nothing for someone who may not see the resume', async () => {
  reads.length = 0
  getSession.mockResolvedValue(null)
  expect((await askFor()).status).toBe(401)
  getSession.mockResolvedValue({ user: { id: 'user' } })
  findFile.mockResolvedValue(undefined)
  expect((await askFor()).status).toBe(404)
  expect(reads).toEqual([])
})

it('does not name the storage in the policy of a page', async () => {
  const page = await server.fetch(new Request('http://localhost:3000/'))
  const policy = page.headers.get('Content-Security-Policy')
  expect(policy?.split('; ')).toContain("frame-src 'self'")
  expect(policy).not.toContain(storage.url.host)
})
