import { z } from 'zod'
import {
  fromZonedTime,
  interviewSchema,
  toZonedTime,
} from '#/lib/interviews.ts'
import { keysOf } from '#/lib/jobs.ts'

// Email templates and their placeholders, shared by the browser and the server.

export const templateKinds = {
  application_received: 'Sent as soon as someone applies',
  interview: 'Sent when you set up an interview',
  rejection: 'Offered when you reject someone',
  custom: 'For writing to candidates',
}
export type TemplateKind = keyof typeof templateKinds

/** When a template is sent. No visitor causes an email on trial. */
export const whenSent = (kind: TemplateKind, onTrial: boolean) =>
  onTrial && kind === 'application_received'
    ? 'Not sent during your trial. Once you have paid for a plan, sent as soon as someone applies'
    : templateKinds[kind]

/** What to know about "Application received", which only some jobs send. */
export const otherConfirmation =
  'A job can send another template instead. Choose it on the job\'s "Application form" tab.'

/** HirePug sends these by itself; the others are picked by a person. */
export const automaticKinds: TemplateKind[] = [
  'application_received',
  'interview',
]

/** What a template writes in brackets, such as [first name], for each value. */
export const templateVariables = {
  'first name': 'candidate_first_name',
  'full name': 'candidate_full_name',
  'job title': 'job_title',
  company: 'company_name',
} as const
export type TemplateValues = Record<
  (typeof templateVariables)[keyof typeof templateVariables],
  string
>

/** The placeholders by name, with the label that people choose them by. */
export const placeholders = Object.keys(templateVariables).map((name) => ({
  name,
  label: name[0]!.toUpperCase() + name.slice(1),
}))

/** What every organization starts with. */
export const defaultTemplates: {
  kind: TemplateKind
  name: string
  subject: string
  body: string
}[] = [
  {
    kind: 'application_received',
    name: 'Application received',
    subject: 'We got your application for [job title]',
    body: `Hi [first name],

Thank you for applying for the [job title] role at [company]. Your application has arrived safely.

A person on our team will read it. We'll write to you either way.

Best wishes,
The [company] team`,
  },
  {
    kind: 'rejection',
    name: 'Rejection',
    subject: 'Your application for [job title]',
    body: `Hi [first name],

Thank you for your time and interest in the [job title] role. We've decided not to go further with your application.

We know this isn't the news you hoped for. We're grateful that you thought of [company], and we wish you the best in your search.

Kind regards,
The [company] team`,
  },
  {
    kind: 'interview',
    name: 'Interview invitation',
    subject: 'Your interview for [job title]',
    body: `Hi [first name],

We liked your application and would love to meet you for the [job title] role.

The time and the link or address are below. If the time doesn't suit you, reply to this email and we'll find another.

See you soon,
The [company] team`,
  },
  {
    kind: 'custom',
    name: 'Blank',
    subject: 'About your application for [job title]',
    body: `Hi [first name],



Best wishes,
The [company] team`,
  },
]

const placeholder = /\[([^\]\n]+)\]/g

const variableOf = (name: string) => {
  const label = name.trim().toLowerCase()
  return Object.hasOwn(templateVariables, label)
    ? templateVariables[label as keyof typeof templateVariables]
    : undefined
}

/** Replaces the placeholders in a text. */
export const fillTemplate = (text: string, values: TemplateValues) =>
  text.replace(placeholder, (whole, name: string) => {
    const variable = variableOf(name)
    return variable ? values[variable] : whole
  })

/** The first placeholder that HirePug cannot fill in, such as "[nme]". */
export const unknownPlaceholder = (text: string) =>
  [...text.matchAll(placeholder)].find(([, name]) => !variableOf(name!))?.[0]

/**
 * The placeholders that fit what is typed from the "[" at `start` up to the
 * cursor. Undefined if no placeholder is being typed there, or if it already
 * has its "]".
 */
export function matchingPlaceholders(
  text: string,
  start: number,
  cursor: number,
) {
  const typed = /^\[([^[\]\n]*)$/.exec(text.slice(start, cursor))?.[1]
  if (typed === undefined || /^[^[\]\n]*\]/.test(text.slice(cursor))) return
  return placeholders.filter(({ name }) => name.startsWith(typed.toLowerCase()))
}

/** Leaves out the invisible U+200C and U+200D between two letters, which belong
 * in Persian and some Indian names. The letter before can have marks. */
const withoutJoiners = (name: string) =>
  name.replace(/(\p{L}\p{M}*)[\u200C\u200D](?=\p{L})/gu, '$1')

/**
 * The name to greet a candidate with. Strangers can enter any name with anyone
 * else's email address, so anything that could be a link is left out.
 */
export function firstName(fullName: string): string {
  const [first = ''] = fullName.trim().split(/\s+/)
  return /^[\p{L}\p{M}'’-]{1,40}$/u.test(withoutJoiners(first))
    ? first
    : 'there'
}

/**
 * The full name for an email that nobody on the team sends. Only the first name
 * if it has anything that could be part of a link or an address.
 */
export function safeFullName(fullName: string): string {
  const name = fullName.trim()
  // A full stop only before a space or at the end, as in "J. Smith Jr."
  return /^(?:[\p{L}\p{M} '’-]|\.(?= |$))+$/u.test(withoutJoiners(name))
    ? name
    : firstName(name)
}

const MAX_SUBJECT = 200

/** The subject of an answer to an email. */
export function replySubject(subject: string) {
  const own = subject.replace(/^(\s*re\s*:)+/i, '').trim()
  if (!own) return ''
  return (
    `Re: ${own}`
      // Someone else's brackets, as in "[External]", are no placeholders.
      .replaceAll('[', '(')
      .replaceAll(']', ')')
      .slice(0, MAX_SUBJECT)
  )
}

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max.toLocaleString('en-US')} characters.`)
    .superRefine((value, ctx) => {
      const unknown = unknownPlaceholder(value)
      if (unknown) {
        ctx.addIssue({
          code: 'custom',
          message: `HirePug can't fill in ${unknown}.`,
        })
      }
    })

const subject = text(MAX_SUBJECT)
const body = text(10_000)

/** Placeholders in it are not filled in, so any text will do. */
export const signatureSchema = z.object({
  signature: z.string().trim().max(500, 'Use at most 500 characters.'),
})

/** Why nothing was sent in the name of a teammate. The server does not say who:
 * the id can be of someone in another company. */
export const senderRefused =
  "This person can't send emails for this job any more. Choose someone else."

/** Why the automatic emails of a stage do not go. */
export const cannotSendText = (name: string) =>
  `${name} can't send emails for this job any more.`

/** The subject and text of an email that is about to be sent. */
export const emailSchema = z.object({
  subject: subject.min(1, 'Enter a subject.'),
  body: body.min(1, 'Write a message.'),
})

/** How long an automatic email waits, in minutes, with what the menu says. */
export const emailDelays = {
  10: '10 minutes',
  30: '30 minutes',
  60: '1 hour',
  240: '4 hours',
  1440: '1 day',
  4320: '3 days',
  10080: '1 week',
}
export type EmailDelay = keyof typeof emailDelays

/** What a stage sends to each candidate whom someone moves there. */
export const automaticEmailSchema = emailSchema.extend({
  /** Whose name it carries. Null for whoever moves the candidate. */
  sendAs: z.uuid().nullable(),
  delayMinutes: z.custom<EmailDelay>(
    (value) => typeof value === 'number' && value in emailDelays,
    'Choose a time from the list.',
  ),
  active: z.boolean(),
})
export type AutomaticEmail = z.output<typeof automaticEmailSchema>

/** Why an automatic email is not saved. */
export const automaticEmailChanged =
  'Someone else changed this automatic email.'

/** A random text by which the server knows that a form sends the same email
 * again. */
export const requestIdSchema = z.string().min(16).max(100)

/** Of an email that waits for its time, or never went. The candidate knows
 * nothing of it. */
export const unsentStatuses = ['scheduled', 'canceled', 'not_sent'] as const

export const isUnsent = (status: string) =>
  unsentStatuses.some((unsent) => unsent === status)

/** Why HirePug did not send an email. Empty when someone canceled it. */
export const unsentReasons = [
  'rejected',
  'withdrawn',
  /** They were moved to Recently deleted, and restored since. */
  'deleted',
  /** Who scheduled it can't write to the candidate any more. */
  'sender',
  /** The same for the person whose name it carries. */
  'send_as',
  'read_only',
  /** Of an email to several people, for those above the limit. */
  'daily_limit',
  /** Of an automatic email: they are not in its stage any more. */
  'moved',
  /** It was paused or removed when its time came. */
  'turned_off',
  /** HirePug failed each time it tried. */
  'error',
] as const

/** A scheduled email as it was written, to edit it. */
export type EmailDraft = {
  subject: string
  body: string
  /** The id of the person whose name it carries. */
  from?: string
}

const inThePast = 'Choose a date and time in the future.'
const tooFar = 'Choose a date at most a year from now.'
export const isSendAtProblem = (message: string) =>
  [inThePast, tooFar].includes(message)

/** What is wrong with the time of a scheduled email, if anything. */
export function sendAtProblem(at: Date) {
  const now = new Date()
  // Also for an invalid date.
  if (!(at > now)) return inThePast
  now.setFullYear(now.getFullYear() + 1)
  if (at > now) return tooFar
}

/** The field that says so. */
export const sendAtField = (at: Date, timeZone: string) =>
  toZonedTime(at, timeZone).date === toZonedTime(new Date(), timeZone).date
    ? 'time'
    : 'date'

/** The form of a scheduled email, with a date and a time in this zone. With
 * `serverChecks`, only the server says whether that time can be. */
export const scheduledEmailSchema = (timeZone: string, serverChecks = false) =>
  emailSchema
    .extend(interviewSchema.pick({ date: true, time: true }).shape)
    .transform(({ date, time, ...email }, ctx) => {
      const sendAt = fromZonedTime(date, time, timeZone)
      const message = !serverChecks && sendAtProblem(sendAt)
      if (message) {
        ctx.addIssue({
          code: 'custom',
          path: [sendAtField(sendAt, timeZone)],
          message,
        })
      }
      return { ...email, sendAt }
    })

const name = z
  .string()
  .trim()
  .min(1, 'Enter a name.')
  .max(80, 'Use at most 80 characters.')

/** Templates that HirePug uses by itself must not be empty. */
export const templateSchema = (kind: TemplateKind) =>
  z.object({
    name,
    ...(kind === 'custom' ? { subject, body } : emailSchema.shape),
  })

/** Whether someone hears about new applications at once, once a day or never. */
export const notificationSettings = {
  immediate: 'At once',
  daily: 'Once a day',
  off: 'Never',
}

/** What someone wants to hear of in one company, in HirePug and by email. */
export const notificationSettingsSchema = z.object({
  applicationsInApp: z.boolean(),
  applicationEmails: z.enum(keysOf(notificationSettings)),
  answersInApp: z.boolean(),
  answerEmails: z.boolean(),
  mentionsInApp: z.boolean(),
  mentionEmails: z.boolean(),
  rsvpsInApp: z.boolean(),
  rsvpEmails: z.boolean(),
})
export type NotificationSettings = z.output<typeof notificationSettingsSchema>

/** Who else a note can mention than people, such as "@team". */
export const mentionGroups = {
  team: "This job's hiring team",
  everyone: 'The hiring team, owners and admins',
}

/**
 * The people that a note mentions as "@Ada Lovelace", as "@Ada" when only one
 * person has that first name, or with a group. `people` is everyone who can see
 * the candidate: the hiring team, owners and admins.
 */
export function findMentions<T extends { name: string; onTeam: boolean }>(
  note: string,
  people: T[],
): T[] {
  const labels = new Map<string, T[]>()
  const add = (label: string, person: T) =>
    labels.set(label, [...(labels.get(label) ?? []), person])
  for (const person of people) add(person.name.toLowerCase(), person)
  const firstNames = people.map(
    ({ name: full }) => full.toLowerCase().split(/\s+/)[0]!,
  )
  people.forEach((person, index) => {
    const first = firstNames[index]!
    const unique = firstNames.filter((other) => other === first).length === 1
    if (unique && !labels.has(first)) add(first, person)
  })
  // Also when someone has such a name.
  const groups: Record<keyof typeof mentionGroups, T[]> = {
    team: people.filter((person) => person.onTeam),
    everyone: people,
  }
  Object.entries(groups).forEach(([group, all]) => labels.set(group, all))

  const found = new Set<T>()
  let rest = note.toLowerCase()
  // The longest first, so "@Ann Lee" does not also mention "Ann".
  for (const label of [...labels.keys()].sort((a, b) => b.length - a.length)) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // Not after other characters, as in links, paths and email addresses.
    const mention = new RegExp(
      `(?<![^\\s,;([{"'“‘])@${escaped}(?![\\p{L}\\p{N}])`,
      'gu',
    )
    const without = rest.replace(mention, '.')
    if (without !== rest)
      labels.get(label)!.forEach((person) => found.add(person))
    rest = without
  }
  return [...found]
}
