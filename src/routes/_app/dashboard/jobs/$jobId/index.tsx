import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_app/dashboard/jobs/$jobId/')({
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/dashboard/jobs/$jobId/details', params })
  },
})
