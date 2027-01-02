import { Resolver } from 'node:dns/promises'
import type { DnsDriver } from '#/server/drivers/dns/index.ts'

// A new one each time, because a resolver can remember its answers. Someone who
// waits for the result gets it after about ten seconds at most.
const resolver = () => new Resolver({ timeout: 3000, tries: 2 })

const noRecord = (error: NodeJS.ErrnoException) => {
  if (error.code === 'ENODATA' || error.code === 'ENOTFOUND') return []
  throw error
}

export const systemDriver: DnsDriver = {
  cname: (name) => resolver().resolveCname(name).catch(noRecord),
  txt: async (name) => {
    const records = await resolver().resolveTxt(name).catch(noRecord)
    // DNS cuts a long value into parts.
    return records.map((parts) => parts.join(''))
  },
}
