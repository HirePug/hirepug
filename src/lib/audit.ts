import type { RetentionPeriods } from '#/lib/schemas.ts'

export const auditTypes = [
  'signed_in',
  'sign_in_failed',
  'two_factor_required',
  'two_factor_not_required',
  'role_changed',
  'member_removed',
  'csv_exported',
  'candidate_exported',
  'candidate_deleted',
  'candidates_expired',
  'candidate_restored',
  'candidate_purged',
  'candidates_purged',
  'retention_changed',
  'domain_added',
  'domain_removed',
  'domain_verified',
  'domain_lapsed',
] as const
export type AuditType = (typeof auditTypes)[number]

/** The filters of the audit log, each with the types it shows. */
export const auditGroups = {
  'Sign-ins': [
    'signed_in',
    'sign_in_failed',
    'two_factor_required',
    'two_factor_not_required',
  ],
  'Role changes': ['role_changed', 'member_removed'],
  Deletions: [
    'candidate_deleted',
    'candidates_expired',
    'candidate_restored',
    'candidate_purged',
    'candidates_purged',
    'retention_changed',
  ],
  Exports: ['csv_exported', 'candidate_exported'],
  'Careers domain': [
    'domain_added',
    'domain_removed',
    'domain_verified',
    'domain_lapsed',
  ],
} satisfies Record<string, AuditType[]>
export type AuditGroup = keyof typeof auditGroups

export const auditGroupOf = (type: AuditType) =>
  (Object.keys(auditGroups) as AuditGroup[]).find((group) =>
    (auditGroups[group] as AuditType[]).includes(type),
  )!

/** Must not name or identify candidates: entries stay when they are deleted. */
export type AuditData = {
  /** A team member's name. */
  member?: string
  /** Their user id, to count failed sign-ins on one entry. */
  memberId?: string
  from?: string | RetentionPeriods | null
  to?: string | RetentionPeriods | null
  /** What a CSV file contains. */
  kind?: 'applications' | 'candidates'
  /** The title of the job that a CSV file is limited to. */
  job?: string
  filtered?: boolean
  count?: number
  /** The hostname of a careers domain. */
  domain?: string
}

const limits = (value: AuditData['from']) =>
  value && typeof value === 'object'
    ? `${value.withConsent} days with consent and ${value.withoutConsent} days without`
    : 'no limit'

const roleNames: Record<string, string> = {
  owner: 'an owner',
  admin: 'an admin',
  member: 'a member',
}

/** What happened, for a list where the person is in another column. */
export function describeAudit(
  type: AuditType,
  { member, from, to, kind, job, filtered, count, domain }: AuditData,
): string {
  switch (type) {
    case 'signed_in':
      return 'Signed in'
    case 'sign_in_failed':
      return `Failed to sign in as ${member}${count && count > 1 ? `, ${count} times` : ''}`
    case 'two_factor_required':
      return 'Required two-factor sign-in'
    case 'two_factor_not_required':
      return 'Stopped requiring two-factor sign-in'
    case 'role_changed':
      return `Made ${member} ${roleNames[String(to)] ?? to}`
    case 'member_removed':
      return `Removed ${member} from the team`
    case 'csv_exported':
      return [
        'Exported',
        count,
        count === 1 ? kind?.replace(/s$/, '') : kind,
        job && `from ${job}`,
        filtered && 'with filters',
        'as CSV',
      ]
        .filter(Boolean)
        .join(' ')
    case 'candidate_exported':
      return 'Downloaded the data of a candidate'
    case 'candidate_deleted':
      return 'Deleted 1 candidate'
    case 'candidates_expired':
      return `Deleted ${count} ${count === 1 ? 'candidate' : 'candidates'} automatically`
    case 'candidate_restored':
      return 'Restored 1 candidate'
    case 'candidate_purged':
      return 'Permanently deleted 1 candidate'
    case 'candidates_purged':
      return `Permanently deleted ${count} ${count === 1 ? 'candidate' : 'candidates'} automatically`
    case 'retention_changed':
      return `Changed the time limits for candidates from ${limits(from)} to ${limits(to)}`
    case 'domain_added':
      return `Added the careers domain ${domain}`
    case 'domain_removed':
      return `Removed the careers domain ${domain}`
    case 'domain_verified':
      return `Verified the careers domain ${domain}`
    case 'domain_lapsed':
      return `The careers domain ${domain} is no longer verified`
  }
}
