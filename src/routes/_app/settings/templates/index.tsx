import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute, useLocation } from '@tanstack/react-router'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { errorMessage } from '#/components/form.tsx'
import { PlusIcon } from '#/components/icons.tsx'
import {
  rowOf,
  useListFocus,
  useUndoFocus,
} from '#/components/sortable-row.tsx'
import { Button } from '#/components/ui/button.tsx'
import { automaticKinds, templateKinds } from '#/lib/email-templates.ts'
import {
  deleteTemplate,
  listTemplates,
  saveTemplate,
  templatesQuery,
} from '#/lib/functions/emails.ts'
import type { Template } from '#/lib/functions/emails.ts'
import { organizationSettingsQuery } from '#/lib/functions/organization.ts'

declare module '@tanstack/history' {
  interface HistoryState {
    /** What the template editor did, shown on the list it goes back to. */
    templateMessage?: string
  }
}

export const Route = createFileRoute('/_app/settings/templates/')({
  loader: ({ context: { queryClient } }) =>
    Promise.all([
      queryClient.ensureQueryData(templatesQuery),
      // Only owners and admins may load this, which keeps members out.
      queryClient.fetchQuery(organizationSettingsQuery),
    ]),
  head: () => ({ meta: [{ title: 'Email templates · HirePug' }] }),
  component: Templates,
})

const kindOrder = Object.keys(templateKinds)

type Note = {
  text: string
  /** What Undo brings back. */
  deleted?: Template
  /** The text says why Undo failed. */
  undoFailed?: boolean
  /** The ids of the templates before the first Undo, once one failed. */
  before?: string[]
}

function Templates() {
  const {
    data: { templates },
  } = useSuspenseQuery(templatesQuery)
  const queryClient = useQueryClient()
  const saved = useLocation({ select: (location) => location.state })
  const [note, setNote] = useState<Note | undefined>(
    saved.templateMessage ? { text: saved.templateMessage } : undefined,
  )

  const undoButton = useUndoFocus(note)
  const { root, focusOn } = useListFocus(false, '[data-add]')

  const sorted = [...templates].sort(
    (a, b) => kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind),
  )
  const reload = () => queryClient.invalidateQueries(templatesQuery)

  async function remove(template: Template) {
    try {
      await deleteTemplate({ data: { templateId: template.id } })
      setNote({ text: `${template.name} deleted.`, deleted: template })
    } catch (error) {
      setNote({ text: errorMessage(error) })
    }
    await reload()
  }

  async function undo() {
    const deleted = note?.deleted
    if (!deleted) return
    const { name, subject, body } = deleted
    const before = note.before ?? templates.map(({ id }) => id)
    const isRestored = (template: Template) =>
      !before.includes(template.id) &&
      template.name === name &&
      template.subject === subject &&
      template.body === body
    // The button goes away, so a second click does nothing.
    setNote(undefined)
    try {
      // An answer can be lost after the template was saved. Not the query, which
      // waits for a connection.
      const isBack =
        note.before && (await listTemplates()).templates.some(isRestored)
      if (!isBack) {
        await saveTemplate({ data: { template: { name, subject, body } } })
      }
    } catch (error) {
      const text = errorMessage(error)
      // Not in place of a template that was deleted meanwhile.
      setNote((now) =>
        now?.deleted ? now : { text, deleted, undoFailed: true, before },
      )
      return reload()
    }
    await reload()
    // Unless the person went on to something else.
    if (document.activeElement !== document.body) return
    const restored = queryClient
      .getQueryData(templatesQuery.queryKey)
      ?.templates.find(isRestored)
    void focusOn(`${rowOf(restored?.id ?? '')} [data-edit]`)
  }

  const rows = (automatic: boolean) =>
    sorted
      .filter(
        (template) => automaticKinds.includes(template.kind) === automatic,
      )
      .map((template) => (
        <Row key={template.id} template={template} onDelete={remove} />
      ))

  return (
    <div ref={root} className="flex flex-col gap-10">
      <Group
        title="Sent automatically"
        description="HirePug sends these for you, so candidates always hear back."
      >
        {rows(true)}
      </Group>
      <Group
        title="Sent when you choose"
        description="Pick one of these when you write to a candidate."
        footer={
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3 pt-4">
            <Button asChild data-add variant="secondary" size="sm">
              <Link
                to="/settings/templates/$templateId"
                params={{ templateId: 'new' }}
              >
                <PlusIcon />
                Add template
              </Link>
            </Button>
            <div role="status">
              {note && (
                <div
                  className={`flex min-h-12 items-center gap-2 rounded-3xl bg-tint pl-[18px] ${note.deleted ? 'pr-1' : 'pr-[18px]'}`}
                >
                  <span className="min-w-0 py-1.5 font-semibold wrap-anywhere">
                    {note.text}
                  </span>
                  {note.deleted && (
                    <Button
                      ref={undoButton}
                      variant="ghost"
                      size="sm"
                      className="px-3.5 text-link"
                      onClick={undo}
                    >
                      Undo
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>
        }
      >
        {rows(false)}
      </Group>
    </div>
  )
}

/** Like `Section`, without the dark line above: the list has its own. */
function Group({
  title,
  description,
  footer,
  children,
}: {
  title: string
  description: string
  footer?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="flex flex-wrap gap-x-10 gap-y-4 pt-2">
      <div className="flex flex-[1_0_200px] flex-col gap-1.5">
        <h2 className="text-xl leading-tight font-bold tracking-[-0.01em]">
          {title}
        </h2>
        <p className="max-w-[30ch] text-[15px] leading-[1.45] text-pretty text-muted-foreground">
          {description}
        </p>
      </div>
      <div className="min-w-0 flex-[4_1_var(--section-content,560px)]">
        <ul className="border-t-[1.5px] border-foreground">{children}</ul>
        {footer}
      </div>
    </section>
  )
}

function Row({
  template,
  onDelete,
}: {
  template: Template
  onDelete: (template: Template) => void
}) {
  const link = {
    to: '/settings/templates/$templateId',
    params: { templateId: template.id },
  } as const
  return (
    <li
      data-item={template.id}
      className="relative flex min-h-[84px] leading-[normal] flex-wrap items-center gap-x-4 gap-y-1 border-b py-2.5 hover:bg-[#f3f8fd]"
    >
      <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-0.5">
        <Link
          {...link}
          className="self-start text-[17px] font-semibold after:absolute after:inset-0 hover:text-primary"
        >
          {template.name}
        </Link>
        <span className="text-[15px] text-muted-foreground">
          {templateKinds[template.kind]}
        </span>
        <span className="text-[15px] [overflow-wrap:anywhere]">
          Subject: {template.subject || 'No subject yet'}
        </span>
      </div>
      <div className="relative z-[1] flex gap-2">
        <Button
          asChild
          data-edit
          variant="ghost"
          size="sm"
          className="px-3.5 text-link hover:bg-tint-strong"
        >
          <Link {...link} aria-label={`Edit ${template.name}`}>
            Edit
          </Link>
        </Button>
        {template.kind === 'custom' && (
          <Button
            variant="ghost"
            size="sm"
            className="px-3.5 text-muted-foreground hover:bg-tint-strong"
            aria-label={`Delete ${template.name}`}
            onClick={() => onDelete(template)}
          >
            Delete
          </Button>
        )}
      </div>
    </li>
  )
}
