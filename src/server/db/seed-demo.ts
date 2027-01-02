import { hashPassword } from 'better-auth/crypto'
import { and, desc, eq, isNull, lt } from 'drizzle-orm'
import { newJob } from '#/components/job-form.tsx'
import { noAddress } from '#/lib/address.ts'
import type { Address } from '#/lib/address.ts'
import { ADDED_BY_TEAM } from '#/lib/application.ts'
import type { ActivityData, Verdict } from '#/lib/application.ts'
import { fillTemplate, firstName } from '#/lib/email-templates.ts'
import { initialStages } from '#/lib/jobs.ts'
import type { questionTypes } from '#/lib/jobs.ts'
import { slugify } from '#/lib/schemas.ts'
import { getDb } from '#/server/db/client.ts'
import { addDepartment } from '#/server/db/departments.ts'
import { listTemplates } from '#/server/db/emails.ts'
import {
  listEventTemplates,
  saveEventTemplateDetails,
} from '#/server/db/event-templates.ts'
import { createJob, listStages } from '#/server/db/jobs.ts'
import { addLocation } from '#/server/db/locations.ts'
import { isSlugTaken, updateDefaultStages } from '#/server/db/organizations.ts'
import { listReasons } from '#/server/db/rejection-reasons.ts'
import { listScorecards } from '#/server/db/scorecards.ts'
import { listSources } from '#/server/db/sources.ts'
import { addTag } from '#/server/db/tags.ts'
import {
  account,
  activity,
  applicationTable as application,
  applicationAnswer,
  candidateTable as candidate,
  candidateTag,
  emailMessage,
  file,
  interview,
  interviewInterviewer,
  job,
  jobMember,
  jobQuestion,
  jobViewDaily,
  member,
  note,
  notification,
  organization,
  review,
  user,
} from '#/server/db/schema.ts'
import { getStorageDriver } from '#/server/drivers/storage/index.ts'
import { sanitizeDescription } from '#/server/sanitize.ts'

// A believable company to try HirePug with: jobs in every status, people in
// every stage, and half a year of history for the reports. Every address is at
// example.com, and nothing is emailed.

const TAGS = [
  'Silver medalist',
  'Speaks German',
  'Open to relocation',
  'Freelancer',
  'Met at a conference',
]
const COMPANY = { name: 'Copperleaf Studio', slug: 'copperleaf-studio' }
const DAY = 86_400_000
const isoDay = (date: Date) => date.toISOString().slice(0, 10)

/** The same data on every run. */
function random(seed = 42) {
  let state = seed
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (min: number, max: number) =>
    min + Math.floor(next() * (max - min + 1))
  const pick = <T>(items: readonly T[]) => items[int(0, items.length - 1)]!
  return { next, int, pick, chance: (p: number) => next() < p }
}

const FIRST =
  `Aaliyah Aarav Ada Adebayo Aiko Alejandro Amara Amelia Anders Ayesha
  Bea Bilal Camille Carlos Chen Chloe Daniel Dmitri Elena Emeka Emma Esther
  Farah Felix Fatima Gabriel Grace Hana Hiroshi Ibrahim Ines Isla Jamal Jana
  Javier José Julia Kai Kavya Kofi Lara Leon Liam Lina Lucas Maya Mateo Mei
  Mohammed Nadia Niamh Noah Nora Olu Oscar Priya Rafael Rania Rohan Sara Sven
  Tariq Thandiwe Tomás Uma Valentina Wei Yara Yusuf Zoe`.split(/\s+/)
const LAST = `Abara Achebe Ahmed Andersen Bauer Becker Bianchi Castillo Chen
  Costa Dubois Eriksson Fernandes Fischer García Gupta Haddad Hansen Hoang
  Ibrahim Ito Jansen Kapoor Kim Kowalski Larsen Le Lopez Mahlangu Martin
  Mensah Moreau Murphy Nakamura Nguyen Novak Okafor Olsen Park Patel Petrov
  Quinn Rahman Reyes Rossi Sato Schmidt Silva Singh Tanaka Torres Ueda Varga
  Walsh Weber Yamamoto Zhang`.split(/\s+/)
const CITIES =
  `Berlin, Germany|Lisbon, Portugal|London, UK|Lagos, Nigeria|Toronto, Canada|Austin, USA|Bangalore, India|Amsterdam, Netherlands|Madrid, Spain|Melbourne, Australia|Nairobi, Kenya|São Paulo, Brazil`.split(
    '|',
  )

const TEAM = [
  { name: 'Priya Raman', role: 'admin' },
  { name: 'Marcus Chen', role: 'member' },
  { name: 'Sofia Alvarez', role: 'member' },
  { name: 'Daniel Okafor', role: 'member' },
  { name: 'Hannah Weber', role: 'admin' },
] as const

type Question = {
  label: string
  type: keyof typeof questionTypes
  options?: string[]
  required: boolean
  answers: string[]
}
const QUESTIONS: Record<string, Question> = {
  why: {
    label: 'Why do you want to work at Copperleaf?',
    type: 'long_text',
    required: true,
    answers: [
      'I have used your products for years and want to help build them.',
      'Your focus on small teams matches how I like to work.',
      'I want to work on something people use every day, with a team that cares about craft.',
      'A friend who works here recommended it, and the work sounds great.',
    ],
  },
  years: {
    label: 'How many years of experience do you have?',
    type: 'single_select',
    options: ['Less than 2', '2 to 5', '5 to 10', 'More than 10'],
    required: true,
    answers: ['Less than 2', '2 to 5', '5 to 10', 'More than 10'],
  },
  authorised: {
    label: 'Are you allowed to work in the EU?',
    type: 'yes_no',
    required: true,
    answers: ['Yes', 'Yes', 'Yes', 'No'],
  },
  portfolio: {
    label: 'Link to your portfolio',
    type: 'url',
    required: false,
    answers: ['https://portfolio.example.com', 'https://work.example.com/me'],
  },
  start: {
    label: 'When could you start?',
    type: 'short_text',
    required: false,
    answers: ['In a month', 'Right away', 'After three months notice', 'March'],
  },
}

type Job = {
  title: string
  department: string
  location: string
  workplaceType: 'onsite' | 'hybrid' | 'remote'
  employmentType?: 'full_time' | 'part_time' | 'contract' | 'internship'
  salary?: [number, number]
  status: 'open' | 'draft' | 'closed' | 'archived'
  /** When it was published, in days before today. */
  age: number
  applicants: number
  questions: (keyof typeof QUESTIONS)[]
}
const JOBS: Job[] = [
  {
    title: 'Senior Frontend Engineer',
    department: 'Engineering',
    location: 'Berlin',
    workplaceType: 'hybrid',
    salary: [75000, 95000],
    status: 'open',
    age: 75,
    applicants: 95,
    questions: ['why', 'years', 'portfolio'],
  },
  {
    title: 'Backend Engineer',
    department: 'Engineering',
    location: 'Remote, Europe',
    workplaceType: 'remote',
    salary: [65000, 85000],
    status: 'open',
    age: 60,
    applicants: 80,
    questions: ['years', 'authorised'],
  },
  {
    title: 'Product Designer',
    department: 'Design',
    location: 'Lisbon',
    workplaceType: 'hybrid',
    salary: [55000, 70000],
    status: 'open',
    age: 45,
    applicants: 70,
    questions: ['why', 'portfolio'],
  },
  {
    title: 'Customer Support Specialist',
    department: 'Support',
    location: 'Remote',
    workplaceType: 'remote',
    employmentType: 'part_time',
    status: 'open',
    age: 30,
    applicants: 60,
    questions: ['start'],
  },
  {
    title: 'Engineering Manager',
    department: 'Engineering',
    location: 'Berlin',
    workplaceType: 'onsite',
    salary: [95000, 120000],
    status: 'open',
    age: 90,
    applicants: 45,
    questions: ['why', 'years', 'authorised'],
  },
  {
    title: 'Marketing Lead',
    department: 'Marketing',
    location: 'London',
    workplaceType: 'hybrid',
    salary: [70000, 85000],
    status: 'open',
    age: 21,
    applicants: 35,
    questions: ['why'],
  },
  {
    title: 'Data Analyst',
    department: 'Operations',
    location: 'Amsterdam',
    workplaceType: 'hybrid',
    salary: [50000, 65000],
    status: 'open',
    age: 14,
    applicants: 30,
    questions: ['years', 'start'],
  },
  {
    title: 'QA Engineer',
    department: 'Engineering',
    location: 'Remote, Europe',
    workplaceType: 'remote',
    employmentType: 'contract',
    status: 'open',
    age: 40,
    applicants: 40,
    questions: ['years'],
  },
  {
    title: 'Design Intern',
    department: 'Design',
    location: 'Lisbon',
    workplaceType: 'onsite',
    employmentType: 'internship',
    status: 'open',
    age: 7,
    applicants: 25,
    questions: ['why', 'portfolio', 'start'],
  },
  {
    title: 'Office Manager',
    department: 'Operations',
    location: 'Berlin',
    workplaceType: 'onsite',
    status: 'closed',
    age: 150,
    applicants: 55,
    questions: ['start'],
  },
  {
    title: 'Mobile Engineer',
    department: 'Engineering',
    location: 'Remote',
    workplaceType: 'remote',
    salary: [70000, 90000],
    status: 'closed',
    age: 170,
    applicants: 60,
    questions: ['years', 'portfolio'],
  },
  {
    title: 'Content Writer',
    department: 'Marketing',
    location: 'Remote',
    workplaceType: 'remote',
    employmentType: 'contract',
    status: 'archived',
    age: 180,
    applicants: 30,
    questions: [],
  },
  {
    title: 'Head of Sales',
    department: 'Sales',
    location: 'London',
    workplaceType: 'hybrid',
    status: 'draft',
    age: 0,
    applicants: 0,
    questions: ['why', 'years'],
  },
  {
    title: 'DevOps Engineer',
    department: 'Engineering',
    location: 'Remote, Europe',
    workplaceType: 'remote',
    status: 'draft',
    age: 0,
    applicants: 0,
    questions: ['years', 'authorised'],
  },
]

/** Of the locations that are a city. */
const ADDRESSES: Record<string, Address | undefined> = {
  Berlin: {
    address: 'Musterstraße 12',
    postalCode: '10115',
    city: 'Berlin',
    region: '',
    countryCode: 'DE',
  },
  Lisbon: { ...noAddress, city: 'Lisbon', countryCode: 'PT' },
  London: { ...noAddress, city: 'London', countryCode: 'GB' },
  Amsterdam: { ...noAddress, city: 'Amsterdam', countryCode: 'NL' },
}

const description = ({ title, department, location }: Job) =>
  sanitizeDescription(`
  <p>Copperleaf Studio builds tools that help small businesses run their day. We are a team of 40, and our ${department} team is looking for a ${title} in ${location}.</p>
  <h2>What you will do</h2>
  <ul><li>Own projects from the first sketch to the release.</li><li>Work closely with ${department === 'Engineering' ? 'designers and product managers' : 'engineers and customers'}.</li><li>Help us decide what to build next.</li></ul>
  <h2>What we look for</h2>
  <ul><li>Experience in a similar role, or the drive to learn it quickly.</li><li>Clear writing, because much of our work happens in writing.</li><li>Care for the people who use what we build.</li></ul>
  <h2>What we offer</h2>
  <p>Flexible hours, 30 days of holiday, a learning budget and a team that likes working together.</p>`)

const OWNER = 'Demo Owner'
/** After the name of the owner. */
const MENTIONS = [
  'what do you think? I would like to call them this week.',
  'can you check the salary range with me?',
  'they know someone from your last team.',
]
const NOTES = [
  'Strong portfolio. Worth a call.',
  'Good first call. Clear about what they want next.',
  'Salary expectations are above our range.',
  'Great communication, a bit light on the technical side.',
  'Reference check came back very positive.',
  'Asked thoughtful questions about how the team works.',
  'Could start next month.',
  'Not sure about the experience level, let us discuss on Friday.',
  'The take-home task was excellent.',
  'Prefers remote. Fine for this role.',
]
/** The scorecards of the default stages, and so of all jobs. */
const SCORECARDS: Record<string, string> = {
  Screening: 'Screening interview',
  Interview: 'Skills interview',
}
/** Their event templates. */
const EVENT_TEMPLATES: Record<string, string> = {
  Screening: 'Phone screen',
  Interview: 'Video interview',
}
/** The details of the second one. */
const VIDEO = {
  locationType: 'video' as const,
  location: 'https://meet.example.com/copperleaf',
  instructions:
    'Have a project at hand that you are proud of. We will ask you to walk us through it.',
}
/** What a review can say, by its verdict. */
export const TAKEAWAYS: Record<Verdict, string[]> = {
  1: [
    'Could not explain the work on the resume.',
    'Did not prepare, and missed the basics of the role.',
    '',
  ],
  2: [
    'Not the right fit for this role.',
    'Friendly, but too little experience for this role.',
    '',
  ],
  3: [
    'Solid answers, would like to see more depth.',
    'Good culture add, some gaps in experience.',
    '',
  ],
  4: [
    'Very strong, I would hire.',
    'Excellent problem solving in the interview.',
    '',
  ],
}
/** The stars for the traits of a scorecard, by the verdict. */
const STARS: Record<Verdict, number[]> = {
  1: [1, 2, 1],
  2: [2, 3, 2],
  3: [4, 3, 4],
  4: [5, 4, 5],
}
const TRAIT_NOTES: Record<Verdict, string> = {
  1: 'Had no example of this.',
  2: 'Gave one example, but it stayed vague.',
  3: 'Gave a good example from their last job.',
  4: 'Several clear examples, also of what went wrong.',
}
/** Fits the verdict. Not random, or all that comes after it would change. */
const ratingsFor = (traits: string[], verdict: Verdict, withNote: boolean) =>
  traits.map((trait, index) => ({
    trait,
    stars: STARS[verdict][index % 3]!,
    note: withNote && index === 1 ? TRAIT_NOTES[verdict] : '',
  }))
const COVER_LETTER =
  'Dear Copperleaf team,\n\nI am excited to apply for this role. In my current job I lead projects from idea to release, and I would love to bring that to your team.\n\nBest regards'

/** Emails with the first applicant of the first job, whose last answer nobody has
 * read yet. */
const conversation = (first: string, title: string) => {
  const invitation = `Hi ${first},\n\nYour work caught our eye, and we would love to talk about the ${title} role. Do you have half an hour this week?\n\nBest wishes,\nThe Copperleaf team`
  const quoted = invitation.replace(/^/gm, '> ')
  return [
    { daysAgo: 6, subject: `Your application for ${title}`, body: invitation },
    {
      daysAgo: 5,
      answer: true,
      subject: `Re: Your application for ${title}`,
      body: `Hi,\n\nThank you, I would like that. Thursday after 14:00 works best for me.\n\n${first}\n\nOn ${new Date(Date.now() - 6 * DAY).toUTCString().slice(0, 22)}, Copperleaf Studio <hiring@copperleaf.example.com> wrote:\n${quoted}`,
    },
    {
      daysAgo: 4,
      subject: `Re: Your application for ${title}`,
      body: `Hi ${first},\n\nThursday at 15:00 it is. We will send you a link that morning.\n\nBest wishes,\nThe Copperleaf team`,
    },
    {
      daysAgo: 0.1,
      answer: true,
      subject: `Re: Your application for ${title}`,
      body: `Hi,\n\nThat was a good talk, thank you. You asked for more of my work: I will send you two projects tomorrow.\n\nHow long does it take until I hear from you?\n\n${first}`,
    },
  ]
}

/** A one-page PDF, so the preview and downloads have something to show. */
function resumePdf(name: string, title: string, city: string): Uint8Array {
  const text = (value: string) =>
    value.replace(/[^\x20-\xff]/g, '?').replace(/[\\()]/g, '\\$&')
  const lines = [
    `BT /F1 22 Tf 72 720 Td (${text(name)}) Tj ET`,
    `BT /F1 12 Tf 72 696 Td (${text(city)}) Tj ET`,
    `BT /F1 12 Tf 72 660 Td (Applying for: ${text(title)}) Tj ET`,
    'BT /F1 12 Tf 72 630 Td (Experience: several years in similar roles.) Tj ET',
    'BT /F1 12 Tf 72 612 Td (This resume is demo data made by HirePug.) Tj ET',
  ].join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(lines, 'latin1')} >>\nstream\n${lines}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((body, i) => {
    const offset = Buffer.byteLength(pdf, 'latin1')
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`
    return offset
  })
  const xref = Buffer.byteLength(pdf, 'latin1')
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  pdf += offsets
    .map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)
    .join('')
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new Uint8Array(Buffer.from(pdf, 'latin1'))
}

/** An account to sign in with. Someone who exists keeps their password. */
async function findOrCreateUser(
  name: string,
  email: string,
  password?: string,
) {
  const db = getDb()
  const [existing] = await db.select().from(user).where(eq(user.email, email))
  if (existing) return { id: existing.id, created: false }
  const [row] = await db
    .insert(user)
    .values({ name, email, emailVerified: true })
    .returning({ id: user.id })
  if (password) {
    await db.insert(account).values({
      userId: row!.id,
      accountId: row!.id,
      providerId: 'credential',
      password: await hashPassword(password),
    })
  }
  return { id: row!.id, created: true }
}

/**
 * Adds the demo company with the given person as its owner. Returns its id, and
 * whether that person's account is new.
 */
export async function seedDemo(login: { email: string; password: string }) {
  if (await isSlugTaken(COMPANY.slug)) {
    throw new Error(
      `${COMPANY.name} exists already. Delete it under Settings, Organization, then run this again.`,
    )
  }
  const db = getDb()
  const r = random()
  // Of its own, so that the rest of the company stays as it is.
  const visits = random(7)
  const now = Date.now()
  const daysAgo = (days: number) => new Date(now - days * DAY)

  const owner = await findOrCreateUser(OWNER, login.email, login.password)
  const [org] = await db
    .insert(organization)
    .values({
      ...COMPANY,
      website: 'https://example.com',
      careersIntro:
        'Copperleaf Studio builds tools that help small businesses run their day. We are a remote-friendly team of 40 across Europe, and we are hiring.',
      brandColor: '#2f6f5e',
      privacyPolicyUrl: 'https://example.com/privacy',
      createdAt: daysAgo(200),
    })
    .returning({ id: organization.id })
  const orgId = org!.id
  const team = [owner.id]
  await db
    .insert(member)
    .values({ organizationId: orgId, userId: owner.id, role: 'owner' })
  for (const person of TEAM) {
    const email = `${person.name.split(' ')[0]!.toLowerCase()}@copperleaf.example.com`
    const { id } = await findOrCreateUser(person.name, email)
    await db
      .insert(member)
      .values({ organizationId: orgId, userId: id, role: person.role })
    team.push(id)
  }
  const departments = new Map<string, string>()
  for (const { department: name } of JOBS) {
    if (departments.has(name)) continue
    departments.set(name, await addDepartment(orgId, { name }))
  }
  const locations = new Map<string, string>()
  for (const { location: name } of JOBS) {
    if (locations.has(name)) continue
    const address = ADDRESSES[name]
    locations.set(name, await addLocation(orgId, { name, address }))
  }
  const scorecards = await listScorecards(orgId)
  for (const { id, name, details } of await listEventTemplates(orgId)) {
    if (name === EVENT_TEMPLATES.Interview) {
      await saveEventTemplateDetails(
        orgId,
        id,
        { ...details, ...VIDEO },
        details,
      )
    }
  }
  const eventTemplates = await listEventTemplates(orgId)
  await updateDefaultStages(
    orgId,
    initialStages.map((defaults) => ({
      ...defaults,
      scorecardId: scorecards.find(
        ({ name }) => name === SCORECARDS[defaults.name],
      )?.id,
      eventTemplateId: eventTemplates.find(
        ({ name }) => name === EVENT_TEMPLATES[defaults.name],
      )?.id,
    })),
    initialStages,
  )
  const reasons = await listReasons(orgId)
  const sources = await listSources(orgId)
  const templates = await listTemplates(orgId)
  const template = (kind: string) => templates.find((t) => t.kind === kind)!

  // Some people apply for more than one job.
  const people: (typeof candidate.$inferInsert & { id: string })[] = []
  const usedEmails = new Set<string>()
  const saved = new Set<string>()
  const applied = new Set<string>()
  function newPerson() {
    const first = r.pick(FIRST)
    const last = r.pick(LAST)
    const ascii = (value: string) =>
      value.normalize('NFKD').replace(/[^\w]/g, '').toLowerCase()
    let email = `${ascii(first)}.${ascii(last)}@example.com`
    for (let n = 2; usedEmails.has(email); n++) {
      email = `${ascii(first)}.${ascii(last)}${n}@example.com`
    }
    usedEmails.add(email)
    const person = {
      id: crypto.randomUUID(),
      organizationId: orgId,
      fullName: `${first} ${last}`,
      email,
      phone: r.chance(0.6) ? `+49 30 ${r.int(1000000, 9999999)}` : null,
      location: r.pick(CITIES),
      linkedinUrl: r.chance(0.5)
        ? `https://linkedin.example.com/in/${ascii(first)}-${ascii(last)}`
        : null,
      websiteUrl: r.chance(0.2) ? `https://${ascii(first)}.example.com` : null,
    }
    people.push(person)
    return person
  }

  // The owner has not finished one review.
  let drafted = false
  let reviewed = 0
  for (const spec of JOBS) {
    const lead = r.pick(team)
    const viewer = { orgId, userId: lead, role: 'member' }
    const jobId = await createJob(viewer, {
      ...newJob,
      title: spec.title,
      departmentId: departments.get(spec.department)!,
      locationId: locations.get(spec.location)!,
      workplaceType: spec.workplaceType,
      employmentType: spec.employmentType ?? 'full_time',
      description: description(spec),
      salaryMin: spec.salary?.[0] ?? null,
      salaryMax: spec.salary?.[1] ?? null,
      salaryCurrency: 'EUR',
    })
    await db.insert(jobMember).values(
      team
        .filter((userId) => userId !== lead)
        .map((userId) => ({
          organizationId: orgId,
          jobId,
          userId,
          role: 'full_access' as const,
        })),
    )
    const published = spec.status !== 'draft'
    const publishedAt = daysAgo(spec.age)
    // Closed jobs stopped taking applications a while ago.
    const endedAt = spec.status === 'open' ? 0 : spec.age / 3
    await db
      .update(job)
      .set({
        status: spec.status,
        slug: published ? slugify(spec.title) : null,
        publishedAt: published ? publishedAt : null,
        createdAt: daysAgo(spec.age + 3),
      })
      .where(eq(job.id, jobId))
    const stages = await listStages(viewer, jobId)
    const questions = spec.questions.length
      ? await db
          .insert(jobQuestion)
          .values(
            spec.questions.map((key, position) => {
              const { label, type, options = [], required } = QUESTIONS[key]!
              return {
                organizationId: orgId,
                jobId,
                label,
                type,
                options,
                required,
                position,
              }
            }),
          )
          .returning({ id: jobQuestion.id, label: jobQuestion.label })
      : []

    const appliedOn = new Map<string, number>()
    let hires = 0
    for (let n = 0; n < spec.applicants; n++) {
      const again = people.length > 20 && r.chance(0.12) && r.pick(people)
      const person =
        again && !applied.has(`${jobId} ${again.id}`) ? again : newPerson()
      applied.add(`${jobId} ${person.id}`)
      // More people apply soon after a job is published.
      const age = spec.age - (spec.age - endedAt) * r.next() ** 1.6
      const appliedAt = new Date(now - age * DAY)
      const appliedDay = isoDay(appliedAt)
      appliedOn.set(appliedDay, (appliedOn.get(appliedDay) ?? 0) + 1)
      const sourceName = r.pick([
        'Careers page',
        'Careers page',
        'Careers page',
        'Careers page',
        'Careers page',
        'Widget',
        'Widget',
        'LinkedIn',
        'Referral',
        ADDED_BY_TEAM,
      ])
      const source = sources.find((row) => row.name === sourceName)
      const byTeam = !source?.system
      const origin = byTeam ? 'sourced' : 'applied'
      const addedBy = byTeam ? r.pick(team) : null

      // How far they got, and how it ended.
      let reached = Math.min(
        r.pick([0, 0, 0, 1, 1, 1, 2, 2, 3, 4]),
        Math.floor(age / 4),
      )
      if (reached === 4 && hires >= 2) reached = 3
      if (reached === 4) hires++
      const over = spec.status !== 'open'
      const ending =
        reached === 4
          ? 'hired'
          : over || (age > 10 && r.chance(0.55))
            ? r.chance(0.08)
              ? 'withdrawn'
              : 'rejected'
            : 'active'

      // One step every few days, never in the future.
      const times = [appliedAt.getTime()]
      for (let step = 0; step <= reached; step++) {
        const last = times.at(-1)!
        const next = last + r.int(1, 8) * DAY + r.int(0, DAY)
        times.push(Math.max(last, Math.min(next, now - 3_600_000)))
      }
      const at = (step: number) => new Date(times[step]!)
      const stage = stages[reached]!

      const resume =
        !byTeam || r.chance(0.5)
          ? {
              id: crypto.randomUUID(),
              organizationId: orgId,
              storageKey: `${orgId}/resumes/${crypto.randomUUID()}.pdf`,
              originalName: `${person.fullName.replace(/\s+/g, '_')}_CV.pdf`,
              mimeType: 'application/pdf',
              uploadedBy: addedBy,
              createdAt: appliedAt,
            }
          : null
      const applicationId = crypto.randomUUID()
      const rows = {
        applications: [] as (typeof application.$inferInsert)[],
        activities: [] as (typeof activity.$inferInsert)[],
      }
      const record = (
        step: number,
        type: (typeof activity.$inferInsert)['type'],
        data: ActivityData,
        actorId: string | null = r.pick(team),
      ) =>
        rows.activities.push({
          organizationId: orgId,
          applicationId,
          actorId,
          type,
          data,
          createdAt: at(step),
        })

      record(0, 'applied', { origin, source: sourceName }, addedBy)
      const snapshot = (index: number) => {
        const { id, name, kind } = stages[index]!
        return { id, name, kind }
      }
      for (let step = 1; step <= reached; step++) {
        record(step, 'moved', { from: snapshot(step - 1), to: snapshot(step) })
      }
      const reason = ending === 'rejected' ? r.pick(reasons.slice(0, -1)) : null
      if (ending === 'rejected' || ending === 'withdrawn') {
        record(reached + 1, ending, reason ? { reason: reason.name } : {})
      }

      if (resume) {
        const pdf = resumePdf(person.fullName, spec.title, person.location!)
        await getStorageDriver().put(resume.storageKey, pdf)
        await db.insert(file).values({ ...resume, sizeBytes: pdf.byteLength })
      }
      if (!saved.has(person.id)) {
        saved.add(person.id)
        await db.insert(candidate).values({ ...person, createdAt: appliedAt })
      }
      await db.insert(application).values({
        id: applicationId,
        organizationId: orgId,
        jobId,
        candidateId: person.id,
        stageId: stage.id,
        status: ending,
        rejectedReasonId: reason?.id,
        origin,
        sourceId: source?.id,
        resumeFileId: resume?.id,
        coverLetter: r.chance(0.4) ? COVER_LETTER : null,
        consentGivenAt: byTeam ? null : appliedAt,
        appliedAt,
        createdAt: appliedAt,
      })
      await db.insert(activity).values(rows.activities)

      const answers = questions.flatMap(({ id }, index) => {
        const question = QUESTIONS[spec.questions[index]!]!
        if (!question.required && r.chance(0.4)) return []
        return [
          {
            organizationId: orgId,
            applicationId,
            questionId: id,
            value: r.pick(question.answers),
          },
        ]
      })
      if (answers.length) await db.insert(applicationAnswer).values(answers)

      // What the team wrote about people who got past the first stage.
      const reviewers = [...team]
        .sort(() => r.next() - 0.5)
        .slice(0, r.int(1, 3))
      if (reached >= 1) {
        for (const authorId of reviewers.slice(0, r.int(1, 2))) {
          const createdAt = at(r.int(1, reached))
          await db.insert(note).values({
            organizationId: orgId,
            applicationId,
            authorId,
            body: r.pick(NOTES),
            createdAt,
          })
          await db.insert(activity).values({
            organizationId: orgId,
            applicationId,
            actorId: authorId,
            type: 'note_added',
            createdAt,
          })
        }
      }
      if (reached >= 2) {
        // Each in the stage they got to know the person in. So some reviews are
        // hidden from the owner, and some are not.
        const last = Math.min(reached, 3)
        for (const [index, authorId] of reviewers.entries()) {
          const good = ending === 'hired' || reached >= 3
          const step = Math.max(1, last - (index % 2))
          const createdAt = at(step)
          const verdict = r.pick<Verdict>(good ? [3, 4] : [1, 2, 3])
          await db.insert(review).values({
            organizationId: orgId,
            applicationId,
            stageId: stages[step]!.id,
            stageName: stages[step]!.name,
            authorId,
            verdict,
            takeaways: r.pick(TAKEAWAYS[verdict]),
            ratings: ratingsFor(
              stages[step]!.scorecard,
              verdict,
              reviewed++ % 5 === 0,
            ),
            status: 'submitted',
            submittedAt: createdAt,
            createdAt,
          })
          await db.insert(activity).values({
            organizationId: orgId,
            applicationId,
            actorId: authorId,
            type: 'review_submitted',
            data: { stage: stages[step]!.name },
            createdAt,
          })
        }
        if (!drafted && ending === 'active' && !reviewers.includes(owner.id)) {
          drafted = true
          await db.insert(review).values({
            organizationId: orgId,
            applicationId,
            stageId: stage.id,
            stageName: stage.name,
            authorId: owner.id,
            verdict: 3,
            takeaways: 'Clear answers, and good questions about the team.',
            ratings: ratingsFor(stage.scorecard, 3, true),
          })
        }
        // An interview after reaching the Interview stage. Those of people who
        // are waiting for it are coming up.
        const upcoming = ending === 'active' && reached === 2
        const startsAt = upcoming
          ? new Date(now + r.int(1, 14) * DAY + r.int(0, 8) * 3_600_000)
          : new Date(times[2]! + DAY)
        startsAt.setUTCHours(r.int(8, 15), r.pick([0, 30]), 0, 0)
        const [held] = await db
          .insert(interview)
          .values({
            organizationId: orgId,
            applicationId,
            startsAt,
            durationMinutes: r.pick([30, 45, 60]),
            timeZone: 'Europe/Berlin',
            ...(r.chance(0.7)
              ? {
                  locationType: VIDEO.locationType,
                  locationOrLink: VIDEO.location,
                  instructions: VIDEO.instructions,
                }
              : {
                  locationType: 'address' as const,
                  locationOrLink: 'Copperleaf office, 2nd floor',
                }),
            notes: r.chance(0.3) ? 'Focus on past projects.' : '',
            status: upcoming ? 'scheduled' : 'completed',
            createdBy: reviewers[0],
            createdAt: at(2),
          })
          .returning({ id: interview.id })
        // The owner is on every upcoming one, so Home has a list.
        const interviewers = new Set([
          ...(upcoming ? [owner.id] : []),
          reviewers[0]!,
        ])
        await db.insert(interviewInterviewer).values(
          [...interviewers].map((userId) => ({
            organizationId: orgId,
            interviewId: held!.id,
            userId,
          })),
        )
        const data = { startsAt: startsAt.toISOString() }
        await db.insert(activity).values([
          {
            organizationId: orgId,
            applicationId,
            actorId: reviewers[0],
            type: 'interview_scheduled',
            data,
            createdAt: at(2),
          },
          ...(upcoming
            ? []
            : [
                {
                  organizationId: orgId,
                  applicationId,
                  actorId: reviewers[0],
                  type: 'interview_completed' as const,
                  data,
                  createdAt: startsAt,
                },
              ]),
        ])
      }

      // Emails that went out, as they appear on the timeline.
      const values = {
        candidate_first_name: firstName(person.fullName),
        candidate_full_name: person.fullName,
        job_title: spec.title,
        company_name: COMPANY.name,
      }
      const sent = (kind: string, createdAt: Date, sentBy: string | null) => {
        const { subject, body } = template(kind)
        return {
          organizationId: orgId,
          applicationId,
          sentBy,
          toCandidate: true,
          to: person.email,
          subject: fillTemplate(subject, values),
          body: fillTemplate(body, values),
          status: 'sent' as const,
          createdAt,
          updatedAt: createdAt,
        }
      }
      const emails = [
        ...(byTeam ? [] : [sent('application_received', appliedAt, null)]),
        ...(ending === 'rejected' && r.chance(0.6)
          ? [sent('rejection', at(reached + 1), r.pick(team))]
          : []),
      ]
      if (emails.length) await db.insert(emailMessage).values(emails)
      if (spec === JOBS[0] && n === 0) {
        await db.insert(emailMessage).values(
          conversation(values.candidate_first_name, spec.title).map(
            ({ daysAgo: days, answer, subject, body }) => ({
              organizationId: orgId,
              applicationId,
              ...(answer
                ? {
                    direction: 'in' as const,
                    to: '',
                    fromName: person.fullName,
                    fromAddress: person.email,
                    readAt: days < 1 ? null : daysAgo(days - 0.1),
                  }
                : { sentBy: owner.id, toCandidate: true, to: person.email }),
              subject,
              body,
              status: 'sent' as const,
              createdAt: daysAgo(days),
              updatedAt: daysAgo(days),
            }),
          ),
        )
      }
    }

    if (!published) continue
    const views: (typeof jobViewDaily.$inferInsert)[] = []
    const lastDay = isoDay(daysAgo(endedAt))
    for (let at = publishedAt.getTime(); ; at += DAY) {
      const day = isoDay(new Date(at))
      if (day > lastDay) break
      const applicants = appliedOn.get(day) ?? 0
      const count = visits.int(2, 9) + applicants * visits.int(6, 16)
      views.push({ organizationId: orgId, jobId, day, count })
    }
    await db.insert(jobViewDaily).values(views)
  }

  const tagIds: string[] = []
  for (const name of TAGS) tagIds.push(await addTag(orgId, { name }))
  // The first person has all of them, and one in five has one or two.
  await db
    .insert(candidateTag)
    .values(
      people.flatMap(({ id }, n) =>
        tagIds
          .filter(
            (_, index) =>
              n === 0 || (n % 5 === 0 && [n % 3, n % 4].includes(index)),
          )
          .map((tagId) => ({ organizationId: orgId, candidateId: id, tagId })),
      ),
    )

  // The talent pool: three of the people above, and one who never applied.
  for (const [index, status] of (
    ['active', 'rejected', 'withdrawn'] as const
  ).entries()) {
    const pooledAt = daysAgo(2 + index * 5)
    const [found] = await db
      .select({ id: candidate.id })
      .from(application)
      .innerJoin(candidate, eq(candidate.id, application.candidateId))
      .where(
        and(
          eq(application.organizationId, orgId),
          eq(application.status, status),
          lt(application.appliedAt, pooledAt),
          isNull(candidate.pooledAt),
        ),
      )
      .orderBy(desc(application.appliedAt))
      .limit(1)
    if (!found) continue
    await db
      .update(candidate)
      .set({ pooledAt, pooledBy: team[index] })
      .where(eq(candidate.id, found.id))
  }
  await db.insert(candidate).values({
    organizationId: orgId,
    fullName: 'Juno Abara',
    email: 'juno.abara@example.com',
    location: 'Amsterdam, Netherlands',
    createdAt: daysAgo(4),
    pooledAt: daysAgo(4),
    pooledBy: owner.id,
  })

  // What the owner is told: of the last people who applied, and of notes about
  // some of them. Only the latest are unread.
  const latest = await db
    .select({ applicationId: application.id, at: application.appliedAt })
    .from(application)
    .where(
      and(
        eq(application.organizationId, orgId),
        eq(application.origin, 'applied'),
      ),
    )
    .orderBy(desc(application.appliedAt))
    .limit(6)
  const mentions = []
  for (const [index, { applicationId, at }] of latest.slice(0, 3).entries()) {
    const values = {
      organizationId: orgId,
      applicationId,
      createdAt: new Date((at.getTime() + now) / 2),
    }
    const authorId = team[index + 1]!
    const body = `@${OWNER} ${MENTIONS[index]}`
    const [added] = await db
      .insert(note)
      .values({ ...values, authorId, body, emailedIds: [owner.id] })
      .returning({ id: note.id })
    await db
      .insert(activity)
      .values({ ...values, actorId: authorId, type: 'note_added' })
    mentions.push({ applicationId, at: values.createdAt, noteId: added!.id })
  }
  const received = await db
    .select({
      applicationId: application.id,
      at: emailMessage.createdAt,
      emailMessageId: emailMessage.id,
      readAt: emailMessage.readAt,
    })
    .from(emailMessage)
    .innerJoin(application, eq(application.id, emailMessage.applicationId))
    .where(
      and(
        eq(emailMessage.organizationId, orgId),
        eq(emailMessage.direction, 'in'),
      ),
    )
  await db.insert(notification).values(
    [
      ...latest.map((row, index) => ({
        ...row,
        type: 'application' as const,
        readAt: index < 2 ? null : row.at,
      })),
      ...mentions.map((row, index) => ({
        ...row,
        type: 'mention' as const,
        readAt: index < 1 ? null : row.at,
      })),
      ...received.map((row) => ({ ...row, type: 'answer' as const })),
    ].map(({ at, ...row }) => ({
      ...row,
      organizationId: orgId,
      userId: owner.id,
      createdAt: at,
    })),
  )
  return { orgId, created: owner.created }
}
