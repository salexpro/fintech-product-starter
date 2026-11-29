'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Copy } from 'lucide-react'

import { Field } from '../Field'
import { IconButton } from '../IconButton'
import { Input } from '../Input'
import { cn } from '../lib/cn'

export interface CopyableFieldProps {
  label: ReactNode
  value: string
  hint?: ReactNode
  /** Monospace text, for references, account numbers and addresses. */
  mono?: boolean
  /** Called after the value is on the clipboard. */
  onCopy?: (value: string) => void
  className?: string
}

/** A read-only value with a button that copies it to the clipboard. */
export function CopyableField({
  label,
  value,
  hint,
  mono = false,
  onCopy,
  className,
}: CopyableFieldProps) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => () => clearTimeout(timer.current), [])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setStatus('copied')
      onCopy?.(value)
    } catch {
      setStatus('failed')
    }
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setStatus('idle'), 2000)
  }

  return (
    <Field label={label} hint={hint} className={className}>
      <Input
        readOnly
        value={value}
        className={cn(mono && 'font-mono')}
        wrapperClassName="pr-1"
        onFocus={(event) => event.currentTarget.select()}
        trailing={
          <IconButton
            aria-label="Copy"
            size="sm"
            className={cn(
              'text-fg-muted',
              status === 'copied' && 'text-success-100'
            )}
            onClick={copy}
          >
            {status === 'copied' ? <Check /> : <Copy />}
          </IconButton>
        }
      />
      <span aria-live="polite" className="sr-only">
        {status === 'copied' && 'Copied'}
        {status === 'failed' && 'Copy failed. Select the text and copy it.'}
      </span>
    </Field>
  )
}
