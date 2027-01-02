import { createFileRoute, notFound } from '@tanstack/react-router'
import { CompanyNotFoundPage } from '#/components/problem-page.tsx'
import { getCompanyName } from '#/lib/functions/careers.ts'

/** Addresses with more parts than any careers page has. */
export const Route = createFileRoute('/jobs/$orgSlug/$')({
  loader: async ({ params: { orgSlug } }) => {
    throw notFound({
      // Without a name, the page has no way to the company's jobs.
      data: await getCompanyName({ data: { orgSlug } }).catch(() => undefined),
    })
  },
  notFoundComponent: CompanyNotFoundPage,
})
