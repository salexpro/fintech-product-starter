import { eq } from 'drizzle-orm'

import type { Journal } from '~domain/ledger/journal'
import {
  buyFilled,
  buyLocked,
  buyReleased,
  depositInitiated,
  depositSettled,
  mintAccepted,
  mintConfirmed,
  mintLocked,
  tradeSettled,
  withdrawalLocked,
  withdrawalSettled,
} from '~domain/ledger/templates'
import { priceBand } from '~domain/market/walk'
import { buyLockFor } from '~domain/orders/limits'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import { parkedExits } from '~domain/transfers/states'
import { requestConversion } from '~server/conversions/create'
import { pollConversion, submitConversion } from '~server/conversions/progress'
import type { Db, Tx } from '~server/db/client'
import { requestRecordId } from '~server/db/record-id'
import { conversions, orderFills, orders, transfers } from '~server/db/schema'
import { placeOrder } from '~server/orders/place'
import { applyBrokerOrder, submitOrder } from '~server/orders/progress'
import { lockOrder } from '~server/orders/store'
import type { OutboxEvent } from '~server/outbox/handlers'
import { clearScreened } from '~server/transfers/clear'
import { createDeposit, createWithdrawal } from '~server/transfers/create'
import { onTransferCreated } from '~server/transfers/handlers'
import {
  failTransfer,
  lockTransfer,
  moveTransfer,
  parkTransfer,
  returnTransfer,
  settleTransfer,
  unparkTransfer,
  type Transfer,
} from '~server/transfers/moves'

/**
 * Records for a test that decides about them at random: what may be decided
 * about one as it stands, and which journals the ledger owes it. Both are
 * written down here a second time, apart from the code of the flows.
 */

export const NOW = new Date('2026-05-04T09:00:00.000Z')
const system = { type: 'system' } as const

const SHARE = 1_000_000n
const QUARTER = SHARE / 4n
const LIMIT = priceBand('NOVA').low - 1n

export const KINDS = ['deposit', 'withdrawal', 'order', 'mint'] as const
type Kind = (typeof KINDS)[number]

/** One request of a customer, and the record it makes once it is through. */
export interface Subject {
  kind: Kind
  customerId: string
  key: string
  /** In cents. An order is one share at a price of its own. */
  amount: bigint
  /** An order: how many quarters of it ever fill. All of them, or it ends. */
  quarters: number
  /** An order: how many of those the broker has told of. */
  told: number
  /** A mint: whether it fails on chain. */
  fails: boolean
  /** What was tried, and what came of it. */
  log: string[]
}

export type Step = (tx: Tx) => Promise<unknown>
type Row = Awaited<ReturnType<typeof rowOf>>

const TABLES = {
  deposit: transfers,
  withdrawal: transfers,
  order: orders,
  mint: conversions,
} as const
const NAMES = {
  deposit: 'transfers',
  withdrawal: 'transfers',
  order: 'orders',
  mint: 'conversions',
} as const

export const idOf = ({ kind, customerId, key }: Subject) =>
  requestRecordId(NAMES[kind], customerId, key)

/** The row of a record, and its state. Undefined while there is none. */
export async function rowOf(db: Db, subject: Subject) {
  const table = TABLES[subject.kind] as typeof transfers
  const [row] = await db
    .select()
    .from(table)
    .where(eq(table.id, idOf(subject)))
  return row
}

/** States after which nothing is decided about a record any more. */
const ENDS = 'failed returned rejected filled cancelled confirmed'.split(' ')

/** A transfer that settled has ended too, unless the bank takes it back. */
export const hasEnded = (row: NonNullable<Row>, isReturning: boolean) =>
  ENDS.includes(row.state) || (row.state === 'settled' && !isReturning)

/** The request of the customer. The same each time it is sent. */
export const request =
  ({ kind, customerId, key, amount }: Subject): Step =>
  (tx) => {
    const by = { customerId, idempotencyKey: key, now: NOW, actor: system }
    const bank = { fundingSourceId: 'fs_demo_checking' }
    const trigger = 'manual' as const
    switch (kind) {
      case 'deposit':
        return createDeposit(tx, { ...by, ...bank, amount })
      case 'withdrawal':
        return createWithdrawal(tx, { ...by, ...bank, amount })
      case 'mint':
        return requestConversion(tx, {
          ...by,
          trigger,
          direction: 'mint',
          usdAmount: amount,
        })
      case 'order':
        return placeOrder(tx, {
          ...by,
          trigger,
          symbol: 'NOVA',
          side: 'buy',
          type: 'limit',
          quantity: SHARE,
          limitPrice: LIMIT,
        })
    }
  }

/** What may be decided about a transfer in this state, by name. */
function transferSteps(row: Transfer): Record<string, Step> {
  // As the flows do: lock it, and do nothing when it has moved on
  const on =
    (decide: (tx: Tx, transfer: Transfer) => Promise<unknown>): Step =>
    async (tx) => {
      const transfer = (await lockTransfer(tx, row.id))!
      if (transfer.state === row.state) await decide(tx, transfer)
    }
  const park = on((tx, transfer) =>
    parkTransfer(tx, transfer, {
      reason: TRANSFER_REASONS.provider_retries_exhausted,
      now: NOW,
    })
  )
  const fail = on((tx, transfer) =>
    failTransfer(tx, transfer, {
      to: 'failed',
      reason: TRANSFER_REASONS.provider_failed,
      now: NOW,
    })
  )
  const back = on((tx, transfer) =>
    returnTransfer(tx, transfer, {
      reason: TRANSFER_REASONS.returned_by_bank,
      now: NOW,
    })
  )
  const settle = on((tx, transfer) => settleTransfer(tx, transfer, NOW))
  switch (row.state) {
    case 'created':
      return row.kind === 'withdrawal'
        ? { clear: on((tx, transfer) => clearScreened(tx, transfer, {})) }
        : {
            'hand over': (tx) =>
              onTransferCreated(tx, eventOf(row.id), { maxAttempts: 9 }),
          }
    case 'submitting':
      return {
        'hand over': on((tx, transfer) =>
          moveTransfer(tx, transfer, {
            to: 'submitted',
            changes: { providerReference: transfer.id },
          })
        ),
        park,
      }
    case 'submitted':
    case 'pending':
      return { settle, fail, 'send back': back, park }
    case 'settled':
      return { 'send back': back }
    case 'parked':
      return Object.fromEntries(
        parkedExits(row.kind, row.parkedFrom!).map((to) => [
          `resolve: ${to}`,
          on((tx, transfer) =>
            unparkTransfer(tx, transfer, { to, actor: system, now: NOW })
          ),
        ])
      )
    default:
      return {}
  }
}

const eventOf = (aggregateId: string) =>
  ({ aggregateId, attempt: 1, requeues: 0, payload: {} }) as OutboxEvent

/** The broker tells of the fills so far, and of the end after the last. */
const hear =
  (id: string, { told, quarters }: Subject): Step =>
  async (tx) => {
    const order = (await lockOrder(tx, id))!
    if (!['submitted', 'partially_filled'].includes(order.state)) return
    const isOver = told === quarters
    await applyBrokerOrder(tx, order, {
      ref: order.providerRef!,
      status: isOver
        ? quarters === 4
          ? 'filled'
          : 'cancelled'
        : told > 0
          ? 'partially_filled'
          : 'accepted',
      reason: null,
      fills: Array.from({ length: told }, (_, index) => ({
        fillId: `fill-${index}`,
        quantity: QUARTER,
        price: LIMIT - BigInt(index * 37),
        executedAt: NOW,
      })),
    })
  }

/** What may be decided about a record as its row says it stands, by name. */
export function stepsFor(
  subject: Subject,
  row: NonNullable<Row>
): Record<string, Step> {
  const state: string = row.state
  if (subject.kind === 'mint') {
    if (state === 'locked') {
      return { 'hand over': (tx) => submitConversion(tx, eventOf(row.id)) }
    }
    return state === 'submitted'
      ? { ask: (tx) => pollConversion(tx, eventOf(row.id)) }
      : {}
  }
  if (subject.kind === 'order') {
    if (state === 'created') {
      return { 'hand over': (tx) => submitOrder(tx, eventOf(row.id)) }
    }
    return state === 'submitted' || state === 'partially_filled'
      ? { [`hear of ${subject.told} fills`]: hear(row.id, subject) }
      : {}
  }
  return transferSteps(row)
}

/** The lock a request takes, whether or not there is a record of it. */
export function lockOf(subject: Subject): Journal | null {
  const { kind, customerId, amount } = subject
  const id = idOf(subject)
  switch (kind) {
    case 'deposit':
      return null
    case 'withdrawal':
      return withdrawalLocked({
        transferId: id,
        customerId,
        asset: 'USD',
        amount,
      })
    case 'mint':
      return mintLocked({ conversionId: id, customerId, usdAmount: amount })
    case 'order':
      return buyLocked({
        orderId: id,
        customerId,
        amount: buyLockFor({ symbol: 'NOVA', quantity: SHARE, price: LIMIT }),
      })
  }
}

/** The journals in force about a record, by nothing but what its row says. */
export async function journalsOf(db: Db, subject: Subject): Promise<Journal[]> {
  const row = await rowOf(db, subject)
  if (!row) return []
  const { customerId } = subject
  const state = row.state === 'parked' ? row.parkedFrom! : row.state
  if (subject.kind === 'deposit') {
    const deposit = { transferId: row.id, customerId, amount: row.amount }
    if (state === 'settled') {
      return [depositInitiated(deposit), depositSettled(deposit)]
    }
    const isOnItsWay = state === 'submitted' || state === 'pending'
    return isOnItsWay ? [depositInitiated(deposit)] : []
  }
  const lock = lockOf(subject)!
  if (subject.kind === 'withdrawal') {
    if (state === 'settled') {
      const { amount } = row
      return [
        lock,
        withdrawalSettled({
          transferId: row.id,
          customerId,
          asset: 'USD',
          amount,
        }),
      ]
    }
    return ENDS.includes(state) ? [] : [lock]
  }
  if (subject.kind === 'mint') {
    const mint = { conversionId: row.id, customerId, usdAmount: subject.amount }
    switch (state as string) {
      case 'locked':
        return [lock]
      case 'submitted':
        return [lock, ...mintAccepted(mint)]
      case 'confirmed':
        return [lock, ...mintAccepted(mint), mintConfirmed(mint)]
      default:
        return []
    }
  }
  const fills = await db
    .select()
    .from(orderFills)
    .where(eq(orderFills.orderId, row.id))
  const spent = fills.reduce((sum, { amount }) => sum + amount, 0n)
  const rest = lock.entries[0].amount - spent
  return [
    lock,
    ...fills.flatMap(({ id: fillId, quantity, amount }) => [
      buyFilled({ fillId, customerId, symbol: 'NOVA', quantity, amount }),
      tradeSettled({ fillId, side: 'buy', amount }),
    ]),
    ...(ENDS.includes(state) && rest > 0n
      ? [buyReleased({ orderId: row.id, customerId, amount: rest })]
      : []),
  ]
}
