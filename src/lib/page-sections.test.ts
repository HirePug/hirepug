import { expect, it } from 'vitest'
import { listSectionSchema } from '#/lib/page-sections.ts'

const photo = crypto.randomUUID()
/** What the server says about a gallery that a browser sends. */
const problem = (...content: unknown[]) =>
  listSectionSchema.safeParse({ type: 'gallery', content }).error?.issues[0]
    ?.message

it('takes up to eight images, each with a description', () => {
  const image = { photo, description: 'The oven' }
  expect(problem(...Array<unknown>(8).fill(image))).toBeUndefined()
  expect(problem(...Array<unknown>(9).fill(image))).toBe(
    'Add at most 8 images.',
  )
  for (const description of ['', '  \n'])
    expect(problem(image, { photo, description })).toBe('Describe the image.')
  expect(problem({ photo, description: 'x'.repeat(151) })).toBe(
    'Use at most 150 characters.',
  )
  for (const missing of ['', null, 'https://example.com/a.png'])
    expect(problem({ photo: missing, description: 'The oven' })).toBe(
      'Choose an image.',
    )
})

it('takes no video from the browser, which could choose its image', () => {
  const address = 'https://vimeo.com/76979871'
  expect(
    listSectionSchema.safeParse({
      type: 'video',
      content: [{ address, photo }],
    }).success,
  ).toBe(false)
})
