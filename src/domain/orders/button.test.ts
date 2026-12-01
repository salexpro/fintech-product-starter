import { describe, expect, it } from 'vitest'

import {
  MAX_LIMIT_PRICE,
  MAX_ORDER_QUANTITY,
  MIN_ORDER_QUANTITY,
} from './limits'
import {
  ORDER_BUTTON_STATES,
  orderButtonState,
  orderButtonView,
  type OrderButtonFacts,
  type OrderButtonState,
} from './button'
import { ORDER_SIDES, ORDER_TYPES } from './order'

const ready: OrderButtonFacts = {
  side: 'buy',
  type: 'market',
  mayTrade: true,
  loadFailed: false,
  loaded: true,
  quantity: 1_500_000n,
  limitPrice: null,
  needed: 19_000n,
  available: 25_000n,
  submitting: false,
}

const stateOf = (patch: Partial<OrderButtonFacts> = {}) =>
  orderButtonState({ ...ready, ...patch })

describe('orderButtonState', () => {
  it('is ready when nothing stands in the way', () => {
    expect(stateOf()).toBe('ready')
    expect(stateOf({ side: 'sell' })).toBe('ready')
    expect(stateOf({ type: 'limit', limitPrice: 1_250_000n })).toBe('ready')
  })

  it.each<[OrderButtonState, string, Partial<OrderButtonFacts>]>([
    ['submitting', 'a request is on its way', { submitting: true }],
    ['checking', 'the capability is not known', { mayTrade: null }],
    ['not_eligible', 'the account may not trade', { mayTrade: false }],
    [
      'load_failed',
      'the price or the balance failed to load',
      { loaded: false, loadFailed: true },
    ],
    ['loading', 'the price has not arrived', { loaded: false }],
    ['enter_quantity', 'the field is empty', { quantity: null }],
    ['enter_quantity', 'the quantity is zero', { quantity: 0n }],
    [
      'enter_price',
      'a limit order has no price',
      { type: 'limit', limitPrice: null },
    ],
    [
      'enter_price',
      'a limit order has a price of zero',
      { type: 'limit', limitPrice: 0n },
    ],
    [
      'limit_price_too_high',
      'a limit price is one unit over the highest',
      { type: 'limit', limitPrice: MAX_LIMIT_PRICE + 1n },
    ],
    [
      'below_minimum',
      'the quantity is one unit under the smallest',
      { quantity: MIN_ORDER_QUANTITY - 1n },
    ],
    [
      'above_maximum',
      'the quantity is one unit over the largest',
      { quantity: MAX_ORDER_QUANTITY + 1n },
    ],
    ['insufficient_funds', 'a buy needs a cent more', { needed: 25_001n }],
    [
      'insufficient_shares',
      'a sell needs a unit more',
      { side: 'sell', needed: 25_001n },
    ],
    // Closed while one side of the comparison is missing
    ['loading', 'what the order needs is not known', { needed: null }],
    ['loading', 'the balance is not known', { available: null }],
  ])('is %s when %s', (expected, _when, patch) => {
    expect(stateOf(patch)).toBe(expected)
  })

  it('lets an order through that needs exactly what is there', () => {
    expect(stateOf({ needed: 25_000n, available: 25_000n })).toBe('ready')
    expect(stateOf({ needed: 25_001n, available: 25_000n })).toBe(
      'insufficient_funds'
    )
  })

  it('takes the smallest and the largest order', () => {
    expect(stateOf({ quantity: MIN_ORDER_QUANTITY })).toBe('ready')
    expect(stateOf({ quantity: MAX_ORDER_QUANTITY })).toBe('ready')
  })

  it('ignores a limit price on a market order', () => {
    expect(stateOf({ type: 'market', limitPrice: null })).toBe('ready')
    expect(stateOf({ type: 'market', limitPrice: 0n })).toBe('ready')
    expect(stateOf({ type: 'market', limitPrice: MAX_LIMIT_PRICE + 1n })).toBe(
      'ready'
    )
  })

  it('takes the highest limit price', () => {
    expect(stateOf({ type: 'limit', limitPrice: MAX_LIMIT_PRICE })).toBe(
      'ready'
    )
  })

  it('tells the person the first thing in the way, in a fixed order', () => {
    // Everything wrong at once, then one thing put right at a time
    const worst: OrderButtonFacts = {
      side: 'buy',
      type: 'limit',
      mayTrade: null,
      loadFailed: true,
      loaded: false,
      quantity: null,
      limitPrice: null,
      needed: 30_000n,
      available: 25_000n,
      submitting: true,
    }
    const steps: [Partial<OrderButtonFacts>, OrderButtonState][] = [
      [{}, 'submitting'],
      [{ submitting: false }, 'checking'],
      [{ mayTrade: false }, 'not_eligible'],
      [{ mayTrade: true }, 'load_failed'],
      [{ loadFailed: false }, 'loading'],
      [{ loaded: true }, 'enter_quantity'],
      [{ quantity: 1n }, 'enter_price'],
      [{ limitPrice: MAX_LIMIT_PRICE + 1n }, 'limit_price_too_high'],
      [{ limitPrice: 1_000_000n }, 'below_minimum'],
      [{ quantity: MAX_ORDER_QUANTITY * 2n }, 'above_maximum'],
      [{ quantity: 2_000_000n }, 'insufficient_funds'],
      [{ available: 30_000n }, 'ready'],
    ]
    let facts = worst
    for (const [patch, expected] of steps) {
      facts = { ...facts, ...patch }
      expect(orderButtonState(facts)).toBe(expected)
    }
  })
})

/**
 * The whole matrix: every combination of the facts, checked against
 * the rules written out a second time, one condition per state.
 */
describe('orderButtonState, the whole matrix', () => {
  const quantities = [
    null,
    0n,
    MIN_ORDER_QUANTITY - 1n,
    MIN_ORDER_QUANTITY,
    1_500_000n,
    MAX_ORDER_QUANTITY,
    MAX_ORDER_QUANTITY + 1n,
  ]
  const limitPrices = [null, 0n, 1_250_000n, MAX_LIMIT_PRICE + 1n]
  // What the order needs against 25,000 free: less, the same, more,
  // and each side of the comparison missing
  const balances: [bigint | null, bigint | null][] = [
    [19_000n, 25_000n],
    [25_000n, 25_000n],
    [25_001n, 25_000n],
    [null, 25_000n],
    [19_000n, null],
    [1n, 0n],
  ]

  const matrix: OrderButtonFacts[] = ORDER_SIDES.flatMap((side) =>
    ORDER_TYPES.flatMap((type) =>
      [true, false, null].flatMap((mayTrade) =>
        [true, false].flatMap((loadFailed) =>
          [true, false].flatMap((loaded) =>
            [true, false].flatMap((submitting) =>
              quantities.flatMap((quantity) =>
                limitPrices.flatMap((limitPrice) =>
                  balances.map(([needed, available]) => ({
                    side,
                    type,
                    mayTrade,
                    loadFailed,
                    loaded,
                    quantity,
                    limitPrice,
                    needed,
                    available,
                    submitting,
                  }))
                )
              )
            )
          )
        )
      )
    )
  )

  /** The rules again, as one question per state, asked in order. */
  function expected(facts: OrderButtonFacts): OrderButtonState {
    const hasQuantity = facts.quantity !== null && facts.quantity > 0n
    const hasPrice =
      facts.type === 'market' ||
      (facts.limitPrice !== null && facts.limitPrice > 0n)
    const known = facts.needed !== null && facts.available !== null
    const questions: [OrderButtonState, boolean][] = [
      ['submitting', facts.submitting],
      ['checking', facts.mayTrade === null],
      ['not_eligible', facts.mayTrade === false],
      ['load_failed', facts.loadFailed],
      ['loading', !facts.loaded],
      ['enter_quantity', !hasQuantity],
      ['enter_price', !hasPrice],
      [
        'limit_price_too_high',
        facts.type === 'limit' && facts.limitPrice! > MAX_LIMIT_PRICE,
      ],
      ['below_minimum', hasQuantity && facts.quantity! < MIN_ORDER_QUANTITY],
      ['above_maximum', hasQuantity && facts.quantity! > MAX_ORDER_QUANTITY],
      ['loading', !known],
      [
        'insufficient_funds',
        known && facts.side === 'buy' && facts.needed! > facts.available!,
      ],
      [
        'insufficient_shares',
        known && facts.side === 'sell' && facts.needed! > facts.available!,
      ],
    ]
    return questions.find(([, applies]) => applies)?.[0] ?? 'ready'
  }

  it('covers thousands of combinations', () => {
    expect(matrix).toHaveLength(2 * 2 * 3 * 2 * 2 * 2 * 7 * 4 * 6)
  })

  it('gives every combination the state the rules give it', () => {
    for (const facts of matrix) {
      expect(orderButtonState(facts), JSON.stringify(facts, stringify)).toBe(
        expected(facts)
      )
    }
  })

  it('reaches every state', () => {
    const reached = new Set(matrix.map(orderButtonState))
    expect([...reached].sort()).toEqual([...ORDER_BUTTON_STATES].sort())
  })

  it('is ready only when every fact allows the order', () => {
    for (const facts of matrix) {
      if (orderButtonState(facts) !== 'ready') continue
      expect(facts.submitting).toBe(false)
      expect(facts.mayTrade).toBe(true)
      expect(facts.loadFailed).toBe(false)
      expect(facts.loaded).toBe(true)
      expect(facts.quantity! >= MIN_ORDER_QUANTITY).toBe(true)
      expect(facts.quantity! <= MAX_ORDER_QUANTITY).toBe(true)
      if (facts.type === 'limit') {
        expect(facts.limitPrice! > 0n).toBe(true)
        expect(facts.limitPrice! <= MAX_LIMIT_PRICE).toBe(true)
      }
      expect(facts.needed! <= facts.available!).toBe(true)
    }
  })

  it('never blames the wrong asset', () => {
    for (const facts of matrix) {
      const state = orderButtonState(facts)
      if (state === 'insufficient_funds') expect(facts.side).toBe('buy')
      if (state === 'insufficient_shares') expect(facts.side).toBe('sell')
    }
  })
})

const stringify = (_key: string, value: unknown) =>
  typeof value === 'bigint' ? value.toString() : value

describe('orderButtonView', () => {
  const views = ORDER_SIDES.flatMap((side) =>
    ORDER_BUTTON_STATES.map((state) =>
      orderButtonView(state, { side, symbol: 'ACME' })
    )
  )

  it('has a label for every state', () => {
    for (const view of views) expect(view.label).toMatch(/^[A-Z]/)
  })

  it('can be pressed in one state only, and says why not in every other', () => {
    for (const view of views) {
      expect(view.disabled).toBe(view.state !== 'ready')
      if (view.disabled) expect(view.reason).toMatch(/\.$/)
      else expect(view.reason).toBeNull()
    }
  })

  it('names the side and the symbol when it can be pressed', () => {
    expect(
      orderButtonView('ready', { side: 'buy', symbol: 'ACME' }).label
    ).toBe('Buy ACME')
    expect(
      orderButtonView('ready', { side: 'sell', symbol: 'NOVA' }).label
    ).toBe('Sell NOVA')
  })

  it('shows a spinner only while something is under way', () => {
    for (const view of views) {
      expect(view.busy).toBe(
        ['submitting', 'checking', 'loading'].includes(view.state)
      )
    }
  })

  it('says a failed load is not a wait', () => {
    const view = orderButtonView('load_failed', { side: 'buy', symbol: 'ACME' })
    expect(view.reason).toBe('The price or your balance did not load.')
    expect(view.busy).toBe(false)
  })

  it('says the highest limit price in dollars', () => {
    expect(
      orderButtonView('limit_price_too_high', { side: 'buy', symbol: 'ACME' })
        .reason
    ).toBe('The highest limit price is $1,000,000 a share.')
  })

  it('says the limits in shares of the instrument', () => {
    const context = { side: 'buy', symbol: 'ORBT' } as const
    expect(orderButtonView('below_minimum', context).reason).toBe(
      'The smallest order is 0.01 ORBT.'
    )
    expect(orderButtonView('above_maximum', context).reason).toBe(
      'The largest order is 1,000 ORBT.'
    )
  })

  it('gives the reason of the eligibility rules, or a plain one without it', () => {
    const context = { side: 'buy', symbol: 'ACME' } as const
    expect(
      orderButtonView('not_eligible', {
        ...context,
        ineligibleMessage: 'Verify your identity first.',
      }).reason
    ).toBe('Verify your identity first.')
    expect(orderButtonView('not_eligible', context).reason).toBe(
      'Your account cannot trade right now.'
    )
    expect(
      orderButtonView('not_eligible', { ...context, ineligibleMessage: null })
        .reason
    ).toBe('Your account cannot trade right now.')
  })

  it('blames dollars for a buy and shares for a sell', () => {
    expect(
      orderButtonView('insufficient_funds', { side: 'buy', symbol: 'ACME' })
        .reason
    ).toMatch(/dollars/)
    expect(
      orderButtonView('insufficient_shares', { side: 'sell', symbol: 'ACME' })
        .reason
    ).toMatch(/ACME shares/)
  })
})
