import type { ReactNode } from 'react'

import { Fact, Facts } from './parts'

/** Who decided, when and why, in the card where the decision was made. */
export function Decided({
  by,
  at,
  why,
  children,
}: {
  by: ReactNode
  at: string | null
  why?: ReactNode
  /** More of the decision, as facts. */
  children?: ReactNode
}) {
  return (
    <Facts>
      <Fact label="Decided by">{by}</Fact>
      <Fact label="When" at={at} />
      <Fact label="Why">{why}</Fact>
      {children}
    </Facts>
  )
}
