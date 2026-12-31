import { afterEach, expect, it, vi } from 'vitest'
import { errorMessage, isUnreachable } from '#/components/problem-page.tsx'
import { fetchWholeAnswer, toForm } from './form-data.ts'

afterEach(() => vi.unstubAllGlobals())

it('a file that was changed on the computer is named', async () => {
  const file = new File(['x'], 'offer.pdf')
  vi.spyOn(file, 'slice').mockReturnValue(
    Object.assign(new Blob(), {
      arrayBuffer: () => Promise.reject(new DOMException('', 'NotFoundError')),
    }),
  )
  await expect(toForm({ files: [{ file }] })).rejects.toThrow(
    'offer.pdf was changed or moved on your computer. Remove it and choose it again.',
  )
})

const json = { 'content-type': 'application/json' }
const answer = (body: BodyInit, init: ResponseInit) => {
  vi.stubGlobal('fetch', async () => new Response(body, init))
  return fetchWholeAnswer('/x')
}

it.each([
  ['a 502', '<h1>Bad gateway</h1>', { status: 502 }],
  ['a 504', '{}', { status: 504, headers: json }],
  ['half an answer', '{"result":[1,', { headers: json }],
  [
    'an answer that breaks off',
    new ReadableStream({
      start: (controller) => controller.error(new TypeError('network error')),
    }),
    { headers: json },
  ],
])('%s counts as "could not be reached"', async (_, body, init) => {
  const error = await answer(body, init).catch((reason: unknown) => reason)
  expect(isUnreachable(error)).toBe(true)
  expect(errorMessage(error)).toMatch(/^HirePug could not be reached\./)
})

it('what HirePug answers comes through', async () => {
  const refusal = await answer('{"message":"No"}', {
    status: 500,
    headers: json,
  })
  expect([refusal.status, await refusal.json()]).toEqual([
    500,
    { message: 'No' },
  ])
})
