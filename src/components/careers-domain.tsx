import { useQueryClient } from '@tanstack/react-query'
import { useHydrated } from '@tanstack/react-router'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Ref, RefObject } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import {
  ConfirmButton,
  sayNotSaved,
  useAction,
  useReport,
  whileBusy,
} from '#/components/actions.tsx'
import { useFormSave } from '#/components/candidate-stepper.tsx'
import { CopyButton, CopyRefused } from '#/components/copy-button.tsx'
import type { useCopy } from '#/components/copy-button.tsx'
import {
  Field,
  FormError,
  SubmitButton,
  errorMessage,
  useForm,
  useIsOpen,
} from '#/components/form.tsx'
import { Section } from '#/components/page.tsx'
import { noteClass } from '#/components/slug-field.tsx'
import {
  LocalTime,
  RoomForAnyDay,
  formatDate,
  useTimeZone,
} from '#/components/time.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import { GRACE_DAYS, txtRecord } from '#/lib/custom-domain.ts'
import {
  addCustomDomain,
  checkCustomDomain,
  removeCustomDomain,
} from '#/lib/functions/custom-domain.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import {
  careersSettingsQuery,
  organizationSettingsQuery,
} from '#/lib/functions/organization.ts'
import type { getCareersSettings } from '#/lib/functions/organization.ts'

type Domains = NonNullable<
  Awaited<ReturnType<typeof getCareersSettings>>['customDomain']
>
type Domain = NonNullable<Domains['entry']>
type Copies = ReturnType<typeof useCopy>

const { queryKey } = careersSettingsQuery

/** What a check leaves. Its message is old once newer data has another. */
const stateOf = ({ status, failingSince }: Domain) =>
  `${status} ${failingSince?.getTime()}`

/** The address of its own that a company claims for its careers page. */
export function CareersDomain({
  target,
  entry,
  copies,
}: Domains & { copies: Copies }) {
  const added = useRef(false)
  const removing = useRef(false)
  const name = useRef<HTMLHeadingElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const isOpen = useIsOpen()
  const id = entry?.id
  const shownThere =
    entry &&
    `Your careers page is at ${entry.hostname}. The links that HirePug makes and its emails use this address, and the old address leads there.`
  // What had the focus went away with it. After adding, a screen reader then reads
  // the domain out. After removing, the empty form can be far above the window.
  useLayoutEffect(() => {
    if (document.activeElement === document.body) {
      if (id && added.current) name.current?.focus({ preventScroll: true })
      else if (!id && removing.current && isOpen(field.current)) {
        field.current?.closest('section')?.scrollIntoView()
        field.current?.focus({ preventScroll: true })
      }
    }
    added.current = false
    removing.current = false
  }, [id])
  return (
    <Section
      title="Careers domain"
      description="Claim an address of your own for your careers page."
    >
      {/* As high as the longer text, so that the buttons below stay in place
          after a check. */}
      <p
        data-text={shownThere}
        className="grid max-w-[65ch] leading-normal wrap-anywhere *:[grid-area:1/1] before:invisible before:content-[attr(data-text)] before:[grid-area:1/1]"
      >
        <span>
          {entry?.status === 'verified'
            ? shownThere
            : 'Once your domain is verified, your careers page moves there, and the old address leads to it.'}
        </span>
      </p>
      {entry ? (
        <Entry
          key={entry.id}
          domain={entry}
          target={target}
          copies={copies}
          nameRef={name}
          onRemoving={(is) => {
            removing.current = is
          }}
        />
      ) : (
        <AddDomain
          field={field}
          onAdded={() => {
            added.current = true
          }}
        />
      )}
    </Section>
  )
}

function AddDomain({
  field,
  onAdded,
}: {
  field: RefObject<HTMLInputElement | null>
  onAdded: () => void
}) {
  const report = useReport(queryKey)
  const askDuring = useFormSave()
  const { form, errors, setErrors, formError, pending } = useForm(
    // The server knows what is wrong with a hostname.
    z.object({ hostname: z.string() }),
    async (data, _, isOpen) => {
      toast.dismiss()
      const adding = addCustomDomain({ data })
      await askDuring(() => adding)
      const problem = await adding
      if (!problem) onAdded()
      await report(() => (problem ? undefined : 'Domain added'))
      // Also when the page could not be updated, and the form is still there.
      if (!problem) return field.current?.form?.reset()
      if (!isOpen()) throw new Error(problem)
      setErrors({ hostname: problem })
    },
    (message) => sayNotSaved('The domain was not added.', message),
  )
  useEffect(() => {
    if (errors.hostname) field.current?.focus()
  }, [errors])
  return (
    <>
      <p className="max-w-[65ch] leading-normal">
        Use an address of your own, such as jobs.acme.com. It has to be a
        subdomain: a bare domain such as acme.com is not supported, because it
        cannot have a CNAME record.
      </p>
      <form
        {...form}
        autoComplete="off"
        data-saving={pending ? '' : undefined}
        className="grid max-w-[520px] justify-items-start gap-4 *:first:w-full"
      >
        <Field
          ref={field}
          label="Domain"
          name="hostname"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          readOnly={pending}
          error={errors.hostname}
        />
        <SubmitButton pending={pending}>Add domain</SubmitButton>
        <FormError>{formError}</FormError>
      </form>
    </>
  )
}

const statuses = {
  pending: { label: 'Pending', variant: 'outline' },
  failed: { label: 'Not verified', variant: 'default' },
  verified: { label: 'Verified', variant: 'secondary' },
} as const

/** A day in the viewer's time zone, with what comes after it. */
function Day({ at, after = '' }: { at: Date; after?: string }) {
  const timeZone = useTimeZone()
  return (
    <span className="inline-grid *:[grid-area:1/1]">
      <RoomForAnyDay text={(zone) => `${formatDate(at, zone)}${after}`} />
      <span>{`${formatDate(at, timeZone)}${after}`}</span>
    </span>
  )
}

function Entry({
  domain,
  target,
  copies,
  nameRef,
  onRemoving,
}: {
  domain: Domain
  target: string
  copies: Copies
  nameRef: Ref<HTMLHeadingElement>
  /** Before the domain goes away, and with `false` when it stays after all. */
  onRemoving: (is: boolean) => void
}) {
  const { id, hostname, status, verifiedAt, lastCheckedAt, failingSince } =
    domain
  const queryClient = useQueryClient()
  const hydrated = useHydrated()
  const report = useReport(queryKey)
  const run = useAction(queryKey)
  const isOpen = useIsOpen()
  const box = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState<'check' | 'remove'>()
  const [result, setResult] = useState<{
    problems: string[]
    /** See `stateOf`. Not for a check that failed. */
    left?: string
  }>()
  const txt = txtRecord(hostname, domain.code)

  /** Where the button is, or over the page that the person went to. */
  const show = (problems: string[], left?: string) => {
    if (isOpen(box.current)) setResult({ problems, left })
    else if (problems.length > 0) toast.error(problems.join(' '))
  }
  /** Other pages have links to the careers page, which may have moved. */
  const reloadLinks = () => {
    // Never what is still loading: the page that waits for it would fail.
    queryClient.removeQueries({
      queryKey: jobsKey,
      type: 'inactive',
      fetchStatus: 'idle',
    })
    void queryClient.invalidateQueries({ queryKey: jobsKey })
    void queryClient.invalidateQueries(organizationSettingsQuery)
  }
  async function check() {
    if (busy) return
    toast.dismiss()
    setResult(undefined)
    setBusy('check')
    try {
      const problems = await checkCustomDomain({ data: { id } })
      reloadLinks()
      await report(() => undefined)
      const entry = queryClient.getQueryData(queryKey)?.customDomain?.entry
      show(problems, entry ? stateOf(entry) : undefined)
    } catch (error) {
      // Before the reload, which can take the section away.
      const saidHere = isOpen(box.current)
      // At once: when nothing can be loaded, trying again takes seconds.
      show([errorMessage(error)])
      setBusy(undefined)
      await queryClient.invalidateQueries({ queryKey })
      // Removed by a teammate, and the message with it.
      if (saidHere && !box.current) toast.error(errorMessage(error))
    }
    setBusy(undefined)
  }
  async function remove() {
    if (busy) return
    toast.dismiss()
    setResult(undefined)
    setBusy('remove')
    onRemoving(true)
    const isRemoved = await run(async () => {
      await removeCustomDomain({ data: { id } })
      reloadLinks()
    }, 'Domain removed')
    if (!isRemoved) onRemoving(false)
    setBusy(undefined)
  }

  return (
    <div ref={box} className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <h3
          ref={nameRef}
          tabIndex={-1}
          className="font-sans text-xl font-semibold wrap-anywhere outline-none"
        >
          {hostname}
        </h3>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <Badge variant={statuses[status].variant}>
            {statuses[status].label}
          </Badge>
          {verifiedAt && (
            <span>
              on <Day at={verifiedAt} />
            </span>
          )}
        </div>
        <p className={noteClass()}>
          {lastCheckedAt ? (
            <>
              Last checked <LocalTime at={lastCheckedAt} />
            </>
          ) : (
            'Not checked yet'
          )}
        </p>
        {failingSince && (
          <p className="mt-1.5 max-w-[65ch] rounded-[14px] bg-cream px-[18px] py-3 leading-normal">
            We couldn't find your DNS records since{' '}
            <Day at={failingSince} after="." /> If they are still missing after{' '}
            {GRACE_DAYS} days, the domain has to be verified again.
          </p>
        )}
      </div>
      <div className="flex flex-col gap-3">
        <p className="leading-normal">
          {verifiedAt ? 'Keep' : 'Create'} these two records at your DNS
          provider:
        </p>
        <DnsRecord
          type="CNAME"
          name={hostname}
          value={target}
          copies={copies}
        />
        <DnsRecord type="TXT" {...txt} copies={copies} />
        <p className={`max-w-[65ch] ${noteClass()}`}>
          New records can take a few hours to appear. HirePug checks again every
          day. If your DNS provider offers a proxy for the CNAME record, switch
          it off.
        </p>
      </div>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-2">
          <Button
            variant="secondary"
            size="sm"
            className={whileBusy}
            disabled={!hydrated}
            aria-disabled={busy !== undefined}
            onClick={check}
          >
            {/* As wide as both, so that the button beside it stays in place. */}
            <span className="grid *:[grid-area:1/1]">
              <span
                aria-hidden
                data-text="Checking…"
                className="invisible before:content-[attr(data-text)]"
              />
              <span>{busy === 'check' ? 'Checking…' : 'Check'}</span>
            </span>
          </Button>
          <ConfirmButton
            label="Remove"
            ariaLabel={`Remove ${hostname}`}
            title={`Remove ${hostname}?`}
            description={`${status === 'verified' ? `Your careers page is no longer shown at ${hostname}, and links to it stop working. ` : ''}Its records no longer count. To use this domain again, you add it again and create a new TXT record.`}
            busy={busy !== undefined}
            onConfirm={remove}
          />
        </div>
        {/* Below the buttons, so that they stay in place. */}
        <div role="status" className="flex flex-col gap-1.5">
          {result &&
            (!result.left || result.left === stateOf(domain)) &&
            (result.problems.length > 0 ? (
              result.problems.map((problem) => (
                <p key={problem} className={noteClass(true)}>
                  {problem}
                </p>
              ))
            ) : (
              <p className={noteClass()}>{hostname} is verified.</p>
            ))}
        </div>
      </div>
    </div>
  )
}

/** One record to create, with a copy button for what goes in each field. */
function DnsRecord({
  type,
  name,
  value,
  copies,
}: {
  type: 'CNAME' | 'TXT'
  name: string
  value: string
  copies: Copies
}) {
  const row = (field: 'name' | 'value', text: string) => (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 sm:grid-cols-[3.5rem_minmax(0,1fr)_auto]">
      <dt className="text-[15px] font-semibold">
        {field === 'name' ? 'Name' : 'Value'}
      </dt>
      <dd className="font-mono text-[15px] leading-[1.6] wrap-anywhere max-sm:order-1 max-sm:col-span-full">
        {text}
      </dd>
      <dd className="flex min-w-[110px] justify-end">
        <CopyButton
          copy={copies.button(text, text, 'Copy')}
          what={`the ${field} of the ${type} record`}
        />
      </dd>
      <dd className="order-2 col-span-full">
        <CopyRefused copies={copies} of={text} />
      </dd>
    </div>
  )
  return (
    <dl className="grid gap-2 rounded-[14px] bg-tint px-[18px] py-4">
      <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-x-4">
        <dt className="text-[15px] font-semibold">Type</dt>
        <dd className="font-mono text-[15px] leading-[1.6]">{type}</dd>
      </div>
      {row('name', name)}
      {row('value', value)}
    </dl>
  )
}
