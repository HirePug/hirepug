import { useSuspenseQuery } from '@tanstack/react-query'
import {
  Link,
  Outlet,
  createFileRoute,
  linkOptions,
  useLocation,
} from '@tanstack/react-router'
import { Check } from 'lucide-react'
import { ChevronDownIcon } from '#/components/icons.tsx'
import { PageTitle } from '#/components/page.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu.tsx'
import { viewerQuery } from '#/lib/functions/session.ts'

export const Route = createFileRoute('/_app/settings')({
  component: SettingsLayout,
})

const allGroups = [
  {
    heading: 'Company',
    pages: linkOptions([
      { to: '/settings/organization', label: 'Organization' },
      { to: '/settings/team', label: 'Team' },
      { to: '/settings/careers', label: 'Careers page' },
      { to: '/settings/departments', label: 'Departments' },
      { to: '/settings/locations', label: 'Locations' },
      { to: '/settings/billing', label: 'Billing' },
    ]),
  },
  {
    heading: 'Hiring',
    pages: linkOptions([
      { to: '/settings/stages', label: 'Default stages' },
      { to: '/settings/templates', label: 'Email templates' },
      { to: '/settings/rejection-reasons', label: 'Rejection reasons' },
      { to: '/settings/sources', label: 'Sources' },
    ]),
  },
  {
    heading: 'Data',
    pages: linkOptions([
      { to: '/settings/privacy', label: 'Privacy' },
      { to: '/settings/audit', label: 'Audit log' },
    ]),
  },
]

function SettingsLayout() {
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  const pathname = useLocation({ select: (location) => location.pathname })
  const isOwner = viewer?.organization?.isOwner
  const groups = allGroups.map(({ heading, pages }) => ({
    heading,
    pages: pages.filter(
      ({ to }) =>
        (to !== '/settings/audit' || isOwner) &&
        (to !== '/settings/billing' || (isOwner && viewer.billing)),
    ),
  }))
  // Also while a page below it is open, such as one email template.
  const current = groups
    .flatMap(({ pages }) => pages)
    .find(({ to }) => `${pathname}/`.startsWith(`${to}/`))

  return (
    <>
      <PageTitle>Settings</PageTitle>
      <div className="flex flex-col gap-6 lg:flex-row lg:gap-10">
        {/* Both menus are always there and CSS shows one, so that a reload
            does not switch between them. */}
        <nav aria-label="Settings" className="shrink-0 lg:w-44">
          <div className="grid gap-6 max-lg:hidden">
            {groups.map(({ heading, pages }) => (
              <div key={heading}>
                <h2 className="pt-2 pb-1.5 text-sm font-medium text-muted-foreground">
                  {heading}
                </h2>
                <ul className="border-l border-input">
                  {pages.map(({ label, ...link }) => (
                    <li key={link.to}>
                      <Link
                        {...link}
                        className="flex min-h-11 items-center px-4 font-medium text-muted-foreground hover:text-foreground"
                        activeProps={{
                          className:
                            'font-bold! text-foreground! shadow-[inset_3px_0_0_var(--primary)]',
                        }}
                      >
                        {label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          {/* Not modal: that hides the page from screen readers while its
              controls can still get the focus. */}
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                className="w-full justify-between sm:w-72 lg:hidden"
                // Starts with the visible name, so voice control finds it.
                aria-label={`${current?.label ?? 'Choose a page'}, settings menu`}
              >
                {current?.label ?? 'Choose a page'}
                <ChevronDownIcon />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="w-(--radix-dropdown-menu-trigger-width) lg:hidden"
            >
              {groups.map(({ heading, pages }) => (
                <DropdownMenuGroup key={heading} aria-label={heading}>
                  <DropdownMenuLabel className="text-muted-foreground">
                    {heading}
                  </DropdownMenuLabel>
                  {pages.map(({ label, ...link }) => (
                    <DropdownMenuItem key={link.to} asChild>
                      <Link {...link} activeProps={{ className: 'font-bold!' }}>
                        {label}
                        {link.to === current?.to && (
                          <Check className="ml-auto" aria-hidden />
                        )}
                      </Link>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </nav>
        {/* Titles go beside the content only where a row of a managed list
            still fits on one line. */}
        <div className="min-w-0 flex-1 [--section-content:640px]">
          <Outlet />
        </div>
      </div>
    </>
  )
}
