import {
  useIsMutating,
  useMutation,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query'
import {
  Link,
  createFileRoute,
  notFound,
  useRouter,
} from '@tanstack/react-router'
import { useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import { sayNotSaved } from '#/components/actions.tsx'
import {
  useFormSave,
  useUnsavedQuestion,
} from '#/components/candidate-stepper.tsx'
import {
  EmailAttachments,
  useAttachments,
} from '#/components/email-attachments.tsx'
import { errorMessage, useIsOpen } from '#/components/form.tsx'
import { BackIcon } from '#/components/icons.tsx'
import { NotFoundPart, notFoundTitle } from '#/components/page.tsx'
import {
  PlaceholderInput,
  PlaceholderTextarea,
} from '#/components/placeholder-picker.tsx'
import { keepOpen } from '#/components/problem-page.tsx'
import { SaveBar } from '#/components/save-bar.tsx'
import type { FieldNote } from '#/components/slug-field.tsx'
import { useOnTrial } from '#/components/trial.ts'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { attachmentProblem } from '#/lib/application.ts'
import type { Attachment } from '#/lib/application.ts'
import {
  defaultTemplates,
  fillTemplate,
  otherConfirmation,
  placeholders,
  unknownPlaceholder,
  whenSent,
} from '#/lib/email-templates.ts'
import {
  saveTemplate,
  sendTemplateTest,
  templateSampleQuery,
  templatesQuery,
} from '#/lib/functions/emails.ts'
import { organizationSettingsQuery } from '#/lib/functions/organization.ts'
import { keysOf } from '#/lib/jobs.ts'

export const Route = createFileRoute('/_app/settings/templates/$templateId')({
  loader: async ({ context: { queryClient }, params, cause }) => {
    const [{ templates }] = await Promise.all([
      queryClient.ensureQueryData(templatesQuery),
      queryClient.ensureQueryData(templateSampleQuery),
      // Only owners and admins may load this, which keeps members out.
      queryClient.fetchQuery(organizationSettingsQuery).catch(keepOpen(cause)),
    ])
    if (
      params.templateId !== 'new' &&
      !templates.some((row) => row.id === params.templateId)
    ) {
      throw notFound()
    }
  },
  head: ({ match }) => ({
    meta: [
      {
        title:
          match.status === 'notFound'
            ? notFoundTitle
            : 'Email template · HirePug',
      },
    ],
  }),
  component: TemplateEditor,
  notFoundComponent: () => (
    <div className="flex flex-col gap-5">
      <NotFoundPart
        link={<Link to="/settings/templates">All templates</Link>}
      />
    </div>
  ),
})

type Draft = {
  name: string
  subject: string
  body: string
  files: Attachment[]
}
const draftOf = ({ name, subject, body, files }: Draft): Draft => ({
  name,
  subject,
  body,
  files,
})

const idsOf = (files: Attachment[]) => files.map(({ id }) => id).join()
const areSame = (files: Attachment[], others: Attachment[]) =>
  idsOf(files) === idsOf(others)

/** The name that the server gives a file: the same as `cleanFileName` there. */
const storedName = (name: string) =>
  name
    .replace(/\s+/g, ' ')
    .replace(/[\p{Cc}\p{Bidi_Control}]/gu, '')
    .replace(/reply(\+|%2b)[0-9a-f]{32}/gi, 'reply')
    .slice(-200)
    .replace(/^\p{Surrogate}/u, '')
    .trim()

/** The saved files without those that were removed from the draft, and then those
 * that were added to it. `shown` is what was saved until now. */
function followFiles(
  draft: Attachment[],
  shown: Attachment[],
  saved: Attachment[],
) {
  const isIn = (files: Attachment[], { id }: Attachment) =>
    files.some((file) => file.id === id)
  const kept = saved.filter((file, index) => {
    if (isIn(draft, file)) return true
    if (isIn(shown, file)) return false
    // One that was just saved from here gets another id when the list is loaded
    // again, and the server can tidy its name.
    const before = shown[index]
    return (
      !before?.file ||
      isIn(draft, before) ||
      before.size !== file.size ||
      storedName(before.name) !== file.name
    )
  })
  const added = draft.filter((file) => !isIn(shown, file) && !isIn(saved, file))
  const files = [...kept, ...added]
  // An error at the files is only about the very list that was sent.
  return areSame(files, draft) ? draft : files
}

const blank = {
  ...defaultTemplates.find((row) => row.kind === 'custom')!,
  files: [],
}

/** For the ref of the box around the buttons. It never gets lower, or a message
 * below them that gets shorter would move them at the end of the page. */
function keepHeight(box: HTMLElement | null) {
  if (!box) return
  const observer = new ResizeObserver(() => {
    box.style.minHeight = `${box.offsetHeight}px`
  })
  observer.observe(box)
  return () => observer.disconnect()
}

// Most saves are too quick to show it.
const whileSaving = 'transition disabled:delay-300'

function TemplateEditor() {
  const { templateId } = Route.useParams()
  const { data } = useSuspenseQuery(templatesQuery)
  const { data: sample } = useSuspenseQuery(templateSampleQuery)
  const onTrial = useOnTrial()
  const queryClient = useQueryClient()
  const router = useRouter()
  const id = useId()
  const saved = data.templates.find((row) => row.id === templateId) ?? {
    ...blank,
    id: undefined,
    name: '',
  }
  const [draft, setDraft] = useState(draftOf(saved))
  // A save can be answered after its editor was left and opened again. What
  // nobody touched follows what is saved, or saving would put the old text back.
  const [shown, setShown] = useState(draft)
  const [status, setStatus] = useState<FieldNote>()
  // Not when a teammate deleted it: the text is all that is left.
  if (saved.id && keysOf(shown).some((key) => shown[key] !== saved[key])) {
    const follow = (key: 'name' | 'subject' | 'body') =>
      draft[key].trim() === shown[key].trim() ? saved[key] : draft[key]
    const files = followFiles(draft.files, shown.files, saved.files)
    // An older note would hide that the files need a look.
    if (attachmentProblem(files)) setStatus(undefined)
    setShown(draftOf(saved))
    setDraft({
      name: follow('name'),
      subject: follow('subject'),
      body: follow('body'),
      files,
    })
  }
  const attachments = useAttachments(draft.files)
  const [cursor, setCursor] = useState<number>()
  const [pending, setPending] = useState(false)
  const editor = useRef<HTMLDivElement>(null)
  const isOpen = useIsOpen()
  // How many were started here.
  const saves = useRef(0)
  // Also of an editor that was left and opened again before the answer.
  const mutationKey = [...templatesQuery.queryKey, saved.id]
  const isSaving = useIsMutating({ mutationKey }) > 0
  // A new one has no id yet, and the next new one is another.
  const saving = pending || (saved.id !== undefined && isSaving)
  const { mutateAsync: store } = useMutation({
    mutationKey,
    // Without a connection it fails at once, instead of waiting for one.
    networkMode: 'always',
    mutationFn: async (template: Draft) => {
      const { files, ...texts } = template
      await saveTemplate({
        data: { templateId: saved.id, template: texts, files },
      })
      // Now, because loading them again can fail, and the next save would then
      // put the old ones back.
      queryClient.setQueryData(
        templatesQuery.queryKey,
        (found) =>
          found && {
            ...found,
            templates: found.templates.map((row) =>
              row.id === saved.id ? { ...row, ...template } : row,
            ),
          },
      )
      await queryClient.invalidateQueries(templatesQuery)
    },
  })

  const askDuring = useFormSave()
  useUnsavedQuestion()

  const own = saved.kind === 'custom'
  const dirty =
    // The server drops the spaces around them.
    (['name', 'subject', 'body'] as const).some(
      (key) => draft[key].trim() !== saved[key].trim(),
    ) || !areSame(draft.files, saved.files)
  const odd = unknownPlaceholder(`${draft.subject}\n${draft.body}`)
  const missing = !draft.name.trim()
    ? 'Give the template a name.'
    : !draft.subject.trim()
      ? 'Add a subject.'
      : !draft.body.trim()
        ? 'Write the message.'
        : attachments.problem
          ? 'Check the attachments.'
          : ''
  const ready = dirty && !missing && !odd
  // Which can take a while.
  const uploading = draft.files.some(({ file }) => file)
  const fill = (text: string) => fillTemplate(text, sample.values)

  const put = (changes: Partial<typeof draft>) => {
    setDraft({ ...draft, ...changes })
    setStatus(undefined)
  }
  // Asks nothing: then it is saved, or meant to go.
  const leave = () =>
    router.navigate({ to: '/settings/templates', ignoreBlocker: true })

  function insert(name: string) {
    const at = cursor ?? draft.body.length
    const token = `[${name}]`
    put({ body: draft.body.slice(0, at) + token + draft.body.slice(at) })
    setCursor(at + token.length)
  }

  async function save() {
    saves.current++
    setPending(true)
    // Or why the last save failed stands there instead of "Saving…".
    setStatus(undefined)
    const name = draft.name.trim()
    try {
      await askDuring(() => store({ ...draft, name }))
      // They did not wait, and may be typing elsewhere by now.
      if (isOpen(editor.current)) await leave()
      toast.success(`${name} saved`)
    } catch (error) {
      if (isOpen(editor.current)) {
        refuse(error, 'The template was not saved.')
      } else sayNotSaved(`${name} was not saved.`, errorMessage(error))
    }
    setPending(false)
  }

  /** Says why something did not work: at the files, if it is about those. */
  function refuse(error: unknown, notDone: string) {
    const message = errorMessage(error)
    setStatus({
      text: attachments.refuse(message)
        ? `${notDone} Check the attachments.`
        : message,
      loud: true,
    })
  }

  async function test() {
    if (attachments.stop()) return
    const before = saves.current
    setStatus(uploading ? { text: 'Sending the test…' } : undefined)
    try {
      await sendTemplateTest({ data: draft })
      // What a save says since then matters more.
      if (saves.current !== before) return
      setStatus({
        text: data.emailIsSetUp
          ? 'Test sent to your email.'
          : "Email isn't set up here, so the test went to the server log.",
      })
    } catch (error) {
      if (saves.current === before) refuse(error, 'The test was not sent.')
      else toast.error(`The test was not sent. ${errorMessage(error)}`)
    }
  }

  const note: FieldNote | undefined = odd
    ? {
        text: `HirePug can't fill in ${odd}. Use one of the details above.`,
        loud: true,
      }
    : (status ??
      (saving
        ? { text: 'Saving…' }
        : dirty
          ? { text: missing || 'You have unsaved changes.' }
          : undefined))

  return (
    <div ref={editor} className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <Button
          variant="link"
          className="self-start font-semibold"
          onClick={() =>
            // A save goes on without this page, and says how it ended.
            dirty && !pending
              ? setStatus({
                  text: 'Save your changes or discard them first.',
                  loud: true,
                })
              : leave()
          }
        >
          <BackIcon />
          All templates
        </Button>
        <h2 className="text-[28px] leading-[1.2] font-bold tracking-[-0.02em] wrap-anywhere">
          {saved.id ? saved.name : 'New template'}
        </h2>
        <p className="text-[15px] leading-[1.45] text-muted-foreground">
          {whenSent(saved.kind, onTrial)}.
        </p>
        {saved.kind === 'application_received' && (
          <p className="text-[15px] leading-[1.45] text-muted-foreground">
            {otherConfirmation}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-x-10 gap-y-8">
        <div className="flex min-w-0 flex-[1_1_400px] flex-col gap-5">
          {own && (
            <label className="flex flex-col gap-1.5">
              <span className="text-[15px] font-semibold">Template name</span>
              <Input
                placeholder="For example, Asking for a portfolio"
                disabled={pending}
                className={whileSaving}
                value={draft.name}
                onChange={(event) => put({ name: event.target.value })}
              />
              <span className="text-[15px] leading-[1.45] text-muted-foreground">
                Only your team sees this.
              </span>
            </label>
          )}
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor={`${id}-subject`}
              className="text-[15px] font-semibold"
            >
              Subject
            </label>
            <PlaceholderInput
              id={`${id}-subject`}
              aria-describedby={`${id}-details`}
              disabled={pending}
              className={whileSaving}
              value={draft.subject}
              onChange={(event) => put({ subject: event.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor={`${id}-message`}
              className="text-[15px] font-semibold"
            >
              Message
            </label>
            <PlaceholderTextarea
              id={`${id}-message`}
              aria-describedby={`${id}-details`}
              rows={12}
              disabled={pending}
              className={`field-sizing-fixed p-3.5 leading-[1.55] ${whileSaving}`}
              value={draft.body}
              onChange={(event) => {
                setCursor(event.target.selectionStart)
                put({ body: event.target.value })
              }}
              onSelect={(event) =>
                setCursor(event.currentTarget.selectionStart)
              }
            />
          </div>
          <div
            role="group"
            aria-label="Add a detail to the message"
            className="flex flex-col gap-2"
          >
            <span
              id={`${id}-details`}
              className="text-[15px] leading-[1.45] text-muted-foreground"
            >
              Add a detail to the message, or type [ in the subject or message.
              HirePug fills it in for each person.
            </span>
            <div className="flex flex-wrap gap-2">
              {placeholders.map(({ name, label }) => (
                <Button
                  key={name}
                  variant="secondary"
                  size="sm"
                  disabled={pending}
                  className={`px-3.5 text-[15px] ${whileSaving}`}
                  onClick={() => insert(name)}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>
          <EmailAttachments
            attachments={attachments}
            disabled={pending}
            canDownload
            onChange={(files) => put({ files })}
          />
        </div>
        <section
          aria-label="Preview"
          className="flex min-w-0 flex-[1_1_400px] flex-col gap-2"
        >
          <h3 className="text-[15px] font-semibold">
            What {sample.fullName} would get
          </h3>
          <div className="overflow-clip rounded-2xl border border-[#c6d8ea]">
            <div className="flex flex-col gap-1 border-b border-[#c6d8ea] bg-tint px-5 py-4">
              <span className="text-sm text-muted-foreground">
                From {sample.values.company_name}
              </span>
              <span className="text-[17px] font-bold [overflow-wrap:anywhere]">
                {fill(draft.subject) || 'No subject yet'}
              </span>
            </div>
            <div className="min-h-[260px] p-5 leading-[1.6] [overflow-wrap:anywhere] whitespace-pre-wrap">
              {fill(draft.body)}
            </div>
            {draft.files.length > 0 && (
              <ul
                aria-label="Attachments"
                className="flex flex-col gap-1 border-t border-[#c6d8ea] px-5 py-4 font-semibold [overflow-wrap:anywhere]"
              >
                {draft.files.map(({ id: fileId, name }) => (
                  <li key={fileId}>
                    <bdi>{name}</bdi>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>
      <div ref={keepHeight}>
        <SaveBar
          className="border-t border-input pt-5"
          label="Save template"
          ready={ready && !saving}
          dirty={dirty}
          pending={pending}
          onSave={save}
          onDiscard={() => {
            if (!saved.id) return void leave()
            setDraft(draftOf(saved))
            setStatus(undefined)
          }}
          note={note}
        >
          <Button variant="outline" disabled={saving} onClick={test}>
            Send me a test
          </Button>
        </SaveBar>
      </div>
    </div>
  )
}
