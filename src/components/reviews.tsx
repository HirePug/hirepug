import { useQueryClient } from '@tanstack/react-query'
import { useHydrated } from '@tanstack/react-router'
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import type { ReactNode, Ref } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import {
  sayNotSaved,
  useAction,
  useRefusalToast,
} from '#/components/actions.tsx'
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
import {
  StarRating,
  Stars,
  noteField,
  readRatings,
  traitsIn,
} from '#/components/star-rating.tsx'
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
import { Button } from '#/components/ui/button.tsx'
import {
  ratingNoteSchema,
  reviewDraftSchema,
  reviewSchema,
  stageGone,
  verdicts,
} from '#/lib/application.ts'
import type { Rating } from '#/lib/application.ts'
import {
  applicationQuery,
  saveReview,
  saveReviewDraft,
  showReviews,
  skipReview,
} from '#/lib/functions/applications.ts'
import type { ApplicationDetails } from '#/lib/functions/applications.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'

// What each person thinks of a candidate, stage by stage. The server sends
// nothing of other people's reviews until the viewer has submitted their own or
// skipped it.

type OfStage = ApplicationDetails['reviews'][number]
type Own = NonNullable<OfStage['own']>
type Review = Pick<
  Own,
  'id' | 'author' | 'verdict' | 'ratings' | 'takeaways' | 'isEdited'
>
type Stage = Pick<
  ApplicationDetails['stages'][number],
  'id' | 'name' | 'scorecard'
>

const choices = ([1, 2, 3, 4] as const).map((value) => ({
  value,
  label: verdicts[value],
}))

export function Reviews({ application }: { application: ApplicationDetails }) {
  const { stages, stageId, reviews } = application
  // Where someone opened or changed a form. It stays, with its text, also when
  // the candidate moves on or the stage is deleted.
  const [open, setOpen] = useState<Stage[]>([])
  const has = (list: Stage[], id: string) => list.some((row) => row.id === id)
  const of = (id: string) => reviews.find((row) => row.stageId === id)
  const shown = [
    ...stages.filter(({ id }) => id === stageId),
    ...stages
      .filter(({ id }) => id !== stageId && (of(id) || has(open, id)))
      .reverse(),
  ].map(({ id, name, scorecard }) => {
    const own = of(id)?.own
    const isWriting =
      own?.status !== 'submitted' && (id === stageId || own !== undefined)
    return { id, name, scorecard, hasForm: isWriting || has(open, id) }
  })
  // A form keeps its place when its stage is deleted, until it says that it can
  // go.
  const [last, setLast] = useState<typeof shown>([])
  const gone = last.filter(({ id, hasForm }) => hasForm && !has(stages, id))
  for (const stage of gone) shown.splice(last.indexOf(stage), 0, stage)
  if (JSON.stringify(shown) !== JSON.stringify(last)) setLast(shown)
  const ofDeleted = (name: string) =>
    reviews.find((row) => row.stageId === null && row.stageName === name)
  return (
    <Section title="Reviews">
      {shown.map((stage) => (
        <StageReviews
          key={stage.id}
          applicationId={application.id}
          stage={stage}
          reviews={has(gone, stage.id) ? ofDeleted(stage.name) : of(stage.id)}
          isCurrent={stage.id === stageId}
          isGone={has(gone, stage.id)}
          isOpen={has(open, stage.id) || has(gone, stage.id)}
          onOpen={() =>
            setOpen((all) => (has(all, stage.id) ? all : [...all, stage]))
          }
          onClose={() => {
            setOpen((all) => all.filter(({ id }) => id !== stage.id))
            setLast((all) => all.filter(({ id }) => id !== stage.id))
          }}
        />
      ))}
      {reviews
        .filter(
          (row) =>
            row.stageId === null &&
            !gone.some(({ name }) => name === row.stageName),
        )
        .map(({ stageName, others }) => (
          <StagePart key={stageName} title={`${stageName} (deleted stage)`}>
            <Summary reviews={others} />
            <ul className="grid gap-4">
              {others.map((review) => (
                <ReviewItem key={review.id} review={review} />
              ))}
            </ul>
          </StagePart>
        ))}
    </Section>
  )
}

function StagePart({
  ref,
  title,
  children,
}: {
  ref?: Ref<HTMLDivElement>
  title: string
  children: ReactNode
}) {
  const id = useId()
  return (
    <div
      ref={ref}
      role="group"
      aria-labelledby={id}
      className="grid grid-cols-1 gap-4 border-border not-first:border-t not-first:pt-5"
    >
      <h3 id={id} className="text-[17px] font-bold wrap-anywhere">
        {title}
      </h3>
      {children}
    </div>
  )
}

function StageReviews({
  applicationId,
  stage,
  reviews: { own, hidden, others } = {
    own: undefined,
    hidden: 0,
    others: [],
  },
  isCurrent,
  isGone,
  isOpen,
  onOpen,
  onClose,
}: {
  applicationId: string
  stage: Stage
  reviews?: Pick<OfStage, 'own' | 'hidden' | 'others'>
  isCurrent: boolean
  isGone: boolean
  isOpen: boolean
  onOpen: () => void
  onClose: () => void
}) {
  const run = useAction(jobsKey)
  const hydrated = useHydrated()
  const hintId = useId()
  const isSubmitted = own?.status === 'submitted'
  const [editing, setEditing] = useState(false)
  const isWriting = isCurrent || isOpen || own !== undefined
  // So that the form of a draft is still there when the draft turns out to be
  // submitted in another tab. It then says itself whether it can go.
  if (!isSubmitted && editing !== isWriting) setEditing(isWriting)
  const hasForm = isSubmitted ? editing : isWriting
  /** Counts how often the form was closed. The next one starts afresh. */
  const [closings, setClosings] = useState(0)

  // The form goes away, and the focus with it. Someone can be in another field
  // by now, as with a note.
  const closed = useRef(false)
  /** "Edit" or "Add review". */
  const opener = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (hasForm || !closed.current) return
    closed.current = false
    if (document.activeElement?.contains(opener.current)) {
      opener.current?.focus()
    }
  }, [hasForm])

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
    const worked = await run(
      () =>
        skipReview({ data: { applicationId, stageId: stage.id } }).catch(
          (error: unknown) => {
            if (errorMessage(error) !== stageGone) throw error
            closed.current = true
            // A form with text says by itself to copy it.
            throw new Error('This stage does not exist any more.')
          },
        ),
      'Reviews shown',
    )
    if (!worked) skipped.current = false
    setSkipping(false)
  }

  // The whole stage can leave the section, with the form or that button.
  const part = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const section = part.current?.closest('section')
    return () => {
      if (!closed.current && !skipped.current) return
      if (!section?.isConnected) return
      if (!document.activeElement?.contains(section)) return
      section.tabIndex = -1
      section.role = 'group'
      section.ariaLabel = 'Reviews'
      section.focus({ preventScroll: true })
    }
  }, [])

  const submitted = isSubmitted ? [...others, own] : others
  const list = submitted.length > 0 && (
    <div
      ref={readable}
      tabIndex={-1}
      // A larger box would be wider than its part.
      className="grid grid-cols-1 gap-4 rounded-lg outline-offset-8"
    >
      <Summary reviews={submitted} />
      <ul className="grid gap-4">
        {submitted.map(
          (review) =>
            !(review === own && hasForm) && (
              <ReviewItem
                key={review.id}
                review={review}
                traits={stage.scorecard}
                action={
                  review === own && (
                    <Button
                      ref={opener}
                      variant="ghost"
                      size="sm"
                      disabled={!hydrated}
                      className="-my-2 ml-auto"
                      onClick={() => {
                        onOpen()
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
    <StagePart
      ref={part}
      title={isGone ? `${stage.name} (deleted stage)` : stage.name}
    >
      {hidden > 0 && (
        <div className="grid justify-items-start gap-2 rounded-2xl bg-tint px-4 py-3">
          <p>
            {hidden === 1 ? '1 review is' : `${hidden} reviews are`} hidden
            until you submit yours.
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={!hydrated}
            aria-disabled={skipping}
            aria-describedby={hintId}
            className="transition aria-disabled:opacity-50 aria-disabled:delay-300"
            onClick={skip}
          >
            Skip and show reviews
          </Button>
          <p id={hintId} className="text-[15px] text-muted-foreground">
            The timeline will say that you did.
          </p>
        </div>
      )}
      {!isGone && list}
      {hasForm ? (
        <ReviewForm
          key={closings}
          applicationId={applicationId}
          stage={stage}
          own={own}
          isGone={isGone}
          isCurrent={isCurrent}
          // From "Edit" or "Add review".
          autoFocus={isOpen}
          onChange={onOpen}
          onLeave={() => (closed.current = true)}
          onClose={() => {
            setEditing(false)
            setClosings((count) => count + 1)
            onClose()
          }}
        />
      ) : (
        !isSubmitted && (
          <Button
            ref={opener}
            variant="secondary"
            size="sm"
            disabled={!hydrated}
            className="justify-self-start"
            onClick={onOpen}
          >
            Add review
          </Button>
        )
      )}
      {/* So that they do not push the text away. */}
      {isGone && list}
    </StagePart>
  )
}

/** Such as "1 × No, 1 × Strong yes". */
function Summary({ reviews }: { reviews: Review[] }) {
  return (
    <p className="font-semibold">
      {choices
        .map(({ value, label }) => ({
          label,
          count: reviews.filter((row) => row.verdict === value).length,
        }))
        .filter(({ count }) => count > 0)
        .map(({ label, count }) => `${count} × ${label}`)
        .join(', ')}
    </p>
  )
}

function ReviewItem({
  review: { author, verdict, ratings, takeaways, isEdited },
  traits = [],
  action,
}: {
  review: Review
  /** Of the scorecard, for the order. */
  traits?: string[]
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

/** Those that are no longer on the scorecard come last. */
function inOrderOf(traits: string[], ratings: Rating[]) {
  const place = ({ trait }: Rating) =>
    traits.includes(trait) ? traits.indexOf(trait) : traits.length
  return [...ratings].sort((a, b) => place(a) - place(b))
}

const parts = (form: HTMLFormElement) => ({
  radios: [...form.querySelectorAll<HTMLInputElement>('[name=verdict]')],
  textarea: form.querySelector<HTMLTextAreaElement>('[name=takeaways]')!,
})

type Filled = { verdict: number | null; takeaways: string; ratings: Rating[] }

/** What is in the form, also while it is disabled. */
function read(form: HTMLFormElement): Filled {
  const { radios, textarea } = parts(form)
  const chosen = radios.find((radio) => radio.checked)
  return {
    verdict: chosen ? Number(chosen.value) : null,
    takeaways: textarea.value.trim(),
    ratings: readRatings(form),
  }
}

const empty = { verdict: null, takeaways: '', ratings: [] }
const ratingOf = (review: Filled, trait: string): Rating =>
  review.ratings.find((rating) => rating.trait === trait) ?? {
    trait,
    stars: null,
    note: '',
  }

const isSame = (now: Filled, saved: Filled = empty) =>
  now.verdict === saved.verdict &&
  now.takeaways === saved.takeaways &&
  now.ratings.length === saved.ratings.length &&
  now.ratings.every(({ trait, stars, note }) => {
    const other = ratingOf(saved, trait)
    return stars === other.stars && note === other.note
  })
const isFilled = (review?: Filled) => !isSame(empty, review)

/** What is left in the form when the server turns out to have `theirs`: each part
 * of it, unless it was changed here since `saved`. */
function merge(now: Filled, saved: Filled, theirs: Filled): Filled {
  const pick = <T,>(mine: T, before: T, other: T) =>
    mine === before ? other : mine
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
  }
}

const SAVING = 'Saving draft…'
/** What the line under the form says about what the server has. */
const savedLine = (draft?: Filled) => ({
  text: isFilled(draft) ? 'Draft saved' : '',
})

/** Writes a review for a stage, which saves itself as a draft. Or changes the
 * submitted one, which does not. */
function ReviewForm({
  applicationId,
  stage,
  own,
  isGone,
  isCurrent,
  autoFocus,
  onChange,
  onLeave,
  onClose,
}: {
  applicationId: string
  stage: Stage
  own?: Own
  isGone: boolean
  isCurrent: boolean
  autoFocus: boolean
  onChange: () => void
  /** Before the form goes away together with the focus. */
  onLeave: () => void
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const orRefused = useRefusalToast()
  const isOpen = useIsOpen()
  const hydrated = useHydrated()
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

  /** What the form has for the traits, to show it. */
  const [ratings, setRatings] = useState(own?.ratings ?? [])
  /** Traits that someone was at. They stay when they leave the scorecard, or the
   * focus would be on nothing. */
  const [visited, setVisited] = useState<string[]>([])
  const traits = [
    ...new Set([
      ...stage.scorecard,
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
  /** Shows the answer to a save. A review of theirs for another stage that is not
   * in it went with its stage, or was deleted in another tab. Only all of the
   * application tells which, so until that is there, the other stages stay as they
   * are: the page may have the only copy of a text. */
  function show(reviews: ApplicationDetails['reviews']) {
    const submitted = shownSubmitted()
    const answered = reviews.find((row) => row.stageId === stage.id)?.own
    // It never becomes a draft again: this answer came late.
    if (submitted && (!answered || answered.updatedAt <= submitted.updatedAt)) {
      return
    }
    const others = shownReviews().filter((row) => row.stageId !== stage.id)
    const isMissing = others.some(
      (row) =>
        row.own &&
        !reviews.some((now) => now.own && now.stageId === row.stageId),
    )
    if (!isMissing) return showReviews(queryClient, applicationId, reviews)
    const here = reviews.filter((row) => row.stageId === stage.id)
    showReviews(queryClient, applicationId, [...others, ...here])
    void queryClient.invalidateQueries({ queryKey })
  }

  /** The draft that is on its way to the server. */
  const sending = useRef<Promise<void>>(undefined)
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
      const input = reviewSchema.parse(read(box.current!))
      // Keeps the form when the stage turns out to be deleted.
      onChange()
      await sending.current
      const reviews = await send(saveReview({ data: { ...to, ...input } }))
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
        show(await orRefused(saveReviewDraft({ data: { ...to, ...empty } })))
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
    setDraft({ text: SAVING })
    setChanges((count) => count + 1)
  }
  async function saveDraft(element: HTMLFormElement) {
    const now = read(element)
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
      const reviews = await send(saveReviewDraft({ data: { ...to, ...data } }))
      inDoubt.current = false
      const latest = reviews.find((row) => row.stageId === stage.id)?.own
      show(reviews)
      // In another tab. `update` says so.
      if (latest?.status === 'submitted') return
      setSaved(latest)
      // Another change can be waiting for its turn by now.
      if (isSame(read(element), now)) setDraft(savedLine(latest))
    } catch (error) {
      if (errorMessage(error) === stageGone && !isFilled(read(element))) {
        return setDraft({ text: '' })
      }
      const why = isUnreachable(error)
        ? 'Check your connection.'
        : errorMessage(error)
      setDraft({ text: `Draft not saved. ${why}`, failed: true })
    }
  }
  const saveSoon = useEffectEvent(() => {
    if (!box.current) return
    // One after the other, or an older text could be the last one.
    if (sending.current) return setChanges((count) => count + 1)
    if (!inDoubt.current && isSame(read(box.current), saved)) {
      return setDraft(savedLine(saved))
    }
    setDraft({ text: SAVING })
    // Not in `saveDraft`: a text that is too long fails before this is set.
    sending.current = saveDraft(box.current).finally(() => {
      sending.current = undefined
    })
  })
  // Again after "Submit review" or a deletion has failed, which `busy` tells.
  const waits = changes > 0 && !busy && !isSubmitted && !isLost
  useEffect(() => {
    if (!waits) return
    const timer = setTimeout(() => saveSoon(), 1000)
    return () => clearTimeout(timer)
  }, [waits, changes])

  const start = useEffectEvent(() => {
    // The first group: the stars of a trait, or the verdict.
    const all = [
      ...box.current!.querySelectorAll<HTMLInputElement>('[type=radio]'),
    ]
    const group = all.filter(({ name }) => name === all[0]?.name)
    if (autoFocus) (group.find((radio) => radio.checked) ?? group[0])?.focus()
    // Changed before the page's scripts have run.
    if (!isSame(read(box.current!), saved)) changed()
  })
  useEffect(() => start(), [])

  // Changed in another tab meanwhile, or deleted. What someone changed here stays.
  // An answer from before the last save here is older, and says nothing.
  const update = useEffectEvent(() => {
    if (!box.current || isGone) return
    if (own && saved && own.updatedAt <= saved.updatedAt) return
    const { radios, textarea } = parts(box.current)
    const next = merge(read(box.current), saved ?? empty, own ?? empty)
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
      onChange={changed}
      data-lost={isLost || undefined}
    >
      <fieldset disabled={busy} className="grid grid-cols-1 gap-4">
        {traits.map((trait) => (
          <StarRating
            key={trait}
            trait={trait}
            saved={saved?.ratings.find((rating) => rating.trait === trait)}
            stars={
              ratings.find((rating) => rating.trait === trait)?.stars ?? null
            }
            isOff={!stage.scorecard.includes(trait)}
            error={errors[noteField(trait)]}
            onFocus={() => {
              if (!visited.includes(trait)) setVisited([...visited, trait])
            }}
            onClear={changed}
          />
        ))}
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
                disabled={!hydrated}
                className={ringRoom}
                onClick={() => {
                  if (!isSubmitted && isFilled(read(box.current!))) {
                    return setAsking(true)
                  }
                  if (!isSubmitted) return void deleteDraft()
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
                if (asking) void deleteDraft()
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
