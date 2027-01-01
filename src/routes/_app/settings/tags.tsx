import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { ManagedList } from '#/components/managed-list.tsx'
import { Questions, Section } from '#/components/page.tsx'
import { keepOpen } from '#/components/problem-page.tsx'
import { tagNameSchema } from '#/lib/application.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { organizationSettingsQuery } from '#/lib/functions/organization.ts'
import {
  addTag,
  archiveTag,
  deleteTag,
  renameTag,
  reorderTags,
  tagsQuery,
} from '#/lib/functions/tags.ts'

export const Route = createFileRoute('/_app/settings/tags')({
  loader: ({ context: { queryClient }, cause }) =>
    Promise.all([
      queryClient.ensureQueryData(tagsQuery),
      // Only owners and admins may load this, which keeps members out.
      queryClient.fetchQuery(organizationSettingsQuery).catch(keepOpen(cause)),
    ]),
  head: () => ({ meta: [{ title: 'Tags · HirePug' }] }),
  component: Tags,
})

const questions: [string, string][] = [
  [
    'What happens when I rename a tag?',
    'The new name shows at once on everyone who has the tag.',
  ],
  [
    'What is the difference between archiving and deleting?',
    'An archived tag is no longer offered, but stays on the people who have it, and you can still filter by it. You can restore it at any time. Deleting removes a tag for good, so it only works when nobody has it.',
  ],
]

function Tags() {
  const { data: tags } = useSuspenseQuery(tagsQuery)
  return (
    // A wrapper, so the section counts as the first and has no line above.
    <div>
      <Section
        title="Tags"
        description="Your team gives these to candidates, to find them again. Candidates never see them. Changes are saved as you make them."
      >
        <ManagedList
          // Candidates show the names too.
          queryKey={jobsKey}
          items={tags}
          noun="tag"
          placeholder="For example, Speaks Dutch"
          nameSchema={tagNameSchema}
          empty={{
            title: 'No tags yet',
            text: 'Add one here, or type a new one on a candidate.',
          }}
          add={(data) => addTag({ data })}
          rename={(tagId, name) => renameTag({ data: { tagId, name } })}
          reorder={(ids) => reorderTags({ data: { ids } })}
          archive={(tagId, archived, index) =>
            archiveTag({ data: { tagId, archived, index } })
          }
          remove={(tagId) => deleteTag({ data: { tagId } })}
        />
      </Section>
      <Questions questions={questions} />
    </div>
  )
}
