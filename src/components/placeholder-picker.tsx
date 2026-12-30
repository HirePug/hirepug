import { Popover } from 'radix-ui'
import { useId, useRef, useState } from 'react'
import type {
  ComponentProps,
  KeyboardEvent,
  InputEvent as ReactInputEvent,
  ReactNode,
} from 'react'
import { useClickBeside } from '#/components/click-beside.ts'
import { Input } from '#/components/ui/input.tsx'
import { Textarea } from '#/components/ui/textarea.tsx'
import { matchingPlaceholders } from '#/lib/email-templates.ts'

type TextField = HTMLInputElement | HTMLTextAreaElement

const isTextField = (target: EventTarget): target is TextField =>
  target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement

/** Where the text from `start` to `end` is, measured from the field's corner. */
function textPosition(field: TextField, start: number, end: number) {
  const style = getComputedStyle(field)
  const multiline = field instanceof HTMLTextAreaElement
  // Browsers do not tell where a field's text is, so lay out a hidden copy.
  const copy = document.createElement('div')
  copy.ariaHidden = 'true'
  Object.assign(copy.style, {
    position: 'absolute',
    top: '0',
    visibility: 'hidden',
    width: `${field.clientWidth}px`,
    font: style.font,
    letterSpacing: style.letterSpacing,
    padding: style.padding,
    whiteSpace: multiline ? 'pre-wrap' : 'pre',
    overflowWrap: 'break-word',
  })
  const typed = document.createElement('span')
  typed.textContent = field.value.slice(start, end)
  copy.append(field.value.slice(0, start), typed, field.value.slice(end))
  document.body.append(copy)
  const { offsetLeft, offsetTop, offsetHeight } = typed
  copy.remove()
  const left = field.clientLeft + offsetLeft - field.scrollLeft
  return multiline
    ? {
        left,
        top: field.clientTop + offsetTop - field.scrollTop,
        height: offsetHeight,
      }
    : { left, top: 0, height: field.offsetHeight }
}

type FieldAria = Pick<
  ComponentProps<'input'>,
  | 'aria-autocomplete'
  | 'aria-haspopup'
  | 'aria-controls'
  | 'aria-activedescendant'
>

/** Offers the placeholders when someone types "[" in the field inside it. */
function PlaceholderPicker({
  children,
}: {
  children: (aria: FieldAria) => ReactNode
}) {
  const listId = useId()
  const area = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  // What is being typed: from the "[" at `start` up to the cursor.
  const [typing, setTyping] = useState<{
    field: TextField
    text: string
    start: number
    cursor: number
    position: ReturnType<typeof textPosition>
  }>()
  const [active, setActive] = useState(0)
  const matches =
    (typing &&
      matchingPlaceholders(typing.text, typing.start, typing.cursor)) ??
    []
  const open = matches.length > 0
  const close = () => setTyping(undefined)
  useClickBeside({
    open,
    isInside: (target) =>
      [area, list].some(({ current }) => current?.contains(target)),
    onClose: close,
  })
  const optionId = (index: number) => `${listId}-${index}`
  const highlight = (index: number) => {
    setActive(index)
    // On a small screen the list scrolls.
    document
      .getElementById(optionId(index))
      ?.scrollIntoView({ block: 'nearest' })
  }

  function onInput({ target, nativeEvent }: ReactInputEvent) {
    if (!isTextField(target)) return
    const text = target.value
    const cursor = target.selectionStart ?? 0
    const opened =
      nativeEvent instanceof InputEvent &&
      nativeEvent.inputType.startsWith('insert') &&
      text[cursor - 1] === '['
    const start = opened ? cursor - 1 : typing?.start
    highlight(0)
    setTyping(
      start !== undefined && matchingPlaceholders(text, start, cursor)
        ? {
            field: target,
            text,
            start,
            cursor,
            position: textPosition(target, start, cursor),
          }
        : undefined,
    )
  }

  function choose(name: string) {
    if (!typing) return
    typing.field.setSelectionRange(typing.start, typing.cursor)
    // Deprecated, but the only way to insert text that Undo can take back.
    document.execCommand('insertText', false, `[${name}]`)
    close()
  }

  function onKeyDown(event: KeyboardEvent) {
    if (!open || event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      choose(matches[active]!.name)
    } else if (
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    ) {
      // Selects text or moves the cursor, as usual.
      return
    } else if (event.key === 'ArrowDown') {
      highlight((active + 1) % matches.length)
    } else if (event.key === 'ArrowUp') {
      highlight((active + matches.length - 1) % matches.length)
    } else return
    event.preventDefault()
  }

  return (
    <Popover.Root open={open} onOpenChange={close}>
      <div
        ref={area}
        className="relative grid"
        onInput={onInput}
        onKeyDown={onKeyDown}
        onBlur={close}
        onSelect={({ target }) => {
          // The cursor moved away, and not because of typing.
          if (
            typing &&
            isTextField(target) &&
            target.value === typing.text &&
            (target.selectionStart !== typing.cursor ||
              target.selectionEnd !== typing.cursor)
          )
            close()
        }}
        onScrollCapture={() => {
          if (!typing) return
          const { field, start, cursor } = typing
          setTyping({
            ...typing,
            position: textPosition(field, start, cursor),
          })
        }}
      >
        {children({
          'aria-autocomplete': 'list',
          'aria-haspopup': 'listbox',
          'aria-controls': open ? listId : undefined,
          'aria-activedescendant': open ? optionId(active) : undefined,
        })}
        <Popover.Anchor asChild>
          <span
            aria-hidden
            className="pointer-events-none absolute"
            style={typing?.position}
          />
        </Popover.Anchor>
        <span role="status" className="sr-only">
          {open &&
            `${matches.length} ${matches.length === 1 ? 'detail' : 'details'} to choose from`}
        </span>
      </div>
      <Popover.Portal>
        <Popover.Content
          ref={list}
          role="listbox"
          id={listId}
          aria-label="Details to add to the email"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="z-1000000000 max-h-(--radix-popover-content-available-height) min-w-44 overflow-y-auto rounded-[14px] border border-input bg-popover p-1.5 text-popover-foreground shadow-[0_8px_24px_rgb(20_50_90/0.18)]"
          // The focus stays in the field, so typing goes on there.
          onOpenAutoFocus={(event) => event.preventDefault()}
          onMouseDown={(event) => event.preventDefault()}
        >
          {matches.map(({ name, label }, index) => (
            <div
              key={name}
              id={optionId(index)}
              role="option"
              aria-selected={index === active}
              className="flex min-h-11 cursor-default items-center rounded-[10px] px-3 text-base font-medium select-none aria-selected:bg-accent aria-selected:outline-marked aria-selected:text-accent-foreground"
              onMouseMove={() => setActive(index)}
              onClick={() => choose(name)}
            >
              {label}
            </div>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** An input for text with placeholders, such as an email's subject. */
export function PlaceholderInput(props: ComponentProps<'input'>) {
  return (
    <PlaceholderPicker>
      {(aria) => <Input {...props} {...aria} />}
    </PlaceholderPicker>
  )
}

/** A textarea for text with placeholders, such as an email's message. */
export function PlaceholderTextarea(props: ComponentProps<'textarea'>) {
  return (
    <PlaceholderPicker>
      {(aria) => <Textarea {...props} {...aria} />}
    </PlaceholderPicker>
  )
}
