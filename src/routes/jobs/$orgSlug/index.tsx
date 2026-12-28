import { Link, createFileRoute } from '@tanstack/react-router'
import { CareersLayout, CareersTitle, JobList } from '#/components/careers.tsx'
import { filterSearch, pageHead } from '#/lib/careers.ts'
import { FailedPage } from '#/components/problem-page.tsx'
import { getCareersPage } from '#/lib/functions/careers.ts'

export const Route = createFileRoute('/jobs/$orgSlug/')({
  validateSearch: filterSearch,
  loader: ({ params }) => getCareersPage({ data: params }),
  head: ({ loaderData }) => {
    if (!loaderData) return {}
    const { organization, intro, url } = loaderData
    return pageHead({
      title: `Jobs at ${organization.name}`,
      description: intro.slice(0, 160) || `Open jobs at ${organization.name}.`,
      url,
      siteName: organization.name,
      image: organization.logoUrl,
    })
  },
  codeSplitGroupings: [['component']],
  component: CareersPage,
  errorComponent: FailedPage,
})

function CareersPage() {
  const { organization, intro, jobs, departments, locations } =
    Route.useLoaderData()
  const navigate = Route.useNavigate()
  return (
    <CareersLayout organization={organization}>
      <CareersTitle>Jobs at {organization.name}</CareersTitle>
      {intro && (
        <p className="mt-4 text-[17px] leading-relaxed break-words whitespace-pre-line">
          {intro}
        </p>
      )}
      <div className="mt-8">
        <JobList
          jobs={jobs}
          departments={departments}
          locations={locations}
          apply
          filters={Route.useSearch()}
          onFilter={(changes) =>
            navigate({
              search: (previous) => ({ ...previous, ...changes }),
              replace: true,
              resetScroll: false,
            })
          }
          renderLink={(job, props) => (
            <Link
              to="/jobs/$orgSlug/$jobSlug"
              params={{ orgSlug: organization.slug, jobSlug: job.slug }}
              {...props}
            />
          )}
        />
      </div>
    </CareersLayout>
  )
}
