import type { BreakState } from './break'
import { isOverdueAtBank } from './matching'
import { graceEndsAt } from './statement'

/**
 * The day's proof: why the bank's closing balance and the ledger are
 * not the same number, to the cent.
 *
 *     bank - ledger = in flight + open breaks + accepted + unexplained
 *
 * `unexplained` is worked out last, as what is left, so nothing can
 * hide in the other three.
 */

/** Where one side that has no match stands. */
export type ItemStanding =
  /** Its other side is not due yet, or is late within the grace. */
  | 'in_flight'
  | 'open'
  | 'accepted'
  /** The last check should have made a break of it, and did not. */
  | 'unexplained'

/** A line or a journal with no match. */
export interface UnmatchedItem {
  side: 'bank' | 'ledger'
  /** When it was booked, by its own side. */
  at: Date
  /** What it adds to bank minus ledger, in cents. */
  difference: bigint
  /** The break it is in, if any. */
  breakState: BreakState | null
  /** Whether it was there to be seen when the last check ran. */
  seen: boolean
}

/**
 * The last check that ran to its end. An item is judged by what that one
 * knew, and never by the hour or by when the next is due.
 */
export interface LastCheck {
  /** When it ran, on the app's clock. */
  at: Date
  /** The end of the last statement it had. */
  coveredTo: Date
}

/**
 * An item past its time becomes a break at the next check. Until that
 * check has run to its end the item still waits, and nothing is wrong.
 * One the last check saw past its time should be a break by now, however
 * long ago that check was.
 */
export function standingOf(
  item: UnmatchedItem,
  check: LastCheck | null
): ItemStanding {
  if (item.breakState === 'open') return 'open'
  if (item.breakState === 'resolved') return 'accepted'
  if (check === null || !item.seen) return 'in_flight'
  const overdue =
    item.side === 'bank'
      ? check.at >= graceEndsAt(item.at)
      : isOverdueAtBank(item.at, check.coveredTo)
  return overdue ? 'unexplained' : 'in_flight'
}

export interface ProofInput {
  cutoff: Date
  /** The bank's closing balance at the cut-off. */
  bank: bigint
  /** Every cash movement the ledger dates before the cut-off. */
  ledger: bigint
  /**
   * Matched pairs with one side before the cut-off and one after: what
   * their early sides add to bank minus ledger.
   */
  crossing: bigint
  /**
   * What the bank had when the first statement began, minus what the
   * ledger had then. A movement from before that is in the opening
   * balance, so it is no item, unless a line or a break has it.
   */
  atOpening: bigint
  unmatched: readonly UnmatchedItem[]
  check: LastCheck | null
}

export interface Proof {
  bank: bigint
  ledger: bigint
  difference: bigint
  inFlight: bigint
  openBreaks: bigint
  accepted: bigint
  unexplained: bigint
  /** The part of `unexplained` that was there when statements began. */
  atOpening: bigint
}

export function proofOf(input: ProofInput): Proof {
  const sums = { in_flight: input.crossing, open: 0n, accepted: 0n }
  for (const item of input.unmatched) {
    if (item.at >= input.cutoff) continue
    const standing = standingOf(item, input.check)
    // Left to the last line, where it cannot be missed
    if (standing !== 'unexplained') sums[standing] += item.difference
  }
  const difference = input.bank - input.ledger
  return {
    bank: input.bank,
    ledger: input.ledger,
    difference,
    inFlight: sums.in_flight,
    openBreaks: sums.open,
    accepted: sums.accepted,
    unexplained: difference - sums.in_flight - sums.open - sums.accepted,
    atOpening: input.atOpening,
  }
}

/** How a day came out, the most urgent first. */
export const DAY_STATUSES = [
  /** Something adds up to nothing the app knows. */
  'unexplained',
  /** An open break of this day waits for a person. */
  'open',
  /** Something of this day has no other side yet, and may still get it. */
  'waiting',
  /** Nothing of this day is open or waits, and something of a day before is. */
  'carried',
  /** Everything has its match but what a person accepted. */
  'accepted',
  /** Everything booked up to the end of the day has its match. */
  'clean',
] as const
export type DayStatus = (typeof DAY_STATUSES)[number]

/**
 * The status of a day, from every unmatched item booked before its end.
 * It goes by the items and not by their sum: a deposit and a withdrawal
 * of one amount that are both missing add up to nothing.
 */
export function dayStatusOf(
  proof: Pick<Proof, 'unexplained' | 'atOpening'>,
  items: readonly { standing: ItemStanding; ofTheDay: boolean }[]
): DayStatus {
  const some = (standing: ItemStanding, ofTheDay?: boolean) =>
    items.some(
      (item) =>
        item.standing === standing &&
        (ofTheDay === undefined || item.ofTheDay === ofTheDay)
    )
  // An amount from the start can be cancelled out by another by chance
  const left = proof.unexplained !== 0n || proof.atOpening !== 0n
  if (left || some('unexplained')) return 'unexplained'
  if (some('open', true)) return 'open'
  if (some('in_flight', true)) return 'waiting'
  if (some('open') || some('in_flight')) return 'carried'
  return some('accepted') ? 'accepted' : 'clean'
}
