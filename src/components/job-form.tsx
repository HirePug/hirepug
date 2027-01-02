import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import {
  Link,
  useBlocker,
  useHydrated,
  useRouter,
} from '@tanstack/react-router'
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { flushSync } from 'react-dom'
import { sayNotSaved } from '#/components/actions.tsx'
import { confirmLeaving } from '#/components/candidate-stepper.tsx'
import { keepInPlace } from '#/components/conversation.tsx'
import {
  Field,
  NativeSelectField,
  SubmitButton,
  useForm,
} from '#/components/form.tsx'
import { ManagedChoiceField } from '#/components/managed-choice-field.tsx'
import type { ManagedListQuery } from '#/components/managed-choice-field.tsx'
import type { ManagedItem } from '#/components/managed-list.tsx'
import { Section } from '#/components/page.tsx'
import { RichTextField } from '#/components/rich-text-editor.tsx'
import { Segmented } from '#/components/segmented.tsx'
import { TimeZoneField } from '#/components/time.tsx'
import { Button } from '#/components/ui/button.tsx'
import { noAddress } from '#/lib/address.ts'
import {
  addDepartmentForJob,
  departmentsQuery,
} from '#/lib/functions/departments.ts'
import { addLocationForJob, locationsQuery } from '#/lib/functions/locations.ts'
import { viewerQuery } from '#/lib/functions/session.ts'
import {
  canCloseAt,
  closingDateInPast,
  closingMoment,
  employmentTypes,
  experienceLevels,
  jobSchema,
  jobVisibilities,
  keysOf,
  noClosingDate,
  salaryPeriods,
  workplaceTypes,
} from '#/lib/jobs.ts'
import type { ClosingFields, JobInput, JobStatus } from '#/lib/jobs.ts'
import { readAmount, salaryNote } from '#/lib/salary.ts'

export const newJob: JobInput = {
  title: '',
  departmentId: null,
  locationId: null,
  workplaceType: 'onsite',
  employmentType: 'full_time',
  experienceLevel: null,
  description: '',
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: 'USD',
  salaryPeriod: 'year',
  visibility: 'public',
  ...noClosingDate,
}

const visibilityHints = {
  public:
    'Listed on your careers page, widget and job feed, and search engines can find it.',
  unlisted: 'Only people with the link can find it. They can still apply.',
}

// The redesign's four first, then other common ones. A fixed list, because
// the server and the browser know different sets of currencies.
const CURRENCIES = [
  'EUR',
  'GBP',
  'USD',
  'INR',
  'AUD',
  'BRL',
  'CAD',
  'CHF',
  'CNY',
  'DKK',
  'HKD',
  'JPY',
  'MXN',
  'NOK',
  'NZD',
  'PLN',
  'SEK',
  'SGD',
  'ZAR',
]

/** Tells the page around the form whether it has unsaved changes. */
export const UnsavedContext = createContext<(unsaved: boolean) => void>(
  () => {},
)

/** The closing date that the server removed if it did "Reopen job", of which the
 * answer was lost. */
export const LostReopeningContext = createContext<Date | null>(null)

const closingOf = ({
  closingDate,
  closingTime,
  closingTimeZone,
}: ClosingFields): ClosingFields => ({
  closingDate,
  closingTime,
  closingTimeZone,
})

const serialize = (form: HTMLFormElement | null) =>
  form ? JSON.stringify([...new FormData(form)]) : ''

/** The fields that React leaves alone when the page becomes ready. */
const uncontrolled = [
  'title',
  'employmentType',
  'experienceLevel',
  'salaryMin',
  'salaryMax',
  'salaryCurrency',
  'salaryPeriod',
  'visibility',
  'closingDate',
  'closingTime',
] as const

type Submit = (
  job: JobInput,
  form: {
    /** Call it once the job is saved, so that leaving asks nothing any more. */
    saved: () => void
    /** The closing date that the form started from. */
    startedFrom: ClosingFields
    /** Whether the form is still there, see `useIsOpen`. */
    isOpen: () => boolean
  },
) => Promise<void>

/**
 * A job's details in sections, with a bar at the bottom to save them.
 * `status` and the names `department` and `location` are missing for a job that
 * is not saved yet.
 */
export function JobForm(props: {
  job: JobInput
  department?: string
  location?: string
  status?: JobStatus
  /** The sample job can never be published. */
  isSample?: boolean
  submitLabel: string
  onSubmit: Submit
}) {
  // Discarding starts the form again from the saved job.
  const [{ version, scrollY }, setStart] = useState<{
    version: number
    scrollY?: number
  }>({ version: 0 })
  return (
    <Form
      key={version}
      {...props}
      discardedAt={scrollY}
      onDiscard={() =>
        setStart({ version: version + 1, scrollY: window.scrollY })
      }
    />
  )
}

function Form({
  job,
  department = '',
  location = '',
  status,
  isSample = false,
  submitLabel,
  onSubmit,
  discardedAt,
  onDiscard,
}: {
  job: JobInput
  department?: string
  location?: string
  status?: JobStatus
  isSample?: boolean
  submitLabel: string
  onSubmit: Submit
  /** Where the page was scrolled to at "Discard" in the form before this one. */
  discardedAt?: number
  onDiscard: () => void
}) {
  const setUnsaved = useContext(UnsavedContext)
  // Leaving discards the changes.
  useEffect(() => () => setUnsaved(false), [setUnsaved])
  const formRef = useRef<HTMLFormElement>(null)
  const buttons = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (discardedAt === undefined) return
    // The editor before this one was empty for a moment, which made the page
    // shorter.
    window.scrollTo(0, discardedAt)
    // The button is gone, and Save is disabled: Tab goes on from here. Only now,
    // or a click beside a button would take the focus.
    buttons.current?.setAttribute('tabindex', '-1')
    buttons.current?.focus({ preventScroll: true })
  }, [discardedAt])
  // What the fields hold when nothing is left to save.
  const saved = useRef('')
  // A ref, so that leaving right after saving sees the new value.
  const dirty = useRef(false)
  // Until the answer, what is being saved can still be lost.
  const saving = useRef(false)
  const [isDirty, setIsDirty] = useState(false)
  const [justSaved, setJustSaved] = useState(false)
  const [tried, setTried] = useState(false)
  const setDirty = (value: boolean) => {
    dirty.current = value
    setIsDirty(value)
    setUnsaved(value)
  }
  const checkNow = () => {
    // Discarded while a department or location was being added.
    if (!formRef.current) return
    setDirty(serialize(formRef.current) !== saved.current)
    if (dirty.current) {
      setJustSaved(false)
    } else {
      // Back to what was saved, so nothing is left to fix. Why a new name was
      // refused goes away with the next choice in that field.
      setTried(false)
      setErrors(({ departmentId, locationId }) => ({
        departmentId,
        locationId,
      }))
    }
  }
  // After React has put the change into the fields.
  const check = () => setTimeout(checkNow)
  const changed = () => {
    setJustSaved(false)
    setTried(false)
    check()
  }
  /** Scrolls a choice to above the save bar, when that covers its explanation. */
  const showExplanation = (choice: HTMLInputElement) => {
    const row = choice.parentElement?.getBoundingClientRect()
    const text = choice.nextElementSibling?.getBoundingClientRect()
    const bar = buttons.current?.parentElement?.getBoundingClientRect()
    if (row && text && bar && text.bottom > bar.top)
      window.scrollBy(0, Math.ceil(row.bottom - bar.top))
  }
  // Every FormData of this form passes here.
  const dateRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const element = formRef.current
    const tidy = ({ formData }: FormDataEvent) => {
      // Browsers report a half-typed or impossible date as empty, which would
      // remove the closing date.
      if (dateRef.current?.validity.badInput) {
        formData.set('closingDate', 'incomplete')
      }
      for (const name of ['salaryMin', 'salaryMax']) {
        const text = String(formData.get(name))
        formData.set(name, String(readAmount(text) ?? text))
      }
    }
    element?.addEventListener('formdata', tidy)
    return () => element?.removeEventListener('formdata', tidy)
  }, [])
  // Like `saved`: what the form started from, not what a colleague saved since.
  const savedClosing = useRef(closingOf(job))
  // A default that changes also changes a field nobody touched. Removing the
  // date resets the stored time, which would then look like an unsaved change.
  const [initial] = useState(job)
  // Once more after hydration, which fills in the viewer's time zone.
  const hydrated = useHydrated()
  useEffect(() => {
    if (!formRef.current) return
    const fields = new FormData(formRef.current)
    // These keep what someone typed before the page was ready, so what they
    // hold now can be an unsaved change.
    const early = Object.fromEntries(fields)
    setFrom(String(early.salaryMin))
    setTo(String(early.salaryMax))
    setCurrency(String(early.salaryCurrency))
    setPeriod(early.salaryPeriod as keyof typeof salaryPeriods)
    const choose = () =>
      setVisibility(early.visibility as keyof typeof jobVisibilities)
    const first = formRef.current.querySelector<HTMLElement>(
      '[name="visibility"]',
    )
    // The note under Location follows now. The choices stay in place, but not for
    // someone who is at the fields above by then, and sees none of them.
    if (
      first &&
      buttons.current &&
      early.visibility !== visibility &&
      first.getBoundingClientRect().top <
        buttons.current.getBoundingClientRect().top
    ) {
      // React cannot change the page at once inside an effect.
      queueMicrotask(() => keepInPlace(first, choose))
    } else choose()
    for (const name of uncontrolled) {
      fields.set(name, String(initial[name] ?? ''))
    }
    // Without a saved zone it starts with the viewer's own.
    if (initial.closingTimeZone) {
      fields.set('closingTimeZone', initial.closingTimeZone)
    }
    saved.current = JSON.stringify([...fields])
    setDirty(serialize(formRef.current) !== saved.current)
  }, [hydrated])

  // Someone removed the closing date, also by reopening the job. Without a change
  // to it here, the form follows. What someone typed stays, and Save then says that
  // the job has changed.
  const shown = useRef(job)
  useEffect(() => {
    const { closingDate } = shown.current
    shown.current = job
    if (!closingDate || job.closingDate) return
    if (!formRef.current || !dateRef.current) return
    const now = new FormData(formRef.current)
    const isChanged = keysOf(noClosingDate).some(
      (name) => now.get(name) !== savedClosing.current[name],
    )
    if (now.get('closingDate') && isChanged) return
    dateRef.current.value = ''
    savedClosing.current = noClosingDate
    const fields = new Map<string, string>(JSON.parse(saved.current))
    fields.set('closingDate', '')
    saved.current = JSON.stringify([...fields])
    check()
  }, [job])

  const router = useRouter()
  // Someone who said so is not asked again while the next page loads.
  const leaves = useRef(false)
  useBlocker({
    shouldBlockFn: () => {
      const { latestLocation, state } = router
      if (latestLocation.pathname === state.resolvedLocation?.pathname)
        leaves.current = false
      if (!dirty.current && !saving.current) return false
      leaves.current ||= confirmLeaving()
      return !leaves.current
    },
    enableBeforeUnload: () => dirty.current || saving.current,
  })
  const queryClient = useQueryClient()
  const departmentRef = useRef<HTMLInputElement>(null)
  const locationRef = useRef<HTMLInputElement>(null)
  const [addingDepartment, setAddingDepartment] = useState(false)
  const [addingLocation, setAddingLocation] = useState(false)
  /** Whether someone removed this choice. Its field then says so. */
  const isGone = async (
    id: string | null,
    before: string | null,
    query: ManagedListQuery,
  ) => {
    if (!id || id === before) return false
    const items = await queryClient
      .fetchQuery({ ...query, networkMode: 'always' })
      .catch(() => undefined)
    return items?.some((row) => row.id === id && !row.archived) === false
  }
  const { form, errors, setErrors, formError, pending } = useForm(
    jobSchema.refine(
      (data) =>
        canCloseAt(closingMoment(data), closingMoment(savedClosing.current)) ||
        // Someone removed it. That is what the answer to Save says.
        (savedClosing.current.closingDate && !job.closingDate),
      { path: ['closingTime'], error: closingDateInPast },
    ),
    async (data, _, isOpen) => {
      const before = saved.current
      saved.current = serialize(formRef.current)
      setDirty(false)
      saving.current = true
      try {
        await onSubmit(data, {
          saved: () => {
            saving.current = false
            savedClosing.current = closingOf(data)
          },
          startedFrom: savedClosing.current,
          isOpen,
        })
        setJustSaved(true)
      } catch (error) {
        saving.current = false
        // They left. The page around it must not ask or wait for this form.
        if (!formRef.current) throw error
        saved.current = before
        setDirty(true)
        const [noDepartment, noLocation] = await Promise.all([
          isGone(data.departmentId, job.departmentId, departmentsQuery),
          isGone(data.locationId, job.locationId, locationsQuery),
        ])
        if ((!noDepartment && !noLocation) || !isOpen()) throw error
        const { current } = noDepartment ? departmentRef : locationRef
        current?.focus()
      }
    },
    (message, { title }) => sayNotSaved(`${title} was not saved.`, message),
  )

  const [workplace, setWorkplace] = useState(job.workplaceType)
  // What the texts below say about these fields, which hold their own values.
  const [from, setFrom] = useState(String(job.salaryMin ?? ''))
  const [to, setTo] = useState(String(job.salaryMax ?? ''))
  const [currency, setCurrency] = useState(job.salaryCurrency)
  const [period, setPeriod] = useState(job.salaryPeriod)
  const [visibility, setVisibility] = useState(job.visibility)

  const { data: viewer } = useSuspenseQuery(viewerQuery)
  /** What job boards miss in the chosen location. */
  const locationNote = (place?: ManagedItem) => {
    if (visibility !== 'public' || isSample) return
    if (!place) {
      return 'Job boards need a location. A full address improves visibility.'
    }
    const { region, postalCode, countryCode } = place.address ?? noAddress
    const remote = workplace === 'remote'
    if (countryCode && (remote || (region && postalCode))) return
    const settings = (
      <Link
        to="/settings/locations"
        className="font-semibold whitespace-nowrap text-link underline underline-offset-2 hover:text-primary"
      >
        Settings &gt; Locations
      </Link>
    )
    const canManage = viewer?.organization?.canManage
    return remote ? (
      <>
        A country improves visibility.{' '}
        {canManage ? (
          <>Add it to this location in {settings}.</>
        ) : (
          'Ask an owner or admin to add it.'
        )}
      </>
    ) : (
      <>
        A full address improves visibility.{' '}
        {canManage ? (
          <>
            Add the region, postal code and country of this location in{' '}
            {settings}.
          </>
        ) : (
          'Ask an owner or admin to add it.'
        )}
      </>
    )
  }

  const live = salaryNote(from, to, currency, salaryPeriods[period])
  const salaryError =
    errors.salaryMin ?? errors.salaryMax ?? errors.salaryCurrency
  const closingError =
    errors.closingDate ?? errors.closingTime ?? errors.closingTimeZone
  const pay =
    tried && salaryError && !live.problem
      ? { text: salaryError, problem: true }
      : live
  const open = status === 'open'
  const note =
    tried && errors.title
      ? 'Add a job title before you save.'
      : tried && (salaryError || live.problem)
        ? 'Fix the salary before you save.'
        : tried && closingError
          ? 'Fix the closing date before you save.'
          : formError
            ? formError
            : justSaved
              ? open
                ? visibility === 'unlisted'
                  ? 'Saved. Only people with the link can find this job.'
                  : 'Saved. Your careers page is up to date.'
                : 'Saved.'
              : isDirty
                ? open
                  ? "You have unsaved changes. This job is open, so they'll go live when you save."
                  : 'You have unsaved changes.'
                : open
                  ? 'This job is open, so changes go live as soon as you save.'
                  : (status === 'draft' || !status) && !isSample
                    ? 'Nobody sees this job until you publish it.'
                    : 'This job is not open, so only its hiring team, owners and admins see it.'
  const problem = Boolean(formError) || (tried && note.startsWith('Fix'))

  return (
    <form
      {...form}
      ref={formRef}
      data-message-room
      // The fields do not tell, such as the description.
      data-unsaved={isDirty || pending || addingDepartment || addingLocation}
      onSubmit={(event) => {
        setTried(true)
        return form.onSubmit(event)
      }}
      onChange={changed}
      className="flex flex-col"
    >
      <Section
        title="The basics"
        description="The first things people see about this job."
      >
        <Field
          label="Job title"
          name="title"
          defaultValue={job.title}
          error={errors.title}
        />
        <div className="flex flex-wrap gap-5">
          <div className="min-w-0 flex-[1_1_240px]">
            <ManagedChoiceField
              ref={departmentRef}
              label="Department"
              name="departmentId"
              noun="department"
              query={departmentsQuery}
              addItem={addDepartmentForJob}
              saved={
                job.departmentId
                  ? { id: job.departmentId, name: department }
                  : undefined
              }
              error={errors.departmentId}
              onError={(message) =>
                setErrors((all) => ({ ...all, departmentId: message }))
              }
              onChange={changed}
              onAdding={setAddingDepartment}
            />
          </div>
          <div className="flex min-w-0 flex-[1_1_240px] flex-col gap-1.5">
            <span className="text-[15px] leading-tight font-semibold">
              Workplace
            </span>
            <input type="hidden" name="workplaceType" value={workplace} />
            <Segmented
              label="Workplace"
              size="sm"
              options={keysOf(workplaceTypes).map((value) => ({
                value,
                label: workplaceTypes[value],
              }))}
              value={workplace}
              onChange={(value) => {
                setWorkplace(value)
                changed()
              }}
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-5">
          <div className="min-w-0 flex-[1_1_240px]">
            <NativeSelectField
              label="Employment"
              name="employmentType"
              defaultValue={job.employmentType}
            >
              {keysOf(employmentTypes).map((value) => (
                <option key={value} value={value}>
                  {employmentTypes[value]}
                </option>
              ))}
            </NativeSelectField>
          </div>
          <div className="min-w-0 flex-[1_1_240px]">
            <NativeSelectField
              label="Experience level"
              name="experienceLevel"
              defaultValue={job.experienceLevel ?? ''}
            >
              <option value="">Not specified</option>
              {keysOf(experienceLevels).map((value) => (
                <option key={value} value={value}>
                  {experienceLevels[value]}
                </option>
              ))}
            </NativeSelectField>
          </div>
        </div>
        {/* Last, so that its note moves no other field here when it changes. */}
        <div>
          <ManagedChoiceField
            ref={locationRef}
            label="Location"
            name="locationId"
            noun="location"
            query={locationsQuery}
            addItem={addLocationForJob}
            saved={
              job.locationId
                ? { id: job.locationId, name: location }
                : undefined
            }
            error={errors.locationId}
            note={locationNote}
            onError={(message) =>
              setErrors((all) => ({ ...all, locationId: message }))
            }
            onChange={changed}
            onAdding={setAddingLocation}
          />
        </div>
      </Section>
      <Section
        title="Description"
        description="Say what the job is, who you're looking for and what you offer."
      >
        <RichTextField
          label="Description"
          name="description"
          defaultValue={job.description}
          onChange={changed}
        />
        {tried && errors.description && (
          <p className="text-[15px] font-semibold text-destructive">
            {errors.description}
          </p>
        )}
      </Section>
      <Section
        title="Salary"
        description="Optional. Leave it empty if you'd rather not show it."
      >
        <div className="flex flex-wrap gap-5">
          <div className="min-w-0 flex-[1_1_120px]">
            <Field
              label="From"
              name="salaryMin"
              inputMode="decimal"
              placeholder="28,000"
              defaultValue={initial.salaryMin?.toLocaleString('en')}
              aria-invalid={(tried && Boolean(errors.salaryMin)) || undefined}
              onChange={(event) => setFrom(event.target.value)}
            />
          </div>
          <div className="min-w-0 flex-[1_1_120px]">
            <Field
              label="To"
              name="salaryMax"
              inputMode="decimal"
              placeholder="32,000"
              defaultValue={initial.salaryMax?.toLocaleString('en')}
              aria-invalid={(tried && Boolean(errors.salaryMax)) || undefined}
              onChange={(event) => setTo(event.target.value)}
            />
          </div>
          <div className="min-w-0 flex-[1_1_110px]">
            <NativeSelectField
              label="Currency"
              name="salaryCurrency"
              defaultValue={initial.salaryCurrency}
              onChange={(event) => setCurrency(event.target.value)}
            >
              {[
                ...(CURRENCIES.includes(initial.salaryCurrency)
                  ? []
                  : [initial.salaryCurrency]),
                ...CURRENCIES,
              ].map((code) => (
                <option key={code}>{code}</option>
              ))}
            </NativeSelectField>
          </div>
          <div className="min-w-0 flex-[1_1_130px]">
            <NativeSelectField
              label="Period"
              name="salaryPeriod"
              defaultValue={initial.salaryPeriod}
              onChange={(event) =>
                setPeriod(event.target.value as keyof typeof salaryPeriods)
              }
            >
              {keysOf(salaryPeriods).map((value) => (
                <option key={value} value={value}>
                  {salaryPeriods[value]}
                </option>
              ))}
            </NativeSelectField>
          </div>
        </div>
        <p
          role="status"
          className={`text-[15px] leading-[1.45] ${pay.problem ? 'font-semibold text-destructive' : 'text-muted-foreground'}`}
        >
          {pay.text}
        </p>
      </Section>
      <Section
        title="Visibility"
        description="Who can find this job once it's open."
      >
        <fieldset className="border-t-[1.5px] border-foreground">
          <legend className="sr-only">Visibility</legend>
          {keysOf(jobVisibilities).map((value) => (
            <label
              key={value}
              className="flex cursor-pointer items-start gap-3.5 border-b py-4"
            >
              <input
                type="radio"
                name="visibility"
                value={value}
                defaultChecked={initial.visibility === value}
                onChange={({ currentTarget }) => {
                  // First the save bar, which can grow with the choice and cover
                  // its explanation. A click must not move the page for that.
                  flushSync(() => {
                    setTried(false)
                    checkNow()
                  })
                  if (currentTarget.matches(':focus-visible'))
                    showExplanation(currentTarget)
                  // The note under Location, above this, comes and goes with it.
                  keepInPlace(currentTarget, () => setVisibility(value))
                }}
                // Not when the person only comes back from another window.
                onFocus={({ currentTarget }) => {
                  if (currentTarget.closest('[data-tabbing]'))
                    showExplanation(currentTarget)
                }}
                // Until the scripts can do this, room for the explanation and the
                // largest save bar.
                className={`mt-px size-[22px] flex-none accent-primary ${hydrated ? '' : 'focus-visible:scroll-mb-64'}`}
              />
              <span className="flex flex-col gap-0.5">
                <span className="text-[17px] font-semibold">
                  {jobVisibilities[value]}
                </span>
                <span className="text-[15px] leading-[1.45] text-muted-foreground">
                  {visibilityHints[value]}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      </Section>
      <Section
        title="Closing date"
        description="Optional. The job closes by itself at this time. The people already in the running stay where they are."
      >
        <div className="flex flex-wrap gap-5">
          <div className="min-w-0 flex-[1_1_160px]">
            <Field
              label="Date"
              name="closingDate"
              type="date"
              ref={dateRef}
              // Typing part of a date is no change event.
              onKeyUp={check}
              defaultValue={initial.closingDate}
              error={errors.closingDate}
            />
          </div>
          {/* Narrower, a phone cuts off "09:00 PM". */}
          <div className="min-w-0 flex-[1_1_160px]">
            <Field
              label="Time"
              name="closingTime"
              type="time"
              defaultValue={initial.closingTime}
              error={errors.closingTime}
            />
          </div>
          <div className="min-w-0 flex-[1_1_240px]">
            <TimeZoneField
              name="closingTimeZone"
              timeZone={initial.closingTimeZone}
              error={errors.closingTimeZone}
            />
          </div>
        </div>
      </Section>
      <div
        data-save-bar
        // The shadow covers the focus ring of what runs on under the bar.
        className="sticky bottom-0 z-[1] -mb-7 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-input bg-background pt-4 pb-5 shadow-[-6px_0_var(--background),6px_0_var(--background)]"
      >
        <p
          role="status"
          className={`flex-[1_1_260px] text-[15px] leading-[1.45] ${problem ? 'font-semibold text-destructive' : 'text-muted-foreground'}`}
        >
          {note}
        </p>
        <div
          ref={buttons}
          className="flex flex-wrap gap-3 rounded-full"
          onBlur={({ target, currentTarget }) => {
            // Not when the person only goes to another window.
            if (target === currentTarget && document.activeElement !== target)
              target.removeAttribute('tabindex')
          }}
        >
          {isDirty && (
            <Button
              type="button"
              variant="outline"
              // What is typed during a save. The saved job is not there yet.
              disabled={pending}
              onClick={() => {
                setDirty(false)
                onDiscard()
              }}
            >
              Discard
            </Button>
          )}
          <SubmitButton
            pending={pending}
            // Also waits for the page to load: nothing counts as changed before.
            disabled={pending || addingDepartment || addingLocation || !isDirty}
            className="px-6"
          >
            {submitLabel}
          </SubmitButton>
        </div>
      </div>
    </form>
  )
}
