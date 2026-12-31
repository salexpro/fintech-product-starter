import type { ReactNode } from 'react'

import { Typography } from '@acme/ui'

import { BackLink } from './BackLink'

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
      {back && <BackLink {...back} />}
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
