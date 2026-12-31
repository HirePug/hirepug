import { employmentTypes, workplaceTypes } from '#/lib/jobs.ts'
import type { JobInput } from '#/lib/jobs.ts'

/** A job's facts in one line, such as "Design, Lisbon, on-site, internship".
 * `without` is a fact that the heading above the job already says. */
export function jobFacts(
  job: { department: string; location: string } & Pick<
    JobInput,
    'workplaceType' | 'employmentType'
  >,
  without?: 'department' | 'location',
): string {
  // "Remote, remote" says nothing new.
  const saidRemote =
    job.workplaceType === 'remote' && /remote/i.test(job.location)
  const line = [
    without !== 'department' && job.department,
    without !== 'location' && job.location,
    !saidRemote && workplaceTypes[job.workplaceType].toLowerCase(),
    employmentTypes[job.employmentType].toLowerCase(),
  ]
    .filter(Boolean)
    .join(', ')
  return line.charAt(0).toUpperCase() + line.slice(1)
}
