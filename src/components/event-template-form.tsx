import { useEffect, useId, useRef, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { confirmLeaving } from '#/components/candidate-stepper.tsx'
import {
  Field,
  FormError,
  NativeSelectField,
  SubmitButton,
  TextareaField,
  errorMessage,
  useForm,
} from '#/components/form.tsx'
import { useFocusWhileSaving } from '#/components/traits-editor.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  eventTemplateChanged,
  eventTemplateSchema,
  locationTypes,
} from '#/lib/interviews.ts'
import type { EventTemplateDetails, LocationType } from '#/lib/interviews.ts'
import { keysOf } from '#/lib/jobs.ts'

const placeLabels: Record<LocationType, string> = {
  video: 'Meeting link (optional)',
  phone: 'Phone number (optional)',
  address: 'Address (optional)',
}

/** How and where people meet, and what they read about it: for an interview, and
 * for what it starts with. */
export function PlaceFields({
  type,
  onTypeChange,
  includeCandidate,
  disabled,
  typeError,
  place,
  instructions,
}: {
  type: LocationType
  onTypeChange: (type: LocationType) => void
  includeCandidate: boolean
  disabled?: boolean
  typeError?: string
  /** The field for the link, number or address. */
  place: ComponentProps<'input'> & { name: string; error?: string }
  instructions: ComponentProps<'textarea'> & { name: string; error?: string }
}) {
  return (
    <>
      <NativeSelectField
        label="Type"
        name="locationType"
        disabled={disabled}
        value={type}
        error={typeError}
        onChange={({ target }) => {
          const chosen = keysOf(locationTypes).find(
            (key) => key === target.value,
          )
          if (chosen) onTypeChange(chosen)
        }}
      >
        {Object.entries(locationTypes).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </NativeSelectField>
      <Field label={placeLabels[type]} autoComplete="off" {...place} />
      <TextareaField
        label="Instructions (optional)"
        hint={
          includeCandidate
            ? 'The candidate and the interviewers read this.'
            : 'The interviewers read this.'
        }
        {...instructions}
      />
    </>
  )
}

/** Without it, the candidate never hears of the interview. */
export function InviteCandidateBox({
  checked,
  disabled,
  hint,
  onChange,
}: {
  checked: boolean
  disabled?: boolean
  hint?: ReactNode
  onChange: (checked: boolean) => void
}) {
  const hintId = useId()
  return (
    <div className="grid gap-1">
      <label className="flex min-h-11 items-center gap-2.5">
        <input
          type="checkbox"
          name="includeCandidate"
          checked={checked}
          disabled={disabled}
          aria-describedby={hint ? hintId : undefined}
          onChange={(event) => onChange(event.target.checked)}
          className="size-4 shrink-0 accent-primary"
        />
        Invite the candidate
      </label>
      {hint && (
        <p
          id={hintId}
          className="text-[15px] leading-[1.45] text-muted-foreground"
        >
          {hint}
        </p>
      )}
    </div>
  )
}

/** For the details of an event template on one line. */
export const detailsLine = (details: EventTemplateDetails) =>
  `${details.durationMinutes} minutes, ${locationTypes[details.locationType].toLowerCase()}${details.includeCandidate ? '' : ', team only'}`

type Fields = Omit<EventTemplateDetails, 'durationMinutes'> & {
  durationMinutes: string
}

/** The details of one event template in the settings, while they are edited. */
export function EventTemplateForm({
  name,
  details,
  busy,
  onSave,
  onCancel,
}: {
  name: string
  /** What the server has now. */
  details: EventTemplateDetails
  busy: boolean
  /** Throws what went wrong. `original` is what the change was made to. */
  onSave: (
    details: EventTemplateDetails,
    original: EventTemplateDetails,
  ) => Promise<void>
  onCancel: () => void
}) {
  // Only what someone changed here, so that the rest follows a change by someone
  // else.
  const [changed, setChanged] = useState<Partial<Fields>>({})
  const saved: Fields = {
    ...details,
    durationMinutes: String(details.durationMinutes),
  }
  const fields = { ...saved, ...changed }
  const isUnsaved = keysOf(saved).some((key) => fields[key] !== saved[key])
  const change = (next: Partial<Fields>) =>
    setChanged((now) => ({ ...now, ...next }))
  const [original, setOriginal] = useState(details)
  const latest = useRef(details)
  useEffect(() => {
    latest.current = details
  }, [details])
  const { form, errors, formError, pending } = useForm(
    eventTemplateSchema,
    async (input) => {
      try {
        await onSave(
          { ...input, includeCandidate: fields.includeCandidate },
          original,
        )
      } catch (failed) {
        if (errorMessage(failed) !== eventTemplateChanged) throw failed
        setOriginal(latest.current)
        throw new Error(
          `${eventTemplateChanged} If you save again, yours replaces theirs.`,
        )
      }
    },
  )
  const focusWhileSaving = useFocusWhileSaving(pending)
  const textField = (key: 'durationMinutes' | 'location' | 'instructions') => ({
    name: key,
    value: fields[key],
    onChange: ({ target }: { target: { value: string } }) =>
      change({ [key]: target.value }),
    error: errors[key],
    readOnly: pending,
  })
  return (
    <form
      {...form}
      {...focusWhileSaving}
      data-saving={pending ? '' : undefined}
      aria-label={`Details of ${name}`}
      onKeyDown={(event) => {
        // In the menu, Escape closes the menu.
        if (
          event.key === 'Escape' &&
          !event.nativeEvent.isComposing &&
          !(event.target instanceof HTMLSelectElement) &&
          // What is being saved goes on.
          (pending || !isUnsaved || confirmLeaving())
        ) {
          onCancel()
        }
      }}
      className="flex max-w-lg min-w-0 flex-[1_1_260px] flex-col gap-4 py-2 outline-none"
    >
      <p className="text-[17px] font-semibold wrap-anywhere">{name}</p>
      <Field
        label="Length in minutes"
        type="number"
        min={5}
        max={1440}
        step={5}
        autoFocus
        {...textField('durationMinutes')}
      />
      <PlaceFields
        type={fields.locationType}
        onTypeChange={(locationType) => change({ locationType })}
        includeCandidate={fields.includeCandidate}
        disabled={pending}
        typeError={errors.locationType}
        place={textField('location')}
        instructions={textField('instructions')}
      />
      <div data-unsaved={isUnsaved ? '' : undefined}>
        <InviteCandidateBox
          checked={fields.includeCandidate}
          disabled={pending}
          onChange={(includeCandidate) => change({ includeCandidate })}
        />
      </div>
      <FormError>{formError}</FormError>
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton pending={pending || busy} size="sm">
          Save details
        </SubmitButton>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="px-3.5"
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
    </form>
  )
}
