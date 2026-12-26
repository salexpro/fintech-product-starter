'use client'

import { useEffect, useRef, useState, type ComponentProps } from 'react'
import { Check, Copy } from 'lucide-react'

import { cn } from '../lib/cn'
import { useAnnounce } from '../LiveRegion'

/** How much of each end is left: enough to compare two by eye. */
const HEAD = 6
const TAIL = 4

/**
 * An id with its middle left out: "0x24e6…0f7d". What comes before the last
 * colon says what kind of id it is, as in "payout:5f0c…", and goes first. An
 * id that would not get shorter is left whole.
 */
export function shortenId(id: string): string {
  const own = id.slice(id.lastIndexOf(':') + 1)
  return own.length > HEAD + TAIL + 1
    ? `${own.slice(0, HEAD)}…${own.slice(-TAIL)}`
    : own
}

export interface ShortIdProps extends Omit<ComponentProps<'span'>, 'children'> {
  /** The whole id. It is what gets copied, and the title of the short one. */
  value: string
  /** What it is, for the name of the button: "reference", "transfer id". */
  label: string
}

/**
 * An id, a hash or a reference, for a table or a line of facts: short to
 * look at, whole to copy. Nobody reads thirty six characters, and a list
 * that shows them all shows little else.
 */
export function ShortId({ value, label, className, ...props }: ShortIdProps) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const announce = useAnnounce()
  const short = shortenId(value)

  useEffect(() => () => clearTimeout(timer.current), [])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      announce(`The ${label} was copied.`)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), 2000)
    } catch {
      announce(`The ${label} was not copied. Open the record to copy it.`)
    }
  }

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap',
        className
      )}
      {...props}
    >
      <code title={value}>{short}</code>
      <button
        type="button"
        aria-label={`Copy the ${label} ${short}`}
        title={copied ? 'Copied' : 'Copy'}
        onClick={copy}
        className={cn(
          // A target of 24 px that takes no more of the line than its icon
          '-my-1 inline-grid size-6 shrink-0 cursor-pointer place-items-center rounded-control outline-none',
          'transition-colors duration-(--duration-fast) ease-standard hover:bg-surface-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring',
          copied ? 'text-success-100' : 'text-fg-subtle'
        )}
      >
        {copied ? (
          <Check aria-hidden className="size-3.5" />
        ) : (
          <Copy aria-hidden className="size-3.5" />
        )}
      </button>
    </span>
  )
}
