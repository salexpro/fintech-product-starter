import { describe, expect, it } from 'vitest'

import { orderButtonState } from '~domain/orders/button'
import { buyLockFor, worstPriceFor } from '~domain/orders/limits'

import {
  orderEstimate,
  orderFacts,
  orderRequestOf,
  readDecimal,
  type OrderFormContext,
  type OrderFormValues,
} from './order-facts'

const QUOTE = 1_284_000n // $128.40

const context = (
  overrides: Partial<OrderFormContext> = {}
): OrderFormContext => ({
  symbol: 'ACME',
  quotePrice: QUOTE,
  balances: [
    { asset: { code: 'USD' }, available: '1000.00' },
    { asset: { code: 'ACME' }, available: '3.500000' },
  ],
  mayTrade: true,
  submitting: false,
  ...overrides,
})

const form = (overrides: Partial<OrderFormValues> = {}): OrderFormValues => ({
  side: 'buy',
  type: 'market',
  quantity: '2',
  limitPrice: '',
  ...overrides,
})

describe('readDecimal', () => {
  it('reads what a person typed, also with a point at the end', () => {
    expect(readDecimal('2.5', 6)).toBe(2_500_000n)
    expect(readDecimal('2.', 6)).toBe(2_000_000n)
    expect(readDecimal('', 6)).toBeNull()
    expect(readDecimal('1.0000001', 6)).toBeNull()
  })
})

describe('orderFacts', () => {
  it('sets aside the quote and the buffer for a market buy', () => {
    const facts = orderFacts(form(), context())
    const worst = worstPriceFor({
      side: 'buy',
      type: 'market',
      quotePrice: QUOTE,
      limitPrice: null,
    })
    expect(facts).toEqual({
      side: 'buy',
      type: 'market',
      mayTrade: true,
      loadFailed: false,
      loaded: true,
      quantity: 2_000_000n,
      limitPrice: null,
      needed: buyLockFor({
        symbol: 'ACME',
        quantity: 2_000_000n,
        price: worst,
      }),
      available: 100_000n,
      submitting: false,
    })
    expect(orderButtonState(facts)).toBe('ready')
    expect(
      orderButtonState(
        orderFacts(form(), { ...context(), quotePrice: null, loadFailed: true })
      )
    ).toBe('load_failed')
  })

  it('sets aside the limit for a limit buy, and needs no quote for it', () => {
    const facts = orderFacts(
      form({ type: 'limit', limitPrice: '100' }),
      context({ quotePrice: null })
    )
    expect(facts.needed).toBe(20_000n)
    // The quote is still part of what the form waits for
    expect(orderButtonState(facts)).toBe('loading')
  })

  it('compares a sell with the shares held, and a buy with the dollars', () => {
    expect(
      orderFacts(form({ side: 'sell', quantity: '3.5' }), context())
    ).toMatchObject({
      needed: 3_500_000n,
      available: 3_500_000n,
    })
    expect(
      orderButtonState(
        orderFacts(form({ side: 'sell', quantity: '4' }), context())
      )
    ).toBe('insufficient_shares')
    expect(
      orderButtonState(orderFacts(form({ quantity: '8' }), context()))
    ).toBe('insufficient_funds')
  })

  it('counts an asset that was never held as none', () => {
    const facts = orderFacts(
      form({ side: 'sell' }),
      context({ balances: [{ asset: { code: 'USD' }, available: '5.00' }] })
    )
    expect(facts.available).toBe(0n)
  })

  it('is not loaded until the quote and the balances are there', () => {
    expect(orderFacts(form(), context({ balances: null })).loaded).toBe(false)
    expect(orderFacts(form(), context({ quotePrice: null })).loaded).toBe(false)
  })

  it('passes on whether the account may trade and whether a request is out', () => {
    expect(
      orderButtonState(orderFacts(form(), context({ mayTrade: null })))
    ).toBe('checking')
    expect(
      orderButtonState(orderFacts(form(), context({ mayTrade: false })))
    ).toBe('not_eligible')
    expect(
      orderButtonState(orderFacts(form(), context({ submitting: true })))
    ).toBe('submitting')
  })
})

describe('orderEstimate', () => {
  it('prices a market buy at the quote and shows what it sets aside', () => {
    expect(orderEstimate(form(), context())).toEqual({
      price: '128.4000',
      amount: '256.80',
      setAside: '261.94',
    })
  })

  it('prices a limit order at its limit, and a sell sets no dollars aside', () => {
    expect(
      orderEstimate(
        form({ side: 'sell', type: 'limit', limitPrice: '130' }),
        context()
      )
    ).toEqual({ price: '130.0000', amount: '260.00', setAside: null })
  })

  it('says nothing it cannot work out yet', () => {
    expect(orderEstimate(form({ quantity: '' }), context())).toEqual({
      price: '128.4000',
      amount: null,
      setAside: null,
    })
    expect(orderEstimate(form(), context({ quotePrice: null }))).toEqual({
      price: null,
      amount: null,
      setAside: null,
    })
  })
})

describe('orderRequestOf', () => {
  it('sends what was typed, without a point at the end, and a price only for a limit', () => {
    expect(
      orderRequestOf('ACME', form({ quantity: '2.', limitPrice: '99' }))
    ).toEqual({
      symbol: 'ACME',
      side: 'buy',
      type: 'market',
      quantity: '2',
    })
    expect(
      orderRequestOf('ACME', form({ type: 'limit', limitPrice: '99.5.' }))
    ).toMatchObject({ type: 'limit', limitPrice: '99.5' })
  })
})
