import { ilike } from 'drizzle-orm'
import type { Column, SQL } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { getEnv } from '#/server/env.ts'
import { runtime } from '#/server/runtime.ts'

export function getPool(): Pool {
  if (!runtime.pool) {
    runtime.pool = new Pool({
      connectionString: getEnv().DATABASE_URL,
      connectionTimeoutMillis: 3000,
    })
    // Without a listener, Postgres restarting would crash the process.
    runtime.pool.on('error', (error) =>
      console.error('[db] idle connection lost:', error.message),
    )
  }
  return runtime.pool
}

export function getDb(): NodePgDatabase {
  return (runtime.db ??= drizzle(getPool(), { casing: 'snake_case' }))
}

/** What `transaction` passes to its callback. */
export type Tx = Parameters<Parameters<NodePgDatabase['transaction']>[0]>[0]

/** Whether a column contains a text, ignoring case. */
export const contains = (column: Column | SQL, text: string) =>
  ilike(column, `%${text.replace(/[\\%_]/g, '\\$&')}%`)
