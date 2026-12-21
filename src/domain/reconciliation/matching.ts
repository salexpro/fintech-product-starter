import type { TransferKind } from '../transfers/transfer'
import { isClosedState, type TransferState } from '../transfers/states'
import type { BreakType } from './break'
import {
  DAY_MS,
  graceEndsAt,
  RECON_GRACE_DAYS,
  utcDayStart,
  type BankDirection,
  type BankLineKind,
} from './statement'

/**
 * Which bank line is which journal, and what is wrong with a line that
 * is none. Pure: the caller loads a set of lines with every record
 * their references name, and gets one decision for each line.
 *
 * Every rule needs the same direction, the exact amount, and a line and
 * a journal nothing else has used. No rule goes by amount and date
 * alone, because equal amounts are common. A reference that names two
 * records names none.
 */

/** Why two sides were put together. The order is the order they are tried. */
export const MATCH_RULES = [
  /** The bank's reference and the kind of line name one journal. */
  'bank_reference',
  /** Our transfer id, given back by the bank, and the kind of line. */
  'our_reference',
  /** The broker's id of a fill. */
  'broker_fill',
  /** The bank booked it in and out, for a transfer the ledger never booked. */
  'in_and_out',
  /** A person paired two lines that cancel out. */
  'paired_by_person',
] as const
export type MatchRule = (typeof MATCH_RULES)[number]

/** A bank line nobody has matched yet. */
export interface OpenLine {
  id: string
  direction: BankDirection
  amount: bigint
  kind: BankLineKind
  bookedAt: Date
  providerReference: string | null
  ourReference: string | null
}

/** A line with a match, or in a break of two amounts that differ. */
export type TakenLine = Pick<
  OpenLine,
  'kind' | 'providerReference' | 'ourReference'
>

/** A movement of cash at the bank, as the ledger booked it. */
export interface Movement {
  journalId: string
  /** The journal's kind, such as `deposit.settled`. */
  kind: string
  direction: BankDirection
  amount: bigint
  /** The date of the record behind it, not of the row. */
  at: Date
  /** The transfer or the fill it is about. */
  reference: string
  /** Matched already, or held by a break of two amounts that differ. */
  used: boolean
}

export interface TransferFacts {
  id: string
  kind: TransferKind
  state: TransferState
  providerReference: string | null
  /** Whether background work still asks the bank about it. */
  asking: boolean
  customerId: string
}

export interface FillFacts {
  id: string
  providerFillId: string
  orderId: string
  customerId: string
}

export interface OrderFacts {
  id: string
  /** Whether the broker may still fill it. */
  working: boolean
  customerId: string
}

/** Everything the references of the lines name. */
export interface MatchingFacts {
  transfers: readonly TransferFacts[]
  fills: readonly FillFacts[]
  orders: readonly OrderFacts[]
  movements: readonly Movement[]
  taken: readonly TakenLine[]
}

/** The record a line is about, for the break and for who may see it. */
export interface LineOwner {
  customerId: string | null
  transferId: string | null
  orderId: string | null
}

export type LineDecision =
  | { type: 'match'; lineId: string; journalId: string; rule: MatchRule }
  | { type: 'pair'; lineId: string; otherLineId: string; rule: MatchRule }
  | {
      type: 'break'
      lineId: string
      breakType: BreakType
      /** The other side, for `amount_differs` only. */
      journalId: string | null
      owner: LineOwner
    }
  /** Ours, on its way into the ledger. Asked again at the next run. */
  | { type: 'late'; lineId: string; owner: LineOwner }

const only = <T>(items: readonly T[]): T | null =>
  items.length === 1 ? items[0] : null

const opposite = (direction: BankDirection): BankDirection =>
  direction === 'in' ? 'out' : 'in'

/** The direction dollars take when the ledger settles a transfer. */
const settles = (kind: TransferKind): BankDirection =>
  kind === 'deposit' ? 'in' : 'out'

/** One transfer by the line's references, or none. */
function transferOf(
  line: OpenLine,
  transfers: readonly TransferFacts[]
): { transfer: TransferFacts; rule: MatchRule } | null {
  const byOurs = () => {
    const transfer = only(
      transfers.filter((transfer) => transfer.id === line.ourReference)
    )
    return transfer && { transfer, rule: 'our_reference' as const }
  }
  if (line.providerReference === null) return byOurs()
  const named = transfers.filter(
    (transfer) => transfer.providerReference === line.providerReference
  )
  if (named.length > 0) {
    const transfer = only(named)
    return transfer && { transfer, rule: 'bank_reference' }
  }
  // The bank took it and its answer never reached us, as with a payout
  // a person settles by hand: it has no reference to compare with
  const ours = byOurs()
  return ours?.transfer.providerReference === null ? ours : null
}

/** The kind of journal a line of this kind stands for, or none. */
function journalKindOf(line: OpenLine, transfer: TransferFacts): string | null {
  const settled = `${transfer.kind}.settled`
  const fits =
    line.kind === (transfer.kind === 'deposit' ? 'deposit' : 'payout')
  if (fits && line.direction === settles(transfer.kind)) return settled
  return line.kind === 'return' &&
    line.direction === opposite(settles(transfer.kind))
    ? `${settled}.reverted`
    : null
}

/** What a line's reference and kind say it is, whatever its amount. */
const nameOf = (line: TakenLine): string | null => {
  const reference = line.providerReference ?? line.ourReference
  return reference === null ? null : `${line.kind} ${reference}`
}

/** Oldest first, then by id, so the order they came in never counts. */
const byDate = (a: OpenLine, b: OpenLine) =>
  a.bookedAt.getTime() - b.bookedAt.getTime() ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/**
 * One decision for each line. The result does not depend on the order
 * of the lines. `now` is the app's clock.
 */
export function decideLines(
  input: { lines: readonly OpenLine[]; now: Date } & MatchingFacts
): LineDecision[] {
  const lines = [...input.lines].sort(byDate)
  const decided = new Map<string, LineDecision>()
  const used = new Set(
    input.movements.filter((one) => one.used).map((one) => one.journalId)
  )
  const taken = new Set(input.taken.map(nameOf))
  const take = (line: OpenLine, decision: LineDecision) => {
    decided.set(line.id, decision)
    taken.add(nameOf(line))
  }

  /** What a line is about, and the one journal it stands for. */
  const read = (line: OpenLine) => {
    if (line.kind === 'broker_settlement') {
      const fill = only(
        input.fills.filter(
          (fill) => fill.providerFillId === line.providerReference
        )
      )
      const order = input.orders.find(
        (order) => order.id === (fill?.orderId ?? line.ourReference)
      )
      const journal = fill
        ? input.movements.find(
            (one) =>
              one.kind === 'trade.settled' &&
              one.reference === fill.id &&
              one.direction === line.direction
          )
        : undefined
      return {
        journal,
        rule: 'broker_fill' as const,
        known: order !== undefined,
        // The fill comes with the broker's next answer about the order
        coming: order?.working ?? false,
        transfer: null,
        owner: {
          customerId: fill?.customerId ?? order?.customerId ?? null,
          transferId: null,
          orderId: fill?.orderId ?? order?.id ?? null,
        },
      }
    }
    const found = transferOf(line, input.transfers)
    const transfer = found?.transfer ?? null
    const kind = transfer && journalKindOf(line, transfer)
    return {
      journal: kind
        ? input.movements.find(
            (one) =>
              one.kind === kind &&
              one.reference === transfer!.id &&
              one.direction === line.direction
          )
        : undefined,
      rule: found?.rule ?? ('bank_reference' as const),
      known: kind !== null,
      coming: transfer?.asking ?? false,
      transfer,
      owner: {
        customerId: transfer?.customerId ?? null,
        transferId: transfer?.id ?? null,
        orderId: null,
      },
    }
  }
  const facts = new Map(lines.map((line) => [line.id, read(line)]))

  // 1. Exact, by reference. Every exact match before anything else, so a
  // wrong line never takes the journal of a right one
  for (const line of lines) {
    const { journal, rule } = facts.get(line.id)!
    if (!journal || used.has(journal.journalId)) continue
    if (journal.amount !== line.amount) continue
    used.add(journal.journalId)
    take(line, {
      type: 'match',
      lineId: line.id,
      journalId: journal.journalId,
      rule,
    })
  }

  // 2. In and out again, for a transfer that ended before the ledger
  // booked either: the two lines cancel out
  for (const line of lines) {
    const { transfer, known } = facts.get(line.id)!
    if (decided.has(line.id) || line.kind === 'return') continue
    if (!transfer || !known || !isClosedState(transfer.state)) continue
    const booked = input.movements.some((one) => one.reference === transfer.id)
    if (booked) continue
    const back = lines.find((other) => {
      const about = facts.get(other.id)!
      return (
        !decided.has(other.id) &&
        other.kind === 'return' &&
        about.known &&
        about.transfer?.id === transfer.id &&
        other.amount === line.amount
      )
    })
    if (!back) continue
    const pair = (one: OpenLine, other: OpenLine) =>
      take(one, {
        type: 'pair',
        lineId: one.id,
        otherLineId: other.id,
        rule: 'in_and_out',
      })
    pair(line, back)
    pair(back, line)
  }

  // 3. The rest: what is wrong with it, or that it is only early
  for (const line of lines) {
    if (decided.has(line.id)) continue
    const { journal, known, coming, owner } = facts.get(line.id)!
    const name = nameOf(line)
    const broken = (breakType: BreakType, journalId: string | null = null) =>
      ({
        type: 'break',
        lineId: line.id,
        breakType,
        journalId,
        owner,
      }) as const

    // The journal it stands for has its line already, whatever the
    // reference this one came under
    const another = journal !== undefined && used.has(journal.journalId)
    if (another || (name !== null && taken.has(name))) {
      decided.set(line.id, broken('duplicate_at_bank'))
    } else if (journal) {
      used.add(journal.journalId)
      take(line, broken('amount_differs', journal.journalId))
    } else if (!known) {
      decided.set(line.id, broken('unknown_at_bank'))
    } else if (coming && input.now < graceEndsAt(line.bookedAt)) {
      take(line, { type: 'late', lineId: line.id, owner })
    } else {
      take(line, broken('not_in_ledger'))
    }
  }
  return input.lines.map((line) => decided.get(line.id)!)
}

/**
 * Whether a journal without a line has waited long enough to be a
 * break: only when the statements that came cover its date and the
 * grace after it. A statement that is missing is no reason.
 */
export const isOverdueAtBank = (at: Date, coveredTo: Date): boolean =>
  at < overdueBefore(coveredTo)

/** The date before which every journal without a line is overdue. */
export const overdueBefore = (coveredTo: Date): Date =>
  new Date(utcDayStart(coveredTo).getTime() - RECON_GRACE_DAYS * DAY_MS)
