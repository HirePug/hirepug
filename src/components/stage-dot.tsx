import type { StageKind } from '#/lib/jobs.ts'
import { stageColor } from '#/lib/pipeline.ts'

/** The dot before a stage's name. */
export function StageDot({
  kind,
  position,
}: {
  kind: StageKind
  /** The place in the job's list, where Applied is 0. */
  position: number
}) {
  return (
    <span
      aria-hidden
      className="size-2.5 shrink-0 rounded-full"
      style={{ background: stageColor(kind, position) }}
    />
  )
}
