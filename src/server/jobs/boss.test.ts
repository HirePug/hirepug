import { expect, it, vi } from 'vitest'
import { startBoss, stopBoss } from './boss.ts'

const calls = vi.hoisted((): string[] => [])

vi.mock('pg-boss', () => {
  let created = 0
  return {
    PgBoss: class {
      id = ++created
      on() {}
      async start() {
        calls.push(`start ${this.id}`)
      }
      async stop() {
        calls.push(`stop ${this.id}`)
      }
      async createQueue() {}
      async updateQueue() {}
      async work() {}
      async schedule() {}
      async send() {}
    },
  }
})

it('stops the previous worker before starting a new one', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  await startBoss()
  await startBoss()
  await stopBoss()
  expect(calls).toEqual(['start 1', 'stop 1', 'start 2', 'stop 2'])
})
