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

/** Everything up to a place in the list, or only what is about one application. */
export const whatToReadSchema = z.object({
  upTo: placeSchema,
  applicationId: z.uuid().optional(),
})
export type WhatToRead = z.output<typeof whatToReadSchema>
