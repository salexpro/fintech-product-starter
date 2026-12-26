import 'server-only'

import {
  isInstrumentSymbol,
  priceBand,
  priceBucketOf,
  priceBucketStart,
  simulatedPrice,
} from '~domain/market/walk'
import {
  PRICE_SCALE,
  SHARE_SCALE,
  type InstrumentSymbol,
} from '~domain/money/assets'
import { formatDecimal, parseDecimal } from '~domain/money/decimal'
import {
  ORDER_REASONS,
  type OrderSide,
  type OrderType,
} from '~domain/orders/order'
import { usualSettlement } from '~domain/orders/settlement'

import { PROVIDER_ERROR_CODES, ProviderError } from '../errors'
import { mockSettlement, mockSettleSeconds } from '../mock/settle'
import { mockStore, type MockStoreOptions } from '../mock/store'
import { brokerOutcomes } from './outcomes'
import type {
  BrokerFill,
  BrokerOrder,
  BrokerOrderStatus,
  BrokerPort,
} from './port'

/**
 * What the mock broker remembers of an order: what it was asked, and
 * when. Plain JSON, so a quantity and a price are decimal strings and a
 * time is an ISO string.
 *
 * It keeps no fills. Where an order stands is worked out each time
 * from this record, the clock and the simulated prices, so asking twice
 * at the same moment gives the same answer.
 */
export interface MockBrokerOrder {
  orderId: string
  symbol: InstrumentSymbol
  side: OrderSide
  type: OrderType
  quantity: string
  worstPrice: string
  submittedAt: string
  expiresAt: string | null
  cancelledAt: string | null
}

export interface MockBrokerOptions {
  /** Where the mock keeps its orders. The app's database by default. */
  store?: MockStoreOptions
  /** Seconds the broker takes to act on an order. MOCK_SETTLE_SECONDS by default. */
  delaySeconds?: () => number
}

/**
 * The most buckets of prices a limit order is matched against: a week
 * of them. A real limit order here lives for a day, so this only bounds
 * the work for an order that was placed with no end.
 */
const MAX_BUCKETS_MATCHED = 120_960

const earliest = (...times: (Date | null)[]): Date | null =>
  times.reduce<Date | null>(
    (first, time) =>
      time !== null && (first === null || time < first) ? time : first,
    null
  )

const within = (side: OrderSide, price: bigint, worstPrice: bigint) =>
  side === 'buy' ? price <= worstPrice : price >= worstPrice

/**
 * Where a mock order stands at `now`. Pure: the record, the clock and
 * the delay decide it.
 *
 * - The broker acts on an order `delaySeconds` after it was placed.
 *   Until then the order is accepted and nothing else.
 * - A market order fills then, at the simulated price of that moment.
 *   If the price has left the buffer, the broker rejects it instead.
 * - A limit order is matched from then on, bucket by bucket, and fills
 *   in the first bucket whose price is at its limit or better, at that
 *   price.
 * - A magic quantity changes the outcome (see outcomes.ts).
 * - A cancel stops the order at the moment it was asked. A fill that
 *   came first stands.
 */
export function mockBrokerOrderAt(
  ref: string,
  data: MockBrokerOrder,
  now: Date,
  delaySeconds: number
): BrokerOrder {
  const quantity = parseDecimal(data.quantity, SHARE_SCALE)
  const worstPrice = parseDecimal(data.worstPrice, PRICE_SCALE)
  const outcome = brokerOutcomes.outcomeOf(quantity)
  const cancelledAt = data.cancelledAt ? new Date(data.cancelledAt) : null
  const expiresAt = data.expiresAt ? new Date(data.expiresAt) : null
  const { settlesAt: actsAt } = mockSettlement({
    submittedAt: new Date(data.submittedAt),
    now,
    delaySeconds,
  })

  const order = (
    status: BrokerOrderStatus,
    fills: BrokerFill[] = [],
    reason: string | null = null
  ): BrokerOrder => ({ ref, status, fills, reason })

  // What becomes of an order, or of the rest of one, that did not fill
  const unfilled = (fills: BrokerFill[] = []): BrokerOrder => {
    if (cancelledAt !== null) return order('cancelled', fills)
    if (expiresAt !== null && now >= expiresAt) return order('expired', fills)
    return order(fills.length > 0 ? 'partially_filled' : 'accepted', fills)
  }

  // The order works until the first of: now, its cancel, its end
  const until = earliest(now, cancelledAt, expiresAt)!
  if (until < actsAt) return unfilled()

  if (outcome === 'rejected') {
    return order('rejected', [], ORDER_REASONS.broker_rejected)
  }

  const fillOf = (price: bigint, executedAt: Date): BrokerFill => ({
    fillId: `${ref}_fill_1`,
    // Half of it for the partial outcome, and never nothing
    quantity: outcome === 'partial' && quantity > 1n ? quantity / 2n : quantity,
    price,
    executedAt,
    settlesAt: usualSettlement(executedAt),
  })
  const filled = (fill: BrokerFill) =>
    fill.quantity === quantity ? order('filled', [fill]) : unfilled([fill])

  const firstBucket = priceBucketOf(actsAt)

  if (data.type === 'market') {
    const price = simulatedPrice(data.symbol, firstBucket)
    if (!within(data.side, price, worstPrice)) {
      return order('rejected', [], ORDER_REASONS.price_moved)
    }
    return filled(fillOf(price, actsAt))
  }

  // A limit the walk can never reach waits for its end without a search
  const { low, high } = priceBand(data.symbol)
  if (data.side === 'buy' ? worstPrice < low : worstPrice > high) {
    return unfilled()
  }

  const lastBucket = Math.min(
    priceBucketOf(until),
    firstBucket + MAX_BUCKETS_MATCHED
  )
  for (let bucket = firstBucket; bucket <= lastBucket; bucket += 1) {
    const price = simulatedPrice(data.symbol, bucket)
    if (within(data.side, price, worstPrice)) {
      const start = priceBucketStart(bucket)
      return filled(fillOf(price, start > actsAt ? start : actsAt))
    }
  }
  return unfilled()
}

const invalid = (message: string) =>
  new ProviderError({
    code: PROVIDER_ERROR_CODES.invalid_request,
    retryable: false,
    provider: 'broker',
    message,
  })

/**
 * A broker that runs inside the app. It fills orders at the simulated
 * prices of src/domain/market/walk.ts, after the mock delay, and keeps
 * what it was handed in the mock store.
 */
export function createMockBroker(options: MockBrokerOptions = {}): BrokerPort {
  const orders = mockStore<MockBrokerOrder>('broker', options.store)
  const delaySeconds = options.delaySeconds ?? mockSettleSeconds

  const find = async (ref: string) => {
    const record = await orders.get(ref)
    if (!record) throw invalid(`The broker has no order ${ref}`)
    return record
  }

  return {
    async placeOrder(input) {
      if (!isInstrumentSymbol(input.symbol)) {
        throw invalid(`The broker does not trade ${String(input.symbol)}`)
      }
      if (input.quantity <= 0n || input.worstPrice <= 0n) {
        throw invalid('An order needs a quantity and a price above zero')
      }
      // A repeated call under the same key gets the first order back
      const record = await orders.create({
        reference: `mock_ord_${crypto.randomUUID()}`,
        idempotencyKey: input.key,
        data: {
          orderId: input.orderId,
          symbol: input.symbol,
          side: input.side,
          type: input.type,
          quantity: formatDecimal(input.quantity, SHARE_SCALE),
          worstPrice: formatDecimal(input.worstPrice, PRICE_SCALE),
          submittedAt: input.now.toISOString(),
          expiresAt: input.expiresAt?.toISOString() ?? null,
          cancelledAt: null,
        },
      })
      return { ref: record.reference }
    },

    async getOrder(ref, now) {
      const record = await find(ref)
      return mockBrokerOrderAt(ref, record.data, now, delaySeconds())
    },

    async findOrder(key, now) {
      const record = await orders.find(key)
      return (
        record &&
        mockBrokerOrderAt(record.reference, record.data, now, delaySeconds())
      )
    },

    async cancelOrder({ ref, now }) {
      const record = await find(ref)
      const current = mockBrokerOrderAt(ref, record.data, now, delaySeconds())
      // Nothing to stop, and a second cancel changes nothing
      if (
        record.data.cancelledAt !== null ||
        current.status === 'filled' ||
        current.status === 'rejected' ||
        current.status === 'expired'
      ) {
        return current
      }
      const updated = await orders.update(ref, {
        cancelledAt: now.toISOString(),
      })
      return mockBrokerOrderAt(ref, updated.data, now, delaySeconds())
    },
  }
}
