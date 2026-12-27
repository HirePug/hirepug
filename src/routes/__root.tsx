import { useQuery } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import {
  HeadContent,
  Link,
  Scripts,
  createRootRouteWithContext,
  useLocation,
  useRouter,
} from '@tanstack/react-router'
import { ProblemPage, errorMessage } from '#/components/problem-page.tsx'
import { Button } from '#/components/ui/button.tsx'
import { viewerQuery } from '#/lib/functions/session.ts'
import appCss from '../styles.css?url'

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()(
  {
    head: () => ({
      meta: [
        { charSet: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
        { title: 'HirePug' },
      ],
      links: [
        { rel: 'stylesheet', href: appCss },
        { rel: 'icon', type: 'image/svg+xml', href: '/icon.svg' },
      ],
    }),
    // The rest of the policy is added in server.ts.
    headers: ({ ssr }) => ({
      'Content-Security-Policy': `script-src 'self' 'nonce-${ssr?.nonce}'`,
    }),
    shellComponent: RootDocument,
    notFoundComponent: NotFound,
    errorComponent: ({ error }) => (
      <ProblemPage title="Something went wrong">
        <p className="leading-normal break-words text-muted-foreground">
          {errorMessage(error)}
        </p>
        <Button
          variant="outline"
          className="mt-2"
          onClick={() => window.location.reload()}
        >
          Try again
        </Button>
      </ProblemPage>
    ),
  },
)

function NotFound() {
  // The widget never reads the session, and on the separate careers hostname
  // the link would lead nowhere.
  const { pathname } = useLocation()
  const { rewrite } = useRouter().options
  const canLink = !rewrite && !pathname.startsWith('/embed/')
  // Not in the loader: the page does not wait for it.
  const { data: viewer } = useQuery({ ...viewerQuery, enabled: canLink })
  return (
    <ProblemPage title="Page not found">
      <p className="leading-normal text-muted-foreground">
        Check the address. The page may have moved or been removed.
      </p>
      {canLink && viewer?.organization && (
        <Button asChild variant="outline" className="mt-2">
          {/* Browsers may keep the page that this shows in, see server.ts. */}
          <Link to="/dashboard/jobs" reloadDocument>
            Go to Jobs
          </Link>
        </Button>
      )}
    </ProblemPage>
  )
}

function RootDocument({ children }: { children: React.ReactNode }) {
  // Tells the browser's router about the separate hostname, see router.tsx.
  const onCareersHost = useRouter().options.rewrite ? '' : undefined
  return (
    <html lang="en" data-careers-host={onCareersHost}>
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  )
}
