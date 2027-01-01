import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { takeSecondClick } from '#/components/click-beside.ts'
import { errorMessage } from '#/components/form.tsx'
import { PlusIcon } from '#/components/icons.tsx'
import { keepOpen } from '#/components/problem-page.tsx'
import {
  dataShown,
  keepNoteRoom,
  rowOf,
  useListFocus,
  useUndoFocus,
} from '#/components/sortable-row.tsx'
import { useOnTrial } from '#/components/trial.ts'
import { Button } from '#/components/ui/button.tsx'
import { isGone } from '#/lib/application.ts'
import {
  automaticKinds,
  otherConfirmation,
  templateKinds,
  whenSent,
} from '#/lib/email-templates.ts'
import {
  deleteTemplate,
  listTemplates,
  saveTemplate,
  templatesQuery,
} from '#/lib/functions/emails.ts'
import type { Template } from '#/lib/functions/emails.ts'
import { organizationSettingsQuery } from '#/lib/functions/organization.ts'

export const Route = createFileRoute('/_app/settings/templates/')({
  loader: ({ context: { queryClient }, cause }) =>
    Promise.all([
      queryClient.ensureQueryData(templatesQuery),
      // Only owners and admins may load this, which keeps members out.
      queryClient.fetchQuery(organizationSettingsQuery).catch(keepOpen(cause)),
    ]),
  head: () => ({ meta: [{ title: 'Email templates · HirePug' }] }),
  component: Templates,
})

const kindOrder = Object.keys(templateKinds)

/** The part beside the title of a group. */
const contentClass = 'min-w-0 flex-[4_1_var(--section-content,560px)]'

const undoSelector = '[role=status] button'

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
  const [note, setNote] = useState<Note>()
  const onTrial = useOnTrial()

  const undoButton = useUndoFocus(note)
  const { root, focusOn } = useListFocus(false, '[data-add]')
  const deleting = useRef('')
  // Which deletion or Undo is the last one.
  const last = useRef(0)

  const sorted = [...templates].sort(
    (a, b) => kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind),
  )
  const reload = () => queryClient.invalidateQueries(templatesQuery)

  async function remove(template: Template) {
    // The next row can be under the pointer by then.
    takeSecondClick()
    // A second press would be refused, and that would replace "Undo".
    if (deleting.current === template.id) return
    deleting.current = template.id
    const mine = ++last.current
    try {
      await deleteTemplate({ data: { templateId: template.id } })
      setNote({ text: `${template.name} deleted.`, deleted: template })
    } catch (error) {
      deleting.current = ''
      setNote({ text: errorMessage(error) })
    }
    await reload()
    await dataShown()
    const button = `${rowOf(template.id)} [data-delete]`
    // Unless the person went on to something else. With a mouse, nothing scrolls
    // to show a button that was refused, also in Safari, where a click on a
    // button leaves the focus on nothing.
    const place = root.current?.querySelector(button)
      ? `${button}:focus-visible`
      : 'body'
    if (last.current === mine && document.activeElement?.matches(place)) {
      void focusOn(undoSelector, button)
    }
  }

  async function undo() {
    const deleted = note?.deleted
    if (!deleted) return
    const { name, subject, body, files } = deleted
    const before = note.before ?? templates.map(({ id }) => id)
    const isRestored = (template: Template) =>
      !before.includes(template.id) &&
      template.name === name &&
      template.subject === subject &&
      template.body === body
    last.current++
    // The button goes away. A second click does nothing, also not to the row that
    // was behind it.
    const stopTaking = takeSecondClick()
    setNote(undefined)
    try {
      // An answer can be lost after the template was saved. Not the query, which
      // can be trying again for seconds.
      const isBack =
        note.before && (await listTemplates()).templates.some(isRestored)
      if (!isBack) {
        await saveTemplate({
          data: { template: { name, subject, body }, files },
        })
      }
    } catch (error) {
      // The button is back, and a quick press on it is meant.
      stopTaking?.()
      const text = errorMessage(error)
      // HirePug deletes the files after a day, so trying again is no use.
      const lost = files.find((file) => text === isGone(file.name))
      // Not in place of a template that was deleted meanwhile.
      setNote((now) =>
        now?.deleted
          ? now
          : lost
            ? {
                text: `${name} can't be brought back, because ${lost.name} is no longer there.`,
              }
            : { text, deleted, undoFailed: true, before },
      )
      if (lost && document.activeElement === document.body) {
        void focusOn(undoSelector)
      }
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
        description={
          onTrial
            ? 'HirePug sends these for you.'
            : 'HirePug sends these for you, so candidates always hear back.'
        }
      >
        {rows(true)}
      </Group>
      <Group
        title="Sent when you choose"
        description={
          <>
            <span>Pick one of these when you write to a candidate.</span>{' '}
            <span>
              A job can also send one of your own as its confirmation email.
            </span>
          </>
        }
        footer={
          <Button
            asChild
            data-add
            variant="secondary"
            size="sm"
            className="mt-4"
          >
            <Link
              to="/settings/templates/$templateId"
              params={{ templateId: 'new' }}
            >
              <PlusIcon />
              Add template
            </Link>
          </Button>
        }
      >
        {rows(false)}
      </Group>
      {/* In sight on a long list. Here, and not in the group above, so that it
          also is while the start of the first one is shown. */}
      <div
        ref={keepNoteRoom}
        data-table-note={note ? '' : undefined}
        className={`pointer-events-none -mt-6 flex flex-wrap gap-x-10 ${note ? 'sticky bottom-4 z-10' : ''}`}
      >
        {/* As wide as the titles, where those are beside the lists. */}
        <div className="flex-[1_0_200px]" />
        <div role="status" className={`min-h-12 ${contentClass}`}>
          {note && (
            <div
              className={`pointer-events-auto flex min-h-12 w-fit items-center gap-2 rounded-3xl bg-tint pl-[18px] shadow-md ${note.deleted ? 'pr-1' : 'pr-[18px]'}`}
            >
              <span className="min-w-0 py-1.5 font-semibold wrap-anywhere">
                {note.text}
              </span>
              {note.deleted && (
                <Button
                  ref={undoButton}
                  variant="ghost"
                  size="sm"
                  className="px-3.5 text-link hover:bg-tint-strong"
                  onClick={undo}
                >
                  Undo
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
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
  description: ReactNode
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
      <div className={contentClass}>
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
  const onTrial = useOnTrial()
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
          className="self-start text-[17px] font-semibold wrap-anywhere after:absolute after:inset-0 hover:text-primary"
        >
          {template.name}
        </Link>
        <span className="text-[15px] text-muted-foreground">
          {whenSent(template.kind, onTrial)}
        </span>
        {template.kind === 'application_received' && (
          <span className="text-[15px] text-muted-foreground">
            {otherConfirmation}
          </span>
        )}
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
            data-delete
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
