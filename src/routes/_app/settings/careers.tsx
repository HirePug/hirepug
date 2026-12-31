import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, useHydrated } from '@tanstack/react-router'
import { useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { errorMessage, nativeSelectClass } from '#/components/form.tsx'
import { CopyIcon } from '#/components/icons.tsx'
import { PageSectionsEditor } from '#/components/page-sections-editor.tsx'
import { Section } from '#/components/page.tsx'
import { SaveBar } from '#/components/save-bar.tsx'
import { Segmented } from '#/components/segmented.tsx'
import { noteClass } from '#/components/slug-field.tsx'
import type { FieldNote } from '#/components/slug-field.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { Textarea } from '#/components/ui/textarea.tsx'
import { embedSnippet } from '#/lib/careers.ts'
import { saveBranding } from '#/lib/functions/billing.ts'
import {
  careersSettingsQuery,
  saveCareersSettings,
  saveEmbedOpen,
} from '#/lib/functions/organization.ts'
import { careersSectionsQuery } from '#/lib/functions/page-sections.ts'
import { employmentTypes, workplaceTypes } from '#/lib/jobs.ts'
import {
  hexOf,
  isWebAddress,
  takesWhiteText,
  withProtocol,
} from '#/lib/settings.ts'

// The colour of public pages until a company picks one, see styles.css.
const DEFAULT_BRAND_COLOR = '#2F170E'

export const Route = createFileRoute('/_app/settings/careers')({
  // As for job details: the form keeps the values it starts with.
  loader: {
    staleReloadMode: 'blocking',
    handler: async ({ context }) => {
      await Promise.all([
        context.queryClient.fetchQuery(careersSettingsQuery),
        context.queryClient.fetchQuery(careersSectionsQuery),
      ])
    },
  },
  head: () => ({ meta: [{ title: 'Careers page · HirePug' }] }),
  component: CareersSettings,
})

type Copy = { label: string; copy: () => void }

/** Copy buttons that say "Copied" until something else is copied. */
function useCopy() {
  const [copied, setCopied] = useState('')
  const [failed, setFailed] = useState(false)
  const button = (key: string, text: string, label: string): Copy => ({
    label: copied === key ? 'Copied' : label,
    copy: async () => {
      try {
        await navigator.clipboard.writeText(text)
        setCopied(key)
        setFailed(false)
      } catch {
        setCopied('')
        setFailed(true)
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
        </div>
      </Section>
      <LookSection />
      <PageSectionsPart />
      {data.branding && <BrandingSection {...data.branding} />}
      <EmbedSection copies={copies} />
      <DevelopersSection copies={copies} />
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

function LookSection() {
  const { data } = useSuspenseQuery(careersSettingsQuery)
  const queryClient = useQueryClient()
  const saved = {
    intro: data.careersIntro,
    colour: hexOf(data.brandColor ?? '') ?? DEFAULT_BRAND_COLOR,
    policy: data.privacyPolicyUrl,
  }
  const [form, setForm] = useState(saved)
  const [done, setDone] = useState(false)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<string>()

  const introRef = useRef<HTMLTextAreaElement>(null)
  const pickerRef = useRef<HTMLInputElement>(null)
  const codeRef = useRef<HTMLInputElement>(null)
  const policyRef = useRef<HTMLInputElement>(null)
  // What someone changed before the page was ready, which is still in the fields.
  useLayoutEffect(() => {
    const picker = pickerRef.current!
    const code = codeRef.current!.value
    const picked = code === saved.colour && picker.value !== picker.defaultValue
    setForm({
      intro: introRef.current!.value,
      colour: picked ? picker.value : code,
      policy: policyRef.current!.value,
    })
  }, [])

  const hex = hexOf(form.colour)
  const brand = hex ?? saved.colour
  const white = takesWhiteText(brand)
  const onBrand = white ? '#FFFFFF' : '#1A1A1A'
  const policyOk = isWebAddress(form.policy)
  const tidied = {
    intro: form.intro.trim(),
    colour: hex ?? form.colour,
    policy: policyOk ? withProtocol(form.policy) : form.policy,
  }
  const dirty =
    tidied.intro !== saved.intro ||
    tidied.colour !== saved.colour ||
    tidied.policy !== saved.policy
  const ready = dirty && Boolean(hex) && policyOk

  const set = (changes: Partial<typeof form>) => {
    setForm({ ...form, ...changes })
    setDone(false)
    setFailure(undefined)
  }
  const tidy = () =>
    setForm({ ...form, colour: tidied.colour, policy: tidied.policy })

  async function save() {
    setPending(true)
    setFailure(undefined)
    try {
      await saveCareersSettings({
        data: {
          careersIntro: tidied.intro,
          brandColor: tidied.colour,
          privacyPolicyUrl: tidied.policy,
        },
      })
      await queryClient.invalidateQueries(careersSettingsQuery)
      setForm(tidied)
      setDone(true)
    } catch (error) {
      setFailure(errorMessage(error))
    }
    setPending(false)
  }

  const tone: FieldNote = !hex
    ? { text: 'Enter a colour code, such as #2C715F.', loud: true }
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
          {/* Or Back fills in what this field had before, also for another company,
              and that looks typed. Safari only listens to a form. */}
          <form autoComplete="off" className="contents">
            <label className="flex flex-col gap-1.5">
              <span className="text-[15px] font-semibold">Intro text</span>
              <Textarea
                ref={introRef}
                id="intro"
                rows={5}
                className="field-sizing-fixed leading-normal"
                value={form.intro}
                onChange={(event) => set({ intro: event.target.value })}
              />
            </label>
          </form>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="hex" className="text-[15px] font-semibold">
              Brand colour
            </label>
            <div className="flex items-center gap-2.5">
              <input
                ref={pickerRef}
                type="color"
                aria-label="Pick a brand colour"
                value={brand.toLowerCase()}
                onChange={(event) => set({ colour: event.target.value })}
                className="h-12 w-16 flex-none cursor-pointer rounded-[14px] border border-input bg-background p-1"
              />
              <Input
                ref={codeRef}
                id="hex"
                autoCapitalize="none"
                spellCheck={false}
                className="w-[130px]"
                value={form.colour}
                aria-invalid={hex ? undefined : true}
                onChange={(event) => set({ colour: event.target.value })}
                onBlur={tidy}
              />
            </div>
            <span role="status" className={noteClass(tone.loud)}>
              {tone.text}
            </span>
          </div>
          <label className="flex flex-col gap-1.5">
            <span className="text-[15px] font-semibold">Privacy policy</span>
            <Input
              ref={policyRef}
              inputMode="url"
              autoCapitalize="none"
              value={form.policy}
              aria-invalid={policyOk ? undefined : true}
              onChange={(event) => set({ policy: event.target.value })}
              onBlur={tidy}
            />
            <span className={noteClass(!policyOk)}>
              {policyOk
                ? 'Linked where candidates agree to the use of their details.'
                : 'Enter a web address, such as example.com/privacy.'}
            </span>
          </label>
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
                {form.intro}
              </p>
              <div className="flex items-center justify-between gap-3 border-t border-[#dddddd] pt-3.5 text-[#222222]">
                <span className="flex flex-col gap-px">
                  <span className="font-semibold">
                    {first?.title ?? 'Your first job'}
                  </span>
                  <span className="text-sm text-[#5a5a5a]">
                    {first ? jobMeta(first) : 'Where and how people work'}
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
          setForm(saved)
          setDone(false)
          setFailure(undefined)
        }}
        note={
          failure
            ? { text: failure, loud: true }
            : done
              ? { text: 'Saved. Your careers page is up to date.' }
              : dirty
                ? { text: 'You have unsaved changes.' }
                : undefined
        }
      />
    </Section>
  )
}

type PreviewJob = {
  title: string
  department: string
  location: string | null
  workplaceType: keyof typeof workplaceTypes
  employmentType: keyof typeof employmentTypes
}

/** "Design, Lisbon, on-site, internship". Remote places say so already. */
function jobMeta(job: PreviewJob) {
  const remote = job.location?.startsWith('Remote')
  return [
    job.department,
    job.location,
    !remote && workplaceTypes[job.workplaceType].toLowerCase(),
    employmentTypes[job.employmentType].toLowerCase(),
  ]
    .filter(Boolean)
    .join(', ')
}

const THEMES = {
  light: { bg: '#FFFFFF', fg: '#222222', dim: '#5A5A5A', line: '#D5D9DE' },
  dark: { bg: '#1E2329', fg: '#F2F4F6', dim: '#B4BDC7', line: '#46505B' },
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
  const [open, setOpen] = useState(data.embedOpen)
  const [first, setFirst] = useState({ department: '', location: '' })
  const [shown, setShown] = useState(first)
  const { departments, locations } = data
  const hydrated = useHydrated()
  /** The menus by their label. */
  const menus = useRef<Record<string, HTMLSelectElement | null>>({})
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
  }, [])

  const code = embedSnippet(data.embedScript, {
    org: data.slug,
    theme: theme === 'dark' ? theme : undefined,
    department: first.department,
    location: first.location,
  })
  const jobs = data.jobs.filter(
    (job) =>
      (!shown.department || job.department === shown.department) &&
      (!shown.location || job.location === shown.location),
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
      <div className="flex flex-col gap-2.5 rounded-[14px] bg-tint px-[18px] py-4">
        <code className="font-mono text-[15px] leading-[1.6] [overflow-wrap:anywhere]">
          {code}
        </code>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
          <CopyButton copy={copies.button('code', code, 'Copy code')} primary />
          <span className="text-[15px] leading-[1.45] text-muted-foreground">
            {copies.failed
              ? "Your browser didn't allow copying. Select the text and copy it yourself."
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
          <div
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
          </div>
          <div
            tabIndex={0}
            role="region"
            aria-label="Jobs in the preview"
            className="h-[330px] overflow-y-auto"
          >
            {jobs.map((job, index) => (
              <div
                key={index}
                className="flex flex-col gap-0.5 border-b px-5 py-[13px]"
                style={{ borderColor: t.line }}
              >
                <span className="text-[17px] font-semibold">{job.title}</span>
                <span
                  className="text-sm wrap-anywhere"
                  style={{ color: t.dim }}
                >
                  {jobMeta(job)}
                </span>
              </div>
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
            </div>
          </div>
        </div>
      )}
    </Section>
  )
}
