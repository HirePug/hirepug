import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { getEnv } from '#/server/env.ts'

const client = new pg.Client({ connectionString: getEnv().DATABASE_URL })
await client.connect()
try {
  // Two containers may start at once. The lock is released on disconnect.
  await client.query("select pg_advisory_lock(hashtext('hirepug:migrate'))")
  await migrate(drizzle(client), { migrationsFolder: 'drizzle' })
  console.log('[db] migrations are up to date')
} finally {
  await client.end()
}
