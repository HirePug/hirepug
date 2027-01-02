import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { ManagedList } from '#/components/managed-list.tsx'
import { Questions, Section } from '#/components/page.tsx'
import { keepOpen } from '#/components/problem-page.tsx'
import { eventTemplateNameSchema } from '#/lib/application.ts'
import {
  addEventTemplate,
  archiveEventTemplate,
  deleteEventTemplate,
  eventTemplatesQuery,
  renameEventTemplate,
  reorderEventTemplates,
  saveEventTemplateDetails,
} from '#/lib/functions/event-templates.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { organizationSettingsQuery } from '#/lib/functions/organization.ts'

export const Route = createFileRoute('/_app/settings/event-templates')({
  loader: ({ context: { queryClient }, cause }) =>
    Promise.all([
      // Not `ensureQueryData`: the default stages change the counts too.
      queryClient.fetchQuery(eventTemplatesQuery),
      // Only owners and admins may load this, which keeps members out.
      queryClient.fetchQuery(organizationSettingsQuery),
    ]).catch(keepOpen(cause)),
  head: () => ({ meta: [{ title: 'Event templates · HirePug' }] }),
  component: EventTemplates,
})

const questions: [string, string][] = [
  [
    'What happens when I change an event template?',
    'Interviews you add from then on start with the new values. Interviews that already exist do not change.',
  ],
  [
    'Who reads the instructions?',
    'The candidate, if invited, and the interviewers. Use the notes of an interview for what only your team should see.',
  ],
]

function EventTemplates() {
  const { data: eventTemplates } = useSuspenseQuery(eventTemplatesQuery)
  return (
    // A wrapper, so the section counts as the first and has no line above.
    <div>
      <Section
        title="Event templates"
        description="What an interview starts with. Choose one for a stage in the default stages or in a job. Changes are saved as you make them."
      >
        <ManagedList
          // The stages of jobs show the names, and interviews start with the rest.
          queryKey={jobsKey}
          items={eventTemplates}
          noun="event template"
          placeholder="For example, Trial day"
          nameSchema={eventTemplateNameSchema}
          empty={{
            title: 'No event templates yet',
            text: 'New interviews then start empty.',
          }}
          add={(data) => addEventTemplate({ data })}
          rename={(eventTemplateId, name) =>
            renameEventTemplate({ data: { eventTemplateId, name } })
          }
          saveDetails={(eventTemplateId, details, original) =>
            saveEventTemplateDetails({
              data: { eventTemplateId, details, original },
            })
          }
          reorder={(ids) => reorderEventTemplates({ data: { ids } })}
          archive={(eventTemplateId, archived, index) =>
            archiveEventTemplate({ data: { eventTemplateId, archived, index } })
          }
          remove={(eventTemplateId) =>
            deleteEventTemplate({ data: { eventTemplateId } })
          }
        />
      </Section>
      <Questions questions={questions} />
    </div>
  )
}
