import { expect, it } from 'vitest'
import { drawAvatar } from '#/server/avatar.ts'

it('always draws the same face for an id, and many different ones', () => {
  const ids = Array.from({ length: 1000 }, () => crypto.randomUUID())
  const faces = ids.map(drawAvatar)
  expect(ids.map(drawAvatar)).toEqual(faces)
  expect(new Set(faces).size).toBeGreaterThanOrEqual(100)
})
