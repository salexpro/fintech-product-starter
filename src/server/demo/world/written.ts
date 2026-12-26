import 'server-only'

import { sql } from 'drizzle-orm'

import type { AuditEntry } from '~domain/audit/types'
import { conversionMachine } from '~domain/conversions/conversion'
import {
  announcementEvent,
  STATE_OF_EVENT,
  transferEventTypeOf,
} from '~domain/integrations/webhooks'
import type { Journal } from '~domain/ledger/journal'
import {
  burnConfirmed,
  burnLocked,
  buyFilled,
  buyLocked,
  buyReleased,
  depositInitiated,
  depositSettled,
  mintConfirmed,
  mintLocked,
  sellFilled,
  sellLocked,
  tradeSettled,
  withdrawalLocked,
  withdrawalSettled,
} from '~domain/ledger/templates'
import { simulatedPriceAt } from '~domain/market/walk'
import { getAsset } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import { fillAmountFor } from '~domain/orders/fills'
import {
  buyLockFor,
  LIMIT_ORDER_LIFETIME_MS,
  worstPriceFor,
} from '~domain/orders/limits'
import { ORDER_REASONS, orderMachine } from '~domain/orders/order'
import type { OutboxEventInput } from '~domain/outbox/events'
import {
  checkStatement,
  statementHash,
  type LastStatement,
} from '~domain/reconciliation/statement'
import type { Json } from '~domain/shared/json'
import type { StateMachine } from '~domain/shared/state-machine'
import {
  statusDueEvent,
  transferClearedEvent,
  transferCreatedEvent,
  travelRuleDueEvent,
} from '~domain/transfers/events'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import { DEMO_BANK_RETURN_WINDOW_HOURS } from '~domain/transfers/schedule'
import { machineFor } from '~domain/transfers/states'
import { RAIL_ASSETS, TRANSFER_AGGREGATE } from '~domain/transfers/transfer'
import {
  decideTravelRule,
  TRAVEL_RULE_AGGREGATE,
  travelRuleMachine,
} from '~domain/travel-rule/record'
import { writeAudit } from '~server/audit/write'
import { screeningProviderKey } from '~server/compliance/check'
import {
  CONVERSION_AGGREGATE,
  CONVERSION_EVENTS,
} from '~server/conversions/events'
import { reservedAndSubmitted } from '~server/conversions/progress'
import type { Conversion } from '~server/conversions/store'
import type { Customer } from '~server/customers/customers'
import { legalNameOf } from '~server/customers/legal-name'
import type { Db } from '~server/db/client'
import { fillRecordId } from '~server/db/record-id'
import {
  auditLog,
  conversions,
  externalStatementLines,
  externalStatements,
  integrationEvents,
  ledgerEntries,
  ledgerJournals,
  mockProviderRecords,
  orderFills,
  orders,
  outboxEvents,
  reconSources,
  stateTransitions,
  transfers,
  travelRuleParties,
  travelRuleRecords,
} from '~server/db/schema'
import { serverEnv } from '~server/env'
import { withRouteRuntime } from '~server/http/runtime'
import { post } from '~server/ledger/post'
import { ORDER_AGGREGATE, ORDER_EVENTS } from '~server/orders/events'
import { append } from '~server/outbox/append'
import {
  brokerProvider,
  mockBrokerOrderAt,
  type MockBrokerOrder,
} from '~server/providers/broker'
import {
  issuerProvider,
  mockIssuerStatusAt,
  type MockIssuerRequest,
} from '~server/providers/issuer'
import { providerKey } from '~server/providers/key'
import { mockSettleSeconds, mockStore } from '~server/providers/mock'
import type { MockRailsTransfer } from '~server/providers/rails/mock'
import { screeningProvider } from '~server/providers/screening'
import {
  MOCK_STATEMENT_DELAY_MS,
  mockStatementsBy,
} from '~server/providers/statements/mock'
import { travelRuleProvider } from '~server/providers/travelRule'
import { storeStatement } from '~server/reconciliation/import'
import { BANK } from '~server/reconciliation/source'
import type { Destination } from '~server/transfers/destinations'
import { handOverKey } from '~server/transfers/handlers'
import {
  secondsAfter,
  SYSTEM_ACTOR,
  type MoveActor,
  type Transfer,
} from '~server/transfers/moves'
import { providerOf } from '~server/transfers/provider'
import {
  recordTransition,
  type TransitionInput,
} from '~server/transitions/record'
import { namesDeleteAfter } from '~server/travel-rule/store'

import { neverFillingLimit } from './cast'
import { datedTx, type World } from './drive'
import { HeldRows } from './held-rows'
import type { DatedAct, PastAct, PastPerson } from './past'

/**
 * What happened in the world and is over, written at once and not played:
 * the three months before its last days, and Jordan's last afternoon.
 *
 * Played, its 64 records make about 26,000 round trips: each goes through
 * the outbox, and background work runs again every time the clock moves.
 * At 5 ms each that is two minutes, and the reset has fifty seconds. So
 * this works out what the flows would have left, act by act, and writes it
 * with one INSERT for each table and one for each journal, in fewer than
 * two hundred.
 *
 * As much of it as can be comes from the flows themselves:
 *
 * - **The logs, the outbox and the mock providers** go through the
 *   functions the flows call, with a transaction that holds their rows
 *   back (HeldRows). Every transfer, order and conversion is handed to its
 *   provider's mock, and the mock says how it ended.
 * - **The money** is posted by the ledger, in one call of post() and in
 *   the order things happened, with a journal of the flows' own templates
 *   for each step. A balance that would go below zero stops the build.
 * - **The bank's statements** are worked out from what the mock bank and
 *   the mock broker were handed, never from the ledger, and pass the
 *   importer's checks. Nothing is matched here: the first run of
 *   background work after this compares all of it for real.
 *
 * Written by hand are the records as they ended, and which rows go with
 * which step. written.integration.test.ts plays one of each act through
 * the real flows and compares every row of every table, so a change to a
 * flow that this does not know fails there.
 */
export async function writeActs(
  world: World,
  input: {
    acts: readonly DatedAct[]
    people: Readonly<Record<PastPerson, Customer>>
    /** Jordan's own wallet, which every send of the past went to. */
    wallet: Destination
  }
): Promise<void> {
  const pen = new Pen()
  await withRouteRuntime(
    { mockProviderDb: pen.held.tx as unknown as Db },
    async () => {
      for (const { who, at, act } of input.acts) {
        const by = { customer: input.people[who], at }
        switch (act.do) {
          case 'deposit':
          case 'withdraw':
          case 'send':
            await writeTransfer(world, pen, by, act, input.wallet)
            break
          case 'order':
            await writeOrder(pen, by, act)
            break
          case 'mint':
          case 'burn':
            await writeConversion(pen, by, act)
        }
      }
    }
  )
  await pen.held.write(world.tx, RECORDS)
  await postAll(world, pen.journals)
}

/** The tables of the records, each after the ones its rows point at. */
const RECORDS = [
  transfers,
  travelRuleRecords,
  travelRuleParties,
  orders,
  orderFills,
  conversions,
  stateTransitions,
  auditLog,
  outboxEvents,
  integrationEvents,
  mockProviderRecords,
]

/** Who did something, and when. */
interface By {
  customer: Customer
  at: Date
}

const actorOf = ({ customer }: By): MoveActor => ({
  type: 'user',
  id: customer.userId,
})

/** How long after it was placed a limit order of the past was cancelled. */
const CANCELLED_AFTER_SECONDS = 2 * 3600 + 23 * 60 + 17

/**
 * When background work ran for something that was asked at `at`: right
 * after the request, once its provider was through with it, and the last
 * time there was anything to do about it.
 */
export function runsOf(at: Date, act: PastAct) {
  const sent = secondsAfter(at, 1)
  const done = secondsAfter(sent, Math.max(mockSettleSeconds(), 5) + 4)
  const last = () => {
    switch (act.do) {
      case 'deposit':
      case 'withdraw':
        // The bank could still send it back for a while. The last question
        // about that comes when the while is over
        return secondsAfter(done, DEMO_BANK_RETURN_WINDOW_HOURS * 3600 + 40)
      case 'order':
        if (act.ends === 'expired') {
          return secondsAfter(at, LIMIT_ORDER_LIFETIME_MS / 1000 + 40)
        }
        return act.ends === 'cancelled'
          ? secondsAfter(at, CANCELLED_AFTER_SECONDS + 1)
          : done
      default:
        return done
    }
  }
  return { sent, done, last: last() }
}

/** Writes down what happened, step by step, at the moment it is moved to. */
class Pen {
  readonly held = new HeldRows()
  readonly journals: { at: Date; journal: Journal }[] = []

  moveTo(at: Date): void {
    this.held.at = at
  }

  post(...journals: readonly Journal[]): void {
    const { at } = this.held
    this.journals.push(...journals.map((journal) => ({ at, journal })))
  }

  async audit(entry: AuditEntry): Promise<void> {
    await writeAudit(this.held.tx, entry)
  }

  /**
   * An event, handled at its first try. The run that appended it handles
   * it too, but for the event of a request: that one waits for `handledAt`.
   */
  async event(
    input: OutboxEventInput,
    handledAt: Date = this.held.at
  ): Promise<{ eventId: string }> {
    const { eventId } = await append(this.held.tx, input)
    Object.assign(this.held.of(outboxEvents).at(-1)!.row, {
      status: 'done',
      attempts: 1,
      processedAt: handledAt,
    })
    return { eventId }
  }

  /** The way of one record through its state machine, a row for each step. */
  steps<State extends string>(
    machine: StateMachine<State>,
    type: string,
    id: string
  ) {
    let from: State | null = null
    return async (
      to: State,
      move: Partial<Pick<TransitionInput, 'actor' | 'reason' | 'detail'>> = {}
    ) => {
      if (from !== null) machine.assertTransition(from, to)
      await recordTransition(this.held.tx, {
        aggregateType: type,
        aggregateId: id,
        from,
        to,
        actor: SYSTEM_ACTOR,
        ...move,
      })
      from = to
    }
  }

  /** What the mock that was called last keeps of the call. */
  lastMockRecord<Data>(): Data {
    return this.held.of(mockProviderRecords).at(-1)!.row.data as Data
  }
}

/**
 * A deposit, a withdrawal to a bank account, or a send of ACUSD to the
 * customer's own wallet (docs/flows/deposit.md and withdrawal.md).
 */
async function writeTransfer(
  world: World,
  pen: Pen,
  by: By,
  act: Extract<PastAct, { do: 'deposit' | 'withdraw' | 'send' }>,
  wallet: Destination
): Promise<void> {
  const { customer, at } = by
  const { sent, done, last } = runsOf(at, act)
  const { amount } = act
  const kind = act.do === 'deposit' ? 'deposit' : 'withdrawal'
  const rail = act.do === 'send' ? 'chain' : 'bank'
  const asset = RAIL_ASSETS[rail]
  const isReturned = act.do === 'deposit' && act.ends === 'returned'
  // For a return, which only a bank sends
  const isWatched = rail === 'bank' && !isReturned

  const transfer: Transfer = {
    id: crypto.randomUUID(),
    customerId: customer.id,
    kind,
    rail,
    asset,
    amount,
    state: isReturned ? 'returned' : 'settled',
    attempt: isWatched ? 2 : 1,
    parkedFrom: null,
    resumes: 0,
    customerFreezes: 0,
    parkedAt: null,
    nextAttemptAt: null,
    providerReference: null,
    failureReason: isReturned ? TRANSFER_REASONS.returned_by_bank : null,
    holdId: null,
    fundingSourceId: act.do === 'send' ? null : act.account,
    destinationId: act.do === 'send' ? wallet.id : null,
    idempotencyKey: null,
    // Made, and changed by every step and every question after that
    version: { deposit: 4, withdraw: 5, send: 6 }[act.do] + Number(isWatched),
    createdAt: at,
    updatedAt: isWatched ? last : done,
    completedAt: done,
    settledAt: isReturned ? null : done,
  }
  const { id } = transfer
  const money = { transferId: id, customerId: customer.id, asset, amount }
  const step = pen.steps(machineFor(kind), TRANSFER_AGGREGATE, id)

  // The customer asks. What a withdrawal takes is set aside at once
  pen.moveTo(at)
  const rule =
    act.do === 'send'
      ? await openTravelRule(world, pen, { by, transfer, wallet, sent })
      : null
  await step('created', { actor: actorOf(by) })
  await pen.audit({
    actor: actorOf(by),
    action: 'transfers.transfer.created',
    entity: { type: 'transfer', id },
    severity: kind === 'withdrawal' ? 'medium' : 'low',
    trigger: 'api',
    after: {
      kind,
      rail,
      asset,
      amount: formatDecimal(amount, getAsset(asset).scale),
      fundingSourceId: transfer.fundingSourceId,
      destinationId: transfer.destinationId,
    },
  })
  await pen.event(transferCreatedEvent(id), sent)
  if (kind === 'withdrawal') pen.post(withdrawalLocked(money))

  // It is screened, when it goes out, and handed to its provider
  pen.moveTo(sent)
  const provider = await providerOf(world.tx, transfer)
  if (kind === 'withdrawal') {
    const subject = { type: TRANSFER_AGGREGATE, id } as const
    const { outcome } = await screeningProvider.get().screen({
      key: screeningProviderKey(subject),
      subject,
      customerId: customer.id,
      direction: 'out',
      asset,
      amount,
      counterparty: provider.counterparty,
    })
    if (outcome !== 'clear') {
      throw new Error(`Screening holds a withdrawal of the past: ${amount}`)
    }
    if (rule) {
      await step('exchanging')
      await pen.event(travelRuleDueEvent(id, 0))
      await rule.satisfy()
    }
    await step(
      'submitting',
      rule
        ? {
            reason: TRANSFER_REASONS.travel_rule_satisfied,
            detail: { method: rule.method },
          }
        : {}
    )
    await pen.event(transferClearedEvent(id))
  }
  const key = handOverKey(transfer)
  const { reference } = await provider.submit({ key, now: sent })
  transfer.providerReference = reference
  const { outcome } = pen.lastMockRecord<{ outcome: string | null }>()
  if (outcome !== (isReturned ? 'returned' : null)) {
    throw new Error(`A transfer of the past ends otherwise: ${outcome}`)
  }
  await step('submitted')
  if (kind === 'deposit') pen.post(depositInitiated(money))

  // The provider is asked, and is through with it
  pen.moveTo(done)
  await pen.event(statusDueEvent(id, 1))
  if (isReturned) {
    await step('returned', { reason: transfer.failureReason })
    pen.post(depositInitiated.revert(money))
  } else {
    await step('settled')
    pen.post((kind === 'deposit' ? depositSettled : withdrawalSettled)(money))
  }
  const type = transferEventTypeOf(transfer)!
  const { eventId } = await pen.event(announcementEvent(id, type, done))
  pen.held.add(integrationEvents, {
    id: eventId,
    type,
    transferId: id,
    customerId: customer.id,
    state: STATE_OF_EVENT[type],
    amount,
    asset,
    occurredAt: done,
  })
  pen.held.add(transfers, transfer)

  if (isWatched) {
    pen.moveTo(last)
    await pen.event(statusDueEvent(id, 2))
  }
}

/**
 * The Travel Rule record of a send to the customer's own wallet, as it
 * ended: such a send meets the rule at the first look
 * (docs/flows/travel-rule.md).
 */
async function openTravelRule(
  world: World,
  pen: Pen,
  send: { by: By; transfer: Transfer; wallet: Destination; sent: Date }
) {
  const { by, transfer, wallet, sent } = send
  const { customer, at } = by
  const { heldBy, providerId, providerName, recipient, address } = wallet
  if (heldBy === null || recipient !== 'self') {
    throw new Error('The sends of the past go to a wallet of the customer')
  }
  const units = (whole: number) =>
    BigInt(whole) * 10n ** BigInt(getAsset('ACUSD').scale)
  const env = serverEnv()
  const thresholds = {
    exchangeFrom: units(env.TRAVEL_RULE_EXCHANGE_FROM),
    controlFrom: units(env.TRAVEL_RULE_CONTROL_FROM),
  }
  const assessment = await travelRuleProvider.get().assessAddress({
    address,
    customerId: customer.id,
    key: providerKey('travel-rule-address', transfer.id),
  })
  const facts = { heldBy, providerId, recipient }
  const decision = decideTravelRule({
    facts,
    amount: transfer.amount,
    thresholds,
    assessment,
    listed: [],
  })
  if (decision.outcome !== 'satisfied') {
    throw new Error('A send of the past would wait for the Travel Rule')
  }
  const { method } = decision
  const name = await legalNameOf(world.tx, customer)

  pen.held.add(travelRuleRecords, {
    transferId: transfer.id,
    customerId: customer.id,
    state: 'satisfied',
    ...facts,
    providerName,
    ...thresholds,
    assessedHolderId: assessment.holderId,
    controlShown: assessment.controlShown,
    method,
    version: 2,
    createdAt: at,
    updatedAt: sent,
  })
  pen.held.add(travelRuleParties, {
    transferId: transfer.id,
    originatorName: name,
    recipientName: name,
    deleteAfter: namesDeleteAfter(transfer.completedAt!),
  })
  const step = pen.steps(travelRuleMachine, TRAVEL_RULE_AGGREGATE, transfer.id)
  await step('recorded')
  return { method, satisfy: () => step('satisfied', { detail: { method } }) }
}

/** An order for shares, at the price of its moment (docs/flows/orders.md). */
async function writeOrder(
  pen: Pen,
  by: By,
  act: Extract<PastAct, { do: 'order' }>
): Promise<void> {
  const { customer } = by
  const { side, symbol, quantity, ends } = act
  const limitPrice =
    ends === 'filled' ? (act.limitPrice ?? null) : neverFillingLimit(symbol)
  const type = limitPrice === null ? 'market' : 'limit'
  const at = type === 'market' ? whenItFills(by.at, act) : by.at
  const { sent, done, last: endedAt } = runsOf(at, act)
  const quotePrice = simulatedPriceAt(symbol, at)
  const worstPrice = worstPriceFor({ side, type, quotePrice, limitPrice })
  const lockedAmount =
    side === 'buy' ? buyLockFor({ symbol, quantity, price: worstPrice }) : 0n
  const expiresAt =
    type === 'limit' ? new Date(at.getTime() + LIMIT_ORDER_LIFETIME_MS) : null
  const cancelRequestedAt =
    ends === 'cancelled' ? secondsAfter(endedAt, -1) : null

  const id = crypto.randomUUID()
  const step = pen.steps(orderMachine, ORDER_AGGREGATE, id)
  const event = (
    eventType: string,
    key: string,
    payload: Record<string, unknown> = {},
    handledAt?: Date
  ) =>
    pen.event(
      {
        aggregateType: ORDER_AGGREGATE,
        aggregateId: id,
        type: eventType,
        key,
        payload: { orderId: id, ...payload },
      },
      handledAt
    )
  const poll = (attempt: number) =>
    event(ORDER_EVENTS.poll, `attempt:${attempt}`, { attempt })
  const audit = (
    entry: Pick<AuditEntry, 'action' | 'before' | 'after'>,
    isAsked = false
  ) =>
    pen.audit({
      actor: isAsked ? actorOf(by) : SYSTEM_ACTOR,
      trigger: isAsked ? 'api' : 'system',
      entity: { type: 'order', id },
      ...entry,
    })

  // The customer places it, and what it can take at most is set aside
  pen.moveTo(at)
  await step('created', {
    actor: actorOf(by),
    detail: { symbol, side, type },
  })
  await audit(
    {
      action: 'orders.order.placed',
      after: {
        symbol,
        side,
        type,
        quantity,
        limitPrice,
        quotePrice,
        worstPrice,
        lockedAmount,
      },
    },
    true
  )
  await event(ORDER_EVENTS.created, 'created', {}, sent)
  const asked = { orderId: id, customerId: customer.id, symbol, quantity }
  pen.post(
    side === 'buy'
      ? buyLocked({ ...asked, amount: lockedAmount })
      : sellLocked(asked)
  )

  // The broker takes it
  pen.moveTo(sent)
  const { ref: providerRef } = await brokerProvider.get().placeOrder({
    key: providerKey('order-submit', id),
    orderId: id,
    symbol,
    side,
    type,
    quantity,
    worstPrice,
    expiresAt,
    now: sent,
  })
  const atBroker = pen.lastMockRecord<MockBrokerOrder>()
  await step('submitted', { detail: { providerRef } })
  await audit({
    action: 'orders.order.submitted',
    before: { state: 'created' },
    after: { state: 'submitted', providerRef },
  })

  // And is asked about it. One that fills has by then. The others are
  // still open, until their time runs out or they are cancelled
  pen.moveTo(done)
  await poll(1)
  if (cancelRequestedAt) {
    pen.moveTo(cancelRequestedAt)
    await audit(
      {
        action: 'orders.order.cancel_requested',
        before: { state: 'submitted' },
      },
      true
    )
    await event(ORDER_EVENTS.cancelRequested, 'cancel', {}, endedAt)
    atBroker.cancelledAt = endedAt.toISOString()
  }
  pen.moveTo(endedAt)
  if (ends === 'expired') await poll(2)

  const { status, fills } = mockBrokerOrderAt(
    providerRef,
    atBroker,
    endedAt,
    mockSettleSeconds()
  )
  if (status !== ends) {
    throw new Error(`An order of the past is ${status}, not ${ends}`)
  }
  let filledQuantity = 0n
  let filledAmount = 0n
  // One fill, or none
  for (const { fillId, price, executedAt, settlesAt, ...fill } of fills) {
    const amount = fillAmountFor({
      side,
      symbol,
      fills: [{ quantity: fill.quantity, price }],
      recorded: 0n,
    })
    const recordId = fillRecordId(id, fillId)
    pen.held.add(orderFills, {
      id: recordId,
      orderId: id,
      quantity: fill.quantity,
      price,
      amount,
      executedAt,
      settlesAt,
      createdAt: endedAt,
      providerFillId: fillId,
    })
    const filled = {
      fillId: recordId,
      customerId: customer.id,
      symbol,
      quantity: fill.quantity,
      amount,
    }
    pen.post(
      side === 'buy' ? buyFilled(filled) : sellFilled(filled),
      tradeSettled({ fillId: recordId, side, amount })
    )
    filledQuantity += fill.quantity
    filledAmount += amount
  }
  // Only a buy can have something left over: a sell filled whole
  const released = side === 'buy' ? lockedAmount - filledAmount : 0n
  if (released > 0n) pen.post(buyReleased({ ...asked, amount: released }))
  const reasonCode = {
    filled: null,
    expired: ORDER_REASONS.time_expired,
    cancelled: ORDER_REASONS.cancelled_by_customer,
  }[ends]
  await step(ends, { reason: reasonCode, detail: { released } })
  await audit({
    action: `orders.order.${ends}`,
    before: { state: 'submitted' },
    after: {
      state: ends,
      reason: reasonCode,
      filledQuantity,
      filledAmount,
      released,
    },
  })
  pen.held.add(orders, {
    id,
    customerId: customer.id,
    symbol,
    side,
    type,
    quantity,
    limitPrice,
    quotePrice,
    worstPrice,
    state: ends,
    filledQuantity,
    lockedAmount,
    filledAmount,
    attempt: ends === 'expired' ? 2 : 1,
    providerRef,
    reasonCode,
    expiresAt,
    cancelRequestedAt,
    version: ends === 'filled' ? 4 : 5,
    createdAt: at,
    updatedAt: endedAt,
  })
}

/**
 * The first moment from `at` on at which a market order fills. The broker
 * refuses one whose price has left the buffer by the time it acts. In the
 * seconds the mock usually takes no price gets that far. In minutes it can.
 */
function whenItFills(
  at: Date,
  { side, symbol }: Pick<Extract<PastAct, { do: 'order' }>, 'side' | 'symbol'>
): Date {
  for (let minutes = 0; minutes < 24 * 60; minutes += 5) {
    const asked = secondsAfter(at, minutes * 60)
    const worstPrice = worstPriceFor({
      side,
      type: 'market',
      quotePrice: simulatedPriceAt(symbol, asked),
      limitPrice: null,
    })
    const acts = secondsAfter(asked, 1 + mockSettleSeconds())
    const price = simulatedPriceAt(symbol, acts)
    if (side === 'buy' ? price <= worstPrice : price >= worstPrice) {
      return asked
    }
  }
  throw new Error(`A market order for ${symbol} does not fill for a day`)
}

/** Dollars turned into ACUSD, or back (docs/flows/conversion.md). */
async function writeConversion(
  pen: Pen,
  by: By,
  act: Extract<PastAct, { do: 'mint' | 'burn' }>
): Promise<void> {
  const { customer, at } = by
  const { sent, done } = runsOf(at, act)
  const { do: direction, usdAmount } = act
  const conversion: Conversion = {
    id: crypto.randomUUID(),
    customerId: customer.id,
    direction,
    usdAmount,
    state: 'confirmed',
    attempt: 1,
    nextAttemptAt: null,
    pollingSince: sent,
    providerRef: null,
    confirmedAt: done,
    reasonCode: null,
    customerFreezes: 0,
    idempotencyKey: null,
    version: 4,
    createdAt: at,
    updatedAt: done,
  }
  const { id } = conversion
  const money = { conversionId: id, customerId: customer.id, usdAmount }
  const step = pen.steps(conversionMachine, CONVERSION_AGGREGATE, id)
  const event = (type: string, key: string, attempt?: number) => ({
    aggregateType: CONVERSION_AGGREGATE,
    aggregateId: id,
    type,
    key,
    payload: { conversionId: id, ...(attempt && { attempt }) },
  })
  const audit = (entry: Omit<AuditEntry, 'entity'>) =>
    pen.audit({ entity: { type: 'conversion', id }, ...entry })
  const bySystem = { actor: SYSTEM_ACTOR, trigger: 'system' } as const

  // The customer asks, and what is converted is set aside
  pen.moveTo(at)
  await step('locked', { actor: actorOf(by), detail: { direction } })
  await audit({
    actor: actorOf(by),
    trigger: 'api',
    action: 'conversions.conversion.requested',
    after: { direction, usdAmount },
  })
  await pen.event(event(CONVERSION_EVENTS.created, 'created'), sent)
  pen.post((direction === 'mint' ? mintLocked : burnLocked)(money))

  // The issuer accepts it
  pen.moveTo(sent)
  const { ref: providerRef } = await issuerProvider.get()[direction]({
    key: providerKey(direction, id),
    conversionId: id,
    usdAmount,
    now: sent,
  })
  conversion.providerRef = providerRef
  await step('submitted', { detail: { providerRef } })
  await audit({
    ...bySystem,
    action: 'conversions.conversion.submitted',
    before: { state: 'locked' },
    after: { state: 'submitted', providerRef },
  })
  pen.post(...reservedAndSubmitted(conversion))

  // The chain confirms it
  pen.moveTo(done)
  await pen.event(event(CONVERSION_EVENTS.poll, 'attempt:1', 1))
  const { status } = mockIssuerStatusAt(
    providerRef,
    pen.lastMockRecord<MockIssuerRequest>(),
    done,
    mockSettleSeconds()
  )
  if (status !== 'confirmed') {
    throw new Error(`A conversion of the past is ${status}`)
  }
  await step('confirmed')
  await audit({
    ...bySystem,
    action: 'conversions.conversion.confirmed',
    before: { state: 'submitted' },
    after: { state: 'confirmed' },
  })
  pen.post((direction === 'mint' ? mintConfirmed : burnConfirmed)(money))
  pen.held.add(conversions, conversion)
}

/**
 * The bank's statements of every day so far, for a world whose first days
 * were written: each as it came out by `until`, and past the checks of the
 * importer. The next run of background work goes on from the last one, and
 * matches the lines of all of them.
 */
export async function writeStatements(
  world: World,
  until: Date
): Promise<void> {
  const { statements, records } = mockStatementsBy(until, {
    transfers: await mockStore<MockRailsTransfer>('rails').list(),
    orders: await mockStore<MockBrokerOrder>('broker').list(),
  })
  const held = new HeldRows()
  let last: LastStatement | null = null
  for (const statement of statements) {
    const refusal = checkStatement(statement, last)
    if (refusal) {
      throw new Error(`Statement ${statement.sequence} is refused: ${refusal}`)
    }
    const { periodEnd } = statement
    held.at = secondsAfter(periodEnd, MOCK_STATEMENT_DELAY_MS / 1000 + 95)
    await storeStatement(held.tx, statement, statementHash(statement))
    last = statement
  }
  for (const { reference, idempotencyKey, data } of records) {
    held.add(mockProviderRecords, {
      kind: 'statements',
      reference,
      idempotencyKey,
      data: { ...data } as Record<string, Json>,
    })
  }
  if (last) {
    held.add(reconSources, {
      source: BANK,
      watchingSince: statements[0].periodStart,
      nextRunAt: until,
      lastSequence: last.sequence,
    })
  }
  await held.write(world.tx, [
    mockProviderRecords,
    externalStatements,
    externalStatementLines,
    reconSources,
  ])
}

/**
 * Posts the journals of the past in one call, the oldest first, each under
 * the time it was posted at.
 */
async function postAll(
  world: World,
  written: readonly { at: Date; journal: Journal }[]
): Promise<void> {
  const inOrder = written.toSorted((a, b) => a.at.getTime() - b.at.getTime())
  if (inOrder.length === 0) return
  const times = new Map(
    inOrder.map(({ at, journal }) => [journal.uniqHash, at] as const)
  )
  const tx = datedTx(world.tx, (table, row) => {
    if (table === ledgerJournals) return times.get(row.uniqHash as string)!
    if (table === ledgerEntries) {
      // An entry is as old as its journal
      return sql`(select ${ledgerJournals.postedAt} from ${ledgerJournals} where ${ledgerJournals.id} = ${row.journalId})`
    }
    return world.clock.now
  })
  // What a post is about is for the ledger in TigerBeetle, and demo mode
  // does not start with that one
  const about = { type: 'transfer', id: inOrder[0].journal.reference } as const
  await post(tx, about, ...inOrder.map(({ journal }) => journal))
}
