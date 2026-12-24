import { z } from 'zod'

// Choices and form rules for jobs, shared by the browser and the server.

export const workplaceTypes = {
  onsite: 'On-site',
  hybrid: 'Hybrid',
  remote: 'Remote',
}
export const employmentTypes = {
  full_time: 'Full-time',
  part_time: 'Part-time',
  contract: 'Contract',
  temporary: 'Temporary',
  internship: 'Internship',
}
export const salaryPeriods = {
  year: 'per year',
  month: 'per month',
  week: 'per week',
  day: 'per day',
  hour: 'per hour',
}
export const jobStatuses = {
  open: 'Open',
  draft: 'Draft',
  closed: 'Closed',
  archived: 'Archived',
}
export const jobVisibilities = {
  public: 'Public',
  unlisted: 'Unlisted',
}
export const fieldSettings = {
  required: 'Required',
  optional: 'Optional',
  hidden: 'Hidden',
}
export const questionTypes = {
  short_text: 'Short text',
  long_text: 'Long text',
  single_select: 'Pick one',
  yes_no: 'Yes or no',
  url: 'Link',
}

export const stageKinds = ['applied', 'in_progress', 'offer', 'hired'] as const

/** The keys of one of the lists above, in the form Zod and Drizzle expect. */
export const keysOf = <T extends string>(choices: Record<T, unknown>) =>
  Object.keys(choices) as [T, ...T[]]

export type JobStatus = keyof typeof jobStatuses
export type JobVisibility = keyof typeof jobVisibilities

/** Which statuses each action can start from, in the order of the buttons. */
export const jobActions = {
  archive: {
    from: ['draft', 'open', 'closed'],
    label: 'Archive',
    done: 'Job archived',
  },
  close: { from: ['open'], label: 'Close', done: 'Job closed' },
  reopen: {
    from: ['closed', 'archived'],
    label: 'Reopen',
    done: 'Job reopened',
  },
  publish: { from: ['draft'], label: 'Publish', done: 'Job published' },
} satisfies Record<string, { from: JobStatus[]; label: string; done: string }>

export type JobAction = keyof typeof jobActions

const shortText = z.string().trim().max(120, 'Use at most 120 characters.')

const amount = z.preprocess(
  (value) => (value === '' ? null : value),
  z.union(
    [z.null(), z.coerce.number().int().min(0).max(1_000_000_000)],
    'Enter a whole number.',
  ),
)

const currencies = new Set(Intl.supportedValuesOf('currency'))

export const jobSchema = z
  .object({
    title: shortText.min(1, 'Enter a job title.'),
    department: shortText,
    location: shortText,
    workplaceType: z.enum(keysOf(workplaceTypes)),
    employmentType: z.enum(keysOf(employmentTypes)),
    description: z.string().max(100_000, 'This description is too long.'),
    salaryMin: amount,
    salaryMax: amount,
    salaryCurrency: z
      .string()
      .trim()
      .toUpperCase()
      .refine(
        (code) => currencies.has(code),
        'Enter a currency code, such as USD.',
      ),
    salaryPeriod: z.enum(keysOf(salaryPeriods)),
    visibility: z.enum(keysOf(jobVisibilities)),
  })
  .refine(
    ({ salaryMin, salaryMax }) =>
      salaryMin === null || salaryMax === null || salaryMin <= salaryMax,
    {
      path: ['salaryMax'],
      error: 'The maximum must not be lower than the minimum.',
    },
  )

export type JobInput = z.output<typeof jobSchema>

export const formFields = {
  resumeField: 'Resume',
  phoneField: 'Phone',
  linkedinField: 'LinkedIn URL',
  coverLetterField: 'Cover letter',
}

const fieldSetting = z.enum(keysOf(fieldSettings))
export const formSettingsSchema = z
  .object({
    resumeField: fieldSetting,
    phoneField: fieldSetting,
    linkedinField: fieldSetting,
    coverLetterField: fieldSetting,
  })
  .partial()

export const stageNameSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Enter a name.')
    .max(60, 'Use at most 60 characters.'),
})

export const questionSchema = z
  .object({
    label: z
      .string()
      .trim()
      .min(1, 'Enter a question.')
      .max(300, 'Use at most 300 characters.'),
    type: z.enum(keysOf(questionTypes)),
    // The form sends one option per line.
    options: z.preprocess(
      (value) => (typeof value === 'string' ? value.split('\n') : value),
      z
        .array(z.string().trim().max(200, 'Use at most 200 characters each.'))
        .max(100, 'Use at most 100 options.')
        .transform((options) => [...new Set(options.filter(Boolean))]),
    ),
    // The form sends "on", or nothing at all.
    required: z.preprocess(
      (value) => value === 'on' || value === true,
      z.boolean(),
    ),
  })
  .refine(
    ({ type, options }) => type !== 'single_select' || options.length >= 2,
    { path: ['options'], error: 'Enter at least two options.' },
  )
  .transform((question) => ({
    ...question,
    options: question.type === 'single_select' ? question.options : [],
  }))

export type QuestionInput = z.output<typeof questionSchema>

export function formatSalary(
  job: Pick<
    JobInput,
    'salaryMin' | 'salaryMax' | 'salaryCurrency' | 'salaryPeriod'
  >,
): string | null {
  const { salaryMin: min, salaryMax: max } = job
  const money = (value: number) =>
    new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: job.salaryCurrency,
      maximumFractionDigits: 0,
    }).format(value)
  const range =
    min !== null && max !== null
      ? min === max
        ? money(min)
        : `${money(min)} – ${money(max)}`
      : min !== null
        ? `From ${money(min)}`
        : max !== null
          ? `Up to ${money(max)}`
          : null
  return range && `${range} ${salaryPeriods[job.salaryPeriod]}`
}
