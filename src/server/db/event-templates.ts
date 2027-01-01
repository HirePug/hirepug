import { isDeepStrictEqual } from 'node:util'
import { and, eq, sql } from 'drizzle-orm'
import { QueryBuilder } from 'drizzle-orm/pg-core'
import { eventTemplateNameSchema } from '#/lib/application.ts'
import {
  defaultEventTemplates,
  eventTemplateChanged,
} from '#/lib/interviews.ts'
import type { EventTemplateDetails } from '#/lib/interviews.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { managedList } from '#/server/db/managed-list.ts'
import { eventTemplate, organization, stage } from '#/server/db/schema.ts'

// Data access for the event templates a team can choose from for a stage. As
// everywhere, `orgId` never comes from client input.

const query = new QueryBuilder({ casing: 'snake_case' })

/** The stages of all jobs and the default stages, one row each. */
export const eventTemplateUse = query
  .select({
    organizationId: stage.organizationId,
    eventTemplateId: stage.eventTemplateId,
  })
  .from(stage)
  .unionAll(
    query
      .select({
        organizationId: organization.id,
        eventTemplateId: sql<
          string | null
        >`(default_stage->>'eventTemplateId')::uuid`,
      })
      .from(organization)
      .innerJoin(
        sql`jsonb_array_elements(${organization.defaultStages}) as default_stage`,
        sql`true`,
      ),
  )
  .as('event_template_use')

/** Makes other changes to the list wait. The first call for an organization adds
 * the default event templates. */
async function lockEventTemplates(tx: Tx, orgId: string) {
  const [org] = await tx
    .select({ added: organization.eventTemplatesAdded })
    .from(organization)
    .where(eq(organization.id, orgId))
    .for('no key update')
  if (!org || org.added) return
  await tx.insert(eventTemplate).values(
    defaultEventTemplates.map((values, position) => ({
      ...values,
      organizationId: orgId,
      position,
    })),
  )
  await tx
    .update(organization)
    .set({ eventTemplatesAdded: true })
    .where(eq(organization.id, orgId))
}

const eventTemplates = managedList({
  table: eventTemplate,
  usedIn: eventTemplateUse,
  usedBy: eventTemplateUse.eventTemplateId,
  noun: 'event template',
  nameSchema: eventTemplateNameSchema,
  lock: lockEventTemplates,
})

export const {
  lockForUse: lockEventTemplateForUse,
  add: addEventTemplate,
  rename: renameEventTemplate,
  reorder: reorderEventTemplates,
  setArchived: setEventTemplateArchived,
  remove: deleteEventTemplate,
} = eventTemplates

/** What a new interview gets from one. */
export const eventTemplateColumns = {
  durationMinutes: eventTemplate.durationMinutes,
  locationType: eventTemplate.locationType,
  location: eventTemplate.location,
  instructions: eventTemplate.instructions,
  includeCandidate: eventTemplate.includeCandidate,
}

/** All event templates, in order, the archived ones last, with their details. */
export async function listEventTemplates(orgId: string) {
  const [org] = await getDb()
    .select({ added: organization.eventTemplatesAdded })
    .from(organization)
    .where(eq(organization.id, orgId))
  if (!org?.added) {
    await getDb().transaction((tx) => lockEventTemplates(tx, orgId))
  }
  const [items, rows] = await Promise.all([
    eventTemplates.list(orgId),
    getDb()
      .select({ id: eventTemplate.id, details: eventTemplateColumns })
      .from(eventTemplate)
      .where(eq(eventTemplate.organizationId, orgId)),
  ])
  const details = new Map(rows.map((row) => [row.id, row.details]))
  return items.flatMap((item) => {
    const found = details.get(item.id)
    // Missing for one that was added or deleted between the two queries.
    return found ? { ...item, details: found } : []
  })
}

/** `original` is what the change was made to. */
export const saveEventTemplateDetails = (
  orgId: string,
  id: string,
  details: EventTemplateDetails,
  original: EventTemplateDetails,
) =>
  getDb().transaction(async (tx) => {
    const isIt = and(
      eq(eventTemplate.id, id),
      eq(eventTemplate.organizationId, orgId),
    )
    const [found] = await tx
      .select(eventTemplateColumns)
      .from(eventTemplate)
      .where(isIt)
      .for('no key update')
    if (!found) throw new Error('This event template does not exist any more.')
    if (!isDeepStrictEqual(found, original)) {
      throw new Error(eventTemplateChanged)
    }
    await tx.update(eventTemplate).set(details).where(isIt)
  })
