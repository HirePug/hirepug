import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { ManagedList } from '#/components/managed-list.tsx'
import { Section } from '#/components/page.tsx'
import { reasonNameSchema } from '#/lib/application.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { organizationSettingsQuery } from '#/lib/functions/organization.ts'
import {
  addRejectionReason,
  archiveRejectionReason,
  deleteRejectionReason,
  rejectionReasonsQuery,
  renameRejectionReason,
  reorderRejectionReasons,
} from '#/lib/functions/rejection-reasons.ts'

export const Route = createFileRoute('/_app/settings/rejection-reasons')({
  loader: ({ context: { queryClient } }) =>
    Promise.all([
      queryClient.ensureQueryData(rejectionReasonsQuery),
      // Only owners and admins may load this, which keeps members out.
      queryClient.fetchQuery(organizationSettingsQuery),
    ]),
  head: () => ({ meta: [{ title: 'Rejection reasons · HirePug' }] }),
  component: RejectionReasons,
})

const questions = [
  [
    'What happens when I rename a reason?',
    'The new name shows on every application that has the reason, older ones too, and in exports. The timeline of an application keeps the name used on the day.',
  ],
  [
    'What is the difference between archiving and deleting?',
    'An archived reason is no longer offered when you reject someone, but stays on the applications that have it. You can restore it at any time. Deleting removes a reason for good, so it only works when no application has it.',
  ],
  [
    'Do candidates see the reason?',
    'No. Only your team sees it, unless you write it in an email to the candidate yourself.',
  ],
]

function RejectionReasons() {
  const { data: reasons } = useSuspenseQuery(rejectionReasonsQuery)
  return (
    // A wrapper, so the section counts as the first and has no line above.
    <div>
      <Section
        title="Rejection reasons"
        description="Only your team sees these reasons. Changes are saved as you make them."
      >
        <ManagedList
          // Applications show the names too.
          queryKey={jobsKey}
          items={reasons}
          noun="reason"
          placeholder="For example, No work permit"
          nameSchema={reasonNameSchema}
          empty={{
            title: 'No rejection reasons yet',
            text: 'You can still reject candidates without a reason.',
          }}
          add={(data) => addRejectionReason({ data })}
          rename={(reasonId, name) =>
            renameRejectionReason({ data: { reasonId, name } })
          }
          reorder={(ids) => reorderRejectionReasons({ data: { ids } })}
          archive={(reasonId, archived, index) =>
            archiveRejectionReason({ data: { reasonId, archived, index } })
          }
          remove={(reasonId) => deleteRejectionReason({ data: { reasonId } })}
        />
      </Section>
      <Section title="Questions">
        <div className="border-t border-border">
          {questions.map(([question, answer]) => (
            <details
              key={question}
              name="questions"
              className="border-b border-border"
            >
              <summary className="min-h-11 cursor-pointer py-3 font-semibold marker:text-link">
                {question}
              </summary>
              <p className="max-w-[65ch] pb-4 leading-normal text-muted-foreground">
                {answer}
              </p>
            </details>
          ))}
        </div>
      </Section>
    </div>
  )
}
