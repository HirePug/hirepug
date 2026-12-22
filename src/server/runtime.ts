import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { Pool } from 'pg'
import type { PgBoss } from 'pg-boss'

type Runtime = {
  pool?: Pool
  db?: NodePgDatabase
  boss?: PgBoss
  workerRunning?: boolean
}

// Nitro bundles the startup plugin and the app separately, so module-level
// state would exist twice. One object on globalThis is shared by both.
const holder = globalThis as typeof globalThis & { __hirepug?: Runtime }

export const runtime: Runtime = (holder.__hirepug ??= {})

export function getBoss(): PgBoss {
  if (!runtime.boss) throw new Error('The job queue has not started yet')
  return runtime.boss
}
