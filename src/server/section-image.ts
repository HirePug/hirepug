import { detectImage } from '#/lib/image-type.ts'
import { wrongPhotoType } from '#/lib/page-sections.ts'
import { addPhoto } from '#/server/db/page-sections.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import { getStorageDriver } from '#/server/drivers/storage/index.ts'

/** Of a decoded image, which takes 4 bytes for each. */
const MAX_PIXELS = 50_000_000

/** A smaller copy of a photo: upright, and without what the file says about it,
 * such as where it was taken. Only the colour profile stays. */
export async function shrinkPhoto(
  photo: Uint8Array,
  longestSide = 800,
): Promise<Uint8Array> {
  if (!detectImage(photo)) throw new Error(wrongPhotoType)
  try {
    return await new Bun.Image(photo, { maxPixels: MAX_PIXELS })
      .resize(longestSide, longestSide, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 80 })
      .bytes()
  } catch (error) {
    const isTooLarge =
      error instanceof Error &&
      'code' in error &&
      error.code === 'ERR_IMAGE_TOO_MANY_PIXELS'
    throw new Error(
      isTooLarge
        ? 'The image must have 50 megapixels or fewer.'
        : wrongPhotoType,
    )
  }
}

/** Stores a smaller copy. Returns its id, for the section that gets it. */
export const storePhoto = async (viewer: Viewer, photo: Uint8Array) =>
  storeSmallPhoto(viewer, await shrinkPhoto(photo))

/** The same for what `shrinkPhoto` made. */
export async function storeSmallPhoto(viewer: Viewer, small: Uint8Array) {
  const id = crypto.randomUUID()
  // First, so that `deleteLeftoverFiles` finds it if HirePug stops halfway.
  const key = await addPhoto(viewer, id, small.byteLength)
  await getStorageDriver().put(key, small)
  return id
}
