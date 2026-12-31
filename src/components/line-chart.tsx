import { useState } from 'react'

/** The top of the scale and its lines: steps of 1, 2 or 5 times ten, at most five. */
export function scale(max: number) {
  let step = 1
  for (let i = 0; Math.floor(max / step) + 1 > 5; i++) {
    step = [2, 5, 10][i % 3]! * 10 ** Math.floor(i / 3)
  }
  const top = (Math.floor(max / step) + 1) * step
  return { top, ticks: Array.from({ length: top / step }, (_, i) => i * step) }
}

/**
 * An area over time. Without a pointer on it, the tooltip shows the highest
 * point. `label` describes the chart to people who cannot see it. The margin
 * above is room for the tooltip of a point at the very top.
 */
export function LineChart({
  label,
  points,
}: {
  label: string
  points: { value: number; label: string; tip: string }[]
}) {
  // How far along the chart, from 0 to 1: the number of points can change under
  // a pointer that rests.
  const [hovered, setHovered] = useState<number | null>(null)
  const values = points.map((point) => point.value)
  const max = Math.max(...values, 0)
  const { top, ticks } = scale(max)
  const last = points.length - 1
  const x = (index: number) => (last ? (index / last) * 100 : 50)
  const y = (value: number) => 100 - (value / top) * 100
  const line = points
    .map((point, index) => `${index ? 'L' : 'M'}${x(index)} ${y(point.value)}`)
    .join(' ')
  const highest = max > 0 ? values.indexOf(max) : null
  const shown = hovered === null ? highest : Math.round(hovered * last)
  const labels = new Set([0, 1, 2, 3, 4].map((k) => Math.round((k * last) / 4)))
  // Fewer on small screens, where they would touch: the ends, and the middle
  // one unless the labels are as long as "10 Oct 2025".
  const onPhone = [0, last]
  if (points.every((point) => point.label.length < 10))
    onPhone.push(Math.round(last / 2))
  const align = (left: number) =>
    left < 10 ? '0' : left > 90 ? '-100%' : '-50%'
  return (
    <div
      role="img"
      aria-label={label}
      className="relative mt-7 mr-2 mb-9 ml-9 h-[250px]"
      onPointerMove={(event) => {
        const box = event.currentTarget.getBoundingClientRect()
        const along = (event.clientX - box.left) / box.width
        setHovered(Math.min(Math.max(along, 0), 1))
      }}
      onPointerLeave={() => setHovered(null)}
    >
      {ticks.map((tick) => (
        <div key={tick} aria-hidden>
          <div
            className={`absolute inset-x-0 border-t ${tick ? 'border-border' : 'border-input'}`}
            style={{ top: `${y(tick)}%` }}
          />
          <span
            className="absolute right-full mr-3 -translate-y-1/2 text-sm text-muted-foreground"
            style={{ top: `${y(tick)}%` }}
          >
            {tick.toLocaleString('en-US')}
          </span>
        </div>
      ))}
      <svg
        aria-hidden
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="absolute inset-0 size-full overflow-visible"
      >
        <path
          d={`${line} L${x(last)} 100 L${x(0)} 100 Z`}
          className="fill-sky"
          fillOpacity={0.4}
        />
        <path
          d={line}
          fill="none"
          className="stroke-primary"
          strokeWidth={2.5}
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {[...labels].map((index) => (
        <span
          key={index}
          aria-hidden
          className={`absolute top-full mt-2.5 text-sm whitespace-nowrap text-muted-foreground ${onPhone.includes(index) ? '' : 'max-sm:hidden'}`}
          style={{ left: `${x(index)}%`, translate: align(x(index)) }}
        >
          {points[index]!.label}
        </span>
      ))}
      {shown !== null && (
        <div aria-hidden>
          {hovered !== null && (
            <div
              className="absolute inset-y-0 border-l border-input"
              style={{ left: `${x(shown)}%` }}
            />
          )}
          <div
            className="absolute -mt-[7px] -ml-[7px] size-2.5 box-content rounded-full border-2 border-white bg-primary"
            style={{ left: `${x(shown)}%`, top: `${y(values[shown]!)}%` }}
          />
          <div
            className="pointer-events-none absolute rounded-lg bg-foreground px-3 py-[5px] text-sm font-semibold whitespace-nowrap text-white"
            style={{
              left: `${x(shown)}%`,
              top: `${y(values[shown]!)}%`,
              // As far along itself as the point is along the chart, so that
              // it does not stick out at the sides.
              translate: `-${x(shown)}% calc(-100% - 12px)`,
            }}
          >
            {points[shown]!.tip}
          </div>
        </div>
      )}
    </div>
  )
}
