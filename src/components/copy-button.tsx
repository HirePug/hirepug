import { useState } from 'react'
import { CopyIcon } from '#/components/icons.tsx'
import { Button } from '#/components/ui/button.tsx'

type Copy = { label: string; copy: () => void }

export const copyRefused =
  "Your browser didn't allow copying. Select the text and copy it yourself."

/** Copy buttons that say "Copied" until something else is copied. */
export function useCopy() {
  const [copied, setCopied] = useState('')
  // Which one the browser refused.
  const [failed, setFailed] = useState('')
  const button = (key: string, text: string, label: string): Copy => ({
    label: copied === key ? 'Copied' : label,
    copy: async () => {
      try {
        await navigator.clipboard.writeText(text)
        setCopied(key)
        setFailed('')
      } catch {
        setCopied('')
        setFailed(key)
      }
    },
  })
  return { button, copied, failed, reset: () => setCopied('') }
}

export function CopyButton({
  copy,
  primary,
  what,
}: {
  copy: Copy
  primary?: boolean
  /** What it copies, for a screen reader, when the button does not show it. */
  what?: string
}) {
  return (
    <Button
      size="sm"
      variant={primary ? 'default' : 'secondary'}
      onClick={copy.copy}
    >
      <CopyIcon />
      <span aria-live="polite">
        {copy.label}
        {what && <span className="sr-only"> {what}</span>}
      </span>
    </Button>
  )
}

/** Says so beside a copy button when the browser refused it. */
export function CopyRefused({
  copies,
  of,
}: {
  copies: ReturnType<typeof useCopy>
  of: string
}) {
  return (
    <span
      role="status"
      className="text-[15px] leading-[1.45] text-muted-foreground"
    >
      {copies.failed === of && copyRefused}
    </span>
  )
}
