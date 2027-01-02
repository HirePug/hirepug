import { useRouter } from '@tanstack/react-router'
import { Check } from 'lucide-react'
import { toast } from 'sonner'
import { confirmLeaving } from '#/components/candidate-stepper.tsx'
import { errorMessage, unwrap } from '#/components/form.tsx'
import { UpDownIcon } from '#/components/icons.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu.tsx'
import { authClient } from '#/lib/auth-client.ts'

/** Asks before the server does anything. Finds out in the way a reload does
 * whether something on the page is not saved. */
export const wantsToStay = () =>
  !window.dispatchEvent(new Event('beforeunload', { cancelable: true })) &&
  !confirmLeaving()

/** Opens a page fresh, so no data from another account stays in memory. Without
 * a question, which `wantsToStay` has asked. */
export const freshly = { reloadDocument: true, ignoreBlocker: true } as const

/** The current organization, and a menu for who has more than one. */
export function OrganizationMenu({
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
