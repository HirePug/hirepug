import { useSuspenseQuery } from '@tanstack/react-query'
import {
  Link,
  Outlet,
  createFileRoute,
  linkOptions,
  redirect,
} from '@tanstack/react-router'
import type { ErrorComponentProps } from '@tanstack/react-router'
import { Bell, Check, LogOut } from 'lucide-react'
import { Toaster, toast } from 'sonner'
import { goTo, signOut } from '#/components/auth-page.tsx'
import { ProblemPage } from '#/components/problem-page.tsx'
import { errorMessage, unwrap } from '#/components/form.tsx'
import {
  HomeIcon,
  JobsIcon,
  PeopleIcon,
  ReportsIcon,
  SettingsIcon,
  UpDownIcon,
} from '#/components/icons.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu.tsx'
import { authClient } from '#/lib/auth-client.ts'
import { viewerQuery } from '#/lib/functions/session.ts'
import { VERSION, releaseUrl } from '#/lib/version.ts'

export const Route = createFileRoute('/_app')({
  beforeLoad: async ({ context, location }) => {
    const viewer = await context.queryClient.ensureQueryData(viewerQuery)
    if (!viewer) {
      throw redirect({ to: '/sign-in', search: { redirect: location.href } })
    }
    if (!viewer.organization) throw redirect({ to: '/create-organization' })
  },
  component: AppLayout,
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
  { to: '/dashboard/jobs', label: 'Jobs', icon: JobsIcon },
  { to: '/dashboard/candidates', label: 'Candidates', icon: PeopleIcon },
  { to: '/dashboard/reports', label: 'Reports', icon: ReportsIcon },
])
const settingsLink = linkOptions({
  to: '/settings',
  label: 'Settings',
  icon: SettingsIcon,
})

function AppLayout() {
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  if (!viewer?.organization) return null
  const { organization } = viewer

  return (
    <div className="flex min-h-svh flex-col gap-3 bg-sky p-3 text-foreground md:flex-row">
      <aside className="flex shrink-0 flex-col gap-3 px-1 md:sticky md:top-3 md:h-[calc(100svh-24px)] md:w-[216px] md:justify-between md:gap-8 md:py-3">
        <div className="flex flex-col gap-3 md:gap-7">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-3 md:flex-col md:items-stretch md:gap-5">
            <Link
              to="/dashboard"
              className="flex items-center gap-2.5 px-2.5 text-[23px] font-[750] tracking-[-0.03em]"
            >
              <img src="/pug.svg" alt="" className="h-9 w-[50px] shrink-0" />
              HirePug
            </Link>
            <div className="order-last basis-full md:order-none md:basis-auto">
              <OrganizationMenu
                current={organization}
                organizations={viewer.organizations}
              />
            </div>
            <div className="ml-auto md:hidden">
              <AccountMenu name={viewer.user.name} email={viewer.user.email} />
            </div>
          </div>
          <nav
            aria-label="Main"
            className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 md:mx-0 md:flex-col md:overflow-visible md:px-0 md:pb-0"
          >
            {[...links, ...(organization.canManage ? [settingsLink] : [])].map(
              ({ label, icon: Icon, ...link }) => (
                <Link
                  key={link.to}
                  {...link}
                  className="flex h-11 shrink-0 items-center gap-3 rounded-full px-3.5 font-semibold hover:bg-tint-strong/60"
                  activeProps={{ className: 'bg-peach hover:bg-peach!' }}
                >
                  <Icon className="size-5" />
                  {label}
                </Link>
              ),
            )}
          </nav>
        </div>
        <div className="flex flex-col gap-2 max-md:hidden">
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
      <main className="flex min-w-0 flex-1 flex-col gap-6 rounded-[20px] bg-background px-[clamp(20px,3.4vw,48px)] pt-8 pb-7">
        {viewer.billing && (
          <PlanBanner {...viewer.billing} isOwner={organization.isOwner} />
        )}
        <Outlet />
      </main>
      {/* At the top: the bottom right is where the pages keep Save buttons. */}
      <Toaster position="top-center" />
    </div>
  )
}

/** HirePug Cloud only: days left in the trial, or why nothing can change. */
function PlanBanner({
  trialDaysLeft,
  readOnly,
  isOwner,
}: {
  trialDaysLeft: number | null
  readOnly: boolean
  isOwner: boolean
}) {
  if (!readOnly && trialDaysLeft === null) return null
  const text = readOnly
    ? 'This account is read-only until a plan is chosen. You can still see, export and delete everything.'
    : `${trialDaysLeft === 1 ? '1 day' : `${trialDaysLeft} days`} left in your trial.`
  return (
    <div
      role="status"
      className="-mt-2 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-tint px-4 py-3 font-semibold"
    >
      <p>{text}</p>
      {isOwner ? (
        <Button asChild size="sm">
          <Link to="/settings/billing">Choose a plan</Link>
        </Button>
      ) : (
        readOnly && (
          <p className="text-muted-foreground">Ask an owner to choose one.</p>
        )
      )}
    </div>
  )
}

function AccountMenu({ name, email }: { name: string; email: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex min-h-11 w-full items-center justify-between gap-2 rounded-full px-3.5 font-semibold hover:bg-tint-strong/60"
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
          <Link to="/dashboard/notifications">
            <Bell aria-hidden />
            Email notifications
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => signOut()}>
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
    try {
      await unwrap(authClient.organization.setActive({ organizationId }))
      goTo('/dashboard')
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

function AppError({ error }: ErrorComponentProps) {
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
