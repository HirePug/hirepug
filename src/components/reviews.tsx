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
import type { ReactNode } from 'react'
import { toast } from 'sonner'
import {
  sayNotSaved,
  useAction,
  useRefusalToast,
} from '#/components/actions.tsx'
import { personName } from '#/components/feedback.tsx'
import {
  FormError,
  SubmitButton,
  TextareaField,
  errorMessage,
  useForm,
} from '#/components/form.tsx'
import { Initials } from '#/components/initials.tsx'
import { Section } from '#/components/page.tsx'
import { isUnreachable } from '#/components/problem-page.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  reviewDraftSchema,
  reviewSchema,
  stageGone,
  verdicts,
} from '#/lib/application.ts'
import {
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
type Review = Pick<Own, 'id' | 'author' | 'verdict' | 'takeaways' | 'isEdited'>
type Stage = { id: string; name: string }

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
    ...open.filter(({ id }) => !has(stages, id)),
  ]
  return (
    <Section title="Reviews">
      {shown.map((stage) => (
        <StageReviews
          key={stage.id}
          applicationId={application.id}
          stage={stage}
          reviews={of(stage.id)}
          isCurrent={stage.id === stageId}
          isGone={!has(stages, stage.id)}
          isOpen={has(open, stage.id)}
          onOpen={() =>
            setOpen((all) => (has(all, stage.id) ? all : [...all, stage]))
          }
          onClose={() =>
            setOpen((all) => all.filter(({ id }) => id !== stage.id))
          }
        />
      ))}
      {reviews
        .filter((row) => row.stageId === null)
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
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  const id = useId()
  return (
    <div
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
  const hasForm = isSubmitted
    ? editing
    : isCurrent || isOpen || own !== undefined

  // The form goes away, and the focus with it. Someone can be in another field
  // by now, as with a note.
  const closed = useRef(false)
  const edit = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (hasForm || !closed.current) return
    closed.current = false
    if (document.activeElement?.contains(edit.current)) edit.current?.focus()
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
    setSkipping(true)
    skipped.current = true
    const worked = await run(
      () => skipReview({ data: { applicationId, stageId: stage.id } }),
      'Reviews shown',
    )
    if (!worked) skipped.current = false
    setSkipping(false)
  }

  const submitted = isSubmitted ? [...others, own] : others
  return (
    <StagePart title={isGone ? `${stage.name} (deleted stage)` : stage.name}>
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
      {submitted.length > 0 && (
        <div ref={readable} tabIndex={-1} className="grid grid-cols-1 gap-4">
          <Summary reviews={submitted} />
          <ul className="grid gap-4">
            {submitted.map(
              (review) =>
                !(review === own && hasForm) && (
                  <ReviewItem
                    key={review.id}
                    review={review}
                    action={
                      review === own && (
                        <Button
                          ref={edit}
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
      )}
      {hasForm ? (
        <ReviewForm
          applicationId={applicationId}
          stage={stage}
          own={own}
          isGone={isGone}
          // From "Edit" or "Add review".
          autoFocus={isOpen}
          onChange={onOpen}
          onSubmittedElsewhere={() => setEditing(true)}
          onSaved={() => (closed.current = true)}
          onClose={() => {
            // Not after submitting: they can have pressed "Edit" by now.
            if (isSubmitted) setEditing(false)
            onClose()
          }}
        />
      ) : (
        !isSubmitted && (
          <Button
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
  review: { author, verdict, takeaways, isEdited },
  action,
}: {
  review: Review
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
        {takeaways && (
          <p className="wrap-anywhere whitespace-pre-line text-muted-foreground">
            {takeaways}
          </p>
        )}
      </div>
    </li>
  )
}

const parts = (form: HTMLFormElement) => ({
  radios: [...form.querySelectorAll<HTMLInputElement>('[type=radio]')],
  textarea: form.querySelector('textarea')!,
})

/** What is in the form, also while it is disabled. */
function read(form: HTMLFormElement) {
  const { radios, textarea } = parts(form)
  const chosen = radios.find((radio) => radio.checked)
  return {
    verdict: chosen ? Number(chosen.value) : null,
    takeaways: textarea.value.trim(),
  }
}

const isSame = (
  { verdict, takeaways }: ReturnType<typeof read>,
  saved?: ReturnType<typeof read>,
) =>
  verdict === (saved?.verdict ?? null) && takeaways === (saved?.takeaways ?? '')

const SAVING = 'Saving draft…'
const SAVED = 'Draft saved'

/** Writes a review for a stage, which saves itself as a draft. Or changes the
 * submitted one, which does not. */
function ReviewForm({
  applicationId,
  stage,
  own,
  isGone,
  autoFocus,
  onChange,
  onSubmittedElsewhere,
  onSaved,
  onClose,
}: {
  applicationId: string
  stage: Stage
  own?: Own
  isGone: boolean
  autoFocus: boolean
  onChange: () => void
  /** In another tab, while there was a change here. */
  onSubmittedElsewhere: () => void
  onSaved: () => void
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const orRefused = useRefusalToast()
  const box = useRef<HTMLFormElement>(null)
  const verdictErrorId = useId()
  const isSubmitted = own?.status === 'submitted'
  /** The latest that the server has, as far as this form knows. */
  const [saved, setSaved] = useState(own)
  const [draft, setDraft] = useState<{ text: string; failed?: boolean }>(
    own ? { text: SAVED } : { text: '' },
  )
  const [foundGone, setFoundGone] = useState(false)
  const isLost = isGone || foundGone
  const to = { applicationId, stageId: stage.id }

  const send = <T,>(saving: Promise<T>) =>
    orRefused(saving).catch((error: unknown) => {
      if (errorMessage(error) === stageGone) {
        setFoundGone(true)
        void queryClient.invalidateQueries({ queryKey: jobsKey })
      }
      throw error
    })

  /** The draft that is on its way to the server. */
  const sending = useRef<Promise<void>>(undefined)
  const { form, errors, clearErrors, formError, pending } = useForm(
    reviewSchema,
    async (input) => {
      // Keeps the form when the stage turns out to be deleted.
      onChange()
      await sending.current
      const reviews = await send(saveReview({ data: { ...to, ...input } }))
      onSaved()
      showReviews(queryClient, applicationId, reviews)
      await queryClient.invalidateQueries({ queryKey: jobsKey })
      toast.success(isSubmitted ? 'Review saved' : 'Review submitted')
      onClose()
    },
    (message) =>
      sayNotSaved(
        `Your review was not ${isSubmitted ? 'saved' : 'submitted'}.`,
        message,
      ),
  )

  // Counts the changes. Each one starts the wait for the next save again.
  const [changes, setChanges] = useState(0)
  function changed() {
    clearErrors()
    onChange()
    if (isSubmitted) return
    setDraft({ text: SAVING })
    setChanges((count) => count + 1)
  }
  async function saveDraft(element: HTMLFormElement) {
    const now = read(element)
    try {
      const { data, error } = reviewDraftSchema.safeParse(now)
      if (error) throw new Error(error.issues[0]?.message)
      const reviews = await send(saveReviewDraft({ data: { ...to, ...data } }))
      const latest = reviews.find((row) => row.stageId === stage.id)?.own
      if (latest?.status === 'submitted') onSubmittedElsewhere()
      else setSaved(latest)
      showReviews(queryClient, applicationId, reviews)
      // Another change can be waiting for its turn by now.
      if (isSame(read(element), now)) setDraft({ text: SAVED })
    } catch (error) {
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
    if (isSame(read(box.current), saved)) {
      return setDraft({ text: saved ? SAVED : '' })
    }
    setDraft({ text: SAVING })
    // Not in `saveDraft`: a text that is too long fails before this is set.
    sending.current = saveDraft(box.current).finally(() => {
      sending.current = undefined
    })
  })
  // Again after "Submit review" has failed, which `pending` tells.
  const waits = changes > 0 && !pending && !isSubmitted && !isLost
  useEffect(() => {
    if (!waits) return
    const timer = setTimeout(() => saveSoon(), 1000)
    return () => clearTimeout(timer)
  }, [waits, changes])

  const start = useEffectEvent(() => {
    const { radios } = parts(box.current!)
    if (autoFocus) (radios.find((radio) => radio.checked) ?? radios[0])?.focus()
    // Changed before the page's scripts have run.
    if (!isSame(read(box.current!), saved)) changed()
  })
  useEffect(() => start(), [])

  // Changed in another tab meanwhile. What someone changed here stays. An answer
  // from before the last save here is older, and says nothing.
  useLayoutEffect(() => {
    if (!box.current || !own) return
    if (saved && own.updatedAt <= saved.updatedAt) return
    const { radios, textarea } = parts(box.current)
    const now = read(box.current)
    if (now.takeaways === (saved?.takeaways ?? '')) {
      textarea.value = own.takeaways
    }
    if (now.verdict === (saved?.verdict ?? null)) {
      for (const radio of radios) {
        radio.checked = Number(radio.value) === own.verdict
      }
    }
    setSaved(own)
    if (isSame(read(box.current), own)) setDraft({ text: SAVED })
  }, [own, saved])

  // The button that found out is gone, and the text is there to be copied.
  useEffect(() => {
    if (isLost && document.activeElement === document.body) {
      box.current?.querySelector('textarea')?.focus({ preventScroll: true })
    }
  }, [isLost])

  return (
    <form
      {...form}
      ref={box}
      onChange={changed}
      data-lost={isLost || undefined}
    >
      <fieldset disabled={pending} className="grid grid-cols-1 gap-4">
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
        {!isSubmitted && !isLost && (
          // Always as tall as one line, so that nothing below it moves.
          <p
            role="status"
            className={`-my-2 min-h-[1.45em] text-[15px] leading-[1.45] wrap-anywhere ${draft.failed ? 'font-semibold text-destructive' : 'text-muted-foreground'}`}
          >
            {draft.text}
          </p>
        )}
        <FormError>{isLost ? stageGone : formError}</FormError>
        {!isLost && (
          <div className="flex flex-wrap gap-2">
            <SubmitButton pending={pending} size="sm">
              {isSubmitted ? 'Save changes' : 'Submit review'}
            </SubmitButton>
            {isSubmitted && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  onSaved()
                  onClose()
                }}
              >
                Cancel
              </Button>
            )}
          </div>
        )}
      </fieldset>
    </form>
  )
}
