'use client'

import { cn, finishAmount } from '@acme/ui'
import { ASSETS } from '~domain/money/assets'
import { MoneyError, parseDecimal } from '~domain/money/decimal'
import type { TransferAsset, TransferKind } from '~domain/transfers/transfer'

import { useMostAtOnce, useRoom } from './use-room'

export interface RoomNoteProps {
  kind: TransferKind
  asset: TransferAsset
  /** What the person has typed so far. */
  amount: string
  /**
   * What the customer has, for a withdrawal. The field above says how much of
   * it can leave now, and this line what cannot, and from when.
   */
  available?: string
  className?: string
}

/** Minor units of what is typed, or null while it is no amount. */
function unitsOf(amount: string, asset: TransferAsset): bigint | null {
  try {
    return parseDecimal(finishAmount(amount), ASSETS[asset].scale)
  } catch (error) {
    if (!(error instanceof MoneyError)) throw error
    return null
  }
}

/**
 * One line under an amount: how much may move now, and when more may. Once
 * the amount is too large it says why instead.
 *
 * It says nothing while there is nothing to add to the hint and to the line of
 * the field. It says nothing either until the limits are known, or when they
 * cannot be read: the server decides.
 *
 * It goes into the hint of the amount's Field, so it is read with the field.
 */
export function RoomNote({
  kind,
  asset,
  amount,
  available,
  className,
}: RoomNoteProps) {
  const room = useRoom(kind, asset)
  const mostAtOnce = useMostAtOnce(kind, asset)
  const units = unitsOf(amount, asset)
  const refusal = units === null ? null : (room?.refusalFor(units) ?? null)
  const has = available === undefined ? null : unitsOf(available, asset)
  const line =
    room === null
      ? null
      : has !== null
        ? room.restOf(has)
        : room.most !== null && room.most < mostAtOnce
          ? room.line
          : null
  return (
    // There from the start, or a screen reader would not say what comes into
    // it. It is said once when it turns and not at every digit: the words
    // stay as they are while a person types on
    <span
      aria-live="polite"
      suppressHydrationWarning
      className={cn('block', refusal && 'text-danger-100', className)}
    >
      {refusal ?? line}
    </span>
  )
}
