import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { ManagedList } from '#/components/managed-list.tsx'
import { Questions, Section } from '#/components/page.tsx'
import { keepOpen } from '#/components/problem-page.tsx'
import { scorecardNameSchema } from '#/lib/application.ts'
import {
  defaultStagesQuery,
  organizationSettingsQuery,
} from '#/lib/functions/organization.ts'
import {
  addScorecard,
  archiveScorecard,
  deleteScorecard,
  renameScorecard,
  reorderScorecards,
  saveTraits,
  scorecardsQuery,
} from '#/lib/functions/scorecards.ts'

export const Route = createFileRoute('/_app/settings/scorecards')({
  loader: ({ context: { queryClient }, cause }) =>
    Promise.all([
      queryClient.ensureQueryData(scorecardsQuery),
      // Only owners and admins may load this, which keeps members out.
      queryClient.fetchQuery(organizationSettingsQuery).catch(keepOpen(cause)),
    ]),
  head: () => ({ meta: [{ title: 'Scorecards · HirePug' }] }),
  component: Scorecards,
})

const questions: [string, string][] = [
  [
    'What happens to jobs when I change a scorecard?',
    'Nothing. Each stage of a job has its own copy, which you change in the job, under Stages. New jobs copy the scorecards of your default stages as they are then.',
  ],
  [
    'What is the difference between archiving and deleting?',
    'An archived scorecard is no longer offered, but your default stages that have it keep it. You can restore it at any time. Deleting removes it for good, so it only works when no default stage has it. Jobs and reviews keep their copies either way.',
  ],
  [
    'Do candidates see the scorecard or the stars?',
    "Not in HirePug. They are in the download of a candidate's data, though, so read that before you pass it on.",
  ],
]

function Scorecards() {
  const { data: scorecards } = useSuspenseQuery(scorecardsQuery)
  return (
    // A wrapper, so the section counts as the first and has no line above.
    <div>
      <Section
        title="Scorecards"
        description="What your team looks at in a stage. Choose one for a stage in the default stages or in a job. Changes are saved as you make them."
      >
        <ManagedList
          // The default stages show the names too.
          queryKey={defaultStagesQuery.queryKey}
          items={scorecards}
          noun="scorecard"
          placeholder="For example, Trial day"
          nameSchema={scorecardNameSchema}
          empty={{
            title: 'No scorecards yet',
            text: 'Reviews then only ask for a verdict and takeaways.',
          }}
          add={(data) => addScorecard({ data })}
          rename={(scorecardId, name) =>
            renameScorecard({ data: { scorecardId, name } })
          }
          saveTraits={(scorecardId, traits, original) =>
            saveTraits({ data: { scorecardId, traits, original } })
          }
          reorder={(ids) => reorderScorecards({ data: { ids } })}
          archive={(scorecardId, archived, index) =>
            archiveScorecard({ data: { scorecardId, archived, index } })
          }
          remove={(scorecardId) => deleteScorecard({ data: { scorecardId } })}
        />
      </Section>
      <Questions questions={questions} />
    </div>
  )
}
