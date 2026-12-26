import {
  Field,
  FormError,
  NativeSelectField,
  useForm,
} from '#/components/form.tsx'
import { Button } from '#/components/ui/button.tsx'
import { addressSchema } from '#/lib/address.ts'
import type { Address } from '#/lib/address.ts'
import { countries } from '#/lib/countries.ts'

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
  const { form, errors, formError } = useForm(addressSchema, onSave)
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
      aria-label={`Address of ${name}`}
      onKeyDown={(event) => {
        // In the menu, Escape closes the menu.
        if (
          event.key === 'Escape' &&
          !busy &&
          !event.nativeEvent.isComposing &&
          !(event.target instanceof HTMLSelectElement)
        ) {
          onCancel()
        }
      }}
      className="grid min-w-0 flex-[1_1_260px] grid-cols-1 items-start gap-4 py-2 sm:grid-cols-2"
    >
      <p className="text-[17px] font-semibold wrap-anywhere sm:col-span-2">
        {name}
      </p>
      <div className="sm:col-span-2">
        <Field label="Street and number" autoFocus {...field('address')} />
      </div>
      <Field label="Postal code" {...field('postalCode')} />
      <Field
        label="City"
        hint="If you leave this empty, job sites get the name of the location as the city."
        {...field('city')}
      />
      <Field label="Region or state" {...field('region')} />
      <NativeSelectField label="Country" {...field('countryCode')}>
        <option value="">No country</option>
        {Object.entries(countries).map(([code, country]) => (
          <option key={code} value={code}>
            {country}
          </option>
        ))}
      </NativeSelectField>
      <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
        <Button type="submit" size="sm" disabled={busy}>
          Save address
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="px-3.5"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <FormError>{formError}</FormError>
      </div>
    </form>
  )
}
