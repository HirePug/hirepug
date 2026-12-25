import { queryOptions } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { requireAdmin, requireMember } from '#/lib/middleware.ts'
import * as departments from '#/server/db/departments.ts'

const departmentId = z.uuid()
const index = z.int().min(0).optional()

/** Everyone can edit jobs, so everyone can read the departments. */
export const listDepartments = createServerFn()
  .middleware([requireMember])
  .handler(({ context }) => departments.listDepartments(context.orgId))

export const departmentsQuery = queryOptions({
  // Saving a job changes the counts.
  queryKey: [...jobsKey, 'departments'],
  queryFn: () => listDepartments(),
  // Saving a job waits for the new list, and works without it.
  retry: 1,
})

export const addDepartment = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  // The data layer checks the name, for a message people can read.
  .validator(
    z.object({ name: z.string(), index, archived: z.boolean().optional() }),
  )
  .handler(({ data, context }) =>
    departments.addDepartment(context.orgId, data),
  )

/** For the job form: everyone can add to the end, and nothing else. */
export const addDepartmentForJob = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(z.object({ name: z.string() }))
  .handler(({ data, context }) =>
    departments.addDepartment(context.orgId, data),
  )

export const renameDepartment = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ departmentId, name: z.string() }))
  .handler(({ data, context }) =>
    departments.renameDepartment(context.orgId, data.departmentId, data.name),
  )

export const reorderDepartments = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ ids: z.array(departmentId) }))
  .handler(({ data, context }) =>
    departments.reorderDepartments(context.orgId, data.ids),
  )

export const archiveDepartment = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ departmentId, archived: z.boolean(), index }))
  .handler(({ data, context }) =>
    departments.setDepartmentArchived(
      context.orgId,
      data.departmentId,
      data.archived,
      data.index,
    ),
  )

export const deleteDepartment = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ departmentId }))
  .handler(({ data, context }) =>
    departments.deleteDepartment(context.orgId, data.departmentId),
  )
