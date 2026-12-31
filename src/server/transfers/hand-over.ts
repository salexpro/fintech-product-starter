import 'server-only'

import { and, eq, gt, inArray, ne, or } from 'drizzle-orm'

import { wasFrozenSince } from '~domain/customers/freeze'
import {
  freezeOutcomeOf,
  TRANSFER_STATES_UNDER_WAY,
  type FreezeOutcome,
} from '~domain/customers/under-way'
import { TRANSFER_EVENTS } from '~domain/transfers/events'
import { neverHandedOver, providerMayHaveOf } from '~domain/transfers/ops-gate'
import type { TransferState } from '~domain/transfers/states'
import { TRANSFER_AGGREGATE } from '~domain/transfers/transfer'
import type { Executor } from '~server/db/client'
import { customers, outboxEvents } from '~server/db/schema'
import { timelineOf, type StateTransition } from '~server/transitions/record'

import type { Transfer } from './moves'

/**
 * Whether the bank or the custodian may have a transfer. The handlers ask it
 * before they undo one, the pages of staff to say what a freeze can still
 * stop, and the customer's own to say that nothing was sent.
 */

/** What the move to `parked` recorded of the provider, or null. */
function recordedIn(move: StateTransition | undefined): boolean | null {
  const detail = move?.detail as { providerMayHave?: unknown } | null
  return typeof detail?.providerMayHave === 'boolean'
    ? detail.providerMayHave
    : null
}

/**
 * Whether the provider may have the transfer, as its latest park says
 * (`providerMayHave`), or null when the park did not say. The resolve
 * request asks it as the detail page does, under the transfer's lock.
 */
export async function parkProviderMayHave(
  db: Executor,
  transfer: Transfer
): Promise<boolean | null> {
  if (transfer.state !== 'parked' || transfer.parkedFrom === null) return null
  const moves = await timelineOf(db, TRANSFER_AGGREGATE, transfer.id)
  return providerMayHaveOf(
    transfer,
    recordedIn(moves.findLast((move) => move.toState === 'parked'))
  )
}

/**
 * Whether an earlier park of this payout said the provider may have it,
 * as the detail page reads a park (providerMayHaveOf): it recorded so,
 * or it was parked because the tries of the payout ran out.
 */
async function anEarlierParkSaysProviderMayHave(
  db: Executor,
  transfer: Transfer
): Promise<boolean> {
  const moves = await timelineOf(db, TRANSFER_AGGREGATE, transfer.id)
  return moves.some(
    (move) =>
      move.toState === 'parked' &&
      providerMayHaveOf(
        {
          kind: transfer.kind,
          parkedFrom: move.fromState as TransferState | null,
          failureReason: move.reason,
        },
        recordedIn(move)
      ) === true
  )
}

/**
 * Whether the provider may already have this transfer from an earlier
 * hand-over: true when its event ran before (ranBefore), which is a retry,
 * or a requeue after it died (its tries before then may have reached the
 * provider, and a requeue starts the count again), or when a person resumed
 * the transfer after a park that came after a try. A deposit is parked at
 * its hand-over only after one. A payout can be parked before any try,
 * when its customer was not payable, and its parks say which it was.
 */
export async function mayBeAtProvider(
  db: Executor,
  transfer: Transfer,
  hasRunBefore: boolean
): Promise<boolean> {
  if (hasRunBefore) return true
  if (transfer.resumes === 0) return false
  return (
    transfer.kind === 'deposit' ||
    (await anEarlierParkSaysProviderMayHave(db, transfer))
  )
}

/**
 * Of these records, the ones whose hand-over to a provider has run and has
 * not ended. It may have reached the provider, or be doing so now.
 */
export async function handOversThatRan(
  db: Executor,
  aggregateType: string,
  handOver: readonly string[],
  ids: readonly string[]
): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const rows = await db
    .selectDistinct({ id: outboxEvents.aggregateId })
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateType, aggregateType),
        inArray(outboxEvents.aggregateId, [...ids]),
        inArray(outboxEvents.type, [...handOver]),
        ne(outboxEvents.status, 'done'),
        or(gt(outboxEvents.attempts, 0), gt(outboxEvents.requeues, 0))
      )
    )
  return new Set(rows.map(({ id }) => id))
}

/** Whether the bank or the custodian may have a transfer that is under way. */
async function mayHaveLeft(
  db: Executor,
  transfer: Transfer,
  hasRun: boolean
): Promise<boolean> {
  switch (transfer.state) {
    // Only a deposit goes to the bank from here. A withdrawal is screened
    case 'created':
      return (
        transfer.kind === 'deposit' &&
        (await mayBeAtProvider(db, transfer, hasRun))
      )
    case 'submitting':
      return mayBeAtProvider(db, transfer, hasRun)
    case 'parked':
      return (
        transfer.parkedFrom === 'submitting' &&
        !neverHandedOver({
          transfer,
          providerMayHave: await parkProviderMayHave(db, transfer),
        })
      )
    default:
      return false
  }
}

/** What a freeze does to each of these transfers, all of them under way. */
export async function freezeOutcomesOf(
  db: Executor,
  list: readonly Transfer[]
): Promise<FreezeOutcome[]> {
  const ran = await handOversThatRan(
    db,
    TRANSFER_AGGREGATE,
    [TRANSFER_EVENTS.created, TRANSFER_EVENTS.cleared],
    list.map(({ id }) => id)
  )
  const outcomes: FreezeOutcome[] = []
  for (const transfer of list) {
    const { id, kind, rail, state, parkedFrom } = transfer
    outcomes.push(
      freezeOutcomeOf({
        type: 'transfer',
        kind,
        rail,
        state,
        parkedFrom,
        mayHaveLeft: await mayHaveLeft(db, transfer, ran.has(id)),
      })
    )
  }
  return outcomes
}

const UNDER_WAY: readonly TransferState[] = TRANSFER_STATES_UNDER_WAY

/**
 * Of these transfers, the withdrawals that a freeze stopped before they went
 * out, by id. They stay stopped after the account goes on, until a person
 * decides (whyItStops). One that an earlier try may have sent is not among
 * them, because nobody knows that it was not.
 *
 * Read the transfers and ask this in one snapshot: a payout that goes out
 * between the two, right before the freeze, would count as never sent.
 */
export async function stoppedByFreeze(
  db: Executor,
  list: readonly Transfer[]
): Promise<ReadonlySet<string>> {
  const waiting = list.filter(
    ({ kind, state }) => kind === 'withdrawal' && UNDER_WAY.includes(state)
  )
  if (waiting.length === 0) return new Set()
  const people = await db
    .select({
      id: customers.id,
      status: customers.status,
      freezes: customers.freezes,
    })
    .from(customers)
    .where(
      inArray(customers.id, [
        ...new Set(waiting.map(({ customerId }) => customerId)),
      ])
    )
  const byId = new Map(people.map((customer) => [customer.id, customer]))
  const frozen = waiting.filter((transfer) => {
    const customer = byId.get(transfer.customerId)
    return (
      customer !== undefined &&
      (customer.status !== 'active' || wasFrozenSince(transfer, customer))
    )
  })
  const outcomes = await freezeOutcomesOf(db, frozen)
  return new Set(
    frozen
      .filter((_, index) => outcomes[index].effect === 'stops')
      .map(({ id }) => id)
  )
}
