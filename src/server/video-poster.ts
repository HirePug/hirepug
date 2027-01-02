import { z } from 'zod'
import { sectionChanged } from '#/lib/page-sections.ts'
import { readVideo } from '#/lib/video.ts'
import { getSections, saveSection } from '#/server/db/page-sections.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import { allowVideoSave } from '#/server/db/rate-limit.ts'
import { shrinkPhoto, storeSmallPhoto } from '#/server/section-image.ts'

const TIMEOUT_MS = 5000
const LONGEST_SIDE = 1280

/** For the log. The message of an error of `fetch` can have the address in it, so
 * of those only the code or the name. Plain errors are from here and from
 * `shrinkPhoto`. */
function reasonOf(error: unknown) {
  if (!(error instanceof Error)) return 'unknown error'
  if ('code' in error && typeof error.code === 'string') return error.code
  return error.name === 'Error' ? error.message : error.name
}

/**
 * A copy of a video's preview image. Asks only YouTube or Vimeo, and never goes
 * on to where they send it. Their answer about the video also tells whether
 * others may see it on this page.
 */
export async function fetchPoster(address: string): Promise<Uint8Array> {
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  const get = async (url: string) => {
    const response = await fetch(url, {
      signal,
      redirect: 'error',
      // Vimeo has other formats too.
      headers: { Accept: 'application/json, image/jpeg' },
    })
    if (!response.ok) throw new Error(`The answer was ${response.status}.`)
    return response
  }
  try {
    const { service, id, link } = readVideo(address)!
    const query = `url=${encodeURIComponent(link)}`
    let image: Response
    if (service === 'YouTube') {
      await get(`https://www.youtube.com/oembed?format=json&${query}`)
      const size = (name: string) =>
        get(`https://i.ytimg.com/vi/${id}/${name}.jpg`)
      // Not every video has the larger ones.
      image = await size('maxresdefault')
        .catch(() => size('sddefault'))
        .catch(() => size('hqdefault'))
    } else {
      const answer = await get(
        `https://vimeo.com/api/oembed.json?width=${LONGEST_SIDE}&${query}`,
      )
      const { thumbnail_url } = z
        .object({
          thumbnail_url: z.string().startsWith('https://i.vimeocdn.com/'),
        })
        .parse(await answer.json())
      image = await get(thumbnail_url)
    }
    return await shrinkPhoto(
      new Uint8Array(await image.arrayBuffer()),
      LONGEST_SIDE,
    )
  } catch (error) {
    console.error(`[video] could not fetch (${reasonOf(error)})`)
    throw new Error(
      'Could not get this video. Check the address, and that the video is public or unlisted.',
    )
  }
}

/** Saves the video of a page with a copy of its preview image, or none for an
 * empty address. `original` is the address that the change was made to. Returns
 * whether the public sees the sections of this page. */
export async function saveVideo(
  viewer: Viewer,
  jobId: string | null,
  address: string,
  original: string,
) {
  const sections = await getSections(viewer, jobId)
  const current = sections.find((section) => section.type === 'video')!
  const now = current.content[0]?.address ?? ''
  // Also below, but this is before anything is fetched.
  if (now !== original && now !== address) throw new Error(sectionChanged)
  let { content } = current
  if (!address) content = []
  else if (now !== address) {
    if (!(await allowVideoSave(viewer.userId))) {
      throw new Error(
        'Too many video saves in a short time. Try again in a few minutes.',
      )
    }
    const photo = await storeSmallPhoto(viewer, await fetchPoster(address))
    content = [{ address, photo }]
  }
  return saveSection(viewer, jobId, { type: 'video', content }, current)
}
