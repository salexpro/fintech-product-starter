import { Fragment, type ReactNode } from 'react'

import { cn } from '@acme/ui'

/**
 * An id, a code or a dotted name with a chance to break after each of
 * its separators. A narrow column then cuts it between its parts and
 * not inside one: `SCREENING_COUNTERPARTY_` then `WATCHED`, never
 * `…WATCHE` then `D`.
 */
export function breakable(text: string): ReactNode {
  return text.split(/(?<=[_.:/@-])/).map((part, index) => (
    // The parts of one text never change order

    <Fragment key={index}>
      {index > 0 && <wbr />}
      {part}
    </Fragment>
  ))
}

/**
 * An id, a code or a dotted name, in full. It breaks after a separator
 * where the line is short. A part with no separator that is still too
 * long breaks where it must, so a phone never scrolls sideways.
 */
export function Code({
  children,
  className,
}: {
  /** Empty for a value the record does not have. */
  children: string | null | undefined
  className?: string
}) {
  return (
    <code className={cn('[overflow-wrap:anywhere]', className)}>
      {breakable(children ?? '')}
    </code>
  )
}
