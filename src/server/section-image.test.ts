import { crc32, inflateSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { shrinkPhoto } from '#/server/section-image.ts'

const WIDTH = 1600
const HEIGHT = 1200

/** A photo whose left half is red and right half blue. */
function draw() {
  const header = Buffer.alloc(54)
  header.write('BM')
  header.writeUInt32LE(54 + WIDTH * HEIGHT * 3, 2)
  header.writeUInt32LE(54, 10)
  header.writeUInt32LE(40, 14)
  header.writeInt32LE(WIDTH, 18)
  header.writeInt32LE(HEIGHT, 22)
  header.writeUInt16LE(1, 26)
  header.writeUInt16LE(24, 28)
  const half = (color: number[]) =>
    Buffer.concat(Array<Buffer>(WIDTH / 2).fill(Buffer.from(color)))
  const row = Buffer.concat([half([0, 0, 255]), half([255, 0, 0])])
  return new Bun.Image(
    Buffer.concat([header, ...Array<Buffer>(HEIGHT).fill(row)]),
  )
}

/** Adds what a camera writes: that the photo is to be turned to the right, and
 * where it was taken. */
function withExif(jpeg: Uint8Array) {
  const exif = Buffer.concat([
    Buffer.from('Exif\0\0'),
    Buffer.from(
      '4d4d002a00000008' + // Big endian, the first list is at 8.
        '0002' +
        '0112000300000001' + // Orientation 6.
        '00060000' +
        '8825000400000001' + // The list about the place is at 38.
        '00000026' +
        '00000000' +
        '0001' +
        '0001000200000002' + // North.
        '4e000000' +
        '00000000',
      'hex',
    ),
    Buffer.from('Taken at home'),
  ])
  const segment = Buffer.from([0xff, 0xe1, 0, 0])
  segment.writeUInt16BE(exif.length + 2, 2)
  return Buffer.concat([jpeg.subarray(0, 2), segment, exif, jpeg.subarray(2)])
}

/** The colour of the top and of the bottom, each as red, green and blue. */
async function topAndBottom(image: Uint8Array) {
  const png = Buffer.from(
    await new Bun.Image(image).resize(1, 2, { filter: 'box' }).png().bytes(),
  )
  const start = png.indexOf('IDAT') + 4
  const pixels = inflateSync(
    png.subarray(start, start + png.readUInt32BE(start - 8)),
  )
  // Each row starts with how it is stored: 0 is as it is.
  const row = pixels.length / 2
  expect([pixels[0], pixels[row]]).toEqual([0, 0])
  return [pixels.subarray(1, 4), pixels.subarray(row + 1, row + 4)].map(
    (color) => [...color].map((part) => Math.round(part / 255)),
  )
}

it('makes a photo smaller, upright and without what the camera wrote', async () => {
  const photo = withExif(await draw().jpeg().bytes())
  expect(photo.includes('Taken at home')).toBe(true)
  const small = await shrinkPhoto(photo)
  // As wide as it was high, because it was turned.
  expect(await new Bun.Image(small).metadata()).toEqual({
    width: 600,
    height: 800,
    format: 'webp',
  })
  for (const text of ['Taken at home', 'Exif', 'EXIF', 'XMP'])
    expect(Buffer.from(small).includes(text), text).toBe(false)
  // The left of the photo is on top now.
  expect(await topAndBottom(small)).toEqual([
    [1, 0, 0],
    [0, 0, 1],
  ])
})

it('leaves a small photo as large as it is', async () => {
  const photo = await draw().resize(40, 30).png().bytes()
  const small = await shrinkPhoto(photo)
  expect(await new Bun.Image(small).metadata()).toMatchObject({
    width: 40,
    height: 30,
  })
})

it('refuses what is no PNG or JPEG, whatever it is called', async () => {
  const start = (...bytes: number[]) => Buffer.from([...bytes, 1, 2, 3, 4])
  for (const file of [
    Buffer.from('GIF89a'),
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
    Buffer.from('Just text, called photo.png'),
    await draw().resize(40, 30).webp().bytes(),
    // Only the start is right.
    start(0x89, 0x50, 0x4e, 0x47),
    start(0xff, 0xd8, 0xff),
    Buffer.alloc(0),
  ]) {
    await expect(shrinkPhoto(file)).rejects.toThrow('Use a PNG or JPEG image.')
  }
})

it('refuses an image that would take too much memory', async () => {
  const photo = Buffer.from(await draw().resize(40, 30).png().bytes())
  // The size it claims to have.
  photo.writeUInt32BE(10_000, 16)
  photo.writeUInt32BE(10_000, 20)
  photo.writeUInt32BE(crc32(photo.subarray(12, 29)), 29)
  await expect(shrinkPhoto(photo)).rejects.toThrow('50 megapixels or fewer')
})
