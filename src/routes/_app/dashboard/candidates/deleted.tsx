import { keepPreviousData, useQuery } from '@tanstack/react-query'
import {
  Link,
  createFileRoute,
  stripSearchParams,
  useHydrated,
} from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import {
  ConfirmButton,
  untilClosed,
  useAction,
  whileBusy,
} from '#/components/actions.tsx'
import { errorMessage, ringRoom } from '#/components/form.tsx'
import { BackIcon } from '#/components/icons.tsx'
import {
  EmptyState,
  NotFoundPart,
  PageTitle,
  Pages,
  notFoundTitle,
} from '#/components/page.tsx'
import { backLinkClass } from '#/components/person-header.tsx'
import { ignoreDoubleClick } from '#/components/stage-change.tsx'
import { formatAgo, useTimeZone } from '#/components/time.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  KEPT_DAYS,
  PAGE_SIZE,
  isEmailTaken,
  noLongerDeleted,
} from '#/lib/application.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import {
  deletePermanently,
  deletedCandidatesQuery,
  restoreCandidate,
} from '#/lib/functions/privacy.ts'

export const Route = createFileRoute('/_app/dashboard/candidates/deleted')({
  validateSearch: z.object({
    page: z.int().min(1).default(1).catch(1),
  }),
  search: { middlewares: [stripSearchParams({ page: 1 })] },
  loaderDeps: ({ search }) => search,
  loader: async ({ context: { queryClient }, deps: { page }, cause }) => {
    // The open page shows its rows until it has loaded the next ones itself.
    if (cause !== 'stay')
      await queryClient.ensureQueryData(deletedCandidatesQuery(page))
  },
  head: ({ match }) => ({
    meta: [
      {
        title:
          match.status === 'notFound'
            ? notFoundTitle
            : 'Recently deleted · HirePug',
      },
    ],
  }),
  component: RecentlyDeleted,
  notFoundComponent: NotFoundPart,
})

/** The messages that someone cannot be restored, by the id of that person. They
 * stay when the viewer leaves this page and comes back. */
const refusals = new Map<string, { message: string | number; since: number }>()

/** Everyone whom the viewer has tried to restore or remove. */
const tried = new Set<string>()

/** Who was above someone, when they were last in the list. */
const above = new Map<string, string[]>()

/** The title of this page, while it is open. */
let title: HTMLHeadingElement | null = null

/** The control outside the messages that had the focus, or was clicked, last. */
let cameFrom: EventTarget | null = null

/** Whether the last thing that the viewer did was with a key. :focus-visible does
 * not tell: it also fits what gets the focus after a click. */
let isKeyboard = false

/** Gives the focus to who now stands where someone was, or to the last one, or
 * else to the title. Those above them can have left too. */
function focusPlace(id: string) {
  const rows = [...document.querySelectorAll<HTMLElement>('[data-person]')]
  const ids = rows.map((row) => row.dataset.person ?? '')
  const last = ids.map((one) => above.get(id)?.includes(one)).lastIndexOf(true)
  const place = rows[ids.indexOf(id)] ?? rows[last + 1] ?? rows.at(-1) ?? title
  place?.focus({ preventScroll: true })
  // See `messages.tsx`. Nothing moves under a mouse or a finger.
  if (isKeyboard) place?.setAttribute('data-keep-in-sight', '')
}

/** Closes the message about someone. The focus does not go with it. */
function closeRefusal(id: string) {
  // Not undefined, which would dismiss all messages.
  toast.dismiss(refusals.get(id)?.message ?? '')
  const focus = document.activeElement
  const message = focus?.closest<HTMLElement>('[data-sonner-toast]')
  if (!(focus instanceof HTMLElement) || message?.dataset.testid !== id) return
  // An open dialog takes the focus back itself.
  if (document.querySelector('[role=alertdialog]')) return
  // What sonner gives the focus to now can be from an earlier message.
  const back = cameFrom
  // First, or sonner takes it along when the last message goes: someone can have
  // gone on by then.
  focus.blur()
  if (back instanceof HTMLElement) back.focus({ preventScroll: true })
  if (document.activeElement !== back) focusPlace(id)
}

/** Returns whether it worked. Says itself that the email address is taken. */
async function restore(id: string) {
  closeRefusal(id)
  try {
    await restoreCandidate({ data: { candidateId: id } })
    return true
  } catch (error) {
    const message = errorMessage(error)
    if (!isEmailTaken(message)) throw error
    // Another press can have been refused too, after a visit to another page.
    closeRefusal(id)
    // Always a new one: with the same id, it would go away with the old one.
    refusals.set(id, {
      message: toast.error(message, { ...untilClosed, testId: id }),
      since: Date.now(),
    })
    return false
  }
}

async function removeForGood(id: string) {
  try {
    await deletePermanently({ data: { candidateId: id } })
  } catch (error) {
    // The list cannot tell when it has more than one page.
    if (errorMessage(error) === noLongerDeleted) closeRefusal(id)
    throw error
  }
}

function RecentlyDeleted() {
  const { page } = Route.useSearch()
  const navigate = Route.useNavigate()
  const hydrated = useHydrated()
  const timeZone = useTimeZone()
  const { data, dataUpdatedAt, isPlaceholderData } = useQuery({
    ...deletedCandidatesQuery(page),
    placeholderData: keepPreviousData,
    // The page for errors, unless there is something to show.
    throwOnError: (_, query) => query.state.data === undefined,
  })
  // What is under `jobsKey` is about candidates too.
  const run = useAction(jobsKey)
  const [busy, setBusy] = useState<string[]>([])
  const list = useRef<HTMLUListElement>(null)
  /** Who had the focus last, also in their dialog. */
  const focused = useRef<string>(undefined)
  const rows = data?.rows

  useEffect(() => {
    const listener = new AbortController()
    const options = { capture: true, passive: true, signal: listener.signal }
    for (const type of ['keydown', 'pointerdown', 'wheel'] as const)
      window.addEventListener(
        type,
        () => {
          if (type !== 'wheel') isKeyboard = type === 'keydown'
          document
            .querySelector('[data-keep-in-sight]')
            ?.removeAttribute('data-keep-in-sight')
        },
        options,
      )
    const isMessage = (target: EventTarget | null) =>
      target instanceof Element && target.closest('[data-sonner-toaster]')
    window.addEventListener(
      'focusin',
      ({ target, relatedTarget }) => {
        // Nothing had it when Tab starts from the page itself.
        const control = isMessage(target) ? relatedTarget : target
        if (control && !isMessage(control)) cameFrom = control
      },
      options,
    )
    // Safari does not give the focus to a button that is clicked.
    window.addEventListener(
      'click',
      ({ target }) => {
        if (target instanceof Element && !isMessage(target))
          cameFrom = target.closest('a, button') ?? cameFrom
      },
      options,
    )
    return () => {
      listener.abort()
      cameFrom = null
      isKeyboard = false
    }
  }, [])

  // Once they have left the list, and the focus with them: to the one that took
  // their place.
  useEffect(() => {
    if (!rows) return
    const ids = rows.map(({ id }) => id)
    for (const [index, id] of ids.entries()) above.set(id, ids.slice(0, index))
    const id = focused.current
    if (!id || ids.includes(id)) return
    // Not when the list shows another page.
    if (!tried.has(id)) return
    focused.current = undefined
    // Someone can have gone on to another control.
    if (document.activeElement === document.body) focusPlace(id)
  }, [rows])

  // The messages about people who have left the list.
  useEffect(() => {
    // With more pages, they can be on another one.
    if (data?.pages !== 1 || isPlaceholderData) return
    for (const [id, { since }] of refusals)
      if (
        // Not with a list from before the message: they can be newer than that.
        dataUpdatedAt > since &&
        !data.rows.some((row) => row.id === id)
      )
        closeRefusal(id)
  }, [data, dataUpdatedAt, isPlaceholderData])

  if (!data) return null

  async function change(
    id: string,
    /** Returns false when it has said itself that it failed. */
    save: () => Promise<boolean | void>,
    done: string,
  ) {
    tried.add(id)
    setBusy((ids) => [...ids, id])
    await run(save, (result) => {
      if (result === false) return
      closeRefusal(id)
      return done
    })
    setBusy((ids) => ids.filter((other) => other !== id))
  }

  return (
    <>
      <div className="flex flex-col gap-1">
        <Link to="/dashboard/candidates" className={backLinkClass}>
          <BackIcon />
          All candidates
        </Link>
        <div className="grid gap-2">
          <PageTitle
            ref={(heading) => {
              title = heading
            }}
          >
            Recently deleted
          </PageTitle>
          <p className="leading-6 text-muted-foreground">
            Candidates stay here for {KEPT_DAYS} days. Then they are deleted for
            good.
          </p>
        </div>
      </div>
      {data.rows.length === 0 ? (
        <EmptyState title="Nothing here">
          Candidates you delete stay here for {KEPT_DAYS} days.
        </EmptyState>
      ) : (
        <ul
          ref={list}
          aria-label="Recently deleted"
          className="border-t-[1.5px] border-foreground"
        >
          {data.rows.map((row) => {
            const { id, fullName: name, daysLeft } = row
            const isBusy = busy.includes(id)
            return (
              <li
                key={id}
                tabIndex={-1}
                data-person={id}
                onFocus={() => {
                  focused.current = id
                }}
                className={`flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-border py-4 ${ringRoom}`}
              >
                <div className="grid min-w-0 flex-[2_1_240px] gap-0.5 wrap-anywhere">
                  <p className="font-semibold">{name}</p>
                  <p className="text-[15px] text-muted-foreground">
                    {row.email}
                  </p>
                  <p className="text-[15px]">
                    {row.jobs.join(', ') || 'No applications'}
                  </p>
                </div>
                <div className="grid min-w-0 flex-[1_1_220px] gap-0.5 text-[15px] wrap-anywhere">
                  <p>
                    Deleted for good{' '}
                    {daysLeft === 0
                      ? 'tonight'
                      : `in ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}`}
                  </p>
                  {/* The server's text can be from before midnight, and React keeps
                      it. A new key replaces it. */}
                  <p
                    key={String(hydrated)}
                    suppressHydrationWarning
                    className="text-muted-foreground"
                  >
                    Deleted {formatAgo(row.deletedAt, timeZone).toLowerCase()}{' '}
                    {row.isAutomatic
                      ? 'automatically'
                      : `by ${row.deletedBy ?? 'Deleted user'}`}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    className={whileBusy}
                    disabled={!hydrated}
                    aria-disabled={isBusy}
                    onClick={(event) => {
                      if (isBusy) return
                      // The next row can be under the pointer by then.
                      ignoreDoubleClick(
                        event,
                        [...(list.current?.children ?? [])].filter(
                          (other) => !other.contains(event.currentTarget),
                        ),
                      )
                      void change(id, () => restore(id), `${name} was restored`)
                    }}
                  >
                    Restore<span className="sr-only"> {name}</span>
                  </Button>
                  <ConfirmButton
                    label="Delete permanently"
                    ariaLabel={`Delete permanently ${name}`}
                    title={`Delete ${name} permanently?`}
                    description="Their details, applications, notes, reviews, emails and files are deleted now. You can't undo this."
                    busy={isBusy}
                    onConfirm={() =>
                      void change(
                        id,
                        () => removeForGood(id),
                        `${name} was permanently deleted`,
                      )
                    }
                  />
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {data.pages > 1 && (
        <Pages
          first={(data.page - 1) * PAGE_SIZE}
          shown={data.rows.length}
          total={data.total}
          page={data.page}
          pages={data.pages}
          loading={isPlaceholderData}
          onPage={(next) => navigate({ search: { page: next } })}
        />
      )}
    </>
  )
}
