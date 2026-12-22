import { sql } from 'drizzle-orm'
import { fromDrizzle } from 'pg-boss'
import type { Job, PgBoss } from 'pg-boss'
import type { Tx } from '#/server/db/client.ts'
import { getStorageDriver } from '#/server/drivers/storage/index.ts'
import { logError } from '#/server/log-error.ts'
import { getBoss } from '#/server/runtime.ts'

const QUEUE = 'delete-files'
const BATCH = 500

export async function createFileQueue(boss: PgBoss): Promise<void> {
  await boss.createQueue(QUEUE, {
    // Waits a minute, then doubles: about 17 hours in total. Nothing else
    // knows about these files anymore, so give the storage time to recover.
    retryLimit: 10,
    retryDelay: 60,
    retryBackoff: true,
  })
}

export async function registerFileWorker(boss: PgBoss): Promise<void> {
  await boss.work(QUEUE, async (jobs: Job<{ keys: string[] }>[]) => {
    for (const { data } of jobs) {
      try {
        // Deleting a file again does nothing, so a retry can start over.
        for (const key of data.keys) await getStorageDriver().delete(key)
      } catch (error) {
        logError('[storage] could not delete files:', error)
        throw error
      }
    }
  })
}

/** Deletes files from the storage once the transaction has succeeded. */
export async function deleteFiles(tx: Tx, keys: string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += BATCH) {
    await getBoss().send(
      QUEUE,
      { keys: keys.slice(i, i + BATCH) },
      { db: fromDrizzle(tx, sql) },
    )
  }
}
