import { z } from 'zod'

// The videos of public pages, shared by the browser and the server.

const sites = [
  {
    service: 'YouTube',
    address:
      /^(?:(?:www\.|m\.)?youtube\.com\/(?:watch\?(?:.*&)?v=|(?:shorts|live|embed)\/)|youtu\.be\/|(?:www\.)?youtube-nocookie\.com\/embed\/)(?!videoseries|live_stream)([\w-]{11})(?:[/?&#]|$)/i,
  },
  {
    service: 'Vimeo',
    // The code of an unlisted video comes after its number.
    address:
      /^(?:(?:www\.)?vimeo\.com|player\.vimeo\.com\/video)\/(\d{1,15})(?:\/([\da-f]{6,40}))?\/?(?:[?#]|$)/i,
  },
] as const

/** Finds the one video that an address is of. */
export function readVideo(address: string) {
  const short = address.trim().replace(/^https?:\/\//i, '')
  for (const { service, address: pattern } of sites) {
    const [, id, pathCode] = pattern.exec(short) ?? []
    if (!id) continue
    if (service === 'YouTube')
      return {
        service,
        link: `https://www.youtube.com/watch?v=${id}`,
        player: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&playsinline=1`,
        id,
      }
    const code = pathCode ?? /[?&]h=([\da-f]{6,40})(?:[&#]|$)/i.exec(short)?.[1]
    return {
      service,
      link: `https://vimeo.com/${id}${code ? `/${code}` : ''}`,
      player: `https://player.vimeo.com/video/${id}?${code ? `h=${code}&` : ''}autoplay=1&dnt=1`,
      id,
    }
  }
}

/** Any address of a video, as the one that is stored. Empty for no video. */
export const videoAddress = z.string().transform((address, context) => {
  if (!address.trim()) return ''
  const video = readVideo(address)
  if (video) return video.link
  context.addIssue('Enter the address of a YouTube or Vimeo video.')
  return z.NEVER
})
