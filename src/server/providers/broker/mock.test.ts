import { describe, expect, it } from 'vitest'

import {
  priceBand,
  priceBucketOf,
  priceBucketStart,
  simulatedPrice,
} from '~domain/market/walk'
import { PRICE_SCALE } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import { ORDER_REASONS } from '~domain/orders/order'

import { mockBrokerOrderAt, type MockBrokerOrder } from './mock'
import { brokerOutcomes } from './outcomes'

const placedAt = new Date('2026-03-01T10:00:02.000Z')
const DELAY = 20
const at = (seconds: number) => new Date(placedAt.getTime() + seconds * 1000)
const actsAt = at(DELAY)

const order = (overrides: Partial<MockBrokerOrder> = {}): MockBrokerOrder => ({
  orderId: 'order_1',
  symbol: 'ACME',
  side: 'buy',
  type: 'market',
  quantity: '2.000000',
  // Far above any price ACME can have: a market buy that always fills
  worstPrice: '1000000.0000',
  submittedAt: placedAt.toISOString(),
  expiresAt: null,
  cancelledAt: null,
  ...overrides,
})

const priceText = (units: bigint) => formatDecimal(units, PRICE_SCALE)

const answer = (data: MockBrokerOrder, seconds: number) =>
  mockBrokerOrderAt('mock_ord_1', data, at(seconds), DELAY)

describe('the mock broker', () => {
  it('holds an order as accepted until its delay has passed', () => {
    expect(answer(order(), DELAY - 1)).toEqual({
      ref: 'mock_ord_1',
      status: 'accepted',
      fills: [],
      reason: null,
    })
  })

  it('fills a market order whole at the simulated price of the moment it acts', () => {
    const price = simulatedPrice('ACME', priceBucketOf(actsAt))
    expect(answer(order(), DELAY)).toEqual({
      ref: 'mock_ord_1',
      status: 'filled',
      fills: [
        {
          fillId: 'mock_ord_1_fill_1',
          quantity: 2_000_000n,
          price,
          executedAt: actsAt,
          // The first of March is a Sunday
          settlesAt: new Date('2026-03-02T14:00:00.000Z'),
        },
      ],
      reason: null,
    })
    // And says the same however late it is asked
    expect(answer(order(), DELAY + 3_600)).toEqual(answer(order(), DELAY))
  })

  it('rejects a market order whose price left the buffer', () => {
    const price = simulatedPrice('ACME', priceBucketOf(actsAt))
    const tooLow = order({ worstPrice: priceText(price - 1n) })
    expect(answer(tooLow, DELAY)).toMatchObject({
      status: 'rejected',
      fills: [],
      reason: ORDER_REASONS.price_moved,
    })
    const sell = order({ side: 'sell', worstPrice: priceText(price + 1n) })
    expect(answer(sell, DELAY)).toMatchObject({
      status: 'rejected',
      reason: ORDER_REASONS.price_moved,
    })
  })

  it('fills a limit buy in the first bucket at or under its price, at that price', () => {
    const first = priceBucketOf(actsAt)
    const prices = Array.from({ length: 60 }, (_, index) =>
      simulatedPrice('ACME', first + index)
    )
    const lowest = prices.reduce((min, price) => (price < min ? price : min))
    const hit = prices.indexOf(lowest)
    // The lowest price of the next five minutes
    const data = order({
      type: 'limit',
      worstPrice: priceText(lowest),
      expiresAt: at(86_400).toISOString(),
    })
    const fillsAt = priceBucketStart(first + hit)
    const filledAt = fillsAt > actsAt ? fillsAt : actsAt

    const seconds = (date: Date) => (date.getTime() - placedAt.getTime()) / 1000
    if (filledAt > actsAt) {
      expect(answer(data, seconds(filledAt) - 1).status).toBe('accepted')
    }
    expect(answer(data, seconds(filledAt))).toMatchObject({
      status: 'filled',
      fills: [{ quantity: 2_000_000n, price: lowest, executedAt: filledAt }],
    })
  })

  it('leaves a limit the walk never reaches open, and expires it at its end', () => {
    const { low } = priceBand('ACME')
    const data = order({
      type: 'limit',
      worstPrice: priceText(low - 1n),
      expiresAt: at(3_600).toISOString(),
    })
    expect(answer(data, 3_599).status).toBe('accepted')
    expect(answer(data, 3_600)).toMatchObject({ status: 'expired', fills: [] })
  })

  it('stops an order that was cancelled before it acted, with nothing filled', () => {
    const data = order({ cancelledAt: at(5).toISOString() })
    expect(answer(data, 5).status).toBe('cancelled')
    expect(answer(data, DELAY + 60)).toMatchObject({
      status: 'cancelled',
      fills: [],
    })
  })

  it('keeps a fill that came before the cancel', () => {
    const data = order({ cancelledAt: at(DELAY + 5).toISOString() })
    expect(answer(data, DELAY + 60).status).toBe('filled')
  })

  describe('magic quantities', () => {
    it('has one table with a rejection and a partial fill', () => {
      expect(brokerOutcomes.rules.map((rule) => rule.outcome)).toEqual([
        'rejected',
        'partial',
      ])
      expect(brokerOutcomes.outcomeOf(1_130_000n)).toBe('rejected')
      expect(brokerOutcomes.outcomeOf(2_770_000n)).toBe('partial')
      expect(brokerOutcomes.outcomeOf(2_000_000n)).toBeNull()
    })

    it('rejects an order of a quantity ending in .13 once it acts', () => {
      const data = order({ quantity: '1.130000' })
      expect(answer(data, DELAY - 1).status).toBe('accepted')
      expect(answer(data, DELAY)).toEqual({
        ref: 'mock_ord_1',
        status: 'rejected',
        fills: [],
        reason: ORDER_REASONS.broker_rejected,
      })
    })

    it('fills half of an order of a quantity ending in .77, and leaves the rest open', () => {
      const data = order({ quantity: '2.770000' })
      const half = answer(data, DELAY)
      expect(half.status).toBe('partially_filled')
      expect(half.fills).toHaveLength(1)
      expect(half.fills[0].quantity).toBe(1_385_000n)
      expect(answer(data, DELAY + 3_600)).toEqual(half)

      const cancelled = order({
        quantity: '2.770000',
        cancelledAt: at(DELAY + 30).toISOString(),
      })
      expect(answer(cancelled, DELAY + 60)).toEqual({
        ...half,
        status: 'cancelled',
      })
    })
  })

  it('answers the same when asked the same', () => {
    for (const seconds of [0, DELAY, DELAY + 7, 9_999]) {
      expect(
        answer(order({ type: 'limit', worstPrice: '128.0000' }), seconds)
      ).toEqual(
        answer(order({ type: 'limit', worstPrice: '128.0000' }), seconds)
      )
    }
  })
})
