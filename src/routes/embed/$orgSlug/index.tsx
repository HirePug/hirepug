import { Link, createFileRoute } from '@tanstack/react-router'
import { JobList, PoweredBy } from '#/components/careers.tsx'
import { FailedCard } from '#/components/problem-page.tsx'
import { getCareersPage } from '#/lib/functions/careers.ts'

export const Route = createFileRoute('/embed/$orgSlug/')({
  // Not taken from the parent route, which keeps the jobs it started with.
  loader: {
    staleReloadMode: 'blocking',
    handler: ({ params }) => getCareersPage({ data: params }),
  },
  head: ({ loaderData }) =>
    loaderData
      ? {
          meta: [{ title: `Jobs at ${loaderData.organization.name}` }],
          links: [{ rel: 'canonical', href: loaderData.url }],
        }
      : {},
  codeSplitGroupings: [['component']],
  component: EmbeddedList,
  errorComponent: FailedCard,
})

function EmbeddedList() {
  const { organization, jobs, departments, locations } = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  return (
    <>
      <h1 className="sr-only">Jobs at {organization.name}</h1>
      <JobList
        jobs={jobs}
        departments={departments}
        locations={locations}
        filters={search}
        groupBy={search['group-by']}
        compact={search.layout === 'compact'}
        footer={organization.showPoweredBy && <PoweredBy />}
        onFilter={(changes) =>
          navigate({
            search: (previous) => ({ ...previous, ...changes }),
            replace: true,
          })
        }
        renderLink={(job, props) =>
          // Older snippets ask for a new tab themselves.
          organization.embedOpen === 'page' || search.open === 'new-tab' ? (
            <a href={job.url} target="_blank" rel="noopener" {...props} />
          ) : (
            <Link
              to="/embed/$orgSlug/$jobSlug"
              params={{ orgSlug: organization.slug, jobSlug: job.slug }}
              search={(previous) => previous}
              {...props}
            />
          )
        }
      />
    </>
  )
}
