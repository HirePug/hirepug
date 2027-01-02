import { Link, useHydrated } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { CandidateAvatar } from '#/components/candidate-avatar.tsx'
import { VideoIcon, placeIcons } from '#/components/icons.tsx'
import { TextOrLink } from '#/components/page.tsx'
import { viewerTimeZone } from '#/components/time.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { isLink, placeOf } from '#/lib/interviews.ts'
import type { LocationType, RsvpAnswer } from '#/lib/interviews.ts'
import { timeIn } from '#/lib/schedule.ts'

/** The current time, updated every 30 seconds. */
export function useNow() {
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
export function useZone() {
  const hydrated = useHydrated()
  return {
    hydrated,
    zone: hydrated ? viewerTimeZone() : 'UTC',
    className: `[overflow-anchor:none] ${hydrated ? '' : 'invisible'}`,
  }
}

/** The interviews of one day, with its name and date beside them. */
export function InterviewDay({
  name,
  date,
  children,
}: {
  name: string
  date: string
  children: ReactNode
}) {
  return (
    <section className="flex flex-wrap gap-x-6 border-t-[1.5px] border-foreground">
      <div className="flex flex-[1_0_128px] flex-col gap-0.5 pt-4 pb-1">
        <h3 className="text-lg leading-6 font-bold">{name}</h3>
        <span className="text-sm text-muted-foreground">{date}</span>
      </div>
      <ul className="min-w-0 flex-[999_1_480px]">{children}</ul>
    </section>
  )
}

/** One interview: when, who and for which job, with `children` beside that. */
export function InterviewRow({
  interview,
  zone,
  withPlace,
  children,
}: {
  interview: {
    id: string
    applicationId: string
    candidateId: string
    candidate: string
    job: string
    startsAt: Date
    durationMinutes: number
    locationType: LocationType
    locationOrLink: string
  }
  zone: string
  /** Where it is, with the link of a video call. */
  withPlace?: boolean
  children: ReactNode
}) {
  const end = new Date(
    interview.startsAt.getTime() + interview.durationMinutes * 60_000,
  )
  const { locationType, locationOrLink: where } = interview
  const place = placeOf(locationType, where)
  const Icon = placeIcons[locationType]
  return (
    <li
      id={interview.id}
      className="flex min-h-[68px] flex-wrap items-center gap-x-5 gap-y-1 border-border py-2 not-first:border-t"
    >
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
            to="/dashboard/applications/$applicationId"
            params={{ applicationId: interview.applicationId }}
            className="text-[17px] font-semibold break-words hover:text-primary"
          >
            {interview.candidate}
          </Link>
          <span className="text-sm wrap-anywhere text-muted-foreground">
            {interview.job}
          </span>
        </div>
      </div>
      {children}
      {withPlace && (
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
                <TextOrLink text={place} />
              </span>
            ))}
        </div>
      )}
    </li>
  )
}

/** Whether the candidate comes. */
export function RsvpBadges({
  interview,
  isOpen,
}: {
  interview: {
    includeCandidate: boolean
    candidateRsvp: 'pending' | RsvpAnswer
    candidateInvited: boolean
  }
  /** Says so when there is no answer yet. */
  isOpen: boolean
}) {
  return (
    <>
      {!interview.includeCandidate && (
        <Badge variant="outline">Team only</Badge>
      )}
      {interview.candidateRsvp !== 'pending' ? (
        <Badge variant="outline">
          {interview.candidateRsvp === 'accepted' ? 'Accepted' : 'Declined'}
        </Badge>
      ) : (
        isOpen &&
        interview.candidateInvited && (
          <Badge variant="outline">No answer yet</Badge>
        )
      )}
    </>
  )
}
