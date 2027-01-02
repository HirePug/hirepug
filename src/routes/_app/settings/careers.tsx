import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, useHydrated } from '@tanstack/react-router'
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ComponentProps, Ref } from 'react'
import { toast } from 'sonner'
import { sayNotSaved } from '#/components/actions.tsx'
import { useFormSave } from '#/components/candidate-stepper.tsx'
import {
  errorMessage,
  nativeSelectClass,
  useIsOpen,
} from '#/components/form.tsx'
import { CopyIcon } from '#/components/icons.tsx'
import { PageSectionsEditor } from '#/components/page-sections-editor.tsx'
import { Section } from '#/components/page.tsx'
import { keepOpen } from '#/components/problem-page.tsx'
import { SaveBar } from '#/components/save-bar.tsx'
import { Segmented } from '#/components/segmented.tsx'
import { noteClass } from '#/components/slug-field.tsx'
import type { FieldNote } from '#/components/slug-field.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { Textarea } from '#/components/ui/textarea.tsx'
import {
  embedSnippet,
  groupJobs,
  ringOn,
  socialNetworks,
  textOn,
} from '#/lib/careers.ts'
import { saveBranding } from '#/lib/functions/billing.ts'
import {
  careersSettingsQuery,
  saveCareersSettings,
  saveEmbedOpen,
} from '#/lib/functions/organization.ts'
import { careersSectionsQuery } from '#/lib/functions/page-sections.ts'
import { jobFacts } from '#/lib/job-facts.ts'
import { careersSettingsSchema } from '#/lib/schemas.ts'
import {
  hexOf,
  isWebAddress,
  takesWhiteText,
  withProtocol,
} from '#/lib/settings.ts'

// The colour of public pages until a company picks one: --primary in styles.css.
const DEFAULT_BRAND_COLOR = '#1D5BD0'

export const Route = createFileRoute('/_app/settings/careers')({
  // As for job details: the form keeps the values it starts with.
  loader: {
    staleReloadMode: 'blocking',
    handler: async ({ context, cause }) => {
      await Promise.all([
        context.queryClient
          .fetchQuery(careersSettingsQuery)
          .catch(keepOpen(cause)),
        context.queryClient
          .fetchQuery(careersSectionsQuery)
          .catch(keepOpen(cause)),
      ])
    },
  },
  head: () => ({ meta: [{ title: 'Careers page · HirePug' }] }),
  component: CareersSettings,
})

type Copy = { label: string; copy: () => void }

const copyRefused =
  "Your browser didn't allow copying. Select the text and copy it yourself."

/** Copy buttons that say "Copied" until something else is copied. */
function useCopy() {
  const [copied, setCopied] = useState('')
  // Which one the browser refused.
  const [failed, setFailed] = useState('')
  const button = (key: string, text: string, label: string): Copy => ({
    label: copied === key ? 'Copied' : label,
    copy: async () => {
      try {
        await navigator.clipboard.writeText(text)
        setCopied(key)
        setFailed('')
      } catch {
        setCopied('')
        setFailed(key)
      }
    },
  })
  return { button, copied, failed, reset: () => setCopied('') }
}

function CopyButton({ copy, primary }: { copy: Copy; primary?: boolean }) {
  return (
    <Button
      size="sm"
      variant={primary ? 'default' : 'secondary'}
      onClick={copy.copy}
    >
      <CopyIcon />
      <span aria-live="polite">{copy.label}</span>
    </Button>
  )
}

/** Says so beside a copy button when the browser refused it. */
function CopyRefused({
  copies,
  of,
}: {
  copies: ReturnType<typeof useCopy>
  of: string
}) {
  return (
    <span
      role="status"
      className="text-[15px] leading-[1.45] text-muted-foreground"
    >
      {copies.failed === of && copyRefused}
    </span>
  )
}

function CareersSettings() {
  const { data } = useSuspenseQuery(careersSettingsQuery)
  const copies = useCopy()
  return (
    <>
      <Section
        title="Your careers page"
        description="Share this link anywhere. It always shows your open jobs."
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <a
            href={data.url}
            target="_blank"
            className="text-xl font-semibold [overflow-wrap:anywhere] no-underline hover:text-primary"
          >
            {data.url.replace(/^https?:\/\//, '')}
          </a>
          <div className="flex flex-wrap gap-2">
            <CopyButton copy={copies.button('link', data.url, 'Copy link')} />
            <Button asChild variant="outline" size="sm">
              <a href={data.url} target="_blank">
                Open page
              </a>
            </Button>
          </div>
          <CopyRefused copies={copies} of="link" />
        </div>
      </Section>
      <LookSection />
      {/* Its editor asks before changes are dropped, for all of this page. */}
      <PageSectionsPart />
      {data.branding && <BrandingSection {...data.branding} />}
      <EmbedSection copies={copies} />
      <Section
        title="Job boards"
        description="Job boards can pull your open, public jobs from this feed."
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
          <code className="font-mono text-[15px] [overflow-wrap:anywhere]">
            {data.boardsFeed.replace(/^https?:\/\//, '')}
          </code>
          <CopyButton
            copy={copies.button('boards', data.boardsFeed, 'Copy link')}
          />
          <CopyRefused copies={copies} of="boards" />
        </div>
        <p className="text-[15px] leading-[1.45] text-muted-foreground">
          To submit it, look for “XML feed” in the board's help for employers,
          or ask their support, and give them this address. Many boards also
          want the email address of your account with them, to check who you
          are. The board decides which jobs it shows and how soon. Changes reach
          the feed within five minutes.
        </p>
        <BoardEmail />
      </Section>
      <DevelopersSection copies={copies} />
    </>
  )
}

function BoardEmail() {
  const { data } = useSuspenseQuery(careersSettingsQuery)
  const queryClient = useQueryClient()
  const saved = data.jobBoardEmail
  // Only what someone typed, so that an untouched field follows newer data.
  const [typed, setTyped] = useState<string>()
  const value = typed ?? saved
  const [done, setDone] = useState(false)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<string>()
  const askDuring = useFormSave()
  const isOpen = useIsOpen()
  const field = useRef<HTMLInputElement>(null)
  // What someone typed before the page was ready, which is still in the field.
  useLayoutEffect(() => {
    const early = field.current!.value
    // More or fewer spaces alone are no change, as in onBlur.
    if (early.trim() === saved) field.current!.value = saved
    else setTyped(early)
  }, [])

  const dirty = value.trim() !== saved
  const problem =
    careersSettingsSchema.shape.jobBoardEmail.safeParse(value).error?.issues[0]
      ?.message

  const set = (next: string | undefined) => {
    setTyped(next)
    setDone(false)
    setFailure(undefined)
  }

  async function save() {
    setPending(true)
    setFailure(undefined)
    try {
      const jobBoardEmail = value.trim()
      await askDuring(() => saveCareersSettings({ data: { jobBoardEmail } }))
      queryClient.setQueryData(
        careersSettingsQuery.queryKey,
        (before) => before && { ...before, jobBoardEmail },
      )
      // What was typed in the meantime stays, but not spaces alone.
      const dropSpaces = () =>
        setTyped((now) => (now?.trim() === jobBoardEmail ? undefined : now))
      dropSpaces()
      await queryClient.invalidateQueries(careersSettingsQuery)
      dropSpaces()
      setDone(true)
    } catch (error) {
      // What was put back in the meantime is no change any more.
      setTyped((now) => (now?.trim() === saved ? undefined : now))
      setFailure(errorMessage(error))
      if (!isOpen(field.current))
        sayNotSaved(
          'The email of your account at the job board was not saved.',
          errorMessage(error),
        )
    }
    setPending(false)
  }

  return (
    <>
      {/* Or Back fills in what the field had before, see LookSection. */}
      <form autoComplete="off" className="flex max-w-[520px] flex-col gap-1.5">
        {/* Without it, Enter loads the page again and drops what was typed. */}
        <button type="submit" disabled hidden />
        <label htmlFor="board-email" className="text-[15px] font-semibold">
          Email of your account at the job board
        </label>
        <Input
          ref={field}
          id="board-email"
          inputMode="email"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={value}
          aria-invalid={problem ? true : undefined}
          aria-describedby="board-email-hint board-email-problem"
          onChange={({ target }) =>
            // Until the answer, a value that is back to the old one is a change.
            set(target.value === saved && !pending ? undefined : target.value)
          }
          onBlur={() => {
            // Or its spaces keep this address when someone saves a newer one.
            if (!dirty && !pending) setTyped(undefined)
          }}
        />
        <span id="board-email-hint" className={noteClass()}>
          Optional. It is public: anyone who opens the feed can see it.
        </span>
        {/* Always with its room: the buttons below stay where they are. */}
        <span
          id="board-email-problem"
          role="status"
          className={`min-h-[1.45em] ${noteClass(true)}`}
        >
          {problem}
        </span>
      </form>
      <SaveBar
        label="Save email"
        ready={dirty && !problem}
        dirty={dirty}
        pending={pending}
        onSave={save}
        onDiscard={() => set(undefined)}
        note={
          failure
            ? { text: failure, loud: true }
            : done && !dirty
              ? { text: 'Saved. The feed updates within five minutes.' }
              : dirty
                ? { text: 'You have unsaved changes.' }
                : undefined
        }
      />
    </>
  )
}

function PageSectionsPart() {
  const { data: sections } = useSuspenseQuery(careersSectionsQuery)
  return (
    <Section
      id="page-sections"
      title="Page sections"
      description="Shown below your jobs, and on the page of each job that does not have its own. Changes are public at once."
    >
      <PageSectionsEditor
        jobId={null}
        sections={sections}
        queryKey={careersSectionsQuery.queryKey}
      />
    </Section>
  )
}

/** A colour picker beside a field with the colour's code. */
function ColourField({
  id,
  label,
  pickLabel,
  value,
  picked,
  note,
  pickerRef,
  codeRef,
  onChange,
  onBlur,
}: {
  id: string
  label: string
  pickLabel: string
  value: string
  /** What the picker shows, which cannot be empty. */
  picked: string
  note: FieldNote
  pickerRef: Ref<HTMLInputElement>
  codeRef: Ref<HTMLInputElement>
  onChange: (value: string) => void
  onBlur: () => void
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[15px] font-semibold">
        {label}
      </label>
      <div className="flex items-center gap-2.5">
        <input
          ref={pickerRef}
          type="color"
          aria-label={pickLabel}
          value={picked.toLowerCase()}
          onChange={(event) => onChange(event.target.value)}
          className="h-12 w-16 flex-none cursor-pointer rounded-[14px] border border-input bg-background p-1"
        />
        <Input
          ref={codeRef}
          id={id}
          autoCapitalize="none"
          spellCheck={false}
          className="w-[130px]"
          value={value}
          aria-invalid={note.loud}
          aria-describedby={`${id}-note`}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
        />
      </div>
      <span id={`${id}-note`} role="status" className={noteClass(note.loud)}>
        {note.text}
      </span>
    </div>
  )
}

const wrongColour = {
  text: 'Enter a colour code, such as #2C715F.',
  loud: true,
}

/** What a picker or its field had before the page was ready. */
function earlyColour(
  picker: HTMLInputElement,
  { value: code }: HTMLInputElement,
  saved: string,
) {
  const picked = code === saved && picker.value !== picker.defaultValue
  return picked ? picker.value : code
}

const noWebAddress = (example: string) =>
  `Enter a web address, such as ${example}.`

/** What is wrong with a web address that someone typed. */
const urlProblem = (text: string, example: string) =>
  !isWebAddress(text)
    ? noWebAddress(example)
    : withProtocol(text).length > 200
      ? 'Use at most 200 characters.'
      : undefined

const policyField = {
  key: 'privacyPolicyUrl',
  name: 'Privacy policy',
  example: 'example.com/privacy',
} as const
const urlFields = [policyField, ...socialNetworks]
type UrlField = (typeof urlFields)[number]
type UrlKey = UrlField['key']

// British, so without a comma before "and".
const list = new Intl.ListFormat('en-GB')

/** Says which fields to correct, if any. */
const unsavedText = (wrong: string[]) =>
  wrong.length > 0
    ? `You have unsaved changes. To save, correct ${list.format(wrong.map((name) => `“${name}”`))}.`
    : 'You have unsaved changes.'

const lookKeys = careersSettingsSchema
  .omit({ jobBoardEmail: true })
  .keyof().options
type Look = Record<(typeof lookKeys)[number], string>

/** The fields of `now` that are not as in `before`. */
function differences(now: Partial<Look>, before: Look) {
  const found: Partial<Look> = {}
  for (const key of lookKeys)
    if (now[key] !== undefined && now[key] !== before[key])
      found[key] = now[key]
  return found
}

function LookSection() {
  const { data } = useSuspenseQuery(careersSettingsQuery)
  const queryClient = useQueryClient()
  const saved: Look = {
    ...data,
    brandColor: hexOf(data.brandColor ?? '') ?? DEFAULT_BRAND_COLOR,
  }
  // Only what someone changed, so that the other fields follow newer data.
  const [changes, setChanges] = useState<Partial<Look>>({})
  const form: Look = { ...saved, ...changes }
  const [done, setDone] = useState(false)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<string>()

  // The web addresses that were left with a mistake. Only these show it.
  const [marked, setMarked] = useState<Partial<Record<UrlKey, boolean>>>({})

  const askDuring = useFormSave()
  const isOpen = useIsOpen()
  const introRef = useRef<HTMLTextAreaElement>(null)
  const pickerRef = useRef<HTMLInputElement>(null)
  const codeRef = useRef<HTMLInputElement>(null)
  const urlRefs = useRef<Partial<Record<UrlKey, HTMLInputElement | null>>>({})
  // What someone changed before the page was ready, which is still in the fields.
  useLayoutEffect(() => {
    const now: Partial<Look> = {
      careersIntro: introRef.current!.value,
      brandColor: earlyColour(
        pickerRef.current!,
        codeRef.current!,
        saved.brandColor,
      ),
    }
    const left: typeof marked = {}
    for (const { key, example } of urlFields) {
      const field = urlRefs.current[key]!
      now[key] = field.value
      left[key] =
        field !== document.activeElement &&
        Boolean(urlProblem(field.value, example))
    }
    setChanges(differences(now, saved))
    setMarked(left)
  }, [])

  const hex = hexOf(form.brandColor)
  const brand = hex ?? saved.brandColor
  const white = takesWhiteText(brand)
  const onBrand = white ? '#FFFFFF' : '#1A1A1A'
  const tidied: Look = {
    ...form,
    careersIntro: form.careersIntro.trim(),
    brandColor: hex ?? form.brandColor,
  }
  for (const { key } of urlFields)
    if (isWebAddress(form[key])) tidied[key] = withProtocol(form[key])
  const unsaved = differences(tidied, saved)
  const dirty = Object.keys(unsaved).length > 0
  const wrongUrls = urlFields.filter(({ key, example }) =>
    urlProblem(form[key], example),
  )
  const ready = dirty && Boolean(hex) && wrongUrls.length === 0
  const unsavedNote = (urls: UrlField[]) =>
    unsavedText([
      ...(hex ? [] : ['Brand colour']),
      ...urls.map(({ name }) => name),
    ])
  const markedUrls = wrongUrls.filter(({ key }) => marked[key])

  /** Spaces around `text` alone are no change of the intro. If they stayed, it
   * would not follow a newer one that someone else saves. */
  const dropSpaces = (text: string) =>
    setChanges(({ careersIntro, ...others }) =>
      careersIntro === undefined || careersIntro.trim() === text
        ? others
        : { ...others, careersIntro },
    )
  // Typed before the page was ready, or during a save. While the cursor is still
  // there, the next word may follow.
  useEffect(() => {
    if (!pending && document.activeElement !== introRef.current)
      dropSpaces(saved.careersIntro)
  }, [pending])

  const set = (change: Partial<Look>) => {
    setChanges({ ...changes, ...change })
    setDone(false)
    setFailure(undefined)
  }
  const tidy = () => {
    // Until the answer, a value that is back to the old one is a change too.
    if (pending) return
    setChanges({
      ...differences(tidied, saved),
      // Its spaces stay until it is saved.
      ...(changes.careersIntro !== undefined && {
        careersIntro: changes.careersIntro,
      }),
    })
  }

  async function save() {
    setPending(true)
    setFailure(undefined)
    try {
      await askDuring(() => saveCareersSettings({ data: unsaved }))
      queryClient.setQueryData(
        careersSettingsQuery.queryKey,
        (before) => before && { ...before, ...unsaved },
      )
      // What was typed in the meantime stays.
      setChanges((now) => differences(now, form))
      await queryClient.invalidateQueries(careersSettingsQuery)
      const newest = queryClient.getQueryData(careersSettingsQuery.queryKey)
      if (newest?.careersIntro !== tidied.careersIntro)
        dropSpaces(tidied.careersIntro)
      setDone(true)
    } catch (error) {
      setFailure(errorMessage(error))
      if (!isOpen(introRef.current))
        sayNotSaved('The careers page was not saved.', errorMessage(error))
    }
    setPending(false)
  }

  const urlField = ({ key, name, example }: UrlField, hint?: string) => {
    const problem = marked[key] ? urlProblem(form[key], example) : undefined
    const mark = (text: string) =>
      setMarked({ ...marked, [key]: Boolean(urlProblem(text, example)) })
    return (
      <div key={key} className="flex flex-col gap-1.5">
        <label htmlFor={key} className="text-[15px] font-semibold">
          {name}
        </label>
        <Input
          ref={(field) => {
            urlRefs.current[key] = field
          }}
          id={key}
          inputMode="url"
          autoCapitalize="none"
          value={form[key]}
          aria-invalid={problem ? true : undefined}
          aria-describedby={`${key}-note`}
          onChange={({ target }) => {
            set({ [key]: target.value })
            // Once shown, it stays until the address is right.
            if (marked[key]) mark(target.value)
          }}
          onKeyDown={({ key: pressed, nativeEvent }) => {
            if (pressed === 'Enter' && !nativeEvent.isComposing) mark(form[key])
          }}
          onBlur={() => {
            tidy()
            mark(form[key])
          }}
        />
        <div className="grid *:[grid-area:1/1]">
          <span id={`${key}-note`} className={noteClass(Boolean(problem))}>
            {problem ?? hint}
          </span>
          {/* Always with its room, or what is below moves. The longest for all
              fields, so that they are evenly apart. */}
          <span aria-hidden className={`invisible ${noteClass(true)}`}>
            {noWebAddress(socialNetworks[0].example)}
          </span>
          {hint && (
            <span aria-hidden className={`invisible ${noteClass()}`}>
              {hint}
            </span>
          )}
        </div>
      </div>
    )
  }

  const tone: FieldNote = !hex
    ? wrongColour
    : {
        text: white
          ? 'Used for buttons and accents.'
          : 'This colour is light, so buttons will use dark text to stay readable.',
      }
  const [first] = data.jobs

  return (
    <Section
      title="Look and content"
      description="What candidates see before they pick a job."
    >
      <div className="flex flex-wrap gap-x-8 gap-y-6">
        <div className="flex min-w-0 flex-[1_1_340px] flex-col gap-5">
          {/* Or Back fills in what these fields had before, also for another
              company, and that looks typed. Safari only listens to a form. */}
          <form autoComplete="off" className="contents">
            <label className="flex flex-col gap-1.5">
              <span className="text-[15px] font-semibold">Intro text</span>
              <Textarea
                ref={introRef}
                id="intro"
                rows={5}
                className="field-sizing-fixed leading-normal"
                value={form.careersIntro}
                onChange={(event) => set({ careersIntro: event.target.value })}
                onBlur={() => {
                  // Until the answer, the old text is a change too.
                  if (!pending) dropSpaces(saved.careersIntro)
                }}
              />
            </label>
            <ColourField
              id="hex"
              label="Brand colour"
              pickLabel="Pick a brand colour"
              value={form.brandColor}
              picked={brand}
              note={tone}
              pickerRef={pickerRef}
              codeRef={codeRef}
              onChange={(brandColor) => set({ brandColor })}
              onBlur={tidy}
            />
            {urlField(
              policyField,
              'Linked where candidates agree to the use of their details.',
            )}
            <div
              role="group"
              aria-labelledby="social-links"
              className="flex flex-col gap-3"
            >
              <div>
                <h3 id="social-links" className="text-[17px] font-bold">
                  Social links
                </h3>
                <p className="text-[15px] leading-[1.45] text-muted-foreground">
                  Shown at the bottom of your careers page and job pages.
                </p>
              </div>
              {socialNetworks.map((network) => urlField(network))}
            </div>
          </form>
        </div>
        <div
          role="img"
          aria-label="Preview of your careers page"
          className="flex min-w-0 flex-[1_1_340px] flex-col gap-2 self-start"
        >
          <span className="text-[15px] leading-[1.45] text-muted-foreground">
            How the top of your page will look
          </span>
          <div className="overflow-clip rounded-2xl border border-[#c6d8ea]">
            <div className="h-2" style={{ background: brand }} />
            <div className="flex flex-col gap-3.5 p-6">
              <div className="flex items-center gap-3">
                {data.logoUrl ? (
                  <img
                    src={data.logoUrl}
                    alt=""
                    className="size-10 rounded-[10px] object-contain"
                  />
                ) : (
                  <span
                    className="flex size-10 items-center justify-center rounded-[10px] font-bold"
                    style={{ background: brand, color: onBrand }}
                  >
                    {data.name.slice(0, 1).toUpperCase()}
                  </span>
                )}
                <span className="font-heading text-xl font-bold">
                  {data.name}
                </span>
              </div>
              <p className="leading-normal [overflow-wrap:anywhere] whitespace-pre-line text-[#333333]">
                {/* As it will be saved, so that nothing moves when its spaces go. */}
                {tidied.careersIntro}
              </p>
              <div className="flex items-center justify-between gap-3 border-t border-[#dddddd] pt-3.5 text-[#222222]">
                <span className="flex flex-col gap-px">
                  <span className="font-semibold">
                    {first?.title ?? 'Your first job'}
                  </span>
                  <span className="text-sm text-[#5a5a5a]">
                    {first ? jobFacts(first) : 'Where and how people work'}
                  </span>
                </span>
                <span
                  className="rounded-lg px-[18px] py-2.5 font-semibold"
                  style={{ background: brand, color: onBrand }}
                >
                  Apply
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
      <SaveBar
        ready={ready}
        dirty={dirty}
        pending={pending}
        onSave={save}
        onDiscard={() => {
          setChanges({})
          setMarked({})
          setDone(false)
          setFailure(undefined)
        }}
        note={
          failure
            ? { text: failure, loud: true }
            : done && !dirty
              ? { text: 'Saved. Your careers page is up to date.' }
              : dirty
                ? {
                    text: unsavedNote(markedUrls),
                    room:
                      markedUrls.length < wrongUrls.length
                        ? unsavedNote(wrongUrls)
                        : undefined,
                  }
                : undefined
        }
      />
    </Section>
  )
}

const THEMES = {
  light: {
    bg: '#FFFFFF',
    fg: '#222222',
    dim: '#5A5A5A',
    line: '#D5D9DE',
    band: '#F3F5F7',
  },
  dark: {
    bg: '#1E2329',
    fg: '#F2F4F6',
    dim: '#B4BDC7',
    line: '#46505B',
    band: '#2A3038',
  },
}

/** HirePug Cloud only. Self-hosters decide with SHOW_POWERED_BY. */
function BrandingSection({
  canHide,
  hidden,
}: {
  canHide: boolean
  hidden: boolean
}) {
  const queryClient = useQueryClient()
  const hydrated = useHydrated()
  const [hide, setHide] = useState(hidden)

  async function change(value: 'show' | 'hide') {
    setHide(value === 'hide')
    try {
      await saveBranding({ data: { hide: value === 'hide' } })
      await queryClient.invalidateQueries(careersSettingsQuery)
      toast.success(
        value === 'hide'
          ? '"Powered by HirePug" is hidden.'
          : '"Powered by HirePug" is shown.',
      )
    } catch (error) {
      setHide(hidden)
      toast.error(errorMessage(error))
    }
  }

  return (
    <Section
      title="Powered by HirePug"
      description="The small link at the bottom of your careers page and widget."
    >
      {canHide ? (
        <Segmented
          label="Powered by HirePug"
          className="self-start"
          disabled={!hydrated}
          value={hide ? 'hide' : 'show'}
          onChange={change}
          options={[
            { value: 'show', label: 'Show' },
            { value: 'hide', label: 'Hide' },
          ]}
        />
      ) : (
        <p className="text-[17px]">
          It always shows on a trial and on Starter. Growth, Scale and Unlimited
          can hide it once they are paid for.
        </p>
      )}
    </Section>
  )
}

function EmbedSection({ copies }: { copies: ReturnType<typeof useCopy> }) {
  const { data } = useSuspenseQuery(careersSettingsQuery)
  const queryClient = useQueryClient()
  const [theme, setTheme] = useState<'light' | 'dark'>('light')
  const [group, setGroup] = useState<'none' | 'department' | 'location'>('none')
  const [layout, setLayout] = useState<'standard' | 'compact'>('standard')
  const [colours, setColours] = useState({ accent: '', link: '' })
  const [open, setOpen] = useState(data.embedOpen)
  const [first, setFirst] = useState({ department: '', location: '' })
  const [shown, setShown] = useState(first)
  const { departments, locations } = data
  const hydrated = useHydrated()
  /** The menus by their label. */
  const menus = useRef<Record<string, HTMLSelectElement | null>>({})
  const accentPicker = useRef<HTMLInputElement>(null)
  const accentCode = useRef<HTMLInputElement>(null)
  const linkPicker = useRef<HTMLInputElement>(null)
  const linkCode = useRef<HTMLInputElement>(null)
  // What someone chose before the page was ready, which is still in the menus.
  useLayoutEffect(() => {
    const early = (label: string) => menus.current[label]?.value ?? ''
    const department = early('Show this department first')
    const location = early('Show this location first')
    setFirst({ department, location })
    setShown({
      department: early('Preview department') || department,
      location: early('Preview location') || location,
    })
    setColours({
      accent: earlyColour(accentPicker.current!, accentCode.current!, ''),
      link: earlyColour(linkPicker.current!, linkCode.current!, ''),
    })
  }, [])

  const accent = hexOf(colours.accent)
  const link = hexOf(colours.link)
  const groupBy = group === 'none' ? undefined : group
  const compact = layout === 'compact'
  const code = embedSnippet(data.embedScript, {
    org: data.slug,
    theme: theme === 'dark' ? theme : undefined,
    department: first.department,
    location: first.location,
    accent: accent ?? undefined,
    'link-color': link ?? undefined,
    'group-by': groupBy,
    layout: compact ? layout : undefined,
  })
  const jobs = data.jobs.filter(
    (job) =>
      (!shown.department || job.department === shown.department) &&
      (!shown.location || job.location === shown.location),
  )
  const groups = groupJobs(
    jobs,
    groupBy === 'location' ? locations : departments,
    groupBy,
  )
  const t = THEMES[theme]

  async function changeOpen(value: 'widget' | 'page') {
    const before = open
    setOpen(value)
    try {
      await saveEmbedOpen({ data: { embedOpen: value } })
      await queryClient.invalidateQueries(careersSettingsQuery)
      toast.success(
        value === 'page'
          ? 'Jobs now open on your careers page, also in widgets already on your website.'
          : 'Jobs now open in the widget, also in widgets already on your website.',
      )
    } catch (error) {
      setOpen(before)
      toast.error(errorMessage(error))
    }
  }

  const pickFirst = (changes: Partial<typeof first>) => {
    setFirst({ ...first, ...changes })
    setShown({ ...shown, ...changes })
    copies.reset()
  }

  const colourField = (
    key: keyof typeof colours,
    props: Pick<
      ComponentProps<typeof ColourField>,
      'id' | 'label' | 'pickLabel' | 'picked' | 'pickerRef' | 'codeRef'
    >,
    hint: string,
  ) => {
    const value = colours[key]
    const hex = hexOf(value)
    return (
      <div className="min-w-0 flex-[1_1_240px]">
        <ColourField
          {...props}
          value={value}
          picked={hex ?? props.picked}
          note={value.trim() && !hex ? wrongColour : { text: hint }}
          onChange={(colour) => {
            setColours({ ...colours, [key]: colour })
            copies.reset()
          }}
          onBlur={() => setColours({ ...colours, [key]: hex ?? value.trim() })}
        />
      </div>
    )
  }

  const select = (
    label: string,
    value: string,
    all: string,
    options: string[],
    onChange: (value: string) => void,
  ) => (
    <label className="flex min-w-0 flex-[1_1_240px] flex-col gap-1.5">
      <span className="text-[15px] font-semibold">{label}</span>
      <select
        ref={(menu) => {
          menus.current[label] = menu
        }}
        className={`w-full ${nativeSelectClass}`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{all}</option>
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </label>
  )

  const previewSelect = (
    label: string,
    value: string,
    all: string,
    options: string[],
    onChange: (value: string) => void,
  ) => (
    <select
      ref={(menu) => {
        menus.current[label] = menu
      }}
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="h-11 min-w-0 flex-[1_1_200px] rounded-lg border px-3 text-ellipsis"
      style={{ borderColor: t.line, background: t.bg, color: t.fg }}
    >
      <option value="">{all}</option>
      {options.map((option) => (
        <option key={option} value={option}>
          {option}
        </option>
      ))}
    </select>
  )

  return (
    <Section
      title="Embed on your website"
      description="Show your open jobs on your own site. People can apply without leaving it."
    >
      <div className="flex flex-wrap gap-5">
        <div className="flex min-w-0 flex-[1_1_240px] flex-col gap-1.5">
          <span className="text-[15px] font-semibold">Theme</span>
          <Segmented
            label="Theme"
            size="sm"
            className="h-12"
            disabled={!hydrated}
            value={theme}
            onChange={(value) => {
              setTheme(value)
              copies.reset()
            }}
            options={[
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
            ]}
          />
        </div>
        <div className="flex min-w-0 flex-[1_1_240px] flex-col gap-1.5">
          <span className="text-[15px] font-semibold">Where a job opens</span>
          <Segmented
            label="Where a job opens"
            size="sm"
            className="h-12"
            disabled={!hydrated}
            value={open}
            onChange={changeOpen}
            options={[
              { value: 'widget', label: 'In the widget' },
              { value: 'page', label: 'Careers page' },
            ]}
          />
        </div>
      </div>
      <div className="flex flex-wrap gap-5">
        <div className="flex min-w-0 flex-[1_1_240px] flex-col gap-1.5">
          <span className="text-[15px] font-semibold">Group jobs</span>
          <Segmented
            label="Group jobs"
            size="sm"
            // Three of the usual width do not fit on a phone.
            className="h-12 *:min-w-fit"
            disabled={!hydrated}
            value={group}
            onChange={(value) => {
              setGroup(value)
              copies.reset()
            }}
            options={[
              { value: 'none', label: 'None' },
              { value: 'department', label: 'Department' },
              { value: 'location', label: 'Location' },
            ]}
          />
        </div>
        <div className="flex min-w-0 flex-[1_1_240px] flex-col gap-1.5">
          <span className="text-[15px] font-semibold">Layout</span>
          <Segmented
            label="Layout"
            size="sm"
            className="h-12"
            disabled={!hydrated}
            value={layout}
            onChange={(value) => {
              setLayout(value)
              copies.reset()
            }}
            options={[
              { value: 'standard', label: 'Standard' },
              { value: 'compact', label: 'Compact' },
            ]}
          />
        </div>
      </div>
      {/* As in LookSection: Back fills in nothing of another company. */}
      <form autoComplete="off" className="contents">
        <div className="flex flex-wrap gap-5">
          {colourField(
            'accent',
            {
              id: 'embed-accent',
              label: 'Accent colour',
              pickLabel: 'Pick an accent colour',
              picked: hexOf(data.brandColor ?? '') ?? DEFAULT_BRAND_COLOR,
              pickerRef: accentPicker,
              codeRef: accentCode,
            },
            'For buttons. Leave it empty to use your brand colour.',
          )}
          {colourField(
            'link',
            {
              id: 'embed-link',
              label: 'Link colour',
              pickLabel: 'Pick a link colour',
              picked: t.fg,
              pickerRef: linkPicker,
              codeRef: linkCode,
            },
            'For job titles and links. Leave it empty to use the text colour.',
          )}
        </div>
        <div className="flex flex-wrap gap-5">
          {select(
            'Show this department first',
            first.department,
            'All departments',
            departments,
            (department) => pickFirst({ department }),
          )}
          {select(
            'Show this location first',
            first.location,
            'All locations',
            locations,
            (location) => pickFirst({ location }),
          )}
        </div>
      </form>
      <div className="flex flex-col gap-2.5 rounded-[14px] bg-tint px-[18px] py-4">
        <code className="font-mono text-[15px] leading-[1.6] [overflow-wrap:anywhere]">
          {code}
        </code>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
          <CopyButton copy={copies.button('code', code, 'Copy code')} primary />
          <span className="text-[15px] leading-[1.45] text-muted-foreground">
            {copies.failed === 'code'
              ? copyRefused
              : copies.copied === 'code'
                ? 'Now paste it into your website, where the jobs should appear.'
                : 'Paste it into your website, where the jobs should appear.'}
          </span>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <h3 className="text-[17px] font-bold">Preview</h3>
        <p className="text-[15px] leading-[1.45] text-muted-foreground">
          Try it out. Nothing you send from this preview is saved.
        </p>
        <div
          className="overflow-clip rounded-2xl border border-[#c6d8ea]"
          style={{ background: t.bg, color: t.fg }}
        >
          <form
            autoComplete="off"
            className="flex flex-wrap gap-3 border-b px-5 py-[18px]"
            style={{ borderColor: t.line }}
          >
            {previewSelect(
              'Preview department',
              shown.department,
              'All departments',
              departments,
              (department) => setShown({ ...shown, department }),
            )}
            {previewSelect(
              'Preview location',
              shown.location,
              'All locations',
              locations,
              (location) => setShown({ ...shown, location }),
            )}
          </form>
          <div
            tabIndex={0}
            role="region"
            aria-label="Jobs in the preview"
            className="h-[330px] overflow-y-auto"
          >
            {groups.map(({ name, jobs: rows }) => (
              <Fragment key={name}>
                {name && (
                  <h4
                    className="border-b px-5 py-2 font-heading font-semibold wrap-anywhere"
                    style={{ borderColor: t.line, background: t.band }}
                  >
                    {name}
                  </h4>
                )}
                {rows.map((job, index) => (
                  <div
                    key={index}
                    className={`flex border-b px-5 ${compact ? 'min-h-11 flex-wrap content-center items-baseline gap-x-3 py-1.5' : 'flex-col gap-0.5 py-[13px]'}`}
                    style={{ borderColor: t.line }}
                  >
                    <span
                      className="text-[17px] font-semibold wrap-anywhere"
                      style={{ color: link ?? undefined }}
                    >
                      {job.title}
                    </span>
                    <span
                      className="text-sm wrap-anywhere"
                      style={{ color: t.dim }}
                    >
                      {jobFacts(job, groupBy)}
                    </span>
                  </div>
                ))}
              </Fragment>
            ))}
            {jobs.length === 0 && (
              <p className="p-5">No open jobs here right now.</p>
            )}
          </div>
          <div
            className="flex flex-wrap justify-between gap-x-4 gap-y-1 border-t px-5 py-3 text-sm"
            style={{ borderColor: t.line, color: t.dim }}
          >
            <span>
              {jobs.length} {jobs.length === 1 ? 'open job' : 'open jobs'}
            </span>
            <span>Powered by HirePug</span>
          </div>
          {accent && (
            <div
              className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t px-5 py-4"
              style={{ borderColor: t.line }}
            >
              <span
                className="inline-flex h-12 items-center rounded-full px-5 font-semibold"
                style={{
                  background: accent,
                  color: textOn(accent),
                  // As in the widget, see brandStyle.
                  boxShadow:
                    theme === 'dark' && ringOn(t.bg, accent) !== accent
                      ? `inset 0 0 0 1px ${t.fg}`
                      : undefined,
                }}
              >
                Send application
              </span>
              <span className="text-sm" style={{ color: t.dim }}>
                Buttons in the application form
              </span>
            </div>
          )}
        </div>
      </div>
    </Section>
  )
}

function DevelopersSection({ copies }: { copies: ReturnType<typeof useCopy> }) {
  const { data } = useSuspenseQuery(careersSettingsQuery)
  const [open, setOpen] = useState(false)
  return (
    <Section
      title="For developers"
      description="Two extra options, if you build your own pages."
    >
      <Button
        variant="secondary"
        size="sm"
        className="self-start"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? 'Hide developer options' : 'Show developer options'}
      </Button>
      {open && (
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-1.5">
            <h3 className="text-[17px] font-bold">
              Put the widget somewhere else on the page
            </h3>
            <p className="text-[15px] leading-[1.45] text-muted-foreground">
              Add <code>data-target</code> with a CSS selector to the code, such
              as <code>data-target="#jobs"</code>.
            </p>
          </div>
          <div className="flex flex-col gap-2">
            <h3 className="text-[17px] font-bold">Build your own list</h3>
            <p className="text-[15px] leading-[1.45] text-muted-foreground">
              Your open jobs as JSON, updated within five minutes.
            </p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
              <code className="font-mono text-[15px] [overflow-wrap:anywhere]">
                {data.jobsFeed.replace(/^https?:\/\//, '')}
              </code>
              <CopyButton
                copy={copies.button('feed', data.jobsFeed, 'Copy link')}
              />
              <CopyRefused copies={copies} of="feed" />
            </div>
          </div>
        </div>
      )}
    </Section>
  )
}
