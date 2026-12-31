import { z } from 'zod'

/** The largest number that is shown. */
export const MAX_UNREAD = 99

export const shownNumber = (count: number) =>
  count > MAX_UNREAD ? `${MAX_UNREAD}+` : String(count)

/** Where one is in the list, which goes from new to old. */
export const placeSchema = z.object({
  createdAt: z.iso.datetime(),
  id: z.uuid(),
})
export type Place = z.output<typeof placeSchema>

export const placeOf = (item: { createdAt: Date; id: string }): Place => ({
  createdAt: item.createdAt.toISOString(),
  id: item.id,
})

export const whatToReadSchema = z.union([
  z.object({ applicationId: z.uuid() }),
  z.object({ upTo: placeSchema }),
])
export type WhatToRead = z.output<typeof whatToReadSchema>
