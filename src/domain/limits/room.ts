import { inDollars, outOfDollars, type DollarAsset } from '../money/dollars'
import { isClosedState, type TransferState } from '../transfers/states'
import type { TransferAsset, TransferKind } from '../transfers/transfer'
import {
  DAY_MS,
  LEVEL_LIMITS,
  levelAt,
  LIMIT_WINDOWS,
  type LevelFacts,
  type LimitWindow,
} from './levels'

/**
 * How much a customer may move now: the room. Four rules say so, besides
 * what the customer has.
 *
 * - **Limits over time** (levels.ts). A transfer takes its part from the
 *   moment it is asked for, also while it waits, or ten could be asked for
 *   at once. It gives the part back when it fails, is rejected or comes
 *   back, and otherwise once it is out of the window.
 * - **Money that can come back.** A bank can take a deposit back for weeks.
 *   What it brought in the last days (DEPOSIT_HOLD_DAYS) can be traded and
 *   converted, and cannot leave.
 * - **Money that is not here yet.** A broker pays for shares on the next
 *   business day. Until then what a sale brought in can be traded and
 *   converted too, and cannot leave.
 * - **A recovery.** For a day after somebody got back into the account
 *   nothing leaves, or a thief who did would be gone with it before the
 *   owner reads the mail (docs/auth/recovery.md).
 *
 * Everything here is pure and is given the time.
 */

/** What keeps more from moving, in the order they are named on a tie. */
export const ROOM_STOPS = [
  /** The customer has no more than this. */
  'BALANCE',
  /** Somebody got back into the account a short while ago. */
  'RECOVERY_HOLD',
  'LIMIT_24_HOURS',
  'LIMIT_30_DAYS',
  /** The bank can still take the rest back. */
  'DEPOSIT_NOT_CLEARED',
  /** The broker has not paid the rest yet, for shares that were sold. */
  'SALE_NOT_SETTLED',
] as const
export type RoomStop = (typeof ROOM_STOPS)[number]

/** The codes the API refuses a transfer with when there is no room for it. */
export const ROOM_ERROR_CODES = {
  limit_reached: 'LIMIT_REACHED',
  deposit_not_cleared: 'DEPOSIT_NOT_CLEARED',
  sale_not_settled: 'SALE_NOT_SETTLED',
  recovery_hold: 'RECOVERY_HOLD',
} as const

export interface Room {
  /** The most that may move now, in minor units of the asset asked about. */
  now: bigint
  /** What keeps it from being more. */
  stop: RoomStop
  /**
   * When there is room for more if nothing else happens, and for how much
   * more. Null when time alone brings none.
   */
  next: { at: Date; more: bigint } | null
}

/** What the rules look at of a transfer. */
export interface RoomTransfer {
  kind: TransferKind
  asset: TransferAsset
  amount: bigint
  state: TransferState
  parkedFrom: TransferState | null
  createdAt: Date
  settledAt: Date | null
}

/** What a sale of shares brought in. */
export interface RoomSale {
  /** In cents. */
  amount: bigint
  /** When the broker pays it. */
  settlesAt: Date
}

export interface RoomFacts {
  now: Date
  customer: LevelFacts
  /** The customer's transfers. One that takes no room may be left out. */
  transfers: readonly RoomTransfer[]
  /** The customer's sales of shares. One that has settled may be left out. */
  sales: readonly RoomSale[]
  /** How long a deposit that arrived cannot leave. 0 turns the rule off. */
  holdDays: number
  /** Until when nothing leaves after a recovery, or null. */
  recoveryHoldUntil: Date | null
}

/** What the ledger has for the customer, in minor units. */
export interface Holdings {
  usd: { available: bigint; pending: bigint }
  acusd: { available: bigint }
}

/** A part of the room that is taken now, and from when it is free again. */
interface Part {
  amount: bigint
  freeAt: number
  /** The rule of this part, when it is not the one of its bound. */
  stop?: RoomStop
}

/** What one rule leaves, and what it gives back later. */
interface Bound {
  stop: RoomStop
  left: bigint
  parts: readonly Part[]
}

const sumOf = (parts: readonly { amount: bigint }[]) =>
  parts.reduce((sum, { amount }) => sum + amount, 0n)

const dollarsOf = ({ asset, amount }: RoomTransfer) => inDollars(asset, amount)

/**
 * The transfers of one kind that count in a window. One counts until the
 * very moment it is as old as the window. One that is dated later than now
 * counts too: the clock of the server that wrote it may be ahead.
 */
function countedIn(
  kind: TransferKind,
  window: LimitWindow,
  { transfers, now }: Pick<RoomFacts, 'transfers' | 'now'>
): Part[] {
  return transfers
    .filter((one) => one.kind === kind && !isClosedState(one.state))
    .map((one) => ({
      amount: dollarsOf(one),
      freeAt: one.createdAt.getTime() + LIMIT_WINDOWS[window],
    }))
    .filter(({ freeAt }) => freeAt > now.getTime())
}

/** How far a limit is used, as a sum of dollars. */
export interface LimitUse {
  limit: bigint
  used: bigint
}

export function limitUse(
  kind: TransferKind,
  window: LimitWindow,
  facts: RoomFacts
): LimitUse {
  const { level } = levelAt(facts.customer, facts.now)
  return {
    limit: LEVEL_LIMITS[level][kind][window],
    used: sumOf(countedIn(kind, window, facts)),
  }
}

function limitBounds(kind: TransferKind, facts: RoomFacts): Bound[] {
  const { level, next } = levelAt(facts.customer, facts.now)
  return (['day', 'month'] as const).map((window) => {
    const limit = LEVEL_LIMITS[level][kind][window]
    const counted = countedIn(kind, window, facts)
    return {
      stop: window === 'day' ? 'LIMIT_24_HOURS' : 'LIMIT_30_DAYS',
      left: limit - sumOf(counted),
      // A higher level gives more room as well, from the day it begins
      parts: next
        ? [
            ...counted,
            {
              amount: LEVEL_LIMITS[next.level][kind][window] - limit,
              freeAt: next.at.getTime(),
            },
          ]
        : counted,
    }
  })
}

/** What the bank can still take back, as a sum of dollars. */
export interface HeldDeposits {
  amount: bigint
  /** When all of it may leave. Null for a part that waits for no date. */
  clearAt: Date | null
}

/**
 * The deposits that cannot leave yet.
 *
 * - One that arrived counts until it is as old as the hold.
 * - One the bank has taken back, with the money spent, counts for as long as
 *   it waits for a person: the customer owes it.
 * - One that is on its way is not in the balance, so it does not count. But
 *   with the ledger in TigerBeetle the balance can be ahead of the transfer:
 *   a run that was lost has settled it there. So what the bank took and the
 *   ledger no longer shows on its way counts as arrived.
 */
function heldParts(
  { transfers, holdDays, now }: RoomFacts,
  pending: bigint
): { dated: Part[]; undated: bigint } {
  if (holdDays === 0) return { dated: [], undated: 0n }
  const dated: Part[] = []
  let undated = 0n
  let onItsWay = 0n
  for (const one of transfers) {
    if (one.kind !== 'deposit' || isClosedState(one.state)) continue
    const amount = dollarsOf(one)
    if (one.settledAt === null) {
      const at = one.parkedFrom ?? one.state
      if (at !== 'created') onItsWay += amount
    } else if (one.parkedFrom === 'settled') {
      undated += amount
    } else {
      const freeAt = one.settledAt.getTime() + holdDays * DAY_MS
      if (freeAt > now.getTime()) dated.push({ amount, freeAt })
    }
  }
  const ahead = onItsWay - inDollars('USD', pending)
  return { dated, undated: ahead > 0n ? undated + ahead : undated }
}

export function heldDeposits(
  facts: RoomFacts,
  holdings: Holdings
): HeldDeposits {
  const { dated, undated } = heldParts(facts, holdings.usd.pending)
  return {
    amount: sumOf(dated) + undated,
    clearAt:
      dated.length === 0 || undated > 0n
        ? null
        : new Date(Math.max(...dated.map(({ freeAt }) => freeAt))),
  }
}

/** The sales the broker has not paid for, each until the moment it does. */
const unsettledParts = ({ sales, now }: RoomFacts): Part[] =>
  sales
    .map(({ amount, settlesAt }) => ({
      amount: inDollars('USD', amount),
      freeAt: settlesAt.getTime(),
    }))
    .filter(({ amount, freeAt }) => amount > 0n && freeAt > now.getTime())

/** What the broker has not paid for yet, as a sum of dollars. */
export interface UnsettledSales {
  amount: bigint
  /** When all of it is paid. Null when there is none. */
  settlesAt: Date | null
}

export function unsettledSales(facts: RoomFacts): UnsettledSales {
  const parts = unsettledParts(facts)
  return {
    amount: sumOf(parts),
    settlesAt:
      parts.length === 0
        ? null
        : new Date(Math.max(...parts.map(({ freeAt }) => freeAt))),
  }
}

/**
 * What may leave is the customer's dollars and ACUSD together, less the
 * deposits and the sales above. Either covers a deposit: ACUSD turns back
 * into dollars one for one, on the platform. And what a sale brought in does
 * not leave as ACUSD either.
 *
 * Shares do not count, also when the money bought them. Their price moves,
 * they can be sold only while somebody buys, and the ledger takes a return
 * from the dollars. A share is worth nothing to it on that day.
 *
 * Each part has the name of its own rule (roomUnder). When no date brings more
 * it is the deposits: one of them waits for a person.
 */
function heldBound(facts: RoomFacts, holdings: Holdings): Bound {
  const { dated, undated } = heldParts(facts, holdings.usd.pending)
  const unsettled = unsettledParts(facts)
  return {
    stop: 'DEPOSIT_NOT_CLEARED',
    left:
      inDollars('USD', holdings.usd.available) +
      inDollars('ACUSD', holdings.acusd.available) -
      sumOf(dated) -
      undated -
      sumOf(unsettled),
    parts: [
      ...dated,
      ...unsettled.map((part) => ({
        ...part,
        stop: 'SALE_NOT_SETTLED' as const,
      })),
    ],
  }
}

/**
 * The dollars that are there: without the sales the broker has not paid for.
 * ACUSD does not stand in for them, as it does for a deposit. A bank pays
 * out dollars, and these come on the day the sale settles.
 */
function settledBound(facts: RoomFacts, holdings: Holdings): Bound {
  const parts = unsettledParts(facts)
  return {
    stop: 'SALE_NOT_SETTLED',
    left: inDollars('USD', holdings.usd.available) - sumOf(parts),
    parts,
  }
}

/** Nothing until the hold of a recovery is over, and then all there is. */
function recoveryBounds(
  { recoveryHoldUntil: until, now }: RoomFacts,
  has: bigint
): Bound[] {
  if (until === null || until.getTime() <= now.getTime()) return []
  return [
    {
      stop: 'RECOVERY_HOLD',
      left: 0n,
      parts: [{ amount: has, freeAt: until.getTime() }],
    },
  ]
}

/**
 * The least that any bound leaves, and the first moment at which it is more.
 * Room only grows with time, so the parts are given back in the order they
 * come free, until every bound leaves more than now.
 *
 * It is named after what holds it until that moment. More than one rule can
 * keep the same money, and the one that is over first changes nothing. When
 * time brings no more, it is named after what leaves the least now.
 */
function roomUnder(bounds: readonly Bound[], asset: DollarAsset): Room {
  const left = bounds.map((bound) => bound.left)
  const least = () => left.reduce((a, b) => (b < a ? b : a))
  const tightest = () => left.indexOf(least())
  const roomOf = (sum: bigint) => (sum > 0n ? outOfDollars(asset, sum) : 0n)
  const now = roomOf(least())
  const withNoDate: Room = { now, stop: bounds[tightest()].stop, next: null }

  const parts = bounds.flatMap((bound, of) =>
    bound.parts.map((part) => ({ ...part, of }))
  )
  const moments = [...new Set(parts.map(({ freeAt }) => freeAt))]
  for (const at of moments.toSorted((a, b) => a - b)) {
    const last = tightest()
    // Parts that come free at the same moment do so together
    const freed = parts.filter(({ freeAt }) => freeAt === at)
    for (const { of, amount } of freed) left[of] += amount
    const more = roomOf(least()) - now
    if (more > 0n) {
      const rule = freed.find((part) => part.of === last)?.stop
      return {
        now,
        stop: rule ?? bounds[last].stop,
        next: { at: new Date(at), more },
      }
    }
  }
  return withNoDate
}

/** How much may leave in an asset, to a bank or on chain. */
export function roomToSend(
  asset: DollarAsset,
  facts: RoomFacts,
  holdings: Holdings
): Room {
  const has =
    asset === 'USD' ? holdings.usd.available : holdings.acusd.available
  const recovery = recoveryBounds(facts, inDollars(asset, has))
  const room = roomUnder(
    [
      { stop: 'BALANCE', left: inDollars(asset, has), parts: [] },
      ...recovery,
      ...limitBounds('withdrawal', facts),
      heldBound(facts, holdings),
      ...(asset === 'USD' ? [settledBound(facts, holdings)] : []),
    ],
    asset
  )
  // Somebody who bought shares with all of it has nothing to send, and waits
  // for no rule
  if (has === 0n) return { ...room, stop: 'BALANCE' }
  // While it lasts nothing leaves at all. That comes before any rule about how
  // much may, also one that is over later
  return recovery.length > 0 ? { ...room, stop: 'RECOVERY_HOLD' } : room
}

/** How much may come in from a bank, in dollars. */
export function roomToDeposit(facts: RoomFacts): Room {
  return roomUnder(limitBounds('deposit', facts), 'USD')
}
