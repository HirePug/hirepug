import { Link, ScriptOnce, useHydrated } from '@tanstack/react-router'
import { Fragment, useEffect, useRef } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { ApplicationForm } from '#/components/application-form.tsx'
import { ApplyLater } from '#/components/apply-later.tsx'
import { nativeSelectClass } from '#/components/form.tsx'
import { Button } from '#/components/ui/button.tsx'
import { groupJobs, ringOn, textOn } from '#/lib/careers.ts'
import type { EmbedOptions, Filters } from '#/lib/careers.ts'
import type { PublicJob } from '#/lib/functions/careers.ts'
import { jobFacts } from '#/lib/job-facts.ts'
import { formatSalary } from '#/lib/jobs.ts'
import type { JobInput } from '#/lib/jobs.ts'

// What the careers pages and the widget have in common.

/** Plain greys: these pages show the company, not HirePug. Dark: see .dark. */
const lightTheme = {
  '--foreground': '#222222',
  '--card-foreground': '#222222',
  '--muted-foreground': '#5a5a5a',
  '--muted': '#f3f5f7',
  '--accent': '#f3f5f7',
  '--border': '#d5d9de',
  '--input': '#858c95',
}

/** Applies a company's colour, and the light greys unless the widget is dark.
 * Without a colour of their own, links have that of the text around them. */
export function brandStyle(
  color: string | null,
  dark = false,
  linkColor: string | null = null,
) {
  // The widget cannot know the website's own background: see .dark.
  const ring = color && ringOn(dark ? '#1e2329' : '#ffffff', color)
  return {
    ...(!dark && lightTheme),
    ...(color && {
      '--primary': color,
      '--primary-foreground': textOn(color),
      '--ring': ring,
      // Behind the text of a button under the mouse.
      '--link': color,
    }),
    // Around the filled buttons of the widget that are hard to see there.
    ...(dark && ring !== color && { '--button-line': ring }),
    ...(linkColor && { '--link-text': linkColor }),
  } as CSSProperties
}

/** The frame of every hosted page. */
export function CareersLayout({
  organization,
  children,
}: {
  organization: PublicJob['organization']
  children: ReactNode
}) {
  const { socialLinks, showPoweredBy } = organization
  return (
    <div
      className="flex min-h-svh flex-col text-foreground"
      style={brandStyle(organization.brandColor)}
    >
      <div className="h-2 bg-primary" />
      <header className="mx-auto w-full max-w-3xl px-5 pt-8">
        <Link
          to="/jobs/$orgSlug"
          params={{ orgSlug: organization.slug }}
          className="inline-flex min-h-11 items-center gap-3 text-xl font-bold wrap-anywhere"
        >
          {organization.logoPath ? (
            <img
              src={organization.logoPath}
              alt=""
              className="h-10 max-w-40 object-contain"
            />
          ) : (
            <span
              aria-hidden
              className="flex size-10 shrink-0 items-center justify-center rounded-[10px] bg-primary text-base text-primary-foreground"
            >
              {organization.name.charAt(0).toUpperCase()}
            </span>
          )}
          {organization.name}
        </Link>
      </header>
      <main className="mx-auto w-full max-w-3xl flex-1 px-5 pt-8 pb-12">
        {children}
      </main>
      {(socialLinks.length > 0 || showPoweredBy) && (
        <footer className="grid justify-items-center gap-2 px-5 pb-8 text-center">
          {socialLinks.length > 0 && (
            <ul
              aria-label="Social links"
              className="flex flex-wrap justify-center"
            >
              {socialLinks.map(({ name, url }) => (
                <li key={name}>
                  <a
                    href={url}
                    target="_blank"
                    rel="noopener"
                    className="inline-flex min-h-11 items-center px-3 font-semibold text-muted-foreground hover:text-foreground hover:underline"
                  >
                    {name}
                  </a>
                </li>
              ))}
            </ul>
          )}
          {showPoweredBy && <PoweredBy />}
        </footer>
      )}
    </div>
  )
}

export function PoweredBy() {
  return (
    <a
      href="https://hirepug.com"
      target="_blank"
      rel="noopener"
      className="text-sm text-muted-foreground hover:text-foreground hover:underline"
    >
      Powered by HirePug
    </a>
  )
}

/** The big title of a public page. */
const titleClass =
  'text-4xl leading-[1.1] font-bold tracking-[-0.03em] wrap-anywhere sm:text-[44px]'

export function CareersTitle({ children }: { children: ReactNode }) {
  return <h1 className={titleClass}>{children}</h1>
}

type ListedJob = Pick<JobInput, 'workplaceType' | 'employmentType'> & {
  slug: string
  title: string
  department: string
  location: string
  url: string
}

/** The jobs in a box: filters on top, one row per job, the count below. */
export function JobList({
  jobs,
  departments,
  locations,
  filters,
  onFilter,
  renderLink,
  apply = false,
  groupBy,
  compact = false,
  footer,
}: {
  jobs: ListedJob[]
  /** Those of the jobs, in order. */
  departments: string[]
  locations: string[]
  filters: Filters
  onFilter: (changes: Filters) => void
  /** Puts the link to a job around its title and facts. */
  renderLink: (
    job: ListedJob,
    props: { className: string; children: ReactNode },
  ) => ReactNode
  /** Shows an "Apply" button on each row. */
  apply?: boolean
  /** Puts the jobs under headings. */
  groupBy?: EmbedOptions['group-by']
  /** Lower rows, with the facts beside the title. */
  compact?: boolean
  /** Shown at the end of the last line. */
  footer?: ReactNode
}) {
  const hydrated = useHydrated()
  const menus = useRef<HTMLDivElement>(null)
  // What someone chose before the page was ready, which is still in the menus.
  useEffect(() => {
    const early: Filters = {}
    for (const { name, value } of menus.current!.querySelectorAll('select')) {
      const key = name === 'location' ? name : 'department'
      if (value !== (filters[key] ?? '')) early[key] = value || undefined
    }
    if (Object.keys(early).length > 0) onFilter(early)
  }, [])
  const shown = jobs.filter(
    (job) =>
      (!filters.department || job.department === filters.department) &&
      (!filters.location || job.location === filters.location),
  )
  const groups = groupJobs(
    shown,
    groupBy === 'location' ? locations : departments,
    groupBy,
  )

  const menu = (
    key: keyof Filters,
    label: string,
    all: string,
    names: string[],
  ) => {
    const choices = new Set(names)
    if (choices.size < 2 && !filters[key]) return null
    // The address can name something that has no open jobs at the moment.
    if (filters[key]) choices.add(filters[key])
    return (
      <select
        aria-label={label}
        name={key}
        value={filters[key] ?? ''}
        onChange={(event) =>
          onFilter({ [key]: event.target.value || undefined })
        }
        className={`flex-[1_1_200px] rounded-full ${nativeSelectClass}`}
      >
        <option value="">{all}</option>
        {[...choices].map((choice) => (
          // Without a value, the browser would merge double spaces.
          <option key={choice} value={choice}>
            {choice}
          </option>
        ))}
      </select>
    )
  }

  return (
    <div className="overflow-clip rounded-2xl border border-border">
      <div
        ref={menus}
        className="flex flex-wrap gap-3 border-b border-border px-4 py-4 empty:hidden sm:px-5"
      >
        {menu('department', 'Department', 'All departments', departments)}
        {menu('location', 'Location', 'All locations', locations)}
      </div>
      {shown.length > 0 ? (
        <div className="divide-y divide-border">
          {groups.map(({ name, jobs: group }) => (
            <Fragment key={name}>
              {name && (
                <h2 className="bg-muted px-4 py-2 font-semibold wrap-anywhere sm:px-5">
                  {name}
                </h2>
              )}
              <ul className="divide-y divide-border">
                {group.map((job) => (
                  <li key={job.slug}>
                    {renderLink(job, {
                      className: `${compact ? 'min-h-11 py-1.5' : 'py-3.5'} flex items-center justify-between gap-4 px-4 outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:ring-inset sm:px-5`,
                      children: (
                        <>
                          <span
                            className={
                              compact
                                ? 'flex min-w-0 flex-wrap items-baseline gap-x-3'
                                : 'grid min-w-0 gap-0.5'
                            }
                          >
                            <span className="text-[17px] font-semibold wrap-anywhere text-(--link-text)">
                              {job.title}
                            </span>
                            <span className="text-sm wrap-anywhere text-muted-foreground">
                              {jobFacts(job, groupBy)}
                            </span>
                          </span>
                          {apply && (
                            <span
                              aria-hidden
                              className="shrink-0 rounded-full bg-primary px-[18px] py-2.5 font-semibold text-primary-foreground"
                            >
                              Apply
                            </span>
                          )}
                        </>
                      ),
                    })}
                  </li>
                ))}
              </ul>
            </Fragment>
          ))}
        </div>
      ) : (
        <div className="grid justify-items-start gap-1 px-4 py-5 sm:px-5">
          {jobs.length > 0 ? (
            <>
              <p className="font-semibold">No jobs match these filters</p>
              <button
                type="button"
                disabled={!hydrated}
                className="min-h-11 underline underline-offset-2 disabled:opacity-50"
                onClick={() =>
                  onFilter({ department: undefined, location: undefined })
                }
              >
                Show all jobs
              </button>
            </>
          ) : (
            <>
              <p className="font-semibold">No open jobs right now</p>
              <p className="text-muted-foreground">Please check back later.</p>
            </>
          )}
        </div>
      )}
      <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 border-t border-border px-4 py-3 text-sm text-muted-foreground sm:px-5">
        <span>
          {shown.length} {shown.length === 1 ? 'open job' : 'open jobs'}
        </span>
        {footer}
      </div>
    </div>
  )
}

/** Before the router runs, a press on "Apply for this job" makes an entry in the
 * history without the router's number, which then counts as 0. This gives it the
 * number after that of the page, or that of the page if it was at #apply already:
 * a press then makes no new entry, but Firefox still drops the number. Back to a
 * page that was just opened gives that one its own.
 * Once a page that is reloaded is complete, the browser scrolls it to where it
 * was before, away from the form. With "manual" it does not, and then Forward
 * has to scroll here too. */
const numberEarlyPress = `{
  const index = history.state?.__TSR_index ?? 0
  const before = location.hash
  onpopstate = () => {
    if (location.hash === '#apply') {
      history.scrollRestoration = 'manual'
      document.getElementById('apply').scrollIntoView()
    }
    if (history.state) return
    const key = 'early' + Date.now()
    history.replaceState({ __TSR_index: index + (location.hash !== before), __TSR_key: key, key }, '')
  }
}`

/** A job's description with the application form. */
export function JobPage({
  page: {
    url,
    job,
    organization,
    questions,
    retentionConsent,
    openedAt,
    captcha,
    canEmailLink,
  },
  source,
  onApplied,
  children,
}: {
  page: PublicJob
  source: 'careers_page' | 'embed'
  onApplied: () => Promise<void>
  /** Between the description and the form. */
  children?: ReactNode
}) {
  const hydrated = useHydrated()
  const formTitle = useRef<HTMLHeadingElement>(null)
  // From here on the router does it, see numberEarlyPress.
  useEffect(() => {
    window.onpopstate = null
  }, [])
  // Browsers solve no challenge in the widget on a website without HTTPS.
  const cannotSend =
    captcha && source === 'embed' && hydrated && !window.isSecureContext
  // Most websites refuse to open inside the widget, so links leave it.
  const description =
    source === 'embed'
      ? job.description.replaceAll('<a ', '<a target="_blank" ')
      : job.description
  const salary = formatSalary(job)
  // Inside the widget, a link cannot scroll the website around it.
  const apply = source === 'careers_page' &&
    organization.acceptingApplications && (
      <Button asChild>
        {/* Not a plain link: the router would not know how far back the pages
            before it are. */}
        <Link
          to="."
          search
          hash="apply"
          activeOptions={{ includeHash: true }}
          preload={false}
          // Otherwise a second press stays where the visitor has scrolled to.
          resetScroll={false}
          // The next Tab goes on from there, as after a plain link.
          onClick={() => formTitle.current?.focus({ preventScroll: true })}
        >
          Apply for this job
        </Link>
      </Button>
    )
  return (
    <div className="grid gap-8 wrap-anywhere">
      {source === 'careers_page' && <ScriptOnce>{numberEarlyPress}</ScriptOnce>}
      <div className="grid justify-items-start gap-3">
        <CareersTitle>{job.title}</CareersTitle>
        <p className="text-[17px] text-muted-foreground">
          {jobFacts(job)}
          {salary && (
            <>
              <br />
              <span className="font-semibold text-foreground">{salary}</span>
            </>
          )}
        </p>
        {canEmailLink && !cannotSend ? (
          <ApplyLater
            jobId={job.id}
            openedAt={openedAt}
            captcha={captcha}
            pageUrl={source === 'embed' ? url : undefined}
          >
            {apply}
          </ApplyLater>
        ) : (
          apply && <div className="mt-2">{apply}</div>
        )}
      </div>
      {/* Sanitised when saved, see server/sanitize.ts. */}
      <div
        className="rich-text"
        dangerouslySetInnerHTML={{ __html: description }}
      />
      {children}
      <section
        id="apply"
        className="mt-4 grid scroll-mt-4 gap-6 rounded-2xl border border-border p-5 sm:p-8"
      >
        <h2
          ref={formTitle}
          tabIndex={-1}
          className="text-2xl leading-tight font-bold tracking-[-0.02em] outline-none"
        >
          Apply
        </h2>
        {!organization.acceptingApplications ? (
          <p className="text-[17px] text-muted-foreground">
            This job is not accepting applications right now.
          </p>
        ) : cannotSend ? (
          <p className="text-[17px]">
            To apply,{' '}
            <a
              href={url}
              target="_blank"
              rel="noopener"
              className="font-semibold text-(--link-text) underline underline-offset-2"
            >
              open this job's page
            </a>
            .
          </p>
        ) : (
          <ApplicationForm
            job={job}
            questions={questions}
            retentionConsent={retentionConsent}
            organization={organization}
            openedAt={openedAt}
            captcha={captcha}
            source={source}
            onApplied={onApplied}
          />
        )}
      </section>
    </div>
  )
}

export function ThankYou({
  page: { job, organization },
  children,
}: {
  page: PublicJob
  children: ReactNode
}) {
  return (
    <div className="grid justify-items-start gap-4">
      {/* Screen readers announce the result when it gets the focus. */}
      <h1 ref={focus} tabIndex={-1} className={`${titleClass} outline-none`}>
        Thank you for applying
      </h1>
      <p className="text-[17px] leading-normal wrap-anywhere">
        {organization.name} has received your application for {job.title}. The
        team will contact you about the next steps.
      </p>
      <Button asChild variant="outline" className="mt-2">
        {children}
      </Button>
    </div>
  )
}

const focus = (element: HTMLElement | null) => element?.focus()
