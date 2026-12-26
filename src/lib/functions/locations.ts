import { queryOptions } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { requireAdmin, requireMember } from '#/lib/middleware.ts'
import * as locations from '#/server/db/locations.ts'

const locationId = z.uuid()
const address = z.record(z.string(), z.string())
const index = z.int().min(0).optional()

/** Everyone can edit jobs, so everyone can read the locations. */
export const listLocations = createServerFn()
  .middleware([requireMember])
  .handler(({ context }) => locations.listLocations(context.orgId))

export const locationsQuery = queryOptions({
  // Saving a job changes the counts.
  queryKey: [...jobsKey, 'locations'],
  queryFn: () => listLocations(),
  // Saving a job waits for the new list, and works without it.
  retry: 1,
})

export const addLocation = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  // The data layer checks the texts, for a message people can read.
  .validator(
    z.object({
      name: z.string(),
      index,
      archived: z.boolean().optional(),
      address: address.optional(),
    }),
  )
  .handler(({ data, context }) => locations.addLocation(context.orgId, data))

/** For the job form: everyone can add to the end, and nothing else. */
export const addLocationForJob = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(z.object({ name: z.string() }))
  .handler(({ data, context }) => locations.addLocation(context.orgId, data))

export const renameLocation = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ locationId, name: z.string() }))
  .handler(({ data, context }) =>
    locations.renameLocation(context.orgId, data.locationId, data.name),
  )

export const saveLocationAddress = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ locationId, address }))
  .handler(({ data, context }) =>
    locations.saveLocationAddress(context.orgId, data.locationId, data.address),
  )

export const reorderLocations = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ ids: z.array(locationId) }))
  .handler(({ data, context }) =>
    locations.reorderLocations(context.orgId, data.ids),
  )

export const archiveLocation = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ locationId, archived: z.boolean(), index }))
  .handler(({ data, context }) =>
    locations.setLocationArchived(
      context.orgId,
      data.locationId,
      data.archived,
      data.index,
    ),
  )

export const deleteLocation = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ locationId }))
  .handler(({ data, context }) =>
    locations.deleteLocation(context.orgId, data.locationId),
  )
