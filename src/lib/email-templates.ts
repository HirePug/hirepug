import { z } from 'zod'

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
    ? 'Not sent during your trial. Once you choose a plan, sent as soon as someone applies'
    : templateKinds[kind]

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

/**
 * The name to greet a candidate with. Strangers can enter any name with anyone
 * else's email address, so anything that could be a link is left out.
 */
export function firstName(fullName: string): string {
  const [first = ''] = fullName.trim().split(/\s+/)
  return /^[\p{L}\p{M}'’-]{1,40}$/u.test(first) ? first : 'there'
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

/** The subject and text of an email that is about to be sent. */
export const emailSchema = z.object({
  subject: subject.min(1, 'Enter a subject.'),
  body: body.min(1, 'Write a message.'),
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
  immediate: 'At once, for each new application to your jobs',
  daily: 'Once a day, in one email',
  off: 'Never',
}
export type NotificationSetting = keyof typeof notificationSettings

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
