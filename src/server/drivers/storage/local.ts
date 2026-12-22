import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'
import type { StorageDriver } from '#/server/drivers/storage/index.ts'
import { getEnv } from '#/server/env.ts'

function pathFor(key: string): string {
  const root = resolve(getEnv().STORAGE_LOCAL_PATH)
  const path = resolve(root, key)
  if (!path.startsWith(root + sep)) throw new Error('Invalid storage key')
  return path
}

export const localDriver: StorageDriver = {
  async put(key, body) {
    const path = pathFor(key)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, body)
  },
  async get(key) {
    try {
      return new Uint8Array(await readFile(pathFor(key)))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  },
  async delete(key) {
    await rm(pathFor(key), { force: true })
  },
}
