'use client'

import { useQuery } from '@tanstack/react-query'
import { useId } from 'react'

import { ContentState, Skeleton } from '@acme/ui'
import { isZero } from '~components/balances/display'
import { LimitBars } from '~components/limits/LimitBars'
import { ActionsSection } from '~components/ops/ActionsSection'
import { formatTime } from '~components/ops/format'
import { LEVEL_LABELS, NEW_LEVEL_DAYS } from '~domain/limits/levels'
import { ASSETS } from '~domain/money/assets'
import { parseDecimal } from '~domain/money/decimal'
import { formatMoney } from '~domain/money/format'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import { LevelActions } from './LevelActions'
import { customerLimitsQueryOptions, type CustomerLimits } from './limits-query'

/** Who put the customer on their level, or that time did. */
function levelSince({ level, set, nextLevel }: CustomerLimits): string {
  if (set) {
    return `Set by ${set.by.name ?? set.by.id} on ${formatTime(set.at)}. ${set.noteLabel}.`
  }
  if (nextLevel) {
    return `A new customer. ${LEVEL_LABELS[nextLevel.level]} from ${formatTime(nextLevel.at)}.`
  }
  // The days are counted from the checks, and those have not passed
  return level === 'new'
    ? `A new customer, until ${String(NEW_LEVEL_DAYS)} days after their checks pass.`
    : 'No longer a new customer. Nobody has changed the level.'
}

/** What cannot leave yet, a sentence for the deposits and one for the sales. */
function heldWords({ held, unsettled }: CustomerLimits): string[] {
  const dollars = (amount: string) =>
    formatMoney(parseDecimal(amount, ASSETS.USD.scale), 'USD')
  const words: string[] = []
  if (!isZero(held.amount)) {
    words.push(
      held.clearAt
        ? `${dollars(held.amount)} of deposits cannot all leave before ${formatTime(held.clearAt)}. The bank can still take it back.`
        : `${dollars(held.amount)} of deposits cannot leave. A part of it waits for no date, such as one the bank took back after it was spent.`
    )
  }
  if (unsettled.settlesAt) {
    words.push(
      `${dollars(unsettled.amount)} from sales of shares cannot all leave before ${formatTime(unsettled.settlesAt)}. The broker has not paid it yet.`
    )
  }
  return words
}

/**
 * How much one customer may move, how far that is used, and the buttons that
 * put them on another level. For the page of a customer in the console.
 *
 * It asks for itself: give it the id, and the name for the window that asks
 * for a code. A customer who cannot be read here, such as the person's own
 * account, is an error like any other.
 */
export function LevelCard({
  customerId,
  customerName,
}: {
  customerId: string
  customerName: string
}) {
  const limits = useQuery(customerLimitsQueryOptions(customerId))
  const headingId = useId()
  const { data } = limits
  return (
    <ActionsSection title="Limits" headingId={headingId}>
      <ContentState
        status={
          limits.isPending
            ? 'loading'
            : showsLoadError(limits)
              ? 'error'
              : 'ready'
        }
        minHeight="16rem"
        loadingLabel="Loading the limits"
        loading={
          // As tall as the limits of most customers, so what is under the
          // card stays where it is
          <div className="flex h-137 flex-col gap-6 sm:h-77">
            <Skeleton className="h-11 w-2/3" />
            <Skeleton className="flex-1" />
            <Skeleton className="h-10 w-40" />
          </div>
        }
        error={{
          title: 'The limits did not load',
          description: errorMessage(limits.error, 'Try again in a moment.'),
          onRetry: () => void limits.refetch(),
        }}
      >
        {data && (
          <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-1">
              <p className="text-label text-fg">{LEVEL_LABELS[data.level]}</p>
              <p className="text-body-sm text-fg-muted">{levelSince(data)}</p>
            </div>
            <div className="flex flex-col gap-4 sm:gap-3">
              <LimitBars kind="withdrawal" limits={data} inline />
              <LimitBars kind="deposit" limits={data} inline />
            </div>
            {heldWords(data).map((words) => (
              <p key={words} className="text-body-sm text-fg-muted">
                {words}
              </p>
            ))}
            {data.recoveryHoldUntil && (
              <p className="text-body-sm text-fg-muted">
                Nothing leaves until {formatTime(data.recoveryHoldUntil)}. The
                customer got back into their account a short while ago, and
                nobody can end this early.
              </p>
            )}
            <LevelActions
              limits={data}
              customerName={customerName}
              headingId={headingId}
            />
          </div>
        )}
      </ContentState>
    </ActionsSection>
  )
}
