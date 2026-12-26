import { sql } from 'drizzle-orm'
import { departmentNameSchema } from '#/lib/application.ts'
import { managedList } from '#/server/db/managed-list.ts'
import { department, job } from '#/server/db/schema.ts'

// Data access for the departments a team can choose from for a job. As
// everywhere, `orgId` never comes from client input.

/** What people see, for queries that left join `department`. */
export const departmentName = sql<string>`coalesce(${department.name}, '')`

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
})
