import { createFileRoute, redirect } from '@tanstack/react-router'
import { viewerQuery } from '#/lib/functions/session.ts'

export const Route = createFileRoute('/')({
  beforeLoad: async ({ context }) => {
    const viewer = await context.queryClient.ensureQueryData(viewerQuery)
    throw redirect({ to: viewer ? '/dashboard' : '/sign-in' })
  },
})
