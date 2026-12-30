import { z } from 'zod'

/** The largest number that is shown. */
export const MAX_UNREAD = 99

/** The last one of a list, to go on after it. */
export const afterSchema = z.object({ createdAt: z.date(), id: z.uuid() })
export type After = z.output<typeof afterSchema>
