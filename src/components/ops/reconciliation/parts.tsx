'use client'

import type { ReactNode } from 'react'

import {
  AmountDisplay,
  InfoList,
  InfoRow,
  type DataTableAmount,
} from '@acme/ui'
import { amountDisplayOf } from '~components/ops/format'

import { isZero, type ReconImport, type ReconProof } from './recon-query'

/** Dollars, with a minus for what went out of the bank account. */
export function Usd({ value, plus }: { value: string; plus?: boolean }) {
  return (
    <AmountDisplay
      value={value}
      {...amountDisplayOf('USD')}
      sign={plus ? 'always' : 'negative'}
    />
  )
}

/** The same, for a column of amounts. */
export const usdAmount = (
  value: string,
  sign: DataTableAmount['sign'] = 'negative'
): DataTableAmount => ({ value, ...amountDisplayOf('USD'), sign })

export function Notice({
  tone,
  children,
}: {
  tone: 'info' | 'warning'
  children: ReactNode
}) {
  return (
    <p
      className={
        tone === 'warning'
          ? 'rounded-control border border-warning-100 bg-warning-10 px-4 py-3 text-body-sm text-warning-100'
          : 'rounded-control border border-border-strong bg-surface-muted px-4 py-3 text-body-sm text-fg'
      }
    >
      {children}
    </p>
  )
}

/** Why the import needs a person, or nothing. */
export function ImportNotice({ status }: { status: ReconImport }) {
  if (status.problem === 'refused') {
    return (
      <Notice tone="warning">
        The import of bank statements has stopped. {status.message} The days
        after it wait. Ask an engineer to follow the reconciliation runbook.
      </Notice>
    )
  }
  if (status.problem === 'no_statement') {
    return (
      <Notice tone="warning">
        No bank statement has come for more than 36 hours, so the days after the
        last one are not checked. Ask the bank whether it published one, and an
        engineer whether background work runs.
      </Notice>
    )
  }
  return null
}

/** The difference and what it is made of. */
export function ProofList({ proof }: { proof: ReconProof }) {
  return (
    <InfoList>
      <InfoRow
        label="The bank, at the end of the day"
        numeric
        value={<Usd value={proof.bank} />}
      />
      <InfoRow
        label="The ledger, at the same moment"
        numeric
        value={<Usd value={proof.ledger} />}
      />
      <InfoRow
        label="Difference"
        numeric
        emphasis
        value={<Usd value={proof.difference} plus />}
      />
      <InfoRow
        label="On its way: one side booked it later"
        numeric
        value={<Usd value={proof.inFlight} plus />}
      />
      <InfoRow
        label="Open breaks, up to this day"
        numeric
        value={<Usd value={proof.openBreaks} plus />}
      />
      <InfoRow
        label="Accepted by a person"
        numeric
        value={<Usd value={proof.accepted} plus />}
      />
      <InfoRow
        label="Not explained"
        numeric
        emphasis
        value={<Usd value={proof.unexplained} plus />}
      />
      {!isZero(proof.atOpening) && (
        <InfoRow
          label="Of that, from before the first statement"
          numeric
          value={<Usd value={proof.atOpening} plus />}
        />
      )}
    </InfoList>
  )
}
