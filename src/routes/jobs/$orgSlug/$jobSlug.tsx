import { Link, createFileRoute } from '@tanstack/react-router'
import { CareersLayout, JobPage, ThankYou } from '#/components/careers.tsx'
import {
  appliedSearch,
  jobPosting,
  onlyOnEnter,
  pageHead,
  summarize,
} from '#/lib/careers.ts'
import { countsViews, getPublicJob } from '#/lib/functions/careers.ts'
import { BackIcon } from '#/components/icons.tsx'
import { PageSections } from '#/components/page-sections.tsx'
import { FailedPage, NotFoundPage } from '#/components/problem-page.tsx'

export const Route = createFileRoute('/jobs/$orgSlug/$jobSlug')({
  validateSearch: appliedSearch,
  loader: {
    // What was loaded ahead can be old, so it is not shown in the meantime.
    staleReloadMode: 'blocking',
    handler: ({ params, cause }) => {
      countsViews.onLoad(cause, params)
      return getPublicJob({ data: params })
    },
  },
  onEnter: countsViews.onEnter,
  shouldReload: onlyOnEnter,
  // Another job is never shown as this tab had it before, also when someone
  // jumps to it in the history, and starts with an empty form.
  gcTime: 0,
  preloadGcTime: 0,
  remountDeps: ({ params }) => params,
  // A preview is only for the team, see server.ts.
  headers: ({ loaderData }) =>
    loaderData && loaderData.job.status !== 'open'
      ? { 'Cache-Control': 'private, no-store' }
      : undefined,
  head: ({ loaderData, match }) => {
    // A failed page still has what was loaded ahead.
    if (!loaderData || match.status !== 'success') return {}
    const { job, organization, address, url } = loaderData
    const { meta, links } = pageHead({
      title: `${job.title} · ${organization.name}`,
      description: summarize(job.description),
      url,
      siteName: organization.name,
      image: organization.logoUrl,
    })
    const { publishedAt } = job
    if (
      job.status !== 'open' ||
      job.visibility === 'unlisted' ||
      !publishedAt
    ) {
      return { links, meta: [...meta, { name: 'robots', content: 'noindex' }] }
    }
    const data = JSON.stringify(
      jobPosting({ ...job, publishedAt, address }, organization),
    )
    return {
      links,
      meta,
      scripts: [
        {
          type: 'application/ld+json',
          // Otherwise `</script>` in a title would end the script.
          children: data.replace(/</g, '\\u003c'),
        },
      ],
    }
  },
  codeSplitGroupings: [['component']],
  component: PublicJob,
  errorComponent: FailedPage,
  // The company's name, see getPublicJob.
  notFoundComponent: ({ data }) => {
    const { orgSlug } = Route.useParams()
    return (
      <NotFoundPage
        company={
          typeof data === 'string' ? { slug: orgSlug, name: data } : undefined
        }
      />
    )
  },
})

function PublicJob() {
  const page = Route.useLoaderData()
  const { applied } = Route.useSearch()
  const navigate = Route.useNavigate()
  const { status } = page.job
  const open = status === 'open'

  return (
    <>
      {!open && (
        <p className="bg-cream px-4 py-2.5 text-center text-[15px] text-foreground">
          Preview. This job is {status === 'draft' ? 'a draft' : status}, so
          only its hiring team, owners and admins can see this page.
        </p>
      )}
      <CareersLayout organization={page.organization}>
        {applied && open ? (
          <ThankYou page={page}>
            <Link
              to="/jobs/$orgSlug"
              params={{ orgSlug: page.organization.slug }}
            >
              See all jobs
            </Link>
          </ThankYou>
        ) : (
          <>
            <Link
              to="/jobs/$orgSlug"
              params={{ orgSlug: page.organization.slug }}
              className="mb-4 -ml-1 inline-flex min-h-11 items-center gap-1.5 font-semibold text-muted-foreground hover:text-foreground"
            >
              <BackIcon />
              All jobs
            </Link>
            <JobPage
              page={page}
              source="careers_page"
              onApplied={() =>
                navigate({ search: { applied: true }, hash: '' })
              }
            >
              <PageSections sections={page.sections} />
            </JobPage>
          </>
        )}
      </CareersLayout>
    </>
  )
}
