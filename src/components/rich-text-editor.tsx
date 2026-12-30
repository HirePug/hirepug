import { EditorContent, useEditor, useEditorState } from '@tiptap/react'
import type { Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { useState } from 'react'
import type { ComponentType, ReactNode } from 'react'
import {
  BoldIcon,
  BulletListIcon,
  ItalicIcon,
  LinkIcon,
  NumberedListIcon,
} from '#/components/icons.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#/components/ui/dialog.tsx'
import { Input } from '#/components/ui/input.tsx'
import { Label } from '#/components/ui/label.tsx'

// Offers exactly what server/sanitize.ts keeps.
const extensions = [
  StarterKit.configure({
    blockquote: false,
    code: false,
    codeBlock: false,
    horizontalRule: false,
    strike: false,
    underline: false,
    heading: { levels: [2, 3] },
    link: { openOnClick: false },
  }),
]

const textClass =
  'rich-text min-h-60 scroll-my-2 px-5 pt-[18px] pb-6 leading-[1.55] wrap-break-word outline-none [font-variant-ligatures:none] [&_h2]:text-xl [&_h2]:font-bold [&_h3]:text-lg [&_h3]:font-bold [&_li+li]:mt-1 [&_p]:max-w-[72ch] [&_ul]:pl-[22px] [&_ol]:pl-[22px]'

/** After Tab, scrolls the whole editor, or else its text, to above a message that
 * stays. The browser only shows where the cursor is. */
function showAboveMessage(editor: HTMLElement, text: HTMLElement) {
  const root = document.documentElement
  if (!root.matches('[data-message-stays][data-tabbing]')) return
  const room =
    window.innerHeight - parseFloat(getComputedStyle(root).scrollPaddingBottom)
  // With 8px for the outline.
  const box = [editor, text].find((part) => part.offsetHeight + 16 <= room)
  box?.scrollIntoView({ block: 'nearest' })
}

/** A form field that holds HTML. Its label is only for screen readers,
 * because the section around it names it. */
export function RichTextField({
  label,
  name,
  defaultValue,
  onChange,
}: {
  label: string
  name: string
  defaultValue: string
  onChange: () => void
}) {
  const [html, setHtml] = useState(defaultValue)
  const labelId = `${name}-label`
  const editor = useEditor({
    extensions,
    content: defaultValue,
    // The server cannot render the editor.
    immediatelyRender: false,
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-labelledby': labelId,
        // Breaks lines where the text before the editor does. Tiptap's own
        // break-spaces gives the space at the end of a line a width.
        class: `${textClass} whitespace-pre-wrap!`,
      },
    },
    onUpdate: (event) => {
      setHtml(event.editor.getHTML())
      onChange()
    },
  })

  return (
    <div>
      <Label id={labelId} className="sr-only">
        {label}
      </Label>
      <input type="hidden" name={name} value={html} />
      <div
        className="scroll-my-2 overflow-clip rounded-[14px] border border-input bg-background focus-within:outline-3 focus-within:outline-offset-2 focus-within:outline-primary"
        onFocus={({ currentTarget, target }) => {
          if (target === editor?.view.dom)
            showAboveMessage(currentTarget, target)
        }}
      >
        <Toolbar editor={editor} />
        {editor ? (
          <EditorContent editor={editor} className="min-h-60" />
        ) : (
          // The same text, so the page has its full height from the start and
          // can go back to an old place. The editor gives an empty line height.
          <div
            inert
            className={`${textClass} [&_:is(p,h2,h3):empty]:min-h-[1lh]`}
            // Cleaned by server/sanitize.ts before it was stored.
            dangerouslySetInnerHTML={{ __html: defaultValue }}
          />
        )}
      </div>
    </div>
  )
}

/** Without an editor, which is not ready yet, it only takes its place. */
function Toolbar({ editor }: { editor: Editor | null }) {
  const [linkOpen, setLinkOpen] = useState(false)
  const active = useEditorState({
    editor,
    selector: () => ({
      h2: editor?.isActive('heading', { level: 2 }),
      h3: editor?.isActive('heading', { level: 3 }),
      bold: editor?.isActive('bold'),
      italic: editor?.isActive('italic'),
      bullets: editor?.isActive('bulletList'),
      numbers: editor?.isActive('orderedList'),
      link: editor?.isActive('link'),
    }),
  })
  // Nothing can be pressed without an editor.
  const chain = () => editor!.chain().focus()

  return (
    <div
      role="toolbar"
      inert={!editor}
      aria-label="Formatting"
      className="flex flex-wrap items-center gap-0.5 border-b border-sidebar-border bg-tint px-1.5 py-1"
    >
      <ToolbarButton
        text="Heading"
        active={active?.h2}
        onClick={() => chain().toggleHeading({ level: 2 }).run()}
      />
      <ToolbarButton
        text="Subheading"
        active={active?.h3}
        onClick={() => chain().toggleHeading({ level: 3 }).run()}
      />
      <Divider />
      <ToolbarButton
        icon={BoldIcon}
        label="Bold"
        active={active?.bold}
        onClick={() => chain().toggleBold().run()}
      />
      <ToolbarButton
        icon={ItalicIcon}
        label="Italic"
        active={active?.italic}
        onClick={() => chain().toggleItalic().run()}
      />
      <Divider />
      <ToolbarButton
        icon={BulletListIcon}
        label="Bulleted list"
        active={active?.bullets}
        onClick={() => chain().toggleBulletList().run()}
      />
      <ToolbarButton
        icon={NumberedListIcon}
        label="Numbered list"
        active={active?.numbers}
        onClick={() => chain().toggleOrderedList().run()}
      />
      <ToolbarButton
        icon={LinkIcon}
        label="Link"
        active={active?.link}
        onClick={() => setLinkOpen(true)}
      />
      {editor && linkOpen && (
        <LinkDialog editor={editor} onClose={() => setLinkOpen(false)} />
      )}
    </div>
  )
}

function Divider() {
  return <span aria-hidden className="mx-1.5 h-6 w-px bg-sidebar-border" />
}

/** A button with a word on it, or with an icon and a label. */
function ToolbarButton({
  icon: Icon,
  label,
  text,
  active,
  onClick,
}: {
  active?: boolean
  onClick: () => void
} & (
  | { icon: ComponentType<{ className?: string }>; label: string; text?: never }
  | { text: ReactNode; icon?: never; label?: never }
)) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={label}
      className={`flex h-11 items-center justify-center rounded-[10px] hover:bg-tint-strong aria-pressed:bg-tint-strong ${Icon ? 'w-11' : 'px-3 text-[15px] font-semibold'}`}
      // Keep focus in the text, so typing right after a click is not lost.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {Icon ? <Icon className="size-5" /> : text}
    </button>
  )
}

/** Adds the scheme people leave out when typing an address. */
function withScheme(address: string) {
  if (/^[a-z][a-z\d+.-]*:/i.test(address)) return address
  return address.includes('@') ? `mailto:${address}` : `https://${address}`
}

function LinkDialog({
  editor,
  onClose,
}: {
  editor: Editor
  onClose: () => void
}) {
  const current = editor.getAttributes('link').href as string | undefined
  const [address, setAddress] = useState(current ?? '')
  const [invalid, setInvalid] = useState(false)
  const chain = () => editor.chain().focus().extendMarkRange('link')

  function save() {
    const href = withScheme(address.trim())
    // Without selected text there is nothing to link, so insert the address.
    const saved =
      editor.state.selection.empty && !current
        ? chain()
            .insertContent({
              type: 'text',
              text: address.trim(),
              marks: [{ type: 'link', attrs: { href } }],
            })
            .run()
        : chain().setLink({ href }).run()
    if (saved) onClose()
    else setInvalid(true)
  }

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          editor.commands.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>Link</DialogTitle>
        </DialogHeader>
        <div className="grid gap-2">
          <Label htmlFor="link-address">Address</Label>
          <Input
            id="link-address"
            value={address}
            placeholder="https://example.com"
            aria-invalid={invalid || undefined}
            onChange={(event) => setAddress(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              // Enter must not submit the job form around this dialog.
              event.preventDefault()
              if (address.trim()) save()
            }}
          />
          {invalid && (
            <p role="alert" className="text-sm text-destructive">
              Enter a web or email address.
            </p>
          )}
        </div>
        <DialogFooter>
          {current && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                chain().unsetLink().run()
                onClose()
              }}
            >
              Remove link
            </Button>
          )}
          <Button type="button" disabled={!address.trim()} onClick={save}>
            Save link
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
