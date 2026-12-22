import type { Pool } from 'pg'
import { getPool } from '#/server/db/client.ts'
import { getEnv } from '#/server/env.ts'
import { runtime } from '#/server/runtime.ts'

export async function isDbReachable(pool: Pool): Promise<boolean> {
  try {
    await pool.query('select 1')
    return true
  } catch {
    return false
  }
}

export async function getHealth() {
  const db = await isDbReachable(getPool())
  const worker =
    getEnv().WORKER_MODE === 'off'
      ? 'off'
      : runtime.workerRunning
        ? 'running'
        : 'starting'
  return {
    status: db ? 'ok' : 'error',
    db: db ? 'ok' : 'unreachable',
    worker,
  }
}
