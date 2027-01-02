import { isNull, sql } from 'drizzle-orm'
import {
  QueryBuilder,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  pgView,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import {
  activityTypes,
  applicationOrigins,
  applicationStatuses,
  defaultRetentionConsent,
  systemSources,
} from '#/lib/application.ts'
import type {
  ActivityData,
  ChosenScorecard,
  Rating,
  Verdict,
} from '#/lib/application.ts'
import { auditTypes } from '#/lib/audit.ts'
import type { AuditData } from '#/lib/audit.ts'
import { domainStatuses } from '#/lib/custom-domain.ts'
import {
  notificationSettings,
  templateKinds,
  unsentReasons,
  unsentStatuses,
} from '#/lib/email-templates.ts'
import type { EmailDelay, EmailDraft } from '#/lib/email-templates.ts'
import {
  candidateRsvps,
  interviewStatuses,
  locationTypes,
} from '#/lib/interviews.ts'
import { intervals, planIds } from '#/server/billing/plans.ts'
import {
  defaultFormSettings,
  employmentTypes,
  experienceLevels,
  initialStages,
  jobRoles,
  jobStatuses,
  jobVisibilities,
  keysOf,
  questionTypes,
  salaryPeriods,
  stageKinds,
  workplaceTypes,
} from '#/lib/jobs.ts'
import type { DefaultStages, FormSettings } from '#/lib/jobs.ts'
import { pageSections } from '#/lib/page-sections.ts'
import { webhookEvents } from '#/lib/webhooks.ts'

// Column names are snake_case in Postgres (see `casing` in client.ts and
// drizzle.config.ts). Table and property names must match Better Auth's.

/** The one that `pgView` has does not know of `casing`. */
const forViews = new QueryBuilder({ casing: 'snake_case' })

const timestamps = {
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
}

export const user = pgTable('user', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  email: text().notNull().unique(),
  emailVerified: boolean().notNull().default(false),
  image: text(),
  twoFactorEnabled: boolean().notNull().default(false),
  // When the person agreed to HirePug Cloud's terms, and to which version: the
  // "Last updated" date. Empty for older accounts and when self-hosted.
  termsAcceptedAt: timestamp({ withTimezone: true }),
  termsVersion: text(),
  // Plain text below the emails that carry this person's name. Not declared to
  // Better Auth, so its API cannot set it.
  emailSignature: text().notNull().default(''),
  // The one they last switched to, where a new session starts. Not declared to
  // Better Auth either.
  lastOrganizationId: uuid().references((): AnyPgColumn => organization.id, {
    onDelete: 'set null',
  }),
  ...timestamps,
})

export const organization = pgTable('organization', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  slug: text().notNull().unique(),
  // Better Auth requires these two columns. HirePug does not use them.
  logo: text(),
  metadata: text(),
  // Not declared to Better Auth, so its API cannot set it.
  logoKey: text(),
  website: text(),
  // Careers page settings. Not declared to Better Auth either.
  careersIntro: text().notNull().default(''),
  brandColor: text(),
  privacyPolicyUrl: text(),
  linkedinUrl: text(),
  xUrl: text(),
  instagramUrl: text(),
  facebookUrl: text(),
  // Public in the XML job feed: a board checks a company by its account there.
  jobBoardEmail: text(),
  // Where the widget opens a job: inside itself, or on the careers page.
  embedOpen: text({ enum: ['widget', 'page'] })
    .notNull()
    .default('widget'),
  // For how many days candidates are kept after the last contact. Both are empty
  // when they are kept until someone deletes them.
  retentionDaysWithConsent: integer(),
  retentionDaysWithoutConsent: integer(),
  // The box on the apply form that gives this consent.
  retentionConsentText: text().notNull().default(defaultRetentionConsent),
  retentionConsentRequired: boolean().notNull().default(false),
  // Copied into every new job. Not declared to Better Auth either.
  defaultStages: jsonb()
    .$type<DefaultStages>()
    .notNull()
    .default(initialStages),
  // Hides "Powered by HirePug". Only some plans can, see billing/plans.ts.
  hideBranding: boolean().notNull().default(false),
  // Whether the default rejection reasons were added, so that a company that
  // deletes them all does not get them back. See db/rejection-reasons.ts.
  rejectionReasonsAdded: boolean().notNull().default(false),
  // The same for the default scorecards, see db/scorecards.ts.
  scorecardsAdded: boolean().notNull().default(false),
  // And for the default event templates, see db/event-templates.ts.
  eventTemplatesAdded: boolean().notNull().default(false),
  // Since when everyone here needs two-factor sign-in. Empty when they do not.
  // Not declared to Better Auth either. See lib/two-factor-policy.ts.
  twoFactorRequiredSince: timestamp({ withTimezone: true }),
  ...timestamps,
})

export const session = pgTable(
  'session',
  {
    id: uuid().primaryKey().defaultRandom(),
    token: text().notNull().unique(),
    userId: uuid()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    activeOrganizationId: uuid().references(() => organization.id, {
      onDelete: 'set null',
    }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    ipAddress: text(),
    userAgent: text(),
    ...timestamps,
  },
  (table) => [index().on(table.userId)],
)

export const account = pgTable(
  'account',
  {
    id: uuid().primaryKey().defaultRandom(),
    accountId: text().notNull(),
    providerId: text().notNull(),
    userId: uuid()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text(),
    refreshToken: text(),
    idToken: text(),
    accessTokenExpiresAt: timestamp({ withTimezone: true }),
    refreshTokenExpiresAt: timestamp({ withTimezone: true }),
    scope: text(),
    password: text(),
    ...timestamps,
  },
  (table) => [index().on(table.userId)],
)

/** For signing in with an app. Also there while someone sets it up. */
export const twoFactor = pgTable('two_factor', {
  id: uuid().primaryKey().defaultRandom(),
  userId: uuid()
    .notNull()
    .unique()
    .references(() => user.id, { onDelete: 'cascade' }),
  // Better Auth encrypts both with AUTH_SECRET.
  secret: text().notNull(),
  backupCodes: text().notNull(),
  // False until the first right code.
  verified: boolean().notNull().default(true),
  // Wrong codes in a row, and how long too many of them refuse every code.
  failedVerificationCount: integer().notNull().default(0),
  lockedUntil: timestamp({ withTimezone: true }),
})

export const verification = pgTable(
  'verification',
  {
    id: uuid().primaryKey().defaultRandom(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    ...timestamps,
  },
  (table) => [index().on(table.identifier)],
)

export const member = pgTable(
  'member',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid()
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: text().notNull().default('member'),
    // What they want to hear of: see `notificationSettingsSchema`. Not declared to
    // Better Auth, and never sent to a teammate.
    applicationsInApp: boolean().notNull().default(true),
    applicationEmails: text({ enum: keysOf(notificationSettings) })
      .notNull()
      .default('immediate'),
    answersInApp: boolean().notNull().default(true),
    answerEmails: boolean().notNull().default(true),
    mentionsInApp: boolean().notNull().default(true),
    mentionEmails: boolean().notNull().default(true),
    rsvpsInApp: boolean().notNull().default(true),
    rsvpEmails: boolean().notNull().default(true),
    /** Applications after this go into the next daily email. */
    digestedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    ...timestamps,
  },
  (table) => [
    uniqueIndex().on(table.organizationId, table.userId),
    index().on(table.userId),
  ],
)

export const invitation = pgTable(
  'invitation',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid()
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    email: text().notNull(),
    role: text(),
    // The hiring team to join, if any. Without the job, the role means nothing.
    jobId: uuid().references(() => job.id, { onDelete: 'set null' }),
    jobRole: text({ enum: keysOf(jobRoles) }),
    status: text().notNull().default('pending'),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    inviterId: uuid()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    ...timestamps,
  },
  (table) => [index().on(table.organizationId), index().on(table.email)],
)

const organizationId = () =>
  uuid()
    .notNull()
    .references(() => organization.id, { onDelete: 'cascade' })

/** What the team can choose from for a job, and visitors filter jobs by. */
export const department = pgTable(
  'department',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    name: text().notNull(),
    // Among the departments that are not archived.
    position: integer().notNull(),
    // Not offered any more, but still shown on the jobs that have it.
    archived: boolean().notNull().default(false),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('department_organization_id_name_index').on(
      table.organizationId,
      sql`lower(${table.name})`,
    ),
  ],
)

/** Where jobs can be. Like `department`, with an address for search engines. */
export const location = pgTable(
  'location',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    name: text().notNull(),
    position: integer().notNull(),
    archived: boolean().notNull().default(false),
    // Street and number.
    address: text().notNull().default(''),
    postalCode: text().notNull().default(''),
    city: text().notNull().default(''),
    region: text().notNull().default(''),
    // ISO 3166, see lib/countries.ts.
    countryCode: text().notNull().default(''),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('location_organization_id_name_index').on(
      table.organizationId,
      sql`lower(${table.name})`,
    ),
  ],
)

export const job = pgTable(
  'job',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    title: text().notNull(),
    // Set when the job is first published, then never changed.
    slug: text(),
    // No cascade: one in use cannot be deleted, only archived.
    departmentId: uuid().references(() => department.id),
    locationId: uuid().references(() => location.id),
    workplaceType: text({ enum: keysOf(workplaceTypes) }).notNull(),
    employmentType: text({ enum: keysOf(employmentTypes) }).notNull(),
    experienceLevel: text({ enum: keysOf(experienceLevels) }),
    // Sanitised HTML, see server/sanitize.ts.
    description: text().notNull().default(''),
    salaryMin: integer(),
    salaryMax: integer(),
    salaryCurrency: text().notNull(),
    salaryPeriod: text({ enum: keysOf(salaryPeriods) }).notNull(),
    status: text({ enum: keysOf(jobStatuses) })
      .notNull()
      .default('draft'),
    // An unlisted job works by its link, but is not in any public list.
    visibility: text({ enum: keysOf(jobVisibilities) })
      .notNull()
      .default('public'),
    publishedAt: timestamp({ withTimezone: true }),
    // When the job closes by itself, and the zone that was entered in. Both or
    // neither.
    closesAt: timestamp({ withTimezone: true }),
    closesAtTimeZone: text(),
    createdBy: uuid().references(() => user.id, { onDelete: 'set null' }),
    formFields: jsonb()
      .$type<FormSettings>()
      .notNull()
      .default(defaultFormSettings),
    // Sent to whoever applies. Empty: the standard "Application received". No
    // cascade: one in use cannot be deleted.
    confirmationTemplateId: uuid().references(() => emailTemplate.id),
    // Whether its page shows sections of its own, not those of the careers page.
    hasOwnSections: boolean().notNull().default(false),
    // The one that every new organization starts with, see db/sample-job.ts.
    isSample: boolean().notNull().default(false),
    ...timestamps,
  },
  (table) => [
    uniqueIndex().on(table.organizationId, table.slug),
    index().on(table.departmentId),
    index().on(table.locationId),
    index().on(table.confirmationTemplateId),
  ],
)

const jobId = () =>
  uuid()
    .notNull()
    .references(() => job.id, { onDelete: 'cascade' })

/** The hiring team. Owners and admins see every job without being on it. */
export const jobMember = pgTable(
  'job_member',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    jobId: jobId(),
    userId: uuid()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: text({ enum: keysOf(jobRoles) }).notNull(),
    ...timestamps,
  },
  (table) => [
    uniqueIndex().on(table.jobId, table.userId),
    uniqueIndex('job_member_lead_index')
      .on(table.jobId)
      .where(sql`${table.role} = 'lead'`),
    index().on(table.organizationId, table.userId),
    index().on(table.userId),
  ],
)

/** How often the page of an open job was opened on a UTC day. Nothing here or
 * elsewhere may say by whom, or when exactly. */
export const jobViewDaily = pgTable(
  'job_view_daily',
  {
    organizationId: organizationId(),
    jobId: jobId(),
    day: date().notNull(),
    count: integer().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.jobId, table.day] }),
    index().on(table.organizationId, table.day),
  ],
)

export const stage = pgTable(
  'stage',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    jobId: jobId(),
    name: text().notNull(),
    position: integer().notNull(),
    kind: text({ enum: stageKinds }).notNull(),
    // The traits to look at, in order. A copy: those in `scorecard` can change.
    scorecard: text()
      .array()
      .notNull()
      .default(sql`'{}'`),
    // What a new interview starts with. Not a copy. No cascade: one in use cannot
    // be deleted, only archived.
    eventTemplateId: uuid().references(() => eventTemplate.id),
    ...timestamps,
  },
  (table) => [
    index().on(table.organizationId),
    index().on(table.jobId),
    index().on(table.eventTemplateId),
  ],
)

/** What a stage sends by itself to each candidate whom someone moves there. */
export const stageAutomation = pgTable(
  'stage_automation',
  {
    stageId: uuid()
      .primaryKey()
      .references(() => stage.id, { onDelete: 'cascade' }),
    organizationId: organizationId(),
    subject: text().notNull(),
    body: text().notNull(),
    // Whose name it carries, a user's id. Empty for whoever moves the candidate.
    // Not a reference, which would become empty when that account is deleted.
    sendAs: uuid(),
    delayMinutes: integer().$type<EmailDelay>().notNull(),
    active: boolean().notNull(),
    ...timestamps,
  },
  (table) => [index().on(table.organizationId)],
)

export const jobQuestion = pgTable(
  'job_question',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    jobId: jobId(),
    label: text().notNull(),
    type: text({ enum: keysOf(questionTypes) }).notNull(),
    options: text()
      .array()
      .notNull()
      .default(sql`'{}'`),
    required: boolean().notNull(),
    position: integer().notNull(),
    ...timestamps,
  },
  (table) => [index().on(table.organizationId), index().on(table.jobId)],
)

/** The parts that a company adds to its careers page or to one job's page, see
 * db/page-sections.ts. */
export const pageSection = pgTable(
  'page_section',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    // Empty for the careers page.
    jobId: uuid().references(() => job.id, { onDelete: 'cascade' }),
    type: text({ enum: keysOf(pageSections) }).notNull(),
    position: integer().notNull(),
    enabled: boolean().notNull(),
    // Depends on the type, see `sectionSchema`. Photos are ids of files.
    content: jsonb().notNull(),
    ...timestamps,
  },
  (table) => [
    unique()
      .on(table.organizationId, table.jobId, table.type)
      .nullsNotDistinct(),
    index().on(table.jobId),
  ],
)

/** Also those in Recently deleted, for what writes candidates, and for the few
 * places that must not overlook them. Everything else reads `candidate`. */
export const candidateTable = pgTable(
  'candidate',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    fullName: text().notNull(),
    email: text().notNull(),
    phone: text(),
    pronouns: text(),
    birthDate: date(),
    location: text(),
    address: text(),
    linkedinUrl: text(),
    githubUrl: text(),
    xUrl: text(),
    websiteUrl: text(),
    /** When they last agreed to be kept for future openings. */
    retentionConsentAt: timestamp({ withTimezone: true }),
    // Made up, and only in the sample job. In a real job, they are real.
    isSample: boolean().notNull().default(false),
    /** When they were added to the talent pool. Empty: they are not in it. */
    pooledAt: timestamp({ withTimezone: true }),
    pooledBy: uuid().references(() => user.id, { onDelete: 'set null' }),
    /** Since when they are in Recently deleted. Their applications have the same. */
    deletedAt: timestamp({ withTimezone: true }),
    // A user's id, or empty for the time limit. Not a reference, which would also
    // become empty when that account is deleted.
    deletedBy: uuid(),
    restoredAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('candidate_organization_id_email_index')
      .on(table.organizationId, sql`lower(${table.email})`)
      .where(sql`${table.deletedAt} is null`),
    index().on(table.organizationId, table.deletedAt),
    // For who sent an email, which can be a candidate of any organization.
    index('candidate_email_index').on(sql`lower(${table.email})`),
  ],
)

/** The candidates that exist for everyone: not those in Recently deleted. */
export const candidate = pgView('live_candidate').as(
  forViews
    .select()
    .from(candidateTable)
    .where(isNull(candidateTable.deletedAt)),
)

/** What a team remembers about people. Like `department`. */
export const tag = pgTable(
  'tag',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    name: text().notNull(),
    position: integer().notNull(),
    archived: boolean().notNull().default(false),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('tag_organization_id_name_index').on(
      table.organizationId,
      sql`lower(${table.name})`,
    ),
  ],
)

export const candidateTag = pgTable(
  'candidate_tag',
  {
    organizationId: organizationId(),
    candidateId: uuid()
      .notNull()
      .references(() => candidateTable.id, { onDelete: 'cascade' }),
    // No cascade: one in use cannot be deleted, only archived.
    tagId: uuid()
      .notNull()
      .references(() => tag.id),
  },
  (table) => [
    primaryKey({ columns: [table.candidateId, table.tagId] }),
    index().on(table.tagId),
    index().on(table.organizationId),
  ],
)

export const file = pgTable(
  'file',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    storageKey: text().notNull(),
    originalName: text().notNull(),
    mimeType: text().notNull(),
    sizeBytes: integer().notNull(),
    // Empty for files that candidates upload.
    uploadedBy: uuid().references(() => user.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (table) => [index().on(table.organizationId)],
)

/** What the team can choose from when it rejects someone. */
export const rejectionReason = pgTable(
  'rejection_reason',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    name: text().notNull(),
    // Among the reasons that are not archived.
    position: integer().notNull(),
    // Not offered any more, but still shown where it was used.
    archived: boolean().notNull().default(false),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('rejection_reason_organization_id_name_index').on(
      table.organizationId,
      sql`lower(${table.name})`,
    ),
  ],
)

/** What a team looks at in a stage. The default stages point to one. */
export const scorecard = pgTable(
  'scorecard',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    name: text().notNull(),
    // In order. Without any, it is not offered yet.
    traits: text()
      .array()
      .notNull()
      .default(sql`'{}'`),
    position: integer().notNull(),
    archived: boolean().notNull().default(false),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('scorecard_organization_id_name_index').on(
      table.organizationId,
      sql`lower(${table.name})`,
    ),
  ],
)

/** What an interview starts with. Stages and default stages point to one. */
export const eventTemplate = pgTable(
  'event_template',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    name: text().notNull(),
    durationMinutes: integer().notNull().default(60),
    locationType: text({ enum: keysOf(locationTypes) })
      .notNull()
      .default('video'),
    // The link, number or address.
    location: text().notNull().default(''),
    instructions: text().notNull().default(''),
    includeCandidate: boolean().notNull().default(true),
    position: integer().notNull(),
    archived: boolean().notNull().default(false),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('event_template_organization_id_name_index').on(
      table.organizationId,
      sql`lower(${table.name})`,
    ),
  ],
)

/** Where candidates come from. */
export const source = pgTable(
  'source',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    name: text().notNull(),
    // Set for the sources of the careers page and the widget, which the team
    // cannot choose, archive or delete.
    system: text({ enum: keysOf(systemSources) }),
    // Among the active sources of the team, or among the system sources.
    position: integer().notNull().default(0),
    // Not offered any more, but still shown where it was used.
    archived: boolean().notNull().default(false),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('source_organization_id_name_index').on(
      table.organizationId,
      sql`lower(${table.name})`,
    ),
  ],
)

/** Also those of candidates in Recently deleted, see `candidateTable`. */
export const applicationTable = pgTable(
  'application',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    jobId: jobId(),
    candidateId: uuid()
      .notNull()
      .references(() => candidateTable.id, { onDelete: 'cascade' }),
    // No cascade: a stage with applications cannot be deleted by accident.
    stageId: uuid()
      .notNull()
      .references(() => stage.id),
    // While not rejected or withdrawn, "hired" in the Hired stage and "active"
    // everywhere else. See db/applications.ts.
    status: text({ enum: keysOf(applicationStatuses) })
      .notNull()
      .default('active'),
    // No cascade: a reason in use cannot be deleted, only archived.
    rejectedReasonId: uuid().references(() => rejectionReason.id),
    /** What the team typed when rejecting, on its own or next to the reason. */
    rejectedDetails: text(),
    origin: text({ enum: keysOf(applicationOrigins) }).notNull(),
    // Empty: added by the team, without saying where from. No cascade: a source
    // in use cannot be deleted, only archived.
    sourceId: uuid().references(() => source.id),
    resumeFileId: uuid().references(() => file.id, { onDelete: 'set null' }),
    coverLetter: text(),
    consentGivenAt: timestamp({ withTimezone: true }),
    /** In the address that candidates answer to. Made for the first email. */
    replyToken: text(),
    appliedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** That of the candidate. Here too, so that whoever waited to lock an
     * application finds nothing once it is deleted. */
    deletedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex().on(table.jobId, table.candidateId),
    index().on(table.organizationId),
    index().on(table.candidateId),
    index().on(table.stageId),
    index().on(table.resumeFileId),
    index().on(table.rejectedReasonId),
    index().on(table.sourceId),
    // Only part of the rows: with all of them, setting a token would wait for
    // everything that is being added to the application, and could deadlock.
    uniqueIndex()
      .on(table.replyToken)
      .where(sql`${table.replyToken} is not null`),
  ],
)

/** The applications that exist for everyone, like `candidate`. */
export const application = pgView('live_application').as(
  forViews
    .select()
    .from(applicationTable)
    .where(isNull(applicationTable.deletedAt)),
)

const applicationId = () =>
  uuid()
    .notNull()
    .references(() => applicationTable.id, { onDelete: 'cascade' })

export const applicationAnswer = pgTable(
  'application_answer',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    applicationId: applicationId(),
    questionId: uuid()
      .notNull()
      .references(() => jobQuestion.id, { onDelete: 'cascade' }),
    value: text().notNull(),
    ...timestamps,
  },
  (table) => [
    uniqueIndex().on(table.applicationId, table.questionId),
    index().on(table.organizationId),
    index().on(table.questionId),
  ],
)

/** The timeline of an application. Rows are only ever added. */
export const activity = pgTable(
  'activity',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    applicationId: applicationId(),
    // Empty when the candidate or the system did it.
    actorId: uuid().references(() => user.id, { onDelete: 'set null' }),
    type: text({ enum: activityTypes }).notNull(),
    data: jsonb().$type<ActivityData>().notNull().default({}),
    ...timestamps,
  },
  (table) => [
    index().on(table.organizationId),
    index().on(table.applicationId),
  ],
)

export const note = pgTable(
  'note',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    applicationId: applicationId(),
    authorId: uuid().references(() => user.id, { onDelete: 'set null' }),
    body: text().notNull(),
    /** Only for its author and who has the right `seePrivateNotes`. */
    isPrivate: boolean().notNull().default(false),
    /** Who was told about a mention that is still in the text, so that sharing
     * the note again does not do it twice. Also who has turned that off, and who
     * did not get the email because it was stopped: see `tellMentioned`. */
    emailedIds: uuid().array().notNull().default([]),
    ...timestamps,
  },
  (table) => [
    index().on(table.organizationId),
    index().on(table.applicationId),
  ],
)

export const review = pgTable(
  'review',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    applicationId: applicationId(),
    // Empty once the stage is deleted. Only submitted reviews are left then.
    stageId: uuid().references(() => stage.id, { onDelete: 'set null' }),
    /** For after that. Until then, the stage itself has the current name. */
    stageName: text().notNull(),
    authorId: uuid().references(() => user.id, { onDelete: 'set null' }),
    // See `verdicts` in lib/application.ts. Only a draft can be without one.
    verdict: integer().$type<Verdict>(),
    takeaways: text().notNull().default(''),
    // Of the traits that got stars or a note.
    ratings: jsonb().$type<Rating[]>().notNull().default([]),
    /** The one that the author chose from the settings, as it was then. Empty for
     * that of the stage. */
    scorecard: jsonb().$type<ChosenScorecard>(),
    /** Only the author ever gets a draft. */
    status: text({ enum: ['draft', 'submitted'] })
      .notNull()
      .default('draft'),
    submittedAt: timestamp({ withTimezone: true }),
    /** Whether it was changed after it was submitted. */
    isEdited: boolean().notNull().default(false),
    ...timestamps,
  },
  (table) => [
    uniqueIndex().on(table.applicationId, table.stageId, table.authorId),
    index().on(table.organizationId),
    index().on(table.stageId),
  ],
)

/** Who sees the reviews of a stage without having submitted one. */
export const reviewSkip = pgTable(
  'review_skip',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    applicationId: applicationId(),
    stageId: uuid()
      .notNull()
      .references(() => stage.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex().on(table.applicationId, table.stageId, table.userId),
    index().on(table.organizationId),
    index().on(table.stageId),
  ],
)

export const interview = pgTable(
  'interview',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    applicationId: applicationId(),
    startsAt: timestamp({ withTimezone: true }).notNull(),
    durationMinutes: integer().notNull(),
    // The zone the time was entered in.
    timeZone: text().notNull(),
    locationType: text({ enum: keysOf(locationTypes) })
      .notNull()
      .default('video'),
    // The link, number or address.
    locationOrLink: text().notNull().default(''),
    // For the candidate and the interviewers. The notes are for the team.
    instructions: text().notNull().default(''),
    // False: only for the team, and the candidate never hears of it.
    includeCandidate: boolean().notNull().default(true),
    notes: text().notNull().default(''),
    status: text({ enum: keysOf(interviewStatuses) })
      .notNull()
      .default('scheduled'),
    createdBy: uuid().references(() => user.id, { onDelete: 'set null' }),
    // How many versions of the calendar invitation were sent. 0: not invited.
    invitesSent: integer().notNull().default(0),
    /** What the candidate answered for this time, see db/rsvp.ts. */
    candidateRsvp: text({ enum: candidateRsvps }).notNull().default('pending'),
    /** When. Empty while it is pending. */
    candidateRsvpAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    index().on(table.organizationId),
    index().on(table.applicationId),
  ],
)

export const interviewInterviewer = pgTable(
  'interview_interviewer',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    interviewId: uuid()
      .notNull()
      .references(() => interview.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex().on(table.interviewId, table.userId),
    index().on(table.organizationId),
    index().on(table.userId),
  ],
)

/** The secret link with which a person's calendar reads their interviews, in all
 * their organizations. */
export const calendarFeed = pgTable('calendar_feed', {
  userId: uuid()
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  /** Of the token in the link, which is not stored. */
  tokenHash: text().notNull().unique(),
  createdAt: timestamp({ withTimezone: true }).notNull(),
})

export const emailTemplate = pgTable(
  'email_template',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    name: text().notNull(),
    subject: text().notNull(),
    body: text().notNull(),
    kind: text({ enum: keysOf(templateKinds) }).notNull(),
    ...timestamps,
  },
  (table) => [index().on(table.organizationId)],
)

export const emailTemplateFile = pgTable(
  'email_template_file',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    // Empty for a day after the file was taken out of the template, or the
    // template was deleted: see `deleteLeftoverFiles`.
    templateId: uuid().references(() => emailTemplate.id, {
      onDelete: 'set null',
    }),
    fileId: uuid()
      .notNull()
      .references(() => file.id, { onDelete: 'cascade' }),
    // Within the template.
    position: integer().notNull(),
    ...timestamps,
  },
  (table) => [
    index().on(table.organizationId),
    index().on(table.templateId),
    index().on(table.fileId),
  ],
)

/** Emails about applications. Account emails are not recorded. */
export const emailMessage = pgTable(
  'email_message',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    // Empty for daily emails, which are about several applications, and while
    // `candidateId` is set.
    applicationId: uuid().references(() => applicationTable.id, {
      onDelete: 'cascade',
    }),
    // Only while a received email is under "Needs review": whose address it came
    // from. Not the address alone, which can change before they are deleted.
    candidateId: uuid().references(() => candidateTable.id, {
      onDelete: 'cascade',
    }),
    // Set for invitations, so that a newer one can replace those still waiting.
    interviewId: uuid().references(() => interview.id, {
      onDelete: 'set null',
    }),
    // Set for mentions, so that those still waiting can be stopped when the note
    // becomes private.
    noteId: uuid().references(() => note.id, { onDelete: 'set null' }),
    // Empty when HirePug sent it by itself.
    sentBy: uuid().references(() => user.id, { onDelete: 'set null' }),
    // Whose name it carries. Empty when that is the sender's own.
    sendAs: uuid().references(() => user.id, { onDelete: 'set null' }),
    // Set for the automatic email of a stage. Not a reference: it stays when that
    // stage is deleted.
    automaticStageId: uuid(),
    /** `in` for an answer from a candidate, which has no status of its own. */
    direction: text({ enum: ['out', 'in'] })
      .notNull()
      .default('out'),
    // The timeline shows these and the answers. The others went to the team.
    toCandidate: boolean().notNull().default(false),
    to: text().notNull(),
    subject: text().notNull(),
    body: text().notNull(),
    /** The header of that name. Empty if HirePug set none, and the provider's
     * own id for an answer without one. */
    messageId: text(),
    // These are for answers only.
    inReplyTo: text(),
    fromAddress: text(),
    fromName: text(),
    /** When someone on the team first saw it. Empty while it is unread. */
    readAt: timestamp({ withTimezone: true }),
    /** When it goes or was to go, for emails that someone scheduled. */
    scheduledFor: timestamp({ withTimezone: true }),
    // Only while it is scheduled. The subject and the body are filled in.
    draft: jsonb().$type<EmailDraft>(),
    unsentReason: text({ enum: unsentReasons }),
    // The days until candidates are deleted start at the `updatedAt` of an email
    // that was sent, so nothing else may change one later.
    status: text({
      enum: ['queued', 'sent', 'failed', 'replaced', ...unsentStatuses],
    })
      .notNull()
      .default('queued'),
    error: text(),
    ...timestamps,
  },
  (table) => [
    index().on(table.organizationId),
    index().on(table.applicationId),
    index().on(table.candidateId),
    index().on(table.interviewId),
    index().on(table.noteId),
    // The id first: answers are matched by it alone.
    uniqueIndex().on(table.messageId, table.organizationId),
  ],
)

/** The files of an email to or from a candidate. Of an answer also those that
 * were not saved. */
export const emailAttachment = pgTable(
  'email_attachment',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    emailMessageId: uuid()
      .notNull()
      .references(() => emailMessage.id, { onDelete: 'cascade' }),
    // Empty when it was not saved.
    fileId: uuid().references(() => file.id, { onDelete: 'set null' }),
    /** HirePug could not get or store it. Otherwise, one that was not saved was
     * refused. */
    notFetched: boolean().notNull().default(false),
    name: text().notNull(),
    // Within the email.
    position: integer().notNull(),
    ...timestamps,
  },
  (table) => [
    index().on(table.organizationId),
    index().on(table.emailMessageId),
    index().on(table.fileId),
  ],
)

/** What someone on the team is told about in HirePug. Without a name or a text, and
 * without the job, which an application never changes: they are looked up when it
 * is shown. */
export const notification = pgTable(
  'notification',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    userId: uuid()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    type: text({
      enum: [
        'application',
        'answer',
        'mention',
        'interview_accepted',
        'interview_declined',
      ],
    }).notNull(),
    applicationId: applicationId(),
    /** The note with a mention. */
    noteId: uuid().references(() => note.id, { onDelete: 'cascade' }),
    /** The answer. */
    emailMessageId: uuid().references(() => emailMessage.id, {
      onDelete: 'cascade',
    }),
    readAt: timestamp({ withTimezone: true }),
    // In milliseconds, as in the browser, which asks for those before one.
    createdAt: timestamp({ withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index().on(table.organizationId, table.userId, table.createdAt, table.id),
    // Every open tab counts these once a minute.
    index('notification_unread_index')
      .on(table.userId, table.organizationId)
      .where(sql`${table.readAt} is null`),
    index().on(table.userId),
    index().on(table.applicationId),
    index().on(table.emailMessageId),
    uniqueIndex().on(table.noteId, table.userId),
  ],
)

/** An address of a company's own that hears what happens to applications. */
export const webhookEndpoint = pgTable(
  'webhook_endpoint',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    url: text().notNull(),
    /** Signs each request. Shown once, and never returned after that. */
    secret: text().notNull(),
    events: text({ enum: keysOf(webhookEvents) })
      .array()
      .notNull(),
    active: boolean().notNull().default(true),
    createdBy: uuid().references(() => user.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (table) => [index().on(table.organizationId)],
)

/** The address of its own that a company claims for its careers page. */
export const customDomain = pgTable(
  'custom_domain',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId().unique(),
    hostname: text().notNull(),
    /** In the TXT record, which proves that the domain is this company's. */
    code: text().notNull(),
    status: text({ enum: domainStatuses }).notNull().default('pending'),
    /** Empty unless it is verified now. */
    verifiedAt: timestamp({ withTimezone: true }),
    lastCheckedAt: timestamp({ withTimezone: true }),
    /** Since when the records of a verified domain are missing. */
    failingSince: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    index().on(table.hostname),
    // Several companies can claim it, and one can have it.
    uniqueIndex('custom_domain_verified_hostname_index')
      .on(table.hostname)
      .where(sql`${table.status} = 'verified'`),
  ],
)

/** What owners can look up later. Never contains anything about candidates. */
export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: organizationId(),
    // Empty when HirePug did it by itself.
    actorId: uuid().references(() => user.id, { onDelete: 'set null' }),
    type: text({ enum: auditTypes }).notNull(),
    data: jsonb().$type<AuditData>().notNull().default({}),
    ...timestamps,
  },
  (table) => [index().on(table.organizationId, table.createdAt)],
)

/** Recent submissions per IP address, see db/rate-limit.ts. */
export const applicationAttempt = pgTable(
  'application_attempt',
  {
    id: uuid().primaryKey().defaultRandom(),
    ip: text().notNull(),
    ...timestamps,
  },
  (table) => [index().on(table.ip), index().on(table.createdAt)],
)

/** HirePug Cloud's plan for an organization. Only used with BILLING_ENABLED. */
export const subscription = pgTable('subscription', {
  id: uuid().primaryKey().defaultRandom(),
  organizationId: organizationId().unique(),
  plan: text({ enum: planIds }).notNull(),
  interval: text({ enum: intervals }).notNull().default('monthly'),
  status: text({ enum: ['trialing', 'active', 'past_due', 'canceled'] })
    .notNull()
    .default('trialing'),
  trialEndsAt: timestamp({ withTimezone: true }).notNull(),
  currentPeriodEnd: timestamp({ withTimezone: true }),
  provider: text({ enum: ['creem', 'fake'] }),
  providerCustomerId: text(),
  providerSubscriptionId: text().unique(),
  // When the provider created it. The newest one that was paid for is the plan.
  providerCreatedAt: timestamp({ withTimezone: true }),
  // Whether an event ever said that it runs, which proves that it was paid for.
  hasRun: boolean().notNull().default(false),
  // When the newest event that changed this row happened, so an older event
  // that arrives late cannot undo a newer one.
  lastEventAt: timestamp({ withTimezone: true }),
  ...timestamps,
})

/** How many emails to candidates an organization has queued on a UTC day. Only
 * used with BILLING_ENABLED. */
export const emailCount = pgTable(
  'email_count',
  {
    organizationId: organizationId(),
    day: date().notNull(),
    count: integer().notNull(),
    ...timestamps,
  },
  (table) => [primaryKey({ columns: [table.organizationId, table.day] })],
)

/** What a form for emails to candidates has sent, so that pressing "Send" again
 * after a lost answer does not send it twice. See `sendOnce` in db/emails.ts. */
export const emailRequest = pgTable(
  'email_request',
  {
    /** A hash of who asked, for whom, and the random id of the form. */
    id: text().primaryKey(),
    organizationId: organizationId(),
    userId: uuid()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** A hash of the email and that random id, which is not kept. */
    version: text().notNull(),
    // What came of it, to say it again.
    queued: integer().notNull(),
    /** Of the applications that the daily limit left out. */
    notSent: uuid().array().notNull(),
    isScheduled: boolean().notNull(),
    ...timestamps,
  },
  (table) => [index().on(table.organizationId), index().on(table.userId)],
)

/**
 * Subscriptions that are not an organization's plan, because another one was
 * paid for. Kept to end them with the provider, to recognise later events
 * about them, and to tell the owners.
 */
export const replacedSubscription = pgTable(
  'replaced_subscription',
  {
    /** The provider's id. */
    id: text().primaryKey(),
    organizationId: organizationId(),
    plan: text({ enum: planIds }).notNull(),
    interval: text({ enum: intervals }).notNull(),
    /** Whether it could still charge then. Only then are the owners told. */
    wasRunning: boolean().notNull(),
    /** Empty until the provider confirms that it has ended. */
    canceledAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (table) => [index().on(table.organizationId)],
)

/**
 * Organizations deleted with BILLING_ENABLED, so that a plan that is paid for
 * afterwards can be canceled. Only the id, and no reference: the organization
 * is gone.
 */
export const deletedOrganization = pgTable('deleted_organization', {
  id: uuid().primaryKey(),
})

/** Webhook events already handled, so a repeated delivery changes nothing. */
export const billingEvent = pgTable('billing_event', {
  id: text().primaryKey(),
  ...timestamps,
})
