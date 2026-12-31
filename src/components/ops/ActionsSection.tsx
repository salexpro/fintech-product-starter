import type { ReactNode } from 'react'

import { Section } from '~components/ops/record/parts'

/**
 * What can be done with a record, first on its page, right under what it is.
 * There it has the brand's line around it, as the one card the rest of the
 * page is for.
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
    <Section
      title={title}
      headingId={headingId}
      className="first:border-brand/50"
    >
      {children}
    </Section>
  )
}
