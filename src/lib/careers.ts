import { z } from 'zod'
import type { Address } from '#/lib/address.ts'
import { countries } from '#/lib/countries.ts'
import { experienceLevels } from '#/lib/jobs.ts'
import type { JobInput } from '#/lib/jobs.ts'
import { hexOf } from '#/lib/settings.ts'

// What visitors and search engines see of a company and its jobs.

// A filter such as "2024" arrives as a number.
const filter = z.coerce.string().optional().catch(undefined)

/** The filters in the address of a list of jobs. */
export const filterSearch = z.object({ department: filter, location: filter })
export type Filters = z.output<typeof filterSearch>

/** Set after applying, to show the thank-you page. */
export const appliedSearch = z.object({
  applied: z.literal(true).optional().catch(undefined),
})

/** As the company wrote it: `hexOf` reads it. */
const colour = z
  .string()
  .refine((value) => value.startsWith('#') && hexOf(value) !== null)
  .optional()
  .catch(undefined)

/** The options of the widget. public/embed.js passes them on. */
export const embedSearch = filterSearch.extend({
  open: z.literal('new-tab').optional().catch(undefined),
  theme: z.literal('dark').optional().catch(undefined),
  accent: colour,
  'link-color': colour,
  'group-by': z.enum(['department', 'location']).optional().catch(undefined),
  layout: z.literal('compact').optional().catch(undefined),
})
export type EmbedOptions = z.output<typeof embedSearch>

/** The jobs per department or location, in the order of `names`. Those without
 * one, or with one that is not in `names`, come last. All in one group without a
 * name when no job has one. */
export function groupJobs<T extends { department: string; location: string }>(
  jobs: T[],
  names: string[],
  by: EmbedOptions['group-by'],
): { name: string; jobs: T[] }[] {
  if (!by || names.length === 0) return [{ name: '', jobs }]
  const other = 'Other'
  // One that has this name itself is not shown twice.
  const ordered = [...new Set(names)].filter((name) => name !== other)
  return [...ordered, other]
    .map((name) => ({
      name,
      jobs: jobs.filter(
        (job) => (ordered.includes(job[by]) ? job[by] : other) === name,
      ),
    }))
    .filter((group) => group.jobs.length > 0)
}

/** Where a company can link to, in the order of the footer. */
export const socialNetworks = [
  {
    key: 'linkedinUrl',
    name: 'LinkedIn',
    example: 'linkedin.com/company/acme',
  },
  { key: 'xUrl', name: 'X', example: 'x.com/acme' },
  { key: 'instagramUrl', name: 'Instagram', example: 'instagram.com/acme' },
  { key: 'facebookUrl', name: 'Facebook', example: 'facebook.com/acme' },
] as const

/** In the widget: tells embed.js how tall the page is, or which part must be
 * visible. */
export const tellWebsite = (message: { height: number } | { show: number }) =>
  window.parent.postMessage({ type: 'hirepug', ...message }, '*')

/** For `shouldReload`. When someone stays on a page, such as one with a form,
 * loading it again could replace it with an error. */
export const onlyOnEnter = ({ cause }: { cause: string }) => cause !== 'stay'

/** The HTML that a company pastes into its website. */
export function embedSnippet(
  scriptUrl: string,
  options: { org: string } & EmbedOptions,
): string {
  const escape = (value: string) =>
    value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  const attributes = Object.entries(options)
    .filter(([, value]) => value)
    .map(([name, value]) => ` data-${name}="${escape(value)}"`)
  return `<script src="${escape(scriptUrl)}"${attributes.join('')} async></script>`
}

/** The pages of other sites where someone shares a job. */
export function shareLinks(title: string, url: string) {
  const address = encodeURIComponent(url)
  const text = encodeURIComponent(`We're hiring: ${title}`)
  return {
    x: `https://x.com/intent/tweet?text=${text}&url=${address}`,
    linkedin: `https://www.linkedin.com/sharing/share-offsite/?url=${address}`,
  }
}

/** How light a colour is, from 0 to 1 (WCAG). */
function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** Black or white, whichever is easier to read on this colour (WCAG). */
export const textOn = (hex: string) =>
  luminance(hex) > 0.179 ? '#000000' : '#ffffff'

/** The colour of the focus ring: the company's, or that of the text where the
 * company's is hard to see on this background (WCAG). */
export function ringOn(background: string, brandColor: string) {
  const [dark, light] = [luminance(background), luminance(brandColor)].sort(
    (a, b) => a - b,
  ) as [number, number]
  return (light + 0.05) / (dark + 0.05) >= 3 ? brandColor : 'var(--foreground)'
}

/** What the server says when the link to a job could not be emailed. */
export const linkNotSent =
  'We could not send the email. Try again later, or copy the address of this page.'

/** The text of sanitised HTML, cut to a length that fits a search result. */
export function summarize(html: string): string {
  const text = html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > 160 ? `${text.slice(0, 157).trimEnd()}…` : text
}

/** Tags for search engines and link previews. */
export function pageHead(page: {
  title: string
  description: string
  url: string
  siteName: string
  image: string | null
}) {
  return {
    meta: [
      { title: page.title },
      { name: 'description', content: page.description },
      { property: 'og:type', content: 'website' },
      { property: 'og:title', content: page.title },
      { property: 'og:description', content: page.description },
      { property: 'og:url', content: page.url },
      { property: 'og:site_name', content: page.siteName },
      ...(page.image ? [{ property: 'og:image', content: page.image }] : []),
    ],
    links: [{ rel: 'canonical', href: page.url }],
  }
}

const employmentCodes = {
  full_time: 'FULL_TIME',
  part_time: 'PART_TIME',
  contract: 'CONTRACTOR',
  temporary: 'TEMPORARY',
  internship: 'INTERN',
} satisfies Record<JobInput['employmentType'], string>

/** Structured data for job search, see https://schema.org/JobPosting. */
export function jobPosting(
  job: Omit<
    JobInput,
    | 'departmentId'
    | 'locationId'
    | 'closingDate'
    | 'closingTime'
    | 'closingTimeZone'
  > & {
    id: string
    publishedAt: Date
    closesAt: Date | null
    /** The name of the location. */
    location: string
    address?: Address
  },
  organization: {
    name: string
    website: string | null
    logoUrl: string | null
  },
) {
  const { location, address, salaryMin, salaryMax } = job
  const remote = job.workplaceType === 'remote'
  const country = countries[address?.countryCode ?? '']
  return {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: job.title,
    description: job.description,
    identifier: {
      '@type': 'PropertyValue',
      name: organization.name,
      value: job.id,
    },
    datePosted: job.publishedAt.toISOString(),
    ...(job.closesAt && { validThrough: job.closesAt.toISOString() }),
    employmentType: employmentCodes[job.employmentType],
    ...(job.experienceLevel && {
      experienceRequirements: experienceLevels[job.experienceLevel],
    }),
    directApply: true,
    hiringOrganization: {
      '@type': 'Organization',
      name: organization.name,
      ...(organization.website && { sameAs: organization.website }),
      ...(organization.logoUrl && { logo: organization.logoUrl }),
    },
    ...(remote && { jobLocationType: 'TELECOMMUTE' }),
    // For a remote job, the location says where people may work from.
    ...(location &&
      (remote
        ? {
            applicantLocationRequirements: {
              '@type': country ? 'Country' : 'AdministrativeArea',
              name: country ?? location,
            },
          }
        : {
            jobLocation: {
              '@type': 'Place',
              // JSON leaves out what is undefined.
              address: {
                '@type': 'PostalAddress',
                streetAddress: address?.address || undefined,
                postalCode: address?.postalCode || undefined,
                addressLocality: address?.city || location,
                addressRegion: address?.region || undefined,
                addressCountry: address?.countryCode || undefined,
              },
            },
          })),
    ...((salaryMin !== null || salaryMax !== null) && {
      baseSalary: {
        '@type': 'MonetaryAmount',
        currency: job.salaryCurrency,
        value: {
          '@type': 'QuantitativeValue',
          ...(salaryMin !== null && { minValue: salaryMin }),
          ...(salaryMax !== null && { maxValue: salaryMax }),
          unitText: job.salaryPeriod.toUpperCase(),
        },
      },
    }),
  }
}
