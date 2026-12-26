import { z } from 'zod'
import { countries } from '#/lib/countries.ts'

const part = (max: number) =>
  z.string().trim().max(max, `Use at most ${max} characters.`)

/** The address of a location. Every part can be empty. */
export const addressSchema = z.object({
  /** Street and number. */
  address: part(120),
  postalCode: part(20),
  city: part(80),
  region: part(80),
  countryCode: z
    .string()
    .refine(
      (code) => code === '' || Object.hasOwn(countries, code),
      'Choose a country from the list.',
    ),
})
export type Address = z.output<typeof addressSchema>

export const noAddress: Address = {
  address: '',
  postalCode: '',
  city: '',
  region: '',
  countryCode: '',
}

/** An address on one line, or nothing when it is empty. */
export const formatAddress = (parts: Address) =>
  [
    parts.address,
    [parts.postalCode, parts.city].filter(Boolean).join(' '),
    parts.region,
    countries[parts.countryCode],
  ]
    .filter(Boolean)
    .join(', ')
