import { z } from 'zod'
import { keysOf } from '#/lib/jobs.ts'

// The sections of public pages, shared by the browser and the server.

export const pageSections = {
  team: {
    label: 'Team',
    heading: 'Meet the team',
    entry: 'person',
    entries: 'people',
  },
  perks: {
    label: 'Perks',
    heading: 'Perks and benefits',
    entry: 'perk',
    entries: 'perks',
  },
}
export type SectionType = keyof typeof pageSections

export const MAX_ENTRIES = 12

const text = (max: number) =>
  z.string().trim().max(max, `Use at most ${max} characters.`)

const personSchema = z.object({
  name: text(60).min(1, 'Enter a name.'),
  role: text(80),
  /** The id of a file, see server/section-image.ts. */
  photo: z.uuid().nullable(),
})
export type Person = z.output<typeof personSchema>

const perkSchema = z.object({
  title: text(60).min(1, 'Enter a title.'),
  text: text(200),
})
export type Perk = z.output<typeof perkSchema>

const listOf = <T extends z.ZodType>(entry: T, type: SectionType) =>
  z
    .array(entry)
    .max(
      MAX_ENTRIES,
      `Add at most ${MAX_ENTRIES} ${pageSections[type].entries}.`,
    )

/** What is in a section. */
export const sectionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('team'),
    content: listOf(personSchema, 'team'),
  }),
  z.object({
    type: z.literal('perks'),
    content: listOf(perkSchema, 'perks'),
  }),
])
export type Section = z.output<typeof sectionSchema>
export type PageSection = Section & { enabled: boolean }

export const sectionTypeSchema = z.enum(keysOf(pageSections))

/** Whether public pages show it. */
export const isShown = ({ enabled, content }: PageSection) =>
  enabled && content.length > 0

/** The ids of the photos in a section. */
export const photosOf = (section: Section) =>
  section.type === 'team'
    ? section.content.flatMap(({ photo }) => photo ?? [])
    : []

/** Without a host: it works on the careers hostname too. */
export const photoUrl = (id: string) => `/api/section-image/${id}`

export const MAX_PHOTO_BYTES = 5 * 1024 * 1024
export const wrongPhotoType = 'Use a PNG or JPEG image.'
export const photoTooLarge = 'The image must be 5 MB or smaller.'

/** Why the content of a section is not saved. */
export const sectionChanged = 'Someone else changed this section.'
