import { fakeDriver } from '#/server/drivers/dns/fake.ts'
import { systemDriver } from '#/server/drivers/dns/system.ts'
import { getEnv } from '#/server/env.ts'

/** Each returns an empty list when there is no such record, and throws when DNS
 * could not be asked. */
export type DnsDriver = {
  /** Where the CNAME record of a name points. */
  cname: (name: string) => Promise<string[]>
  /** The values of its TXT records. */
  txt: (name: string) => Promise<string[]>
}

export const getDnsDriver = (): DnsDriver =>
  getEnv().DNS_DRIVER === 'fake' ? fakeDriver : systemDriver
