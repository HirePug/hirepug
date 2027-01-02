import { z } from 'zod'
import { keysOf } from '#/lib/jobs.ts'
import type {
  FormField,
  FormSettings,
  QuestionInput,
  stageKinds,
} from '#/lib/jobs.ts'

// Choices and form rules for applications, shared by the browser and the
// server. Both build the public form's rules from the job's settings and
// questions.

/** Whether someone applied by themselves, or the team added them. */
export const applicationOrigins = { applied: 'Applied', sourced: 'Sourced' }
export type ApplicationOrigin = keyof typeof applicationOrigins

/** Sources that every company has, for the pages where people apply. */
export const systemSources = { careers_page: 'Careers page', embed: 'Widget' }
export type SystemSource = keyof typeof systemSources

/** The other sources a company starts with. It can change them in the settings. */
export const defaultSources = [
  'LinkedIn',
  'GitHub',
  'Indeed',
  'Referral',
  'Event',
]

/** Shown for applications without a source. */
export const ADDED_BY_TEAM = 'Added by the team'

export const applicationStatuses = {
  active: 'Active',
  hired: 'Hired',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
}
export type ApplicationStatus = keyof typeof applicationStatuses

/** What a company starts with. It can change them in the settings. */
export const defaultRejectionReasons = [
  'Not enough experience',
  'Missing skills',
  'Salary expectations',
  'Location or availability',
  'Another candidate was chosen',
  'No response',
  'Other',
] as const

/** Why an email under "Needs review" cannot be attached or discarded. */
export const noLongerListed = 'This email is no longer on the list.'

/** How long someone stays in Recently deleted. */
export const KEPT_DAYS = 30
export const noLongerDeleted =
  'This candidate is no longer in Recently deleted.'

/** What the box to be kept for future openings says, until a company changes it. */
export const defaultRetentionConsent = 'Keep my details for future openings'

const emailTaken = 'Another candidate has this email address, so'

/** Why someone in Recently deleted cannot be restored. */
export const emailTakenText = (name: string) =>
  `${emailTaken} ${name} cannot be restored. Delete that one first, or delete this one permanently.`

/** Whether an error is `emailTakenText`. */
export const isEmailTaken = (message: string) => message.startsWith(emailTaken)

/** What a company starts with. It can change them in the settings. */
export const defaultScorecards = [
  {
    name: 'Screening interview',
    traits: ['Motivation', 'Communication', 'Relevant experience'],
  },
  {
    name: 'Skills interview',
    traits: ['Job knowledge', 'Problem solving', 'Quality of work'],
  },
  {
    name: 'Values interview',
    traits: ['Works well with others', 'Takes ownership', 'Open to feedback'],
  },
]

export const verdicts = { 1: 'Strong no', 2: 'No', 3: 'Yes', 4: 'Strong yes' }
export type Verdict = keyof typeof verdicts

/** What someone thinks of one trait on the scorecard of a stage. Keeps the name,
 * because the scorecard can change. */
export type Rating = {
  trait: string
  /** From 1 to 5. */
  stars: number | null
  note: string
}

/** A scorecard from the settings that someone chose for one review. Keeps its
 * name and traits, because it can change or go. */
export type ChosenScorecard = { id: string; name: string; traits: string[] }

/** Why a review is not saved with the scorecard that was chosen for it. */
export const scorecardGone =
  'This scorecard is no longer in the list. Choose another one.'

/** What reviews say about each trait, on average, to one decimal. Those of
 * `order` come first. Without the traits that nobody gave stars. */
export function traitAverages(
  reviews: { ratings: Rating[] }[],
  order: string[],
) {
  const ratings = reviews.flatMap((review) => review.ratings)
  const traits = new Set([...order, ...ratings.map(({ trait }) => trait)])
  return [...traits].flatMap((trait) => {
    const stars = ratings.flatMap((rating) =>
      rating.trait === trait && rating.stars !== null ? rating.stars : [],
    )
    if (stars.length === 0) return []
    const sum = stars.reduce((total, value) => total + value, 0)
    // In this order, or 4.25 could end up just below the half.
    const average = Math.round((sum * 10) / stars.length) / 10
    return { trait, average, count: stars.length }
  })
}

/** Why a review cannot be saved: a teammate deleted its stage meanwhile. */
export const stageGone =
  'This stage does not exist any more. Copy your text before you leave.'

export const activityTypes = [
  'applied',
  'moved',
  'rejected',
  'withdrawn',
  'restored',
  'reason_changed',
  'note_added',
  'review_submitted',
  'reviews_opened',
  'reviews_downloaded',
  'interview_scheduled',
  'interview_changed',
  'interview_completed',
  'interview_canceled',
  // By the candidate.
  'interview_accepted',
  'interview_declined',
] as const

/** Stages can be renamed and deleted, so the timeline keeps its own copy. */
type StageSnapshot = {
  id: string
  name: string
  kind: (typeof stageKinds)[number]
}
export type ActivityData = {
  origin?: ApplicationOrigin
  /** The name of the source. Entries without an origin have an old code. */
  source?: string
  from?: StageSnapshot
  to?: StageSnapshot
  reason?: string
  /** The name of the stage that reviews are for. */
  stage?: string
  /** When an interview starts, as an ISO date. */
  startsAt?: string
}

/** What the timeline kept before companies had their own sources. */
const oldSources: Record<string, string> = {
  ...systemSources,
  manual: ADDED_BY_TEAM,
  referral: 'Referral',
}

/** How someone got here, from the first entry of a timeline of any age. */
export function arrival({ origin, source = 'careers_page' }: ActivityData) {
  if (origin) return { origin, source }
  return {
    origin: source in systemSources ? 'applied' : 'sourced',
    source: oldSources[source] ?? source,
  }
}

export const resumeTypes = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
}
export const MAX_RESUME_BYTES = 10 * 1024 * 1024

/** Where the form hides its spam trap. Only bots fill it in. */
export const TRAP_FIELD = 'subject'

/** The solution of the check against spam, see lib/captcha.ts. */
export const CAPTCHA_FIELD = 'captcha'

export const fileExtension = (name: string) =>
  name.split('.').at(-1)!.toLowerCase()

/** Of one email or template, whose files are checked like resumes, and are at
 * most `MAX_RESUME_BYTES` together. */
export const MAX_ATTACHMENTS = 20

/** A file in the list of an email or a template that someone writes. */
export type Attachment = {
  id: string
  name: string
  size: number
  /** Only of one that they chose, and that HirePug does not have yet. */
  file?: File
}

/** The same as the server gets it. */
export const attachmentSchema = z.union([
  z.object({ name: z.string(), file: z.file() }),
  z.object({ name: z.string(), id: z.uuid() }),
])
export type AttachmentInput = z.output<typeof attachmentSchema>

const isWrongType = (name: string) => `${name} is not a PDF, DOC or DOCX file.`
const isEmpty = (name: string) => `${name} is empty.`
export const isWrongContent = (name: string) =>
  `${name} is not a valid PDF, DOC or DOCX file.`
export const isGone = (name: string) =>
  `${name} is no longer there. Remove it from the list.`
export const isChanged = (name: string) =>
  `${name} was changed or moved on your computer. Remove it and choose it again.`
export const tooManyAttachments = `Attach at most ${MAX_ATTACHMENTS} files.`
const tooLarge = 'The files are larger than 10 MB together. Remove one or more.'

/** Why these files cannot go with an email, if so. */
export function attachmentProblem(
  files: Pick<Attachment, 'name' | 'size'>[],
): string | undefined {
  for (const { name, size } of files) {
    if (!Object.hasOwn(resumeTypes, fileExtension(name)))
      return isWrongType(name)
    if (size === 0) return isEmpty(name)
  }
  if (files.length > MAX_ATTACHMENTS) return tooManyAttachments
  if (files.reduce((sum, { size }) => sum + size, 0) > MAX_RESUME_BYTES)
    return tooLarge
}

/** Whether something was refused because of its files. */
export const isAboutAttachments = (message: string) =>
  [tooManyAttachments, tooLarge].includes(message) ||
  [isWrongType, isEmpty, isWrongContent, isGone, isChanged].some((say) =>
    message.endsWith(say('')),
  )

export type Question = QuestionInput & { id: string }

const emptyToNull = (value: string) => value || null

/** Text that may have to be filled in. An empty answer becomes null. */
const text = (required: boolean, max: number, message: string) =>
  z
    .string()
    // Forms send line breaks as two characters, which the browser counted as one.
    .overwrite((value) => value.replace(/\r\n?/g, '\n'))
    .trim()
    .min(required ? 1 : 0, message)
    .max(max, `Use at most ${max.toLocaleString('en-US')} characters.`)
    .transform(emptyToNull)

/** A web address. Most people leave out the https://. */
const link = (required: boolean) =>
  z
    .string()
    .trim()
    .max(500, 'Use at most 500 characters.')
    .transform((value) =>
      value && !/^https?:\/\//i.test(value) ? `https://${value}` : value,
    )
    .pipe(
      z.union([
        ...(required ? [] : [z.literal('')]),
        // Not on the union, which shows this one's own message.
        z.httpUrl('Enter a web address, such as https://example.com.'),
      ]),
    )
    .transform(emptyToNull)

export const FIRST_BIRTH_DATE = '1900-01-01'

/** The day where this runs, such as "2026-12-22". Swedes write it like that. */
export const today = (daysLater = 0) => {
  const day = new Date()
  day.setDate(day.getDate() + daysLater)
  return day.toLocaleDateString('sv')
}

const birthDate = (required: boolean) =>
  z
    .string()
    .refine((day) => day || !required, 'Enter your date of birth.')
    .refine(
      (day) =>
        !day ||
        (z.iso.date().safeParse(day).success &&
          day >= FIRST_BIRTH_DATE &&
          // For someone who is ahead of the server, its tomorrow can be today.
          // Their browser knows their day.
          day <= today(typeof document === 'undefined' ? 1 : 0)),
      'Enter a date between 1900 and today.',
    )
    .transform(emptyToNull)

const fullName = (message: string) =>
  z.string().trim().min(1, message).max(120, 'Use at most 120 characters.')
const wrongEmail = 'Enter a valid email address.'
const email = z.email(wrongEmail).max(254, wrongEmail)

/** What visitors fill in to get the link to a job by email. */
export const jobLinkSchema = z.object({ email: z.string().trim().pipe(email) })

// Optional, because the form leaves hidden fields out.
const hidden = z
  .unknown()
  .optional()
  .transform(() => null)

const resume = (required: boolean) =>
  z.preprocess(
    // What a form sends when no file was chosen.
    (value) =>
      value === undefined ||
      (value instanceof File && !value.name && !value.size)
        ? null
        : value,
    z
      .file()
      .max(MAX_RESUME_BYTES, 'The file must be 10 MB or smaller.')
      .refine(
        (file) => fileExtension(file.name) in resumeTypes,
        'Use a PDF, DOC or DOCX file.',
      )
      .nullable()
      .refine((file) => file || !required, 'Add your resume.'),
  )

export const applicationSchema = (
  settings: FormSettings,
  /** Whether they have to agree to be kept for future openings. */
  mustBeKept: boolean,
) => {
  const unlessHidden = <T extends z.ZodType>(
    field: FormField,
    build: (required: boolean) => T,
  ) =>
    settings[field] === 'hidden'
      ? hidden
      : build(settings[field] === 'required')
  return z.object({
    fullName: fullName('Enter your name.'),
    email,
    phone: unlessHidden('phone', (required) =>
      text(required, 40, 'Enter your phone number.'),
    ),
    pronouns: unlessHidden('pronouns', (required) =>
      text(required, 40, 'Enter your pronouns.'),
    ),
    birthDate: unlessHidden('birthDate', birthDate),
    address: unlessHidden('address', (required) =>
      text(required, 300, 'Enter your address.'),
    ),
    linkedinUrl: unlessHidden('linkedinUrl', link),
    githubUrl: unlessHidden('githubUrl', link),
    xUrl: unlessHidden('xUrl', link),
    websiteUrl: unlessHidden('websiteUrl', link),
    resume: unlessHidden('resume', resume),
    coverLetter: unlessHidden('coverLetter', (required) =>
      text(required, 10_000, 'Write a cover letter.'),
    ),
    consent: z.literal('on', 'Agree to this to apply.'),
    retentionConsent: mustBeKept
      ? z.literal('on', 'Tick this box to apply.')
      : z.literal('on').optional(),
  })
}

/** The answers, by question id. */
export const answersSchema = (questions: Question[]) =>
  z.object(
    Object.fromEntries(
      questions.map(({ id, type, options, required }) => {
        const pick = (values: string[]) =>
          z
            .enum(required ? values : ['', ...values], 'Choose an answer.')
            .transform(emptyToNull)
        return [
          id,
          type === 'url'
            ? link(required)
            : type === 'yes_no'
              ? pick(['Yes', 'No'])
              : type === 'single_select'
                ? pick(options)
                : text(
                    required,
                    type === 'short_text' ? 500 : 5000,
                    'Answer this question.',
                  ),
        ]
      }),
    ),
  )

/** What the team can enter about a candidate. */
export const candidateSchema = z.object({
  fullName: fullName('Enter a name.'),
  email,
  phone: text(false, 40, ''),
  pronouns: text(false, 40, ''),
  birthDate: birthDate(false),
  location: text(false, 120, ''),
  address: text(false, 300, ''),
  linkedinUrl: link(false),
  githubUrl: link(false),
  xUrl: link(false),
  websiteUrl: link(false),
})

export const addCandidateSchema = candidateSchema.extend({
  resume: resume(false),
  // Empty: added by the team, without a source.
  sourceId: z.union([z.literal(''), z.uuid()]),
})

/** Why an item with the name of an archived one cannot be added. */
export const isArchived = (noun: string, name: string) =>
  `There is already an archived ${noun} called "${name}". An owner or admin can restore it in Settings.`

const itemName = (noun: string) =>
  z
    .string()
    .trim()
    .min(1, `Give the ${noun} a name.`)
    .max(60, 'Use at most 60 characters.')

export const departmentNameSchema = itemName('department')
export const locationNameSchema = itemName('location')
export const reasonNameSchema = itemName('reason')
export const tagNameSchema = itemName('tag')
export const scorecardNameSchema = itemName('scorecard')
export const eventTemplateNameSchema = itemName('event template')
export const sourceNameSchema = itemName('source').refine(
  (name) => name.toLowerCase() !== ADDED_BY_TEAM.toLowerCase(),
  `"${ADDED_BY_TEAM}" is shown for candidates without a source. Choose another name.`,
)

export const rejectSchema = z.object({
  reasonId: z.union([z.literal(''), z.uuid()]),
  details: z.string().trim().max(500, 'Use at most 500 characters.'),
})

export const noteSchema = z.object({
  body: z
    .string()
    .trim()
    .min(1, 'Write a note.')
    .max(10_000, 'Use at most 10,000 characters.'),
})

/** Adds a note, or changes `note`, given as the form last showed it. Strict, or
 * a change that does not say what it started from would add a note. */
export const saveNoteSchema = z.strictObject({
  ...noteSchema.shape,
  applicationId: z.uuid(),
  isPrivate: z.boolean(),
  note: z
    .object({ id: z.uuid(), body: z.string(), isPrivate: z.boolean() })
    .optional(),
})

/** Why a changed note is not saved: it was changed in another tab. */
export const noteChanged =
  'This note has changed in the meantime. Check the text and "Private note". If you save again, this version replaces the newer one.'

export const ratingNoteSchema = z
  .string()
  .trim()
  .max(500, 'Use at most 500 characters.')

/** Without those that say nothing. */
const ratingsSchema = z
  .array(
    z.object({
      trait: z.string().trim().min(1).max(60),
      stars: z.int().min(1).max(5).nullable(),
      note: ratingNoteSchema,
    }),
  )
  // More than a scorecard has: also those that are no longer on it.
  .max(100)
  .refine(
    (ratings) =>
      new Set(ratings.map(({ trait }) => trait)).size === ratings.length,
    'Each trait can only be there once.',
  )
  .transform((ratings): Rating[] =>
    ratings.filter(({ stars, note }) => stars !== null || note !== ''),
  )

export const reviewSchema = z.object({
  verdict: z.coerce
    .number('Choose a verdict.')
    .int()
    .min(1, 'Choose a verdict.')
    .max(4)
    .transform((value) => value as Verdict),
  takeaways: z.string().trim().max(5000, 'Use at most 5,000 characters.'),
  ratings: ratingsSchema,
})

/** A draft can be without a verdict. */
export const reviewDraftSchema = reviewSchema.extend({
  verdict: reviewSchema.shape.verdict.nullable(),
})

/** Applications per page, and the most that one bulk action can change. */
export const PAGE_SIZE = 50

/** How many received emails an application stores in 24 hours. */
export const MAX_RECEIVED = 50

/** How many emails of an application a page loads at a time. */
export const EMAILS_AT_ONCE = 20

/** In place of the id of a source, for applications without one. */
export const NO_SOURCE = 'team'

export const reviewFilters = {
  waiting: 'Waiting for your review',
  1: 'Verdict: Strong no',
  2: 'Verdict: No',
  3: 'Verdict: Yes',
  4: 'Verdict: Strong yes',
}
export const interviewFilters = {
  upcoming: 'Upcoming',
  past: 'Had one',
  none: 'None',
}

/** A day in years that every computer can count with. */
export const daySchema = z.iso
  .date()
  .refine((day) => day >= '1900' && day < '2200')

/** Several values in an address. Leaves out those that mean nothing, or refuses
 * them. */
const listOf = <T extends z.ZodType>(item: T, refuses = false) =>
  z
    .unknown()
    .transform((given, context) => {
      // A single one such as "2024" arrives as a number.
      const values =
        typeof given === 'number' ? [String(given)] : [given].flat()
      const valid = values.flatMap((value) => item.safeParse(value).data ?? [])
      if (refuses && valid.length < values.length)
        context.addIssue('This is not a choice.')
      return [...new Set(valid)]
    })
    .default([])

/** Any of the values of one filter may match, and all filters must. */
function filterShape(refuses: boolean) {
  const ids = listOf(z.uuid(), refuses)
  const day = listOf(z.union([z.literal(''), daySchema]), refuses).transform(
    ([first = '']) => first,
  )
  return {
    job: ids,
    /** By name, because each job has its own stages. */
    stage: listOf(z.string().min(1).max(60), refuses),
    status: listOf(z.enum(keysOf(applicationStatuses)), refuses),
    tag: ids,
    source: listOf(z.union([z.literal(NO_SOURCE), z.uuid()]), refuses),
    origin: listOf(z.enum(keysOf(applicationOrigins)), refuses),
    /** The first and the last day someone applied on, for who looks at it. */
    from: day,
    to: day,
    reason: ids,
    review: listOf(z.enum(['waiting', '1', '2', '3', '4']), refuses),
    interview: listOf(z.enum(keysOf(interviewFilters)), refuses),
  }
}

/** How the list of applications can be narrowed down. Empty means all. */
export const applicationFilterSchema = z.object({
  // A search such as "42" arrives as a number.
  q: z.coerce.string().max(200).default('').catch(''),
  ...filterShape(false),
})
export type ApplicationFilter = z.output<typeof applicationFilterSchema>
export const noFilter = applicationFilterSchema.parse({})

/** For a download: ignoring a wrong filter would give more people than asked
 * for. */
export const exportFilterSchema = z.object({
  q: z.coerce.string().max(200).default(''),
  ...filterShape(true),
})

export const pageNumberSchema = z
  .int()
  .min(1)
  .max(1_000_000)
  .default(1)
  .catch(1)

/** The same for a job's table, whose tabs are the stages and the statuses. With
 * its page and its ticked rows. */
export const tableFilterSchema = applicationFilterSchema
  .omit({ job: true, stage: true, status: true })
  .extend({ page: pageNumberSchema, rows: listOf(z.uuid()) })

/** Which applications to get. */
export type ApplicationConditions = Partial<ApplicationFilter> & {
  /** Of a job's table. */
  jobId?: string
  /** A tab of that table, see `applicationTabSchema`. */
  tab?: string
  /** Whose days `from` and `to` are. */
  timeZone?: string
}

/** Whether something narrows the list down. */
export const isFiltered = ({
  timeZone: _,
  ...conditions
}: ApplicationConditions) =>
  Object.values(conditions).some((value?: string | string[]) =>
    Boolean(value?.length),
  )

/** Whom a tab of a job's table shows: active people, those in the stage with
 * this id, or those who left the pipeline. */
export const applicationTabSchema = z.union([
  z.enum(['active', 'rejected', 'withdrawn']),
  z.uuid(),
])
