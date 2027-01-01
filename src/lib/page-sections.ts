import { z } from 'zod'
import { keysOf } from '#/lib/jobs.ts'
import { readVideo } from '#/lib/video.ts'

// The sections of public pages, shared by the browser and the server.

export const pageSections = {
  team: {
    label: 'Team',
    heading: 'Meet the team',
    entry: 'person',
    one: 'a person',
    entries: 'people',
    max: 12,
  },
  perks: {
    label: 'Perks',
    heading: 'Perks and benefits',
    entry: 'perk',
    one: 'a perk',
    entries: 'perks',
    max: 12,
  },
  gallery: {
    label: 'Gallery',
    heading: 'Photos',
    entry: 'image',
    one: 'an image',
    entries: 'images',
    max: 8,
  },
  video: {
    label: 'Video',
    heading: 'Video',
    entry: 'video',
    one: 'a video',
    entries: 'video',
    max: 1,
  },
}
export type SectionType = keyof typeof pageSections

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

const imageSchema = z.object({
  /** The id of a file. Empty in the form until there is one. */
  photo: z.uuid('Choose an image.'),
  description: text(150).min(1, 'Describe the image.'),
})
export type GalleryImage = z.output<typeof imageSchema>

const listOf = <T extends z.ZodType>(entry: T, type: SectionType) => {
  const { max, entries } = pageSections[type]
  return z.array(entry).max(max, `Add at most ${max} ${entries}.`)
}

/** What is in the sections that are saved as they are typed. */
export const listSchemas = {
  team: listOf(personSchema, 'team'),
  perks: listOf(perkSchema, 'perks'),
  gallery: listOf(imageSchema, 'gallery'),
}

const listSections = [
  z.object({ type: z.literal('team'), content: listSchemas.team }),
  z.object({ type: z.literal('perks'), content: listSchemas.perks }),
  z.object({ type: z.literal('gallery'), content: listSchemas.gallery }),
] as const

/** What the browser may send. Not a video: only the server chooses its preview
 * image, see server/video-poster.ts. */
export const listSectionSchema = z.discriminatedUnion('type', listSections)
export type ListSection = z.output<typeof listSectionSchema>

const videoSchema = z.object({
  /** As `readVideo` writes it. */
  address: z.string().refine((address) => readVideo(address)?.link === address),
  /** The id of the preview image's file. */
  photo: z.uuid(),
})
export type SavedVideo = z.output<typeof videoSchema>

/** What is in a section. */
export const sectionSchema = z.discriminatedUnion('type', [
  ...listSections,
  z.object({
    type: z.literal('video'),
    content: listOf(videoSchema, 'video'),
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
  section.type === 'perks'
    ? []
    : section.content.map(({ photo }) => photo).filter((id) => id !== null)

/** Without a host: it works on the careers hostname too. */
export const photoUrl = (id: string) => `/api/section-image/${id}`

export const MAX_PHOTO_BYTES = 5 * 1024 * 1024
export const wrongPhotoType = 'Use a PNG or JPEG image.'
export const photoTooLarge = 'The image must be 5 MB or smaller.'

/** Why the content of a section is not saved. */
export const sectionChanged = 'Someone else changed this section.'
