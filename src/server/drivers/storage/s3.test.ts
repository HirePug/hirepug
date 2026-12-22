import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { s3Driver } from './s3.ts'

// A minimal S3: keeps files in memory, by path.
const files = new Map<string, ArrayBuffer>()
let server: ReturnType<typeof Bun.serve>

beforeAll(() => {
  server = Bun.serve({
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
      const body = files.get(pathname)
      return body
        ? new Response(body)
        : new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 })
    },
  })
  vi.stubEnv('STORAGE_DRIVER', 's3')
  vi.stubEnv('S3_ENDPOINT', server.url.origin)
  vi.stubEnv('S3_REGION', 'auto')
  vi.stubEnv('S3_BUCKET', 'bucket')
  vi.stubEnv('S3_ACCESS_KEY_ID', 'id')
  vi.stubEnv('S3_SECRET_ACCESS_KEY', 'secret')
})
afterAll(() => server.stop(true))

it('stores, reads and deletes a file', async () => {
  const body = new Uint8Array([1, 2, 3])
  await s3Driver.put('org/cv.pdf', body)
  expect([...files.keys()]).toEqual(['/bucket/org/cv.pdf'])
  expect(await s3Driver.get('org/cv.pdf')).toEqual(body)
  await s3Driver.delete('org/cv.pdf')
  expect(await s3Driver.get('org/cv.pdf')).toBeNull()
})

it('signs links that expire and download under the original name', () => {
  const url = new URL(
    s3Driver.signedUrl!('org/cv.pdf', {
      contentType: 'application/pdf',
      contentDisposition: "attachment; filename*=UTF-8''cv.pdf",
    }),
  )
  expect(url.pathname).toBe('/bucket/org/cv.pdf')
  expect(url.searchParams.get('X-Amz-Expires')).toBe('60')
  expect(url.searchParams.get('response-content-disposition')).toBe(
    "attachment; filename*=UTF-8''cv.pdf",
  )
})
