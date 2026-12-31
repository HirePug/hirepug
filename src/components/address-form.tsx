import { useId, useState } from 'react'
import {
  Field,
  FormError,
  NativeSelectField,
  SubmitButton,
  useForm,
} from '#/components/form.tsx'
import { Button } from '#/components/ui/button.tsx'
import { addressSchema } from '#/lib/address.ts'
import type { Address } from '#/lib/address.ts'
import { countries } from '#/lib/countries.ts'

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
  // Undefined until someone chooses, so that it follows a change by someone else.
  const [chosen, setChosen] = useState<string>()
  const savedCountry = address?.countryCode ?? ''
  const field = (part: keyof Address) => ({
    name: part,
    defaultValue: address?.[part],
    error: errors[part],
    // Not the home address of whoever fills this in.
    autoComplete: 'off',
  })
  return (
    <form
      {...form}
      data-saving={pending ? '' : undefined}
      aria-label={`Address of ${name}`}
      aria-describedby={noteId}
      onKeyDown={(event) => {
        // In the menu, Escape closes the menu.
        if (
          event.key === 'Escape' &&
          !event.nativeEvent.isComposing &&
          !(event.target instanceof HTMLSelectElement)
        ) {
          onCancel()
        }
      }}
      className="flex min-w-0 flex-[1_1_260px] flex-col gap-4 py-2"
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
      <Field label="Street and number" autoFocus {...field('address')} />
      <div className={rowClass}>
        <Field label="Postal code" {...field('postalCode')} />
        <Field
          label="City"
          hint="If you leave this empty, job sites get the name of the location as the city."
          {...field('city')}
        />
      </div>
      <div
        className={rowClass}
        // The text fields tell by themselves.
        data-unsaved={
          (chosen ?? savedCountry) === savedCountry ? undefined : ''
        }
      >
        <Field label="Region or state" {...field('region')} />
        <NativeSelectField
          label="Country"
          {...field('countryCode')}
          defaultValue={undefined}
          value={chosen ?? savedCountry}
          onChange={(event) => setChosen(event.target.value)}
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
