import { execFileSync } from 'node:child_process'
import { Client } from 'pg'

const base =
  process.env.DATABASE_URL ??
  'postgres://hirepug:hirepug@localhost:5433/hirepug'

/** The unit tests' database. TEST_DB=hirepug_test_x gives a run its own, so
 * two runs at once don't reset each other's. */
export const testDatabase = process.env.TEST_DB ?? 'hirepug_test'

/** The connection string for another database on the configured server. */
export function databaseUrl(name: string): string {
  const url = new URL(base)
  url.pathname = `/${name}`
  return url.href
}

/** Drops and recreates a test database, without any tables. */
export async function createDatabase(url: string): Promise<void> {
  const name = new URL(url).pathname.slice(1)
  if (!/^hirepug_(test|e2e)[a-z_]*$/.test(name)) {
    throw new Error(`Refusing to drop "${name}": not a test database`)
  }
  const admin = new Client({ connectionString: databaseUrl('postgres') })
  await admin.connect()
  await admin.query(`drop database if exists ${name} with (force)`)
  await admin.query(`create database ${name}`)
  await admin.end()
}

/** Drops and recreates a test database, then applies all migrations. */
export async function resetDatabase(url: string): Promise<void> {
  await createDatabase(url)
  execFileSync('bun', ['src/server/db/migrate.ts'], {
    env: { ...process.env, DATABASE_URL: url },
  })
}
