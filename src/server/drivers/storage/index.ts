import { localDriver } from '#/server/drivers/storage/local.ts'
import { s3Driver } from '#/server/drivers/storage/s3.ts'
import { getEnv } from '#/server/env.ts'

export type StorageDriver = {
  put: (key: string, body: Uint8Array) => Promise<void>
  /** Returns null when there is no file with this key. */
  get: (key: string) => Promise<Uint8Array<ArrayBuffer> | null>
  delete: (key: string) => Promise<void>
  /** A short-lived link straight to the file, if the storage supports that. */
  signedUrl?: (
    key: string,
    headers: { contentType: string; contentDisposition: string },
  ) => string
}

export function getStorageDriver(): StorageDriver {
  return getEnv().STORAGE_DRIVER === 's3' ? s3Driver : localDriver
}
