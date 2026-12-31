import { Outlet, createFileRoute, useRouter } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import { brandStyle } from '#/components/careers.tsx'
import { FailedCard } from '#/components/problem-page.tsx'
import { embedSearch, onlyOnEnter, tellWebsite } from '#/lib/careers.ts'
import { getCareersPage } from '#/lib/functions/careers.ts'
import { hexOf } from '#/lib/settings.ts'

// The widget: careers pages without a header, footer or background, for an
// iframe that public/embed.js adds to a company's website.
export const Route = createFileRoute('/embed/$orgSlug')({
  validateSearch: embedSearch,
  // Only what the frame shows. The pages inside load their own jobs.
  loader: async ({ params }) =>
    (await getCareersPage({ data: params })).organization,
  shouldReload: onlyOnEnter,
  // Search engines should list the hosted pages instead.
  head: () => ({ meta: [{ name: 'robots', content: 'noindex' }] }),
  codeSplitGroupings: [['component']],
  component: Widget,
  errorComponent: FailedWidget,
})

function FailedWidget({ error }: { error: unknown }) {
  const { theme } = Route.useSearch()
  return (
    <main data-embed className={`p-1 text-foreground ${theme ?? ''}`}>
      <FailedCard error={error} />
    </main>
  )
}

function Widget() {
  const organization = Route.useLoaderData()
  const { theme, accent = '', 'link-color': link = '' } = Route.useSearch()
  const router = useRouter()
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = root.current!
    const sendHeight = () =>
      // Rounded up, or the frame scrolls by what is missing.
      tellWebsite({
        height: Math.ceil(element.getBoundingClientRect().height),
      })
    // Browsers do not observe an iframe until it is scrolled into view.
    sendHeight()
    const observer = new ResizeObserver(sendHeight)
    observer.observe(element)
    // A new page starts at its top, also when the visitor had scrolled down.
    const unsubscribe = router.subscribe(
      'onRendered',
      ({ fromLocation, toLocation }) => {
        if (
          fromLocation &&
          (fromLocation.pathname !== toLocation.pathname ||
            'applied' in toLocation.search)
        ) {
          tellWebsite({ show: 0 })
        }
      },
    )
    return () => {
      observer.disconnect()
      unsubscribe()
    }
  }, [router])

  // The form has already put the focus on the first field with a problem.
  function showProblem() {
    const field = document.activeElement
    if (field?.matches('input, select, textarea')) {
      tellWebsite({ show: field.getBoundingClientRect().top })
    }
  }

  return (
    <div
      ref={root}
      data-embed
      className={`flow-root p-1 text-foreground [&_[type=submit]:enabled]:shadow-[inset_0_0_0_1px_var(--button-line,transparent)] ${theme ?? ''}`}
      style={brandStyle(
        hexOf(accent) ?? organization.brandColor,
        theme === 'dark',
        hexOf(link),
      )}
      onSubmit={showProblem}
    >
      {/* The pages inside show "Powered by HirePug" themselves. */}
      <main>
        <Outlet />
      </main>
    </div>
  )
}
