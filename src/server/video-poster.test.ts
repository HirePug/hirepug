import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sectionChanged } from '#/lib/page-sections.ts'
import type { PageSection } from '#/lib/page-sections.ts'
import type * as sectionImage from '#/server/section-image.ts'
import { fetchPoster, saveVideo } from '#/server/video-poster.ts'
import { asOwner } from '../../test/viewer.ts'

const { getSections, saveSection, storeSmallPhoto } = vi.hoisted(() => ({
  getSections: vi.fn(),
  saveSection: vi.fn(),
  storeSmallPhoto: vi.fn(),
}))
vi.mock('#/server/db/page-sections.ts', () => ({ getSections, saveSection }))
vi.mock('#/server/db/rate-limit.ts', () => ({ allowVideoSave: () => true }))
vi.mock('#/server/section-image.ts', async (load) => ({
  ...(await load<typeof sectionImage>()),
  storeSmallPhoto,
}))

const jpeg = await new Bun.Image(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==',
    'base64',
  ),
)
  .resize(1600, 900)
  .jpeg()
  .bytes()

/** What the services answer, by address. Any other is not found. */
let answers: Record<string, () => Response | Promise<Response>>
const asked: string[] = []
const log = vi.spyOn(console, 'error')
beforeEach(() => {
  answers = {}
  asked.length = 0
  vi.clearAllMocks()
  log.mockImplementation(() => {})
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    asked.push(url)
    // Never to where a service sends it.
    expect(options.redirect).toBe('error')
    expect(options.signal).toBeInstanceOf(AbortSignal)
    return answers[url]?.() ?? new Response('Not found', { status: 404 })
  })
})
afterEach(() => vi.unstubAllGlobals())

const image = () => new Response(Buffer.from(jpeg))
const youtube = 'https://www.youtube.com/watch?v=jNQXAC9IVRw'
const aboutYoutube =
  'https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DjNQXAC9IVRw'
const ofYoutube = (name: string) =>
  `https://i.ytimg.com/vi/jNQXAC9IVRw/${name}.jpg`
const vimeo = 'https://vimeo.com/76979871/8272103f6e'
const aboutVimeo =
  'https://vimeo.com/api/oembed.json?width=1280&url=https%3A%2F%2Fvimeo.com%2F76979871%2F8272103f6e'
const ofVimeo = 'https://i.vimeocdn.com/video/1-d_1280?region=us'
const failed =
  'Could not get this video. Check the address, and that the video is public or unlisted.'

it('gets the largest preview image that YouTube has', async () => {
  answers = {
    [aboutYoutube]: () => Response.json({}),
    [ofYoutube('sddefault')]: image,
    [ofYoutube('hqdefault')]: image,
  }
  const poster = await fetchPoster(youtube)
  expect(asked).toEqual([
    aboutYoutube,
    ofYoutube('maxresdefault'),
    ofYoutube('sddefault'),
  ])
  expect(await new Bun.Image(poster).metadata()).toEqual({
    width: 1280,
    height: 720,
    format: 'webp',
  })
})

it('gets the preview image that Vimeo names', async () => {
  answers = {
    [aboutVimeo]: () => Response.json({ thumbnail_url: ofVimeo }),
    [ofVimeo]: image,
  }
  await fetchPoster(vimeo)
  expect(asked).toEqual([aboutVimeo, ofVimeo])
})

it('fails without an image of a video that others may see', async () => {
  const fails = async (address: string) => {
    asked.length = 0
    await expect(fetchPoster(address)).rejects.toThrow(failed)
  }
  // A private video can still have an image.
  answers = {
    [aboutYoutube]: () => new Response('Unauthorized', { status: 401 }),
    [ofYoutube('hqdefault')]: image,
  }
  await fails(youtube)
  expect(asked).toEqual([aboutYoutube])
  answers = { [aboutYoutube]: () => Response.json({}) }
  await fails(youtube)
  answers[ofYoutube('maxresdefault')] = () => new Response('<html>')
  await fails(youtube)
  answers = { [aboutYoutube]: () => Promise.reject(new Error('Timed out')) }
  await fails(youtube)
  await fails(vimeo)
  for (const thumbnail_url of [
    undefined,
    'http://169.254.169.254/latest',
    'https://i.vimeocdn.com.example.com/1',
  ]) {
    answers = { [aboutVimeo]: () => Response.json({ thumbnail_url }) }
    await fails(vimeo)
    expect(asked).toEqual([aboutVimeo])
  }
})

it('logs why there is no image, without the address', async () => {
  const { fetch } = Bun
  const server = Bun.serve({
    port: 0,
    fetch: ({ url }) =>
      url.endsWith('/slow')
        ? new Promise<Response>(() => {})
        : new Response(null, { status: 302, headers: { Location: '/' } }),
  })
  for (const [why, answer] of [
    [
      'TimeoutError',
      () => fetch(`${server.url}slow`, { signal: AbortSignal.timeout(10) }),
    ],
    // Real errors, whose message or other fields have the address.
    ['ECONNREFUSED', () => fetch(`http://localhost:1/?${vimeo}`)],
    [
      'UnexpectedRedirect',
      () => fetch(`${server.url}?${vimeo}`, { redirect: 'error' }),
    ],
    ['The answer was 403.', () => new Response(vimeo, { status: 403 })],
    ['SyntaxError', () => new Response(vimeo)],
    ['ZodError', () => Response.json({ thumbnail_url: vimeo })],
  ] as const) {
    log.mockClear()
    answers = { [aboutVimeo]: answer }
    await expect(fetchPoster(vimeo)).rejects.toThrow(failed)
    expect(log.mock.calls).toEqual([[`[video] could not fetch (${why})`]])
  }
  await server.stop(true)
})

const viewer = asOwner('org', 'user')
const sectionWith = (...addresses: string[]): PageSection => ({
  type: 'video',
  enabled: true,
  content: addresses.map((address) => ({ address, photo: 'old' })),
})

it('saves a video with its image, and nothing when there is none', async () => {
  const current = sectionWith()
  getSections.mockResolvedValue([current])
  storeSmallPhoto.mockResolvedValue('new')
  await expect(saveVideo(viewer, null, youtube, '')).rejects.toThrow(failed)
  expect(storeSmallPhoto).not.toHaveBeenCalled()
  expect(saveSection).not.toHaveBeenCalled()

  answers = {
    [aboutYoutube]: () => Response.json({}),
    [ofYoutube('maxresdefault')]: image,
  }
  // Whether the public sees it.
  saveSection.mockResolvedValue(false)
  expect(await saveVideo(viewer, null, youtube, '')).toBe(false)
  expect(saveSection).toHaveBeenCalledExactlyOnceWith(
    viewer,
    null,
    { type: 'video', content: [{ address: youtube, photo: 'new' }] },
    current,
  )
})

it('asks nobody for a video that is there, is removed or was changed', async () => {
  const current = sectionWith(youtube)
  getSections.mockResolvedValue([current])
  // Saved already, when only the answer was lost.
  await saveVideo(viewer, null, youtube, '')
  expect(saveSection.mock.lastCall?.[2].content).toEqual(current.content)
  await saveVideo(viewer, null, '', youtube)
  expect(saveSection.mock.lastCall?.[2].content).toEqual([])
  await expect(saveVideo(viewer, null, vimeo, '')).rejects.toThrow(
    sectionChanged,
  )
  getSections.mockRejectedValue(new Error('Refused.'))
  await expect(saveVideo(viewer, null, vimeo, youtube)).rejects.toThrow(
    'Refused.',
  )
  expect(asked).toEqual([])
})
