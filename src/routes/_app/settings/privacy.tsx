import {
  skipToken,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query'
import { createFileRoute, useHydrated } from '@tanstack/react-router'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ExportLink } from '#/components/export-link.tsx'
import { TextareaField, errorMessage, ringRoom } from '#/components/form.tsx'
import { Section } from '#/components/page.tsx'
import { keepOpen } from '#/components/problem-page.tsx'
import { Chip, SaveBar } from '#/components/save-bar.tsx'
import { noteClass } from '#/components/slug-field.tsx'
import type { FieldNote } from '#/components/slug-field.tsx'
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
import { Input } from '#/components/ui/input.tsx'
import {
  countExpired,
  privacySettingsQuery,
  saveRetention,
  saveRetentionConsent,
} from '#/lib/functions/privacy.ts'
import { defaultRetentionConsent } from '#/lib/application.ts'
import { isOutdatedError } from '#/lib/page-organization.ts'
import { retentionConsentSchema } from '#/lib/schemas.ts'
import type { RetentionConsent, RetentionPeriods } from '#/lib/schemas.ts'
import { daysOf } from '#/lib/settings.ts'

export const Route = createFileRoute('/_app/settings/privacy')({
  // As for job details: the forms start with the newest values.
  loader: {
    staleReloadMode: 'blocking',
    handler: async ({ context, cause }) => {
      await context.queryClient
        .fetchQuery(privacySettingsQuery)
        .catch(keepOpen(cause))
    },
  },
  head: () => ({ meta: [{ title: 'Privacy · HirePug' }] }),
  component: PrivacySettings,
})

const CHOICES = [
  ['90 days', 90],
  ['6 months', 180],
  ['1 year', 365],
  ['2 years', 730],
] as const

const PERIODS = [
  [
    'withConsent',
    'With consent',
    'For people who ticked the box to be kept for future openings.',
  ],
  [
    'withoutConsent',
    'Without consent',
    'For everyone else, including people your team added.',
  ],
] as const

const people = (count: number) =>
  count === 1 ? '1 candidate' : `${count.toLocaleString('en-US')} candidates`

/** Who would be deleted, with these periods. */
const countText = ({ tonight, soon }: { tonight: number; soon: number }) =>
  `${tonight ? people(tonight) : 'Nobody'} would be deleted tonight. ${soon ? people(soon) : 'Nobody'} in the next 30 days, including tonight.`

const rejectedToday = (withConsent: string, withoutConsent: string) =>
  `Someone rejected today would be deleted on ${withConsent} with consent, and on ${withoutConsent} without, unless there is contact again. `

// The answer can be a line longer than the text before it. With room for it, a
// click below still lands.
const longestText =
  rejectedToday('30 September 2030', '30 September 2030') +
  countText({ tonight: 1000, soon: 1000 })

const dayIn = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })

type Choice = { pick: string; custom: string }

function choiceFor(days: number): Choice {
  const choice = CHOICES.find(([, value]) => value === days)
  return choice
    ? { pick: choice[0], custom: '' }
    : { pick: 'Other', custom: String(days) }
}

/** The form's state for saved periods. */
const formFor = (periods: RetentionPeriods | null) => ({
  on: periods !== null,
  withConsent: choiceFor(periods?.withConsent ?? 365),
  withoutConsent: choiceFor(periods?.withoutConsent ?? 180),
})

/** Undefined when it is not a number of days that can be saved. */
function daysFor({ pick, custom }: Choice) {
  if (pick !== 'Other') return CHOICES.find(([name]) => name === pick)![1]
  const days = daysOf(custom)
  return days !== null && days >= 1 && days <= 3650 ? days : undefined
}

const isWrong = (choice: Choice) =>
  daysFor(choice) === undefined && choice.custom.trim() !== ''

type Form = ReturnType<typeof formFor>

/** Undefined while one of them is missing. */
function periodsIn(form: Form): RetentionPeriods | null | undefined {
  if (!form.on) return null
  const withConsent = daysFor(form.withConsent)
  const withoutConsent = daysFor(form.withoutConsent)
  return withConsent && withoutConsent
    ? { withConsent, withoutConsent }
    : undefined
}

const keyOf = (periods: RetentionPeriods | null | undefined) =>
  periods && `${periods.withConsent} ${periods.withoutConsent}`

/** The form after something newer was saved: with what the person changed in it, and
 * the newer choice for the rest. */
function follow(form: Form, before: Form, now: Form): Form {
  if (keyOf(periodsIn(form)) === keyOf(periodsIn(before))) return now
  const newest = (period: (typeof PERIODS)[number][0]) =>
    daysFor(form[period]) === daysFor(before[period])
      ? now[period]
      : form[period]
  return {
    // Either this is what they changed, or a period that shows only while it is on.
    on: form.on,
    withConsent: newest('withConsent'),
    withoutConsent: newest('withoutConsent'),
  }
}

/** What to enter while a period is missing or wrong. */
function problemIn(form: Form): FieldNote {
  const wrong = PERIODS.filter(([period]) => isWrong(form[period]))
  if (wrong.length === 2)
    return { text: 'Enter a number of days from 1 to 3,650.', loud: true }
  if (wrong.length === 1)
    return {
      text: `${wrong[0]![1]}: enter a number of days from 1 to 3,650.`,
      loud: true,
    }
  const empty = PERIODS.filter(([period]) => !daysFor(form[period]))
  const who =
    empty.length === 1 ? empty[0]![1].toLowerCase() : 'with and without consent'
  return { text: `Enter how many days to keep people ${who}.` }
}

const lengthOf = (days: number) =>
  CHOICES.find(([, value]) => value === days)?.[0] ??
  `${days} ${days === 1 ? 'day' : 'days'}`

const newerText = (periods: RetentionPeriods | null) =>
  `Someone else changed this. Saved now: ${
    periods
      ? `${lengthOf(periods.withConsent)} with consent and ${lengthOf(periods.withoutConsent)} without`
      : 'nobody is deleted automatically'
  }. Check your choice before you save.`

function PrivacySettings() {
  const { data } = useSuspenseQuery(privacySettingsQuery)
  const queryClient = useQueryClient()
  const hydrated = useHydrated()
  /** The form for `data.periods`. */
  const [saved, setSaved] = useState(() => formFor(data.periods))
  const [form, setForm] = useState(saved)
  /** What is being saved. */
  const [sent, setSent] = useState<Form>()
  const pending = sent !== undefined
  // Whether a teammate saved something since this person's last change.
  const [newer, setNewer] = useState(false)
  // `keyOf` the periods that were saved, if nothing was changed since.
  const [done, setDone] = useState<string | null>()
  const [asking, setAsking] = useState(false)
  // How many candidates the question is about, also while it fades out.
  const [asked, setAsked] = useState(0)
  const [failure, setFailure] = useState<string>()

  if (keyOf(data.periods) !== keyOf(periodsIn(saved))) {
    if (sent && keyOf(data.periods) === keyOf(periodsIn(sent))) {
      // Their own save. What they changed in the meantime stays a change.
      setSaved(sent)
    } else {
      // Without periods, there is nothing newer to show for them.
      const now = data.periods ? formFor(data.periods) : { ...saved, on: false }
      setSaved(now)
      setForm(follow(form, saved, now))
      setNewer(true)
      setAsking(false)
      setDone(undefined)
      setFailure(undefined)
    }
  }

  const periods = periodsIn(form)
  const count = useQuery({
    queryKey: ['expired-count', periods],
    queryFn: periods ? () => countExpired({ data: periods }) : skipToken,
    // Without a connection it fails, instead of waiting for one.
    networkMode: 'always',
    // The numbers must not change while someone is about to save.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const counting = count.fetchStatus !== 'idle'
  // A count from an earlier visit to the same periods is old: it is counted
  // again, and that can fail.
  const due = periods && count.isSuccess && !counting ? count.data : undefined
  const failed = periods && count.isError && !counting
  const tonight = due?.tonight ?? 0
  const dirty = keyOf(periods) !== keyOf(data.periods)
  // Never without knowing who would be deleted.
  const ready = dirty && (periods === null || due !== undefined)
  const status = useRef<HTMLParagraphElement>(null)
  const saveButton = useRef<HTMLButtonElement>(null)

  const put = (changes: Partial<Form>) => {
    setForm({ ...form, ...changes })
    setNewer(false)
    setDone(undefined)
    setFailure(undefined)
  }

  /** After a teammate's change Save can be off, while it counts again. Then the
   * focus goes near it. */
  const keepFocus = () => {
    if (newer && !pending && document.activeElement === document.body) {
      status.current?.focus({ preventScroll: true })
    }
  }
  useEffect(keepFocus, [pending])

  async function store() {
    if (periods === undefined) return
    setAsking(false)
    setSent(form)
    setFailure(undefined)
    try {
      // What a teammate saved instead, if this person had not seen that yet.
      const now = await saveRetention({ data: { periods, seen: data.periods } })
      queryClient.setQueryData(
        privacySettingsQuery.queryKey,
        (before) => before && { ...before, periods: now },
      )
      await queryClient.invalidateQueries(privacySettingsQuery)
      setDone(keyOf(now))
    } catch (error) {
      setFailure(errorMessage(error))
    }
    setSent(undefined)
  }

  const tell: FieldNote =
    periods === undefined
      ? problemIn(form)
      : failed
        ? {
            text: isOutdatedError(count.error)
              ? count.error.message
              : `Could not count who would be deleted tonight${dirty ? ', so this cannot be saved yet' : ''}.`,
            loud: true,
          }
        : {
            text: `${hydrated && periods ? rejectedToday(dayIn(periods.withConsent), dayIn(periods.withoutConsent)) : ''}${
              due ? countText(due) : 'Counting who would be deleted tonight…'
            }`,
            loud: tonight > 0,
          }

  const radio = (on: boolean, title: string, text: string) => (
    <label className="flex cursor-pointer items-start gap-3.5 py-4">
      <input
        type="radio"
        name="keep"
        checked={form.on === on}
        onChange={() => put({ on })}
        className="mt-px size-[22px] flex-none accent-primary"
      />
      <span className="flex flex-col gap-0.5">
        <span className="text-[17px] font-semibold">{title}</span>
        <span className="text-[15px] leading-[1.45] text-muted-foreground">
          {text}
        </span>
      </span>
    </label>
  )

  return (
    <>
      <Section
        title="How long to keep candidates"
        description="Privacy laws such as the GDPR ask you not to keep people's details longer than you need them."
      >
        <div
          role="radiogroup"
          aria-label="How long to keep candidates"
          className="border-t-[1.5px] border-foreground"
        >
          <div className="border-b">
            {radio(
              false,
              'Keep them until I delete them',
              'Nobody is deleted on their own. People you delete stay in Recently deleted for 30 days.',
            )}
          </div>
          <div className="border-b">
            {radio(
              true,
              'Delete them automatically',
              'The days start at the last contact with a person: when their last application was closed, or when you last emailed them or they emailed you. Adding them to the talent pool or restoring them starts the days again.',
            )}
            {form.on && (
              <div className="flex flex-col gap-6 pb-5 pl-9">
                {PERIODS.map(([period, title, text]) => {
                  const choice = form[period]
                  const change = (changes: Partial<Choice>) =>
                    put({ [period]: { ...choice, ...changes } })
                  return (
                    <div
                      key={period}
                      role="group"
                      aria-labelledby={`${period}-title`}
                      aria-describedby={`${period}-text`}
                      className="flex flex-col gap-2.5"
                    >
                      <div className="flex flex-col gap-0.5">
                        <h3
                          id={`${period}-title`}
                          className="text-[17px] font-semibold"
                        >
                          {title}
                        </h3>
                        <p id={`${period}-text`} className={noteClass()}>
                          {text}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {[...CHOICES.map(([name]) => name), 'Other'].map(
                          (name) => (
                            <Chip
                              key={name}
                              on={choice.pick === name}
                              onClick={() => change({ pick: name })}
                            >
                              {name}
                            </Chip>
                          ),
                        )}
                      </div>
                      {choice.pick === 'Other' && (
                        <label className="flex flex-wrap items-center gap-2.5">
                          <span className="font-semibold">Delete after</span>
                          <Input
                            inputMode="numeric"
                            className="w-[100px]"
                            value={choice.custom}
                            aria-invalid={isWrong(choice) ? true : undefined}
                            aria-describedby="periods-status"
                            onChange={(event) =>
                              change({ custom: event.target.value })
                            }
                          />
                          <span>days</span>
                        </label>
                      )}
                    </div>
                  )
                })}
                <div className="grid leading-normal *:[grid-area:1/1]">
                  <p
                    ref={status}
                    id="periods-status"
                    role="status"
                    tabIndex={-1}
                    className={
                      tell.loud
                        ? 'font-semibold text-destructive'
                        : 'text-muted-foreground'
                    }
                  >
                    {tell.text}
                  </p>
                  <span aria-hidden className="invisible">
                    {longestText}
                  </span>
                </div>
                {failed && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="self-start"
                    onClick={() => {
                      // This button goes away.
                      status.current?.focus()
                      void count.refetch()
                    }}
                  >
                    Try again
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
        <SaveBar
          saveRef={saveButton}
          className={ringRoom}
          ready={ready}
          dirty={dirty}
          pending={pending}
          onSave={() => {
            if (!tonight) return store()
            setAsked(tonight)
            setAsking(true)
          }}
          onDiscard={() => put(saved)}
          note={
            failure
              ? { text: failure, loud: true }
              : newer && dirty
                ? { text: newerText(data.periods), loud: true }
                : periods !== undefined && done === keyOf(periods)
                  ? {
                      text: periods
                        ? 'Saved. Automatic deletion is on.'
                        : 'Saved. Nobody will be deleted automatically.',
                    }
                  : dirty
                    ? { text: 'You have unsaved changes.' }
                    : undefined
          }
        />
      </Section>
      <Section
        title="What gets deleted"
        description="This applies only when automatic deletion is on."
      >
        <div className="flex flex-wrap gap-x-8 gap-y-6">
          {[
            [
              'Who',
              'Only people without an active application, also when they are in the talent pool.',
            ],
            [
              'What',
              "Their details, applications, notes, reviews, emails and files. They stay in Recently deleted for 30 days, then they're gone for good. What webhooks already sent stays with whoever received it.",
            ],
            ['When', "Every night, once a person's period has passed."],
          ].map(([title, text]) => (
            <div key={title} className="flex flex-[1_1_200px] flex-col gap-1">
              <h3 className="text-[17px] font-bold">{title}</h3>
              <p className="leading-normal text-muted-foreground">{text}</p>
            </div>
          ))}
        </div>
      </Section>
      <ConsentSection />
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            // By default the focus goes to a trigger, which it does not have.
            event.preventDefault()
            if (document.activeElement === document.body) {
              saveButton.current?.focus({ preventScroll: true })
            }
            keepFocus()
            // What closed the question is told beside Save.
            if (newer) {
              saveButton.current?.parentElement?.scrollIntoView({
                block: 'nearest',
              })
            }
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {people(asked)} tonight?</AlertDialogTitle>
            <AlertDialogDescription>
              They have no active application, and their last contact was longer
              ago than the period for them. They move to Recently deleted, where
              you can restore them for 30 days. After that their details and
              files are deleted for good.
            </AlertDialogDescription>
            <p className={noteClass()}>
              Need them later?{' '}
              <ExportLink
                path="candidates"
                className="font-semibold text-link underline"
              >
                Export them as CSV
              </ExportLink>{' '}
              first.
            </p>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Go back</AlertDialogCancel>
            {/* Not while it fades out: the numbers can be others by then. */}
            <AlertDialogAction
              variant="destructive"
              onClick={() => asking && store()}
            >
              Save and delete tonight
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

/** What someone changed, without what is as it was. */
const changed = (
  { text, required }: Partial<RetentionConsent>,
  before: RetentionConsent,
): Partial<RetentionConsent> => ({
  ...(text !== undefined && text !== before.text && { text }),
  ...(required !== undefined && required !== before.required && { required }),
})

/** The box on the apply form that lets people be kept for the longer period. */
function ConsentSection() {
  const {
    data: { consent: saved },
  } = useSuspenseQuery(privacySettingsQuery)
  const queryClient = useQueryClient()
  // Only what someone changed, so that the rest follows newer data.
  const [changes, setChanges] = useState<Partial<RetentionConsent>>({})
  const form = { ...saved, ...changes }
  const [done, setDone] = useState(false)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<string>()
  const textRef = useRef<HTMLTextAreaElement>(null)
  const requiredRef = useRef<HTMLInputElement>(null)
  // What someone changed before the page was ready, which is still there.
  useLayoutEffect(() => {
    const now = {
      text: textRef.current!.value,
      required: requiredRef.current!.checked,
    }
    setChanges(changed(now, saved))
  }, [])

  const text = retentionConsentSchema.shape.text.safeParse(form.text)
  const unsaved = changed({ ...form, text: text.data ?? form.text }, saved)
  const dirty = Object.keys(unsaved).length > 0

  const set = (next: typeof changes) => {
    setChanges(next)
    setDone(false)
    setFailure(undefined)
  }

  async function save() {
    setPending(true)
    setFailure(undefined)
    try {
      await saveRetentionConsent({ data: unsaved })
      queryClient.setQueryData(
        privacySettingsQuery.queryKey,
        (before) =>
          before && { ...before, consent: { ...before.consent, ...unsaved } },
      )
      // What was changed in the meantime stays.
      setChanges((now) => changed(now, form))
      await queryClient.invalidateQueries(privacySettingsQuery)
      setDone(true)
    } catch (error) {
      setFailure(errorMessage(error))
    }
    setPending(false)
  }

  return (
    <Section
      title="Keeping details for future openings"
      description="Applicants see this box on your apply form. Those who tick it are kept for the period with consent."
    >
      {/* Or Back fills in what these fields had before, as on Careers page. */}
      <form
        autoComplete="off"
        className="flex max-w-[520px] flex-col gap-4"
        onSubmit={(event) => event.preventDefault()}
      >
        <TextareaField
          ref={textRef}
          name="text"
          label="Text next to the box"
          rows={3}
          className="field-sizing-fixed leading-normal"
          value={form.text}
          error={text.error?.issues[0]?.message}
          hint={`Up to 300 characters. Leave it empty to use "${defaultRetentionConsent}".`}
          onChange={({ target }) => set({ ...changes, text: target.value })}
          onBlur={() => {
            // Shows the text that an emptied field goes back to. Until the
            // answer, a text that is back to the old one is a change.
            if (text.data !== saved.text || pending) return
            const { text: _, ...rest } = changes
            setChanges(rest)
          }}
        />
        <div className="flex flex-col">
          {/* As large as a finger needs. */}
          <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5 leading-normal">
            <input
              ref={requiredRef}
              type="checkbox"
              checked={form.required}
              aria-describedby="required-hint"
              onChange={({ target }) =>
                set({ ...changes, required: target.checked })
              }
              className="mt-0.5 size-5 shrink-0 accent-primary"
            />
            <span className="font-semibold">
              Applicants must tick it to apply
            </span>
          </label>
          <p id="required-hint" className={`pl-8 ${noteClass()}`}>
            Under laws such as the GDPR, consent that someone has to give in
            order to apply may not count.
          </p>
        </div>
      </form>
      <SaveBar
        label="Save checkbox"
        ready={dirty && text.success}
        dirty={dirty}
        pending={pending}
        onSave={save}
        onDiscard={() => set({})}
        note={
          failure
            ? { text: failure, loud: true }
            : done && !dirty
              ? { text: 'Saved.' }
              : dirty
                ? { text: 'You have unsaved changes.' }
                : undefined
        }
      />
    </Section>
  )
}
