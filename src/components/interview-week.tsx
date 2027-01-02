import { useQuery } from '@tanstack/react-query'
import { useLayoutEffect, useRef, useState } from 'react'
import { NextIcon } from '#/components/icons.tsx'
import { formatDate } from '#/components/time.tsx'
import { Button } from '#/components/ui/button.tsx'
import { weekQuery } from '#/lib/functions/applications.ts'
import { addDays, layOutWeek, mondayOf, toZonedTime } from '#/lib/interviews.ts'
import { dayIn, timeIn } from '#/lib/schedule.ts'

/** What the form of an interview has, as far as the week shows it. The date and
 * the time are empty until someone chose them. */
export type ChosenTime = {
  date: string
  time: string
  timeZone: string
  durationMinutes: number
  interviewerIds: string[]
}

/** The half hours of a day, such as "08:30". */
const slots = Array.from(
  { length: 48 },
  (_, index) =>
    `${String(Math.floor(index / 2)).padStart(2, '0')}:${index % 2 ? '30' : '00'}`,
)

/** Where a minute of the day is, in a column of 24 hours. */
const percent = (minutes: number) => `${(minutes / 1440) * 100}%`

const weekday = (day: string) =>
  new Date(day).toLocaleDateString('en-GB', {
    weekday: 'long',
    timeZone: 'UTC',
  })
const dayText = (day: string) => formatDate(new Date(day), 'UTC')

/** The week around the chosen time, with what the chosen interviewers have in it
 * already. A press on a half hour chooses it. Only for a pointer: with the
 * keyboard, people use the fields. */
export function InterviewWeek({
  applicationId,
  interviewId,
  chosen,
  onChoose,
}: {
  applicationId: string
  /** The interview that is being changed. */
  interviewId?: string
  chosen: ChosenTime
  onChoose: (date: string, time: string) => void
}) {
  const { date, time, timeZone, interviewerIds } = chosen
  // Until another date is chosen.
  const [turned, setTurned] = useState<{ from: string; monday: string }>()
  // Or a date that is chosen again would show the week that was turned to.
  if (turned && turned.from !== date) setTurned(undefined)
  const monday =
    turned?.from === date
      ? turned.monday
      : mondayOf(date || dayIn(new Date(), timeZone))
  const sunday = addDays(monday, 6)
  const turn = (weeks: number) =>
    setTurned({ from: date, monday: addDays(monday, weeks * 7) })
  const { data, isError, refetch } = useQuery(
    weekQuery({ applicationId, interviewId, monday, timeZone }),
  )
  const interviews = (data ?? [])
    .filter(({ interviewers }) =>
      interviewers.some(({ id }) => interviewerIds.includes(id)),
    )
    .map((interview) => ({
      ...interview,
      ...toZonedTime(interview.startsAt, timeZone),
      text: [
        ...('about' in interview
          ? [interview.about.candidate, interview.about.job]
          : ['Busy']),
        interview.interviewers.map(({ name }) => name).join(', '),
      ],
    }))
  const days = layOutWeek(monday, interviews)
  const marks = layOutWeek(monday, date && time ? [chosen] : [])

  const box = useRef<HTMLDivElement>(null)
  const isOpened = useRef(false)
  // The last half hour that was pressed, which is in sight.
  const pressed = useRef<string>(undefined)
  useLayoutEffect(() => {
    const isPressed = pressed.current === `${date} ${time}`
    pressed.current = undefined
    // Nothing moves under the pointer, or the next press is for another time.
    if (isPressed) return
    const { current } = box
    const columns = current?.querySelectorAll<HTMLElement>('[data-day]')
    const column = columns?.[0]
    if (!current || !columns || !column) return
    const index = marks.findIndex(({ blocks }) => blocks.length > 0)
    const mark = marks[index]?.blocks[0]
    const place = (minutes: number) => (minutes / 1440) * column.offsetHeight
    const isOpening = !isOpened.current
    isOpened.current = true
    if (isOpening) current.scrollTop = place(Math.min(mark?.top ?? 480, 480))
    const markColumn = columns[index]
    if (!mark || !markColumn) return
    // The hours and the names of the days stay in front.
    const [left, head] = [column.offsetLeft, column.offsetTop]
    const room = {
      width: current.clientWidth - left,
      height: current.clientHeight - head,
    }
    const [x, y] = [markColumn.offsetLeft - left, place(mark.top)]
    if (
      !isOpening &&
      (y < current.scrollTop ||
        place(mark.bottom) > current.scrollTop + room.height)
    )
      current.scrollTop = y - place(30)
    if (
      x < current.scrollLeft ||
      x + markColumn.offsetWidth > current.scrollLeft + room.width
    )
      current.scrollLeft = x
  }, [monday, date, time])

  const status =
    interviewerIds.length === 0
      ? 'Choose an interviewer to see their interviews.'
      : isError
        ? 'The interviews could not be loaded.'
        : !data
          ? 'Loading interviews'
          : interviews.length === 0
            ? 'No other interviews this week.'
            : undefined
  return (
    <div className="grid grid-cols-1 content-start gap-2 self-start lg:sticky lg:top-0">
      <div className="flex items-center justify-between gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Previous week"
          onClick={() => turn(-1)}
        >
          <NextIcon className="rotate-180" />
        </Button>
        {/* Two lines are no taller than the buttons. */}
        <div className="text-center leading-tight">
          <p aria-live="polite" className="font-semibold">
            {/* The year once, unless there are two. */}
            {dayText(monday).replace(` ${sunday.slice(0, 4)}`, '')} –{' '}
            {dayText(sunday)}
          </p>
          <p className="text-sm leading-tight wrap-anywhere text-muted-foreground">
            Times in {timeZone.replaceAll('_', ' ')}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Next week"
          onClick={() => turn(1)}
        >
          <NextIcon />
        </Button>
      </div>
      <div
        ref={box}
        role="region"
        aria-label="Week"
        // To scroll with the keys.
        tabIndex={0}
        // Isolated, or the names of the days would cover the bar at the bottom.
        className="relative isolate h-80 overflow-auto overscroll-contain rounded-2xl border lg:h-[max(16rem,calc(90svh-18.5rem))]"
      >
        {interviews.length > 0 && (
          <ul className="sr-only">
            {interviews.map(({ startsAt, durationMinutes, ...row }, index) => (
              <li key={index}>
                {weekday(row.date)} {dayText(row.date)}, {row.time} to{' '}
                {timeIn(
                  new Date(startsAt.getTime() + durationMinutes * 60_000),
                  timeZone,
                )}
                : {row.text.join(', ')}
              </li>
            ))}
          </ul>
        )}
        <div
          aria-hidden
          // More room for the names where the week scrolls sideways anyway.
          className="grid [--lane:6rem] lg:[--lane:4.25rem]"
          style={{
            gridTemplateColumns: `3rem ${days
              .map(({ blocks }) => {
                const lanes = Math.max(1, ...blocks.map((block) => block.lanes))
                return `minmax(calc(${lanes} * var(--lane)), 1fr)`
              })
              .join(' ')}`,
          }}
        >
          <div className="sticky top-0 left-0 z-30 border-b bg-background" />
          {days.map(({ day }) => (
            <div
              key={day}
              className="sticky top-0 z-20 border-b border-l bg-background py-1 text-center text-sm leading-tight"
            >
              <span className="block font-semibold">
                {weekday(day).slice(0, 3)}
              </span>
              {dayText(day).slice(0, -5)}
            </div>
          ))}
          <div className="sticky left-0 z-20 grid grid-rows-[repeat(24,5.5rem)] bg-background pr-1.5 text-right text-xs text-muted-foreground">
            {slots
              .filter((_, index) => index % 2 === 0)
              .map((slot) => (
                <span key={slot} className="pt-0.5">
                  {slot}
                </span>
              ))}
          </div>
          {days.map(({ day, blocks }, index) => (
            <div
              key={day}
              data-day={day}
              className="relative grid cursor-pointer grid-rows-[repeat(48,2.75rem)] border-l"
              // Also on an interview: a busy time can be chosen.
              onClick={({ currentTarget, clientY }) => {
                const { top, height } = currentTarget.getBoundingClientRect()
                const slot = slots[Math.floor(((clientY - top) / height) * 48)]
                if (!slot) return
                pressed.current = `${day} ${slot}`
                onChoose(day, slot)
              }}
            >
              {slots.map((slot) => (
                <div
                  key={slot}
                  data-slot={slot}
                  className="border-border/60 not-first:border-t odd:border-border hover:bg-tint"
                />
              ))}
              {blocks.map(({ item, top, bottom, lane, lanes }, place) => (
                <div
                  key={place}
                  title={`${item.time} ${item.text.join(', ')}`}
                  className={`absolute overflow-hidden rounded-md border border-background px-1 text-xs leading-[1.15] wrap-anywhere ${
                    'about' in item ? 'bg-sky' : 'bg-ended'
                  }`}
                  style={{
                    top: percent(top),
                    height: percent(bottom - top),
                    left: `${(lane / lanes) * 100}%`,
                    width: `${100 / lanes}%`,
                  }}
                >
                  {item.text.map((line, nth) => (
                    // Half an hour has room for three lines.
                    <p
                      key={nth}
                      className={`first:font-semibold ${bottom - top < 30 ? 'truncate not-first:hidden' : bottom - top < 60 ? 'truncate' : 'line-clamp-2'}`}
                    >
                      {line}
                    </p>
                  ))}
                </div>
              ))}
              {marks[index]?.blocks.map(({ top, bottom }) => (
                <div
                  key={top}
                  data-chosen
                  className="pointer-events-none absolute inset-x-0 z-10 rounded-md border-2 border-primary bg-primary/15"
                  style={{
                    top: percent(top),
                    height: percent(bottom - top),
                  }}
                />
              ))}
            </div>
          ))}
        </div>
      </div>
      {/* As tall as its button, so that nothing moves below it. */}
      <div className="flex min-h-11 items-center justify-between gap-2 text-[15px] leading-[1.35] text-muted-foreground">
        <p role="status">{status}</p>
        {isError && interviewerIds.length > 0 && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              // This button goes away.
              box.current?.focus({ preventScroll: true })
              void refetch()
            }}
          >
            Try again
          </Button>
        )}
      </div>
    </div>
  )
}
