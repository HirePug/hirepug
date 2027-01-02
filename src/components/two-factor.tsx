import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { useHydrated } from '@tanstack/react-router'
import { QRCodeSVG } from 'qrcode.react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import { CopyButton, untilClosed } from '#/components/actions.tsx'
import { codeErrors } from '#/components/auth-page.tsx'
import {
  Field,
  FormError,
  SubmitButton,
  unwrap,
  useForm,
} from '#/components/form.tsx'
import { Section } from '#/components/page.tsx'
import { viewerTimeZone } from '#/components/time.tsx'
import { Button } from '#/components/ui/button.tsx'
import { authClient } from '#/lib/auth-client.ts'
import {
  sessionsQuery,
  twoFactorQuery,
  viewerQuery,
} from '#/lib/functions/session.ts'
import { isOtherPersonError } from '#/lib/page-organization.ts'
import { formatDay, isOver } from '#/lib/two-factor-policy.ts'
import {
  appCodeSchema,
  backupCodesSchema,
  passwordSchema,
} from '#/lib/schemas.ts'

const signedOut = 'You are signed out. Reload this page to sign in.'
const errors = {
  ...codeErrors,
  // One field takes both kinds of code.
  INVALID_BACKUP_CODE: codeErrors.INVALID_CODE,
  ACCOUNT_TEMPORARILY_LOCKED:
    'Too many wrong codes. Wait 15 minutes and try again.',
  INVALID_PASSWORD: 'That password did not work. Check it and try again.',
  UNAUTHORIZED: signedOut,
  INVALID_TWO_FACTOR_COOKIE: signedOut,
}

/** What is open in place of the buttons. */
type Step =
  | { name: 'start' }
  | { name: 'setup'; uri: string }
  | { name: 'codes'; codes: string[] }
  | { name: 'new-codes' | 'off' }

/** Screen readers then read the new step out from its start. */
const focus = (element: HTMLElement | null) => element?.focus()

/** Such as "Acme requires it." */
function whoRequiresIt(names: string[]) {
  const list = new Intl.ListFormat('en').format(names)
  return `${list} ${names.length === 1 ? 'requires' : 'require'} it.`
}

export function TwoFactorSection({
  next,
}: {
  /** Where to go once it is on, for a page that only asks to set it up. */
  next?: { label: string; go: () => void }
}) {
  const queryClient = useQueryClient()
  const hydrated = useHydrated()
  const {
    data: { enabled, hasPassword, requiredBy },
    error,
  } = useSuspenseQuery(twoFactorQuery)
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  const [step, setStep] = useState<Step>()
  /** The first code is on its way. Its answer has the backup codes. */
  const [turningOn, setTurningOn] = useState(false)
  // Once it was turned on or off, here or in another tab.
  const isStepOver =
    step !== undefined &&
    !turningOn &&
    enabled === (step.name === 'start' || step.name === 'setup')
  useEffect(() => {
    if (!isStepOver) return
    setStep(undefined)
    // For the bar at the top, if an organization requires it.
    void queryClient.refetchQueries(viewerQuery)
    if (enabled) {
      toast.success(
        'Two-factor sign-in is on. For backup codes, press "Get new backup codes".',
        untilClosed,
      )
    } else toast.success('Two-factor sign-in is off')
  }, [isStepOver, enabled, queryClient])

  const newCodesKey = `hirepug:new-backup-codes:${viewer?.user.id}`
  const showsCodes = step?.name === 'codes'
  useEffect(() => {
    if (!showsCodes) return
    // The browser sends this event to the other tabs only.
    const onStorage = ({ key }: StorageEvent) => {
      if (key !== newCodesKey) return
      setStep(undefined)
      toast(
        'Those backup codes no longer work. New ones were made in another tab.',
        untilClosed,
      )
    }
    addEventListener('storage', onStorage)
    return () => removeEventListener('storage', onStorage)
  }, [showsCodes, newCodesKey])

  function tellOtherTabs() {
    try {
      localStorage.setItem(newCodesKey, String(Date.now()))
    } catch {
      // The browser refuses. They then keep showing the old codes.
    }
  }

  const refused = isOtherPersonError(error)
  const content = useRef<HTMLDivElement>(null)
  /** What had the focus last in this section. */
  const focused = useRef<Element>(undefined)
  const last = useRef<Step['name']>(undefined)
  useLayoutEffect(() => {
    const left = last.current
    last.current = step?.name
    // Only when it went away with the focus. Someone can be somewhere else by now,
    // and a new step takes the focus itself.
    if (
      focused.current?.isConnected !== false ||
      document.activeElement !== document.body
    ) {
      return
    }
    const places =
      content.current?.querySelectorAll<HTMLElement>('button, [role=alert]') ??
      []
    const opener = [...places].find(
      (place) => place.getAttribute('name') === left,
    )
    ;(opener ?? places[0])?.focus()
  }, [step, refused])

  async function saved(isOn: boolean) {
    // An older answer that is still on its way must not replace it.
    await queryClient.cancelQueries(twoFactorQuery)
    queryClient.setQueryData(twoFactorQuery.queryKey, {
      enabled: isOn,
      hasPassword,
      requiredBy,
    })
    // At once, or the bar at the top moves the page a moment later.
    queryClient.setQueryData(viewerQuery.queryKey, (before) => {
      if (!before?.organization) return before
      const { organization } = before
      const required = requiredBy.find(({ id }) => id === organization.id)
      const twoFactorDue = (!isOn && required?.deadline) || null
      return { ...before, organization: { ...organization, twoFactorDue } }
    })
    // In place of an older answer that is still on its way.
    void queryClient.refetchQueries(viewerQuery)
    // This browser has a new session.
    void queryClient.invalidateQueries(sessionsQuery)
  }

  /** Shows how things are now after a failure: it can be on or off by now. */
  async function change<T>(run: () => Promise<T>) {
    // Or the message of the last change stands beside the new result.
    toast.dismiss()
    try {
      return await run()
    } catch (cause) {
      void queryClient.invalidateQueries(twoFactorQuery)
      throw cause
    }
  }

  const start = (password: string) =>
    change(async () => {
      const answer = await unwrap(
        authClient.twoFactor.enable({ password }),
        errors,
      )
      if (answer && 'totpURI' in answer) {
        setStep({ name: 'setup', uri: answer.totpURI })
      }
    })

  const turnOn = (code: string, isOpen: () => boolean) => {
    setTurningOn(true)
    return change(async () => {
      const answer = await unwrap(
        authClient.twoFactor.verifyTotp({ code }),
        errors,
      )
      await saved(true)
      const { data } = backupCodesSchema.safeParse(answer)
      if (data) tellOtherTabs()
      // Without codes, it was on already.
      if (data && isOpen()) setStep({ name: 'codes', codes: data.backupCodes })
      else if (data) {
        toast.success(
          'Two-factor sign-in is on, but you left before your backup codes were shown. Get new ones on My profile.',
          untilClosed,
        )
      }
    }).finally(() => setTurningOn(false))
  }

  const getCodes = (password: string, isOpen: () => boolean) =>
    change(async () => {
      const { backupCodes } = backupCodesSchema.parse(
        await unwrap(
          authClient.twoFactor.generateBackupCodes({ password }),
          errors,
        ),
      )
      tellOtherTabs()
      if (isOpen()) setStep({ name: 'codes', codes: backupCodes })
      else {
        toast.success(
          'Your old backup codes no longer work, but you left before the new ones were shown. Get new ones on My profile.',
          untilClosed,
        )
      }
    })

  const turnOff = (password: string, isOpen: () => boolean) =>
    change(async () => {
      await unwrap(authClient.twoFactor.disable({ password }), errors)
      // Before the form goes away. If it is open, the effect above says it.
      const wasOpen = isOpen()
      await saved(false)
      if (!wasOpen) toast.success('Two-factor sign-in is off')
    })

  const confirm = {
    field: hasPassword ? 'password' : 'code',
    onCancel: () => setStep(undefined),
  } as const
  const shown = isStepOver ? undefined : step
  // The page has said it.
  const requirement = !next && requiredBy.length > 0 && (
    <p className="leading-normal wrap-anywhere">
      {whoRequiresIt(requiredBy.map(({ name }) => name))}
    </p>
  )
  return (
    <Section
      id="two-factor"
      title="Two-factor sign-in"
      description="A second lock on your account, for all your organizations and every way of signing in."
    >
      <div
        ref={content}
        onFocus={({ target }) => {
          focused.current = target
        }}
        className="grid gap-4"
      >
        {refused ? (
          <p role="alert" tabIndex={-1}>
            {error.message}
          </p>
        ) : shown?.name === 'start' ? (
          <ConfirmForm {...confirm} label="Continue" onConfirm={start}>
            To turn on two-factor sign-in, enter your password first.
          </ConfirmForm>
        ) : shown?.name === 'setup' ? (
          <Setup
            uri={shown.uri}
            onCode={turnOn}
            onCancel={() => setStep(undefined)}
          />
        ) : shown?.name === 'codes' ? (
          <BackupCodes
            codes={shown.codes}
            onDone={next?.go ?? (() => setStep(undefined))}
          />
        ) : shown?.name === 'new-codes' ? (
          <ConfirmForm
            {...confirm}
            label="Get new backup codes"
            onConfirm={getCodes}
          >
            You get 10 new backup codes. The old ones stop working at once.
          </ConfirmForm>
        ) : shown?.name === 'off' ? (
          <ConfirmForm {...confirm} label="Turn off" onConfirm={turnOff}>
            If you turn it off, signing in asks for no code, and your backup
            codes stop working.
            {requiredBy.map(({ id, name, deadline }) => (
              <span key={id} className="mt-3 block wrap-anywhere">
                {name} requires two-factor sign-in, so you will not be able to
                open it{' '}
                {isOver(deadline)
                  ? 'until you set it up again'
                  : `after ${formatDay(deadline, viewerTimeZone())}`}
                .
              </span>
            ))}
          </ConfirmForm>
        ) : enabled ? (
          <>
            <p className="leading-normal">
              Two-factor sign-in is on. Signing in also asks for a code from
              your authenticator app.
            </p>
            {requirement}
            <div className="flex flex-wrap gap-3">
              {next && (
                <Button
                  // The name of an organization can be longer than the line.
                  className="h-auto min-h-12 shrink py-2 wrap-anywhere whitespace-normal"
                  onClick={next.go}
                >
                  {next.label}
                </Button>
              )}
              {(
                [
                  ['new-codes', 'Get new backup codes'],
                  ['off', 'Turn off'],
                ] as const
              ).map(([name, label]) => (
                <Button
                  key={name}
                  name={name}
                  variant="outline"
                  disabled={!hydrated}
                  onClick={() => setStep({ name })}
                >
                  {label}
                </Button>
              ))}
            </div>
          </>
        ) : (
          <>
            <p className="leading-normal">
              Two-factor sign-in is off. When it is on, signing in also asks for
              a code from an authenticator app, such as one on your phone.
            </p>
            {requirement}
            {hasPassword ? (
              <Button
                className="justify-self-start"
                disabled={!hydrated}
                onClick={() => setStep({ name: 'start' })}
              >
                Turn on
              </Button>
            ) : (
              <ConfirmForm label="Turn on" onConfirm={start} />
            )}
          </>
        )}
      </div>
    </Section>
  )
}

/** When the form is gone, nobody sees why it failed. */
const sayFailed = (message: string) =>
  toast.error(`Two-factor sign-in: ${message}`)

const noFieldSchema = z.object({ password: z.string().default('') })
const anyCodeSchema = z.object({
  password: z.string().trim().min(1, 'Enter a code.'),
})

/** Asks for the password first. Who has none enters a code in its place, or
 * nothing when there is no code yet. */
function ConfirmForm({
  field,
  label,
  children,
  onConfirm,
  onCancel,
}: {
  field?: 'password' | 'code'
  label: string
  children?: ReactNode
  onConfirm: (password: string, isOpen: () => boolean) => Promise<void>
  onCancel?: () => void
}) {
  const {
    form,
    errors: wrong,
    formError,
    pending,
  } = useForm(
    field === 'password'
      ? passwordSchema
      : field === 'code'
        ? anyCodeSchema
        : noFieldSchema,
    ({ password }, _, isOpen) => onConfirm(password, isOpen),
    sayFailed,
  )
  return (
    <form {...form} className="grid max-w-[440px] gap-4">
      {children && <p className="leading-normal">{children}</p>}
      {field && (
        <Field
          name="password"
          error={wrong.password}
          autoFocus
          {...(field === 'password'
            ? {
                label: 'Your password',
                type: 'password',
                autoComplete: 'current-password',
              }
            : {
                label: 'Code from your app, or a backup code',
                autoComplete: 'one-time-code',
                autoCapitalize: 'none',
                spellCheck: false,
              })}
        />
      )}
      <FormButtons {...{ label, pending, onCancel }} error={formError} />
    </form>
  )
}

function FormButtons({
  label,
  pending,
  error,
  onCancel,
}: {
  label: string
  pending: boolean
  error?: string
  onCancel?: () => void
}) {
  return (
    // The error stands below the buttons, so that they stay in place.
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-3">
        <SubmitButton pending={pending}>{label}</SubmitButton>
        {onCancel && (
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={onCancel}
          >
            Cancel
          </Button>
        )}
      </div>
      <FormError>{error}</FormError>
    </div>
  )
}

function Setup({
  uri,
  onCode,
  onCancel,
}: {
  /** What the QR code says. It has the key. */
  uri: string
  onCode: (code: string, isOpen: () => boolean) => Promise<void>
  onCancel: () => void
}) {
  const key = new URL(uri).searchParams.get('secret') ?? ''
  const {
    form,
    errors: wrong,
    formError,
    pending,
  } = useForm(
    appCodeSchema,
    ({ code }, _, isOpen) => onCode(code, isOpen),
    sayFailed,
  )
  return (
    <>
      <p ref={focus} tabIndex={-1} className="leading-normal outline-none">
        Scan this QR code with an authenticator app. Then enter the 6-digit code
        that the app shows for HirePug.
      </p>
      <QRCodeSVG
        value={uri}
        size={220}
        // The empty edge that a camera needs. It is white in any theme.
        marginSize={4}
        title="QR code for your authenticator app"
        role="img"
        className="rounded-2xl"
      />
      {/* On a computer it often does nothing. */}
      <Button
        asChild
        variant="outline"
        className="hidden justify-self-start pointer-coarse:inline-flex"
      >
        <a href={uri}>Open in your authenticator app</a>
      </Button>
      <div className="grid justify-items-start gap-2">
        <p className="leading-normal">
          Cannot scan it? Add this key to the app by hand:
        </p>
        <code className="font-mono text-[15px] leading-[1.6]">
          {key.match(/.{1,4}/g)?.join(' ')}
        </code>
        <CopyButton variant="outline" size="sm" text={key} what="key" />
      </div>
      <form {...form} className="grid max-w-[440px] gap-4">
        <Field
          label="6-digit code"
          name="code"
          error={wrong.code}
          inputMode="numeric"
          autoComplete="one-time-code"
        />
        <FormButtons
          label="Turn on"
          {...{ pending, onCancel }}
          error={formError}
        />
      </form>
    </>
  )
}

function BackupCodes({
  codes,
  onDone,
}: {
  codes: string[]
  onDone: () => void
}) {
  return (
    <>
      <p ref={focus} tabIndex={-1} className="leading-normal outline-none">
        Two-factor sign-in is on. These are your backup codes, for when you do
        not have your phone. Each one works once. They are shown only now, so
        keep them somewhere other than your phone.
      </p>
      <ul
        aria-label="Backup codes"
        className="grid w-fit grid-cols-2 gap-x-8 gap-y-1.5 rounded-2xl bg-tint px-5 py-4 font-mono"
      >
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-3">
        <CopyButton text={codes.join('\n')} what="backup codes" />
        <Button variant="outline" onClick={onDone}>
          Done
        </Button>
      </div>
    </>
  )
}
