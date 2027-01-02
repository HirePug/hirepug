import { useMutation } from '@tanstack/react-query'
import {
  useBlocker,
  useHydrated,
  useRouter,
  useRouterState,
} from '@tanstack/react-router'
import { useEffect, useId, useRef } from 'react'
import type { RefObject } from 'react'
import { NextIcon } from '#/components/icons.tsx'
import { Button } from '#/components/ui/button.tsx'

declare module '@tanstack/history' {
  interface HistoryState {
    /** The ids of the applications to step through, in order. Kept in the
     * browser's history, so a reload and Back find the same list. */
    steps?: string[]
  }
}

type Step = -1 | 1

/** The arrow that had the focus. The next page is a new one, so its arrow has
 * to get the focus back. */
let refocus: { applicationId: string; by: Step } | undefined

/** "2 of 14" with arrows, when the application was opened from a list. */
export function CandidateStepper({ applicationId }: { applicationId: string }) {
  // The server does not know the browser's history.
  const hydrated = useHydrated()
  // Not `location`, which is already the next page while that one loads.
  const steps = useRouterState({
    select: (state) => state.resolvedLocation?.state.steps,
  })
  const at = steps?.indexOf(applicationId) ?? -1
  if (!hydrated || !steps || at < 0) return null
  return <Stepper {...{ applicationId, steps, at }} />
}

function Stepper({
  applicationId,
  steps,
  at,
}: {
  applicationId: string
  steps: string[]
  at: number
}) {
  const router = useRouter()
  const positionId = useId()
  const group = useRef<HTMLDivElement>(null)
  const previous = useRef<HTMLButtonElement>(null)
  const next = useRef<HTMLButtonElement>(null)

  function step(by: Step, keepFocus: boolean) {
    // From where the browser is going, so quick presses add up.
    const { pathname } = router.latestLocation
    const from = steps.findIndex((id) => pathname.endsWith(id))
    const to = from < 0 ? undefined : steps[from + by]
    if (!to) return
    if (wantsToStay()) return
    refocus = keepFocus ? { applicationId: to, by } : undefined
    void router.navigate({
      to: '/dashboard/applications/$applicationId',
      params: { applicationId: to },
      state: { steps },
      // Asked above.
      ignoreBlocker: true,
    })
  }

  useEffect(() => {
    if (refocus?.applicationId !== applicationId) return
    const [same, other] = refocus.by === 1 ? [next, previous] : [previous, next]
    refocus = undefined
    const arrow = same.current?.disabled ? other : same
    arrow.current?.focus({ preventScroll: true })
  }, [applicationId])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const by =
        event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
      if (!by || event.repeat || event.defaultPrevented) return
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
        return
      }
      const { target } = event
      if (!(target instanceof Element) || usesArrowKeys(target)) return
      step(by, group.current?.contains(target) ?? false)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  })

  return (
    <div
      ref={group}
      role="group"
      aria-label="Step through candidates"
      className="flex shrink-0 items-center"
    >
      <Button
        ref={previous}
        variant="ghost"
        size="icon"
        className="text-link"
        aria-label="Previous candidate"
        aria-describedby={positionId}
        title="Previous candidate (← key)"
        disabled={at === 0}
        onClick={() => step(-1, true)}
      >
        <NextIcon className="rotate-180" />
      </Button>
      <span
        id={positionId}
        className="px-1 whitespace-nowrap text-muted-foreground tabular-nums"
      >
        {at + 1} of {steps.length}
      </span>
      <Button
        ref={next}
        variant="ghost"
        size="icon"
        className="text-link"
        aria-label="Next candidate"
        aria-describedby={positionId}
        title="Next candidate (→ key)"
        disabled={at === steps.length - 1}
        onClick={() => step(1, true)}
      >
        <NextIcon />
      </Button>
    </div>
  )
}

/** Whether the arrow keys belong to the focused control or an open layer. */
const usesArrowKeys = (target: Element) =>
  target.closest(
    'input, textarea, select, [contenteditable], [role=combobox], [role=tab]',
  ) !== null ||
  document.querySelector(
    '[role=dialog], [role=alertdialog], [role=menu], [role=listbox]',
  ) !== null

export const confirmLeaving = () =>
  window.confirm('You have unsaved changes. Leave without saving?')

/** Those of the page, also in the drawer of a stage, which is outside `main`. What
 * is typed and saved without a form element has `data-form` around it. */
const pageForms = ':is(main, [data-stage-drawer]) :is(form, [data-form])'

/** Asks when something on the page is not saved. Not about a form that says with
 * `data-saving` that it is being saved, which goes on elsewhere in HirePug. */
export const wantsToStay = () =>
  hasUnsavedText(`${pageForms}:not([data-saving])`) && !confirmLeaving()

/** By which `_app.tsx` finds what `useFormSave` runs. */
export const formSaveKey = ['form-save']

/** Runs the save of a form. Until it ends, a reload and closing the tab ask, on
 * every page of HirePug, and also when the form is closed by now. */
export const useFormSave = () =>
  useMutation({
    mutationKey: formSaveKey,
    // Fails without a connection, instead of waiting for one.
    networkMode: 'always',
    mutationFn: (save: () => Promise<unknown>) => save(),
  }).mutateAsync

/** Asks before a link, Back, a reload or closing the tab drops what is typed and
 * not saved. A reload and closing the tab also stop what is being saved, even if
 * its form is closed by now: `saving` tells. */
export const useUnsavedQuestion = (saving?: RefObject<boolean>) =>
  useBlocker({
    shouldBlockFn: wantsToStay,
    enableBeforeUnload: () => saving?.current || hasUnsavedText(),
  })

type TextField = HTMLInputElement | HTMLTextAreaElement

/** Whether a field differs from what is saved. React keeps the default values up
 * to date after saving. Nothing is saved any more in a form that says so with
 * `data-lost`. */
function isUnsaved(field: TextField) {
  const isLost = field.closest('[data-lost]') !== null
  // A switch has a hidden checkbox in its form.
  return field.matches('[type=radio], [type=checkbox]') &&
    field instanceof HTMLInputElement
    ? field.checked !== (!isLost && field.defaultChecked)
    : field.value.trim() !== (isLost ? '' : field.defaultValue.trim())
}

/** Whether a form on the page, or one that `forms` selects, has files or differs
 * from what is saved. One that has `data-unsaved` itself does not count here: its
 * `SaveBar` knows better than its fields. */
export const hasUnsavedText = (forms = pageForms) =>
  document.querySelector(`${forms} [data-unsaved]`) !== null ||
  [
    ...document.querySelectorAll<TextField>(
      `${forms}:not([data-unsaved]) :is(input, textarea)`,
    ),
  ].some(isUnsaved)

const typedIn = ':is(main, [role=dialog])'

/** All that is typed and not saved, with what it holds now, so that two of these
 * tell what was typed in between. Also in a dialog, and outside a form, about
 * which `useUnsavedQuestion` does not ask. A form that has `data-unsaved` itself
 * knows better than its fields. */
export function unsavedParts() {
  const fields = document.querySelectorAll<TextField>(
    `${typedIn} form:not([data-unsaved]) :is(input, textarea)`,
  )
  const marked = document.querySelectorAll(
    `${typedIn} [data-unsaved]:not([data-unsaved=false])`,
  )
  const held = (part: Element) =>
    JSON.stringify(
      [part, ...part.querySelectorAll('input, textarea, select')].map(
        (field) => [
          'value' in field && field.value,
          'checked' in field && field.checked,
        ],
      ),
    )
  return new Map(
    [...[...fields].filter(isUnsaved), ...marked].map((part) => [
      part,
      held(part),
    ]),
  )
}

/** Whether leaving loses one of them. Not what is being saved, which goes on. */
export const losesParts = (parts: ReturnType<typeof unsavedParts>) =>
  [...parts.keys()].some((part) => !part.closest('[data-saving]'))
