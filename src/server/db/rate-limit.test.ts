import { beforeEach, expect, it } from 'vitest'
import { getDb } from '#/server/db/client.ts'
import {
  allowPhotoUpload,
  allowRefusedDomain,
  allowVideoSave,
} from '#/server/db/rate-limit.ts'
import { applicationAttempt } from '#/server/db/schema.ts'

beforeEach(async () => {
  await getDb().delete(applicationAttempt)
})

it.each([
  ['50 photos', allowPhotoUpload, allowVideoSave, 50],
  ['20 videos', allowVideoSave, allowPhotoUpload, 20],
  ['100 refused hostnames', allowRefusedDomain, allowPhotoUpload, 100],
])(
  'allows %s per person or address in ten minutes',
  async (_, allow, allowOther, max) => {
    const results = await Promise.all(
      Array.from({ length: max + 2 }, () => allow('ann')),
    )
    expect(results.filter(Boolean)).toHaveLength(max)
    expect(await allow('bo')).toBe(true)
    expect(await allowOther('ann')).toBe(true)

    await getDb()
      .update(applicationAttempt)
      .set({ createdAt: new Date(Date.now() - 11 * 60_000) })
    expect(await allow('ann')).toBe(true)
  },
)
