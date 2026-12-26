import 'server-only'

import { eq } from 'drizzle-orm'

import type { ParkReason } from '~domain/approvals/policy'
import type { ApprovedRequest } from '~domain/approvals/request'
import type { AuditActorType } from '~domain/audit/types'
import type { Journal } from '~domain/ledger/journal'
import { InvalidTransitionError } from '~domain/shared/state-machine'
import {
  depositInitiated,
  depositSettled,
  withdrawalLocked,
  withdrawalSettled,
  type Template,
} from '~domain/ledger/templates'
import {
  announcementEvent,
  transferEventTypeOf,
} from '~domain/integrations/webhooks'
import type { OutboxEventInput } from '~domain/outbox/events'
import {
  transferClearedEvent,
  transferCreatedEvent,
} from '~domain/transfers/events'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import {
  nextReturnCheckAt,
  returnCheckDelaySeconds,
} from '~domain/transfers/schedule'
import {
  machineFor,
  parkedExits,
  type TransferState,
} from '~domain/transfers/states'
import { TRANSFER_AGGREGATE } from '~domain/transfers/transfer'
import { writeAudit } from '~server/audit/write'
import { lockCustomerMoney } from '~server/customers/customers'
import { holdStanding } from '~server/customers/standing'
import type { Tx } from '~server/db/client'
import { transfers } from '~server/db/schema'
import { getRouteRuntime } from '~server/http/runtime'
import { InsufficientFundsError } from '~server/ledger/errors'
import type { RecordRef } from '~server/ledger/port'
import { leftByLostRun, post, posted } from '~server/ledger/post'
import { append } from '~server/outbox/append'
import { recordTransition } from '~server/transitions/record'
import { endRecord } from '~server/travel-rule/store'

import { returnWindowSeconds } from './return-window'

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
  /** When it settled. Set once, by settleTransfer, and kept after a return. */
  settledAt?: Date
  /** The count of status checks, set back to zero when a person resumes it. */
  attempt?: number
  /** How often a person sent it back from `parked`. */
  resumes?: number
  /** When it parked, on the app's clock. Set by parkTransfer. */
  parkedAt?: Date
  /** The freezes of its customer, when a person sends it on. */
  customerFreezes?: number
}

export interface MoveInput {
  to: TransferState
  /** What the move posts, in one call. None for one that moves no money. */
  journals?: readonly Journal[]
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
 *
 * Every move is posted, with no journals when it moves no money. A move
 * rules out the others that were possible from the same state, and some of
 * those do move money. With the ledger outside this transaction, one of them
 * can be on its way there from a run that was lost. The post is what keeps
 * it from landing after this move (LedgerPort.post).
 *
 * A move to `parked` remembers the state it came from in
 * `parked_from`, and a move out of `parked` clears it. Where a parked
 * transfer may go is unparkTransfer's to check.
 *
 * A move to a state a customer sees as an end (settled, failed or
 * returned) also tells the systems listening (announcementEvent): in
 * this transaction, so they are told if and only if the move happened.
 */
export async function moveTransfer(
  tx: Tx,
  transfer: Transfer,
  input: MoveInput
): Promise<Transfer> {
  machineFor(transfer.kind).assertTransition(transfer.state, input.to)
  const { changes = {}, journals = [] } = input
  // A deposit that settles or comes back changes what may leave. A
  // withdrawal asked for at this moment reads the deposits and the balance
  // before it or after it, and never one of each
  if (transfer.kind === 'deposit' && journals.length > 0) {
    await lockCustomerMoney(tx, transfer.customerId)
  }
  await post(tx, aboutOf(transfer), ...journals)
  const parkedFrom =
    input.to === 'parked'
      ? transfer.state
      : transfer.state === 'parked'
        ? null
        : undefined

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
      ...(changes.settledAt !== undefined && {
        settledAt: changes.settledAt,
      }),
      ...(changes.attempt !== undefined && { attempt: changes.attempt }),
      ...(changes.resumes !== undefined && { resumes: changes.resumes }),
      ...(changes.parkedAt !== undefined && { parkedAt: changes.parkedAt }),
      ...(changes.customerFreezes !== undefined && {
        customerFreezes: changes.customerFreezes,
      }),
      ...(parkedFrom !== undefined && { parkedFrom }),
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

  if (moved.rail === 'chain' && changes.completedAt) {
    // The send has ended, so its Travel Rule record does too
    await endRecord(tx, moved.id, changes.completedAt)
  }

  const told = transferEventTypeOf(moved)
  if (told) {
    // Dated by the app's clock at the move, the clock a test or the
    // demo world moves, not by when the outbox row was written
    const at = getRouteRuntime().now()
    await append(tx, announcementEvent(moved.id, told, at))
  }
  return moved
}

/** What the posts of a transfer are about. */
export const aboutOf = ({ id }: Transfer): RecordRef => ({
  type: 'transfer',
  id,
})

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

/**
 * Who made an ending move and why, when it is a person and not
 * background work. Background work leaves it out.
 */
export type PersonMove = Pick<
  MoveInput,
  'actor' | 'reason' | 'detail' | 'requestId'
>

/** One journal a transfer posts on its way, and the one that undoes it. */
interface Step {
  journal: Journal
  revert: () => Journal
}

/** The journals of a transfer, in the order it posts them. */
function stepsOf(transfer: Transfer): Step[] {
  const step = <Input>(template: Template<Input>, input: Input): Step => ({
    journal: template(input),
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
 * The steps of a transfer that are in the ledger. With the ledger outside
 * this transaction, that takes over a step of a run that was lost.
 */
const postedOf = (tx: Tx, transfer: Transfer) =>
  posted(
    tx,
    aboutOf(transfer),
    ...stepsOf(transfer).map(({ journal }) => journal)
  )

/**
 * Whether a run that was lost has undone this transfer (leftByLostRun). Its
 * other steps are named too, or one of them would stand in the way.
 */
export async function isUndone(tx: Tx, transfer: Transfer): Promise<boolean> {
  const steps = stepsOf(transfer)
  const left = await leftByLostRun(
    tx,
    aboutOf(transfer),
    ...steps.map(({ journal }) => journal),
    ...steps.map(({ revert }) => revert())
  )
  return left.some(({ reverses }) => reverses !== undefined)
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
  const found = await postedOf(tx, transfer)
  const kinds = new Set(found.map((journal) => journal.kind))
  return steps
    .filter((step) => kinds.has(step.journal.kind))
    .reverse()
    .map((step) => step.revert())
}

/**
 * The provider says the money arrived, or left. The journal is posted
 * and the transfer is settled. A bank transfer is then still asked
 * about until its return window closes, because a bank can send it
 * back (nextReturnCheckAt).
 */
export async function settleTransfer(
  tx: Tx,
  transfer: Transfer,
  now: Date,
  move: PersonMove = {}
): Promise<Transfer> {
  return moveTransfer(tx, transfer, {
    ...move,
    to: 'settled',
    journals: [settledJournal(transfer)],
    changes: {
      completedAt: now,
      settledAt: now,
      // A transfer the provider never had, such as a payout a person
      // settled from a park, has nobody to ask about a return
      nextAttemptAt: transfer.providerReference
        ? nextReturnCheckAt({
            settledAt: now,
            now,
            windowSeconds: returnWindowSeconds(transfer.rail),
          })
        : null,
    },
  })
}

/**
 * A settled transfer's provider gave an answer the app cannot read: an
 * error that will not pass, or a contradiction such as `failed` for a
 * transfer that settled. The watch for a return never ends on that,
 * because a return the bank sends later would not be booked and the
 * customer would keep money the bank took back.
 *
 * The state stays as it is, so there is no move. The transfer is marked
 * with STATUS_UNREADABLE in `failure_reason` (which a settled transfer
 * does not otherwise have), so the status sweeper counts it as stuck for
 * as long as its answers stay unreadable. The first time, a high
 * severity audit row says so. The watch goes on at its own pace: the
 * checks the sweeper queues, and, when the last one of the window was
 * unreadable, a later one (askAgainLater).
 */
export async function keepAskingUnreadable(
  tx: Tx,
  transfer: Transfer,
  now: Date,
  detail: Record<string, unknown>
): Promise<void> {
  if (transfer.failureReason !== TRANSFER_REASONS.status_unreadable) {
    await tx
      .update(transfers)
      .set({ failureReason: TRANSFER_REASONS.status_unreadable })
      .where(eq(transfers.id, transfer.id))
    await writeAudit(tx, {
      actor: SYSTEM_ACTOR,
      action: 'transfers.transfer.status_unreadable',
      entity: { type: 'transfer', id: transfer.id },
      severity: 'high',
      trigger: 'system',
      before: { state: transfer.state },
      after: { state: transfer.state, reason: 'STATUS_UNREADABLE', ...detail },
    })
  }
  await askAgainLater(tx, transfer, now)
}

/** A settled transfer's provider gave a readable answer: it is no longer flagged. */
export async function answerWasReadable(
  tx: Tx,
  transfer: Transfer
): Promise<void> {
  if (transfer.failureReason !== TRANSFER_REASONS.status_unreadable) return
  await tx
    .update(transfers)
    .set({ failureReason: null })
    .where(eq(transfers.id, transfer.id))
}

/**
 * Asks about a settled bank transfer again, at the next time of its
 * watch, when the provider could not answer a check for a return. A
 * check the provider did not answer does not count: if it was the last
 * one of the window, the window waits for an answer. So a return the
 * bank sent within the window is booked, however long the bank was
 * down. The sweeper ends the watch once a check is answered after the
 * window closed.
 */
export async function askAgainLater(
  tx: Tx,
  transfer: Transfer,
  now: Date
): Promise<void> {
  if (transfer.nextAttemptAt !== null || transfer.completedAt === null) return
  const since = Math.max(0, now.getTime() - transfer.completedAt.getTime())
  await tx
    .update(transfers)
    .set({
      nextAttemptAt: secondsAfter(now, returnCheckDelaySeconds(since / 1000)),
    })
    .where(eq(transfers.id, transfer.id))
}

interface UndoInput {
  reason: string
  detail?: Record<string, unknown>
  now: Date
  actor?: MoveActor
  requestId?: string
}

/** Undoes what a transfer has posted, and ends it. See returnTransfer. */
async function undoTransfer(
  tx: Tx,
  transfer: Transfer,
  input: UndoInput & { to: 'failed' | 'rejected' | 'returned' }
): Promise<Transfer> {
  const { to, reason, detail, now, actor, requestId } = input
  machineFor(transfer.kind).assertTransition(transfer.state, to)
  const journals = await revertJournals(tx, transfer)
  try {
    return await moveTransfer(tx, transfer, {
      to,
      journals,
      reason,
      detail,
      actor,
      requestId,
      changes: { failureReason: reason, completedAt: now, nextAttemptAt: null },
    })
  } catch (error) {
    // Refused by the post, which comes first, so nothing of the move is there
    const spent =
      transfer.kind === 'deposit' && error instanceof InsufficientFundsError
    // A person who tries it from `parked` is told that it is still refused
    if (!spent || transfer.state === 'parked') throw error
    // Only a deposit that settled can have been spent. When the run that
    // settled it was lost, its state does not say so yet
    const settled =
      transfer.state === 'settled'
        ? transfer
        : await settleTransfer(tx, transfer, now)
    return parkTransfer(tx, settled, {
      now,
      reason: TRANSFER_REASONS.late_return_uncovered,
      detail: {
        ...detail,
        returnReason: reason,
        account: error.account,
        bucket: error.bucket,
      },
    })
  }
}

/**
 * The provider says the transfer will not happen, or a person refused
 * it. What it had posted is undone, last journal first, and the
 * transfer ends as `failed` or `rejected`.
 */
export async function failTransfer(
  tx: Tx,
  transfer: Transfer,
  input: UndoInput & { to: 'failed' | 'rejected' }
): Promise<Transfer> {
  return undoTransfer(tx, transfer, input)
}

/**
 * Parks a transfer for a person. Nothing is undone: a parked transfer
 * keeps what it had set aside, because nobody knows yet how it ends.
 * It writes an audit row as well, since a parked transfer is work for
 * someone.
 *
 * `now`, on the app's clock, is kept as `parked_at`: the parked queue
 * waits in that order. A person who moves it on leaves it as it is.
 */
export async function parkTransfer(
  tx: Tx,
  transfer: Transfer,
  input: { reason: ParkReason; detail?: Record<string, unknown>; now: Date }
): Promise<Transfer> {
  // It may have settled in a run that was lost. A person decides then too
  await postedOf(tx, transfer)
  const parked = await moveTransfer(tx, transfer, {
    to: 'parked',
    reason: input.reason,
    detail: input.detail,
    changes: {
      failureReason: input.reason,
      nextAttemptAt: null,
      parkedAt: input.now,
    },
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
  input: UndoInput
): Promise<Transfer> {
  return undoTransfer(tx, transfer, { ...input, to: 'returned' })
}

export interface UnparkInput {
  /** Where to: back to `parked_from`, or an end (parkedExits). */
  to: TransferState
  /** The member of staff who decided. */
  actor: MoveActor
  /**
   * Why, as a reason code, for a move to an end. A move back is
   * recorded as RESUMED.
   */
  reason?: string
  detail?: Record<string, unknown>
  requestId?: string
  now: Date
  /** The request this carries out, when a second person approved it. */
  approved?: ApprovedRequest
}

/**
 * Takes a parked transfer out of `parked`, as a person decided, and
 * writes an audit row at high severity.
 *
 * - **Back to `parked_from`**, to carry on where it stopped. A late return
 *   that goes back to `settled` is kept for good, and not watched any more. The count
 *   of status checks starts again from zero, so a transfer parked when
 *   its checks ran out is not parked again at once, and a watched
 *   state is asked about at the next run. Its new checks are keyed
 *   apart from the old ones (statusDueEvent).
 * - **On to an end** the person knows of: `settled` posts the
 *   settlement, `failed` and `returned` undo what was posted.
 *
 * Any other move throws InvalidTransitionError and writes nothing:
 * never further on along the path, so a withdrawal parked before
 * screening is never sent to the payout.
 *
 * A transfer sent back to a hand-over to its provider, `created` or
 * `submitting`, gets that step's event anew, and the handler calls the
 * provider under the idempotency key of the step (handOverKey). A
 * provider that took the transfer the first time answers with that
 * same record, so nothing is paid out or pulled in twice.
 */
export async function unparkTransfer(
  tx: Tx,
  transfer: Transfer,
  input: UnparkInput
): Promise<Transfer> {
  const { parkedFrom } = transfer
  if (
    transfer.state !== 'parked' ||
    parkedFrom === null ||
    !parkedExits(transfer.kind, parkedFrom).includes(input.to)
  ) {
    throw new InvalidTransitionError(
      transfer.state,
      input.to,
      machineFor(transfer.kind).name
    )
  }
  const person: PersonMove = {
    actor: input.actor,
    detail: { ...input.detail, ...input.approved },
    requestId: input.requestId,
  }

  let moved: Transfer
  if (input.to === parkedFrom) {
    moved = await resumeTransfer(tx, transfer, parkedFrom, input, person)
  } else if (input.to === 'settled') {
    moved = await settleTransfer(tx, transfer, input.now, {
      ...person,
      reason: input.reason,
    })
  } else if (input.to === 'failed') {
    moved = await failTransfer(tx, transfer, {
      ...person,
      to: 'failed',
      reason: input.reason ?? TRANSFER_REASONS.provider_failed,
      now: input.now,
    })
  } else {
    moved = await returnTransfer(tx, transfer, {
      ...person,
      reason: input.reason ?? TRANSFER_REASONS.returned_by_bank,
      now: input.now,
    })
  }

  // Another count than before means that it was taken past a freeze, which is
  // a decision about its money (letThroughAlone in src/server/approvals)
  const countIn = ({ customerFreezes }: Transfer) =>
    transfer.customerFreezes === moved.customerFreezes
      ? {}
      : { customerFreezes }
  await writeAudit(tx, {
    actor: input.actor,
    action: 'transfers.transfer.unparked',
    entity: { type: 'transfer', id: transfer.id },
    severity: 'high',
    trigger: 'api',
    requestId: input.requestId,
    before: {
      state: 'parked',
      parkedFrom,
      reason: transfer.failureReason,
      ...countIn(transfer),
    },
    after: {
      state: moved.state,
      reason: input.reason ?? null,
      ...countIn(moved),
      ...input.approved,
    },
  })
  return moved
}

/** The states a transfer is resumed to by asking its provider again. */
const RESUMED_BY_STATUS_CHECKS: readonly TransferState[] = [
  'submitted',
  'pending',
]

/**
 * The event that runs a step again, for a transfer resumed to it. A
 * step with an event of its own gets it anew, under the key of the new
 * round, so it is a new event and not a replay of the one that ran
 * before.
 */
function redriveEvent(
  transfer: Transfer,
  state: TransferState,
  resumes: number
): OutboxEventInput | null {
  if (state === 'created') {
    return transferCreatedEvent(transfer.id, {}, resumes)
  }
  if (state === 'submitting') return transferClearedEvent(transfer.id, resumes)
  return null
}

/** unparkTransfer's move back to `parked_from`. */
async function resumeTransfer(
  tx: Tx,
  transfer: Transfer,
  parkedFrom: TransferState,
  input: UnparkInput,
  person: PersonMove
): Promise<Transfer> {
  // As in parkTransfer: what the provider is asked next says how it ends
  await postedOf(tx, transfer)
  const resumes = transfer.resumes + 1
  let nextAttemptAt: Date | null = null
  if (RESUMED_BY_STATUS_CHECKS.includes(parkedFrom)) {
    // Asked about at the next run, and then as for a new transfer
    nextAttemptAt = input.now
  }
  // One that goes back to `settled` is a late return that a person accepts
  // as a loss. The bank is not asked again: it would say the same, and the
  // money would be taken after all
  //
  // The person has decided about this payment after every freeze there was.
  // Only the next one stops it again
  const { freezes } = await holdStanding(tx, transfer.customerId)
  const moved = await moveTransfer(tx, transfer, {
    ...person,
    to: parkedFrom,
    reason: TRANSFER_REASONS.resumed,
    changes: {
      failureReason: null,
      attempt: 0,
      resumes,
      nextAttemptAt,
      customerFreezes: freezes,
    },
  })
  // A hand-over runs again under a new event. The provider is asked
  // under the key of the step, so it answers with what it did the
  // first time, if it acted then, and never acts twice
  const redrive = redriveEvent(transfer, parkedFrom, resumes)
  if (redrive) await append(tx, redrive)
  return moved
}
