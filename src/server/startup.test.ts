import { expect, it, vi } from 'vitest'
import { stopBoss } from './jobs/boss.ts'
import startup from './startup.ts'

vi.mock('./env.ts')
vi.mock('./jobs/boss.ts', () => ({
  startBoss: vi.fn(async () => {}),
  stopBoss: vi.fn(async () => {}),
}))

it('stops taking jobs as soon as shutdown begins', () => {
  const hook = vi.fn()
  startup({ hooks: { hook } } as unknown as Parameters<typeof startup>[0])
  const shutdown = hook.mock.calls.find(([name]) => name === 'shutdown')?.[1]
  const waitUntil = vi.fn()

  shutdown({ waitUntil })

  expect(stopBoss).toHaveBeenCalledOnce()
  expect(waitUntil).toHaveBeenCalledOnce()
})
