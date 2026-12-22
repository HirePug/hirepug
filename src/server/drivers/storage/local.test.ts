import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { localDriver } from './local.ts'

let root: string

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'hirepug-'))
  vi.stubEnv('STORAGE_LOCAL_PATH', join(root, 'uploads'))
})
afterAll(() => rm(root, { recursive: true }))

it('stores, reads and deletes a file', async () => {
  await localDriver.put('org/logo.png', new Uint8Array([1, 2, 3]))
  expect(await localDriver.get('org/logo.png')).toEqual(
    new Uint8Array([1, 2, 3]),
  )
  await localDriver.delete('org/logo.png')
  expect(await localDriver.get('org/logo.png')).toBeNull()
})

it('refuses keys that leave the upload folder', async () => {
  const body = new Uint8Array([1])
  await expect(localDriver.put('../evil', body)).rejects.toThrow('Invalid')
  await expect(localDriver.get('/etc/passwd')).rejects.toThrow('Invalid')
  await expect(localDriver.put('../uploads-2/x', body)).rejects.toThrow(
    'Invalid',
  )
})
