'use client'

import { X } from 'lucide-react'

import { Button } from '@acme/ui'

/**
 * A filter on one id that has no field of its own in the filter bar,
 * such as the person who acted or the account of a journal. It is set
 * by a link from a record, and shown here with a way to drop it.
 */
export function IdFilterNotice({
  label,
  value,
  onClear,
  clearLabel,
}: {
  /** What the list is narrowed to, in words: "Only what Riley Chen did". */
  label: string
  value: string
  onClear: () => void
  clearLabel: string
}) {
  return (
    <p className="flex flex-wrap items-center gap-2 rounded-control border border-border bg-surface-muted px-3 py-2 text-body-sm text-fg">
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {label}: <code>{value}</code>
      </span>
      <Button variant="ghost" size="sm" onClick={onClear}>
        <X aria-hidden />
        {clearLabel}
      </Button>
    </p>
  )
}
