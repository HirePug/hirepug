import { keepPreviousData, useQuery } from '@tanstack/react-query'
import {
  Link,
  createFileRoute,
  stripSearchParams,
  useHydrated,
} from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { ConfirmButton, useAction, whileBusy } from '#/components/actions.tsx'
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
import { KEPT_DAYS, PAGE_SIZE } from '#/lib/application.ts'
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

function RecentlyDeleted() {
  const { page } = Route.useSearch()
  const navigate = Route.useNavigate()
  const hydrated = useHydrated()
  const timeZone = useTimeZone()
  const { data, isPlaceholderData } = useQuery({
    ...deletedCandidatesQuery(page),
    placeholderData: keepPreviousData,
    // The page for errors, unless there is something to show.
    throwOnError: (_, query) => query.state.data === undefined,
  })
  // What is under `jobsKey` is about candidates too.
  const run = useAction(jobsKey)
  const [busy, setBusy] = useState<string[]>([])
  const title = useRef<HTMLHeadingElement>(null)
  const list = useRef<HTMLUListElement>(null)
  /** Whom someone is dealing with, and their place in the list. */
  const current = useRef<{ id: string; index: number }>(undefined)
  const rows = data?.rows

  // Once they have left the list, and the focus with them: to the one that took
  // their place.
  useEffect(() => {
    const from = current.current
    if (!rows || !from || rows.some(({ id }) => id === from.id)) return
    current.current = undefined
    // Someone can have gone on to another control.
    if (document.activeElement !== document.body) return
    const next = list.current?.children[Math.min(from.index, rows.length - 1)]
    const place = next instanceof HTMLElement ? next : title.current
    place?.focus({ preventScroll: true })
  }, [rows])

  if (!data) return null

  async function change(
    row: { id: string; index: number },
    save: () => Promise<unknown>,
    done: string,
  ) {
    current.current = row
    setBusy((ids) => [...ids, row.id])
    await run(save, done)
    setBusy((ids) => ids.filter((id) => id !== row.id))
  }

  return (
    <>
      <div className="flex flex-col gap-1">
        <Link to="/dashboard/candidates" className={backLinkClass}>
          <BackIcon />
          All candidates
        </Link>
        <div className="grid gap-2">
          <PageTitle ref={title}>Recently deleted</PageTitle>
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
          {data.rows.map((row, index) => {
            const { id, fullName: name, daysLeft } = row
            const isBusy = busy.includes(id)
            return (
              <li
                key={id}
                tabIndex={-1}
                className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-border py-4"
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
                      void change(
                        { id, index },
                        () => restoreCandidate({ data: { candidateId: id } }),
                        `${name} was restored`,
                      )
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
                        { id, index },
                        () => deletePermanently({ data: { candidateId: id } }),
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
