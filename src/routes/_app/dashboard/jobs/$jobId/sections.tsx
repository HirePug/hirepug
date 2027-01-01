import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute, useHydrated } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { useAction } from '#/components/actions.tsx'
import { wantsToStay } from '#/components/candidate-stepper.tsx'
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
  const run = useAction(jobsKey)
  // Shows at once, before the server has it.
  const [chosen, setChosen] = useState<boolean>()
  // One after the other, so that the last choice is what stays.
  const saving = useRef<Promise<unknown>>(Promise.resolve())
  const own = chosen ?? data.hasOwn

  async function choose(next: boolean) {
    // Its form would go away with what is typed.
    if (next === own || (!next && wantsToStay())) return
    setChosen(next)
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
    <div>
      <Section
        title="Page sections"
        description="Shown on this job's page, between the description and the application form. Changes are public at once."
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
        {own ? (
          <PageSectionsEditor
            jobId={jobId}
            sections={data.own}
            queryKey={jobsKey}
          />
        ) : (
          <div className="flex flex-col items-start gap-1">
            <p className="text-[17px] leading-normal">
              {data.careers.length > 0
                ? `This job shows the sections that are on for the careers page: ${namesOf(data.careers)}.`
                : 'No section is on for the careers page, so this job shows none.'}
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

const namesOf = (sections: { type: SectionType; isEmpty: boolean }[]) =>
  list.format(
    sections.map(
      ({ type, isEmpty }) =>
        `${pageSections[type].label}${isEmpty ? ' (still empty, so not shown)' : ''}`,
    ),
  )
