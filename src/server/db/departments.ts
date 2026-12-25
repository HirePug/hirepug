import { eq, sql } from 'drizzle-orm'
import { departmentNameSchema } from '#/lib/application.ts'
import type { Tx } from '#/server/db/client.ts'
import { managedList } from '#/server/db/managed-list.ts'
import { department, job, organization } from '#/server/db/schema.ts'

// Data access for the departments a team can choose from for a job. As
// everywhere, `orgId` never comes from client input.

/** What people see, for queries that left join `department`. */
export const departmentName = sql<string>`coalesce(${department.name}, '')`

/** Makes other changes to the list wait. */
async function lockDepartments(tx: Tx, orgId: string) {
  await tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, orgId))
    .for('no key update')
}

export const {
  list: listDepartments,
  lockForUse: lockDepartmentForUse,
  add: addDepartment,
  rename: renameDepartment,
  reorder: reorderDepartments,
  setArchived: setDepartmentArchived,
  remove: deleteDepartment,
} = managedList({
  table: department,
  usedIn: job,
  usedBy: job.departmentId,
  noun: 'department',
  nameSchema: departmentNameSchema,
  lock: lockDepartments,
})
