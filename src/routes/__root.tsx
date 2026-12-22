import type { QueryClient } from '@tanstack/react-query'
import {
  HeadContent,
  Scripts,
  createRootRouteWithContext,
  useRouter,
} from '@tanstack/react-router'
import { ProblemPage } from '#/components/auth-page.tsx'
import { errorMessage } from '#/components/form.tsx'
import { Button } from '#/components/ui/button.tsx'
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
    notFoundComponent: () => (
      <ProblemPage title="Page not found">
        <p className="leading-normal text-muted-foreground">
          Check the address. The page may have moved or been removed.
        </p>
      </ProblemPage>
    ),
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
