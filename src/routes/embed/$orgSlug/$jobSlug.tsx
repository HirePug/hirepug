import { Link, createFileRoute } from '@tanstack/react-router'
import { BackIcon } from '#/components/icons.tsx'
import { JobPage, PoweredBy, ThankYou } from '#/components/careers.tsx'
import { FailedCard } from '#/components/problem-page.tsx'
import { appliedSearch, onlyOnEnter } from '#/lib/careers.ts'
import { countsViews, getEmbeddedJob } from '#/lib/functions/careers.ts'

export const Route = createFileRoute('/embed/$orgSlug/$jobSlug')({
  validateSearch: appliedSearch,
  loader: {
    // What was loaded ahead can be old, so it is not shown in the meantime.
    staleReloadMode: 'blocking',
    handler: ({ params, cause }) => {
      countsViews.onLoad(cause, params)
      return getEmbeddedJob({ data: params })
    },
  },
  onEnter: countsViews.onEnter,
  shouldReload: onlyOnEnter,
  // Another job is never shown as this tab had it before, also when someone
  // jumps to it in the history, and starts with an empty form.
  gcTime: 0,
  preloadGcTime: 0,
  remountDeps: ({ params }) => params,
  head: ({ loaderData, match }) =>
    // A failed page still has what was loaded ahead.
    loaderData && match.status === 'success'
      ? {
          meta: [
            {
              title: `${loaderData.job.title} · ${loaderData.organization.name}`,
            },
          ],
          links: [{ rel: 'canonical', href: loaderData.url }],
        }
      : {},
  codeSplitGroupings: [['component'], ['notFoundComponent']],
  component: EmbeddedJob,
  errorComponent: FailedCard,
  notFoundComponent: () => (
    <div className="grid justify-items-start gap-1 rounded-2xl border border-border px-5 py-5">
      <p className="font-semibold">This job is no longer open</p>
      <AllJobsLink className={backLink} />
    </div>
  ),
})

const backLink =
  'inline-flex min-h-11 items-center gap-1.5 font-semibold text-(--link-text,var(--muted-foreground)) hover:text-(--link-text,var(--foreground))'

/** Back to the list, with the widget's options and the visitor's filters. */
function AllJobsLink({ className }: { className?: string }) {
  return (
    <Link
      from="/embed/$orgSlug/$jobSlug"
      to="/embed/$orgSlug"
      params={(previous) => previous}
      search={({ applied, ...previous }) => previous}
      className={className}
    >
      <BackIcon />
      Back to all jobs
    </Link>
  )
}

function EmbeddedJob() {
  const page = Route.useLoaderData()
  const { applied } = Route.useSearch()
  const navigate = Route.useNavigate()
  return (
    <>
      {applied ? (
        <ThankYou page={page}>
          <AllJobsLink />
        </ThankYou>
      ) : (
        <>
          <AllJobsLink className={`mb-4 -ml-1 ${backLink}`} />
          <JobPage
            page={page}
            source="embed"
            onApplied={() =>
              navigate({
                search: (previous) => ({ ...previous, applied: true }),
              })
            }
          />
        </>
      )}
      {page.organization.showPoweredBy && (
        <footer className="mt-6 text-center">
          <PoweredBy />
        </footer>
      )}
    </>
  )
}
