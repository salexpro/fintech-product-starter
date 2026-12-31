import 'server-only'

import { and, eq, inArray, sql } from 'drizzle-orm'

import { getAsset } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import type { TimelineEntry } from '~domain/shared/timeline'
import { checksumAddress } from '~domain/transfers/destinations'
import {
  displayStateOf,
  isFinalDisplayState,
  type CustomerTransferState,
} from '~domain/transfers/display'
import {
  failureCodeOf,
  type TransferFailureCode,
} from '~domain/transfers/failure'
import {
  findFundingSource,
  type FundingSource,
} from '~domain/transfers/funding-sources'
import {
  isClosedState,
  isInFlightState,
  type TransferState,
} from '~domain/transfers/states'
import {
  describeTransferMove,
  toneOfLatestStep,
} from '~domain/transfers/timeline'
import {
  TRANSFER_AGGREGATE,
  type TransferKind,
  type TransferRail,
} from '~domain/transfers/transfer'
import type { Db, Executor, Tx } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { newestFirst } from '~server/db/newest-first'
import { transfers, withdrawalDestinations } from '~server/db/schema'
import {
  decodeCursor,
  encodeCursor,
  type PageCursor,
} from '~server/http/cursor'
import { getRouteRuntime } from '~server/http/runtime'
import { recoveryHoldOf } from '~server/recovery/hold'
import { timelineOf } from '~server/transitions/record'
import { toTimeline } from '~server/transitions/timeline'

import { stoppedByFreeze } from './hand-over'
import type { Transfer } from './moves'

/**
 * A transfer as its customer may see it. The state is the one made for
 * people, and the stored reason code is reduced to a public failure
 * code. The product's own state, the reason, the provider's reference
 * and the count of checks stay on the server.
 */
export interface TransferView {
  id: string
  kind: TransferKind
  rail: TransferRail
  asset: {
    code: string
    name: string
    kind: 'fiat' | 'stablecoin' | 'equity'
    scale: number
  }
  /** A decimal string with every decimal of the asset. */
  amount: string
  state: CustomerTransferState
  /** Whether the customer has their answer. */
  final: boolean
  failureCode: TransferFailureCode | null
  fundingSource: FundingSource | null
  /** The address of a send on chain. */
  destination: { id: string; label: string; address: string } | null
  createdAt: string
  completedAt: string | null
}

/** What a view shows of the address a send went to. */
export interface DestinationRef {
  id: string
  label: string
  address: string
}

export function transferView(
  transfer: Transfer,
  destination: DestinationRef | null = null,
  /** A freeze stopped it before it went out (stoppedByFreeze). */
  stopped = false
): TransferView {
  const asset = getAsset(transfer.asset)
  const state = stopped ? 'stopped' : displayStateOf(transfer)
  const source = transfer.fundingSourceId
    ? findFundingSource(transfer.fundingSourceId)
    : null
  return {
    id: transfer.id,
    kind: transfer.kind,
    rail: transfer.rail,
    asset: {
      code: asset.code,
      name: asset.name,
      kind: asset.kind,
      scale: asset.scale,
    },
    amount: formatDecimal(transfer.amount, asset.scale),
    state,
    final: isFinalDisplayState(state),
    failureCode: failureCodeOf(transfer),
    // Field by field: only what a customer is shown of the account
    fundingSource: source
      ? {
          id: source.id,
          label: source.label,
          bankName: source.bankName,
          accountEnding: source.accountEnding,
        }
      : null,
    destination:
      destination && destination.id === transfer.destinationId
        ? {
            id: destination.id,
            label: destination.label,
            address: checksumAddress(destination.address),
          }
        : null,
    createdAt: transfer.createdAt.toISOString(),
    completedAt: transfer.completedAt?.toISOString() ?? null,
  }
}

/**
 * The views of some transfers, with the address of each send on chain
 * read in one query. Pass the snapshot the transfers were read in
 * (stoppedByFreeze).
 */
export async function transferViews(
  db: Executor,
  list: readonly Transfer[]
): Promise<TransferView[]> {
  const ids = [
    ...new Set(
      list.flatMap((transfer) =>
        transfer.destinationId ? [transfer.destinationId] : []
      )
    ),
  ]
  const destinations =
    ids.length === 0
      ? []
      : await db
          .select({
            id: withdrawalDestinations.id,
            label: withdrawalDestinations.label,
            address: withdrawalDestinations.address,
          })
          .from(withdrawalDestinations)
          .where(inArray(withdrawalDestinations.id, ids))
  const byId = new Map(destinations.map((row) => [row.id, row]))
  const stopped = await stoppedByFreeze(db, list)
  return list.map((transfer) =>
    transferView(
      transfer,
      transfer.destinationId
        ? (byId.get(transfer.destinationId) ?? null)
        : null,
      stopped.has(transfer.id)
    )
  )
}

/**
 * Whether background work can still move the transfer by itself. A
 * read route kicks a run of it while this holds (ADR 0007), so a
 * customer who is looking sees the next step without waiting for the
 * tick.
 *
 * That is a transfer under way, and a settled bank transfer inside its
 * return window: a return the bank sends is booked only by a run of
 * background work. A held or parked transfer waits for a person, and a
 * kick would do nothing.
 */
export function isMovingByItself(transfer: Transfer): boolean {
  if (transfer.state === 'settled') return transfer.nextAttemptAt !== null
  return isInFlightState(transfer.kind, transfer.state)
}

/** One transfer of a customer, or null. Another customer's is null too. */
export async function transferOfCustomer(
  db: Executor,
  customerId: string,
  transferId: string
): Promise<Transfer | null> {
  const [row] = await db
    .select()
    .from(transfers)
    .where(
      and(eq(transfers.id, transferId), eq(transfers.customerId, customerId))
    )
  return row ?? null
}

/** The name the cursors of this list carry. See src/server/http/cursor.ts. */
const LIST = 'transfers'

/** The row a cursor of this list names, or null for anything else. */
export function decodeTransferCursor(text: string): PageCursor | null {
  return decodeCursor(text, LIST)
}

export interface TransferPage {
  transfers: Transfer[]
  /** Pass it back to get the next page. Null on the last one. */
  nextCursor: string | null
}

/**
 * A customer's transfers, newest first, a page at a time. A page
 * starts after the row its cursor names, so a transfer made while
 * someone pages through the list never shifts a row onto two pages.
 */
export async function listTransfers(
  db: Executor,
  customerId: string,
  options: { limit: number; after?: PageCursor | null }
): Promise<TransferPage> {
  const { limit, after } = options
  const rows = await db
    .select()
    .from(transfers)
    .where(
      and(
        eq(transfers.customerId, customerId),
        after
          ? sql`(${transfers.createdAt}, ${transfers.id}) < (${after.at.toISOString()}::timestamptz, ${after.id}::uuid)`
          : undefined
      )
    )
    .orderBy(...newestFirst(transfers.createdAt, transfers.id))
    // One more than asked for, to learn whether there is a next page
    .limit(limit + 1)

  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return {
    transfers: page,
    nextCursor:
      rows.length > limit && last
        ? encodeCursor({ at: last.createdAt, id: last.id }, LIST)
        : null,
  }
}

/** A page of the list with what the customer is shown of each transfer. */
export function transferPageView(
  db: Db,
  customerId: string,
  options: Parameters<typeof listTransfers>[2]
): Promise<TransferPage & { views: TransferView[] }> {
  return readSnapshot(db, async (tx) => {
    const page = await listTransfers(tx, customerId, options)
    return { ...page, views: await transferViews(tx, page.transfers) }
  })
}

/**
 * The story of a transfer for its customer: the moves in the
 * transitions log that the flow has words for, oldest first. The last
 * one shown is marked as under way, or as waiting for someone, while
 * the transfer is not final.
 */
export async function transferTimeline(
  db: Executor,
  transfer: Transfer,
  shown: CustomerTransferState = displayStateOf(transfer)
): Promise<TimelineEntry[]> {
  const transitions = await timelineOf(db, TRANSFER_AGGREGATE, transfer.id)
  const describe = (transition: (typeof transitions)[number]) =>
    describeTransferMove({
      kind: transfer.kind,
      rail: transfer.rail,
      toState: transition.toState,
      reason: transition.reason,
    })
  const latest = transitions.findLast(
    (transition) => describe(transition) !== null
  )

  return toTimeline(transitions, (transition) => {
    const described = describe(transition)
    if (described === null || transition.id !== latest?.id) return described
    return toneOfLatestStep(described, shown)
  })
}

/** Where a withdrawal is until it is handed to a bank or a custodian. */
const NOT_GONE_YET: readonly TransferState[] = [
  'created',
  'held',
  'exchanging',
  'submitting',
]

/** Until when a withdrawal is not handed over, after a recovery. Or null. */
export async function waitsUntil(
  db: Executor,
  { kind, state, customerId }: Transfer
): Promise<Date | null> {
  if (kind !== 'withdrawal' || !NOT_GONE_YET.includes(state)) return null
  return recoveryHoldOf(db, customerId, getRouteRuntime().now())
}

/** One transfer as its customer's detail screen shows it. */
export interface TransferDetail {
  /** The row, for the route's own decisions. Never sent as it is. */
  transfer: Transfer
  view: TransferView
  timeline: TimelineEntry[]
  /**
   * Until when a withdrawal waits before it goes out, after a recovery. Null
   * for one in review and for one that a freeze stopped: what those wait for
   * is a decision, which has no time.
   */
  waitsUntil: Date | null
}

/**
 * One transfer of a customer with its timeline, or null when the
 * customer has none with this id.
 *
 * The row, the address it went to and its moves are read in one
 * snapshot (readSnapshot). Read one after the other, a move that
 * commits in between would show in the timeline and not in the state,
 * or the other way round, and the card would contradict its own
 * steps.
 */
export function transferDetail(
  db: Db,
  customerId: string,
  transferId: string
): Promise<TransferDetail | null> {
  return readSnapshot(db, async (tx) => {
    const transfer = await transferOfCustomer(tx, customerId, transferId)
    if (!transfer) return null
    const [view] = await transferViews(tx, [transfer])
    return {
      transfer,
      view,
      timeline: await transferTimeline(tx, transfer, view.state),
      waitsUntil:
        view.state === 'in_review' || view.state === 'stopped'
          ? null
          : await waitsUntil(tx, transfer),
    }
  })
}

/**
 * Whether a transfer has ended without happening: failed, rejected or
 * returned. The check a route gives defineRoute, so a replay of the
 * request that made the transfer answers 409 and never the stored
 * "created" (ADR 0005).
 */
export async function isTransferClosed(
  tx: Tx,
  transferId: string
): Promise<boolean> {
  const [row] = await tx
    .select({ state: transfers.state })
    .from(transfers)
    .where(eq(transfers.id, transferId))
  return row ? isClosedState(row.state) : false
}
