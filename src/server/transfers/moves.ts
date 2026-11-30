import 'server-only'

import { and, eq, inArray } from 'drizzle-orm'

import type { AuditActorType } from '~domain/audit/types'
import type { Journal } from '~domain/ledger/journal'
import {
  depositInitiated,
  depositSettled,
  withdrawalLocked,
  withdrawalSettled,
  type Template,
} from '~domain/ledger/templates'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import { RETURN_WATCH_INTERVAL_SECONDS } from '~domain/transfers/schedule'
import { machineFor, type TransferState } from '~domain/transfers/states'
import { TRANSFER_AGGREGATE } from '~domain/transfers/transfer'
import { writeAudit } from '~server/audit/write'
import type { Tx } from '~server/db/client'
import { ledgerJournals, transfers } from '~server/db/schema'
import { InsufficientFundsError } from '~server/ledger/errors'
import { post } from '~server/ledger/post'
import { recordTransition } from '~server/transitions/record'

/**
 * The moves of a transfer. Every change of state goes through
 * moveTransfer: the state machine is asked first, the row and its
 * entry in the transitions log are written together, and the journals
 * that go with the move are posted in the same transaction.
 *
 * Every function here takes the row as its caller locked it with
 * lockTransfer, and returns the row as it now is.
 */
export type Transfer = typeof transfers.$inferSelect

/** Who or what makes a move. Background work is `{ type: 'system' }`. */
export interface MoveActor {
  type: AuditActorType
  id?: string
}

export const SYSTEM_ACTOR: MoveActor = { type: 'system' }

/** Locks a transfer until the transaction ends, and returns it. */
export async function lockTransfer(
  tx: Tx,
  transferId: string
): Promise<Transfer | null> {
  const [row] = await tx
    .select()
    .from(transfers)
    .where(eq(transfers.id, transferId))
    .for('update')
  return row ?? null
}

/**
 * A wait from `now` on the app's clock. The sweeper compares
 * `next_attempt_at` with the same clock (SweepContext.now), so a test
 * that moves the app's clock makes the wait due with it.
 */
export const secondsAfter = (now: Date, seconds: number): Date =>
  new Date(now.getTime() + seconds * 1000)

/** The columns that can change together with the state. */
export interface MoveChanges {
  providerReference?: string
  failureReason?: string | null
  /** The screening hold that stopped a withdrawal. */
  holdId?: string
  /** When to ask the provider next, on the app's clock. Null stops the asking. */
  nextAttemptAt?: Date | null
  completedAt?: Date | null
}

export interface MoveInput {
  to: TransferState
  /** Why, as a reason code. It goes in the transitions log. */
  reason?: string | null
  /** Facts about this one move, for staff. Never shown to a customer. */
  detail?: Record<string, unknown>
  actor?: MoveActor
  requestId?: string
  changes?: MoveChanges
}

/**
 * Moves a transfer to another state. Throws InvalidTransitionError for
 * a move its machine does not allow, before anything is written.
 */
export async function moveTransfer(
  tx: Tx,
  transfer: Transfer,
  input: MoveInput
): Promise<Transfer> {
  machineFor(transfer.kind).assertTransition(transfer.state, input.to)
  const { changes = {} } = input

  // Each column by name, and only the ones this move changes
  const [moved] = await tx
    .update(transfers)
    .set({
      state: input.to,
      ...(changes.providerReference !== undefined && {
        providerReference: changes.providerReference,
      }),
      ...(changes.failureReason !== undefined && {
        failureReason: changes.failureReason,
      }),
      ...(changes.holdId !== undefined && { holdId: changes.holdId }),
      ...(changes.nextAttemptAt !== undefined && {
        nextAttemptAt: changes.nextAttemptAt,
      }),
      ...(changes.completedAt !== undefined && {
        completedAt: changes.completedAt,
      }),
    })
    .where(eq(transfers.id, transfer.id))
    .returning()

  await recordTransition(tx, {
    aggregateType: TRANSFER_AGGREGATE,
    aggregateId: transfer.id,
    from: transfer.state,
    to: input.to,
    reason: input.reason ?? null,
    detail: input.detail,
    actor: input.actor ?? SYSTEM_ACTOR,
    requestId: input.requestId,
  })
  return moved
}

const depositOf = (transfer: Transfer) => ({
  transferId: transfer.id,
  customerId: transfer.customerId,
  amount: transfer.amount,
})

const withdrawalOf = (transfer: Transfer) => ({
  transferId: transfer.id,
  customerId: transfer.customerId,
  asset: transfer.asset as 'USD' | 'ACUSD',
  amount: transfer.amount,
})

/** The journal that sets the amount of a new withdrawal aside. */
export const lockJournal = (transfer: Transfer): Journal =>
  withdrawalLocked(withdrawalOf(transfer))

/** The journal a deposit posts once the provider has taken it. */
export const initiatedJournal = (transfer: Transfer): Journal =>
  depositInitiated(depositOf(transfer))

const settledJournal = (transfer: Transfer): Journal =>
  transfer.kind === 'deposit'
    ? depositSettled(depositOf(transfer))
    : withdrawalSettled(withdrawalOf(transfer))

/** One journal a transfer posts on its way, and the one that undoes it. */
interface Step {
  kind: string
  revert: () => Journal
}

/** The journals of a transfer, in the order it posts them. */
function stepsOf(transfer: Transfer): Step[] {
  const step = <Input>(template: Template<Input>, input: Input): Step => ({
    kind: template.kind,
    revert: () => template.revert(input),
  })
  if (transfer.kind === 'deposit') {
    const deposit = depositOf(transfer)
    return [step(depositInitiated, deposit), step(depositSettled, deposit)]
  }
  const withdrawal = withdrawalOf(transfer)
  return [
    step(withdrawalLocked, withdrawal),
    step(withdrawalSettled, withdrawal),
  ]
}

/**
 * The journals that undo what a transfer has posted, last one first.
 *
 * What was posted is read from the ledger, not guessed from the state.
 * A parked transfer may have been parked at any step, and the ledger
 * is the one place that knows which journals are in. A journal that
 * was already undone is listed again here, and posting its revert a
 * second time is a replay that moves nothing.
 */
async function revertJournals(tx: Tx, transfer: Transfer): Promise<Journal[]> {
  const steps = stepsOf(transfer)
  const posted = await tx
    .select({ kind: ledgerJournals.kind })
    .from(ledgerJournals)
    .where(
      and(
        eq(ledgerJournals.reference, transfer.id),
        inArray(
          ledgerJournals.kind,
          steps.map((step) => step.kind)
        )
      )
    )
  const kinds = new Set(posted.map((row) => row.kind))
  return steps
    .filter((step) => kinds.has(step.kind))
    .reverse()
    .map((step) => step.revert())
}

/**
 * Undoes everything the transfer has posted, or nothing at all: the
 * journals go in one savepoint, so a refusal of the second takes the
 * first back with it.
 */
async function revertPosted(tx: Tx, transfer: Transfer): Promise<void> {
  const journals = await revertJournals(tx, transfer)
  if (journals.length === 0) return
  await tx.transaction(async (savepoint) => {
    for (const journal of journals) await post(savepoint, journal)
  })
}

/**
 * The provider says the money arrived, or left. The journal is posted
 * and the transfer is settled. A bank transfer is then still asked
 * about for a while, because a bank can send it back.
 */
export async function settleTransfer(
  tx: Tx,
  transfer: Transfer,
  now: Date
): Promise<Transfer> {
  machineFor(transfer.kind).assertTransition(transfer.state, 'settled')
  await post(tx, settledJournal(transfer))
  return moveTransfer(tx, transfer, {
    to: 'settled',
    changes: {
      completedAt: now,
      nextAttemptAt:
        transfer.rail === 'bank'
          ? secondsAfter(now, RETURN_WATCH_INTERVAL_SECONDS)
          : null,
    },
  })
}

/**
 * Ends the asking about a transfer and leaves its state as it is. For
 * a settled bank transfer once the time a bank could still send it
 * back has passed. It is not a move, so the transitions log gets no
 * entry.
 */
export async function stopAsking(tx: Tx, transfer: Transfer): Promise<void> {
  await tx
    .update(transfers)
    .set({ nextAttemptAt: null })
    .where(eq(transfers.id, transfer.id))
}

/**
 * The provider says the transfer will not happen, or a person refused
 * it. What it had posted is undone, last journal first, and the
 * transfer ends as `failed` or `rejected`.
 */
export async function failTransfer(
  tx: Tx,
  transfer: Transfer,
  input: {
    to: 'failed' | 'rejected'
    reason: string
    detail?: Record<string, unknown>
    now: Date
  }
): Promise<Transfer> {
  machineFor(transfer.kind).assertTransition(transfer.state, input.to)
  await revertPosted(tx, transfer)
  return moveTransfer(tx, transfer, {
    to: input.to,
    reason: input.reason,
    detail: input.detail,
    changes: {
      failureReason: input.reason,
      completedAt: input.now,
      nextAttemptAt: null,
    },
  })
}

/**
 * Parks a transfer for a person. Nothing is undone: a parked transfer
 * keeps what it had set aside, because nobody knows yet how it ends.
 * It writes an audit row as well, since a parked transfer is work for
 * someone.
 */
export async function parkTransfer(
  tx: Tx,
  transfer: Transfer,
  input: { reason: string; detail?: Record<string, unknown> }
): Promise<Transfer> {
  const parked = await moveTransfer(tx, transfer, {
    to: 'parked',
    reason: input.reason,
    detail: input.detail,
    changes: { failureReason: input.reason, nextAttemptAt: null },
  })
  await writeAudit(tx, {
    actor: SYSTEM_ACTOR,
    action: 'transfers.transfer.parked',
    entity: { type: 'transfer', id: transfer.id },
    severity: 'high',
    trigger: 'system',
    before: { state: transfer.state },
    after: { state: 'parked', reason: input.reason },
  })
  return parked
}

/**
 * The bank sent the transfer back. What it had posted is undone and
 * the transfer ends as `returned`.
 *
 * One case cannot be undone. A deposit that had settled put money in
 * the customer's available balance, and the customer may have spent
 * it. The ledger then refuses the reversal, because a customer balance
 * never goes below zero. The transfer is parked with a reason of its
 * own, the ledger stays as it was, and a person decides what happens.
 */
export async function returnTransfer(
  tx: Tx,
  transfer: Transfer,
  input: { reason: string; detail?: Record<string, unknown>; now: Date }
): Promise<Transfer> {
  machineFor(transfer.kind).assertTransition(transfer.state, 'returned')
  try {
    await revertPosted(tx, transfer)
  } catch (error) {
    const lateDeposit =
      transfer.kind === 'deposit' && transfer.state === 'settled'
    if (!(error instanceof InsufficientFundsError) || !lateDeposit) throw error
    return parkTransfer(tx, transfer, {
      reason: TRANSFER_REASONS.late_return_uncovered,
      detail: {
        ...input.detail,
        returnReason: input.reason,
        account: error.account,
        bucket: error.bucket,
      },
    })
  }
  return moveTransfer(tx, transfer, {
    to: 'returned',
    reason: input.reason,
    detail: input.detail,
    changes: {
      failureReason: input.reason,
      completedAt: input.now,
      nextAttemptAt: null,
    },
  })
}
