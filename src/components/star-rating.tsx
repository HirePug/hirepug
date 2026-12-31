import { useHydrated } from '@tanstack/react-router'
import { Star } from 'lucide-react'
import { memo, useRef, useState } from 'react'
import { TextareaField } from '#/components/form.tsx'
import { Button } from '#/components/ui/button.tsx'
import type { Rating } from '#/lib/application.ts'

const five = [1, 2, 3, 4, 5]
const count = (stars: number) => `${stars} of 5`

/** The stars of a trait, to read. */
export function Stars({ stars }: { stars: number }) {
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <span aria-hidden className="flex gap-0.5">
        {five.map((value) => (
          <Star
            key={value}
            className={`size-[18px] ${value <= stars ? 'fill-primary text-primary' : 'text-input'}`}
          />
        ))}
      </span>
      {count(stars)}
    </span>
  )
}

/** The name of the field for a note, which can have an error. */
export const noteField = (trait: string) => `note ${trait}`

/** What the form has for its traits, also while it is disabled. */
export const readRatings = (form: HTMLFormElement): Rating[] =>
  traitsIn(form)
    .map(({ trait, radios, note }) => {
      const chosen = radios.find((radio) => radio.checked)
      return {
        trait,
        stars: chosen ? Number(chosen.value) : null,
        note: note?.value.trim() ?? '',
      }
    })
    .filter(({ stars, note }) => stars !== null || note !== '')

/** The fields of each trait. The one for a note is not always there. */
export const traitsIn = (form: HTMLFormElement) =>
  [...form.querySelectorAll<HTMLElement>('[data-trait]')].map((box) => ({
    trait: box.dataset.trait!,
    radios: [...box.querySelectorAll<HTMLInputElement>('[type=radio]')],
    note: box.querySelector('textarea'),
  }))

/** The five to choose from. A star is filled when it or a later one is chosen, so
 * that this works before the page's scripts have run. Only drawn again when they
 * change: React then sets the names again, and Tab in Chrome would stop at a second
 * star. */
const Choices = memo(function Choices({
  trait,
  saved,
}: {
  trait: string
  saved: number | null
}) {
  return (
    <div className="-ml-1.5 flex">
      {five.map((value) => (
        <label
          key={value}
          className="relative flex h-11 w-9 cursor-pointer items-center justify-center rounded-lg text-input hover:bg-tint has-checked:text-primary has-focus-visible:outline-3 has-focus-visible:outline-ring has-disabled:cursor-default [&:has(~label_:checked)]:text-primary"
        >
          <input
            type="radio"
            name={`stars ${trait}`}
            value={value}
            aria-label={value === 1 ? '1 star' : `${value} stars`}
            defaultChecked={saved === value}
            // All of the star, so that a click anywhere on it counts.
            className="peer absolute inset-0 size-full cursor-pointer opacity-0"
          />
          <Star
            aria-hidden
            className="pointer-events-none size-6 peer-checked:fill-current [label:has(~label_:checked)_&]:fill-current"
          />
        </label>
      ))}
    </div>
  )
})

/** Five stars and a note for one trait. The form reads its fields itself, so that
 * it also gets what is chosen before the page's scripts have run. */
export function StarRating({
  trait,
  saved,
  stars,
  isOff,
  error,
  onFocus,
  onClear,
}: {
  trait: string
  /** What the server has. */
  saved?: Rating
  /** What is chosen now. */
  stars: number | null
  /** The scorecard does not have this trait any more. */
  isOff: boolean
  /** What is wrong with the note. */
  error?: string
  onFocus: () => void
  onClear: () => void
}) {
  const hydrated = useHydrated()
  const box = useRef<HTMLFieldSetElement>(null)
  const [hasNote, setHasNote] = useState(false)
  // Once the field is there it stays, also when the note is emptied.
  if (saved?.note && !hasNote) setHasNote(true)
  return (
    <fieldset
      ref={box}
      data-trait={trait}
      className="min-w-0"
      onFocus={onFocus}
    >
      <legend className="font-semibold wrap-anywhere">{trait}</legend>
      {isOff && (
        <p className="text-[15px] text-muted-foreground">
          No longer on the scorecard
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-1">
        <Choices trait={trait} saved={saved?.stars ?? null} />
        {/* As wide without stars, so that nothing moves. */}
        <span aria-hidden className="min-w-[3.25rem]">
          {stars !== null && count(stars)}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`Clear ${trait}`}
          disabled={!hydrated}
          className={`px-3 text-muted-foreground ${stars === null ? 'invisible' : ''}`}
          onClick={() => {
            const radios =
              box.current?.querySelectorAll<HTMLInputElement>('[type=radio]')
            for (const radio of radios ?? []) radio.checked = false
            // This button is gone now.
            radios?.[0]?.focus({ preventScroll: true })
            onClear()
          }}
        >
          Clear
        </Button>
      </div>
      {!hasNote && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`Add note about ${trait}`}
          disabled={!hydrated}
          className="-ml-3 px-3 text-link"
          onClick={() => setHasNote(true)}
        >
          Add note
        </Button>
      )}
      {hasNote && (
        <div className="pt-1">
          <TextareaField
            label={
              <span className="min-w-0 wrap-anywhere">Note about {trait}</span>
            }
            name={noteField(trait)}
            defaultValue={saved?.note}
            error={error}
            // After "Add note".
            autoFocus={!saved?.note}
            className="min-h-12 transition disabled:delay-300"
          />
        </div>
      )}
    </fieldset>
  )
}
