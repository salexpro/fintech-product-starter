import type { ReactNode } from 'react'

import { Card, CardContent, CardHeader, CardTitle } from '@acme/ui'

/**
 * The actions of a record on its detail page, right after its facts.
 * Its heading is the `focusOnClose` target of OpsActions: when an
 * answer closes the button that had focus, focus moves here, so the
 * answer said next to the buttons is on screen, at 320 px too.
 */
export function ActionsSection({
  title,
  headingId,
  children,
}: {
  title: string
  /** The heading's id, for OpsActions' `focusOnClose`. */
  headingId: string
  children: ReactNode
}) {
  return (
    <Card role="region" aria-labelledby={headingId}>
      <CardHeader>
        <CardTitle
          as="h2"
          id={headingId}
          tabIndex={-1}
          className="rounded-control outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  )
}
