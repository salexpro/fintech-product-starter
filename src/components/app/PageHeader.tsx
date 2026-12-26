import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import type { ReactNode } from 'react'

import { Typography } from '@acme/ui'

/**
 * The top of a page of the customer's area: the way back where there is
 * one, the title, and what can be done from here.
 */
export function PageHeader({
  title,
  description,
  back,
  actions,
}: {
  title: ReactNode
  /** Only for what the page itself does not show. */
  description?: ReactNode
  back?: { href: string; label: string }
  actions?: ReactNode
}) {
  return (
    <div className="flex flex-col gap-3">
      {back && (
        <Link
          href={back.href}
          // Taller than its words, for the thumb, and in nobody's way
          className="-my-2 inline-flex items-center gap-1.5 self-start rounded-sm py-2 text-label text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft aria-hidden className="size-4" />
          {back.label}
        </Link>
      )}
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <Typography variant="h2" as="h1">
            {title}
          </Typography>
          {description && <Typography tone="muted">{description}</Typography>}
        </div>
        {actions}
      </div>
    </div>
  )
}
