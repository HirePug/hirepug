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
  sessionsQuery,
  signOutOtherSessions,
  signOutSession,
} from '#/lib/functions/session.ts'

export const Route = createFileRoute('/_app/dashboard/profile')({
  loader: ({ context: { queryClient } }) =>
    Promise.all([
      queryClient.ensureQueryData(sessionsQuery),
      queryClient.ensureQueryData(signatureQuery),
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

function SessionsSection() {
  const { data: sessions } = useSuspenseQuery(sessionsQuery)
  const run = useAction(sessionsQuery.queryKey)
  const list = useRef<HTMLUListElement>(null)
  /** What had the focus last in this section, or in a dialog of it. */
  const focused = useRef<Element>(undefined)
  useLayoutEffect(() => {
    // It went away with its row, and nothing else has the focus.
    if (
      focused.current?.isConnected === false &&
      document.activeElement === document.body
    ) {
      list.current?.focus({ preventScroll: true })
    }
  }, [sessions])

  const signOut = (change: () => Promise<unknown>, message: string) => {
    // Or the error of the last try stands beside the new result.
    toast.dismiss()
    void run(change, message)
  }

  return (
    <Section
      title="Where you are signed in"
      description='"Last used" can be up to an hour behind.'
    >
      <div
        onFocus={({ target }) => {
          focused.current = target
        }}
      >
        <ul
          ref={list}
          aria-label="Where you are signed in"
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
                      ariaLabel={`Sign out ${device}, ${index + 1} of ${sessions.length}`}
                      title={`Sign out ${device}?`}
                      description={`Signed in ${formatLocal(createdAt)}, IP address ${ipAddress || 'unknown'}. Unsaved work there is lost.`}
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
                  <dd className="wrap-anywhere">{ipAddress || 'Unknown'}</dd>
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
