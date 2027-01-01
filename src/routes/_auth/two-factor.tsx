import { Link, createFileRoute, redirect } from '@tanstack/react-router'
import { useState } from 'react'
import { z } from 'zod'
import {
  AuthNote,
  authLink,
  codeErrors,
  useGoOn,
  useInView,
} from '#/components/auth-page.tsx'
import {
  Field,
  FormError,
  SubmitButton,
  unwrap,
  useForm,
} from '#/components/form.tsx'
import { AuthFailed, AuthPage } from '#/components/problem-page.tsx'
import { authClient } from '#/lib/auth-client.ts'
import { getCodePage, viewerQuery } from '#/lib/functions/session.ts'
import {
  appCodeSchema,
  backupCodeSchema,
  localPathSchema,
} from '#/lib/schemas.ts'

export const Route = createFileRoute('/_auth/two-factor')({
  validateSearch: z.object({
    redirect: localPathSchema.optional().catch(undefined),
  }),
  beforeLoad: async ({ context, search }) => {
    const viewer = await context.queryClient.ensureQueryData(viewerQuery)
    if (viewer) {
      // Loads fresh, as on the sign-in page.
      throw redirect({
        href: search.redirect ?? '/dashboard',
        reloadDocument: true,
      })
    }
    const { waiting, isCloud } = await getCodePage()
    if (!waiting) throw redirect({ to: '/sign-in', search })
    return { isCloud }
  },
  head: () => ({ meta: [{ title: 'Enter your code · HirePug' }] }),
  codeSplitGroupings: [['component']],
  component: TwoFactor,
  errorComponent: AuthFailed,
})

const signInAgain = 'Please sign in again to get a new try.'
const errors = {
  ...codeErrors,
  INVALID_BACKUP_CODE: 'That backup code did not work. Each one works once.',
  ACCOUNT_TEMPORARILY_LOCKED:
    'Too many wrong codes. Wait 15 minutes and sign in again.',
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: signInAgain,
  INVALID_TWO_FACTOR_COOKIE: signInAgain,
  // It was turned off meanwhile.
  TOTP_NOT_ENABLED: signInAgain,
  BACKUP_CODES_NOT_ENABLED: signInAgain,
}

function TwoFactor() {
  const { isCloud } = Route.useRouteContext()
  const search = Route.useSearch()
  const [isBackup, setIsBackup] = useState(false)
  const { password, goOn, leaving, stopped } = useGoOn(
    search.redirect ?? '/dashboard',
    () => {},
  )
  const {
    form,
    errors: wrong,
    formError,
    clearErrors,
    pending,
  } = useForm(isBackup ? backupCodeSchema : appCodeSchema, async (code) => {
    const { twoFactor } = authClient
    await unwrap(
      isBackup ? twoFactor.verifyBackupCode(code) : twoFactor.verifyTotp(code),
      errors,
    )
    goOn()
  })
  const line = useInView(formError)
  const waits = pending || leaving

  return (
    <>
      <AuthPage
        title="Enter your code"
        description={
          isBackup
            ? 'Enter one of the backup codes that you got when you turned on two-factor sign-in.'
            : 'Open your authenticator app, and enter the code that it shows for HirePug.'
        }
      >
        <form {...form} className="grid gap-5">
          <Field
            // A new one, so that it is empty and gets the focus.
            key={String(isBackup)}
            ref={password}
            name="code"
            error={wrong.code}
            autoFocus
            {...(isBackup
              ? {
                  label: 'Backup code',
                  autoComplete: 'off',
                  autoCapitalize: 'none',
                  spellCheck: false,
                }
              : {
                  label: '6-digit code',
                  autoComplete: 'one-time-code',
                  inputMode: 'numeric',
                })}
          />
          <div className="grid gap-2">
            <SubmitButton pending={waits}>Sign in</SubmitButton>
            {stopped}
            <FormError ref={line}>
              {formError === signInAgain ? (
                <>
                  Please{' '}
                  <Link to="/sign-in" search={search} className={authLink}>
                    sign in again
                  </Link>{' '}
                  to get a new try.
                </>
              ) : (
                formError
              )}
            </FormError>
          </div>
        </form>
        <div className="grid justify-items-start gap-3">
          <SubmitButton
            type="button"
            variant="link"
            pending={waits}
            onClick={() => {
              clearErrors()
              setIsBackup(!isBackup)
            }}
          >
            {isBackup
              ? 'Use a code from the app instead'
              : 'Use a backup code instead'}
          </SubmitButton>
          <Link to="/sign-in" search={search} className={authLink}>
            Back to sign in
          </Link>
        </div>
      </AuthPage>
      <AuthNote>
        No phone and no backup codes?{' '}
        {isCloud ? (
          <>
            Write to{' '}
            <a href="mailto:mohit@hirepug.com" className={authLink}>
              mohit@hirepug.com
            </a>
            .
          </>
        ) : (
          'Ask whoever runs this HirePug.'
        )}
      </AuthNote>
    </>
  )
}
