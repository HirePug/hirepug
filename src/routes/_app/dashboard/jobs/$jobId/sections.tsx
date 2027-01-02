import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute, useHydrated } from '@tanstack/react-router'
import { useContext, useEffect, useRef, useState } from 'react'
import { useAction } from '#/components/actions.tsx'
import { wantsToStay } from '#/components/candidate-stepper.tsx'
import { UnsavedContext } from '#/components/job-form.tsx'
import { PageSectionsEditor } from '#/components/page-sections-editor.tsx'
import { Section } from '#/components/page.tsx'
import { keepOpen } from '#/components/problem-page.tsx'
import { Segmented } from '#/components/segmented.tsx'
import { jobsKey } from '#/lib/functions/jobs.ts'
import {
  chooseSections,
  jobSectionsQuery,
} from '#/lib/functions/page-sections.ts'
import { viewerQuery } from '#/lib/functions/session.ts'
import { pageSections } from '#/lib/page-sections.ts'
import type { SectionType } from '#/lib/page-sections.ts'

export const Route = createFileRoute('/_app/dashboard/jobs/$jobId/sections')({
  // The careers page's sections can have changed in Settings just before.
  loader: {
    staleReloadMode: 'blocking',
    handler: async ({ context, params, cause }) => {
      await context.queryClient
        .fetchQuery(jobSectionsQuery(params.jobId))
        .catch(keepOpen(cause))
    },
  },
  component: JobSections,
})

const choices = [
  { value: 'same', label: 'Same as the careers page' },
  { value: 'own', label: 'Its own' },
] as const

function JobSections() {
  const { jobId } = Route.useParams()
  // The page stays mounted when going from job to job.
  return <Sections key={jobId} jobId={jobId} />
}

function Sections({ jobId }: { jobId: string }) {
  const { data } = useSuspenseQuery(jobSectionsQuery(jobId))
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  const hydrated = useHydrated()
  const queryClient = useQueryClient()
  const run = useAction(jobsKey)
  const setUnsaved = useContext(UnsavedContext)
  // Shows at once, before the server has it.
  const [chosen, setChosen] = useState<{ own: boolean; keepsList: boolean }>()
  // One after the other, so that the last choice is what stays.
  const saving = useRef<Promise<unknown>>(Promise.resolve())
  const own = chosen?.own ?? data.hasOwn
  const [isEditing, setIsEditing] = useState(false)
  // Not before the choice is saved: if that fails, the list would go away with
  // what is typed. With an open form it stays when someone else switches the job.
  const hasList = chosen ? chosen.keepsList : data.hasOwn || isEditing
  const isKept = hasList && !own
  const root = useRef<HTMLDivElement>(null)
  const wasKept = useRef(false)
  useEffect(() => {
    if (isKept) wasKept.current = true
    if (hasList || !wasKept.current) return
    wasKept.current = false
    // Someone can be somewhere else by now.
    if (document.activeElement === document.body)
      root.current?.querySelector<HTMLElement>('[aria-pressed=true]')?.focus()
  }, [isKept, hasList])

  async function choose(next: boolean) {
    // Its form would go away with what is typed.
    if (next === own || (!next && wantsToStay())) return
    setChosen({ own: next, keepsList: next && hasList })
    const save = saving.current.then(() =>
      run(
        () => chooseSections({ data: { jobId, own: next } }),
        next
          ? 'This job now has its own sections'
          : 'This job now has the same sections as the careers page',
      ),
    )
    saving.current = save
    await save
    if (saving.current === save) setChosen(undefined)
  }

  return (
    <div ref={root}>
      <Section
        title="Page sections"
        description={`Shown on this job's page, between the description and the application form.${isKept ? '' : ' Changes are public at once.'}`}
      >
        <Segmented
          label="Which sections this job shows"
          size="sm"
          // On a very narrow phone, one below the other.
          className="max-w-full flex-wrap self-start *:flex-auto"
          disabled={!hydrated}
          options={choices}
          value={own ? 'own' : 'same'}
          onChange={(value) => void choose(value === 'own')}
        />
        {/* Always there, so that screen readers read what comes in it. */}
        <div role="status" className="empty:-mb-5">
          {isKept && (
            <p className="rounded-2xl bg-cream px-4 py-3 leading-normal">
              This job now shows the same sections as the careers page. What you
              save here is kept as the job's own sections, and is not public
              unless the job is switched back to “Its own”.
            </p>
          )}
        </div>
        {hasList ? (
          <PageSectionsEditor
            jobId={jobId}
            sections={data.own}
            queryKey={jobsKey}
            isPublic={() =>
              queryClient.getQueryData(jobSectionsQuery(jobId).queryKey)
                ?.hasOwn !== false
            }
            onUnsaved={setUnsaved}
            onEditing={setIsEditing}
          />
        ) : (
          <div className="flex flex-col items-start gap-1">
            <p className="text-[17px] leading-normal">
              {data.careers.length === 0
                ? 'No section is on for the careers page, so this job shows none.'
                : data.careers.every(({ isEmpty }) => isEmpty)
                  ? `This job shows no sections yet. Still empty on the careers page: ${namesOf(data.careers)}.`
                  : `This job shows the sections that are on for the careers page: ${namesOf(data.careers, ' (still empty, so not shown)')}.`}
            </p>
            {viewer?.organization?.canManage && (
              <Link
                to="/settings/careers"
                hash="page-sections"
                className="flex min-h-11 items-center font-semibold text-link underline underline-offset-2 hover:text-primary"
              >
                Change them in Settings, Careers page
              </Link>
            )}
          </div>
        )}
      </Section>
    </div>
  )
}

const list = new Intl.ListFormat('en')

const namesOf = (
  sections: { type: SectionType; isEmpty: boolean }[],
  ifEmpty = '',
) =>
  list.format(
    sections.map(
      ({ type, isEmpty }) =>
        `${pageSections[type].label}${isEmpty ? ifEmpty : ''}`,
    ),
  )
