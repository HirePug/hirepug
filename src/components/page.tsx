import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useRouter } from '@tanstack/react-router'
import type { NotFoundRouteProps } from '@tanstack/react-router'
import { Fragment, useEffect, useRef } from 'react'
import type { FocusEvent, ReactNode, Ref } from 'react'
import { Button } from '#/components/ui/button.tsx'
import { yourJobsQuery } from '#/lib/functions/home.ts'
import { isLink } from '#/lib/interviews.ts'

export function PageTitle({
  children,
  ref,
}: {
  children: ReactNode
  /** To give it the focus. */
  ref?: Ref<HTMLHeadingElement>
}) {
  return (
    <h1
      ref={ref}
      tabIndex={ref ? -1 : undefined}
      className="text-[44px] leading-none font-bold tracking-[-0.035em] text-balance outline-none"
    >
      {children}
    </h1>
  )
}

/** The title, a sentence under it and buttons on the right. */
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="grid grow gap-2">
        <PageTitle>{title}</PageTitle>
        {description && (
          <p aria-live="polite" className="leading-6 text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      {actions && <div className="flex min-w-0 flex-wrap gap-3">{actions}</div>}
    </div>
  )
}

/** One row that scrolls sideways on phones, so the line stays under every tab. */
export const tabRow =
  'flex gap-2 overflow-x-auto border-b border-input [scrollbar-width:none]'

/** Only the row scrolls. scrollIntoView would also move the page. The padding of
 * the row is room for a focus ring. */
function showInRow(row: Element, tab: Element) {
  const link = tab.getBoundingClientRect()
  const edge = row.getBoundingClientRect()
  const room = parseFloat(getComputedStyle(row).paddingLeft)
  const left = edge.left + room
  const right = edge.right - room
  if (link.left < left) row.scrollLeft += link.left - left
  else if (link.right > right) {
    // The start of a name that is longer than the row stays in view.
    row.scrollLeft += Math.min(link.right - right, link.left - left)
  }
}

/** For a row that scrolls sideways: browsers leave what shows in part where it
 * is. Not for a press, which must not move what is under the finger. */
export function showFocused({
  currentTarget,
  target,
}: FocusEvent<HTMLElement>) {
  if (
    target !== currentTarget &&
    // React also tells of the focus in a dialog that was opened from the row.
    currentTarget.contains(target) &&
    target.matches(':focus-visible')
  )
    showInRow(currentTarget, target)
}

/** A row of tabs, with a line under it unless it has a class of its own. The
 * chosen one is kept in view. */
export function Tabs({
  label,
  layout,
  className = tabRow,
  children,
}: {
  label: string
  /** Changes when a tab is chosen or gets wider without a new address. */
  layout?: string
  className?: string
  children: ReactNode
}) {
  const nav = useRef<HTMLElement>(null)
  const router = useRouter()
  useEffect(() => {
    const show = () => {
      const row = nav.current
      const chosen = row?.querySelector('[aria-current=page]')
      if (row && chosen) showInRow(row, chosen)
    }
    show()
    // The fonts can arrive later and make the tabs wider.
    void document.fonts.ready.then(show)
    // Going back, the router first puts the row where it was.
    return router.subscribe('onRendered', show)
  }, [layout, router])
  return (
    <nav
      ref={nav}
      aria-label={label}
      className={className}
      onFocus={showFocused}
    >
      {children}
    </nav>
  )
}

/** Props for a router link that looks like a tab. */
export const tabLink = {
  className:
    'flex min-h-12 shrink-0 items-center px-4 font-medium whitespace-nowrap text-muted-foreground hover:text-foreground focus-visible:-outline-offset-3',
  activeProps: {
    className:
      'font-bold! text-foreground! shadow-[inset_0_-3px_0_var(--primary)]',
  },
}

/** In the place of a part of a page that loads. Not seen when that is quick. */
export function LoadingPart() {
  return (
    <p
      role="status"
      className="animate-in fill-mode-both py-8 text-muted-foreground delay-300 fade-in-0"
    >
      Loading…
    </p>
  )
}

/** A cream panel with the pug, for when there is nothing to show. */
export function EmptyState({
  title,
  children,
  action,
}: {
  title: string
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3 rounded-2xl bg-cream px-6 py-4">
      <img src="/pug.svg" alt="" className="h-[60px] w-[84px] shrink-0" />
      <div className="grid flex-[1_1_240px] justify-items-start gap-0.5">
        <strong className="text-xl font-bold wrap-anywhere">{title}</strong>
        {children && <p className="leading-normal">{children}</p>}
        {action && <div className="pt-2">{action}</div>}
      </div>
    </div>
  )
}

export const notFoundTitle = 'Page not found · HirePug'

/** In place of what the viewer cannot see, or not any more. The sidebar and the
 * messages stay. */
export function NotFoundPart({
  link,
}: Partial<NotFoundRouteProps> & {
  /** In place of "Go to Jobs", on a page that has a title of its own above. */
  link?: ReactNode
}) {
  const title = useRef<HTMLHeadingElement>(null)
  const queryClient = useQueryClient()
  // They may have been taken off a job that the sidebar still lists.
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: yourJobsQuery.queryKey })
  }, [queryClient])
  // Only what the sidebar loads.
  const { data: jobs } = useQuery({ ...yourJobsQuery, enabled: false })
  useEffect(() => {
    // What had the focus went away with the page, or with the old list.
    if (document.activeElement === document.body) title.current?.focus()
  }, [jobs])
  return (
    <>
      {/* The route sets its title only when it loads, which is over when access
      is lost on the open page. */}
      <title>{notFoundTitle}</title>
      <div className="grid gap-2">
        {link ? (
          <h2
            ref={title}
            tabIndex={-1}
            className="text-[28px] leading-[1.2] font-bold tracking-[-0.02em] outline-none"
          >
            Page not found
          </h2>
        ) : (
          <PageTitle ref={title}>Page not found</PageTitle>
        )}
        <p className="leading-6 text-muted-foreground">
          It may have been removed, or you may no longer have access to it.
        </p>
      </div>
      <Button asChild variant="outline" className="self-start">
        {link ?? <Link to="/dashboard/jobs">Go to Jobs</Link>}
      </Button>
    </>
  )
}

/** A part of a page: its title and description on the left, the rest on
 * the right. Parts after the first have a dark line above them. */
export function Section({
  id,
  title,
  description,
  action,
  children,
}: {
  /** For links to this part, such as #interviews. */
  id?: string
  title: string
  description?: ReactNode
  /** A button under the description. */
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section
      id={id}
      className="flex scroll-mt-6 flex-wrap gap-x-10 gap-y-4 border-t-[1.5px] border-foreground pt-6 pb-8 first:border-t-0 first:pt-2"
    >
      <div className="flex flex-[1_0_200px] flex-col items-start gap-1.5">
        <h2 className="text-xl leading-tight font-bold tracking-[-0.01em]">
          {title}
        </h2>
        {description && (
          <p className="max-w-[30ch] text-[15px] leading-[1.45] text-pretty text-muted-foreground">
            {description}
          </p>
        )}
        {action && <div className="pt-2">{action}</div>}
      </div>
      <div className="flex min-w-0 flex-[4_1_var(--section-content,560px)] flex-col gap-5">
        {children}
      </div>
    </section>
  )
}

/** The last part of a settings page: questions that open to show the answer. */
export function Questions({ questions }: { questions: [string, string][] }) {
  return (
    <Section title="Questions">
      <div className="border-t border-border">
        {questions.map(([question, answer]) => (
          <details
            key={question}
            name="questions"
            className="border-b border-border"
          >
            <summary className="min-h-11 cursor-pointer py-3 font-semibold marker:text-link">
              {question}
            </summary>
            <p className="max-w-[65ch] pb-4 leading-normal text-muted-foreground">
              {answer}
            </p>
          </details>
        ))}
      </div>
    </Section>
  )
}

/** Which rows of a long list are shown, with buttons for the others. */
export function Pages({
  first,
  shown,
  total,
  page,
  pages,
  loading,
  onPage,
}: {
  /** How many rows are on the pages before this one. */
  first: number
  shown: number
  total: number
  page: number
  pages: number
  /** These are still the numbers of the list before. */
  loading: boolean
  onPage: (page: number) => void
}) {
  if (total === 0) return null
  const buttonProps = {
    variant: 'secondary',
    size: 'sm',
    // Not disabled, which would lose the focus. Dimmed when loading takes long.
    'aria-disabled': loading,
    className: 'transition aria-disabled:opacity-50 aria-disabled:delay-300',
  } as const
  return (
    <nav
      aria-label="Pages"
      className="mt-5 flex flex-wrap items-center gap-3 text-[15px] text-muted-foreground"
    >
      {first + 1}–{first + shown} of {total.toLocaleString('en-US')}
      <Button
        {...buttonProps}
        disabled={page === 1}
        onClick={() => !loading && onPage(page - 1)}
      >
        Previous
      </Button>
      <Button
        {...buttonProps}
        disabled={page === pages}
        onClick={() => !loading && onPage(page + 1)}
      >
        Next
      </Button>
    </nav>
  )
}

/** A text from a person. It becomes a link if it is a web address. */
export function TextOrLink({
  text,
  label = text,
}: {
  text: string
  label?: string
}) {
  if (!isLink(text)) return text
  return (
    <a
      href={text}
      target="_blank"
      rel="noopener noreferrer"
      className="font-semibold wrap-anywhere text-link underline underline-offset-2"
    >
      {/* Chrome does not break a line after a slash by itself. */}
      {label.split(/(?<=[/-])(?![/-])/).map((part, index) => (
        <Fragment key={index}>
          {index > 0 && <wbr />}
          {part}
        </Fragment>
      ))}
    </a>
  )
}
