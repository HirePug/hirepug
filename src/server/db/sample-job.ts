import { systemSources } from '#/lib/application.ts'
import { getDb } from '#/server/db/client.ts'
import { insertJob } from '#/server/db/jobs.ts'
import {
  activity,
  applicationTable as application,
  candidateTable as candidate,
} from '#/server/db/schema.ts'
import { listSources } from '#/server/db/sources.ts'

// The job that every new organization starts with, to look around before the
// first real one. `removeSampleData` in db/deletion.ts deletes it again.

const DAY = 86_400_000

const DESCRIPTION =
  '<p>You keep our office running, and you are the first person that visitors meet.</p><p>What you will do</p><ul><li><p>Welcome guests and new colleagues</p></li><li><p>Order what the team needs, and keep an eye on the budget</p></li><li><p>Plan team lunches and events</p></li></ul>'

/** `daysAgo` is when they applied or were added, then when they moved to each
 * next default stage. */
const people = [
  {
    fullName: 'Amara Okafor',
    source: systemSources.careers_page,
    daysAgo: [1.2],
    coverLetter:
      'For the last four years I ran the front desk of a busy dental practice. I like it when a day has a plan, and I stay calm when it changes.',
  },
  {
    fullName: 'Liam Weber',
    source: systemSources.embed,
    daysAgo: [4.6],
    coverLetter:
      'I organize events for a living, and I would like to do it for one team that I know well. I can start next month.',
  },
  {
    fullName: 'Sofia Rossi',
    source: 'LinkedIn',
    daysAgo: [9.3, 7.1, 3.4],
  },
  {
    fullName: 'Kenji Tanaka',
    source: 'Referral',
    daysAgo: [13.2, 11.4, 8.2, 2.3],
  },
]

/** Makes the sample job, with the person who created the organization as its
 * lead. Nothing is emailed. */
export async function createSampleJob(orgId: string, userId: string) {
  const sources = await listSources(orgId)
  const now = Date.now()
  await getDb().transaction(async (tx) => {
    const { jobId, stages } = await insertJob(
      tx,
      { orgId, userId, role: 'owner' },
      {
        title: 'Sample job: Office Manager',
        description: DESCRIPTION,
        workplaceType: 'onsite',
        employmentType: 'full_time',
        salaryCurrency: 'USD',
        salaryPeriod: 'year',
        isSample: true,
        createdAt: new Date(now - 14 * DAY),
      },
    )
    for (const { fullName, source: name, daysAgo, coverLetter } of people) {
      const times = daysAgo.map((days) => new Date(now - days * DAY))
      const appliedAt = times[0]!
      // Only those who applied have a cover letter.
      const applied = coverLetter !== undefined
      const origin = applied ? 'applied' : 'sourced'
      const [person] = await tx
        .insert(candidate)
        .values({
          organizationId: orgId,
          fullName,
          email: `${fullName.toLowerCase().replace(' ', '.')}@example.com`,
          isSample: true,
          createdAt: appliedAt,
        })
        .returning({ id: candidate.id })
      const [added] = await tx
        .insert(application)
        .values({
          organizationId: orgId,
          jobId,
          candidateId: person!.id,
          stageId: stages[times.length - 1]!.id,
          origin,
          sourceId: sources.find((row) => row.name === name)!.id,
          coverLetter,
          consentGivenAt: applied ? appliedAt : null,
          appliedAt,
          // Before anyone joined, so it is in nobody's daily email.
          createdAt: appliedAt,
        })
        .returning({ id: application.id })
      await tx.insert(activity).values(
        times.map((createdAt, step) => ({
          organizationId: orgId,
          applicationId: added!.id,
          createdAt,
          ...(step === 0
            ? {
                actorId: applied ? null : userId,
                type: 'applied' as const,
                data: { origin, source: name } as const,
              }
            : {
                actorId: userId,
                type: 'moved' as const,
                data: { from: stages[step - 1]!, to: stages[step]! },
              }),
        })),
      )
    }
  })
}
