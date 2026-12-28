import { useQueryClient } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { toast } from 'sonner'
import { BackIcon } from '#/components/icons.tsx'
import { JobForm, newJob } from '#/components/job-form.tsx'
import { PageTitle } from '#/components/page.tsx'
import { departmentsQuery } from '#/lib/functions/departments.ts'
import { createJob, jobsKey } from '#/lib/functions/jobs.ts'
import { locationsQuery } from '#/lib/functions/locations.ts'

export const Route = createFileRoute('/_app/dashboard/jobs/new')({
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.prefetchQuery(departmentsQuery),
      context.queryClient.prefetchQuery(locationsQuery),
    ]),
  head: () => ({ meta: [{ title: 'New job · HirePug' }] }),
  component: NewJob,
})

function NewJob() {
  const navigate = Route.useNavigate()
  const queryClient = useQueryClient()
  return (
    <>
      <div className="flex flex-col gap-1">
        <Link
          to="/dashboard/jobs"
          className="flex min-h-11 items-center gap-1.5 self-start font-semibold text-link hover:text-primary"
        >
          <BackIcon />
          All jobs
        </Link>
        <PageTitle>New job</PageTitle>
      </div>
      <JobForm
        job={newJob}
        submitLabel="Save draft"
        onSubmit={async (data, { saved, isOpen }) => {
          const jobId = await createJob({ data })
          saved()
          await queryClient.invalidateQueries({ queryKey: jobsKey })
          toast.success('Draft saved')
          // They did not wait, and may be typing elsewhere by now.
          if (!isOpen()) return
          await navigate({
            to: '/dashboard/jobs/$jobId/details',
            params: { jobId },
          })
        }}
      />
    </>
  )
}
