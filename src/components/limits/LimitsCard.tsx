'use client'

import { useQuery } from '@tanstack/react-query'

import { Card, CardTitle, useHydrated } from '@acme/ui'
import { heldLine, nextLevelLine, unsettledLine } from '~domain/limits/copy'
import type { TransferKind } from '~domain/transfers/transfer'

import { LimitBars } from './LimitBars'
import { limitsQueryOptions } from './limits-query'
import { dollarsOf } from './use-room'

/**
 * How much of their limits a customer has used, beside the form it is about.
 * Nothing when that cannot be read: the form goes by the same limits.
 */
export function LimitsCard({ kind }: { kind: TransferKind }) {
  const { data } = useQuery(limitsQueryOptions)
  const timeZone = useHydrated() ? undefined : 'UTC'
  if (!data) return null
  const now = new Date()
  const { held, unsettled, nextLevel } = data
  const notes = [
    kind === 'withdrawal' &&
      heldLine(
        {
          amount: dollarsOf(held.amount),
          clearAt: held.clearAt === null ? null : new Date(held.clearAt),
        },
        now,
        timeZone
      ),
    kind === 'withdrawal' &&
      unsettledLine(
        {
          amount: dollarsOf(unsettled.amount),
          settlesAt:
            unsettled.settlesAt === null ? null : new Date(unsettled.settlesAt),
        },
        now,
        timeZone
      ),
    nextLevelLine(
      kind,
      nextLevel && { level: nextLevel.level, at: new Date(nextLevel.at) },
      now,
      timeZone
    ),
  ].filter((note) => typeof note === 'string')
  return (
    <Card padding="none" className="gap-5 p-5 sm:p-6">
      <CardTitle as="h2">Your limits</CardTitle>
      <LimitBars kind={kind} limits={data} />
      {notes.map((note) => (
        <p
          key={note}
          suppressHydrationWarning
          className="text-body-sm text-fg-muted"
        >
          {note}
        </p>
      ))}
    </Card>
  )
}
