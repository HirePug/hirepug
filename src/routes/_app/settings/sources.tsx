import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { ManagedList } from '#/components/managed-list.tsx'
import { Questions, Section } from '#/components/page.tsx'
import { keepOpen } from '#/components/problem-page.tsx'
import { sourceNameSchema } from '#/lib/application.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { organizationSettingsQuery } from '#/lib/functions/organization.ts'
import {
  addSource,
  archiveSource,
  deleteSource,
  sourcesQuery,
  renameSource,
  reorderSources,
} from '#/lib/functions/sources.ts'

export const Route = createFileRoute('/_app/settings/sources')({
  loader: ({ context: { queryClient }, cause }) =>
    Promise.all([
      queryClient.ensureQueryData(sourcesQuery),
      // Only owners and admins may load this, which keeps members out.
      queryClient.fetchQuery(organizationSettingsQuery).catch(keepOpen(cause)),
    ]),
  head: () => ({ meta: [{ title: 'Sources · HirePug' }] }),
  component: Sources,
})

const questions: [string, string][] = [
  [
    'What happens when I rename a source?',
    'The new name shows on every application that has the source, older ones too, and in reports and exports. The timeline of an application keeps the name used on the day.',
  ],
  [
    'What is the difference between archiving and deleting?',
    'An archived source is no longer offered when you add a candidate, but stays on the applications that have it and in reports. You can restore it at any time. Deleting removes a source for good, so it only works when no application has it.',
  ],
  [
    'Why can I not archive or delete the sources set by HirePug?',
    'HirePug sets them when someone applies on your careers page or in the widget on your website, so they always have to be there. You can rename them.',
  ],
]

function Sources() {
  const { data: sources } = useSuspenseQuery(sourcesQuery)
  return (
    // A wrapper, so the section counts as the first and has no line above.
    <div>
      <Section
        title="Sources"
        description="Only your team sees these sources. Changes are saved as you make them."
      >
        <ManagedList
          // Applications show the names too.
          queryKey={jobsKey}
          items={sources}
          noun="source"
          placeholder="For example, University job board"
          nameSchema={sourceNameSchema}
          empty={{
            title: 'No sources yet',
            text: 'You can still add candidates without a source.',
          }}
          system={{
            title: 'Set by HirePug',
            text: 'HirePug sets these when someone applies. Your team cannot choose them.',
          }}
          add={(data) => addSource({ data })}
          rename={(sourceId, name) =>
            renameSource({ data: { sourceId, name } })
          }
          reorder={(ids) => reorderSources({ data: { ids } })}
          archive={(sourceId, archived, index) =>
            archiveSource({ data: { sourceId, archived, index } })
          }
          remove={(sourceId) => deleteSource({ data: { sourceId } })}
        />
      </Section>
      <Questions questions={questions} />
    </div>
  )
}
