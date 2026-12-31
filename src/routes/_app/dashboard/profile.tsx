import {
  useIsMutating,
  useMutation,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query'
import {
  createFileRoute,
  useBlocker,
  useHydrated,
} from '@tanstack/react-router'
import { useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  ConfirmButton,
  CopyButton,
  untilClosed,
  useAction,
} from '#/components/actions.tsx'
import { confirmLeaving } from '#/components/candidate-stepper.tsx'
import {
  Field,
  FormError,
  SubmitButton,
  TextareaField,
  errorMessage,
  useForm,
  useIsOpen,
} from '#/components/form.tsx'
import { PageTitle, Section } from '#/components/page.tsx'
import { LocalTime, formatLocal } from '#/components/time.tsx'
import { TwoFactorSection } from '#/components/two-factor.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import { signatureSchema } from '#/lib/email-templates.ts'
import {
  calendarLinkQuery,
  createCalendarLink,
  resetCalendarLink,
} from '#/lib/functions/calendar.ts'
import { saveSignature, signatureQuery } from '#/lib/functions/emails.ts'
import {
  sessionsQuery,
  signOutOtherSessions,
  signOutSession,
  twoFactorQuery,
} from '#/lib/functions/session.ts'
import { isOtherPersonError } from '#/lib/page-organization.ts'

export const Route = createFileRoute('/_app/dashboard/profile')({
  loader: ({ context: { queryClient } }) =>
    Promise.all([
      queryClient.ensureQueryData(sessionsQuery),
      queryClient.ensureQueryData(signatureQuery),
      queryClient.ensureQueryData(calendarLinkQuery),
      queryClient.ensureQueryData(twoFactorQuery),
    ]),
  head: () => ({ meta: [{ title: 'My profile · HirePug' }] }),
  component: Profile,
})

function Profile() {
  return (
    <>
      <PageTitle>My profile</PageTitle>
      <div>
        <SignatureSection />
        <CalendarSection />
        <TwoFactorSection />
        <SessionsSection />
      </div>
    </>
  )
}

function SignatureSection() {
  const queryClient = useQueryClient()
  const { data: saved } = useSuspenseQuery(signatureQuery)
  const hydrated = useHydrated()
  // Undefined until someone types, so that the field shows what is saved, also
  // when that changes elsewhere.
  const [draft, setDraft] = useState<string>()
  const unsaved = draft !== undefined && draft.trim() !== saved
  useBlocker({
    shouldBlockFn: () => unsaved && !confirmLeaving(),
    enableBeforeUnload: unsaved,
  })
  const { form, errors, formError, pending } = useForm(
    signatureSchema,
    async (data) => {
      // Or the message of the last save stands beside why this one failed.
      toast.dismiss()
      const signature = await saveSignature({ data })
      // An older answer that is still on its way must not replace it.
      await queryClient.cancelQueries(signatureQuery)
      queryClient.setQueryData(signatureQuery.queryKey, signature)
      setDraft(undefined)
      toast.success(signature ? 'Signature saved' : 'Signature removed')
    },
  )
  return (
    <Section
      title="Email signature"
      description="Added below the emails you write to candidates. It is the same in all your organizations, and people who send emails as you use it too."
    >
      {/* Or Back fills in an older signature, and that looks typed. */}
      <form {...form} autoComplete="off" className="grid gap-4">
        <TextareaField
          label="Signature"
          name="signature"
          hint="Plain text, at most 500 characters."
          error={errors.signature}
          value={draft ?? saved}
          onChange={(event) => setDraft(event.target.value)}
          // What is typed before the page is ready, or while it saves, would be
          // lost.
          readOnly={pending || !hydrated}
        />
        <FormError>{formError}</FormError>
        <SubmitButton pending={pending} className="justify-self-start">
          Save
        </SubmitButton>
      </form>
    </Section>
  )
}

function CalendarSection() {
  const queryClient = useQueryClient()
  const isOpen = useIsOpen()
  const { data: saved, error } = useSuspenseQuery(calendarLinkQuery)
  const hydrated = useHydrated()
  /** The link that was just made. It cannot be loaded again. */
  const [made, setMade] =
    useState<Awaited<ReturnType<typeof createCalendarLink>>>()
  // Not once it was replaced elsewhere, or someone else is signed in.
  const url =
    made?.createdAt.getTime() === saved?.createdAt.getTime() &&
    !isOtherPersonError(error)
      ? made?.url
      : undefined
  // Also when they left meanwhile and are back: two at once can be done in either
  // order, and then the link that is shown can be the one that is replaced.
  const mutationKey = calendarLinkQuery.queryKey
  const pending = useIsMutating({ mutationKey }) > 0
  const { mutate: make } = useMutation({
    mutationKey,
    // Without a connection it fails at once, instead of waiting for one.
    networkMode: 'always',
    mutationFn: async ({
      change,
      unseen,
      message,
    }: {
      change: typeof createCalendarLink
      /** Said when nobody sees the new link. */
      unseen: string
      message?: string
    }) => {
      // Or the message of the last try stands beside the new result.
      toast.dismiss()
      try {
        const link = await change()
        // An older answer that is still on its way must not replace it.
        await queryClient.cancelQueries(calendarLinkQuery)
        queryClient.setQueryData(calendarLinkQuery.queryKey, {
          createdAt: link.createdAt,
        })
        outcome.current = 'made'
        if (isOpen(buttons.current)) {
          setMade(link)
          if (message) toast.success(message)
        } else {
          toast.success(unseen, untilClosed)
        }
      } catch (failure) {
        outcome.current = 'failed'
        toast.error(errorMessage(failure))
      }
      // Another tab may have made or replaced one.
      void queryClient.invalidateQueries(calendarLinkQuery)
    },
  })
  const field = useRef<HTMLInputElement>(null)
  const buttons = useRef<HTMLFieldSetElement>(null)
  /** What came of the last press of a button. */
  const outcome = useRef<'made' | 'failed'>(undefined)
  useLayoutEffect(() => {
    // The button lost the focus while it was off, or is gone. Someone can be
    // somewhere else by now.
    if (
      pending ||
      !outcome.current ||
      document.activeElement !== document.body
    ) {
      return
    }
    const place =
      (outcome.current === 'made' && field.current) ||
      buttons.current?.querySelector('button:last-of-type')
    if (place instanceof HTMLElement) place.focus({ preventScroll: true })
    // Ready to copy with the keyboard.
    if (place instanceof HTMLInputElement) place.select()
    // Not after every load, which gives a new `saved` for the same link.
  }, [pending, saved?.createdAt.getTime()])

  return (
    <Section
      title="Calendar"
      description="See your interviews from all your organizations in Google Calendar, Outlook or Apple Calendar. Add the link there as a calendar from a URL. Changes can take a day to show up."
    >
      {url ? (
        <Field
          ref={field}
          label="Calendar link"
          name="calendarLink"
          value={url}
          readOnly
          hint="Copy it now. It is shown only once. Anyone who has it can see your interviews, so keep it to yourself."
        />
      ) : (
        saved && (
          <p className="leading-normal">
            You have a calendar link, made on{' '}
            <LocalTime at={saved.createdAt} after="." /> It was shown only once.
            If you lost it, reset it to get a new one.
          </p>
        )
      )}
      <fieldset
        ref={buttons}
        disabled={pending || !hydrated}
        // Alone, the text of "Reset link" starts where the text above does.
        className={`flex flex-wrap items-center gap-2 ${saved && !url ? '-ml-3.5' : ''}`}
      >
        {url && <CopyButton size="sm" text={url} />}
        {saved ? (
          <ConfirmButton
            // Closes the dialog at once, so that it does not take the focus
            // from the new link.
            key={made?.createdAt.getTime()}
            label="Reset link"
            ariaLabel="Reset link"
            title="Reset your calendar link?"
            description="The old link stops working at once, and you get a new one to add to your calendar. Calendars that used the old one get no more updates, and can keep the interviews they already have."
            onConfirm={() =>
              make({
                change: resetCalendarLink,
                unseen:
                  'Calendar link reset, but you left before the new link was shown. Reset it again on My profile to get one.',
                message: 'Calendar link reset',
              })
            }
          />
        ) : (
          <Button
            onClick={() =>
              make({
                change: createCalendarLink,
                unseen:
                  'Calendar link made, but you left before it was shown. Reset it on My profile to get a new one.',
              })
            }
          >
            Create link
          </Button>
        )}
      </fieldset>
    </Section>
  )
}

/** "Unknown device" and "Unknown", where they do not start the sentence. */
const inSentence = (text: string) => text.replace(/^Unknown/, 'unknown')

function SessionsSection() {
  const { data: sessions, error } = useSuspenseQuery(sessionsQuery)
  const refused = isOtherPersonError(error)
  const title = 'Where you are signed in'
  const run = useAction(sessionsQuery.queryKey)
  const list = useRef<HTMLUListElement>(null)
  /** Stands in place of the list. */
  const refusal = useRef<HTMLParagraphElement>(null)
  /** What had the focus last in this section, or in a dialog of it. */
  const focused = useRef<Element>(undefined)
  useLayoutEffect(() => {
    // It went away with its row or the list, and nothing else has the focus.
    if (
      focused.current?.isConnected === false &&
      document.activeElement === document.body
    ) {
      const place = list.current ?? refusal.current
      place?.focus({ preventScroll: true })
    }
  }, [sessions, refused])

  const signOut = (change: () => Promise<unknown>, message: string) => {
    // Or the error of the last try stands beside the new result.
    toast.dismiss()
    void run(change, message)
  }

  if (refused) {
    return (
      <Section title={title}>
        <p ref={refusal} role="alert" tabIndex={-1}>
          {error.message}
        </p>
      </Section>
    )
  }
  return (
    <Section
      title={title}
      description='"Last used" can be up to an hour behind.'
    >
      <div
        onFocus={({ target }) => {
          focused.current = target
        }}
      >
        <ul
          ref={list}
          aria-label={title}
          // Takes the focus when a row goes away.
          tabIndex={-1}
          className="border-t-[1.5px] border-foreground"
        >
          {sessions.map(
            (
              { id, device, current, ipAddress, createdAt, updatedAt },
              index,
            ) => (
              <li key={id} className="border-b py-3">
                <div className="flex min-h-11 items-center justify-between gap-3">
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[17px] font-semibold">
                    {device}
                    {current && <Badge variant="secondary">This device</Badge>}
                  </p>
                  {!current && (
                    <ConfirmButton
                      label="Sign out"
                      // Two devices can have the same name.
                      ariaLabel={`Sign out ${inSentence(device)}, ${index + 1} of ${sessions.length}`}
                      title={`Sign out ${inSentence(device)}?`}
                      description={`Signed in ${formatLocal(createdAt)}, IP address ${inSentence(ipAddress)}. Unsaved work there is lost.`}
                      onConfirm={() =>
                        signOut(
                          () => signOutSession({ data: { id } }),
                          'Signed out',
                        )
                      }
                    />
                  )}
                </div>
                <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-0.5 text-[15px] leading-[1.45]">
                  <dt className="text-muted-foreground">IP address</dt>
                  <dd className="wrap-anywhere">{ipAddress}</dd>
                  <dt className="text-muted-foreground">Signed in</dt>
                  <dd>
                    <LocalTime at={createdAt} />
                  </dd>
                  <dt className="text-muted-foreground">Last used</dt>
                  <dd>
                    <LocalTime at={updatedAt} />
                  </dd>
                </dl>
              </li>
            ),
          )}
        </ul>
        <div className="flex min-h-11 items-center pt-3">
          {sessions.length > 1 ? (
            <div className="-ml-3.5">
              <ConfirmButton
                label="Sign out everywhere else"
                ariaLabel="Sign out everywhere else"
                title="Sign out everywhere else?"
                description="Only this device stays signed in. Unsaved work on the others is lost."
                onConfirm={() =>
                  signOut(
                    () => signOutOtherSessions(),
                    'Signed out everywhere else',
                  )
                }
              />
            </div>
          ) : (
            <p className="text-muted-foreground">
              You are not signed in anywhere else.
            </p>
          )}
        </div>
      </div>
    </Section>
  )
}
