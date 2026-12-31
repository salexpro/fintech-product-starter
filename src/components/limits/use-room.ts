'use client'

import { useQuery } from '@tanstack/react-query'

import { useHydrated } from '@acme/ui'
import { useCapability } from '~components/auth/use-capabilities'
import { useDemoCaps } from '~components/demo/demo-caps'
import { demoTransferCap } from '~domain/demo/limits'
import {
  restLine,
  roomLine,
  roomRefusal,
  type RoomWordsInput,
} from '~domain/limits/copy'
import { ASSETS } from '~domain/money/assets'
import { atMost, parseDecimal } from '~domain/money/decimal'
import { inDollars } from '~domain/money/dollars'
import { limitsFor } from '~domain/transfers/limits'
import type { TransferAsset, TransferKind } from '~domain/transfers/transfer'

import { limitsQueryOptions, type Limits } from './limits-query'

/** A decimal of dollars from the API, as the sums of the rules count it. */
export const dollarsOf = (decimal: string) =>
  inDollars('USD', parseDecimal(decimal, ASSETS.USD.scale))

/** The words of a room, from what the API sent. */
function wordsOf(
  limits: Limits,
  kind: TransferKind,
  asset: TransferAsset,
  timeZone: 'UTC' | undefined
): RoomWordsInput {
  const { room } = limits[kind]
  const { now, stop, next } = 'ACUSD' in room ? room[asset] : room.USD
  const units = (decimal: string) => parseDecimal(decimal, ASSETS[asset].scale)
  return {
    kind,
    asset,
    room: {
      now: units(now),
      stop,
      next: next && { at: new Date(next.at), more: units(next.more) },
    },
    limits: {
      day: dollarsOf(limits[kind].day.limit),
      month: dollarsOf(limits[kind].month.limit),
    },
    held: dollarsOf(limits.held.amount),
    unsettled: dollarsOf(limits.unsettled.amount),
    now: new Date(),
    timeZone,
  }
}

export interface RoomNow {
  /**
   * The most that may move, in minor units, when that is less than the
   * customer has. Null while what they have is all there is to it.
   */
  most: bigint | null
  /** "You can send $942.74 now. $500.00 more from December 29." */
  line: string
  /**
   * What of a balance, in minor units, cannot leave yet, and from when it
   * can. Null when all of it can.
   */
  restOf: (has: bigint) => string | null
  /**
   * What to say of an amount, in minor units, that there is no room for.
   * Null for one there is room for.
   */
  refusalFor: (units: bigint) => string | null
}

/**
 * How much may move now, in words, or null while that is not known. It is a
 * hint: the server works it out again for every deposit and withdrawal.
 */
export function useRoom(
  kind: TransferKind,
  asset: TransferAsset
): RoomNow | null {
  const { data } = useQuery(limitsQueryOptions)
  // The server does not know the zone of the person who reads
  const timeZone = useHydrated() ? undefined : 'UTC'
  if (!data) return null
  const words = wordsOf(data, kind, asset, timeZone)
  const { now, stop } = words.room
  return {
    most: stop === 'BALANCE' ? null : now,
    // A limit is said when somebody meets it. That nothing leaves at all is
    // said before they have typed a word
    line: stop === 'RECOVERY_HOLD' ? roomRefusal(words) : roomLine(words),
    restOf: (has) => restLine(words, has),
    refusalFor: (units) => (units > now ? roomRefusal(words) : null),
  }
}

/**
 * What can leave now of what the customer has, for the line under the amount
 * of a withdrawal. A decimal string, and undefined while it is not known, and
 * for somebody who may send nothing at all, such as from a paused account.
 */
export function useCanLeave(
  asset: TransferAsset,
  available: string | undefined
): string | undefined {
  const room = useRoom('withdrawal', asset)
  const isClosed = useCapability('withdraw').reason !== null
  if (!room || isClosed || available === undefined) return undefined
  return room.most === null
    ? available
    : atMost(available, ASSETS[asset].scale, [room.most])
}

/** The most one transfer may be, as the hint of the field says it. */
export function useMostAtOnce(
  kind: TransferKind,
  asset: TransferAsset
): bigint {
  const demoCaps = useDemoCaps()
  const max = limitsFor(kind, asset)?.max ?? 0n
  const cap = demoTransferCap(kind, asset)
  return demoCaps && cap < max ? cap : max
}

/**
 * What Max fills in: the most that one transfer may be now. That is what they
 * have, less what may not move yet, and no more than one transfer may be. A
 * decimal string, and undefined while it is not known what they have.
 */
export function useMostNow(
  kind: TransferKind,
  asset: TransferAsset,
  available: string | undefined
): string | undefined {
  const room = useRoom(kind, asset)
  const mostAtOnce = useMostAtOnce(kind, asset)
  if (available === undefined) return undefined
  const mayLeave = room?.most ?? mostAtOnce
  return atMost(available, ASSETS[asset].scale, [mayLeave, mostAtOnce])
}
