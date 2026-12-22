import type { ReactNode } from 'react'
import { Initials } from '#/components/initials.tsx'
import { PageTitle } from '#/components/page.tsx'

/** The look of the link back to a list, for a router `Link`. */
export const backLinkClass =
  'flex min-h-11 items-center gap-1.5 self-start font-semibold text-link hover:text-primary'

/** The top of a candidate's or an application's page. */
export function PersonHeader({
  back,
  name,
  meta,
  actions,
}: {
  /** A link back, with `backLinkClass`. */
  back: ReactNode
  name: string
  meta?: ReactNode
  actions?: ReactNode
}) {
  return (
    <div className="flex flex-col gap-1">
      {back}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-center gap-4">
          <Initials
            name={name}
            className="size-16 bg-tint-strong text-xl text-link max-sm:hidden"
          />
          <div className="flex min-w-0 flex-col gap-2.5">
            <PageTitle>
              <span className="break-words">{name}</span>
            </PageTitle>
            {meta && (
              <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-muted-foreground">
                {meta}
              </div>
            )}
          </div>
        </div>
        {actions && <div className="flex flex-wrap gap-3">{actions}</div>}
      </div>
    </div>
  )
}
