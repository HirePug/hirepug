import { useEffect, useState } from 'react'
import { Check } from 'lucide-react'
import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute, useHydrated } from '@tanstack/react-router'
import { VideoIcon, WarningIcon, placeIcons } from '#/components/icons.tsx'
import { CandidateAvatar } from '#/components/candidate-avatar.tsx'
import { PageTitle, TextOrLink } from '#/components/page.tsx'
import { RecentlyViewed } from '#/components/recently-viewed.tsx'
import { TimeZoneNote, viewerTimeZone } from '#/components/time.tsx'
import { CopyButton } from '#/components/actions.tsx'
import { Button } from '#/components/ui/button.tsx'
import { upcomingInterviewsQuery } from '#/lib/functions/applications.ts'
import type { listUpcomingInterviews } from '#/lib/functions/applications.ts'
import { jobsOverviewQuery, onboardingQuery } from '#/lib/functions/home.ts'
import { viewerQuery } from '#/lib/functions/session.ts'
import { isLink, placeOf } from '#/lib/interviews.ts'
import {
  dayIn,
  describeDay,
  findOverlaps,
  groupByDay,
  startingSoon,
  timeIn,
} from '#/lib/schedule.ts'

export const Route = createFileRoute('/_app/dashboard/')({
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.ensureQueryData(upcomingInterviewsQuery),
      context.queryClient.ensureQueryData(jobsOverviewQuery),
      context.queryClient.ensureQueryData(onboardingQuery),
    ]),
  head: () => ({ meta: [{ title: 'Home · HirePug' }] }),
  component: Home,
})

type Interview = Awaited<ReturnType<typeof listUpcomingInterviews>>[number]

/** How many days show before "Show later interviews". */
const FIRST_DAYS = 4

/** The current time, updated every 30 seconds. */
function useNow() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

/**
 * Until the browser takes over, the times are in UTC and not to be seen. They
 * only take up room, so that a reload can go back to its old place. That place
 * must not move with the content above it, hence `overflow-anchor`.
 */
function useZone() {
  const hydrated = useHydrated()
  return {
    hydrated,
    zone: hydrated ? viewerTimeZone() : 'UTC',
    className: `[overflow-anchor:none] ${hydrated ? '' : 'invisible'}`,
  }
}

function Home() {
  const { data: interviews } = useSuspenseQuery(upcomingInterviewsQuery)
  const { data: overview } = useSuspenseQuery(jobsOverviewQuery)
  // Times depend on the viewer's zone and clock, which only the browser knows.
  const hydrated = useHydrated()
  const now = useNow()
  const next = interviews[0]
  const soon =
    hydrated && next ? startingSoon(next.candidate, next.startsAt, now) : ''

  return (
    <>
      <PageTitle>Home</PageTitle>
      {hydrated && <Onboarding />}
      {next ? (
        <NextUp interview={next} now={now} soon={soon} />
      ) : (
        <section className="flex flex-wrap items-center gap-x-7 gap-y-5 rounded-2xl bg-cream p-5 sm:p-8">
          <img src="/pug.svg" alt="" className="h-[100px] w-[140px] shrink-0" />
          <div className="flex flex-[1_1_320px] flex-col items-start gap-2">
            <h2 className="text-2xl leading-tight font-bold tracking-[-0.015em]">
              No interviews coming up
            </h2>
            <p className="max-w-[56ch] leading-normal">
              Your interviews show up here, with the time and the call link.
            </p>
            {overview.plansInterviews && (
              <Button
                asChild
                variant="ghost"
                // In two lines where the card is too narrow for one.
                className="mt-2 h-auto min-h-12 max-w-full bg-background py-2 text-center whitespace-normal hover:bg-tint max-sm:px-4"
              >
                <Link to="/dashboard/candidates">
                  Choose someone to interview
                </Link>
              </Button>
            )}
          </div>
        </section>
      )}
      {overview.waiting > 0 && (
        <section
          aria-label="Applicants to review"
          className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-2xl bg-tint px-6 py-4 [overflow-anchor:none]"
        >
          <div className="flex flex-col gap-0.5">
            <h2 className="text-xl leading-tight font-bold tracking-[-0.01em]">
              {overview.waiting === 1
                ? '1 person is waiting for a first look'
                : `${overview.waiting} people are waiting for a first look`}
            </h2>
            <span className="wrap-anywhere text-muted-foreground">
              {overview.jobsWaiting === 1
                ? `For ${overview.mostWaiting!.title}.`
                : `Across ${overview.jobsWaiting} jobs. ${overview.mostWaiting!.title} has the most, with ${overview.mostWaiting!.count}.`}
            </span>
          </div>
          <Button asChild variant={soon ? 'secondary' : 'default'}>
            <Link to="/dashboard/jobs">Review applicants</Link>
          </Button>
        </section>
      )}
      {next && <Upcoming interviews={interviews} now={now} />}
      {/* Only the browser knows whether it is hidden, so until then there is
      room for it below everything else. */}
      {!hydrated && (
        <div className="invisible">
          <Onboarding />
        </div>
      )}
      {hydrated && <RecentlyViewed />}
    </>
  )
}

/** The first steps for a new organization, until they are done or hidden. */
function Onboarding() {
  const { data: steps } = useSuspenseQuery(onboardingQuery)
  const { data: overview } = useSuspenseQuery(jobsOverviewQuery)
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  const hydrated = useHydrated()
  // Per browser: it only hides a reminder.
  const key = `hirepug:onboarding-hidden:${viewer?.organization?.id}`
  const [hidden, setHidden] = useState(false)
  if (!steps || hidden) return null
  if (hydrated && localStorage.getItem(key) === '1') return null
  const list = [
    {
      done: steps.logo,
      title: 'Add your logo',
      text: 'It appears on your careers page and in emails.',
      action: (
        <Button asChild variant="secondary" size="sm">
          <Link to="/settings/organization">Add logo</Link>
        </Button>
      ),
    },
    {
      done: steps.job,
      title: 'Create your first job',
      text: 'Write what the role is about, then publish it.',
      action: (
        <Button asChild variant="secondary" size="sm">
          <Link to="/dashboard/jobs/new">New job</Link>
        </Button>
      ),
    },
    {
      done: steps.shared,
      title: 'Share your careers link',
      text: 'Post it wherever people find you. Done when the first person applies.',
      action: (
        <CopyButton variant="secondary" size="sm" text={steps.careersUrl} />
      ),
    },
    {
      done: steps.teammate,
      title: 'Invite a teammate',
      text: 'Everyone on your team is free.',
      action: (
        <Button asChild variant="secondary" size="sm">
          <Link to="/settings/team">Invite</Link>
        </Button>
      ),
    },
  ]
  const done = list.filter((step) => step.done).length
  if (done === list.length) return null

  return (
    <section
      aria-labelledby="onboarding-title"
      className="flex flex-col gap-4 rounded-2xl bg-cream p-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2
          id="onboarding-title"
          className="text-2xl leading-tight font-bold tracking-[-0.015em]"
        >
          Get started
        </h2>
        <span className="text-muted-foreground">
          {done} of {list.length} done
        </span>
      </div>
      <ol className="grid gap-3">
        {list.map((step) => (
          <li
            key={step.title}
            className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-background px-4 py-3"
          >
            <span
              className={`flex size-7 shrink-0 items-center justify-center rounded-full ${step.done ? 'bg-primary text-primary-foreground' : 'border-2 border-border'}`}
            >
              {step.done && <Check className="size-4" aria-hidden />}
            </span>
            <div className="flex flex-[1_1_240px] flex-col">
              <strong className={step.done ? 'line-through' : undefined}>
                {step.title}
                <span className="sr-only">{step.done ? ' (done)' : ''}</span>
              </strong>
              <span className="text-[15px] text-muted-foreground">
                {step.text}
              </span>
            </div>
            {!step.done && step.action}
          </li>
        ))}
      </ol>
      {overview.sampleJobId && (
        <p>
          Want to look around first?{' '}
          <Link
            to="/dashboard/jobs/$jobId/applicants"
            params={{ jobId: overview.sampleJobId }}
            className="inline-flex min-h-11 items-center font-semibold text-link underline hover:text-primary"
          >
            Open the sample job.
          </Link>
        </p>
      )}
      <Button
        variant="ghost"
        size="sm"
        className="self-start"
        onClick={() => {
          localStorage.setItem(key, '1')
          setHidden(true)
        }}
      >
        Hide this list
      </Button>
    </section>
  )
}

function NextUp({
  interview,
  now,
  soon,
}: {
  interview: Interview
  now: Date
  soon?: string
}) {
  const { zone, className } = useZone()
  const { phrase } = describeDay(
    dayIn(interview.startsAt, zone),
    dayIn(now, zone),
  )
  const { locationType, locationOrLink: where } = interview
  const link = locationType === 'video' && isLink(where)
  const how = {
    video: ' on a video call',
    phone: ' by phone',
    address: where && ` at ${where}`,
  }
  return (
    <section
      aria-label="Next interview"
      className={`flex flex-wrap items-center justify-between gap-x-6 gap-y-4 rounded-2xl bg-cream px-6 py-5 ${className}`}
    >
      <div className="flex items-center gap-[18px]">
        <CandidateAvatar id={interview.candidateId} className="size-[60px]" />
        <div className="flex flex-col gap-1">
          <h2 className="text-2xl leading-tight font-bold tracking-[-0.015em] wrap-anywhere">
            {soon ||
              `Next up is ${interview.candidate}, ${phrase} at ${timeIn(interview.startsAt, zone)}`}
          </h2>
          <span className="wrap-anywhere">
            {interview.job} interview, {interview.durationMinutes} minutes
            {how[locationType]}
          </span>
        </div>
      </div>
      <div className="flex flex-wrap gap-3">
        <Button asChild variant="ghost" className="bg-background hover:bg-tint">
          <Link
            to="/dashboard/applications/$applicationId"
            params={{ applicationId: interview.applicationId }}
          >
            View profile
          </Link>
        </Button>
        {link && (
          <Button
            asChild
            variant={soon ? 'default' : 'ghost'}
            className={soon ? '' : 'bg-background hover:bg-tint'}
          >
            <a href={where} target="_blank" rel="noopener noreferrer">
              <VideoIcon />
              Join call
            </a>
          </Button>
        )}
      </div>
    </section>
  )
}

function Upcoming({ interviews, now }: { interviews: Interview[]; now: Date }) {
  const [all, setAll] = useState(false)
  const { hydrated, zone, className } = useZone()
  // One day of the viewer can be on two days in UTC.
  const firstDays = hydrated ? FIRST_DAYS : 2 * FIRST_DAYS
  const days = groupByDay(interviews, zone, now)
  const overlaps = findOverlaps(interviews)
  return (
    <section className={`flex flex-col gap-4 ${className}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 pt-2">
        <h2 className="text-[22px] font-bold tracking-[-0.015em]">
          Your upcoming interviews
        </h2>
        <TimeZoneNote />
      </div>
      <div>
        {(all ? days : days.slice(0, firstDays)).map((day) => (
          <section
            key={day.day}
            className="flex flex-wrap gap-x-6 border-t-[1.5px] border-foreground"
          >
            <div className="flex flex-[1_0_128px] flex-col gap-0.5 pt-4 pb-1">
              <h3 className="text-lg leading-6 font-bold">{day.name}</h3>
              <span className="text-sm text-muted-foreground">{day.date}</span>
            </div>
            <ul className="min-w-0 flex-[999_1_480px]">
              {day.interviews.map((interview) => (
                <Row
                  key={interview.id}
                  interview={interview}
                  zone={zone}
                  overlap={overlaps.get(interview.id)}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>
      {!all && days.length > FIRST_DAYS && (
        <Button
          variant="secondary"
          size="sm"
          className="self-start"
          onClick={() => setAll(true)}
        >
          Show later interviews
        </Button>
      )}
    </section>
  )
}

function Row({
  interview,
  zone,
  overlap,
}: {
  interview: Interview
  zone: string
  overlap?: { with: string[]; later: boolean }
}) {
  const end = new Date(
    interview.startsAt.getTime() + interview.durationMinutes * 60_000,
  )
  const { locationType, locationOrLink: where } = interview
  const place = placeOf(locationType, where)
  const Icon = placeIcons[locationType]
  const profile = {
    to: '/dashboard/applications/$applicationId',
    params: { applicationId: interview.applicationId },
  } as const
  return (
    <li className="flex min-h-[68px] flex-wrap items-center gap-x-5 gap-y-1 border-border py-2 not-first:border-t">
      <div className="flex flex-[0_0_140px] flex-col gap-px whitespace-nowrap">
        <span className="text-[17px] font-semibold">
          {timeIn(interview.startsAt, zone)} – {timeIn(end, zone)}
        </span>
        <span className="text-sm text-muted-foreground">
          {interview.durationMinutes} minutes
        </span>
      </div>
      <div className="flex min-w-0 flex-[1_1_236px] items-center gap-3.5">
        <CandidateAvatar id={interview.candidateId} />
        <div className="flex min-w-0 flex-col gap-px">
          <Link
            {...profile}
            className="text-[17px] font-semibold break-words hover:text-primary"
          >
            {interview.candidate}
          </Link>
          <span className="text-sm wrap-anywhere text-muted-foreground">
            {interview.job}
          </span>
        </div>
      </div>
      <div className="flex-[0_0_230px]">
        {overlap && (
          <>
            <span className="flex items-center gap-1.5 text-sm font-semibold wrap-anywhere text-destructive">
              <WarningIcon className="size-4" />
              Overlaps with {overlap.with.join(', ')}
            </span>
            {overlap.later && interview.canChange && (
              <Link
                {...profile}
                hash="interviews"
                className="inline-flex min-h-11 items-center pl-[22px] text-sm font-semibold text-link underline"
              >
                Change the time
              </Link>
            )}
          </>
        )}
      </div>
      <div className="min-w-0 flex-[0_0_236px] text-[15px]">
        {place &&
          (locationType === 'video' && isLink(where) ? (
            <a
              href={where}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Join video call with ${interview.candidate}`}
              className="flex min-h-11 items-center gap-2 font-semibold text-link hover:text-primary"
            >
              <VideoIcon />
              Video call
            </a>
          ) : (
            <span className="flex min-h-11 items-center gap-2 wrap-anywhere text-muted-foreground">
              <Icon />
              <span className="min-w-0">
                <TextOrLink text={place} />
              </span>
            </span>
          ))}
      </div>
    </li>
  )
}
