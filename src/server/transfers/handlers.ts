import 'server-only'

import {
  screeningEventPayload,
  screeningEventType,
} from '~domain/compliance/screening'
import {
  DEFAULT_MAX_ATTEMPTS,
  NotYetError,
  ranBefore,
} from '~domain/outbox/events'
import { statusDueAttempt, TRANSFER_EVENTS } from '~domain/transfers/events'
import { providerMayHaveOf } from '~domain/transfers/ops-gate'
import { reasonFromProvider, TRANSFER_REASONS } from '~domain/transfers/reasons'
import {
  MAX_STATUS_CHECKS,
  statusCheckDelaySeconds,
} from '~domain/transfers/schedule'
import { isWatchedState, type TransferState } from '~domain/transfers/states'
import { TRANSFER_AGGREGATE } from '~domain/transfers/transfer'
import { screen } from '~server/compliance/screening'
import { whyItStops } from '~server/customers/standing'
import { writeAudit } from '~server/audit/write'
import type { Tx } from '~server/db/client'
import { getRouteRuntime } from '~server/http/runtime'
import { isInTigerBeetle } from '~server/ledger/choice'
import { LedgerAheadError } from '~server/ledger/errors'
import type {
  HandlerOptions,
  HandlerRegistry,
  OutboxEvent,
  OutboxHandler,
} from '~server/outbox/handlers'
import {
  classifyProviderError,
  PROVIDER_ERROR_CODES,
} from '~server/providers/errors'
import { providerKey } from '~server/providers/key'
import { recoveryHoldOf } from '~server/recovery/hold'
import { timelineOf } from '~server/transitions/record'
import { onTravelRuleDue } from '~server/travel-rule/handler'
import {
  isTravelRuleSatisfied,
  otherRecipientOf,
} from '~server/travel-rule/store'

import {
  answerWasReadable,
  askAgainLater,
  keepAskingUnreadable,
  failTransfer,
  initiatedJournal,
  isUndone,
  lockTransfer,
  moveTransfer,
  parkTransfer,
  returnTransfer,
  secondsAfter,
  settleTransfer,
  type Transfer,
} from './moves'
import { clearScreened, stopIfAddressRemoved, whyNotPaidOut } from './clear'
import { isDestinationRemoved } from './destinations'
import { providerOf } from './provider'

/**
 * The outbox handlers that move a transfer along. Each one follows the
 * same steps:
 *
 * 1. Lock the transfer's row. The drain already holds the lock of the
 *    aggregate, and the row lock also keeps out code that is not a
 *    handler, such as the status sweeper.
 * 2. Return quietly when the transfer has moved past the step. An
 *    event can be delivered again, and a second delivery changes
 *    nothing.
 * 3. Ask the state machine before anything is done.
 * 4. Call the provider with the idempotency key of the step, made from
 *    the transfer and the step and never from the event
 *    (handOverKey, providerKey). A step can run under more than one
 *    event: a retry, a requeue, or a parked transfer a person resumes
 *    under a fresh event. Each reaches the same outside record, so the
 *    provider acts once. An error that is worth another try is
 *    thrown, so the outbox retries
 *    with a growing wait and the transfer stays where it is. On the
 *    outbox's last attempt the transfer is parked instead, so a person
 *    sees it and the event does not die. That holds for the calls to
 *    the bank and the custodian. Screening is the exception: a
 *    withdrawal whose screening is down on every attempt has its
 *    `transfer.created` event die, and stays `created` with its money
 *    locked until a person requeues the event. The status sweeper
 *    counts it as stuck. An error that is final ends the transfer,
 *    with its journals undone in the same transaction, unless an
 *    earlier try may have reached the bank or the custodian
 *    (mayBeAtProvider). Then the transfer is parked too.
 */

/** The app's clock, the one a test moves. Providers are handed its reading. */
const clock = () => getRouteRuntime().now()

/** What a transfer handler knows of the run it is in. */
interface HandlerRun {
  /**
   * The attempts the outbox makes at this event before it marks it
   * dead: the maximum the handler was registered with, read from the
   * registry (registerTransferHandlers).
   */
  maxAttempts: number
}

/** A transfer handler, which also gets the run it is in. */
type TransferHandler = (
  tx: Tx,
  event: OutboxEvent,
  run: HandlerRun
) => Promise<void>

/**
 * Whether this run of the event is the last one the outbox makes. A
 * handler that would throw on it parks its transfer instead.
 */
const isLastAttempt = (event: OutboxEvent, run: HandlerRun) =>
  event.attempt >= run.maxAttempts

/**
 * The retry lane. A provider call failed in a way worth another try:
 * throw, and the outbox tries again with a growing wait while the
 * transfer stays where it is. On the last attempt, park the transfer
 * for a person instead. The customer keeps seeing "processing", and
 * nothing is undone, because the provider may still act on the call.
 *
 * A payout parked here may be with the provider: any try of the payout
 * may have reached it (`submitting`), and a status check is about one
 * it took (`submitted`). The park says so in `providerMayHave`, so a
 * person asks the provider before failing it.
 */
async function retryOrPark(
  tx: Tx,
  transfer: Transfer,
  event: OutboxEvent,
  run: HandlerRun,
  error: unknown
): Promise<void> {
  if (!isLastAttempt(event, run)) throw error
  const failure = classifyProviderError(error)
  const payoutAtProvider =
    transfer.kind === 'withdrawal' &&
    (transfer.state === 'submitting' || transfer.state === 'submitted')
  await parkTransfer(tx, transfer, {
    now: clock(),
    reason: TRANSFER_REASONS.provider_retries_exhausted,
    detail: {
      code: failure.code,
      message: failure.message,
      attempts: event.attempt,
      ...(payoutAtProvider ? { providerMayHave: true } : {}),
    },
  })
}

/**
 * Whether an earlier park of this payout said the provider may have it,
 * as the detail page reads a park (providerMayHaveOf): it recorded so,
 * or it was parked because the tries of the payout ran out.
 */
async function anEarlierParkSaysProviderMayHave(
  tx: Tx,
  transfer: Transfer
): Promise<boolean> {
  const moves = await timelineOf(tx, TRANSFER_AGGREGATE, transfer.id)
  return moves.some((move) => {
    if (move.toState !== 'parked') return false
    const detail = move.detail as { providerMayHave?: unknown } | null
    const recorded =
      typeof detail?.providerMayHave === 'boolean'
        ? detail.providerMayHave
        : null
    return (
      providerMayHaveOf(
        {
          kind: transfer.kind,
          parkedFrom: move.fromState as TransferState | null,
          failureReason: move.reason,
        },
        recorded
      ) === true
    )
  })
}

/**
 * Whether the provider may already have this transfer from an earlier
 * hand-over: true when its event ran before (ranBefore), which is a retry,
 * or a requeue after it died (its tries before then may have reached the
 * provider, and a requeue starts the count again), or when a person resumed
 * the transfer after a park that came after a try. A deposit is parked at
 * its hand-over only after one. A payout can be parked before any try,
 * when its customer was not payable, and its parks say which it was.
 *
 * The page of a customer asks it too, of a transfer that waits for its
 * hand-over, to say what a freeze can still stop.
 */
export async function mayBeAtProvider(
  tx: Tx,
  transfer: Transfer,
  hasRunBefore: boolean
): Promise<boolean> {
  if (hasRunBefore) return true
  if (transfer.resumes === 0) return false
  return (
    transfer.kind === 'deposit' ||
    (await anEarlierParkSaysProviderMayHave(tx, transfer))
  )
}

/** The transfer of an event, locked. An event without one is a bug, and is retried. */
async function lockedTransferOf(tx: Tx, event: OutboxEvent): Promise<Transfer> {
  const transfer = await lockTransfer(tx, event.aggregateId)
  if (!transfer) {
    throw new Error(`There is no transfer ${event.aggregateId}`)
  }
  return transfer
}

/**
 * The idempotency key of a transfer's hand-over to its provider:
 * `deposit:<id>` or `payout:<id>`. It names the transfer and the step,
 * not the event that runs it, so a deposit or a payout reaches the
 * provider's same record under every event that runs it.
 */
export const handOverKey = (transfer: Transfer): string =>
  providerKey(transfer.kind === 'deposit' ? 'deposit' : 'payout', transfer.id)

/**
 * Hands a transfer to its provider: a deposit that was just created,
 * or a withdrawal that was cleared. The key of the step is the
 * idempotency key (handOverKey), so the provider takes the transfer
 * once however often, and under whichever event, this runs.
 *
 * A refusal ends the transfer only when no earlier try can have
 * reached the provider. A provider that honours the key answers a
 * repeat as it did the first time, so it never refuses what it took.
 * One that does not may refuse a retry of a payout it made, and giving
 * the money back then would pay it twice. So a refusal on a retry
 * parks the transfer, and a person asks the provider.
 */
async function submitToProvider(
  tx: Tx,
  transfer: Transfer,
  event: OutboxEvent,
  run: HandlerRun
): Promise<void> {
  const now = clock()
  const provider = await providerOf(tx, transfer)
  let reference: string
  try {
    ;({ reference } = await provider.submit({
      key: handOverKey(transfer),
      now,
    }))
  } catch (error) {
    const failure = classifyProviderError(error)
    if (failure.retryable) {
      return retryOrPark(tx, transfer, event, run, error)
    }
    if (await mayBeAtProvider(tx, transfer, ranBefore(event))) {
      await parkTransfer(tx, transfer, {
        now,
        reason: TRANSFER_REASONS.refused_on_retry,
        detail: {
          code: failure.code,
          message: failure.message,
          attempts: event.attempt,
          ...(transfer.kind === 'withdrawal' ? { providerMayHave: true } : {}),
        },
      })
      return
    }
    await failTransfer(tx, transfer, {
      to: 'failed',
      reason: failure.code,
      detail: { message: failure.message },
      now,
    })
    return
  }

  await moveTransfer(tx, transfer, {
    to: 'submitted',
    // The provider has the deposit: it shows as pending from here on
    journals: transfer.kind === 'deposit' ? [initiatedJournal(transfer)] : [],
    changes: {
      providerReference: reference,
      nextAttemptAt: secondsAfter(now, statusCheckDelaySeconds(0)),
    },
  })
}

/**
 * Asks whether a new withdrawal may go out. Clear moves it on
 * (clearScreened): a bank payout to the bank, a send to its Travel Rule
 * record. A hold stops it here, and it waits for the event that says a
 * person has decided.
 *
 * When the customer named another person as the recipient of a send,
 * screening is given that name too. It is not stored with the check.
 */
async function screenWithdrawal(
  tx: Tx,
  transfer: Transfer,
  event: OutboxEvent
): Promise<void> {
  const requestId =
    typeof event.payload.requestId === 'string'
      ? event.payload.requestId
      : undefined
  const decision = await screen(
    tx,
    {
      subject: { type: TRANSFER_AGGREGATE, id: transfer.id },
      customerId: transfer.customerId,
      direction: 'out',
      asset: transfer.asset as 'USD' | 'ACUSD',
      amount: transfer.amount,
      counterparty: (await providerOf(tx, transfer)).counterparty,
      recipientName: await otherRecipientOf(tx, transfer),
    },
    { actor: { type: 'system' }, requestId }
  )

  if (decision.outcome === 'hold') {
    // The reason is kept in the log for staff. The customer is told
    // only that the transfer is in review.
    await moveTransfer(tx, transfer, {
      to: 'held',
      reason: decision.reason,
      detail: { holdId: decision.holdId },
      requestId,
      changes: { holdId: decision.holdId },
    })
    return
  }
  await clearScreened(tx, transfer, { requestId })
}

/**
 * `transfer.created`: a deposit goes to the provider, a withdrawal to
 * screening.
 *
 * The bank is not asked for a deposit of an account that was frozen: that
 * would take money from the customer's bank for somebody who is in the
 * account. One that an earlier try may have handed over goes on. The bank
 * answers as it did then, and the money stays in the account.
 */
export const onTransferCreated: TransferHandler = async (tx, event, run) => {
  const transfer = await lockedTransferOf(tx, event)
  if (transfer.state !== 'created') return
  if (transfer.kind === 'deposit') {
    // A deposit that was only refused has posted nothing, so there is nothing
    // to give back twice, and the bank may take it now
    if (ranBefore(event) && (await isUndone(tx, transfer))) {
      return endAsLostRunDid(tx, transfer)
    }
    if (
      (await whyItStops(tx, transfer)) !== null &&
      !(await mayBeAtProvider(tx, transfer, ranBefore(event)))
    ) {
      await failTransfer(tx, transfer, {
        to: 'failed',
        reason: TRANSFER_REASONS.account_frozen,
        now: clock(),
      })
      return
    }
    await submitToProvider(tx, transfer, event, run)
  } else {
    await screenWithdrawal(tx, transfer, event)
  }
}

/**
 * `transfer.cleared`: the payout of a withdrawal goes to the provider.
 *
 * The customer may have stopped being payable since the withdrawal was
 * cleared: somebody froze the account, or a person resumed a payout
 * without looking at the customer. So it is asked again here, and held
 * until the provider has answered (whyNotPaidOut): a freeze that comes
 * now waits for the call, or the call is not made. A customer who is not
 * payable is not
 * paid: the payout is parked again and nothing goes to the provider. It
 * is never failed. This may be a retry, and the provider may have taken
 * the payout on an earlier try, so only a person can end it. The park
 * says so in `providerMayHave` (mayBeAtProvider). A payout resumed
 * after a park that came before any try (the customer was already not
 * payable) is still one the provider never had. A person who sees it
 * true asks the provider under the payout's key before choosing
 * between settling and failing.
 *
 * A send goes out only with a satisfied Travel Rule record, whichever
 * way it came here: this is the one place that hands a payout over, so
 * a transfer resumed from a park cannot go around `exchanging`. One
 * without such a record is parked the same way.
 *
 * The customer may also have removed the address since, while the send
 * was parked. A send the custodian cannot have is then stopped and its
 * money given back. One it may have is parked, as above. A bank payout
 * goes to an account that cannot be removed.
 *
 * For a day after somebody got back into the account the payout waits. It
 * goes out by itself then: whoever recovered may well be who asked for it,
 * and who did not has been told by mail (src/server/recovery).
 *
 * A run that was lost may have given the money back, because the provider
 * refused. Then this one ends the transfer too, and asks the provider for
 * nothing (leftByLostRun).
 */
export const onTransferCleared: TransferHandler = async (tx, event, run) => {
  const transfer = await lockedTransferOf(tx, event)
  if (transfer.kind !== 'withdrawal' || transfer.state !== 'submitting') return
  // Asked first, since neither the customer nor the address may change from
  // here until the provider has answered. What it says counts further down
  const blocked = await whyNotPaidOut(tx, transfer)
  const undone = ranBefore(event) && (await isUndone(tx, transfer))
  if (
    transfer.destinationId !== null &&
    (await isDestinationRemoved(tx, transfer.destinationId))
  ) {
    if (!undone && (await mayBeAtProvider(tx, transfer, ranBefore(event)))) {
      await parkTransfer(tx, transfer, {
        now: clock(),
        reason: TRANSFER_REASONS.destination_removed,
        detail: { providerMayHave: true },
      })
    } else {
      await stopIfAddressRemoved(tx, transfer)
    }
    return
  }
  if (undone) {
    await failTransfer(tx, transfer, {
      to: 'failed',
      reason: PROVIDER_ERROR_CODES.rejected,
      now: clock(),
    })
    return
  }
  if (
    transfer.rail === 'chain' &&
    !(await isTravelRuleSatisfied(tx, transfer.id))
  ) {
    await parkTransfer(tx, transfer, {
      now: clock(),
      reason: TRANSFER_REASONS.travel_rule_not_satisfied,
      detail: {
        providerMayHave: await mayBeAtProvider(tx, transfer, ranBefore(event)),
      },
    })
    return
  }
  if (blocked !== null) {
    await parkTransfer(tx, transfer, {
      now: clock(),
      reason: TRANSFER_REASONS.customer_not_payable,
      detail: {
        because: blocked,
        providerMayHave: await mayBeAtProvider(tx, transfer, ranBefore(event)),
      },
    })
    return
  }
  // After a recovery nothing leaves for a day, and what was on its way waits
  // for it to end. The customer is held (whyNotPaidOut), so nobody gets back
  // into the account between this answer and the call
  const holdUntil = await recoveryHoldOf(tx, transfer.customerId, clock())
  if (holdUntil !== null) {
    throw new NotYetError(holdUntil, 'Nothing leaves so soon after a recovery')
  }
  await submitToProvider(tx, transfer, event, run)
}

/**
 * The held transfer a screening decision is for, locked, or null when
 * the transfer is no longer held. A decision can arrive more than once,
 * and the other decision may have run first: either way there is
 * nothing left to do.
 *
 * The state is read before the payload. A decision for a transfer that
 * is no longer held changes nothing, whatever it carries, so a payload
 * that cannot be read must not make its event die: a dead event would
 * hold back every later event of the transfer, its status checks
 * among them. For a transfer that is still held, a payload that cannot
 * be read, or a decision for another hold than the one that stopped
 * it, is a bug on one side of the seam, and throws.
 */
async function heldTransferOf(
  tx: Tx,
  event: OutboxEvent
): Promise<{ transfer: Transfer; holdId: string } | null> {
  const transfer = await lockedTransferOf(tx, event)
  if (transfer.state !== 'held') return null
  const { holdId } = screeningEventPayload(event.payload)
  if (transfer.holdId !== holdId) {
    throw new Error(
      `Transfer ${transfer.id} is held by another hold than ${holdId}`
    )
  }
  return { transfer, holdId }
}

/** A person let a held withdrawal go ahead: on, as if screening cleared it. */
export async function onScreeningReleased(
  tx: Tx,
  event: OutboxEvent
): Promise<void> {
  const held = await heldTransferOf(tx, event)
  if (!held) return
  await clearScreened(tx, held.transfer, {
    reason: TRANSFER_REASONS.screening_released,
    detail: { holdId: held.holdId },
  })
}

/** A person refused a held withdrawal: it ends, and the lock is undone. */
export async function onScreeningRejected(
  tx: Tx,
  event: OutboxEvent
): Promise<void> {
  const held = await heldTransferOf(tx, event)
  if (!held) return
  await failTransfer(tx, held.transfer, {
    to: 'rejected',
    reason: TRANSFER_REASONS.screening_rejected,
    detail: { holdId: held.holdId },
    now: clock(),
  })
}

/** The provider's own words about a return or failure, for staff. */
const providerDetail = (providerReason: string | null) =>
  providerReason === null ? undefined : { providerReason }

/**
 * `transfer.status_due`: asks the provider where the transfer stands
 * and acts on the answer.
 *
 * - Still pending: nothing changes, and the sweeper asks again later.
 *   After MAX_STATUS_CHECKS the transfer is parked.
 * - Settled: the journal is posted and the transfer is settled.
 * - Returned or failed: what was posted is undone and the transfer
 *   ends. The provider's reason is mapped to a code of the product
 *   first (reasonFromProvider), and its own words go in the detail.
 *
 * A settled bank transfer is asked about until its return window
 * closes, because a bank can send it back. The sweeper keeps that
 * watch and ends it. A check the provider could not answer, on the
 * outbox's last attempt, is asked again later (askAgainLater), so the
 * window never closes on a check that went unanswered.
 */
export const onStatusDue: TransferHandler = async (tx, event, run) => {
  const attempt = statusDueAttempt(event.payload)
  const transfer = await lockedTransferOf(tx, event)
  if (!isWatchedState(transfer.kind, transfer.state)) return
  const now = clock()
  const settled = transfer.state === 'settled'
  if (!transfer.providerReference) {
    // A settled transfer the provider never had, such as a payout a
    // person settled from a park, has nobody to ask
    if (settled) return
    throw new Error(`Transfer ${transfer.id} has no provider reference`)
  }

  const provider = await providerOf(tx, transfer)
  let status
  try {
    status = await provider.status(transfer.providerReference, now)
  } catch (error) {
    const failure = classifyProviderError(error)
    if (failure.retryable && settled && isLastAttempt(event, run)) {
      // Down for every try of this check. The money stays where it is,
      // and the check for a return comes again later.
      await askAgainLater(tx, transfer, now)
      return
    }
    if (failure.retryable) {
      return retryOrPark(tx, transfer, event, run, error)
    }
    // The provider cannot say where the transfer stands, and will not
    // be able to later. Undoing it on a guess could undo a transfer
    // that went through, so a person looks. A settled transfer stays
    // settled, and the watch for a return goes on: it is flagged and
    // counted as stuck for as long as the answers stay unreadable.
    if (settled) {
      await keepAskingUnreadable(tx, transfer, now, {
        code: failure.code,
        message: failure.message,
      })
    } else {
      await parkTransfer(tx, transfer, {
        now,
        reason: TRANSFER_REASONS.status_unreadable,
        detail: { code: failure.code, message: failure.message },
      })
    }
    return
  }

  switch (status.status) {
    case 'pending': {
      if (settled) return answerWasReadable(tx, transfer)
      if (attempt >= MAX_STATUS_CHECKS) {
        await parkTransfer(tx, transfer, {
          now,
          reason: TRANSFER_REASONS.status_checks_exhausted,
          detail: { checks: attempt },
        })
      } else if (
        transfer.kind === 'deposit' &&
        transfer.state === 'submitted'
      ) {
        await moveTransfer(tx, transfer, { to: 'pending' })
      }
      return
    }
    case 'settled': {
      // Still settled: nothing to do. The sweeper keeps the watch.
      if (settled) await answerWasReadable(tx, transfer)
      else await settleTransfer(tx, transfer, now)
      return
    }
    case 'returned': {
      const { reason, providerReason } = reasonFromProvider(
        'returned',
        status.reason
      )
      await returnTransfer(tx, transfer, {
        reason,
        detail: providerDetail(providerReason),
        now,
      })
      return
    }
    case 'failed': {
      if (settled) {
        // A provider that calls a settled transfer failed has
        // contradicted itself. Nothing is undone on that, and the
        // watch for a return goes on, flagged like an unreadable one.
        await keepAskingUnreadable(tx, transfer, now, {
          code: 'PROVIDER_CONTRADICTION',
          message: 'The provider called a settled transfer failed',
        })
        return
      }
      const { reason, providerReason } = reasonFromProvider(
        'failed',
        status.reason
      )
      await failTransfer(tx, transfer, {
        to: 'failed',
        reason,
        detail: providerDetail(providerReason),
        now,
      })
    }
  }
}

/**
 * `transfer.screening.decided`: a person decided the hold of a held
 * withdrawal. The payload says which way, and the transfer goes on to
 * the payout or ends with its lock undone.
 */
export const onScreeningDecided: OutboxHandler = async (tx, event) => {
  // The state first, as in heldTransferOf: a transfer that is no
  // longer held has nothing to decide, whatever the payload holds
  const transfer = await lockedTransferOf(tx, event)
  if (transfer.state !== 'held') return
  const { resolution } = screeningEventPayload(event.payload)
  return resolution === 'released'
    ? onScreeningReleased(tx, event)
    : onScreeningRejected(tx, event)
}

/**
 * The decision on a screening hold, by event type: one type for both
 * decisions, with the resolution in the payload.
 */
export const screeningHandlers: Readonly<Record<string, OutboxHandler>> = {
  [screeningEventType(TRANSFER_AGGREGATE)]: onScreeningDecided,
}

/** The handlers of a transfer, by event type. */
export const transferHandlers: Readonly<Record<string, TransferHandler>> = {
  [TRANSFER_EVENTS.created]: onTransferCreated,
  [TRANSFER_EVENTS.cleared]: onTransferCleared,
  [TRANSFER_EVENTS.status_due]: onStatusDue,
  [TRANSFER_EVENTS.travel_rule_due]: onTravelRuleDue,
  ...screeningHandlers,
}

/**
 * Ends a transfer that the ledger shows as undone, by a run that was lost. A
 * settled one can only have been sent back.
 *
 * The provider may say something else by now, and then its money is not where
 * the transfer says. So a high severity audit row tells staff, with what this
 * run would have posted.
 */
async function endAsLostRunDid(
  tx: Tx,
  transfer: Transfer,
  wanted: readonly string[] = []
): Promise<void> {
  const now = clock()
  const { state } =
    transfer.state === 'settled'
      ? await returnTransfer(tx, transfer, {
          reason: TRANSFER_REASONS.returned_by_bank,
          now,
        })
      : await failTransfer(tx, transfer, {
          to: 'failed',
          reason: TRANSFER_REASONS.ended_by_lost_run,
          now,
        })
  await writeAudit(tx, {
    actor: { type: 'system' },
    action: 'transfers.transfer.ended_by_lost_run',
    entity: { type: 'transfer', id: transfer.id },
    severity: 'high',
    trigger: 'system',
    before: { state: transfer.state },
    after: { state, wanted },
  })
}

/**
 * Runs a step again, after a run that may have been lost with the ledger in
 * TigerBeetle. That run may have ended the transfer and given the money back.
 *
 * Mostly this one hears the same and ends it too, with the reason. But the
 * bank may no longer know the transfer, or say something else, and screening
 * may hold it now. No other decision can land then, and only background work
 * could make the first one again. So when this run leaves the transfer where
 * it was, and the money is back, it ends here.
 */
async function runAgain(
  tx: Tx,
  event: OutboxEvent,
  step: (tx: Tx) => Promise<void>
): Promise<void> {
  const { state } = await lockedTransferOf(tx, event)
  let refused: LedgerAheadError | undefined
  try {
    // In a savepoint, so that nothing stays of a decision the ledger refused
    await tx.transaction(step)
  } catch (error) {
    if (!(error instanceof LedgerAheadError)) throw error
    refused = error
  }
  const transfer = await lockedTransferOf(tx, event)
  // Only a person takes a transfer out of `parked`
  const isLeft = transfer.state === state && state !== 'parked'
  if (isLeft && (await isUndone(tx, transfer))) {
    return endAsLostRunDid(tx, transfer, refused?.wanted)
  }
  if (refused) throw refused
}

/**
 * Adds the transfer handlers to a registry. The app's is in
 * outbox/handlers.ts. `options` applies to every one of them, as
 * `register` takes it. Each handler reads its own maximum of attempts
 * back from the registry, so it parks its transfer on the attempt the
 * outbox really makes last.
 */
export function registerTransferHandlers(
  registry: HandlerRegistry,
  options: HandlerOptions = {}
): HandlerRegistry {
  for (const [type, handle] of Object.entries(transferHandlers)) {
    registry.register(
      type,
      (tx, event) => {
        const run = {
          maxAttempts:
            registry.optionsOf(type).maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
        }
        return isInTigerBeetle() && ranBefore(event)
          ? runAgain(tx, event, (step) => handle(step, event, run))
          : handle(tx, event, run)
      },
      options
    )
  }
  return registry
}
