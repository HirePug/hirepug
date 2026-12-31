import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { useLayoutEffect } from 'react'
import type { ReactNode, Ref, RefObject } from 'react'
import { CandidateAvatar } from '#/components/candidate-avatar.tsx'
import { PageTitle } from '#/components/page.tsx'
import { jobsKey } from '#/lib/functions/jobs.ts'

/** The look of the link back to a list, for a router `Link`. */
export const backLinkClass =
  'flex min-h-11 items-center gap-1.5 self-start font-semibold text-link hover:text-primary'

/** The top of a candidate's or an application's page. */
export function PersonHeader({
  back,
  candidateId,
  name,
  nameRef,
  meta,
  tags,
  actions,
}: {
  /** A link back, with `backLinkClass`. */
  back: ReactNode
  candidateId: string
  name: ReactNode
  /** To give the name the focus. */
  nameRef?: Ref<HTMLHeadingElement>
  meta?: ReactNode
  /** Below `meta`. */
  tags?: ReactNode
  actions?: ReactNode
}) {
  return (
    <div className="flex flex-col gap-1">
      {back}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-center gap-4">
          <CandidateAvatar id={candidateId} className="size-16 max-sm:hidden" />
          <div className="flex min-w-0 flex-col gap-2.5">
            <PageTitle ref={nameRef}>
              <span className="break-words">{name}</span>
            </PageTitle>
            {meta && (
              <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-muted-foreground">
                {meta}
              </div>
            )}
            {tags}
          </div>
        </div>
        {actions && (
          <div className="flex min-w-0 flex-wrap gap-3">{actions}</div>
        )}
      </div>
    </div>
  )
}

/** Gives the name of the person the focus, when what had it is gone. */
export function focusName(title = document.querySelector('h1')) {
  if (!title || document.activeElement !== document.body) return
  title.tabIndex = -1
  title.focus({ preventScroll: true })
}

/** The same for a button that goes away with the right to use it. */
export function useFocusNameAfter(button: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const own = button.current
    const title = document.querySelector('h1')
    return () => {
      if (title && document.activeElement === own)
        queueMicrotask(() => focusName(title))
    }
  }, [button])
}

/** Goes from the page of someone who can no longer be seen to the candidates, and
 * forgets them. Whoever did not wait stays where they are. */
export function useLeavePerson() {
  const queryClient = useQueryClient()
  const router = useRouter()
  return async (candidateId: string, search?: { view: 'pool' }) => {
    const here = router.latestLocation.pathname.includes(candidateId)
    if (here) await router.navigate({ to: '/dashboard/candidates', search })
    // Never what is still loading: the page that waits for it would fail.
    queryClient.removeQueries({
      queryKey: jobsKey,
      type: 'inactive',
      fetchStatus: 'idle',
    })
    if (here) focusName()
  }
}
