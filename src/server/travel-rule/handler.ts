import 'server-only'

import { eq } from 'drizzle-orm'

import { freezesWhenAskedAgain } from '~domain/transfers/events'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import { toIvms101 } from '~domain/travel-rule/ivms101'
import {
  decideTravelRule,
  exchangeCheckDelaySeconds,
  type TravelRuleMethod,
  type TravelRuleReviewReason,
} from '~domain/travel-rule/record'
import { PROVIDER_DEADLINE_MS } from '~domain/providers/kinds'
import type { Tx } from '~server/db/client'
import { customers, withdrawalDestinations } from '~server/db/schema'
import { serverEnv } from '~server/env'
import { getRouteRuntime } from '~server/http/runtime'
import type { OutboxEvent } from '~server/outbox/handlers'
import { providerKey } from '~server/providers/key'
import {
  clearForPayout,
  stopIfAddressRemoved,
  whyNotPaidOut,
} from '~server/transfers/clear'
import {
  failTransfer,
  lockTransfer,
  secondsAfter,
  type Transfer,
} from '~server/transfers/moves'

import { openReview } from './review'
import {
  lockRecord,
  moveRecord,
  partiesOf,
  type RecordMove,
  type TravelRuleRecord,
} from './store'
import { askVendor, VendorCallError } from './vendor'

/** One send with its record, both locked, as a step of the rule sees it. */
interface Step {
  tx: Tx
  transfer: Transfer
  record: TravelRuleRecord
  /** The freezes of the customer when the step was asked for. */
  customerFreezes: number
  now: Date
  /**
   * Until when the vendor may take, on the machine's clock. The calls of
   * one step share the time of one, since the transfer stays locked.
   */
  until: number
  /** What the vendor said of the address, once it did. */
  assessed?: RecordMove['changes']
}

/**
 * `transfer.travel_rule_due`: the next step of a send that waits in
 * `exchanging` for its Travel Rule record.
 *
 * - `recorded`: the address is looked up, and the rules say what the
 *   send needs (decideTravelRule). It goes on at once, its details are
 *   sent to the provider that receives it, or a person has to look.
 * - `sent`: the provider is asked for its answer.
 * - In any other state there is nothing to do: a person has it.
 *
 * The transfer is locked first and the record after it. An event that
 * comes a second time finds the send moved on and does nothing.
 *
 * A failure worth another try is thrown, and the outbox runs the event
 * again. On its last try the record goes to a person instead. The
 * transfer is not parked: nothing has reached the custodian, so ending
 * it can never pay twice. Every message goes out under one key, so the
 * provider gets it once.
 */
export async function onTravelRuleDue(
  tx: Tx,
  event: OutboxEvent,
  run: { maxAttempts: number }
): Promise<void> {
  const transfer = await lockTransfer(tx, event.aggregateId)
  if (!transfer) throw new Error(`There is no transfer ${event.aggregateId}`)
  if (transfer.state !== 'exchanging') return
  if (await stopIfAddressRemoved(tx, transfer)) return
  const record = await lockRecord(tx, transfer.id)
  if (!record) {
    throw new Error(`Transfer ${transfer.id} has no Travel Rule record`)
  }
  if (record.state !== 'recorded' && record.state !== 'sent') return

  const step: Step = {
    tx,
    transfer,
    record,
    customerFreezes:
      freezesWhenAskedAgain(event.payload) ?? transfer.customerFreezes,
    now: getRouteRuntime().now(),
    until: Date.now() + PROVIDER_DEADLINE_MS.travelRule,
  }
  try {
    await (record.state === 'recorded' ? firstStep(step) : askForAnswer(step))
  } catch (error) {
    // Only a failed call to the vendor. Each step makes its calls before
    // it writes, so nothing is half done here. Any other error is a bug,
    // and rolls everything back
    if (!(error instanceof VendorCallError)) throw error
    if (error.retryable && event.attempt < run.maxAttempts) throw error
    await openReview(tx, record, {
      reason: error.retryable ? 'EXCHANGE_UNAVAILABLE' : 'EXCHANGE_FAILED',
      now: step.now,
      changes: step.assessed,
    })
  }
}

/** The record is satisfied: the send goes on to the payout. */
async function satisfy(
  { tx, transfer, record }: Step,
  method: TravelRuleMethod,
  changes: RecordMove['changes'] = {}
): Promise<void> {
  await moveRecord(tx, record, {
    to: 'satisfied',
    detail: { method },
    changes: { ...changes, method },
  })
  await clearForPayout(tx, transfer, {
    reason: TRANSFER_REASONS.travel_rule_satisfied,
    detail: { method },
  })
}

/** Looks the address up, and does what the send needs. */
async function firstStep(step: Step): Promise<void> {
  const { tx, transfer, record, customerFreezes, now } = step
  const review = (
    reason: TravelRuleReviewReason,
    changes?: RecordMove['changes']
  ) => openReview(tx, record, { reason, now, changes })

  // Asked before anything about the customer leaves, and held until this
  // step is over: a freeze comes before it or after it, and so does a removal
  // of the address. A send from before a freeze would stop at its payout, so
  // nobody hears of the customer for its sake
  if ((await whyNotPaidOut(tx, { ...transfer, customerFreezes })) !== null) {
    return review('CUSTOMER_NOT_PAYABLE')
  }
  if (await stopIfAddressRemoved(tx, transfer)) return
  const parties = await partiesOf(tx, transfer.id)
  if (!parties?.originatorName?.trim() || !parties.recipientName?.trim()) {
    return review('ORIGINATOR_NAME_MISSING')
  }

  const [{ address }] = await tx
    .select({ address: withdrawalDestinations.address })
    .from(withdrawalDestinations)
    .where(eq(withdrawalDestinations.id, transfer.destinationId!))
  const assessment = await askVendor(step.until, (vendor) =>
    vendor.assessAddress({
      address,
      customerId: transfer.customerId,
      key: providerKey('travel-rule-address', transfer.id),
    })
  )
  // Kept also when a later call of this step fails
  step.assessed = {
    assessedHolderId: assessment.holderId,
    controlShown: assessment.controlShown,
  }
  // The list says who can be reached, and what the holder is called
  const listed =
    record.providerId === null && assessment.holderId === null
      ? []
      : await askVendor(step.until, (vendor) => vendor.counterparties())
  const assessed = {
    ...step.assessed,
    assessedHolderName:
      listed.find(({ id }) => id === assessment.holderId)?.name ?? null,
  }
  const decision = decideTravelRule({
    facts: record,
    amount: transfer.amount,
    thresholds: record,
    assessment,
    listed: listed.map(({ id }) => id),
  })
  if (decision.outcome === 'satisfied') {
    return satisfy(step, decision.method, assessed)
  }
  if (decision.outcome === 'review') return review(decision.reason, assessed)

  const [customer] = await tx
    .select({ kind: customers.kind })
    .from(customers)
    .where(eq(customers.id, transfer.customerId))
  const message = {
    ivms101: toIvms101({
      originator: {
        kind: customer.kind,
        name: parties.originatorName,
        customerId: transfer.customerId,
      },
      recipient: {
        kind: record.recipient === 'self' ? customer.kind : 'person',
        name: parties.recipientName,
        address,
      },
    }),
    transfer: {
      asset: 'ACUSD' as const,
      amount: transfer.amount,
      address,
      requestedAt: transfer.createdAt,
    },
  }
  const { reference } = await askVendor(step.until, (vendor) =>
    vendor.send({
      key: providerKey('travel-rule', transfer.id),
      counterpartyId: decision.providerId,
      message,
      now,
    })
  )
  await moveRecord(tx, record, {
    to: 'sent',
    changes: {
      ...assessed,
      providerReference: reference,
      ...answerTimes(now),
    },
  })
}

/** When a message that is with the provider is asked about, and until when. */
export const answerTimes = (now: Date) => ({
  nextAttemptAt: secondsAfter(now, exchangeCheckDelaySeconds(0)),
  answerDueAt: secondsAfter(now, serverEnv().TRAVEL_RULE_ANSWER_HOURS * 3600),
})

/** Asks the provider for its answer, and acts on it. */
async function askForAnswer(step: Step): Promise<void> {
  const { tx, transfer, record, now } = step
  const answer = await askVendor(step.until, (vendor) =>
    vendor.getExchange(record.providerReference!, now)
  )
  switch (answer.status) {
    case 'accepted':
      return satisfy(step, 'exchanged')
    case 'declined': {
      const notMatched = answer.reason === 'not_matched'
      const reason = notMatched ? 'RECIPIENT_NOT_MATCHED' : 'PROVIDER_DECLINED'
      await moveRecord(tx, record, {
        to: 'declined',
        reason,
        changes: { declineReason: reason },
      })
      await failTransfer(tx, transfer, {
        to: 'failed',
        reason: notMatched
          ? TRANSFER_REASONS.recipient_not_confirmed
          : TRANSFER_REASONS.travel_rule_declined,
        now,
      })
      return
    }
    case 'pending':
      // The question at the deadline is the last one (./sweeper.ts)
      if (record.answerDueAt && now >= record.answerDueAt) {
        await openReview(tx, record, { reason: 'NO_ANSWER', now })
      }
      return
    default:
      // An answer the port does not know. Nothing goes out on a guess
      await openReview(tx, record, { reason: 'EXCHANGE_FAILED', now })
  }
}
