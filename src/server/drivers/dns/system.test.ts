import { Resolver } from 'node:dns/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { systemDriver } from '#/server/drivers/dns/system.ts'

afterEach(() => void vi.restoreAllMocks())

const fails = (code: string) => Object.assign(new Error(code), { code })

it('joins the parts of a long TXT value', async () => {
  vi.spyOn(Resolver.prototype, 'resolveTxt').mockResolvedValue([
    ['hirepug-', 'verification=x'],
    ['other'],
  ])
  expect(await systemDriver.txt('_hirepug.jobs.acme.com')).toEqual([
    'hirepug-verification=x',
    'other',
  ])
})

it.each(['ENODATA', 'ENOTFOUND'])('takes %s for no record', async (code) => {
  vi.spyOn(Resolver.prototype, 'resolveCname').mockRejectedValue(fails(code))
  vi.spyOn(Resolver.prototype, 'resolveTxt').mockRejectedValue(fails(code))
  expect(await systemDriver.cname('jobs.acme.com')).toEqual([])
  expect(await systemDriver.txt('jobs.acme.com')).toEqual([])
})

it.each(['ETIMEOUT', 'ESERVFAIL', 'ECONNREFUSED'])(
  'fails with %s, which says nothing about the record',
  async (code) => {
    vi.spyOn(Resolver.prototype, 'resolveCname').mockRejectedValue(fails(code))
    vi.spyOn(Resolver.prototype, 'resolveTxt').mockRejectedValue(fails(code))
    await expect(systemDriver.cname('jobs.acme.com')).rejects.toThrow(code)
    await expect(systemDriver.txt('jobs.acme.com')).rejects.toThrow(code)
  },
)
