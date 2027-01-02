import { useQueryClient } from '@tanstack/react-query'
import { useHydrated } from '@tanstack/react-router'
import {
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import type { ReactNode, Ref, RefObject } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import {
  sayNotSaved,
  useAction,
  useRefusalToast,
  useReport,
  whileBusy,
} from '#/components/actions.tsx'
import { BarList } from '#/components/bar-list.tsx'
import { takeSecondClick } from '#/components/click-beside.ts'
import { personName } from '#/components/feedback.tsx'
import {
  FormError,
  SubmitButton,
  TextareaField,
  errorMessage,
  focusAgain,
  ringRoom,
  useForm,
  useIsOpen,
} from '#/components/form.tsx'
import { Initials } from '#/components/initials.tsx'
import { Section } from '#/components/page.tsx'
import { isUnreachable } from '#/components/problem-page.tsx'
import { useListFocus } from '#/components/sortable-row.tsx'
import {
  StarRating,
  Stars,
  noteField,
  readRatings,
  traitsIn,
} from '#/components/star-rating.tsx'
import { ScorecardMenu, traitsLine } from '#/components/traits-editor.tsx'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '#/components/ui/alert-dialog.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  ratingNoteSchema,
  reviewDraftSchema,
  reviewSchema,
  scorecardGone,
  stageGone,
  traitAverages,
  verdicts,
} from '#/lib/application.ts'
import type { ChosenScorecard, Rating } from '#/lib/application.ts'
import {
  applicationQuery,
  saveReview,
  saveReviewDraft,
  showReviews,
  skipReview,
} from '#/lib/functions/applications.ts'
import type { ApplicationDetails } from '#/lib/functions/applications.ts'
import { jobsKey, saveStageScorecard } from '#/lib/functions/jobs.ts'
import { scorecardsQuery } from '#/lib/functions/scorecards.ts'
import { scorecardChanged } from '#/lib/jobs.ts'

// What each person thinks of a candidate, stage by stage. The server sends
// nothing of other people's reviews until the viewer has submitted their own or
// skipped it. The page has a short summary of each stage, and the drawer of a stage
// has the reviews themselves, with the viewer's form.

type OfStage = ApplicationDetails['reviews'][number]
type Own = NonNullable<OfStage['own']>
type Review = Pick<
  Own,
  | 'id'
  | 'author'
  | 'verdict'
  | 'ratings'
  | 'takeaways'
  | 'scorecard'
  | 'isEdited'
>
export type Stage = Pick<
  ApplicationDetails['stages'][number],
  'id' | 'name' | 'scorecard'
>

const choices = ([1, 2, 3, 4] as const).map((value) => ({
  value,
  label: verdicts[value],
}))

/** The stage whose drawer is open. */
export type OpenedStage = {
  /** Null for a stage that was deleted before. */
  stageId: string | null
  name: string
  /** What opened it, and gets the focus back. */
  opener: HTMLElement
  /** Whether it was opened to write a review. */
  isWriting: boolean
}

export const deletedStage = (name: string) => `${name} (deleted stage)`

/** Where the focus goes when what opened a drawer is gone. */
export const reviewsHeading = () =>
  document.querySelector<HTMLElement>('#reviews h2')

/** What there is for each stage, with a button that opens its drawer. */
export function Reviews({
  application: { stages, stageId, reviews },
  onOpen,
}: {
  application: ApplicationDetails
  onOpen: (opened: OpenedStage) => void
}) {
  const of = (id: string) => reviews.find((row) => row.stageId === id)
  return (
    <Section id="reviews" title="Reviews">
      {[
        ...stages.filter(({ id }) => id === stageId),
        ...stages.filter(({ id }) => id !== stageId && of(id)).reverse(),
      ].map(({ id, name }) => (
        <StagePart
          key={id}
          stageId={id}
          name={name}
          reviews={of(id)}
          onOpen={onOpen}
        />
      ))}
      {reviews
        .filter((row) => row.stageId === null)
        .map((row) => (
          <StagePart
            key={row.stageName}
            stageId={null}
            name={row.stageName}
            reviews={row}
            onOpen={onOpen}
          />
        ))}
    </Section>
  )
}

type Shown = Pick<OfStage, 'own' | 'hidden' | 'others'>
const nothing: Shown = { own: undefined, hidden: 0, others: [] }

/** All that the viewer may read, their own last. */
const submittedOf = ({ own, others }: Shown): Review[] =>
  own?.status === 'submitted' ? [...others, own] : others

const hiddenText = (count: number) =>
  `${count === 1 ? '1 review is' : `${count} reviews are`} hidden until you submit yours.`

function StagePart({
  stageId,
  name,
  reviews = nothing,
  onOpen,
}: {
  stageId: string | null
  name: string
  reviews?: Shown
  onOpen: (opened: OpenedStage) => void
}) {
  const hydrated = useHydrated()
  const id = useId()
  const title = stageId ? name : deletedStage(name)
  const { own, hidden } = reviews
  const submitted = submittedOf(reviews)
  const isWriting = stageId !== null && own?.status !== 'submitted'
  const action = !isWriting
    ? 'Open reviews'
    : own
      ? 'Continue review'
      : 'Add review'
  return (
    <div
      role="group"
      aria-labelledby={id}
      className="grid grid-cols-1 justify-items-start gap-3 border-border not-first:border-t not-first:pt-5"
    >
      <h3 id={id} className="text-[17px] font-bold wrap-anywhere">
        {title}
      </h3>
      <Verdicts reviews={submitted} />
      {hidden > 0 && <p>{hiddenText(hidden)}</p>}
      {own?.status === 'draft' && <p>Your draft is not submitted yet.</p>}
      {submitted.length === 0 && hidden === 0 && !own && (
        <p className="text-muted-foreground">No reviews yet.</p>
      )}
      <Button
        variant="secondary"
        size="sm"
        aria-label={`${action} for ${title}`}
        aria-haspopup="dialog"
        disabled={!hydrated}
        onClick={(event) =>
          onOpen({ stageId, name, opener: event.currentTarget, isWriting })
        }
      >
        {action}
      </Button>
    </div>
  )
}

/** What the drawer of a stage can ask the form in it. */
export type ReviewFormHandle = {
  /** Until what someone submits or deletes is done. Tells whether it worked. */
  settled: () => Promise<boolean>
  /** Saves a draft that waits. Tells whether nothing in the form would be lost. */
  save: () => Promise<boolean>
}

/** All reviews of one stage that the viewer may read, with their own form. */
export function StageReviews({
  applicationId,
  stage,
  reviews = nothing,
  isCurrent,
  isGone,
  canManageJob,
  startsOpen,
  title,
  form,
}: {
  applicationId: string
  stage: Stage
  reviews?: Shown
  isCurrent: boolean
  isGone: boolean
  canManageJob: boolean
  /** Whether someone came to write a review. */
  startsOpen: boolean
  /** Of the drawer. Gets the focus when nothing nearer is left. */
  title: RefObject<HTMLElement | null>
  form: Ref<ReviewFormHandle>
}) {
  const { own, hidden } = reviews
  const run = useAction(jobsKey)
  const hintId = useId()
  const isSubmitted = own?.status === 'submitted'
  // Where someone opened or changed the form. It stays, with its text, also when
  // the candidate moves on or the stage is deleted.
  const [isOpen, setOpen] = useState(startsOpen)
  const [editing, setEditing] = useState(false)
  const isWriting = isCurrent || isOpen || own !== undefined
  // So that the form of a draft is still there when the draft turns out to be
  // submitted in another tab, or its stage deleted. It then says itself whether it
  // can go.
  const isKept = isSubmitted || isGone
  if (!isKept && editing !== isWriting) setEditing(isWriting)
  const hasForm = isKept ? editing : isWriting
  /** Counts how often the form was closed. The next one starts afresh. */
  const [closings, setClosings] = useState(0)
  /** The scorecard that the stage could get, just after a review with it. */
  const [offered, setOffered] = useState<ChosenScorecard>()
  const question = useRef<HTMLDivElement>(null)

  // The form goes away, and the focus with it. Someone can be in another field
  // by now, as with a note.
  const closed = useRef(false)
  /** "Edit" or "Add review". */
  const opener = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (hasForm || !closed.current) return
    closed.current = false
    const next = question.current ?? opener.current ?? title.current
    if (document.activeElement?.contains(next)) next?.focus()
  }, [hasForm, title])

  // The same for the button that shows the reviews.
  const [skipping, setSkipping] = useState(false)
  const skipped = useRef(false)
  const readable = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (hidden > 0 || !skipped.current) return
    skipped.current = false
    if (document.activeElement?.contains(readable.current)) {
      readable.current?.focus()
    }
  }, [hidden])
  async function skip() {
    if (skipping) return
    takeSecondClick()
    setSkipping(true)
    skipped.current = true
    await run(
      () =>
        skipReview({ data: { applicationId, stageId: stage.id } }).catch(
          (error: unknown) => {
            // Everyone reads those of a deleted stage.
            if (errorMessage(error) !== stageGone) {
              skipped.current = false
              throw error
            }
            // A form with text says by itself to copy it.
            throw new Error('This stage does not exist any more.')
          },
        ),
      'Reviews shown',
    )
    setSkipping(false)
  }

  const submitted = submittedOf(reviews)
  const averages = traitAverages(submitted, stage.scorecard)
  const list = submitted.length > 0 && (
    <div
      ref={readable}
      tabIndex={-1}
      // A larger box would be wider than its part.
      className="grid grid-cols-1 gap-5 rounded-lg outline-offset-8"
    >
      <Verdicts reviews={submitted} />
      {averages.length > 0 && (
        <BarList
          max={5}
          rows={averages.map(({ trait, average, count }) => ({
            label: trait,
            value: average,
            text: `${average} of 5`,
            note: count === 1 ? '1 review' : `${count} reviews`,
          }))}
        />
      )}
      <ul className="grid gap-4 border-t border-border pt-5 empty:hidden">
        {submitted.map(
          (review) =>
            !(review === own && hasForm) && (
              <ReviewItem
                key={review.id}
                review={review}
                traits={review.scorecard?.traits ?? stage.scorecard}
                action={
                  review === own && (
                    <Button
                      ref={opener}
                      variant="ghost"
                      size="sm"
                      className="-my-2 ml-auto"
                      onClick={() => {
                        setOffered(undefined)
                        setOpen(true)
                        setEditing(true)
                      }}
                    >
                      Edit
                    </Button>
                  )
                }
              />
            ),
        )}
      </ul>
    </div>
  )
  return (
    <>
      {hidden > 0 && (
        <div className="grid justify-items-start gap-2 rounded-2xl bg-tint px-4 py-3">
          <p>{hiddenText(hidden)}</p>
          <Button
            variant="outline"
            size="sm"
            aria-disabled={skipping}
            aria-describedby={hintId}
            className={whileBusy}
            onClick={skip}
          >
            Skip and show reviews
          </Button>
          <p id={hintId} className="text-[15px] text-muted-foreground">
            The timeline will say that you did.
          </p>
        </div>
      )}
      {!list && hidden === 0 && (
        <p className="text-muted-foreground">No reviews yet.</p>
      )}
      {!isGone && list}
      {offered && isSubmitted && !hasForm && (
        <DefaultQuestion
          ref={question}
          applicationId={applicationId}
          stage={stage}
          chosen={offered}
          onClose={() => {
            const at = document.activeElement
            // Someone can be somewhere else by now.
            if (question.current?.contains(at) || at?.contains(opener.current))
              opener.current?.focus()
            setOffered(undefined)
          }}
        />
      )}
      {hasForm ? (
        <ReviewForm
          key={closings}
          handle={form}
          applicationId={applicationId}
          stage={stage}
          own={own}
          isGone={isGone}
          isCurrent={isCurrent}
          // From "Edit" or "Add review".
          autoFocus={isOpen}
          onChange={() => setOpen(true)}
          onSubmitted={(chosen) => {
            const isOther =
              JSON.stringify(chosen?.traits) !== JSON.stringify(stage.scorecard)
            if (canManageJob && chosen && isOther) setOffered(chosen)
          }}
          onLeave={() => (closed.current = true)}
          onClose={() => {
            setEditing(false)
            setClosings((count) => count + 1)
            setOpen(false)
          }}
        />
      ) : (
        !isSubmitted &&
        !isGone && (
          <Button
            ref={opener}
            variant="secondary"
            size="sm"
            className="justify-self-start"
            onClick={() => setOpen(true)}
          >
            Add review
          </Button>
        )
      )}
      {/* So that they do not push the text away. */}
      {isGone && list}
    </>
  )
}

/** Offers to give the stage the scorecard of the review that was just submitted. */
function DefaultQuestion({
  ref,
  applicationId,
  stage,
  chosen,
  onClose,
}: {
  ref: RefObject<HTMLDivElement | null>
  applicationId: string
  stage: Stage
  chosen: ChosenScorecard
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const orRefused = useRefusalToast()
  const report = useReport(jobsKey)
  const isOpen = useIsOpen()
  const titleId = useId()
  const textId = useId()
  /** What the stage has, as far as the viewer knows. */
  const [original, setOriginal] = useState(stage.scorecard)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  async function save() {
    if (saving) return
    takeSecondClick()
    setSaving(true)
    setError('')
    try {
      await orRefused(
        saveStageScorecard({
          data: { stageId: stage.id, traits: chosen.traits, original },
        }),
      )
    } catch (failed) {
      let why = errorMessage(failed)
      if (why === scorecardChanged) {
        await queryClient.invalidateQueries({ queryKey: jobsKey })
        const now = queryClient
          .getQueryData(applicationQuery(applicationId).queryKey)
          ?.stages.find(({ id }) => id === stage.id)
        if (now) setOriginal(now.scorecard)
        why = `${why} If you set it again, yours replaces theirs.`
      }
      if (isOpen(ref.current)) setError(why)
      else sayNotSaved(`The scorecard of ${stage.name} was not saved.`, why)
      setSaving(false)
      return
    }
    await report(`Scorecard of ${stage.name} saved.`)
    if (ref.current) onClose()
  }
  return (
    <div
      ref={ref}
      role="group"
      tabIndex={-1}
      aria-labelledby={titleId}
      aria-describedby={textId}
      className="grid grid-cols-1 gap-3 rounded-2xl bg-tint px-4 py-4"
    >
      <h3 id={titleId} className="text-[17px] font-bold">
        Set this scorecard as the default for this stage?
      </h3>
      <p id={textId} className="wrap-anywhere">
        New reviews for {stage.name} will start with the traits of {chosen.name}
        : {traitsLine(chosen.traits)}. This changes only this job.
      </p>
      <FormError>{error}</FormError>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          aria-disabled={saving}
          className={whileBusy}
          onClick={save}
        >
          Set as default
        </Button>
        <Button
          variant="outline"
          size="sm"
          aria-disabled={saving}
          className={whileBusy}
          onClick={() => {
            if (saving) return
            takeSecondClick()
            onClose()
          }}
        >
          Not now
        </Button>
      </div>
    </div>
  )
}

/** Such as "1 × No" and "2 × Strong yes". */
function Verdicts({ reviews }: { reviews: Review[] }) {
  if (reviews.length === 0) return null
  return (
    <ul className="flex flex-wrap gap-2">
      {choices.map(({ value, label }) => {
        const count = reviews.filter((row) => row.verdict === value).length
        return (
          count > 0 && (
            <li key={value}>
              <Badge variant="secondary">{`${count} × ${label}`}</Badge>
            </li>
          )
        )
      })}
    </ul>
  )
}

function ReviewItem({
  review: { author, verdict, ratings, takeaways, scorecard, isEdited },
  traits,
  action,
}: {
  review: Review
  /** Of the scorecard, for the order. */
  traits: string[]
  action?: ReactNode
}) {
  return (
    <li className="flex gap-3">
      <Initials name={personName(author)} />
      <div className="grid min-w-0 grow gap-0.5">
        <div className="flex items-start gap-x-2.5">
          <p className="min-w-0 pt-0.5 wrap-anywhere">
            <span className="font-semibold">{personName(author)}</span>:{' '}
            {verdict && verdicts[verdict]}
            {isEdited && (
              <span className="text-sm text-muted-foreground"> Edited</span>
            )}
          </p>
          {action}
        </div>
        {scorecard && (
          // The others are written with that of the stage.
          <p className="text-[15px] wrap-anywhere text-muted-foreground">
            Scorecard: {scorecard.name}
          </p>
        )}
        {ratings.length > 0 && (
          <ul className="grid gap-2 py-1">
            {inOrderOf(traits, ratings).map(({ trait, stars, note }) => (
              <li key={trait}>
                <div className="flex flex-wrap items-center justify-between gap-x-4">
                  <span className="min-w-0 wrap-anywhere">{trait}</span>
                  {stars !== null && <Stars stars={stars} />}
                </div>
                {note && (
                  <p className="text-[15px] wrap-anywhere whitespace-pre-line text-muted-foreground">
                    {note}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
        {takeaways && ratings.length > 0 && (
          // Or it looks like the note of the last trait.
          <p className="pt-1.5 text-[15px] font-semibold">Takeaways</p>
        )}
        {takeaways && (
          <p className="wrap-anywhere whitespace-pre-line text-muted-foreground">
            {takeaways}
          </p>
        )}
      </div>
    </li>
  )
}

/** Those that are not on the scorecard come last. */
function inOrderOf(traits: string[], ratings: Rating[]) {
  const place = ({ trait }: Rating) =>
    traits.includes(trait) ? traits.indexOf(trait) : traits.length
  return [...ratings].sort((a, b) => place(a) - place(b))
}

const parts = (form: HTMLFormElement) => ({
  radios: [...form.querySelectorAll<HTMLInputElement>('[name=verdict]')],
  textarea: form.querySelector<HTMLTextAreaElement>('[name=takeaways]')!,
})

type Fields = { verdict: number | null; takeaways: string; ratings: Rating[] }
/** With the scorecard that its author chose, or null for that of the stage. */
type Filled = Fields & { scorecard: ChosenScorecard | null }

/** What is in the form, also while it is disabled. */
function read(form: HTMLFormElement): Fields {
  const { radios, textarea } = parts(form)
  const chosen = radios.find((radio) => radio.checked)
  return {
    verdict: chosen ? Number(chosen.value) : null,
    takeaways: textarea.value.trim(),
    ratings: readRatings(form),
  }
}

const nothingFilled = { verdict: null, takeaways: '', ratings: [] }
const empty: Filled = { ...nothingFilled, scorecard: null }
const ratingOf = (review: Filled, trait: string): Rating =>
  review.ratings.find((rating) => rating.trait === trait) ?? {
    trait,
    stars: null,
    note: '',
  }

/** A scorecard alone fills in nothing. */
const isFilled = ({ verdict, takeaways, ratings }: Fields = empty) =>
  verdict !== null || takeaways !== '' || ratings.length > 0

const isSame = (now: Filled, saved: Filled = empty) =>
  (now.scorecard?.id === saved.scorecard?.id ||
    (!isFilled(now) && !isFilled(saved))) &&
  now.verdict === saved.verdict &&
  now.takeaways === saved.takeaways &&
  now.ratings.length === saved.ratings.length &&
  now.ratings.every(({ trait, stars, note }) => {
    const other = ratingOf(saved, trait)
    return stars === other.stars && note === other.note
  })

/** What is left in the form when the server turns out to have `theirs`: each part
 * of it, unless it was changed here since `saved`. */
function merge(now: Filled, saved: Filled, theirs: Filled): Filled {
  const pick = <T,>(mine: T, before: T, other: T) =>
    mine === before ? other : mine
  const isChosenHere = now.scorecard?.id !== saved.scorecard?.id
  const traits = new Set(
    [...now.ratings, ...theirs.ratings].map(({ trait }) => trait),
  )
  return {
    verdict: pick(now.verdict, saved.verdict, theirs.verdict),
    takeaways: pick(now.takeaways, saved.takeaways, theirs.takeaways),
    ratings: [...traits]
      .map((trait) => {
        const mine = ratingOf(now, trait)
        const before = ratingOf(saved, trait)
        const other = ratingOf(theirs, trait)
        return {
          trait,
          stars: pick(mine.stars, before.stars, other.stars),
          note: pick(mine.note, before.note, other.note),
        }
      })
      .filter(({ stars, note }) => stars !== null || note !== ''),
    scorecard: isChosenHere ? now.scorecard : theirs.scorecard,
  }
}

const SAVING = 'Saving draft…'
/** What the line under the form says about what the server has. */
const savedLine = (draft?: Fields) => ({
  text: isFilled(draft) ? 'Draft saved' : '',
})

/** Writes a review for a stage, which saves itself as a draft. Or changes the
 * submitted one, which does not. */
function ReviewForm({
  handle,
  applicationId,
  stage,
  own,
  isGone,
  isCurrent,
  autoFocus,
  onChange,
  onSubmitted,
  onLeave,
  onClose,
}: {
  handle: Ref<ReviewFormHandle>
  applicationId: string
  stage: Stage
  own?: Own
  isGone: boolean
  isCurrent: boolean
  autoFocus: boolean
  onChange: () => void
  /** With the scorecard, if it is not that of the stage. Not for a change. */
  onSubmitted: (scorecard: ChosenScorecard | null) => void
  /** Before the form goes away together with the focus. */
  onLeave: () => void
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const orRefused = useRefusalToast()
  const isOpen = useIsOpen()
  const box = useRef<HTMLFormElement>(null)
  const verdictErrorId = useId()
  const isSubmitted = own?.status === 'submitted'
  /** The latest that the server has, as far as this form knows. */
  const [saved, setSaved] = useState(own)
  const [draft, setDraft] = useState<{ text: string; failed?: boolean }>(
    savedLine(own),
  )
  const [submittedElsewhere, setSubmittedElsewhere] = useState(false)
  const [foundGone, setFoundGone] = useState(false)
  const isLost = isGone || foundGone
  const to = { applicationId, stageId: stage.id }

  /** The scorecard that its author chose, and the same for what goes on after
   * the form is drawn. */
  const [choice, setChoice] = useState(own?.scorecard ?? null)
  const chosen = useRef(choice)
  function chooseScorecard(next: ChosenScorecard | null) {
    chosen.current = next
    setChoice(next)
  }
  const scorecard = choice?.traits ?? stage.scorecard
  /** The scorecards that the draft had while the form is open. They can be chosen
   * again, also when they were archived since. */
  const [had, setHad] = useState<ChosenScorecard[]>([])
  const last = saved?.scorecard
  if (last && !had.some(({ id }) => id === last.id)) setHad([...had, last])
  /** What the server needs to know of the one that is chosen. */
  const chosenCard = () => {
    const id = chosen.current?.id ?? null
    return { scorecardId: id, hadScorecard: had.some((row) => row.id === id) }
  }
  const { root, setFocus } = useListFocus(false)
  /** What someone can choose. What the draft was saved with stays the same, also
   * when it was changed or archived in the settings since then. */
  const choicesOf = (
    inSettings: ChosenScorecard[],
    all: ChosenScorecard[] | undefined,
  ) => {
    const kept = [saved?.scorecard, choice].filter((row) => row != null)
    const isOther = ({ traits }: ChosenScorecard) =>
      JSON.stringify(traits) !== JSON.stringify(stage.scorecard)
    /** Not what was deleted, or has no traits any more. */
    const left = had.filter(
      ({ id }) =>
        !all || all.some((row) => row.id === id && row.traits.length > 0),
    )
    const rows = [
      ...inSettings.map((row) => kept.find(({ id }) => id === row.id) ?? row),
      ...kept,
      ...left,
    ]
    return rows.filter(
      (row, index) =>
        rows.findIndex(({ id }) => id === row.id) === index &&
        (kept.includes(row) || left.includes(row) || isOther(row)),
    )
  }
  /** All that is in the form. */
  const filledIn = (form: HTMLFormElement): Filled => ({
    ...read(form),
    scorecard: chosen.current,
  })

  /** What the form has for the traits, to show it. */
  const [ratings, setRatings] = useState(own?.ratings ?? [])
  /** Traits that someone was at. They stay when a teammate takes them off the
   * scorecard, or the focus would be on nothing. */
  const [visited, setVisited] = useState<string[]>([])
  const traits = [
    ...new Set([
      ...scorecard,
      ...[...(saved?.ratings ?? []), ...ratings].map(({ trait }) => trait),
      ...visited,
    ]),
  ]

  const send = <T,>(saving: Promise<T>) =>
    orRefused(saving).catch((error: unknown) => {
      if (errorMessage(error) === stageGone) {
        if (box.current && isFilled(read(box.current))) setFoundGone(true)
        void queryClient.invalidateQueries({ queryKey: jobsKey })
      }
      if (errorMessage(error) === scorecardGone) {
        void queryClient.invalidateQueries({
          queryKey: scorecardsQuery.queryKey,
        })
      }
      throw error
    })

  const { queryKey } = applicationQuery(applicationId)
  const shownReviews = () => queryClient.getQueryData(queryKey)?.reviews ?? []
  /** Their submitted review, once the page knows of it. Also after this form has
   * gone, when `own` is an old one. */
  const shownSubmitted = () => {
    const shown = shownReviews().find((row) => row.stageId === stage.id)?.own
    return shown?.status === 'submitted' ? shown : undefined
  }
  /** Shows the answer to a save. */
  function show(reviews: ApplicationDetails['reviews']) {
    const submitted = shownSubmitted()
    const answered = reviews.find((row) => row.stageId === stage.id)?.own
    // It never becomes a draft again: this answer came late.
    if (submitted && (!answered || answered.updatedAt <= submitted.updatedAt)) {
      return
    }
    showReviews(queryClient, applicationId, reviews)
  }

  /** The draft that is on its way to the server, and whether that then has all
   * that is in the form. */
  const sending = useRef<Promise<boolean>>(undefined)
  /** Whether the server may have something else than `saved`: no answer came. */
  const inDoubt = useRef(false)
  const { form, errors, clearErrors, formError, pending } = useForm(
    // Each note has a field, and an error, of its own.
    z.intersection(
      z.object(
        Object.fromEntries(
          traits.map((trait) => [
            noteField(trait),
            ratingNoteSchema.optional(),
          ]),
        ),
      ),
      reviewSchema.omit({ ratings: true }),
    ),
    async () => {
      const input = {
        ...reviewSchema.parse(read(box.current!)),
        ...chosenCard(),
      }
      // Keeps the form when the stage turns out to be deleted.
      onChange()
      await sending.current
      const reviews = await send(
        saveReview({ data: { ...to, ...input } }),
      ).catch((error: unknown) => {
        refused.current = true
        throw error
      })
      const answered = reviews.find((row) => row.stageId === stage.id)?.own
      if (!isSubmitted && answered) onSubmitted(answered.scorecard)
      show(reviews)
      await queryClient.invalidateQueries({ queryKey: jobsKey })
      toast.success(isSubmitted ? 'Review saved' : 'Review submitted')
      // Gone already after submitting, and they can have pressed "Edit" by now.
      if (box.current) onClose()
    },
    (message) =>
      sayNotSaved(
        `Your review was not ${isSubmitted ? 'saved' : 'submitted'}.`,
        message,
      ),
  )

  const [asking, setAsking] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [notDeleted, setNotDeleted] = useState('')
  const cancel = useRef<HTMLButtonElement>(null)
  const busy = pending || deleting
  // However the form goes, such as when its draft was deleted in another tab.
  const leaveWithFocus = useEffectEvent(() => {
    const at = document.activeElement
    const isHere =
      box.current?.contains(at) ||
      // The question goes with the form.
      at?.closest('[role=alertdialog]')
    // Or it was in a part that is disabled.
    if (busy || isHere) onLeave()
  })
  useLayoutEffect(() => () => leaveWithFocus(), [])
  async function deleteDraft() {
    takeSecondClick()
    clearErrors()
    setNotDeleted('')
    if (saved || inDoubt.current) {
      setDeleting(true)
      try {
        await sending.current
        inDoubt.current = true
        const data = { ...to, ...nothingFilled, scorecardId: null }
        show(await orRefused(saveReviewDraft({ data })))
      } catch (error) {
        const why = errorMessage(error)
        // Otherwise the draft went with its stage.
        if (why !== stageGone) {
          const at = document.activeElement
          const isElsewhere =
            !at?.contains(box.current) && !at?.closest('[role=alertdialog]')
          // Once it is submitted, there is no draft any more.
          if (!shownSubmitted() && (isElsewhere || !isOpen(box.current))) {
            sayNotSaved('Your draft was not deleted.', why)
          }
          setNotDeleted(`Your draft was not deleted. ${why}`)
          refused.current = true
          setDeleting(false)
          return
        }
        await queryClient.invalidateQueries({ queryKey: jobsKey })
        // In case that failed.
        show(
          shownReviews().flatMap((row) => {
            if (row.stageId !== stage.id) return row
            const isRead = row.hidden > 0 || row.others.length > 0
            return isRead ? { ...row, own: undefined } : []
          }),
        )
      }
    }
    // Gone already when another tab submitted, and they can have pressed "Edit".
    if (!box.current) return
    onLeave()
    onClose()
  }
  // The dialog could not give it back to a button that was disabled.
  useEffect(() => {
    if (!notDeleted || !cancel.current) return
    const at = document.activeElement
    if (at?.contains(cancel.current) || at?.closest('[role=alertdialog]')) {
      focusAgain(
        cancel.current,
        box.current?.querySelector('[role=alert]:not(:empty)'),
      )
    }
  }, [notDeleted])

  // Counts the changes. Each one starts the wait for the next save again.
  const [changes, setChanges] = useState(0)
  function changed() {
    clearErrors()
    setNotDeleted('')
    // Nothing is left to copy.
    if (isLost && !isFilled(read(box.current!))) return onClose()
    setRatings(readRatings(box.current!))
    onChange()
    if (isSubmitted) return
    // Nothing is saved of a scorecard alone.
    const isWorthSaving = saved !== undefined || isFilled(read(box.current!))
    setDraft({ text: isWorthSaving ? SAVING : '' })
    setChanges((count) => count + 1)
  }
  async function saveDraft(element: HTMLFormElement) {
    const now = filledIn(element)
    try {
      const { data, error } = reviewDraftSchema.safeParse(now)
      if (error) {
        const { path, message } = error.issues[0]!
        const rating = path[0] === 'ratings' && now.ratings[Number(path[1])]
        throw new Error(
          rating ? `Note about ${rating.trait}: ${message}` : message,
        )
      }
      inDoubt.current = true
      const reviews = await send(
        saveReviewDraft({ data: { ...to, ...data, ...chosenCard() } }),
      )
      inDoubt.current = false
      const latest = reviews.find((row) => row.stageId === stage.id)?.own
      show(reviews)
      // In another tab. `update` says so.
      if (latest?.status === 'submitted')
        return isSame(filledIn(element), latest)
      setSaved(latest)
      // With the traits that it had when it was saved.
      if (latest?.scorecard && latest.scorecard.id === chosen.current?.id) {
        chooseScorecard(latest.scorecard)
      }
      // Another change can be waiting for its turn by now.
      const isAll = isSame(filledIn(element), now)
      if (isAll) setDraft(savedLine(latest))
      return isAll
    } catch (error) {
      if (errorMessage(error) === stageGone && !isFilled(read(element))) {
        setDraft({ text: '' })
        return true
      }
      const why = isUnreachable(error)
        ? 'Check your connection.'
        : errorMessage(error)
      setDraft({ text: `Draft not saved. ${why}`, failed: true })
      return false
    }
  }
  function sendDraft(element: HTMLFormElement) {
    setDraft({ text: SAVING })
    // Not in `saveDraft`: a text that is too long fails before this is set.
    sending.current = saveDraft(element).finally(() => {
      sending.current = undefined
    })
    return sending.current
  }
  const saveSoon = useEffectEvent(() => {
    if (!box.current) return
    // One after the other, or an older text could be the last one.
    if (sending.current) return setChanges((count) => count + 1)
    if (!inDoubt.current && isSame(filledIn(box.current), saved)) {
      return setDraft(savedLine(saved))
    }
    void sendDraft(box.current)
  })
  // Again after "Submit review" or a deletion has failed, which `busy` tells.
  const waits = changes > 0 && !busy && !isSubmitted && !isLost
  useEffect(() => {
    if (!waits) return
    const timer = setTimeout(() => saveSoon(), 1000)
    return () => clearTimeout(timer)
  }, [waits, changes])

  /** The submission or deletion that is on its way. */
  const working = useRef<Promise<void>>(undefined)
  /** Whether the server did not do the last one. */
  const refused = useRef(false)
  function start(work: () => Promise<void>) {
    refused.current = false
    working.current = work().finally(() => (working.current = undefined))
  }
  useImperativeHandle(handle, () => ({
    settled: async () => {
      if (!working.current) return true
      await working.current
      return !refused.current
    },
    save: async () => {
      const element = box.current
      if (!element) return true
      const now = filledIn(element)
      if (isLost) return !isFilled(now)
      if (isSubmitted) return isSame(now, saved)
      const isDone = sending.current
        ? await sending.current
        : !inDoubt.current && isSame(now, saved)
      return isDone || !box.current || sendDraft(element)
    },
  }))

  const focusFirst = useEffectEvent(() => {
    // The first group: the stars of a trait, or the verdict.
    const all = [
      ...box.current!.querySelectorAll<HTMLInputElement>('[type=radio]'),
    ]
    const group = all.filter(({ name }) => name === all[0]?.name)
    if (autoFocus) (group.find((radio) => radio.checked) ?? group[0])?.focus()
  })
  useEffect(() => focusFirst(), [])

  // Changed in another tab meanwhile, or deleted. What someone changed here stays.
  // An answer from before the last save here is older, and says nothing.
  const update = useEffectEvent(() => {
    if (!box.current || isGone) return
    if (own && saved && own.updatedAt <= saved.updatedAt) return
    const { radios, textarea } = parts(box.current)
    const next = merge(filledIn(box.current), saved ?? empty, own ?? empty)
    // Nobody can change it any more.
    if (isSubmitted) next.scorecard = own.scorecard
    // What is left here stays with its traits.
    if (!own && isFilled(next)) next.scorecard = chosen.current
    /** Not when it is the same, or the cursor would move. */
    const fill = (field: HTMLTextAreaElement | null, text: string) => {
      if (field && field.value.trim() !== text) field.value = text
    }
    const choose = (group: HTMLInputElement[], value: number | null) => {
      for (const radio of group) radio.checked = Number(radio.value) === value
    }
    fill(textarea, next.takeaways)
    choose(radios, next.verdict)
    for (const { trait, radios: stars, note } of traitsIn(box.current)) {
      const rating = ratingOf(next, trait)
      choose(stars, rating.stars)
      fill(note, rating.note)
    }
    // A field that is not there yet starts with what is saved.
    setSaved(own)
    setRatings(next.ratings)
    chooseScorecard(next.scorecard)
    // Deleted after all.
    if (!own) setNotDeleted('')
    const isSaved = isSame(next, own)
    if (isSubmitted && saved?.status !== 'submitted') {
      // Submitted just now, or in another tab.
      if (isSaved) onClose()
      else {
        setSubmittedElsewhere(true)
        clearErrors()
        setAsking(false)
      }
    } else if (isSaved) setDraft(savedLine(own))
  })
  const known = useRef(own)
  useLayoutEffect(() => {
    // Not before an answer: `saved` is newer for a moment.
    if (known.current === own) return
    known.current = own
    update()
  }, [own])

  const leaveIfEmpty = useEffectEvent(() => {
    if (box.current && !isFilled(read(box.current))) onClose()
  })
  useLayoutEffect(() => {
    if (isGone) leaveIfEmpty()
  }, [isGone])

  // The button that found out is gone, and the text is there to be copied. It
  // also stays in view when what is above it goes away.
  useEffect(() => {
    if (!isLost || busy || !box.current) return
    // It goes at once.
    if (!isFilled(read(box.current))) return
    const { textarea } = parts(box.current)
    if (document.activeElement?.contains(box.current)) {
      textarea.focus({ preventScroll: true })
    } else if (box.current.contains(document.activeElement)) {
      for (const place of [
        box.current.querySelector('[role=alert]'),
        textarea,
      ]) {
        place?.scrollIntoView({ block: 'nearest' })
      }
    }
  }, [isLost, isGone, busy])

  // Once it is submitted, there is no draft any more.
  const error = (!isSubmitted && notDeleted) || formError
  return (
    <form
      {...form}
      ref={box}
      // Or Back fills in an older draft, and that looks like a change.
      autoComplete="off"
      onSubmit={(event) => start(() => form.onSubmit(event))}
      onChange={changed}
      data-lost={isLost || undefined}
    >
      <fieldset disabled={busy} className="grid grid-cols-1 gap-4">
        <div
          ref={root}
          className="grid grid-cols-1 gap-4 empty:hidden"
          // Its menu does not say so itself, as a field does.
          data-unsaved={
            saved && choice?.id !== saved.scorecard?.id ? '' : undefined
          }
        >
          {!isSubmitted && !isLost && (
            <ScorecardMenu
              label="Scorecard"
              name="scorecard"
              none={
                stage.scorecard.length > 0
                  ? 'Scorecard of this stage'
                  : 'No scorecard'
              }
              choices={choicesOf}
              stays={had.length > 0}
              value={choice?.id ?? ''}
              setFocus={setFocus}
              onChoose={(next) => {
                chooseScorecard(next)
                // Only those with stars or a note stay.
                setVisited([])
              }}
            />
          )}
          {traits.map((trait) => (
            <StarRating
              key={trait}
              trait={trait}
              saved={saved?.ratings.find((rating) => rating.trait === trait)}
              stars={
                ratings.find((rating) => rating.trait === trait)?.stars ?? null
              }
              isOff={!scorecard.includes(trait)}
              error={errors[noteField(trait)]}
              onFocus={() => {
                if (!visited.includes(trait)) setVisited([...visited, trait])
              }}
              onClear={changed}
            />
          ))}
        </div>
        <fieldset
          aria-describedby={errors.verdict ? verdictErrorId : undefined}
        >
          <legend className="mb-2 font-semibold">Your verdict</legend>
          <div className="grid grid-cols-2 gap-2">
            {choices.map(({ value, label }) => (
              <label
                key={value}
                className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-full border border-input px-4 font-semibold has-checked:border-primary has-checked:bg-tint-strong has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring"
              >
                <input
                  type="radio"
                  name="verdict"
                  value={value}
                  defaultChecked={saved?.verdict === value}
                  className="size-4 accent-primary"
                />
                {label}
              </label>
            ))}
          </div>
          {errors.verdict && (
            <p
              id={verdictErrorId}
              className="mt-2 text-[15px] font-semibold text-destructive"
            >
              {errors.verdict}
            </p>
          )}
        </fieldset>
        <TextareaField
          label="Takeaways (optional)"
          name="takeaways"
          defaultValue={saved?.takeaways}
          error={errors.takeaways}
          className="transition disabled:delay-300"
        />
        {(!isSubmitted || submittedElsewhere) && !isLost && (
          // Always as tall as one line, so that nothing below it moves.
          <p
            role="status"
            className={`-my-2 min-h-[1.45em] text-[15px] leading-[1.45] wrap-anywhere ${draft.failed && !isSubmitted && !deleting ? 'font-semibold text-destructive' : 'text-muted-foreground'}`}
          >
            {deleting
              ? 'Deleting draft…'
              : isSubmitted
                ? 'You submitted this review in another tab. Your changes here are not saved yet.'
                : // The error says nearly the same.
                  !(draft.failed && error) && draft.text}
          </p>
        )}
        <FormError>{isLost ? stageGone : error}</FormError>
        {!isLost && (
          <div className="flex flex-wrap gap-2">
            <SubmitButton
              pending={busy}
              size="sm"
              onClick={() => {
                takeSecondClick()
                setNotDeleted('')
              }}
            >
              {isSubmitted ? 'Save changes' : 'Submit review'}
            </SubmitButton>
            {/* At the current stage, the form is always open. */}
            {(isSubmitted || !isCurrent) && (
              <Button
                ref={cancel}
                type="button"
                variant="ghost"
                size="sm"
                className={ringRoom}
                onClick={() => {
                  if (!isSubmitted && isFilled(read(box.current!))) {
                    return setAsking(true)
                  }
                  if (!isSubmitted) {
                    start(deleteDraft)
                    return
                  }
                  takeSecondClick()
                  onLeave()
                  onClose()
                }}
              >
                Cancel
              </Button>
            )}
          </div>
        )}
      </fieldset>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            cancel.current?.focus({ preventScroll: true })
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this draft?</AlertDialogTitle>
            <AlertDialogDescription>
              Everything you filled in for {stage.name} will be deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => takeSecondClick()}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                // It can still be clicked while it fades out.
                if (asking) start(deleteDraft)
              }}
            >
              Delete draft
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  )
}
