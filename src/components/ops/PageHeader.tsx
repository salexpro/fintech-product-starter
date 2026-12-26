import type { ReactNode } from 'react'

import { Typography } from '@acme/ui'

/**
 * The top of a screen of the console: its name, and what it is for in one
 * or two short sentences. Who works here all day reads them once.
 */
export function PageHeader({
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-1">
      <Typography variant="h2" as="h1">
        {title}
      </Typography>
      <Typography variant="body-sm" tone="muted">
        {children}
      </Typography>
    </div>
  )
}
