import { employmentTypes, workplaceTypes } from '#/lib/jobs.ts'
import type { JobInput } from '#/lib/jobs.ts'

/** A job's facts in one line, such as "Design, Lisbon, on-site, internship". */
export function jobFacts(
  job: { department: string; location: string } & Pick<
    JobInput,
    'workplaceType' | 'employmentType'
  >,
): string {
  // "Remote, remote" says nothing new.
  const saidRemote =
    job.workplaceType === 'remote' && /remote/i.test(job.location)
  const line = [
    job.department,
    job.location,
    saidRemote ? '' : workplaceTypes[job.workplaceType].toLowerCase(),
    employmentTypes[job.employmentType].toLowerCase(),
  ]
    .filter(Boolean)
    .join(', ')
  return line.charAt(0).toUpperCase() + line.slice(1)
}
