import { useId, useState } from 'react'
import { confirmLeaving } from '#/components/candidate-stepper.tsx'
import {
  Field,
  FormError,
  NativeSelectField,
  SubmitButton,
  useForm,
} from '#/components/form.tsx'
import { useFocusWhileSaving } from '#/components/traits-editor.tsx'
import { Button } from '#/components/ui/button.tsx'
import { addressSchema } from '#/lib/address.ts'
import type { Address } from '#/lib/address.ts'
import { countries } from '#/lib/countries.ts'
import { keysOf } from '#/lib/jobs.ts'

/** Two fields next to each other, where there is room. */
const rowClass = 'flex flex-wrap items-start gap-4 *:min-w-0 *:flex-[1_1_200px]'

/** The address of one location in the settings, while it is edited. */
export function AddressForm({
  name,
  address,
  busy,
  onSave,
  onCancel,
}: {
  /** Of the location. */
  name: string
  address?: Address
  busy: boolean
  /** Throws what went wrong. */
  onSave: (address: Address) => Promise<void>
  onCancel: () => void
}) {
  const noteId = useId()
  const { form, errors, formError, pending } = useForm(addressSchema, onSave)
  const focusWhileSaving = useFocusWhileSaving(pending)
  // Only what someone changed here, so that the rest follows a change by someone
  // else.
  const [changed, setChanged] = useState<Partial<Address>>({})
  const savedPart = (part: keyof Address) => address?.[part] ?? ''
  const isUnsaved = keysOf(changed).some(
    (part) => changed[part]?.trim() !== savedPart(part),
  )
  const field = (part: keyof Address) => ({
    name: part,
    value: changed[part] ?? savedPart(part),
    onChange: ({ target: { value } }: { target: { value: string } }) =>
      setChanged((now) => ({ ...now, [part]: value })),
    error: errors[part],
    // Not the home address of whoever fills this in.
    autoComplete: 'off',
  })
  const textField = (part: keyof Address) => ({
    ...field(part),
    readOnly: pending,
  })
  return (
    <form
      {...form}
      {...focusWhileSaving}
      data-saving={pending ? '' : undefined}
      aria-label={`Address of ${name}`}
      aria-describedby={noteId}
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
      className="flex min-w-0 flex-[1_1_260px] flex-col gap-4 py-2 outline-none"
    >
      <div>
        <p className="text-[17px] font-semibold wrap-anywhere">{name}</p>
        <p
          id={noteId}
          className="text-[15px] leading-[1.45] text-muted-foreground"
        >
          Search engines and job sites can see this address when an open, listed
          job here is not remote. For a remote job they see only the country.
        </p>
      </div>
      <Field label="Street and number" autoFocus {...textField('address')} />
      <div className={rowClass}>
        <Field label="Postal code" {...textField('postalCode')} />
        <Field
          label="City"
          hint="If you leave this empty, job sites get the name of the location as the city."
          {...textField('city')}
        />
      </div>
      <div className={rowClass} data-unsaved={isUnsaved ? '' : undefined}>
        <Field label="Region or state" {...textField('region')} />
        <NativeSelectField
          label="Country"
          disabled={pending}
          {...field('countryCode')}
        >
          <option value="">No country</option>
          {Object.entries(countries).map(([code, country]) => (
            <option key={code} value={code}>
              {country}
            </option>
          ))}
        </NativeSelectField>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton pending={pending || busy} size="sm">
          Save address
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
        <FormError>{formError}</FormError>
      </div>
    </form>
  )
}
