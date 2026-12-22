import type { StorageDriver } from '#/server/drivers/storage/index.ts'
import { getEnv } from '#/server/env.ts'

// Bun's built-in client works with any S3-compatible storage.
let client: Bun.S3Client | undefined

function getClient() {
  const env = getEnv()
  return (client ??= new Bun.S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    bucket: env.S3_BUCKET,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
  }))
}

export const s3Driver: StorageDriver = {
  async put(key, body) {
    await getClient().write(key, body)
  },
  async get(key) {
    try {
      return new Uint8Array(await getClient().file(key).arrayBuffer())
    } catch (error) {
      if ((error as { code?: string }).code === 'NoSuchKey') return null
      throw error
    }
  },
  async delete(key) {
    await getClient().delete(key)
  },
  signedUrl: (key, { contentType, contentDisposition }) =>
    getClient().presign(key, {
      expiresIn: 60,
      type: contentType,
      contentDisposition,
    }),
}
