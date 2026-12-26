import { and, eq, sql } from 'drizzle-orm'
import { addressSchema, noAddress } from '#/lib/address.ts'
import { locationNameSchema } from '#/lib/application.ts'
import { getDb } from '#/server/db/client.ts'
import { managedList } from '#/server/db/managed-list.ts'
import { job, location } from '#/server/db/schema.ts'

// Data access for the locations a team can choose from for a job. As
// everywhere, `orgId` never comes from client input.

/** What people see, for queries that left join `location`. */
export const locationName = sql<string>`coalesce(${location.name}, '')`

export const addressColumns = {
  address: location.address,
  postalCode: location.postalCode,
  city: location.city,
  region: location.region,
  countryCode: location.countryCode,
}

const locations = managedList({
  table: location,
  usedIn: job,
  usedBy: job.locationId,
  noun: 'location',
  nameSchema: locationNameSchema,
})

export const {
  lockForUse: lockLocationForUse,
  rename: renameLocation,
  reorder: reorderLocations,
  setArchived: setLocationArchived,
  remove: deleteLocation,
} = locations

/** All locations, in order, the archived ones last, with their addresses. */
export async function listLocations(orgId: string) {
  const [items, rows] = await Promise.all([
    locations.list(orgId),
    getDb()
      .select({ id: location.id, address: addressColumns })
      .from(location)
      .where(eq(location.organizationId, orgId)),
  ])
  const addresses = new Map(rows.map((row) => [row.id, row.address]))
  return items.map((item) => ({
    ...item,
    // Missing for one that was added or deleted between the two queries.
    address: addresses.get(item.id) ?? noAddress,
  }))
}

function checkAddress(input: Record<string, string>) {
  const parsed = addressSchema.safeParse(input)
  if (!parsed.success) throw new Error(parsed.error.issues[0]!.message)
  return parsed.data
}

/** Adds one at the end. Undoing a deletion says its place and address too. */
export async function addLocation(
  orgId: string,
  input: {
    name: string
    index?: number
    archived?: boolean
    address?: Record<string, string>
  },
) {
  return locations.add(orgId, {
    ...input,
    address: input.address && checkAddress(input.address),
  })
}

export async function saveLocationAddress(
  orgId: string,
  id: string,
  input: Record<string, string>,
) {
  const rows = await getDb()
    .update(location)
    .set(checkAddress(input))
    .where(and(eq(location.id, id), eq(location.organizationId, orgId)))
    .returning({ id: location.id })
  if (rows.length === 0)
    throw new Error('This location does not exist any more.')
}
