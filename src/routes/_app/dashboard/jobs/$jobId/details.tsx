import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useContext, useRef } from 'react'
import { toast } from 'sonner'
import { useRefusalToast } from '#/components/actions.tsx'
import { errorMessage } from '#/components/form.tsx'
import { JobForm, LostReopeningContext } from '#/components/job-form.tsx'
import { keepOpen } from '#/components/problem-page.tsx'
import { departmentsQuery } from '#/lib/functions/departments.ts'
import { locationsQuery } from '#/lib/functions/locations.ts'
import { jobQuery, jobsKey, updateJob } from '#/lib/functions/jobs.ts'
import { closingMoment, jobChanged, noClosingDate } from '#/lib/jobs.ts'
import type { ClosingFields, JobInput } from '#/lib/jobs.ts'

export const Route = createFileRoute('/_app/dashboard/jobs/$jobId/details')({
  // The form keeps the values it starts with, so wait for the newest ones
  // instead of showing what the router or the query cache remembers.
  loader: {
    staleReloadMode: 'blocking',
    handler: async ({ context, params, cause }) => {
      await Promise.all([
        context.queryClient
          .fetchQuery(jobQuery(params.jobId))
          .catch(keepOpen(cause)),
        // The form works without them too.
        context.queryClient.prefetchQuery(departmentsQuery),
        context.queryClient.prefetchQuery(locationsQuery),
      ])
    },
  },
  component: JobDetails,
})

function JobDetails() {
  const { jobId } = Route.useParams()
  // Duplicating opens another job on this same page.
  return <DetailsForm key={jobId} jobId={jobId} />
}

function DetailsForm({ jobId }: { jobId: string }) {
  const { data: job } = useSuspenseQuery(jobQuery(jobId))
  const original = useRef<JobInput>(job)
  const queryClient = useQueryClient()
  const orRefused = useRefusalToast()
  const lostReopening = useContext(LostReopeningContext)

  return (
    <JobForm
      job={job}
      department={job.department}
      location={job.location}
      status={job.status}
      isSample={job.isSample}
      submitLabel="Save changes"
      onSubmit={async (data, { saved, startedFrom }) => {
        const save = (input: JobInput, closing: ClosingFields) =>
          orRefused(
            updateJob({
              data: {
                jobId,
                job: input,
                // The form follows a closing date that is removed.
                original: { ...original.current, ...closing },
              },
            }),
          )
        try {
          original.current = await save(data, startedFrom)
        } catch (error) {
          // The viewer's own "Reopen job" can have removed the closing date.
          if (
            errorMessage(error) !== jobChanged ||
            !lostReopening ||
            closingMoment(startedFrom)?.getTime() !== lostReopening.getTime()
          )
            throw error
          const isUntouched =
            job.closingDate &&
            closingMoment(data)?.getTime() === lostReopening.getTime()
          original.current = await save(
            isUntouched ? { ...data, ...noClosingDate } : data,
            noClosingDate,
          )
          // The form follows, also when the reload fails.
          if (isUntouched)
            queryClient.setQueryData(
              jobQuery(jobId).queryKey,
              (found) =>
                found && { ...found, ...noClosingDate, closesAt: null },
            )
        }
        saved()
        await queryClient.invalidateQueries({ queryKey: jobsKey })
        toast.success('Changes saved')
      }}
    />
  )
}
