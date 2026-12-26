import { createFileRoute } from '@tanstack/react-router'

/** The job's route sends everyone on to a tab. */
export const Route = createFileRoute('/_app/dashboard/jobs/$jobId/')()
