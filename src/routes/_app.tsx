import {
  onlineManager,
  useIsMutating,
  useQuery,
  useSuspenseQuery,
} from '@tanstack/react-query'
import {
  Link,
  Outlet,
  createFileRoute,
  isNotFound,
  linkOptions,
  redirect,
  useBlocker,
  useLocation,
  useMatch,
  useMatches,
  useParams,
  useRouter,
} from '@tanstack/react-router'
import { cn } from 'cn'
import { Bell, Check, LogOut, User } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { toast } from 'sonner'
import { untilClosed } from '#/components/actions.tsx'
import { signOut } from '#/components/auth-page.tsx'
import { confirmLeaving, formSaveKey } from '#/components/candidate-stepper.tsx'
import { GlobalSearch } from '#/components/global-search.tsx'
import { Messages } from '#/components/messages.tsx'
import {
  FailedPage,
  ProblemPage,
  isReachable,
} from '#/components/problem-page.tsx'
import { errorMessage, unwrap } from '#/components/form.tsx'
import {
  BellIcon,
  CalendarIcon,
  HomeIcon,
  JobsIcon,
  PeopleIcon,
  ReportsIcon,
  SettingsIcon,
  UpDownIcon,
} from '#/components/icons.tsx'
import { showFocused } from '#/components/page.tsx'
import { RememberViewed } from '#/components/recently-viewed.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu.tsx'
import { authClient } from '#/lib/auth-client.ts'
import { billingPageQuery } from '#/lib/functions/billing.ts'
import { notificationSettingsQuery } from '#/lib/functions/emails.ts'
import { yourJobsQuery } from '#/lib/functions/home.ts'
import { unreadQuery } from '#/lib/functions/notifications.ts'
import {
  checkPage,
  switchForAddress,
  viewerQuery,
} from '#/lib/functions/session.ts'
import { isPageRefused } from '#/lib/middleware.ts'
import { shownNumber } from '#/lib/notifications.ts'
import { isOutdatedError, setPageOwner } from '#/lib/page-organization.ts'
import { VERSION, releaseUrl } from '#/lib/version.ts'

export const Route = createFileRoute('/_app')({
  // Unlike beforeLoad, this also runs in the browser for the page it opened.
  context: ({ context: { queryClient } }) => {
    setPageOwner(queryClient.getQueryData(viewerQuery.queryKey))
    const { queries, ...options } = queryClient.getDefaultOptions()
    queryClient.setDefaultOptions({
      ...options,
      queries: {
        ...queries,
        // Not `retry`: setting that makes loaders try again too. The other
        // delays are the default ones. Without a connection, a page that opens
        // or a message after a save may be waiting for the last try.
        retryDelay: (failures, error) =>
          isOutdatedError(error) ||
          isNotFound(error) ||
          !onlineManager.isOnline()
            ? 0
            : Math.min(1000 * 2 ** failures, 30_000),
      },
    })
  },
  beforeLoad: async ({ context, location, matches }) => {
    await switchForAddress(matches.at(-1)!.params)
    const viewer = await context.queryClient.ensureQueryData(viewerQuery)
    if (!viewer) {
      throw redirect({ to: '/sign-in', search: { redirect: location.href } })
    }
    if (!viewer.organization) throw redirect({ to: '/create-organization' })
    setPageOwner(viewer)
  },
  // Also when another page opens, which can come from memory.
  shouldReload: ({ cause }) => cause === 'stay' || undefined,
  loader: async ({ context: { queryClient }, cause }) => {
    // Never fails: without the list and the number, the pages still work.
    if (cause !== 'stay') {
      await Promise.all([
        queryClient.prefetchQuery(yourJobsQuery),
        queryClient.prefetchQuery(unreadQuery),
      ])
      return
    }
    // They may be on other jobs by now. The page does not wait for it.
    void queryClient.prefetchQuery({ ...yourJobsQuery, staleTime: 0 })
    void queryClient.prefetchQuery({ ...unreadQuery, staleTime: 0 })
    await checkPage()
  },
  codeSplitGroupings: [['component']],
  component: App,
  errorComponent: AppError,
})

const links = linkOptions([
  {
    to: '/dashboard',
    label: 'Home',
    icon: HomeIcon,
    // Every other page is below this address.
    activeOptions: { exact: true },
  },
  { to: '/dashboard/feed', label: 'Notifications', icon: BellIcon },
  { to: '/dashboard/jobs', label: 'Jobs', icon: JobsIcon },
  { to: '/dashboard/candidates', label: 'Candidates', icon: PeopleIcon },
  { to: '/dashboard/events', label: 'Events', icon: CalendarIcon },
  { to: '/dashboard/reports', label: 'Reports', icon: ReportsIcon },
])
const settingsLink = linkOptions({
  to: '/settings',
  label: 'Settings',
  icon: SettingsIcon,
})

/** When a page below fails, its error takes the place of the whole layout. The
 * browser's router does that by itself, but the server's shows the error inside
 * the layout, until the scripts have run. */
function App() {
  const failed = useMatches({
    select: (matches) => matches.find(({ status }) => status === 'error'),
  })
  const arrival = useArrival()
  // Not while a new load is on its way, which brings the page after all.
  if (failed && arrival !== 'reloading')
    return <AppError error={failed.error} />
  if (arrival === 'lost') return <AppError error={lost} />
  if (arrival === 'gone') return <AppError error={gone} />
  return (
    <AppLayout>
      {arrival ? (
        // As in router.tsx. Its own page may still come.
        <p role="status" className="p-8 text-muted-foreground">
          Loading…
        </p>
      ) : (
        <Outlet />
      )}
    </AppLayout>
  )
}

/** What `isUnreachable` looks for. */
const lost = new TypeError('Failed to fetch')

/** Says nothing about the connection, see `failedText`. */
const gone = new Error('The script of this page is gone')

/** Is there from the moment that a page loads anew for its script, until a page
 * has its script. One that stays gone would load it anew for ever. */
const reloadedKey = 'reloaded-for-script'

/** Why a page has no script. Mostly it is gone because of a new version: HirePug
 * answers, and the whole address loads anew. Not left to the router, which shows
 * an error until that load is there, and which also does it when HirePug cannot be
 * reached: the browser's own error page would then take the place of this one.
 * - 'checking': the first second, in which HirePug mostly answers
 * - 'lost': no answer yet
 * - 'reloading': it answered
 * - 'gone': the new load did not bring the script either */
function useArrival() {
  const router = useRouter()
  const { routesById } = router
  const missing = useMatches({
    select: (matches) =>
      // The server always has them.
      typeof document === 'undefined'
        ? undefined
        : matches.find(
            ({ routeId, status }) =>
              status === 'success' &&
              // Gone once the script is there.
              routesById[routeId].options.component?.preload,
          )?.id,
  })
  const [check, setCheck] = useState<'going' | 'answered' | 'late' | 'gone'>()
  const [isReloading, setIsReloading] = useState(false)
  // A new load would stop a save, so the browser would ask about it.
  const isSaving = useIsMutating() > 0
  const timer = useRef<number>(undefined)
  const latest = useRef(0)
  function start() {
    // An answer to an earlier check says nothing about the connection now.
    const own = ++latest.current
    setCheck('going')
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(
      () => setCheck((now) => (now === 'going' ? 'late' : now)),
      1000,
    )
    void isReachable().then((answers) => {
      if (answers && own === latest.current) setCheck('answered')
    })
  }
  useEffect(
    () =>
      router.subscribe('onBeforeLoad', ({ toLocation }) => {
        if (isReloading) {
          // They went on: load that page instead, or the other one would still
          // come. Its address is not in the browser yet.
          router.history.flush()
          window.location.reload()
          return
        }
        // At once when a script fails: the page may still wait for its data then.
        // The router waits for the same script, so this loads nothing more.
        const [routes] = router.getMatchedRoutes(toLocation.pathname)
        for (const { options } of routes)
          void options.component?.preload?.()?.then(() => {
            if (options.component?.preload) start()
          })
      }),
    [router, isReloading],
  )
  useEffect(() => {
    if (!missing) {
      setCheck(undefined)
      sessionStorage.removeItem(reloadedKey)
    }
    // For a page that opened in another way.
    else if (!check) start()
  }, [missing])
  useEffect(() => {
    if (!missing || check !== 'answered' || isSaving || isReloading) return
    if (sessionStorage.getItem(reloadedKey)) return setCheck('gone')
    sessionStorage.setItem(reloadedKey, 'yes')
    setIsReloading(true)
    window.location.reload()
  }, [missing, check, isSaving, isReloading])
  if (isReloading) return 'reloading'
  if (!missing) return
  return check === 'late' ? 'lost' : check === 'gone' ? 'gone' : 'checking'
}

/** Puts the number before the title of the browser tab, whichever part of a page
 * sets that, and whenever. */
function useNumberInTitle(number: string) {
  useEffect(() => {
    if (!number) return
    const withNumber = (text: string) => `(${number}) ${text}`
    /** The titles as the pages set them. */
    const own = new Map<HTMLTitleElement, string>()
    const update = () => {
      for (const title of document.head.querySelectorAll('title')) {
        const before = own.get(title)
        if (before !== undefined && title.text === withNumber(before)) continue
        own.set(title, title.text)
        title.text = withNumber(title.text)
      }
    }
    update()
    const changes = new MutationObserver(update)
    changes.observe(document.head, {
      childList: true,
      subtree: true,
      characterData: true,
    })
    return () => {
      changes.disconnect()
      for (const [title, text] of own)
        if (title.text === withNumber(text)) title.text = text
    }
  }, [number])
}

function AppLayout({ children }: { children: ReactNode }) {
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  const { data: unread } = useQuery(unreadQuery)
  const count = unread ? unread.older + unread.newer : 0
  const number = count > 0 ? shownNumber(count) : ''
  useNumberInTitle(number)
  const checkout = useMatch({
    from: '/_app/settings/billing',
    shouldThrow: false,
    select: ({ search }) => search.checkout,
  })
  const outside = !viewer?.organization
  const savingSettings = useIsMutating({
    mutationKey: notificationSettingsQuery.queryKey,
  })
  const savingForms = useIsMutating({ mutationKey: formSaveKey })
  // Here, because the saves go on elsewhere in HirePug, which asks nothing.
  useBlocker({
    shouldBlockFn: () => false,
    disabled: savingSettings + savingForms === 0 || outside,
  })
  // Signed out in another tab, or no longer in any organization. The server then
  // sends them to the right page, and nothing of the account stays in memory. In
  // an effect, because the page would ask about unsaved changes until it is gone.
  useEffect(() => {
    if (outside) window.location.reload()
  }, [outside])
  if (!viewer?.organization) return <div className="min-h-svh bg-sky" />
  const { organization } = viewer

  return (
    <div className="flex min-h-svh flex-col gap-3 bg-sky p-3 text-foreground md:flex-row">
      <aside className="-mx-0.5 flex shrink-0 flex-col gap-3 px-1.5 md:sticky md:top-3 md:-mx-1 md:h-[calc(100svh-24px)] md:w-[224px] md:justify-between md:gap-5 md:overflow-y-auto md:px-2 md:py-3">
        <div className="flex shrink-0 flex-col gap-3 md:gap-7">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-3 md:flex-col md:flex-nowrap md:items-stretch md:gap-5">
            <Link
              to="/dashboard"
              className="flex items-center gap-2.5 px-2.5 text-[23px] font-[750] tracking-[-0.03em]"
            >
              <img src="/pug.svg" alt="" className="h-9 w-[50px] shrink-0" />
              HirePug
            </Link>
            <div className="order-last min-w-0 basis-full md:order-none md:basis-auto">
              <OrganizationMenu
                current={organization}
                organizations={viewer.organizations}
              />
            </div>
            <div className="min-w-0 flex-1 md:hidden">
              <AccountMenu name={viewer.user.name} email={viewer.user.email} />
            </div>
          </div>
          <nav
            aria-label="Main"
            // The padding is room for the focus ring, which would be cut off.
            // The entry with the focus is on top, or the next one covers its ring.
            className="-mx-1.5 -mt-1.5 -mb-0.5 flex gap-1 overflow-x-auto p-1.5 *:focus-visible:relative md:m-0 md:flex-col md:overflow-visible md:p-0"
            onFocus={showFocused}
          >
            <GlobalSearch />
            {[...links, ...(organization.canManage ? [settingsLink] : [])].map(
              ({ label, icon: Icon, ...link }) => (
                <Link
                  key={link.to}
                  {...link}
                  className={cn(
                    'flex h-11 shrink-0 items-center gap-3 rounded-full px-3.5 font-semibold hover:bg-tint-strong/60',
                    // On a phone always as wide, with room for a number beside
                    // the bell, so that a new one moves nothing.
                    link.to === '/dashboard/feed' &&
                      'max-md:relative max-md:w-16 max-md:pr-0 max-md:pl-4',
                  )}
                  activeProps={{ className: 'bg-peach hover:bg-peach!' }}
                >
                  <Icon className="size-5" />
                  {link.to === '/dashboard/feed' ? (
                    <>
                      <span className="grow max-md:sr-only">{label}</span>
                      {number && (
                        <Badge className="bg-primary px-2 text-primary-foreground tabular-nums max-md:absolute max-md:top-0.5 max-md:left-8 max-md:min-w-5 max-md:px-0.5 max-md:py-0 max-md:text-xs md:-ml-1.5">
                          {number}
                          <span className="sr-only"> unread</span>
                        </Badge>
                      )}
                    </>
                  ) : (
                    label
                  )}
                </Link>
              ),
            )}
          </nav>
        </div>
        <YourJobs />
        <div className="flex shrink-0 flex-col gap-2 max-md:hidden">
          <AccountMenu name={viewer.user.name} email={viewer.user.email} />
          <a
            href={releaseUrl}
            target="_blank"
            rel="noopener"
            className="px-3.5 text-sm text-muted-foreground hover:text-foreground"
          >
            HirePug {VERSION}
          </a>
        </div>
      </aside>
      <main
        data-message-room
        className="flex min-w-0 flex-1 flex-col gap-6 rounded-[20px] bg-background px-[clamp(20px,3.4vw,48px)] pt-8 pb-7"
      >
        {viewer.billing && (
          <PlanBanner
            // Each visit after a checkout waits for a payment anew.
            key={checkout}
            {...viewer.billing}
            isOwner={organization.isOwner}
            afterCheckout={checkout === 'done'}
          />
        )}
        {children}
      </main>
      <RememberViewed />
      <Messages />
    </div>
  )
}

/** The open jobs the viewer is on. They scroll by themselves when they do not
 * fit. In a very low window, the whole sidebar scrolls. */
function YourJobs() {
  const { data: jobs } = useQuery(yourJobsQuery)
  const { jobId } = useParams({ strict: false })
  const router = useRouter()
  const list = useRef<HTMLUListElement>(null)
  const place = useRef(0)
  const marked = jobs?.find(({ id }) => id === jobId)
  // A new title can have another place in the list.
  useLayoutEffect(() => {
    const showMarked = () => {
      // Hidden in a narrow window.
      if (!list.current?.clientHeight) return
      const link = list.current.querySelector('[aria-current]')
      if (link) {
        // Not scrollIntoView, which can scroll the page too.
        const edges = list.current.getBoundingClientRect()
        const { top, bottom } = link.getBoundingClientRect()
        // The next job, or the shadow, stays in view beside it.
        if (top < edges.top - 1) {
          list.current.scrollTop += top - edges.top - 16
        } else if (bottom > edges.bottom + 1) {
          list.current.scrollTop += bottom - edges.bottom + 16
        }
      }
      place.current = list.current.scrollTop
    }
    showMarked()
    // Tailwind's md, from which the list is shown.
    const wide = matchMedia('(width >= 48rem)')
    wide.addEventListener('change', showMarked)
    return () => wide.removeEventListener('change', showMarked)
  }, [marked?.id, marked?.title])
  // The router puts back where the list was when a page was open before.
  useEffect(
    () =>
      router.subscribe('onRendered', () => {
        if (list.current) list.current.scrollTop = place.current
      }),
    [router],
  )
  if (!jobs?.length) return null
  return (
    <nav
      aria-labelledby="your-jobs"
      className="flex min-h-28 flex-1 flex-col gap-1 max-md:hidden"
    >
      <h2
        id="your-jobs"
        className="px-3.5 text-sm font-semibold text-muted-foreground"
      >
        Your jobs
      </h2>
      <ul
        ref={list}
        className="scroll-edges overflow-y-auto [--popover:var(--sky)]"
        onScroll={(event) => {
          place.current = event.currentTarget.scrollTop
        }}
      >
        {jobs.map(({ id, title }) => (
          <li key={id}>
            <Link
              to="/dashboard/jobs/$jobId/applicants"
              params={{ jobId: id }}
              title={title}
              // On the job's other tabs too.
              aria-current={id === jobId ? 'page' : undefined}
              className={cn(
                'block truncate rounded-full px-3.5 py-2 text-[15px] font-medium hover:bg-tint-strong/60 focus-visible:-outline-offset-3',
                id === jobId && 'bg-cream hover:bg-cream',
              )}
            >
              {title}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  )
}

/** HirePug Cloud only: days left in the trial, or why nothing can change. */
function PlanBanner({
  trialDaysLeft,
  readOnly,
  isOwner,
  afterCheckout,
}: {
  trialDaysLeft: number | null
  readOnly: boolean
  isOwner: boolean
  afterCheckout: boolean
}) {
  // Only what the Billing page has loaded.
  const { data: page } = useQuery({ ...billingPageQuery, enabled: false })
  const [arrived, setArrived] = useState(false)
  if (page?.hasSubscription && !arrived) setArrived(true)
  // Also when the plan has just arrived, until this bar knows and goes away. A
  // plan that ends after that is not awaited.
  const awaitsPayment =
    afterCheckout && page && (page.hasSubscription || !arrived)
  if (!readOnly && trialDaysLeft === null) return null
  const text = readOnly
    ? `This account is read-only until ${awaitsPayment ? 'a payment arrives' : 'a plan is chosen'}. You can still see, export and delete everything.`
    : `${trialDaysLeft === 1 ? '1 day' : `${trialDaysLeft} days`} left in your trial.`
  return (
    <div
      role="status"
      className="-mt-2 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-tint px-4 py-3 font-semibold"
    >
      <p>{text}</p>
      {!awaitsPayment &&
        (isOwner ? (
          <Button asChild size="sm">
            <Link to="/settings/billing">Choose a plan</Link>
          </Button>
        ) : (
          readOnly && (
            <p className="text-muted-foreground">Ask an owner to choose one.</p>
          )
        ))}
    </div>
  )
}

/** Asks before the server does anything. Finds out in the way a reload does
 * whether something on the page is not saved. */
const wantsToStay = () =>
  !window.dispatchEvent(new Event('beforeunload', { cancelable: true })) &&
  !confirmLeaving()

/** Opens a page fresh, so no data from another account stays in memory. Without
 * a question, which `wantsToStay` has asked. */
const freshly = { reloadDocument: true, ignoreBlocker: true } as const

/** The message of the last sign-out that failed. */
let signOutMessage: string | number = ''

/** Stays until it is closed: someone who is about to leave can miss a message of
 * a few seconds. */
async function signOutOrSay(router: ReturnType<typeof useRouter>) {
  if (wantsToStay()) return
  const closeMessage = () => toast.dismiss(signOutMessage)
  closeMessage()
  try {
    await signOut()
    closeMessage()
    await router.navigate({ to: '/sign-in', ...freshly })
  } catch (error) {
    // Of another try, when two were on their way.
    closeMessage()
    // Always a new one: with the same id, it would go away with the old one.
    signOutMessage = toast.error(errorMessage(error), untilClosed)
  }
}

function AccountMenu({ name, email }: { name: string; email: string }) {
  const router = useRouter()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex min-h-11 w-full items-center justify-between gap-2 rounded-full px-3.5 font-semibold hover:bg-tint-strong/60 max-md:ml-auto max-md:w-fit max-md:max-w-full"
          // Starts with the visible name, so voice control finds it.
          aria-label={`${name}, account menu`}
        >
          <span className="truncate">{name}</span>
          <UpDownIcon />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-60">
        <DropdownMenuLabel className="truncate font-normal text-muted-foreground">
          {email}
        </DropdownMenuLabel>
        <DropdownMenuItem asChild>
          <Link to="/dashboard/profile">
            <User aria-hidden />
            My profile
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to="/dashboard/notifications">
            <Bell aria-hidden />
            Notification settings
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => signOutOrSay(router)}>
          <LogOut aria-hidden />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function OrganizationMenu({
  current,
  organizations,
}: {
  current: { id: string; name: string; logoUrl: string | null }
  organizations: { id: string; name: string }[]
}) {
  const router = useRouter()
  const pill =
    'flex min-h-11 w-full items-center justify-between gap-2 rounded-full bg-tint-strong px-3.5 text-left text-[15px] font-semibold whitespace-nowrap'
  const label = (
    <span className="flex min-w-0 items-center gap-2.5">
      {current.logoUrl && (
        <img
          src={current.logoUrl}
          alt=""
          className="size-6 shrink-0 rounded-md object-contain"
        />
      )}
      <span className="truncate">{current.name}</span>
    </span>
  )

  if (organizations.length < 2) {
    return <div className={pill}>{label}</div>
  }

  async function switchTo(organizationId: string) {
    if (wantsToStay()) return
    try {
      await unwrap(authClient.organization.setActive({ organizationId }))
      await router.navigate({ to: '/dashboard', ...freshly })
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={pill}
          aria-label={`${current.name}. Switch organization`}
        >
          {label}
          <UpDownIcon />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        {organizations.map((organization) => (
          <DropdownMenuItem
            key={organization.id}
            onSelect={() => switchTo(organization.id)}
          >
            <span className="truncate">{organization.name}</span>
            {organization.id === current.id && (
              <Check className="ml-auto" aria-label="Current" />
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function AppError({ error }: { error: unknown }) {
  const isHome = useLocation({
    select: ({ pathname }) => pathname === '/dashboard',
  })
  if (!isPageRefused(error)) {
    return <FailedPage error={error} canGoHome={!isHome} />
  }
  return (
    <ProblemPage title="You can’t open this page">
      <p className="leading-normal break-words text-muted-foreground">
        {errorMessage(error)}
      </p>
      <Button asChild variant="outline" className="mt-2">
        <a href="/dashboard">Go to the dashboard</a>
      </Button>
    </ProblemPage>
  )
}
