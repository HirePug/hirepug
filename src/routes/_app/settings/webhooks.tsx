import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, useHydrated } from '@tanstack/react-router'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  ConfirmButton,
  CopyButton,
  sayNotSaved,
  untilClosed,
  useAction,
  useReport,
  whileBusy,
} from '#/components/actions.tsx'
import {
  useFormSave,
  useUnsavedQuestion,
} from '#/components/candidate-stepper.tsx'
import { takeSecondClick } from '#/components/click-beside.ts'
import {
  Field,
  FormError,
  SubmitButton,
  errorMessage,
  useForm,
} from '#/components/form.tsx'
import { PlusIcon } from '#/components/icons.tsx'
import { EmptyState, Section } from '#/components/page.tsx'
import { keepOpen } from '#/components/problem-page.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Switch } from '#/components/ui/switch.tsx'
import {
  addWebhook,
  deleteWebhook,
  setWebhookActive,
  testWebhook,
  updateWebhook,
  webhooksQuery,
} from '#/lib/functions/webhooks.ts'
import type { listWebhooks } from '#/lib/functions/webhooks.ts'
import { keysOf } from '#/lib/jobs.ts'
import {
  MAX_WEBHOOKS,
  notPublic,
  tooManyWebhooks,
  webhookEvents,
  webhookFormSchema,
} from '#/lib/webhooks.ts'
import type { WebhookInput } from '#/lib/webhooks.ts'

export const Route = createFileRoute('/_app/settings/webhooks')({
  // Always asks the server, which keeps members out.
  loader: async ({ context, cause }) => {
    await context.queryClient.fetchQuery(webhooksQuery).catch(keepOpen(cause))
  },
  head: () => ({ meta: [{ title: 'Webhooks · HirePug' }] }),
  component: Webhooks,
})

type Webhook = Awaited<ReturnType<typeof listWebhooks>>[number]

const { queryKey } = webhooksQuery
const docsUrl = 'https://github.com/HirePug/hirepug/blob/main/docs/webhooks.md'

function Webhooks() {
  const { data: webhooks } = useSuspenseQuery(webhooksQuery)
  useUnsavedQuestion()
  return (
    // A wrapper, so the section counts as the first and has no line above.
    <div>
      <Section
        title="Webhooks"
        description={
          <>
            <span className="block">
              HirePug tells your other tools when something happens. It sends
              the candidate's name and email address to each address here.
            </span>
            <span className="mt-1.5 block">
              Deleting a candidate in HirePug does not delete what was already
              sent.
            </span>
          </>
        }
        action={
          <a
            href={docsUrl}
            target="_blank"
            rel="noopener"
            className="flex min-h-11 items-center text-[15px] font-semibold text-link hover:text-primary"
          >
            How to check the signature
          </a>
        }
      >
        {webhooks.length > 0 && (
          <ul aria-label="Webhooks" className="border-t border-border">
            {webhooks.map((webhook) => (
              <Row key={webhook.id} webhook={webhook} />
            ))}
          </ul>
        )}
        <AddWebhook count={webhooks.length} />
      </Section>
    </div>
  )
}

/** Gives the focus to what comes back when a form closes, or to the button in it,
 * unless the person is somewhere else by now. */
function useFocusBack<T extends HTMLElement>(isOpen: boolean) {
  const place = useRef<T>(null)
  const wasOpen = useRef(isOpen)
  useLayoutEffect(() => {
    if (
      wasOpen.current &&
      !isOpen &&
      document.activeElement === document.body
    ) {
      const button = place.current?.querySelector('button')
      ;(button ?? place.current)?.focus({ preventScroll: true })
    }
    wasOpen.current = isOpen
  }, [isOpen])
  return place
}

/** A screen reader then reads it out. Not when the person is somewhere else. The
 * page scrolls with `data-show-whole`. */
const focus = (element: HTMLElement | null) => {
  if (document.activeElement === document.body)
    element?.focus({ preventScroll: true })
}

function AddWebhook({ count }: { count: number }) {
  const hydrated = useHydrated()
  const report = useReport(queryKey)
  const [adding, setAdding] = useState(false)
  const [secret, setSecret] = useState<string>()
  const [copied, setCopied] = useState<string>()
  const place = useFocusBack<HTMLDivElement>(adding)

  function close() {
    takeSecondClick()
    setAdding(false)
    setSecret(undefined)
  }

  async function add(data: WebhookInput, isOpen: () => boolean) {
    const added = await addWebhook({ data })
    // First, or the new row would push the secret down.
    await report('Webhook added')
    if (isOpen()) setSecret(added.secret)
    else {
      toast.error(
        'You left before the secret of your new webhook was shown. To get one, delete the webhook and add it again.',
        untilClosed,
      )
    }
  }

  if (secret) {
    return (
      <form
        // A form, because `useUnsavedQuestion` asks about what is in one.
        // Above the message "Webhook added", see `messages.tsx`.
        data-show-whole
        className="grid gap-4 rounded-2xl bg-tint px-5 py-4"
      >
        <p ref={focus} tabIndex={-1} className="leading-normal outline-none">
          <strong>This is the secret of your new webhook.</strong> Your tool
          needs it to check that a request comes from HirePug. You won't see
          this again.
        </p>
        <code
          data-unsaved={copied === secret ? undefined : ''}
          className="font-mono text-[15px] leading-[1.6] [overflow-wrap:anywhere]"
        >
          {secret}
        </code>
        <div className="flex flex-wrap gap-3">
          <CopyButton
            type="button"
            text={secret}
            what="secret"
            onCopied={() => setCopied(secret)}
          />
          <Button type="button" variant="outline" onClick={close}>
            Done
          </Button>
        </div>
      </form>
    )
  }
  if (adding) {
    return <WebhookForm label="Add webhook" onSave={add} onCancel={close} />
  }
  const button = (
    <Button
      variant="secondary"
      size="sm"
      disabled={!hydrated}
      onClick={() => setAdding(true)}
    >
      <PlusIcon />
      Add webhook
    </Button>
  )
  return (
    <div ref={place} tabIndex={-1} className="outline-none">
      {count === 0 ? (
        <EmptyState title="No webhooks yet" action={button}>
          Add an address to send events to it.
        </EmptyState>
      ) : count >= MAX_WEBHOOKS ? (
        <p className="text-muted-foreground">{tooManyWebhooks}</p>
      ) : (
        button
      )}
    </div>
  )
}

function Row({ webhook }: { webhook: Webhook }) {
  const { id, url, events } = webhook
  const hydrated = useHydrated()
  const report = useReport(queryKey)
  const run = useAction(queryKey)
  /** The webhook as it was when its form opened. */
  const [editing, setEditing] = useState<Webhook>()
  const [busy, setBusy] = useState(false)
  /** What the switch is being set to. */
  const [next, setNext] = useState<boolean>()
  const editButton = useFocusBack<HTMLButtonElement>(editing !== undefined)
  const active = next ?? webhook.active

  async function act(change: () => Promise<void>, message: string) {
    if (busy) return
    // Or the message of the last change stands beside the new result.
    toast.dismiss()
    setBusy(true)
    await run(change, message)
    setBusy(false)
  }
  async function toggle(to: boolean) {
    if (busy) return
    setNext(to)
    await act(
      () => setWebhookActive({ data: { webhookId: id, active: to } }),
      to ? 'Webhook switched on' : 'Webhook switched off',
    )
    setNext(undefined)
  }
  async function save(data: WebhookInput) {
    // Only what was changed, so that nothing of a teammate is put back.
    const change = {
      ...(data.url !== editing?.url && { url: data.url }),
      ...(String(data.events) !== String(editing?.events) && {
        events: data.events,
      }),
    }
    if (Object.keys(change).length > 0) {
      await updateWebhook({ data: { webhookId: id, ...change } })
      await report('Webhook saved')
    }
    close()
  }
  function close() {
    takeSecondClick()
    setEditing(undefined)
  }

  if (editing) {
    return (
      <li className="border-b border-border py-4">
        <WebhookForm
          label="Save"
          start={editing}
          onSave={save}
          onCancel={close}
        />
      </li>
    )
  }
  const button = {
    variant: 'ghost',
    size: 'sm',
    disabled: !hydrated,
    'aria-disabled': busy,
  } as const
  return (
    <li className="grid gap-1 border-b border-border py-3">
      <div className="sm:flex sm:items-start sm:gap-4">
        <div className="grid min-w-0 grow gap-0.5 pt-2.5">
          <span className="text-[17px] leading-snug font-semibold wrap-anywhere">
            {url}
          </span>
          <span className="text-[15px] leading-[1.45] text-muted-foreground">
            {keysOf(webhookEvents)
              .filter((event) => events.includes(event))
              .map((event) => webhookEvents[event])
              // A line never starts with the dot.
              .join('\u00a0· ')}
          </span>
        </div>
        {/* As large as a finger needs. The outline is around all of it. */}
        <label className="flex min-h-11 w-fit shrink-0 cursor-pointer items-center gap-2 rounded-full px-2 text-[15px] font-semibold max-sm:-ml-2 has-focus-visible:outline-3 has-focus-visible:-outline-offset-3 has-focus-visible:outline-ring">
          Active
          <Switch
            aria-label={`Active: ${url}`}
            checked={active}
            onCheckedChange={toggle}
            disabled={!hydrated}
            aria-disabled={busy}
            className="focus-visible:border-transparent focus-visible:ring-0"
          />
        </label>
      </div>
      <div className="-ml-3.5 flex flex-wrap gap-x-1">
        <Button
          {...button}
          ref={editButton}
          className={`px-3.5 text-link ${whileBusy}`}
          aria-label={`Edit ${url}`}
          onClick={() => !busy && setEditing(webhook)}
        >
          Edit
        </Button>
        <Button
          {...button}
          className={`px-3.5 text-link ${whileBusy}`}
          aria-label={`Send test event to ${url}`}
          disabled={!hydrated || !active}
          onClick={() =>
            act(
              () => testWebhook({ data: { webhookId: id } }),
              'Test event queued. Check your receiver.',
            )
          }
        >
          Send test event
        </Button>
        <ConfirmButton
          label="Delete"
          ariaLabel={`Delete ${url}`}
          title="Delete this webhook?"
          description="HirePug stops sending events to this address, also those that still wait. Its secret is gone for good."
          busy={busy}
          onConfirm={() =>
            act(
              () => deleteWebhook({ data: { webhookId: id } }),
              'Webhook deleted',
            )
          }
        >
          <p className="wrap-anywhere">{url}</p>
        </ConfirmButton>
      </div>
    </li>
  )
}

function WebhookForm({
  label,
  start,
  onSave,
  onCancel,
}: {
  label: string
  start?: Webhook
  onSave: (data: WebhookInput, isOpen: () => boolean) => Promise<void>
  onCancel: () => void
}) {
  const eventsErrorId = useId()
  const askDuring = useFormSave()
  const address = useRef<HTMLInputElement>(null)
  const { form, errors, setErrors, formError, pending } = useForm(
    webhookFormSchema,
    async (data, _, isOpen) => {
      toast.dismiss()
      try {
        await askDuring(() => onSave(data, isOpen))
      } catch (error) {
        if (errorMessage(error) !== notPublic || !isOpen()) throw error
        setErrors({ url: notPublic })
      }
    },
    (message) => sayNotSaved('The webhook was not saved.', message),
  )
  useEffect(() => {
    if (errors.url === notPublic) address.current?.focus()
  }, [errors])
  return (
    <form
      {...form}
      aria-label={start ? `Edit ${start.url}` : label}
      data-saving={pending ? '' : undefined}
      className="grid gap-4"
    >
      <Field
        ref={address}
        label="Address"
        name="url"
        type="url"
        inputMode="url"
        autoComplete="off"
        placeholder="https://"
        autoFocus
        defaultValue={start?.url}
        readOnly={pending}
        error={errors.url}
      />
      <fieldset
        name="events"
        tabIndex={-1}
        disabled={pending}
        aria-describedby={errors.events && eventsErrorId}
        className="min-w-0 focus-visible:outline-offset-6"
      >
        <legend className="mb-1 font-semibold">Send an event when</legend>
        {keysOf(webhookEvents).map((event) => (
          <label
            key={event}
            className="flex min-h-11 items-start gap-2.5 py-2.5 leading-normal"
          >
            <input
              type="checkbox"
              name={event}
              defaultChecked={start ? start.events.includes(event) : true}
              className="mt-1 size-4 shrink-0 accent-primary"
            />
            <span className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
              {webhookEvents[event]}
              <code className="font-mono text-sm text-muted-foreground">
                {event}
              </code>
            </span>
          </label>
        ))}
        {errors.events && (
          <p
            id={eventsErrorId}
            className="text-[15px] leading-[1.45] font-semibold text-destructive"
          >
            {errors.events}
          </p>
        )}
      </fieldset>
      <div className="grid gap-2">
        <div className="flex flex-wrap gap-3">
          <SubmitButton pending={pending}>{label}</SubmitButton>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={onCancel}
          >
            Cancel
          </Button>
        </div>
        {/* Below the buttons, so that they stay in place. */}
        <FormError>{formError}</FormError>
      </div>
    </form>
  )
}
