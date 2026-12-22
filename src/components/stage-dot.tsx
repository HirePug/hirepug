import type { stageKinds } from '#/lib/jobs.ts'

/** The dot before a stage's name. The stages in between share a kind, so
 * the first of them is light blue and the others tan. */
export function StageDot({
  kind,
  position,
}: {
  kind: (typeof stageKinds)[number]
  position: number
}) {
  const color = {
    applied: 'bg-primary',
    in_progress: position <= 1 ? 'bg-[#5694D6]' : 'bg-tan',
    offer: 'bg-foreground',
    hired: 'bg-success',
  }[kind]
  return (
    <span aria-hidden className={`size-2.5 shrink-0 rounded-full ${color}`} />
  )
}
