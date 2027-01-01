import { parseArgs } from 'node:util'
import { hashPassword } from 'better-auth/crypto'
import { eq } from 'drizzle-orm'
import { newJob } from '#/components/job-form.tsx'
import { signInSchema } from '#/lib/schemas.ts'
import { getDb, getPool } from '#/server/db/client.ts'
import { createJob, listStages } from '#/server/db/jobs.ts'
import { listSources } from '#/server/db/sources.ts'
import { seedDemo } from '#/server/db/seed-demo.ts'
import {
  account,
  activity,
  applicationTable as application,
  candidateTable as candidate,
  job,
  member,
  organization,
  user,
} from '#/server/db/schema.ts'
import { getEnv } from '#/server/env.ts'

const LOGIN = { email: 'demo@example.com', password: 'demo-password' }
const JOBS = 10
const PER_JOB = 500

/** Adds an organization with 5,000 applications, to try HirePug under load. */
export async function seedLarge(): Promise<string> {
  const db = getDb()
  const [owner] = await db
    .insert(user)
    .values({ name: 'Demo Owner', email: LOGIN.email, emailVerified: true })
    .returning({ id: user.id })
  const userId = owner!.id
  await db.insert(account).values({
    userId,
    accountId: userId,
    providerId: 'credential',
    password: await hashPassword(LOGIN.password),
  })
  const [org] = await db
    .insert(organization)
    .values({ name: 'Large Demo', slug: 'large-demo' })
    .returning({ id: organization.id })
  const organizationId = org!.id
  await db.insert(member).values({ organizationId, userId, role: 'owner' })

  const viewer = { orgId: organizationId, userId, role: 'owner' }
  const [page, widget] = (await listSources(organizationId)).filter(
    (row) => row.system,
  )

  for (let n = 0; n < JOBS; n++) {
    const jobId = await createJob(viewer, {
      ...newJob,
      title: `Demo job ${n + 1}`,
      description: '<p>A job with many applicants.</p>',
    })
    await db
      .update(job)
      .set({
        status: 'open',
        slug: `demo-job-${n + 1}`,
        publishedAt: new Date(),
      })
      .where(eq(job.id, jobId))
    const stages = await listStages(viewer, jobId)
    const people = await db
      .insert(candidate)
      .values(
        Array.from({ length: PER_JOB }, (_, i) => ({
          organizationId,
          fullName: `Candidate ${n * PER_JOB + i + 1}`,
          email: `candidate-${n * PER_JOB + i + 1}@example.com`,
        })),
      )
      .returning({ id: candidate.id })
    // One every 17 hours, going back about a year.
    const ageOf = (i: number) => (i + 1) * 17 * 3_600_000
    const now = Date.now()
    const rows = await db
      .insert(application)
      .values(
        people.map((person, i) => {
          const stage = stages[i % stages.length]!
          const hired = stage.kind === 'hired'
          return {
            organizationId,
            jobId,
            candidateId: person.id,
            stageId: stage.id,
            status: hired ? 'hired' : i % 3 === 0 ? 'rejected' : 'active',
            origin: 'applied',
            sourceId: (i % 4 === 0 ? widget! : page!).id,
            appliedAt: new Date(now - ageOf(i)),
          } as const
        }),
      )
      .returning()
    await db.insert(activity).values(
      rows.flatMap((row, i) => {
        const reached = i % stages.length
        const age = ageOf(i)
        // Spread over at most 30 days, and never in the future.
        const gap = Math.min(age, 30 * 86_400_000) / (stages.length + 1)
        const entry = (
          step: number,
          rest: Pick<typeof activity.$inferInsert, 'type' | 'data'>,
        ) => ({
          organizationId,
          applicationId: row.id,
          actorId: step > 0 ? userId : null,
          createdAt: new Date(now - age + step * gap),
          ...rest,
        })
        const snapshot = (index: number) => {
          const { id, name, kind } = stages[index]!
          return { id, name, kind }
        }
        return [
          entry(0, {
            type: 'applied',
            data: {
              origin: row.origin,
              source: (row.sourceId === widget!.id ? widget! : page!).name,
            },
          }),
          ...Array.from({ length: reached }, (_, step) =>
            entry(step + 1, {
              type: 'moved',
              data: { from: snapshot(step), to: snapshot(step + 1) },
            }),
          ),
          ...(row.status === 'rejected'
            ? [entry(reached + 1, { type: 'rejected' })]
            : []),
        ]
      }),
    )
  }
  // Autovacuum may have just counted 0 rows, which makes the queries very slow.
  await db.execute('analyze')
  return organizationId
}

if (import.meta.main) {
  // The demo login, unless one is given: bun run db:seed --email=… --password=…
  const { values } = parseArgs({
    options: {
      large: { type: 'boolean' },
      email: { type: 'string', default: LOGIN.email },
      password: { type: 'string', default: LOGIN.password },
    },
  })
  if (new URL(getEnv().APP_URL).hostname !== 'localhost') {
    // Everyone knows the demo password.
    console.error('[db] demo data is only for APP_URL on localhost')
    process.exitCode = 1
  } else if (values.large) {
    await seedLarge()
    console.log(`[db] sign in with ${LOGIN.email} and ${LOGIN.password}`)
  } else {
    const login = signInSchema.parse(values)
    try {
      const { created } = await seedDemo(login)
      console.log(
        created
          ? `[db] sign in with ${login.email} and the password you chose`
          : `[db] added the demo company to ${login.email}. Their password is unchanged; switch companies in the sidebar.`,
      )
    } catch (error) {
      console.error(`[db] ${(error as Error).message}`)
      process.exitCode = 1
    }
  }
  await getPool().end()
}
