import { isDeepStrictEqual } from 'node:util'
import { and, asc, eq, or, sql } from 'drizzle-orm'
import type { z } from 'zod'
import { scorecardGone, stageGone } from '#/lib/application.ts'
import type {
  Rating,
  reviewDraftSchema,
  reviewSchema,
} from '#/lib/application.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { record } from '#/server/db/feedback.ts'
import { holdApplication } from '#/server/db/inbound.ts'
import { checkApplication, seesApplication } from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import {
  application,
  review,
  reviewSkip,
  scorecard,
  stage,
  user,
} from '#/server/db/schema.ts'

// Reviews of a candidate, one per person and stage. Nobody gets those of others,
// or who wrote them, before they submitted their own or skipped it: also not
// owners and admins. As everywhere, the viewer comes from the caller's verified
// membership.

/** What everyone has submitted for an application, the oldest first, and the
 * viewer's own drafts. `isHidden` is for what the viewer may not read yet, which
 * must not reach them. */
export async function findReviews(
  viewer: Viewer,
  applicationId: string,
  db: Tx | ReturnType<typeof getDb> = getDb(),
) {
  const rows = await db
    .select({
      id: review.id,
      stageId: review.stageId,
      stageName: review.stageName,
      currentName: stage.name,
      authorId: review.authorId,
      author: user.name,
      verdict: review.verdict,
      takeaways: review.takeaways,
      ratings: review.ratings,
      scorecard: review.scorecard,
      status: review.status,
      submittedAt: review.submittedAt,
      isEdited: review.isEdited,
      updatedAt: review.updatedAt,
      skipId: reviewSkip.id,
    })
    .from(review)
    .leftJoin(stage, eq(stage.id, review.stageId))
    .leftJoin(user, eq(user.id, review.authorId))
    .leftJoin(
      reviewSkip,
      and(
        eq(reviewSkip.applicationId, review.applicationId),
        eq(reviewSkip.stageId, review.stageId),
        eq(reviewSkip.userId, viewer.userId),
      ),
    )
    .where(
      and(
        eq(review.organizationId, viewer.orgId),
        eq(review.applicationId, applicationId),
        seesApplication(viewer, review.applicationId),
        or(eq(review.status, 'submitted'), eq(review.authorId, viewer.userId)),
      ),
    )
    .orderBy(asc(review.submittedAt), asc(review.id))
  const isOwn = ({ authorId }: { authorId: string | null }) =>
    authorId === viewer.userId
  const submittedFor = rows
    .filter((row) => isOwn(row) && row.status === 'submitted')
    .map((row) => row.stageId)
  return rows.map(({ currentName, skipId, ...row }) => ({
    ...row,
    stageName: currentName ?? row.stageName,
    isOwn: isOwn(row),
    isHidden:
      !isOwn(row) &&
      // Nobody can review a deleted stage any more, so everyone reads those.
      row.stageId !== null &&
      skipId === null &&
      !submittedFor.includes(row.stageId),
  }))
}

type Review = Awaited<ReturnType<typeof findReviews>>[number]

/** The reviews that the viewer gets, by stage, in no order of the stages. */
export async function listReviews(
  viewer: Viewer,
  applicationId: string,
  db?: Tx,
) {
  const stages = new Map<string, Review[]>()
  for (const row of await findReviews(viewer, applicationId, db)) {
    const key = row.stageId ?? `deleted ${row.stageName}`
    stages.set(key, [...(stages.get(key) ?? []), row])
  }
  return [...stages.values()].map((rows) => {
    const { stageId, stageName } = rows[0]!
    const own = rows.find((row) => row.isOwn && stageId !== null)
    return {
      /** Null for a stage that was deleted. */
      stageId,
      stageName,
      /** What the viewer can change: a draft, or what they submitted. */
      own: own && {
        id: own.id,
        author: own.author,
        verdict: own.verdict,
        takeaways: own.takeaways,
        ratings: own.ratings,
        scorecard: own.scorecard,
        status: own.status,
        isEdited: own.isEdited,
        updatedAt: own.updatedAt,
      },
      hidden: rows.filter((row) => row.isHidden).length,
      others: rows
        .filter((row) => row !== own && !row.isHidden)
        .map(
          ({
            id,
            author,
            verdict,
            takeaways,
            ratings,
            scorecard: chosen,
            isEdited,
          }) => ({
            id,
            author,
            verdict,
            takeaways,
            ratings,
            scorecard: chosen,
            isEdited,
          }),
        ),
    }
  })
}

/** Fails unless the viewer can review the application for this stage of its job.
 * Both then stay until `tx` ends. Returns the name of the stage. */
async function holdStage(
  tx: Tx,
  viewer: Viewer,
  applicationId: string,
  stageId: string,
) {
  const jobId = await checkApplication(
    tx,
    viewer,
    applicationId,
    'seeCandidates',
  )
  // Before the stage, as when that is deleted. Or the two could deadlock.
  if (!(await holdApplication(tx, eq(application.id, applicationId)))) {
    throw new Error('This application does not exist.')
  }
  const [found] = await tx
    .select({ name: stage.name })
    .from(stage)
    .where(and(eq(stage.id, stageId), eq(stage.jobId, jobId)))
    .for('key share')
  if (!found) throw new Error(stageGone)
  return found.name
}

type Locked = { own: typeof review.$inferSelect; stageName: string }

/** Makes changes to the viewer's own review for a stage wait for each other, and
 * reads it. A new one is an empty draft. */
async function lockOwn(
  tx: Tx,
  viewer: Viewer,
  applicationId: string,
  stageId: string,
): Promise<Locked> {
  const stageName = await holdStage(tx, viewer, applicationId, stageId)
  await tx
    .insert(review)
    .values({
      organizationId: viewer.orgId,
      authorId: viewer.userId,
      applicationId,
      stageId,
      stageName,
    })
    .onConflictDoNothing()
  const [own] = await tx
    .select()
    .from(review)
    .where(
      and(
        eq(review.applicationId, applicationId),
        eq(review.stageId, stageId),
        eq(review.authorId, viewer.userId),
      ),
    )
    .for('update')
  // Emptied in another tab while this waited for it.
  if (!own) return lockOwn(tx, viewer, applicationId, stageId)
  return { own, stageName }
}

/** The scorecard for a review: that of its stage without an id. One that it has
 * already stays as it was when it was chosen. */
async function copyScorecard(
  tx: Tx,
  { orgId }: Viewer,
  { scorecard: current }: Locked['own'],
  id: string | null,
) {
  if (id === null) return null
  if (current?.id === id) return current
  const [found] = await tx
    .select({
      id: scorecard.id,
      name: scorecard.name,
      traits: scorecard.traits,
    })
    .from(scorecard)
    .where(
      and(
        eq(scorecard.id, id),
        eq(scorecard.organizationId, orgId),
        eq(scorecard.archived, false),
        sql`cardinality(${scorecard.traits}) > 0`,
      ),
    )
  if (!found) throw new Error(scorecardGone)
  return found
}

/** Saves a draft, or deletes it when it is empty: a scorecard alone does not
 * make one. `scorecardId` is for one that the viewer chose themselves. Changes nothing once the review
 * is submitted. Like the other changes, returns what the viewer can read after
 * it. */
export function saveDraft(
  viewer: Viewer,
  applicationId: string,
  stageId: string,
  input: z.output<typeof reviewDraftSchema>,
  scorecardId: string | null = null,
) {
  return getDb().transaction(async (tx) => {
    const { own } = await lockOwn(tx, viewer, applicationId, stageId)
    const isTheirs = eq(review.id, own.id)
    if (own.status === 'draft') {
      if (
        input.verdict === null &&
        !input.takeaways.trim() &&
        input.ratings.length === 0
      ) {
        await tx.delete(review).where(isTheirs)
      } else {
        const chosen = await copyScorecard(tx, viewer, own, scorecardId)
        await tx
          .update(review)
          .set({ ...input, scorecard: chosen })
          .where(isTheirs)
      }
    }
    return listReviews(viewer, applicationId, tx)
  })
}

/** Their order says nothing: that of the scorecard can have changed since. */
const inOrder = (ratings: Rating[]) =>
  [...ratings].sort((a, b) => (a.trait < b.trait ? -1 : 1))

/** Submits a review, or changes the one that is submitted, which keeps its
 * scorecard. */
export function saveReview(
  viewer: Viewer,
  applicationId: string,
  stageId: string,
  input: z.output<typeof reviewSchema>,
  scorecardId: string | null = null,
) {
  return getDb().transaction(async (tx) => {
    const { own, stageName } = await lockOwn(tx, viewer, applicationId, stageId)
    const isTheirs = eq(review.id, own.id)
    if (own.status === 'draft') {
      const chosen = await copyScorecard(tx, viewer, own, scorecardId)
      await tx
        .update(review)
        .set({
          ...input,
          scorecard: chosen,
          status: 'submitted',
          submittedAt: new Date(),
        })
        .where(isTheirs)
      await record(tx, viewer, applicationId, 'review_submitted', {
        stage: stageName,
      })
    } else if (
      own.verdict !== input.verdict ||
      own.takeaways !== input.takeaways ||
      !isDeepStrictEqual(inOrder(own.ratings), inOrder(input.ratings))
    ) {
      await tx
        .update(review)
        .set({ ...input, isEdited: true })
        .where(isTheirs)
    }
    return listReviews(viewer, applicationId, tx)
  })
}

/** Shows the viewer the reviews of a stage from now on. The timeline says so,
 * once. */
async function openReviews(
  tx: Tx,
  viewer: Viewer,
  applicationId: string,
  stageId: string,
  type: 'reviews_opened' | 'reviews_downloaded',
) {
  const stageName = await holdStage(tx, viewer, applicationId, stageId)
  const opened = await tx
    .insert(reviewSkip)
    .values({
      organizationId: viewer.orgId,
      userId: viewer.userId,
      applicationId,
      stageId,
    })
    .onConflictDoNothing()
    .returning({ id: reviewSkip.id })
  if (opened.length > 0) {
    await record(tx, viewer, applicationId, type, { stage: stageName })
  }
}

/** Shows the reviews of a stage to someone who has not submitted their own. Only
 * checks their rights when none are hidden from them. */
export function skipReview(
  viewer: Viewer,
  applicationId: string,
  stageId: string,
) {
  return getDb().transaction(async (tx) => {
    await holdStage(tx, viewer, applicationId, stageId)
    const found = await findReviews(viewer, applicationId, tx)
    if (found.some((row) => row.isHidden && row.stageId === stageId)) {
      await openReviews(tx, viewer, applicationId, stageId, 'reviews_opened')
    }
  })
}

/** Records that the viewer downloaded reviews that were hidden from them. */
export function recordDownload(
  viewer: Viewer,
  hidden: { applicationId: string; stageId: string }[],
) {
  return getDb().transaction(async (tx) => {
    // All of them before the first stage, see `holdStage`.
    for (const { applicationId } of hidden) {
      await holdApplication(tx, eq(application.id, applicationId))
    }
    for (const { applicationId, stageId } of hidden) {
      await openReviews(
        tx,
        viewer,
        applicationId,
        stageId,
        'reviews_downloaded',
      )
    }
  })
}
