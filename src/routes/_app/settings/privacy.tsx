import {
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query'
import { createFileRoute, useHydrated } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { ExportLink } from '#/components/export-link.tsx'
import { errorMessage } from '#/components/form.tsx'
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
} from '#/lib/functions/privacy.ts'
import { isOutdatedError } from '#/lib/page-organization.ts'
import { daysOf } from '#/lib/settings.ts'

export const Route = createFileRoute('/_app/settings/privacy')({
  // As for job details: the form keeps the values it starts with.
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

const people = (count: number) =>
  count === 1 ? '1 candidate' : `${count.toLocaleString('en-US')} candidates`

const dayIn = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })

/** The form's state for a saved number of days. */
function formFor(days: number | null) {
  const choice = CHOICES.find(([, value]) => value === days)
  return {
    on: days !== null,
    pick: days === null ? '1 year' : (choice?.[0] ?? 'Other'),
    custom: days !== null && !choice ? String(days) : '',
  }
}

function PrivacySettings() {
  const { data } = useSuspenseQuery(privacySettingsQuery)
  const queryClient = useQueryClient()
  const hydrated = useHydrated()
  const [form, setForm] = useState(() => formFor(data.days))
  // The days that were saved, if nothing was changed since.
  const [done, setDone] = useState<number | null>()
  const [asking, setAsking] = useState(false)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<string>()

  const days = !form.on
    ? null
    : form.pick === 'Other'
      ? daysOf(form.custom)
      : CHOICES.find(([name]) => name === form.pick)![1]
  const bad = form.on && (days === null || days < 1 || days > 3650)
  const needsCount = days !== null && !bad
  const count = useQuery({
    queryKey: ['expired-count', days],
    queryFn: () => countExpired({ data: { days } }),
    enabled: needsCount,
    // Without a connection it fails, instead of waiting for one.
    networkMode: 'always',
    // The number must not change while someone is about to save.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const counting = count.fetchStatus !== 'idle'
  // A count from an earlier visit to the same number is old: it is counted
  // again, and that can fail.
  const due =
    needsCount && count.isSuccess && !counting ? count.data : undefined
  const failed = needsCount && count.isError && !counting
  const tonight = due ?? 0
  const dirty = form.on !== (data.days !== null) || days !== data.days
  // Never without knowing who would be deleted.
  const ready = dirty && !bad && (days === null || due !== undefined)
  const status = useRef<HTMLParagraphElement>(null)
  const saveButton = useRef<HTMLButtonElement>(null)

  const put = (changes: Partial<typeof form>) => {
    setForm({ ...form, ...changes })
    setDone(undefined)
    setFailure(undefined)
  }

  async function store() {
    setAsking(false)
    setPending(true)
    setFailure(undefined)
    try {
      await saveRetention({ data: { days } })
      await queryClient.invalidateQueries(privacySettingsQuery)
      setDone(days)
    } catch (error) {
      setFailure(errorMessage(error))
    }
    setPending(false)
  }

  const tell: FieldNote = bad
    ? form.custom.trim()
      ? { text: 'Enter a number of days from 1 to 3,650.', loud: true }
      : { text: 'Enter how many days to keep them.' }
    : failed
      ? {
          text: isOutdatedError(count.error)
            ? count.error.message
            : `Could not count who would be deleted tonight${dirty ? ', so this cannot be saved yet' : ''}.`,
          loud: true,
        }
      : {
          text: `${hydrated ? `Someone rejected today would be deleted on ${dayIn(days ?? 0)}. ` : ''}${
            due === undefined
              ? 'Counting who would be deleted tonight…'
              : `${due ? people(due) : 'Nobody'} would be deleted tonight.`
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
              "The days start when a person's last application is closed, or when they were added to the talent pool, if that is later.",
            )}
            {form.on && (
              <div className="flex flex-col gap-3.5 pb-5 pl-9">
                <div
                  role="group"
                  aria-label="Delete after"
                  className="flex flex-wrap gap-2"
                >
                  {[...CHOICES.map(([name]) => name), 'Other'].map((name) => (
                    <Chip
                      key={name}
                      on={form.pick === name}
                      onClick={() => put({ pick: name })}
                    >
                      {name}
                    </Chip>
                  ))}
                </div>
                {form.pick === 'Other' && (
                  <label className="flex flex-wrap items-center gap-2.5">
                    <span className="font-semibold">Delete after</span>
                    <Input
                      inputMode="numeric"
                      className="w-[100px]"
                      value={form.custom}
                      aria-invalid={
                        bad && form.custom.trim() ? true : undefined
                      }
                      onChange={(event) => put({ custom: event.target.value })}
                    />
                    <span>days</span>
                  </label>
                )}
                <p
                  ref={status}
                  role="status"
                  tabIndex={-1}
                  className={`leading-normal ${tell.loud ? 'font-semibold text-destructive' : 'text-muted-foreground'}`}
                >
                  {tell.text}
                </p>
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
          ready={ready}
          dirty={dirty}
          pending={pending}
          onSave={() => (tonight ? setAsking(true) : store())}
          onDiscard={() => {
            setForm(formFor(data.days))
            setDone(undefined)
            setFailure(undefined)
          }}
          note={
            failure
              ? { text: failure, loud: true }
              : done === days && !bad
                ? {
                    text:
                      days !== null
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
            ['When', 'Every night, once the days you chose have passed.'],
          ].map(([title, text]) => (
            <div key={title} className="flex flex-[1_1_200px] flex-col gap-1">
              <h3 className="text-[17px] font-bold">{title}</h3>
              <p className="leading-normal text-muted-foreground">{text}</p>
            </div>
          ))}
        </div>
      </Section>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            // By default the focus goes to a trigger, which it does not have.
            event.preventDefault()
            if (document.activeElement === document.body) {
              saveButton.current?.focus({ preventScroll: true })
            }
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete {people(tonight)} tonight?
            </AlertDialogTitle>
            <AlertDialogDescription>
              They have no active application, and it is {days} or more days
              since their last one was closed or they were added to the talent
              pool. They move to Recently deleted, where you can restore them
              for 30 days. After that their details and files are deleted for
              good.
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
            <AlertDialogAction variant="destructive" onClick={store}>
              Save and delete tonight
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
