import { expect, it } from 'vitest'
import { readVideo, videoAddress } from '#/lib/video.ts'

const youtube = 'https://www.youtube.com/watch?v=jNQXAC9IVR-'

it.each([
  ['https://www.youtube.com/watch?v=jNQXAC9IVR-', youtube],
  ['  youtube.com/watch?v=jNQXAC9IVR-  ', youtube],
  ['http://m.youtube.com/watch?app=desktop&v=jNQXAC9IVR-&t=4s', youtube],
  // A video that was opened from a playlist is still one video.
  ['https://www.youtube.com/watch?v=jNQXAC9IVR-&list=PL123', youtube],
  ['https://youtu.be/jNQXAC9IVR-?si=abc', youtube],
  ['HTTPS://YouTu.be/jNQXAC9IVR-', youtube],
  ['https://www.youtube.com/shorts/jNQXAC9IVR-', youtube],
  ['https://www.youtube.com/live/jNQXAC9IVR-?feature=share', youtube],
  ['https://www.youtube.com/embed/jNQXAC9IVR-', youtube],
  ['https://www.youtube-nocookie.com/embed/jNQXAC9IVR-', youtube],
  ['https://vimeo.com/76979871', 'https://vimeo.com/76979871'],
  ['vimeo.com/76979871/?share=copy#t=3', 'https://vimeo.com/76979871'],
  [
    'www.vimeo.com/76979871/8272103f6e',
    'https://vimeo.com/76979871/8272103f6e',
  ],
  [
    'https://player.vimeo.com/video/76979871?autoplay=1&h=8272103f6e',
    'https://vimeo.com/76979871/8272103f6e',
  ],
  ['https://player.vimeo.com/video/76979871', 'https://vimeo.com/76979871'],
  ['   ', ''],
])('reads %s', (typed, link) => {
  expect(videoAddress.parse(typed)).toBe(link)
  // What is stored is read the same again.
  expect(videoAddress.parse(link)).toBe(link)
})

it.each([
  'video',
  'https://www.youtube.com/',
  'https://www.youtube.com/@jawed',
  'https://www.youtube.com/channel/UC4QobU6STFB0P71PMvOGN5A',
  'https://www.youtube.com/playlist?list=PL1234567890',
  'https://www.youtube.com/embed/videoseries?list=PL1234567890',
  'https://www.youtube.com/embed/live_stream?channel=UC4QobU6STFB0P71PMvOGN5A',
  'https://www.youtube.com/watch?v=short',
  'https://www.youtube.com/watch?v=jNQXAC9IVR-x',
  'https://youtube.com.example.com/watch?v=jNQXAC9IVR-',
  'https://example.com/youtube.com/watch?v=jNQXAC9IVR-',
  'https://youtu.be@example.com/jNQXAC9IVR-',
  'https://vimeo.com/staff',
  'https://vimeo.com/channels/staffpicks',
  'https://vimeo.com/showcase/76979871',
  'https://vimeo.com/76979871/settings',
  'https://dailymotion.com/video/x8abcde',
  'javascript:alert(1)//youtu.be/jNQXAC9IVR-',
  'ftp://youtu.be/jNQXAC9IVR-',
])('refuses %s', (typed) => {
  expect(videoAddress.safeParse(typed).error?.issues[0]?.message).toBe(
    'Enter the address of a YouTube or Vimeo video.',
  )
})

it('plays without cookies, and with the code of an unlisted video', () => {
  expect(readVideo('youtu.be/jNQXAC9IVR-')?.player).toBe(
    'https://www.youtube-nocookie.com/embed/jNQXAC9IVR-?autoplay=1&playsinline=1',
  )
  expect(readVideo('vimeo.com/76979871')?.player).toBe(
    'https://player.vimeo.com/video/76979871?autoplay=1&dnt=1',
  )
  expect(readVideo('vimeo.com/76979871/8272103f6e')?.player).toBe(
    'https://player.vimeo.com/video/76979871?h=8272103f6e&autoplay=1&dnt=1',
  )
})
