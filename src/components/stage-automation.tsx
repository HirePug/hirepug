import { useEffect, useId, useRef, useState } from 'react'
import { whileBusy } from '#/components/actions.tsx'
import { takeSecondClick } from '#/components/click-beside.ts'
import {
  EmailFields,
  EmailNotSetUp,
  SenderField,
  useSender,
} from '#/components/email-composer.tsx'
import {
  FormError,
  NativeSelectField,
  SubmitButton,
  errorMessage,
  useForm,
} from '#/components/form.tsx'
import type { ScorecardPanel } from '#/components/stage-list.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Switch } from '#/components/ui/switch.tsx'
import {
  automaticEmailChanged,
  automaticEmailSchema,
  cannotSendText,
  emailDelays,
  emailSchema,
  senderRefused,
} from '#/lib/email-templates.ts'
import type { AutomaticEmail } from '#/lib/email-templates.ts'
import type { getJob } from '#/lib/functions/jobs.ts'
import { keysOf } from '#/lib/jobs.ts'

type Job = Awaited<ReturnType<typeof getJob>>
type Saved = Job['automaticEmails'][number]

/** The first choice in "From". */
const mover = { id: '', name: 'Whoever moves the candidate', email: '' }

const nameOf = ({ sender }: Saved) => sender ?? 'Deleted user'

/** What the row of a stage says of its automatic email. */
export function AutomaticEmailLine({
  email,
  senders,
}: {
  email: Saved
  senders: Job['senders']
}) {
  const isGone = email.sendAs && !senders.some(({ id }) => id === email.sendAs)
  return (
    <span className={isGone ? undefined : 'lg:line-clamp-2'}>
      {!email.active && (
        <>
          <Badge variant="outline" className="align-middle">
            Paused
          </Badge>{' '}
        </>
      )}
      {isGone ? (
        `Automatic email: ${cannotSendText(nameOf(email))}`
      ) : (
        <>
          {`Automatic email after ${emailDelays[email.delayMinutes]}: `}
          {/* On lines of its own where the row is narrow, so that its start shows. */}
          <span className="max-lg:line-clamp-2">{email.subject}</span>
        </>
      )}
    </span>
  )
}

/** The form for the automatic email of a stage. */
export function AutomaticEmailForm({
  stage,
  saved,
  job: { senders, viewerId, isSample },
  busy,
  onSave,
  onCancel,
}: {
  /** Its name. */
  stage: string
  /** What the stage has now, if it has one. */
  saved?: Saved
  job: Pick<Job, 'senders' | 'viewerId' | 'isSample'>
  /** Throws what went wrong. `original` is what the change was made to. */
  onSave: (
    next: AutomaticEmail | null,
    original: AutomaticEmail | null,
  ) => Promise<void>
} & Pick<ScorecardPanel, 'busy' | 'onCancel'>) {
  const aboutId = useId()
  const pausedId = useId()
  // What the fields were filled with. They keep it when newer data arrives, which
  // the server then says.
  const [start] = useState(saved)
  const [original, setOriginal] = useState(saved)
  const latest = useRef(saved)
  useEffect(() => {
    latest.current = saved
  }, [saved])
  const choices = [mover, ...senders]
  const sender = useSender(
    choices,
    start?.sendAs ? { id: start.sendAs, name: nameOf(start) } : mover,
  )
  const [delayMinutes, setDelayMinutes] = useState(start?.delayMinutes ?? 30)
  const [active, setActive] = useState(start?.active ?? true)
  const [removing, setRemoving] = useState(false)

  /** The second click of a double click does not land on what is below. */
  function close() {
    takeSecondClick()
    onCancel()
  }
  async function save(next: AutomaticEmail | null) {
    if (
      next &&
      original &&
      !sender.gone &&
      keysOf(next).every((key) => next[key] === original[key])
    ) {
      return close()
    }
    try {
      // Without what the page adds to it.
      await onSave(
        next,
        automaticEmailSchema.nullable().parse(original ?? null),
      )
      // Not before: after a refusal, the next press must count.
      takeSecondClick()
    } catch (error) {
      const message = errorMessage(error)
      if (message === senderRefused) throw new Error(sender.refusal)
      if (message !== automaticEmailChanged) throw error
      setOriginal(latest.current)
      throw new Error(
        `${message} If you ${next ? 'save again, yours replaces theirs' : 'press Remove again, theirs is removed'}.`,
      )
    }
  }
  const {
    form,
    errors,
    setErrors,
    formError,
    clearErrors,
    pending: saving,
  } = useForm(emailSchema, (text) =>
    save({ ...text, sendAs: sender.from.id || null, delayMinutes, active }),
  )
  const pending = saving || removing
  async function remove() {
    if (pending || busy) return
    clearErrors()
    setRemoving(true)
    try {
      await save(null)
    } catch (error) {
      setErrors({ form: errorMessage(error) })
    }
    setRemoving(false)
  }

  const element = useRef<HTMLFormElement>(null)
  useEffect(() => element.current?.querySelector('select')?.focus(), [])
  const isChanged =
    sender.from.id !== (start?.sendAs ?? '') ||
    delayMinutes !== (start?.delayMinutes ?? 30)
  return (
    <form
      {...form}
      ref={element}
      data-saving={pending ? '' : undefined}
      aria-label={`Automatic email of ${stage}`}
      aria-describedby={aboutId}
      className="max-w-lg"
    >
      <div
        data-unsaved={isChanged ? '' : undefined}
        className="grid grid-cols-1 gap-4"
      >
        <p
          id={aboutId}
          className="text-[15px] leading-[1.45] text-muted-foreground"
        >
          Sent to each candidate whom someone on your team moves to this stage.
          Moving them out again before it goes, or rejecting them, cancels it.
        </p>
        {isSample && (
          <p className="rounded-2xl bg-cream px-4 py-3 leading-normal">
            Sample candidates never get emails.
          </p>
        )}
        <EmailNotSetUp />
        <SenderField
          sender={sender}
          senders={choices}
          viewerId={viewerId}
          disabled={pending}
          formError={formError}
          onChange={clearErrors}
        />
        <EmailFields
          subject={start?.subject}
          body={start?.body}
          errors={errors}
          readOnly={pending}
        />
        <NativeSelectField
          label="Send after"
          name="delayMinutes"
          value={delayMinutes}
          disabled={pending}
          onChange={({ target }) =>
            setDelayMinutes(
              automaticEmailSchema.shape.delayMinutes.parse(
                Number(target.value),
              ),
            )
          }
        >
          {Object.entries(emailDelays).map(([minutes, text]) => (
            <option key={minutes} value={minutes}>
              {text}
            </option>
          ))}
        </NativeSelectField>
        <div className="grid justify-items-start">
          {/* As large as a finger needs. The outline is around all of it. */}
          <label className="-mx-2 flex min-h-11 cursor-pointer items-center gap-2 rounded-full px-2 text-[15px] font-semibold has-focus-visible:outline-3 has-focus-visible:-outline-offset-3 has-focus-visible:outline-ring">
            Active
            <Switch
              checked={active}
              // What the page compares it with before someone leaves.
              defaultChecked={start?.active ?? true}
              onCheckedChange={setActive}
              disabled={pending}
              aria-describedby={pausedId}
              className="focus-visible:border-transparent focus-visible:ring-0 disabled:delay-300"
            />
          </label>
          <p
            id={pausedId}
            role="status"
            className="text-[15px] leading-[1.45] text-muted-foreground"
          >
            {!active &&
              'Paused. Nobody gets this email, also not the people it is waiting for.'}
          </p>
        </div>
        <FormError>{formError ?? errors.form}</FormError>
        <div className="flex flex-wrap items-center gap-2">
          <SubmitButton pending={pending || busy} size="sm">
            Save
          </SubmitButton>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="px-3.5"
            onClick={close}
          >
            Cancel
          </Button>
          {saved && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              // Not disabled, which would lose the focus.
              aria-disabled={pending || busy}
              className={`px-3.5 text-muted-foreground ${whileBusy}`}
              onClick={remove}
            >
              Remove
            </Button>
          )}
        </div>
      </div>
    </form>
  )
}
