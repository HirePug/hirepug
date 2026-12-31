import { useHydrated } from '@tanstack/react-router'
import { useId, useRef, useState } from 'react'
import type { SubmitEvent } from 'react'
import { flushSync } from 'react-dom'
import { acceptedFiles } from '#/components/application-form.tsx'
import { takeSecondClick } from '#/components/click-beside.ts'
import { DownloadIcon, PlusIcon } from '#/components/icons.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  MAX_RESUME_BYTES,
  attachmentProblem,
  isAboutAttachments,
} from '#/lib/application.ts'
import type { Attachment } from '#/lib/application.ts'

const MB = 1024 * 1024

/** Such as "120 KB". Never rounds to the limit what is not exactly that. */
function sizeText(bytes: number) {
  if (bytes < MB) return `${Math.ceil(bytes / 1024)} KB`
  const size = Math[bytes > MAX_RESUME_BYTES ? 'ceil' : 'floor'](
    (bytes / MB) * 10,
  )
  return `${size / 10} MB`
}

/** What is wrong with the files of a form, and the button that gets the focus
 * then. */
export function useAttachments(files: Attachment[]) {
  const button = useRef<HTMLButtonElement>(null)
  const alert = useRef<HTMLParagraphElement>(null)
  /** Scrolls just far enough to show the error and the button above it. */
  const show = () => {
    for (const part of [alert, button])
      part.current?.scrollIntoView({ block: 'nearest' })
  }
  // Only about the list that was sent.
  const [refused, setRefused] = useState<{
    files: Attachment[]
    message: string
  }>()
  const problem = attachmentProblem(files)
  return {
    files,
    button,
    alert,
    show,
    problem,
    error: problem ?? (refused?.files === files ? refused.message : undefined),
    /** Goes to the files instead of sending them when the page knows already that
     * the server will refuse them. Returns whether it did. */
    stop() {
      setRefused(undefined)
      if (problem) {
        button.current?.focus({ preventScroll: true })
        show()
      }
      return problem !== undefined
    },
    /** Shows why something was refused, if that is about the files.
     * Returns whether it is. */
    refuse(message: string) {
      if (!isAboutAttachments(message)) return false
      flushSync(() => setRefused({ files, message }))
      const { activeElement } = document
      // Someone can be in another field by now. A button that was just disabled
      // still has the focus for a moment.
      if (
        activeElement?.matches(':disabled') ||
        activeElement?.contains(button.current)
      ) {
        button.current?.focus({ preventScroll: true })
        show()
      }
      return true
    },
  }
}

/** Sends a form, unless something is wrong with its files. */
export const unlessStopped =
  (
    attachments: ReturnType<typeof useAttachments>,
    submit: (event: SubmitEvent<HTMLFormElement>) => Promise<void>,
  ) =>
  (event: SubmitEvent<HTMLFormElement>) => {
    if (attachments.stop()) event.preventDefault()
    else void submit(event)
  }

let chosen = 0

/** The files that go with an email. */
export function EmailAttachments({
  attachments: { files, button, alert, show, error },
  onChange,
  disabled,
  canDownload = false,
}: {
  attachments: ReturnType<typeof useAttachments>
  onChange: (files: Attachment[]) => void
  disabled: boolean
  /** Links to the files that HirePug has already. */
  canDownload?: boolean
}) {
  const id = useId()
  const hydrated = useHydrated()
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const [added, setAdded] = useState('')
  // Not disabled while it is sent, which would lose the focus. Back at once: a
  // dialog can show them for the first time at the end of a moment of waiting.
  const whileSending =
    'aria-disabled:opacity-50 aria-disabled:transition aria-disabled:delay-300'

  function add(picked: File[]) {
    if (picked.length === 0) return
    const items = picked.map((file) => ({
      id: `new-${++chosen}`,
      name: file.name,
      size: file.size,
      file,
    }))
    flushSync(() => onChange([...files, ...items]))
    // The list above them has grown.
    show()
    setAdded(
      `Added ${picked.map(({ name, size }) => `${name}, ${sizeText(size)}`).join('; ')}`,
    )
  }

  function remove(index: number) {
    flushSync(() => {
      setAdded('')
      onChange(files.filter((_, other) => other !== index))
    })
    const next =
      list.current?.children[index]?.querySelector('button') ?? button.current
    next?.focus()
    // It is under the pointer now, where a quick second click would remove that
    // file too.
    takeSecondClick()
  }

  return (
    <div
      role="group"
      aria-labelledby={`${id}-label`}
      className="grid grid-cols-1 justify-items-start gap-1.5"
    >
      <p id={`${id}-label`} className="text-[15px] leading-tight font-semibold">
        Attachments
      </p>
      {files.length > 0 && (
        <ul
          ref={list}
          // The page asks before it drops them, see `useUnsavedQuestion`.
          data-unsaved
          className="grid w-full grid-cols-1 gap-1.5"
        >
          {files.map(({ id: fileId, name, size, file }, index) => (
            <li
              key={fileId}
              className="flex items-center gap-2 rounded-xl bg-tint py-0.5 pr-0.5 pl-3.5"
            >
              <span className="min-w-0 grow py-2 leading-snug wrap-anywhere">
                {canDownload && !file ? (
                  <a
                    href={`/api/files/${fileId}`}
                    download
                    className="font-semibold text-link hover:text-primary"
                  >
                    <DownloadIcon className="mr-2 inline size-[18px] align-[-3px]" />
                    Download <bdi>{name}</bdi>
                  </a>
                ) : (
                  <bdi>{name}</bdi>
                )}{' '}
                <span className="whitespace-nowrap text-muted-foreground">
                  {sizeText(size)}
                </span>
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className={`px-3 text-link hover:bg-tint-strong ${whileSending}`}
                aria-disabled={disabled}
                onClick={() => {
                  if (!disabled) remove(index)
                }}
              >
                Remove<span className="sr-only"> {name}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Button
        ref={button}
        type="button"
        variant="outline"
        size="sm"
        className={whileSending}
        // What is chosen before the page is ready would not count.
        disabled={!hydrated}
        aria-disabled={disabled}
        aria-describedby={`${id}-error ${id}-hint`}
        onClick={() => {
          if (!disabled) input.current?.click()
        }}
      >
        <PlusIcon />
        Add files
      </Button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept={acceptedFiles}
        onChange={({ currentTarget }) => {
          const picked = [...(currentTarget.files ?? [])]
          // Or choosing the same file again would do nothing.
          currentTarget.value = ''
          add(picked)
        }}
      />
      <p
        ref={alert}
        id={`${id}-error`}
        role="alert"
        className="text-[15px] leading-[1.45] font-semibold wrap-anywhere text-destructive empty:hidden"
      >
        {error}
      </p>
      <p
        id={`${id}-hint`}
        className="text-[15px] leading-[1.45] text-muted-foreground"
      >
        PDF, DOC or DOCX, up to 10 MB in total.
      </p>
      <p role="status" className="sr-only">
        {added}
      </p>
    </div>
  )
}
