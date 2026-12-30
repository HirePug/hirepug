import type { QueryClient } from '@tanstack/react-query'
import {
  HeadContent,
  Scripts,
  createRootRouteWithContext,
  useRouter,
} from '@tanstack/react-router'
import { FailedPage, NotFoundPage } from '#/components/problem-page.tsx'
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
    notFoundComponent: () => <NotFoundPage />,
    errorComponent: FailedPage,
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
