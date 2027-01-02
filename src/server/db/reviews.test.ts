import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { and, eq, inArray } from 'drizzle-orm'
import { beforeEach, expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import {
  reviewDraftSchema,
  reviewSchema,
  scorecardGone,
  stageGone,
} from '#/lib/application.ts'
import type { Rating } from '#/lib/application.ts'
import { roleRefused, scorecardChanged } from '#/lib/jobs.ts'
import type { JobRole } from '#/lib/jobs.ts'
import { exportCandidate } from '#/server/candidate-export.ts'
import * as applications from '#/server/db/applications.ts'
import { getDb } from '#/server/db/client.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import * as jobs from '#/server/db/jobs.ts'
import { findMembership } from '#/server/db/organizations.ts'
import {
  listReviews,
  saveDraft,
  saveReview,
  skipReview,
} from '#/server/db/reviews.ts'
import {
  activity,
  jobMember,
  member,
  organization,
  review,
  reviewSkip,
  user,
} from '#/server/db/schema.ts'
import * as scorecards from '#/server/db/scorecards.ts'

// Ada owns the company and Bea is an admin. Cem and Dan can review on the job.
let orgId: string
let ada: Viewer
let bea: Viewer
let cem: Viewer
let dan: Viewer
let jobId: string
let applicationId: string
let candidateId: string
/** The ids of the stages, by name. */
let stages: Record<string, string>

async function createOrg(slug: string) {
  const [row] = await getDb()
    .insert(organization)
    .values({ name: slug, slug })
    .returning()
  return row!.id
}

async function joinCompany(name: string, role: string, org = orgId) {
  const [person] = await getDb()
    .insert(user)
    .values({ name, email: `${name}@x.com` })
    .returning()
  await getDb()
    .insert(member)
    .values({ userId: person!.id, organizationId: org, role })
  return (await findMembership(person!.id))!
}

const putOn = ({ userId }: Viewer, role: JobRole) =>
  getDb()
    .insert(jobMember)
    .values({ organizationId: orgId, jobId, userId, role })

async function apply(job: string, email = 'grace@example.com') {
  const { id } = await applications.createApplication(orgId, job, {
    fullName: 'Grace',
    email,
    phone: null,
    linkedinUrl: null,
    coverLetter: null,
    source: 'careers_page',
    consentGivenAt: null,
    resume: null,
    answers: [],
  })
  return id
}

const stagesOf = async (job: string) =>
  Object.fromEntries(
    (await jobs.listStages(ada, job)).map(({ id, name }) => [name, id]),
  )

beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  orgId = await createOrg('acme')
  ada = await joinCompany('Ada', 'owner')
  bea = await joinCompany('Bea', 'admin')
  cem = await joinCompany('Cem', 'member')
  dan = await joinCompany('Dan', 'member')
  jobId = await jobs.createJob(ada, { ...newJob, title: 'Cook' })
  await putOn(cem, 'can_review')
  await putOn(dan, 'can_review')
  applicationId = await apply(jobId)
  const found = await applications.findApplication(ada, applicationId)
  candidateId = found!.candidate.id
  stages = await stagesOf(jobId)
})

const yes = { verdict: 4 as const, takeaways: 'Knows knives', ratings: [] }
const no = { verdict: 2 as const, takeaways: '', ratings: [] }
const stars = { trait: 'Knife skills', stars: 5, note: '' }
const remark = { trait: 'Speed', stars: null, note: 'Rather slow' }

const submit = (
  viewer: Viewer,
  stage: string,
  input: Parameters<typeof saveReview>[3],
) => saveReview(viewer, applicationId, stages[stage]!, input)
const draft = (viewer: Viewer, stage: string, takeaways: string) =>
  saveDraft(viewer, applicationId, stages[stage]!, {
    verdict: null,
    takeaways,
    ratings: [],
  })
const skip = (viewer: Viewer, stage: string) =>
  skipReview(viewer, applicationId, stages[stage]!)
/** What someone gets of one stage. */
const see = async (viewer: Viewer, stage: string) =>
  (await listReviews(viewer, applicationId)).find(
    (row) => row.stageName === stage,
  )

/** The entries about reviews, the oldest first. */
const timeline = async (id = applicationId) =>
  (
    await getDb()
      .select({
        type: activity.type,
        actor: user.name,
        data: activity.data,
      })
      .from(activity)
      .innerJoin(user, eq(user.id, activity.actorId))
      .where(
        and(
          eq(activity.applicationId, id),
          inArray(activity.type, [
            'review_submitted',
            'reviews_opened',
            'reviews_downloaded',
          ]),
        ),
      )
      .orderBy(activity.createdAt)
  ).map(({ type, actor, data }) => [type, actor, data.stage])

it('hides the reviews of a stage until someone submits their own', async () => {
  await submit(cem, 'Interview', yes)
  await submit(dan, 'Interview', no)
  const eve = await joinCompany('Eve', 'member')
  await putOn(eve, 'can_review')
  for (const viewer of [eve, bea, ada]) {
    expect(await listReviews(viewer, applicationId)).toEqual([
      {
        stageId: stages.Interview,
        stageName: 'Interview',
        own: undefined,
        hidden: 2,
        others: [],
      },
    ])
    // Also not in what comes with a draft.
    const answer = JSON.stringify(await draft(viewer, 'Interview', 'Hm'))
    for (const secret of ['Cem', 'Dan', 'Knows knives', cem.userId]) {
      expect(answer).not.toContain(secret)
    }
  }
  for (const viewer of [eve, bea, ada]) {
    const [shown] = await submit(viewer, 'Interview', no)
    expect(shown).toMatchObject({
      own: { verdict: 2, status: 'submitted', isEdited: false },
      hidden: 0,
    })
    expect(shown!.others.slice(0, 2)).toMatchObject([
      { author: 'Cem', verdict: 4, takeaways: 'Knows knives' },
      { author: 'Dan', verdict: 2, takeaways: '' },
    ])
  }
  // Those who submitted first see the later ones.
  expect((await see(cem, 'Interview'))!.others).toHaveLength(4)
})

it('opens one stage at a time, and nothing for a draft', async () => {
  await submit(cem, 'Interview', yes)
  await submit(cem, 'Screening', yes)
  await draft(dan, 'Interview', 'Hm')
  expect(await see(dan, 'Interview')).toMatchObject({ hidden: 1, others: [] })
  await submit(dan, 'Screening', no)
  expect(await see(dan, 'Screening')).toMatchObject({
    hidden: 0,
    others: [{ author: 'Cem' }],
  })
  expect(await see(dan, 'Interview')).toMatchObject({ hidden: 1, others: [] })
})

it('a skip shows one stage to one person, and is recorded once', async () => {
  await submit(cem, 'Interview', yes)
  await submit(cem, 'Offer', yes)
  await Promise.all([skip(dan, 'Interview'), skip(dan, 'Interview')])
  await skip(dan, 'Interview')
  expect(await see(dan, 'Interview')).toMatchObject({
    hidden: 0,
    others: [{ author: 'Cem' }],
  })
  expect(await see(dan, 'Offer')).toMatchObject({ hidden: 1, others: [] })
  expect(await see(bea, 'Interview')).toMatchObject({ hidden: 1, others: [] })
  // Nothing was hidden here.
  await skip(cem, 'Interview')
  await skip(dan, 'Screening')
  expect(await timeline()).toEqual([
    ['review_submitted', 'Cem', 'Interview'],
    ['review_submitted', 'Cem', 'Offer'],
    ['reviews_opened', 'Dan', 'Interview'],
  ])
  await submit(dan, 'Interview', no)
  expect(await see(dan, 'Interview')).toMatchObject({ own: { verdict: 2 } })
})

/** The reviews in a download, by application. */
async function download(viewer: Viewer) {
  const folder = mkdtempSync(join(tmpdir(), 'hirepug-reviews-'))
  const path = join(folder, 'export.zip')
  writeFileSync(
    path,
    await new Response(await exportCandidate(viewer, candidateId)).bytes(),
  )
  execFileSync('unzip', ['-q', path, '-d', folder])
  const text = readFileSync(join(folder, 'candidate.json'), 'utf8')
  const data: { applications: { job: string; reviews: unknown[] }[] } =
    JSON.parse(text)
  return { text, applications: data.applications }
}

it('a draft reaches nobody else', async () => {
  await draft(cem, 'Interview', 'Half a thought')
  expect(await see(cem, 'Interview')).toMatchObject({
    own: { status: 'draft', takeaways: 'Half a thought', verdict: null },
    hidden: 0,
  })
  for (const viewer of [ada, bea, dan]) {
    expect(await listReviews(viewer, applicationId)).toEqual([])
  }
  await submit(dan, 'Interview', no)
  expect(await see(dan, 'Interview')).toMatchObject({ hidden: 0, others: [] })
  expect((await download(ada)).text).not.toContain('Half a thought')
  expect((await download(cem)).text).not.toContain('Half a thought')
  expect((await timeline()).map(([, actor]) => actor)).toEqual([
    'Dan',
    'Ada',
    'Cem',
  ])
})

it('has one review for each person and stage', async () => {
  await Promise.all([
    draft(cem, 'Interview', 'One'),
    draft(cem, 'Interview', 'One'),
  ])
  await draft(cem, 'Interview', 'Two')
  // Twice at the same time.
  await Promise.all([
    submit(cem, 'Interview', yes),
    submit(cem, 'Interview', yes),
  ])
  // A draft that comes late.
  await draft(cem, 'Interview', 'Three')
  expect(await getDb().select().from(review)).toMatchObject([
    { ...yes, status: 'submitted', isEdited: false },
  ])
  expect(await timeline()).toHaveLength(1)
  await submit(cem, 'Interview', no)
  expect(await getDb().select().from(review)).toMatchObject([
    { ...no, status: 'submitted' },
  ])
  expect(await timeline()).toHaveLength(1)
})

it('deletes a draft that is empty, and nothing else', async () => {
  const rows = () => getDb().select().from(review).orderBy(review.id)
  await draft(cem, 'Interview', '')
  expect(await rows()).toEqual([])
  await draft(cem, 'Interview', 'Hm')
  await draft(dan, 'Interview', 'Hm')
  await submit(cem, 'Screening', yes)
  const others = (await rows()).filter(
    (row) => row.authorId === dan.userId || row.status === 'submitted',
  )
  expect(others).toHaveLength(2)
  expect(await draft(cem, 'Interview', '  ')).toMatchObject([
    { stageName: 'Screening', own: yes },
  ])
  expect(await rows()).toEqual(others)
  // Without a text, but with a verdict.
  await saveDraft(cem, applicationId, stages.Interview!, no)
  expect(await see(cem, 'Interview')).toMatchObject({ own: no })
  // Submitted in another tab.
  await draft(cem, 'Screening', '')
  expect(await see(cem, 'Screening')).toMatchObject({ own: yes })
})

it('saves a draft while another tab empties it', async () => {
  for (let round = 0; round < 10; round++) {
    await draft(cem, 'Interview', 'One')
    await Promise.all([
      draft(cem, 'Interview', ''),
      draft(cem, 'Interview', 'Two'),
      draft(cem, 'Interview', ''),
    ])
  }
  await submit(cem, 'Interview', yes)
  expect(await getDb().select().from(review)).toHaveLength(1)
})

it('only people who see the candidate review, each for themselves', async () => {
  await submit(cem, 'Interview', yes)
  await submit(dan, 'Interview', no)
  expect(await getDb().select().from(review)).toHaveLength(2)
  expect(await see(cem, 'Interview')).toMatchObject({
    own: yes,
    others: [{ author: 'Dan', ...no }],
  })

  const spy = await joinCompany('Spy', 'owner', await createOrg('other'))
  const eve = await joinCompany('Eve', 'member')
  const fay = await joinCompany('Fay', 'member')
  await putOn(fay, 'can_create')
  const rows = async () => [
    await getDb().select().from(review).orderBy(review.id),
    await getDb().select().from(reviewSkip),
    await getDb().select().from(activity).orderBy(activity.id),
  ]
  const before = await rows()
  for (const viewer of [spy, eve, fay]) {
    expect(await listReviews(viewer, applicationId)).toEqual([])
    for (const attempt of [
      () => draft(viewer, 'Interview', 'x'),
      () => submit(viewer, 'Interview', yes),
      () => skip(viewer, 'Interview'),
    ]) {
      await expect(attempt()).rejects.toThrow(
        'This application does not exist.',
      )
    }
  }
  expect(await rows()).toEqual(before)
})

it('refuses the stage of another job', async () => {
  const other = await jobs.createJob(ada, { ...newJob, title: 'Baker' })
  const { Interview } = await stagesOf(other)
  for (const attempt of [
    () => saveDraft(ada, applicationId, Interview!, no),
    () => saveReview(ada, applicationId, Interview!, no),
    () => skipReview(ada, applicationId, Interview!),
  ]) {
    await expect(attempt()).rejects.toThrow(stageGone)
  }
  expect(await getDb().select().from(review)).toEqual([])
})

it('marks a submitted review as edited, only after a change', async () => {
  await submit(cem, 'Interview', yes)
  await submit(cem, 'Interview', yes)
  expect((await see(cem, 'Interview'))!.own!.isEdited).toBe(false)
  await submit(dan, 'Interview', no)
  await submit(cem, 'Interview', no)
  expect((await see(cem, 'Interview'))!.own!.isEdited).toBe(true)
  expect((await see(dan, 'Interview'))!.others).toMatchObject([
    { author: 'Cem', ...no, isEdited: true },
  ])
})

it('a download has all submitted reviews, and opens the hidden ones', async () => {
  const other = await jobs.createJob(ada, { ...newJob, title: 'Baker' })
  const second = await apply(other)
  const { Applied } = await stagesOf(other)
  await saveReview(ada, second, Applied!, yes)
  await submit(cem, 'Interview', yes)
  await submit(dan, 'Interview', no)
  await submit(dan, 'Interview', yes)
  await submit(cem, 'Offer', no)
  await submit(cem, 'Screening', no)
  // This one is open to Bea already.
  await submit(bea, 'Screening', no)
  const before = await timeline()

  const { applications: found } = await download(bea)
  const at = { submittedAt: expect.any(String) }
  const knows = {
    verdict: 'Strong yes',
    ratings: [],
    takeaways: 'Knows knives',
    ...at,
  }
  const refuses = {
    verdict: 'No',
    ratings: [],
    takeaways: '',
    edited: false,
    ...at,
  }
  expect(found.find((row) => row.job === 'Cook')!.reviews).toEqual([
    { stage: 'Interview', author: 'Cem', edited: false, ...knows },
    { stage: 'Interview', author: 'Dan', edited: true, ...knows },
    { stage: 'Offer', author: 'Cem', ...refuses },
    { stage: 'Screening', author: 'Cem', ...refuses },
    { stage: 'Screening', author: 'Bea', ...refuses },
  ])
  expect(found.find((row) => row.job === 'Baker')!.reviews).toEqual([
    { stage: 'Applied', author: 'Ada', edited: false, ...knows },
  ])
  const after = [
    ...before,
    ['reviews_downloaded', 'Bea', 'Interview'],
    ['reviews_downloaded', 'Bea', 'Offer'],
  ]
  // Both are of the same moment.
  const sorted = (rows: unknown[]) => rows.map(String).sort()
  expect(sorted(await timeline())).toEqual(sorted(after))
  expect((await timeline(second)).at(-1)).toEqual([
    'reviews_downloaded',
    'Bea',
    'Applied',
  ])
  expect(await see(bea, 'Interview')).toMatchObject({
    hidden: 0,
    others: [{ author: 'Cem' }, { author: 'Dan', isEdited: true }],
  })
  expect(await see(bea, 'Offer')).toMatchObject({ hidden: 0 })

  await download(bea)
  expect(await timeline()).toHaveLength(after.length)
  expect(await timeline(second)).toHaveLength(2)
})

it('keeps the submitted reviews of a deleted stage, for everyone', async () => {
  await submit(cem, 'Interview', yes)
  await draft(dan, 'Interview', 'Hm')
  await skip(bea, 'Interview')
  await jobs.renameStage(ada, stages.Interview!, 'Trial day')
  await applications.changeApplications(ada, [applicationId], {
    action: 'move',
    stageId: stages.Interview!,
  })
  await jobs.deleteStage(ada, jobId, stages.Interview!, stages.Offer)
  for (const viewer of [ada, bea, cem, dan]) {
    expect(await listReviews(viewer, applicationId)).toEqual([
      {
        stageId: null,
        stageName: 'Trial day',
        own: undefined,
        hidden: 0,
        others: [expect.objectContaining({ author: 'Cem', ...yes })],
      },
    ])
  }
  expect(await getDb().select().from(review)).toHaveLength(1)
  expect(await getDb().select().from(reviewSkip)).toEqual([])
  await expect(submit(dan, 'Interview', no)).rejects.toThrow(stageGone)
  // Nothing was hidden.
  await download(ada)
  expect((await timeline()).map(([type]) => type)).toEqual([
    'review_submitted',
    'reviews_opened',
  ])
})

it('a draft that is saved while its stage is deleted does not stay', async () => {
  await submit(cem, 'Interview', yes)
  await Promise.allSettled([
    ...[ada, bea, dan].map((viewer) => draft(viewer, 'Interview', 'Hm')),
    jobs.deleteStage(ada, jobId, stages.Interview!),
    draft(cem, 'Interview', 'Hm'),
  ])
  expect(await jobs.listStages(ada, jobId)).toHaveLength(4)
  expect(await getDb().select().from(review)).toMatchObject([
    { stageId: null, status: 'submitted' },
  ])
})

it('hides stars, notes and traits until someone submits or skips', async () => {
  await submit(cem, 'Interview', { ...yes, ratings: [stars, remark] })
  for (const viewer of [dan, bea, ada]) {
    const before = JSON.stringify([
      await listReviews(viewer, applicationId),
      await draft(viewer, 'Interview', 'Hm'),
    ])
    for (const secret of ['Knife skills', 'Speed', 'Rather slow', 'stars']) {
      expect(before).not.toContain(secret)
    }
  }
  await submit(dan, 'Interview', no)
  await submit(ada, 'Interview', no)
  await skip(bea, 'Interview')
  for (const viewer of [dan, bea, ada]) {
    expect((await see(viewer, 'Interview'))!.others).toContainEqual(
      expect.objectContaining({ author: 'Cem', ratings: [stars, remark] }),
    )
  }
})

it('keeps a draft with one star or one note, and deletes it without', async () => {
  const save = (ratings: Rating[]) =>
    saveDraft(cem, applicationId, stages.Interview!, {
      verdict: null,
      takeaways: '',
      ratings,
    })
  for (const only of [stars, remark]) {
    await save([only])
    expect(await see(cem, 'Interview')).toMatchObject({
      own: { status: 'draft', ratings: [only] },
    })
  }
  await save([])
  expect(await getDb().select().from(review)).toEqual([])
})

it('marks a review as edited after a change of a star or a note', async () => {
  const both = { ...yes, ratings: [stars, remark] }
  const isEdited = async () => (await see(cem, 'Interview'))!.own!.isEdited
  for (const ratings of [
    [{ ...stars, stars: 1 }, remark],
    [stars, { ...remark, note: 'Fast' }],
    [stars],
  ]) {
    await getDb().delete(review)
    await submit(cem, 'Interview', both)
    await submit(cem, 'Interview', both)
    // The scorecard has another order by now.
    await submit(cem, 'Interview', { ...yes, ratings: [remark, stars] })
    expect(await isEdited()).toBe(false)
    await submit(cem, 'Interview', { ...yes, ratings })
    expect(await isEdited()).toBe(true)
  }
})

it('keeps the stars of a trait that leaves the scorecard', async () => {
  const id = stages.Interview!
  const both = { ...yes, ratings: [stars, remark] }
  await jobs.saveStageScorecard(ada, id, ['Knife skills', 'Speed'], [])
  await submit(cem, 'Interview', both)
  await jobs.saveStageScorecard(ada, id, ['Speed'], ['Knife skills', 'Speed'])
  expect(await see(cem, 'Interview')).toMatchObject({ own: both })
  await submit(cem, 'Interview', { ...both, takeaways: 'Knows pans' })
  expect(await see(cem, 'Interview')).toMatchObject({
    own: { ...both, takeaways: 'Knows pans' },
  })
})

it('a download has stars and notes, and nothing of a draft', async () => {
  await submit(cem, 'Interview', { ...yes, ratings: [stars, remark] })
  await saveDraft(dan, applicationId, stages.Interview!, {
    ...no,
    ratings: [{ ...remark, trait: 'Unfinished' }],
  })
  for (const viewer of [ada, dan]) {
    const { text, applications: found } = await download(viewer)
    expect(found[0]!.reviews).toMatchObject([
      { author: 'Cem', ratings: [stars, remark] },
    ])
    expect(text).not.toContain('Unfinished')
  }
})

/** A scorecard from the settings. */
const cardOf = async (name: string, org = orgId) =>
  (await scorecards.listScorecards(org)).find((row) => row.name === name)!

it('hides the chosen scorecard until someone submits or skips', async () => {
  const { id } = await cardOf('Skills interview')
  const at = stages.Interview!
  await saveReview(cem, applicationId, at, yes, id)
  for (const viewer of [dan, bea, ada]) {
    const before = JSON.stringify([
      await listReviews(viewer, applicationId),
      await draft(viewer, 'Interview', 'Hm'),
    ])
    for (const secret of ['Skills interview', 'Job knowledge', id]) {
      expect(before).not.toContain(secret)
    }
    await submit(viewer, 'Interview', no)
    expect((await see(viewer, 'Interview'))!.others).toContainEqual(
      expect.objectContaining({
        author: 'Cem',
        scorecard: expect.objectContaining({ name: 'Skills interview' }),
      }),
    )
  }
})

it('a review keeps the scorecard as it was when it was chosen', async () => {
  const { id, name, traits } = await cardOf('Skills interview')
  const copy = { id, name, traits }
  const at = stages.Interview!
  await saveDraft(cem, applicationId, at, { ...no, verdict: null }, id)
  // Without anything else there is nothing to keep.
  expect(await getDb().select().from(review)).toEqual([])
  const rated = { ...yes, ratings: [stars] }
  await saveDraft(cem, applicationId, at, { ...rated, verdict: null }, id)
  await saveReview(dan, applicationId, at, rated, id)

  const kept = async () => {
    expect(await see(cem, 'Interview')).toMatchObject({
      own: { status: 'draft', scorecard: copy },
    })
    expect(await see(dan, 'Interview')).toMatchObject({
      own: { status: 'submitted', scorecard: copy },
    })
  }
  await scorecards.renameScorecard(orgId, id, 'Trial day')
  await scorecards.saveTraits(orgId, id, ['Speed'], traits)
  await saveDraft(cem, applicationId, at, rated, id)
  await kept()
  await scorecards.setScorecardArchived(orgId, id, true)
  await saveDraft(cem, applicationId, at, rated, id)
  await kept()
  await scorecards.deleteScorecard(orgId, id)
  await saveDraft(cem, applicationId, at, rated, id)
  // Nobody changes that of a submitted review.
  const { id: other } = await cardOf('Values interview')
  await saveReview(dan, applicationId, at, { ...rated, takeaways: 'x' }, other)
  await kept()
  await saveReview(cem, applicationId, at, rated, id)
  expect(await see(cem, 'Interview')).toMatchObject({
    own: { status: 'submitted', scorecard: copy },
  })
})

it('refuses a scorecard that is not in the list', async () => {
  const at = stages.Interview!
  const archived = await cardOf('Skills interview')
  const deleted = await cardOf('Values interview')
  await scorecards.setScorecardArchived(orgId, archived.id, true)
  await scorecards.deleteScorecard(orgId, deleted.id)
  const empty = await scorecards.addScorecard(orgId, { name: 'No traits yet' })
  const elsewhere = await cardOf('Skills interview', await createOrg('other'))
  for (const id of [archived.id, deleted.id, empty, elsewhere.id]) {
    for (const save of [saveDraft, saveReview]) {
      await expect(save(cem, applicationId, at, yes, id)).rejects.toThrow(
        scorecardGone,
      )
    }
  }
  expect(await getDb().select().from(review)).toEqual([])
  // Nor does it take one from the browser itself.
  const own = { ...yes, scorecard: { id: at, name: 'Mine', traits: ['Mine'] } }
  for (const schema of [reviewSchema, reviewDraftSchema]) {
    expect(schema.parse(own)).toEqual(yes)
  }
})

it('takes back an archived scorecard that the review had before', async () => {
  const at = stages.Interview!
  const { id: had } = await cardOf('Skills interview')
  const { id: other } = await cardOf('Values interview')
  const { id: elsewhere } = await cardOf(
    'Skills interview',
    await createOrg('other'),
  )
  const expectSaved = async (scorecardId: string) =>
    expect(await see(cem, 'Interview')).toMatchObject({
      own: { scorecard: { id: scorecardId } },
    })
  await saveDraft(cem, applicationId, at, yes, had)
  await scorecards.setScorecardArchived(orgId, had, true)
  await saveDraft(cem, applicationId, at, yes, other)
  await expect(saveDraft(cem, applicationId, at, yes, had)).rejects.toThrow(
    scorecardGone,
  )
  await saveDraft(cem, applicationId, at, yes, had, true)
  await expectSaved(had)
  await saveDraft(cem, applicationId, at, yes, other)
  for (const save of [saveDraft, saveReview]) {
    await expect(
      save(cem, applicationId, at, yes, elsewhere, true),
    ).rejects.toThrow(scorecardGone)
  }
  await saveReview(cem, applicationId, at, yes, had, true)
  await expectSaved(had)

  await saveDraft(dan, applicationId, at, yes, other)
  await scorecards.deleteScorecard(orgId, had)
  await expect(
    saveDraft(dan, applicationId, at, yes, had, true),
  ).rejects.toThrow(scorecardGone)
})

it('only who manages the job makes a scorecard its default', async () => {
  const at = stages.Interview!
  const { traits } = await cardOf('Skills interview')
  const eve = await joinCompany('Eve', 'member')
  const fay = await joinCompany('Fay', 'member')
  const gus = await joinCompany('Gus', 'member')
  const spy = await joinCompany('Spy', 'owner', await createOrg('other'))
  await putOn(eve, 'can_hire')
  await putOn(fay, 'can_create')
  for (const [viewer, message] of [
    [cem, roleRefused],
    [eve, roleRefused],
    [fay, roleRefused],
    [gus, 'This stage does not exist.'],
    [spy, 'This stage does not exist.'],
  ] as const) {
    await expect(
      jobs.saveStageScorecard(viewer, at, traits, []),
    ).rejects.toThrow(message)
  }
  await jobs.saveStageScorecard(ada, at, ['Speed'], [])
  await expect(jobs.saveStageScorecard(ada, at, traits, [])).rejects.toThrow(
    scorecardChanged,
  )
  for (const viewer of [ada, bea, cem, eve]) {
    const found = await applications.findApplication(viewer, applicationId)
    expect(found!.canManageJob).toBe(viewer === ada || viewer === bea)
  }
})

it('nothing is left when the company is deleted', async () => {
  await submit(cem, 'Interview', yes)
  await skip(dan, 'Interview')
  await getDb().delete(organization).where(eq(organization.id, orgId))
  expect(await getDb().select().from(review)).toEqual([])
  expect(await getDb().select().from(reviewSkip)).toEqual([])
})
