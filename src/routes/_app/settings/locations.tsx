import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { ManagedList } from '#/components/managed-list.tsx'
import { Questions, Section } from '#/components/page.tsx'
import { keepOpen } from '#/components/problem-page.tsx'
import { locationNameSchema } from '#/lib/application.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { organizationSettingsQuery } from '#/lib/functions/organization.ts'
import {
  addLocation,
  archiveLocation,
  deleteLocation,
  locationsQuery,
  renameLocation,
  reorderLocations,
  saveLocationAddress,
} from '#/lib/functions/locations.ts'

export const Route = createFileRoute('/_app/settings/locations')({
  loader: ({ context: { queryClient }, cause }) =>
    Promise.all([
      queryClient.ensureQueryData(locationsQuery),
      // Only owners and admins may load this, which keeps members out.
      queryClient.fetchQuery(organizationSettingsQuery).catch(keepOpen(cause)),
    ]),
  head: () => ({ meta: [{ title: 'Locations · HirePug' }] }),
  component: Locations,
})

const questions: [string, string][] = [
  [
    'What is the address for?',
    "Search engines and job sites use it to show your jobs to people nearby. It is not shown on your careers page, but it is public: it is in the data of the page of each open, listed job, and in your job feed (without the street). For a remote job only the country is used. Don't enter a private address.",
  ],
  [
    'What happens when I rename a location?',
    'The new name shows on all its jobs, on your careers page too. A widget code that starts with this location, or a link to your careers page filtered by it, still has the old name, so copy it again.',
  ],
  [
    'What is the difference between archiving and deleting?',
    'An archived location is no longer offered when you edit a job, but stays on the jobs that have it. You can restore it at any time. Deleting removes a location for good, so it only works when no job has it.',
  ],
  [
    'Who can add a location?',
    'Everyone on your team, while editing a job. Only owners and admins can change this list and the addresses.',
  ],
]

function Locations() {
  const { data: locations } = useSuspenseQuery(locationsQuery)
  return (
    // A wrapper, so the section counts as the first and has no line above.
    <div>
      <Section
        title="Locations"
        description="Visitors see the locations of open jobs on your careers page, in this order. Changes are saved as you make them."
      >
        <ManagedList
          // Jobs show the names too.
          queryKey={jobsKey}
          items={locations}
          noun="location"
          placeholder="For example, Berlin"
          nameSchema={locationNameSchema}
          empty={{
            title: 'No locations yet',
            text: 'Jobs work without one. You can also add locations while you edit a job.',
          }}
          add={(data) => addLocation({ data })}
          rename={(locationId, name) =>
            renameLocation({ data: { locationId, name } })
          }
          saveAddress={(locationId, address) =>
            saveLocationAddress({ data: { locationId, address } })
          }
          reorder={(ids) => reorderLocations({ data: { ids } })}
          archive={(locationId, archived, index) =>
            archiveLocation({ data: { locationId, archived, index } })
          }
          remove={(locationId) => deleteLocation({ data: { locationId } })}
        />
      </Section>
      <Questions questions={questions} />
    </div>
  )
}
