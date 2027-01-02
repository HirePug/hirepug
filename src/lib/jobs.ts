import { z } from 'zod'
import {
  fromZonedTime,
  interviewSchema,
  toZonedTime,
} from '#/lib/interviews.ts'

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
export const experienceLevels = {
  entry: 'Entry level',
  mid: 'Mid level',
  senior: 'Senior level',
  lead: 'Lead',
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
export type StageKind = (typeof stageKinds)[number]

/** The keys of one of the lists above, in the form Zod and Drizzle expect. */
export const keysOf = <T extends string>(choices: { [K in T]?: unknown }) =>
  Object.keys(choices) as [T, ...T[]]

/** What someone can be on a job. Every job has exactly one lead. */
export const jobRoles = {
  lead: 'Job lead',
  full_access: 'Full access',
  can_hire: 'Can hire',
  can_review: 'Can review',
  can_create: 'Can create',
}
export type JobRole = keyof typeof jobRoles

/** What a role can allow on its job. Everyone on a job sees the job itself. */
export type JobRight =
  /** Change the details and the form, publish and duplicate. */
  | 'editPost'
  /** Change the stages and the hiring team except its lead, close, reopen and
   * archive. */
  | 'manageJob'
  /** Make someone else the lead, who then reads the private notes. */
  | 'chooseLead'
  /** See who applied, how many, and all about them. Add notes and reviews. */
  | 'seeCandidates'
  /** Add, move, reject, email and interview them. Editing someone's details
   * takes this right on every job that they applied for. */
  | 'workWithCandidates'
  /** Read the private notes that others wrote about them. */
  | 'seePrivateNotes'

/** Owners and admins have every right on every job, whatever their role. */
export const rolesWith: Record<JobRight, JobRole[]> = {
  editPost: ['lead', 'full_access', 'can_create'],
  manageJob: ['lead', 'full_access'],
  chooseLead: ['lead'],
  seeCandidates: ['lead', 'full_access', 'can_hire', 'can_review'],
  workWithCandidates: ['lead', 'full_access', 'can_hire'],
  seePrivateNotes: ['lead'],
}

export const roleRefused = 'Your role on this job does not allow this.'
/** For who may work with someone, but not on all of that person's jobs. */
export const detailsRefused =
  "Only people who can work with candidates on all of this person's jobs can change these details. Ask an owner or admin."

/** For a job that the viewer is not on, or that is not there. The same for both,
 * because nobody may learn that a job exists. */
export const addRefused = 'You can no longer add people to this job.'

/** For what would put real people in the sample job. */
export const sampleRefused =
  'This is a sample job. Create your own job to do this.'

/** Whether an error says that the viewer may not do something, or not see the
 * job or person that it is about. */
export const isRefusal = (message: string) =>
  [
    roleRefused,
    detailsRefused,
    addRefused,
    'This job does not exist.',
    'This application does not exist.',
    'This candidate does not exist.',
    'You can only edit your own notes.',
  ].includes(message)

export const jobRoleSchema = z.enum(keysOf(jobRoles))

/** Someone new on a hiring team. They can become the lead after that. */
export const newTeamMemberSchema = z.object({
  userId: z.uuid('Choose a person.'),
  role: jobRoleSchema.exclude(['lead']),
})

/** What an invitation holds for someone who is invited straight into a job. */
export const invitedJobSchema = z.object({
  jobId: z.uuid(),
  jobRole: newTeamMemberSchema.shape.role,
})

export type JobStatus = keyof typeof jobStatuses
export type JobVisibility = keyof typeof jobVisibilities

/** Which statuses each action can start from and the right that it needs, in
 * the order of the buttons. */
export const jobActions = {
  archive: {
    right: 'manageJob',
    from: ['draft', 'open', 'closed'],
    label: 'Archive',
    done: 'Job archived',
  },
  close: {
    right: 'manageJob',
    from: ['open'],
    label: 'Close',
    done: 'Job closed',
  },
  reopen: {
    right: 'manageJob',
    from: ['closed', 'archived'],
    label: 'Reopen',
    done: 'Job reopened',
  },
  publish: {
    right: 'editPost',
    from: ['draft'],
    label: 'Publish',
    done: 'Job published',
  },
} satisfies Record<
  string,
  { right: JobRight; from: JobStatus[]; label: string; done: string }
>

export type JobAction = keyof typeof jobActions

const shortText = z.string().trim().max(120, 'Use at most 120 characters.')

const amount = z.preprocess(
  (value) => (value === '' ? null : value),
  z.union(
    [z.null(), z.coerce.number().int().min(0).max(1_000_000_000)],
    'Enter a whole number.',
  ),
)

/** Empty in the form, null everywhere else: none. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? null : value), schema.nullable())

const currencies = new Set(Intl.supportedValuesOf('currency'))

export const jobSchema = z
  .object({
    title: shortText.min(1, 'Enter a job title.'),
    departmentId: optional(z.uuid()),
    locationId: optional(z.uuid()),
    workplaceType: z.enum(keysOf(workplaceTypes)),
    employmentType: z.enum(keysOf(employmentTypes)),
    experienceLevel: optional(z.enum(keysOf(experienceLevels))),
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
    // Without a date, the job has no closing date, whatever the other two say.
    closingDate: z.union(
      [
        z.literal(''),
        // Both abort, so that the rules below never see such a date.
        z.iso.date({ abort: true }).refine(
          // Year 10000, in some zone, is more than the database reads.
          (date) => date < '9999',
          { abort: true },
        ),
      ],
      'Choose a date.',
    ),
    closingTime: z.string(),
    closingTimeZone: z.string(),
  })
  .refine(
    ({ salaryMin, salaryMax }) =>
      salaryMin === null || salaryMax === null || salaryMin <= salaryMax,
    {
      path: ['salaryMax'],
      error: 'The maximum must not be lower than the minimum.',
    },
  )
  // These abort, because `closingMoment` needs a real time and zone.
  .refine(
    ({ closingDate, closingTime }) =>
      !closingDate || interviewSchema.shape.time.safeParse(closingTime).success,
    { path: ['closingTime'], error: 'Choose a time.', abort: true },
  )
  .refine(
    ({ closingDate, closingTimeZone }) =>
      !closingDate ||
      interviewSchema.shape.timeZone.safeParse(closingTimeZone).success,
    { path: ['closingTimeZone'], error: 'Choose a time zone.', abort: true },
  )

export type JobInput = z.output<typeof jobSchema>
export type ClosingFields = Pick<
  JobInput,
  'closingDate' | 'closingTime' | 'closingTimeZone'
>

/** The form shows the viewer's own zone instead of the empty one. */
export const noClosingDate: ClosingFields = {
  closingDate: '',
  closingTime: '23:59',
  closingTimeZone: '',
}

/** A stored closing date as the form's fields, in the zone it was entered in. */
export const closingFields = (job: {
  closesAt: Date | null
  closesAtTimeZone: string | null
}): ClosingFields => {
  if (!job.closesAt || !job.closesAtTimeZone) return noClosingDate
  const { date, time } = toZonedTime(job.closesAt, job.closesAtTimeZone)
  return {
    closingDate: date,
    closingTime: time,
    closingTimeZone: job.closesAtTimeZone,
  }
}

/** The moment that the form's fields stand for. */
export const closingMoment = (job: ClosingFields) =>
  job.closingDate
    ? fromZonedTime(job.closingDate, job.closingTime, job.closingTimeZone)
    : null

/** Why a job's details are not saved: they are not what the form started from. */
export const jobChanged =
  'Someone else changed this job after you opened it. Copy your changes, then reload the page.'

export const closingDateInPast = 'Choose a time in the future.'

/** A closing date that has passed is fine only if it was already saved. */
export const canCloseAt = (at: Date | null, saved: Date | null) =>
  !at || at.getTime() === saved?.getTime() || at > new Date()

/** What the application form can ask for besides a name and an email, in order. */
export const formFields = {
  phone: 'Phone',
  pronouns: 'Pronouns',
  birthDate: 'Date of birth',
  address: 'Address',
  linkedinUrl: 'LinkedIn profile',
  githubUrl: 'GitHub profile',
  xUrl: 'X profile',
  websiteUrl: 'Website',
  resume: 'Resume',
  coverLetter: 'Cover letter',
}
export type FormField = keyof typeof formFields
export type FormSettings = Record<FormField, keyof typeof fieldSettings>

/** What a new job starts with. */
export const defaultFormSettings: FormSettings = {
  phone: 'optional',
  pronouns: 'hidden',
  birthDate: 'hidden',
  address: 'hidden',
  linkedinUrl: 'optional',
  githubUrl: 'hidden',
  xUrl: 'hidden',
  websiteUrl: 'hidden',
  resume: 'required',
  coverLetter: 'optional',
}

/** Everything on the "Application form" tab that is saved at once. */
export const formTabSchema = z.object({
  /** Only those that change. */
  formFields: z
    .partialRecord(z.enum(keysOf(formFields)), z.enum(keysOf(fieldSettings)))
    .optional(),
  /** Null for the standard one. */
  confirmationTemplateId: z.uuid().nullable().optional(),
})

export const stageNameSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Enter a name.')
    .max(60, 'Use at most 60 characters.'),
})

export const MAX_TRAITS = 10

/** What to look at in a stage. Can be empty: the stage has no scorecard then. */
export const traitsSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, 'Enter a trait.')
      .max(60, 'Use at most 60 characters.'),
  )
  .max(MAX_TRAITS, `A scorecard has at most ${MAX_TRAITS} traits.`)
  .superRefine((traits, ctx) => {
    const names = traits.map((name) => name.toLowerCase())
    for (const [index, name] of names.entries()) {
      if (names.indexOf(name) === index) continue
      ctx.addIssue({
        code: 'custom',
        path: [index],
        message: 'This trait is already on the scorecard.',
      })
    }
  })

export const noTraits = 'Add at least one trait.'

/** Why traits are not saved. */
export const scorecardChanged = 'Someone else changed this scorecard.'

/** The stages that new jobs of an organization start with. */
export const defaultStagesSchema = z
  .array(
    stageNameSchema.extend({
      kind: z.enum(stageKinds),
      /** One from the settings, whose traits a new job copies. */
      scorecardId: z.uuid().optional(),
      /** One from the settings, which the stage of a new job then has too. */
      eventTemplateId: z.uuid().optional(),
    }),
  )
  .max(100, 'Use at most 100 stages.')
  .superRefine((stages, ctx) => {
    const refuse = (message: string) =>
      ctx.addIssue({ code: 'custom', message })
    const between = stages.slice(1, -1)
    if (
      stages[0]?.kind !== 'applied' ||
      stages.at(-1)?.kind !== 'hired' ||
      between.some(({ kind }) => kind === 'applied' || kind === 'hired')
    ) {
      refuse('Applied must stay first and Hired last.')
    }
    if (between.filter(({ kind }) => kind === 'offer').length > 1) {
      refuse('There can be only one offer stage.')
    }
    const names = new Set<string>()
    for (const { name } of stages) {
      if (names.has(name.toLowerCase())) {
        refuse(`There is already a stage called ${name}.`)
      }
      names.add(name.toLowerCase())
    }
  })
export type DefaultStages = z.output<typeof defaultStagesSchema>

/** What every organization starts with. */
export const initialStages: DefaultStages = [
  { name: 'Applied', kind: 'applied' },
  { name: 'Screening', kind: 'in_progress' },
  { name: 'Interview', kind: 'in_progress' },
  { name: 'Offer', kind: 'offer' },
  { name: 'Hired', kind: 'hired' },
]

/**
 * Default stages with one more, just above Hired. The name "Offer" brings back
 * the real offer stage after that was deleted.
 */
export const withNewStage = (
  stages: DefaultStages,
  name: string,
): DefaultStages => {
  const isOffer =
    name.toLowerCase() === 'offer' &&
    !stages.some(({ kind }) => kind === 'offer')
  return [
    ...stages.slice(0, -1),
    { name, kind: isOffer ? 'offer' : 'in_progress' },
    ...stages.slice(-1),
  ]
}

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
