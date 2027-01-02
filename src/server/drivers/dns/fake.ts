import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { DnsDriver } from '#/server/drivers/dns/index.ts'
import { getEnv } from '#/server/env.ts'

const recordsSchema = z.record(
  z.string(),
  z.object({
    cname: z.array(z.string()).default([]),
    txt: z.array(z.string()).default([]),
    fails: z.boolean().default(false),
  }),
)

/** Reads the records from a file, for tests on localhost. Without the file, no
 * name has any. `fails` is as if DNS did not answer. */
async function lookUp(name: string) {
  const file = join(getEnv().STORAGE_LOCAL_PATH, 'dns.json')
  const text = await readFile(file, 'utf8').catch(() => '{}')
  const found = recordsSchema.parse(JSON.parse(text))[name]
  if (found?.fails) throw new Error(`The fake DNS fails for ${name}.`)
  return found
}

export const fakeDriver: DnsDriver = {
  cname: async (name) => (await lookUp(name))?.cname ?? [],
  txt: async (name) => (await lookUp(name))?.txt ?? [],
}
