import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { ManagedList } from '#/components/managed-list.tsx'
import { Questions, Section } from '#/components/page.tsx'
import { keepOpen } from '#/components/problem-page.tsx'
import { departmentNameSchema } from '#/lib/application.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { organizationSettingsQuery } from '#/lib/functions/organization.ts'
import {
  addDepartment,
  archiveDepartment,
  deleteDepartment,
  departmentsQuery,
  renameDepartment,
  reorderDepartments,
} from '#/lib/functions/departments.ts'

export const Route = createFileRoute('/_app/settings/departments')({
  loader: ({ context: { queryClient }, cause }) =>
    Promise.all([
      queryClient.ensureQueryData(departmentsQuery),
      // Only owners and admins may load this, which keeps members out.
      queryClient.fetchQuery(organizationSettingsQuery).catch(keepOpen(cause)),
    ]),
  head: () => ({ meta: [{ title: 'Departments · HirePug' }] }),
  component: Departments,
})

const questions: [string, string][] = [
  [
    'What happens when I rename a department?',
    'The new name shows on all its jobs, on your careers page too. A widget code that starts with this department, or a link to your careers page filtered by it, still has the old name, so copy it again.',
  ],
  [
    'What is the difference between archiving and deleting?',
    'An archived department is no longer offered when you edit a job, but stays on the jobs that have it. You can restore it at any time. Deleting removes a department for good, so it only works when no job has it.',
  ],
  [
    'Who can add a department?',
    'Everyone on your team, while editing a job. Only owners and admins can change this list.',
  ],
]

function Departments() {
  const { data: departments } = useSuspenseQuery(departmentsQuery)
  return (
    // A wrapper, so the section counts as the first and has no line above.
    <div>
      <Section
        title="Departments"
        description="Visitors see the departments of open jobs on your careers page, in this order. Changes are saved as you make them."
      >
        <ManagedList
          // Jobs show the names too.
          queryKey={jobsKey}
          items={departments}
          noun="department"
          placeholder="For example, Customer support"
          nameSchema={departmentNameSchema}
          empty={{
            title: 'No departments yet',
            text: 'Jobs work without one. You can also add departments while you edit a job.',
          }}
          add={(data) => addDepartment({ data })}
          rename={(departmentId, name) =>
            renameDepartment({ data: { departmentId, name } })
          }
          reorder={(ids) => reorderDepartments({ data: { ids } })}
          archive={(departmentId, archived, index) =>
            archiveDepartment({ data: { departmentId, archived, index } })
          }
          remove={(departmentId) =>
            deleteDepartment({ data: { departmentId } })
          }
        />
      </Section>
      <Questions questions={questions} />
    </div>
  )
}
