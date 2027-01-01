import type { Address } from '#/lib/address.ts'
import { experienceLevels, formatSalary } from '#/lib/jobs.ts'
import type { JobInput } from '#/lib/jobs.ts'

// The feed that job boards pull, in the format that most of them read.

/** Without the characters that XML does not allow, not even escaped. */
const allowed = (text: string) =>
  text.replace(
    /[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu,
    '',
  )

const escaped = (text: string) =>
  allowed(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

/** `]]>` would end the CDATA, so it is spread over two of them. */
const cdata = (text: string) =>
  `<![CDATA[${allowed(text).replaceAll(']]>', ']]]]><![CDATA[>')}]]>`

const remoteTypes = {
  onsite: '',
  hybrid: 'Hybrid remote',
  remote: 'Fully remote',
} satisfies Record<JobInput['workplaceType'], string>

type FeedJob = Pick<
  JobInput,
  | 'title'
  | 'description'
  | 'workplaceType'
  | 'employmentType'
  | 'experienceLevel'
  | 'salaryMin'
  | 'salaryMax'
  | 'salaryCurrency'
  | 'salaryPeriod'
> & {
  id: string
  url: string
  publishedAt: Date | null
  /** The name of the location. */
  location: string
  address: Address | null
}

export function jobFeed(
  company: { name: string; url: string; email: string | null },
  jobs: FeedJob[],
): string {
  const element = (name: string, xml: string) =>
    xml ? `<${name}>${xml}</${name}>` : `<${name} />`
  const items = jobs.map((job) => {
    const remote = job.workplaceType === 'remote'
    const { address } = job
    // A board wants every element on every job, also without a value.
    const parts = {
      title: job.title,
      date: job.publishedAt?.toISOString(),
      referencenumber: job.id,
      requisitionid: job.id,
      url: job.url,
      company: company.name,
      // Unlike the others: an empty one says nothing about who a company is.
      ...(company.email && { email: company.email }),
      city: remote ? 'Remote' : address?.city || job.location,
      state: remote ? '' : address?.region,
      country: address?.countryCode,
      postalcode: remote ? '' : address?.postalCode,
      salary: formatSalary(job),
      jobtype: job.employmentType.replace('_', ''),
      remotetype: remoteTypes[job.workplaceType],
      experience: job.experienceLevel && experienceLevels[job.experienceLevel],
    }
    return [
      '<job>',
      ...Object.entries(parts).map(([name, text]) =>
        element(name, escaped(text ?? '')),
      ),
      element('description', job.description && cdata(job.description)),
      '</job>',
    ].join('\n')
  })
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<source>',
    element('publisher', escaped(company.name)),
    element('publisherurl', escaped(company.url)),
    ...items,
    '</source>\n',
  ].join('\n')
}
