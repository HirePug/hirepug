import { QueryCache, QueryClient } from '@tanstack/react-query'
import {
  createRouter,
  isNotFound,
  useRouterState,
} from '@tanstack/react-router'
import type { LocationRewrite } from '@tanstack/react-router'
import { setupRouterSsrQueryIntegration } from '@tanstack/react-router-ssr-query'
import { createIsomorphicFn } from '@tanstack/react-start'
import { getRequestUrl } from '@tanstack/react-start/server'
import { useLayoutEffect } from 'react'
import { hideDrawerEntry } from '#/components/back-closes.ts'
import { isCareersHost } from '#/server/careers-url.ts'
import { routeTree } from './routeTree.gen'

const onCareersHost = createIsomorphicFn()
  .server(() => isCareersHost(getRequestUrl()))
  // Set by the root route.
  .client(() => document.documentElement.hasAttribute('data-careers-host'))

/** Marks the scripts that HirePug adds to a page itself, see server.ts. */
const scriptNonce = createIsomorphicFn().server(() => ({
  nonce: crypto.randomUUID(),
}))

/**
 * On the separate careers hostname, /acme is the page /jobs/acme. Because every
 * path gets the prefix, nothing else of the app can be reached there.
 */
const careersRewrite: LocationRewrite = {
  input: ({ url }) => {
    // Careers pages show logos, and photos in their sections.
    if (!/^\/api\/(logo|section-image)\//.test(url.pathname)) {
      url.pathname = `/jobs${url.pathname}`
    }
    return url
  },
  output: ({ url }) => {
    url.pathname = url.pathname.replace(/^\/jobs(?=\/)/, '')
    return url
  },
}

export function getRouter() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        // Without a connection they fail, and the page says so. Otherwise they
        // would wait for it to come back, and so would the page.
        networkMode: 'always',
        // Off by default with that mode.
        refetchOnReconnect: true,
      },
    },
    queryCache: new QueryCache({
      // What the viewer could see before, but not any more, such as after their
      // role changed. Without its data, a page that shows it says so.
      onError: (error, query) => {
        if (isNotFound(error)) query.setState({ data: undefined })
      },
    }),
  })
  let opening: string | undefined
  // From the moment that "Loading…" comes until a page is there.
  let isLoadingShown = false
  if (typeof document !== 'undefined') {
    // A search that leaves the window where it is can still load when someone
    // goes back. The page before gets its own place all the same.
    window.addEventListener(
      'popstate',
      (event) => {
        router._scroll.n = true
        hideDrawerEntry(event, router.history)
      },
      // Before the listener of the router, which can have the page ready at once.
      { capture: true },
    )
  }
  const router = createRouter({
    routeTree,
    context: { queryClient },
    rewrite: onCareersHost() ? careersRewrite : undefined,
    ssr: scriptNonce(),
    // The page that the browser opened is in its place before it is ready, and
    // someone may have scrolled since. So the router then leaves it there.
    scrollRestoration: ({ location }) => {
      const stay = location.pathname === opening
      opening = undefined
      // Makes the router remember that place, for Back and a reload.
      if (stay) document.dispatchEvent(new Event('scroll'))
      return !stay
    },
    // "Loading…" is short, so the window jumps to the top. The router would
    // remember that as the place on the page before, which is still the one it
    // comes from. That place is known since the page was left.
    getScrollRestorationKey: ({ state, href }) =>
      isLoadingShown ? 'loading' : (state.__TSR_key ?? href),
    InnerWrap: ({ children }) => {
      const isLoading = useRouterState({
        select: ({ matches }) =>
          matches.some(({ status }) => status === 'pending'),
      })
      useLayoutEffect(() => {
        if (isLoading) isLoadingShown = true
      }, [isLoading])
      return children
    },
    // An address that is no page is not a missing job or person above it.
    notFoundMode: 'root',
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
    // Shown when a page takes more than a second to load its data, unless the page
    // sets its own time.
    defaultPendingComponent: Loading,
  })
  setupRouterSsrQueryIntegration({ router, queryClient })
  if (typeof document !== 'undefined') {
    opening = router.latestLocation.pathname
    router.subscribe('onResolved', () => {
      isLoadingShown = false
    })
    // The router applies `preloadGcTime` only to what has loaded by the time
    // that a page is shown. What still loads ahead then would be kept, and a
    // jump in the history would show it, however old it is.
    router.subscribe('onLoad', () =>
      router.clearCache({
        filter: ({ routeId }) =>
          router.routesById[routeId].options.preloadGcTime === 0,
      }),
    )
  }
  return router
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}

function Loading() {
  return (
    <p role="status" className="p-8 text-muted-foreground">
      Loading…
    </p>
  )
}
