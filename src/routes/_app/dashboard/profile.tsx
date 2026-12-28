import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import {
  createFileRoute,
  useBlocker,
  useHydrated,
} from '@tanstack/react-router'
import { useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ConfirmButton, useAction } from '#/components/actions.tsx'
import { confirmLeaving } from '#/components/candidate-stepper.tsx'
import {
  FormError,
  SubmitButton,
  TextareaField,
  useForm,
} from '#/components/form.tsx'
import { PageTitle, Section } from '#/components/page.tsx'
import { LocalTime, formatLocal } from '#/components/time.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { signatureSchema } from '#/lib/email-templates.ts'
import { saveSignature, signatureQuery } from '#/lib/functions/emails.ts'
import {
  getSessions,
  sessionsQuery,
  signOutOtherSessions,
  signOutSession,
  viewerQuery,
} from '#/lib/functions/session.ts'
import { isOtherPersonError } from '#/lib/page-organization.ts'

export const Route = createFileRoute('/_app/dashboard/profile')({
  loader: {
    // Or the page of the person before shows first, once the menu has another.
    staleReloadMode: 'blocking',
    /** Returns whose page it is: of the person in the account menu. */
    handler: async ({ context: { queryClient } }) => {
      // `_app` has made sure that someone is signed in.
      const personId = (await queryClient.ensureQueryData(viewerQuery))!.user.id
      const sessions = sessionsQuery(personId)
      if (queryClient.getQueryData(sessions.queryKey)) {
        // What is in memory also opens without a connection, but not when
        // someone else is signed in by now.
        await getSessions({ data: { personId } }).catch((error: unknown) => {
          if (isOtherPersonError(error)) throw error
        })
      }
      await Promise.all([
        queryClient.ensureQueryData(sessions),
        queryClient.ensureQueryData(signatureQuery(personId)),
      ])
      return personId
    },
  },
  head: () => ({ meta: [{ title: 'My profile · HirePug' }] }),
  component: Profile,
})

function Profile() {
  const personId = Route.useLoaderData()
  return (
    <>
      <PageTitle>My profile</PageTitle>
      <div key={personId}>
        <SignatureSection personId={personId} />
        <SessionsSection personId={personId} />
      </div>
    </>
  )
}

function SignatureSection({ personId }: { personId: string }) {
  const queryClient = useQueryClient()
  const query = signatureQuery(personId)
  const { data: saved } = useSuspenseQuery(query)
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
      const signature = await saveSignature({ data: { ...data, personId } })
      // An older answer that is still on its way must not replace it.
      await queryClient.cancelQueries(query)
      queryClient.setQueryData(query.queryKey, signature)
      setDraft(undefined)
      toast.success(signature ? 'Signature saved' : 'Signature removed')
    },
  )
  return (
    <Section
      title="Email signature"
      description="Added below the emails you write to candidates. It is the same in all your organizations, and people who send emails as you use it too."
    >
      <form {...form} className="grid gap-4">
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

/** "Unknown device" and "Unknown", where they do not start the sentence. */
const inSentence = (text: string) => text.replace(/^Unknown/, 'unknown')

function SessionsSection({ personId }: { personId: string }) {
  const query = sessionsQuery(personId)
  const { data: sessions, error } = useSuspenseQuery(query)
  const refused = isOtherPersonError(error)
  const title = 'Where you are signed in'
  const run = useAction(query.queryKey)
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
                          () => signOutSession({ data: { id, personId } }),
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
                    () => signOutOtherSessions({ data: { personId } }),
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
