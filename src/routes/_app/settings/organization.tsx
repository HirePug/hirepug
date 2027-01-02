import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import {
  Link,
  createFileRoute,
  useHydrated,
  useRouter,
} from '@tanstack/react-router'
import { useId, useRef, useState } from 'react'
import { sayNotSaved, whileBusy } from '#/components/actions.tsx'
import {
  useFormSave,
  useUnsavedQuestion,
} from '#/components/candidate-stepper.tsx'
import { ExportLink, useIsDownloadWaiting } from '#/components/export-link.tsx'
import {
  FormError,
  errorMessage,
  unwrap,
  useIsOpen,
} from '#/components/form.tsx'
import { UploadIcon } from '#/components/icons.tsx'
import { Section } from '#/components/page.tsx'
import { keepOpen } from '#/components/problem-page.tsx'
import { SaveBar } from '#/components/save-bar.tsx'
import { SlugField, noteClass } from '#/components/slug-field.tsx'
import type { FieldNote } from '#/components/slug-field.tsx'
import { TextWithDay } from '#/components/time.tsx'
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
import { authClient } from '#/lib/auth-client.ts'
import {
  organizationSettingsQuery,
  removeLogo,
  saveTwoFactorRequired,
  uploadLogo,
} from '#/lib/functions/organization.ts'
import { deleteOrganization } from '#/lib/functions/privacy.ts'
import { twoFactorQuery, viewerQuery } from '#/lib/functions/session.ts'
import { keysOf } from '#/lib/jobs.ts'
import { slugify } from '#/lib/schemas.ts'
import { isWebAddress, withProtocol } from '#/lib/settings.ts'
import { formatDay } from '#/lib/two-factor-policy.ts'

export const Route = createFileRoute('/_app/settings/organization')({
  // As for job details: the form keeps the values it starts with.
  loader: {
    staleReloadMode: 'blocking',
    handler: async ({ context, cause }) => {
      await context.queryClient
        .fetchQuery(organizationSettingsQuery)
        .catch(keepOpen(cause))
    },
  },
  head: () => ({ meta: [{ title: 'Organization settings · HirePug' }] }),
  component: OrganizationSettings,
})

function OrganizationSettings() {
  const { data } = useSuspenseQuery(organizationSettingsQuery)
  useUnsavedQuestion()
  return (
    <>
      <LogoSection />
      <DetailsSection />
      <TwoFactorPolicySection />
      {data.counts && (
        <DeleteSection
          name={data.name}
          counts={data.counts}
          plan={data.planToCancel}
        />
      )}
    </>
  )
}

const MAX_LOGO_BYTES = 2 * 1024 * 1024
const LOGO_HINT = 'PNG or JPEG, up to 2 MB. You can also drop a file here.'

function LogoSection() {
  const { data } = useSuspenseQuery(organizationSettingsQuery)
  const queryClient = useQueryClient()
  const [pending, setPending] = useState(false)
  const [note, setNote] = useState<FieldNote>({ text: LOGO_HINT })

  async function run(change: () => Promise<unknown>) {
    setPending(true)
    try {
      await change()
      await queryClient.invalidateQueries()
      setNote({ text: LOGO_HINT })
    } catch (error) {
      setNote({ text: errorMessage(error), loud: true })
    }
    setPending(false)
  }

  function take(file: File | undefined) {
    if (!file || pending) return
    if (!['image/png', 'image/jpeg'].includes(file.type)) {
      setNote({
        text: 'That file type does not work. Choose a PNG or JPEG.',
        loud: true,
      })
      return
    }
    if (file.size > MAX_LOGO_BYTES) {
      setNote({
        text: `That file is ${(file.size / 1048576).toFixed(1)} MB. Choose one up to 2 MB.`,
        loud: true,
      })
      return
    }
    const form = new FormData()
    form.set('logo', file)
    void run(() => uploadLogo({ data: form }))
  }

  return (
    <Section title="Logo" description="Shown at the top of your careers page.">
      <div
        className="flex flex-wrap items-center gap-x-6 gap-y-4"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault()
          take(event.dataTransfer.files[0])
        }}
      >
        <div className="flex size-[104px] flex-none items-center justify-center overflow-clip rounded-[20px] border border-[#c6d8ea] bg-tint">
          {data.logoUrl ? (
            <img
              src={data.logoUrl}
              alt="Your logo"
              className="size-full object-contain"
            />
          ) : (
            <span
              aria-hidden="true"
              className="font-heading text-[40px] font-bold text-link"
            >
              {data.name.slice(0, 1).toUpperCase()}
            </span>
          )}
        </div>
        <div className="flex flex-[1_1_280px] flex-col items-start gap-2.5">
          <div className="flex flex-wrap gap-2">
            <label
              aria-disabled={pending}
              className="flex h-11 cursor-pointer items-center gap-2 rounded-full bg-tint-strong px-[18px] pl-3.5 font-semibold text-link focus-within:outline-3 focus-within:outline-offset-2 focus-within:outline-ring hover:bg-[#c9e0f8] aria-disabled:cursor-default aria-disabled:opacity-60"
            >
              <UploadIcon />
              {data.logoUrl ? 'Replace logo' : 'Upload logo'}
              <input
                type="file"
                aria-label="Logo file"
                accept="image/png,image/jpeg"
                disabled={pending}
                className="sr-only"
                onChange={(event) => {
                  take(event.target.files?.[0])
                  event.target.value = ''
                }}
              />
            </label>
            {data.logoUrl && (
              <Button
                variant="ghost"
                size="sm"
                className="px-3.5 text-muted-foreground"
                disabled={pending}
                onClick={() => run(() => removeLogo())}
              >
                Remove
              </Button>
            )}
          </div>
          <span role="status" className={noteClass(note.loud)}>
            {pending ? 'Saving the logo…' : note.text}
          </span>
        </div>
      </div>
    </Section>
  )
}

/** The address part of a careers page link, also from a pasted full link. */
const slugOf = (text: string) => slugify(text.trim().replace(/^.*\//, ''))

function DetailsSection() {
  const { data } = useSuspenseQuery(organizationSettingsQuery)
  const queryClient = useQueryClient()
  const saved = { name: data.name, slug: data.slug, site: data.website }
  // Only what someone changed, so that the other fields follow newer data.
  const [changes, setChanges] = useState<Partial<typeof saved>>({})
  const form = { ...saved, ...changes }
  const [done, setDone] = useState(false)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<string>()
  const askDuring = useFormSave()
  const isOpen = useIsOpen()
  const saveButton = useRef<HTMLButtonElement>(null)

  const tidied = {
    name: form.name.trim(),
    slug: slugOf(form.slug),
    site: withProtocol(form.site),
  }
  const siteOk = isWebAddress(form.site)
  const dirty =
    tidied.name !== saved.name ||
    tidied.slug !== saved.slug ||
    tidied.site !== saved.site
  const ready = dirty && Boolean(tidied.name && tidied.slug) && siteOk
  const host = data.careersBase.replace(/^https?:\/\//, '')
  const domain = data.careersHostname

  const set = (change: typeof changes) => {
    setChanges({ ...changes, ...change })
    setDone(false)
    setFailure(undefined)
  }
  const tidy = () => {
    // Until the answer, a value that is back to the old one is a change too.
    if (pending) return
    setChanges({
      ...(tidied.name !== saved.name && { name: form.name }),
      ...(tidied.slug !== saved.slug && { slug: tidied.slug || form.slug }),
      ...(tidied.site !== saved.site && {
        site: siteOk ? tidied.site : form.site,
      }),
    })
  }

  async function save() {
    setPending(true)
    setFailure(undefined)
    try {
      await askDuring(() =>
        unwrap(
          authClient.organization.update({
            organizationId: data.id,
            data: {
              name: tidied.name,
              slug: tidied.slug,
              website: tidied.site,
            },
          }),
        ),
      )
      queryClient.setQueryData(
        organizationSettingsQuery.queryKey,
        (before) =>
          before && {
            ...before,
            name: tidied.name,
            slug: tidied.slug,
            website: tidied.site,
          },
      )
      // What was typed in the meantime stays.
      setChanges((now) => {
        const later = { ...now }
        for (const key of keysOf(form))
          if (later[key] === form[key]) delete later[key]
        return later
      })
      await queryClient.invalidateQueries()
      setDone(true)
    } catch (error) {
      setFailure(errorMessage(error))
      if (!isOpen(saveButton.current))
        sayNotSaved('The company details were not saved.', errorMessage(error))
    }
    setPending(false)
  }

  const address: FieldNote = !tidied.slug
    ? { text: 'Add at least one letter or number.', loud: true }
    : tidied.slug === saved.slug
      ? {
          text: domain
            ? `Candidates see your careers page at ${domain}. This address leads there.`
            : 'Share this link with candidates.',
        }
      : {
          text: domain
            ? `Your page stays at ${domain}. Links to ${host}/${saved.slug}, your widget code and your job feed addresses will stop working.`
            : `Your page will move to ${host}/${tidied.slug}. Links you already shared will stop working.`,
          loud: true,
        }
  const note: FieldNote | undefined = failure
    ? { text: failure, loud: true }
    : !tidied.name
      ? { text: 'Add a company name to save.' }
      : done
        ? { text: 'Saved' }
        : dirty
          ? { text: 'You have unsaved changes.' }
          : undefined

  return (
    <Section
      title="Company details"
      description="Candidates see these on your careers page."
    >
      <label className="flex max-w-[520px] flex-col gap-1.5">
        <span className="text-[15px] font-semibold">Company name</span>
        <Input
          autoComplete="organization"
          value={form.name}
          onChange={(event) => set({ name: event.target.value })}
          onBlur={tidy}
        />
      </label>
      <SlugField
        base={data.careersBase}
        value={form.slug}
        current={data.slug}
        onChange={(slug) => set({ slug })}
        onBlur={tidy}
        note={address}
      />
      <label className="flex max-w-[520px] flex-col gap-1.5">
        <span className="text-[15px] font-semibold">Website</span>
        <Input
          inputMode="url"
          autoCapitalize="none"
          value={form.site}
          aria-invalid={siteOk ? undefined : true}
          onChange={(event) => set({ site: event.target.value })}
          onBlur={tidy}
        />
        <span role="status" className={noteClass(true)}>
          {siteOk ? '' : 'Enter a web address, such as example.com.'}
        </span>
      </label>
      <SaveBar
        saveRef={saveButton}
        ready={ready}
        dirty={dirty}
        pending={pending}
        onSave={save}
        onDiscard={() => {
          setChanges({})
          setDone(false)
          setFailure(undefined)
        }}
        note={note}
      />
    </Section>
  )
}

// Or a line can end after "two-" or "sign-".
const twoFactor = <span className="whitespace-nowrap">two-factor sign-in?</span>
const questions = {
  require: {
    title: <>Require {twoFactor}</>,
    text: 'People without it get an email now, and have 7 days to set it up.',
    label: 'Require two-factor sign-in',
  },
  stop: {
    title: <>Stop requiring {twoFactor}</>,
    text: 'Everyone can open NAME without two-factor sign-in again. What people have turned on stays on.',
    label: 'Stop requiring it',
  },
}

/** Whether everyone here needs two-factor sign-in. */
function TwoFactorPolicySection() {
  const {
    data: { name, twoFactorRequiredSince: since, hasTwoFactor },
  } = useSuspenseQuery(organizationSettingsQuery)
  const queryClient = useQueryClient()
  const hydrated = useHydrated()
  const isOpen = useIsOpen()
  const askDuring = useFormSave()
  const button = useRef<HTMLButtonElement>(null)
  const noteId = useId()
  const [asking, setAsking] = useState(false)
  // Stays as it was asked, also when the setting changes meanwhile.
  const [asked, setAsked] = useState<keyof typeof questions>('require')
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<string>()
  const action = since ? 'stop' : 'require'
  const mustTurnOn = !since && !hasTwoFactor

  async function save() {
    // The dialog can still be clicked while it fades out.
    if (pending || !asking) return
    setPending(true)
    setFailure(undefined)
    try {
      await askDuring(async () => {
        const now = await saveTwoFactorRequired({
          data: { required: asked === 'require' },
        })
        queryClient.setQueryData(
          organizationSettingsQuery.queryKey,
          (before) => before && { ...before, twoFactorRequiredSince: now },
        )
      })
      setAsking(false)
    } catch (error) {
      setFailure(errorMessage(error))
      if (!isOpen(button.current))
        sayNotSaved('Two-factor sign-in was not changed.', errorMessage(error))
    }
    // In place of an older answer that is still on its way.
    void queryClient.refetchQueries(organizationSettingsQuery)
    // "My profile" says who requires it.
    void queryClient.refetchQueries(twoFactorQuery)
    // The bar at the top goes, for an admin who has not set it up.
    void queryClient.refetchQueries(viewerQuery)
    setPending(false)
  }

  const question = questions[asked]
  return (
    <Section title="Two-factor sign-in">
      <p role="status" className="leading-normal wrap-anywhere">
        {since ? (
          <TextWithDay
            text={(zone) =>
              `Everyone in ${name} needs two-factor sign-in. Required since ${formatDay(since, zone, true)}.`
            }
          />
        ) : (
          `People can turn it on for themselves. If you require it, everyone in ${name} has 7 days to set it up, and after that cannot open ${name} without it.`
        )}
      </p>
      {mustTurnOn && (
        <p id={noteId} className={noteClass()}>
          Turn on your own two-factor sign-in first.{' '}
          <Link
            to="/dashboard/profile"
            hash="two-factor"
            className="font-semibold text-link underline"
          >
            My profile
          </Link>
        </p>
      )}
      <Button
        ref={button}
        variant={since ? 'outline' : 'default'}
        className="h-auto min-h-12 self-start whitespace-normal"
        disabled={!hydrated || mustTurnOn}
        aria-describedby={mustTurnOn ? noteId : undefined}
        onClick={() => {
          setFailure(undefined)
          setAsked(action)
          setAsking(true)
        }}
      >
        {questions[action].label}
      </Button>
      <AlertDialog
        open={asking}
        // It waits while the request runs.
        onOpenChange={(open) => setAsking(open || pending)}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            // By default the focus goes to a trigger, which it does not have.
            event.preventDefault()
            if (document.activeElement === document.body)
              button.current?.focus({ preventScroll: true })
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{question.title}</AlertDialogTitle>
            <AlertDialogDescription>
              {question.text.replace('NAME', () => name)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className={whileBusy} aria-disabled={pending}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              className={whileBusy}
              aria-disabled={pending}
              onClick={(event) => {
                // It closes once the answer is there.
                event.preventDefault()
                void save()
              }}
            >
              {question.label}
            </AlertDialogAction>
          </AlertDialogFooter>
          <FormError>{failure}</FormError>
        </AlertDialogContent>
      </AlertDialog>
    </Section>
  )
}

const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

function DeleteSection({
  name,
  counts,
  plan,
}: {
  name: string
  counts: { jobs: number; candidates: number }
  /** The running plan that ends with the organization. */
  plan?: string | null
}) {
  const router = useRouter()
  const [asking, setAsking] = useState(false)
  const [typed, setTyped] = useState('')
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<string>()
  // Deleting loads another page, and that would stop the file.
  const waiting = useIsDownloadWaiting()
  const match = typed.trim().toLowerCase() === name.toLowerCase()

  async function remove() {
    setPending(true)
    setFailure(undefined)
    try {
      await deleteOrganization({ data: { name: typed } })
      // Loads the page fresh, without a question about changes: there is nothing
      // left to save them to.
      await router.navigate({
        to: '/dashboard',
        reloadDocument: true,
        ignoreBlocker: true,
      })
    } catch (error) {
      setFailure(errorMessage(error))
      setPending(false)
    }
  }

  return (
    <Section
      title="Delete organization"
      description="Removes everything for the whole team. There's no way back."
    >
      {asking ? (
        <div className="flex max-w-[620px] flex-col gap-[18px] rounded-2xl bg-cream p-6">
          <div className="flex flex-col gap-1.5">
            <h3 className="text-xl leading-tight font-bold">Delete {name}?</h3>
            <p className="leading-normal">
              This removes {count(counts.jobs, 'job', 'jobs')},{' '}
              {count(counts.candidates, 'candidate', 'candidates')} and all
              their files, for everyone on the team. Your careers page and
              widgets stop working. You can't undo it.
            </p>
          </div>
          {plan && (
            <p className="leading-normal font-semibold">
              Your {plan} plan is canceled right away, and no further payments
              are taken. What you already paid is not refunded automatically.
            </p>
          )}
          <p className="leading-normal">
            Need the candidates later?{' '}
            <ExportLink
              path="candidates"
              className="font-semibold text-link underline"
            >
              Export them as CSV
            </ExportLink>{' '}
            first.
          </p>
          <label className="flex flex-col gap-1.5">
            <span className="text-[15px] font-semibold">
              Type "{name}" to confirm
            </span>
            <Input
              autoComplete="off"
              value={typed}
              onChange={(event) => {
                setTyped(event.target.value)
                setFailure(undefined)
              }}
            />
          </label>
          {/* Always with its room: the buttons below stay where they are. */}
          <p role="status" className="min-h-6">
            {pending
              ? 'Deleting the organization… This can take a moment.'
              : waiting && 'Waiting for your file…'}
          </p>
          {failure && (
            <p role="alert" className={noteClass(true)}>
              {failure}
            </p>
          )}
          <div className="flex flex-wrap justify-between gap-3">
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => {
                setAsking(false)
                setTyped('')
                setFailure(undefined)
              }}
            >
              Keep organization
            </Button>
            <Button
              variant="destructive"
              className="px-[22px]"
              disabled={!match || pending || waiting}
              onClick={remove}
            >
              Delete for good
            </Button>
          </div>
        </div>
      ) : (
        <Button
          variant="destructive-outline"
          className="self-start"
          onClick={() => setAsking(true)}
        >
          Delete organization
        </Button>
      )}
    </Section>
  )
}
