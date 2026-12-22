import { useEffect, useState } from 'react'
import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute, useHydrated } from '@tanstack/react-router'
import { PlaceIcon, VideoIcon, WarningIcon } from '#/components/icons.tsx'
import { Initials } from '#/components/initials.tsx'
import { PageTitle } from '#/components/page.tsx'
import { TimeZoneNote, viewerTimeZone } from '#/components/time.tsx'
import { Button } from '#/components/ui/button.tsx'
import { upcomingInterviewsQuery } from '#/lib/functions/applications.ts'
import type { listUpcomingInterviews } from '#/lib/functions/applications.ts'
import { jobsOverviewQuery } from '#/lib/functions/home.ts'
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
    ]),
  head: () => ({ meta: [{ title: 'Home · HirePug' }] }),
  component: Home,
})

type Interview = Awaited<ReturnType<typeof listUpcomingInterviews>>[number]

/** How many days show before "Show later interviews". */
const FIRST_DAYS = 4

const isLink = (text: string) => /^https?:\/\/\S+$/i.test(text)

/** The current time, updated every 30 seconds. */
function useNow() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(timer)
  }, [])
  return now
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
      {next ? (
        hydrated && <NextUp interview={next} now={now} soon={soon} />
      ) : (
        <section className="flex flex-wrap items-center gap-x-7 gap-y-5 rounded-2xl bg-cream p-8">
          <img src="/pug.svg" alt="" className="h-[100px] w-[140px] shrink-0" />
          <div className="flex flex-[1_1_320px] flex-col items-start gap-2">
            <h2 className="text-2xl leading-tight font-bold tracking-[-0.015em]">
              No interviews coming up
            </h2>
            <p className="max-w-[56ch] leading-normal">
              When you set up an interview with a candidate, you'll see the time
              and the call link here.
            </p>
            <Button
              asChild
              variant="ghost"
              className="mt-2 bg-background hover:bg-tint"
            >
              <Link to="/dashboard/candidates">
                Choose someone to interview
              </Link>
            </Button>
          </div>
        </section>
      )}
      {overview.waiting > 0 && (
        <section
          aria-label="Applicants to review"
          className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-2xl bg-tint px-6 py-4"
        >
          <div className="flex flex-col gap-0.5">
            <h2 className="text-xl leading-tight font-bold tracking-[-0.01em]">
              {overview.waiting === 1
                ? '1 person is waiting for a first look'
                : `${overview.waiting} people are waiting for a first look`}
            </h2>
            <span className="text-muted-foreground">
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
      {next && hydrated && <Upcoming interviews={interviews} now={now} />}
    </>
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
  const zone = viewerTimeZone()
  const { phrase } = describeDay(
    dayIn(interview.startsAt, zone),
    dayIn(now, zone),
  )
  const where = interview.locationOrLink
  const link = isLink(where)
  return (
    <section
      aria-label="Next interview"
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 rounded-2xl bg-cream px-6 py-5"
    >
      <div className="flex items-center gap-[18px]">
        <Initials
          name={interview.candidate}
          className="size-[60px] bg-peach text-[19px] text-foreground"
        />
        <div className="flex flex-col gap-1">
          <h2 className="text-2xl leading-tight font-bold tracking-[-0.015em]">
            {soon ||
              `Next up is ${interview.candidate}, ${phrase} at ${timeIn(interview.startsAt, zone)}`}
          </h2>
          <span>
            {interview.job} interview, {interview.durationMinutes} minutes
            {where && (link ? ' on a video call' : ` at ${where}`)}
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
  const zone = viewerTimeZone()
  const days = groupByDay(interviews, zone, now)
  const overlaps = findOverlaps(interviews)
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 pt-2">
        <h2 className="text-[22px] font-bold tracking-[-0.015em]">
          Your upcoming interviews
        </h2>
        <TimeZoneNote />
      </div>
      <div>
        {(all ? days : days.slice(0, FIRST_DAYS)).map((day) => (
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
  const where = interview.locationOrLink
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
        <Initials name={interview.candidate} />
        <div className="flex min-w-0 flex-col gap-px">
          <Link
            {...profile}
            className="text-[17px] font-semibold break-words hover:text-primary"
          >
            {interview.candidate}
          </Link>
          <span className="text-sm text-muted-foreground">{interview.job}</span>
        </div>
      </div>
      <div className="flex-[0_0_230px]">
        {overlap && (
          <>
            <span className="flex items-center gap-1.5 text-sm font-semibold text-destructive sm:whitespace-nowrap">
              <WarningIcon className="size-4" />
              Overlaps with {overlap.with.join(', ')}
            </span>
            {overlap.later && (
              <Link
                {...profile}
                hash="interviews"
                className="inline-flex min-h-8 items-center pl-[22px] text-sm font-semibold text-link underline"
              >
                Change the time
              </Link>
            )}
          </>
        )}
      </div>
      <div className="min-w-0 flex-[0_0_236px] text-[15px]">
        {where &&
          (isLink(where) ? (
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
            <span className="flex min-h-11 items-center gap-2 break-words text-muted-foreground">
              <PlaceIcon />
              {where}
            </span>
          ))}
      </div>
    </li>
  )
}
