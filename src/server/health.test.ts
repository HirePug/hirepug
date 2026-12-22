import { Pool } from 'pg'
import { expect, it } from 'vitest'
import { isDbReachable } from './health.ts'

it('reports an unreachable database instead of throwing', async () => {
  const pool = new Pool({ connectionString: 'postgres://x:x@127.0.0.1:1/x' })
  expect(await isDbReachable(pool)).toBe(false)
  await pool.end()
})
