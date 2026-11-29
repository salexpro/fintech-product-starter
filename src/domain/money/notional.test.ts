import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { INSTRUMENTS } from './assets'
import { convertAtPar, notional } from './notional'

const instrument = INSTRUMENTS.ACME

describe('notional', () => {
  it('rounds a buy up and a sell down', () => {
    // 0.333333 shares at 100.0001 is 33.33336...
    const quantity = 333_333n
    const price = 1_000_001n
    expect(notional({ instrument, side: 'buy', quantity, price })).toBe(3334n)
    expect(notional({ instrument, side: 'sell', quantity, price })).toBe(3333n)
  })

  it('does not round when the product is a whole cent', () => {
    const fill = { instrument, quantity: 2_000_000n, price: 1_255_000n }
    expect(notional({ ...fill, side: 'buy' })).toBe(25100n)
    expect(notional({ ...fill, side: 'sell' })).toBe(25100n)
  })

  it('never favours the customer, and never by a full cent', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10n ** 15n }),
        fc.bigInt({ min: 1n, max: 10n ** 10n }),
        (quantity, price) => {
          const buy = notional({ instrument, side: 'buy', quantity, price })
          const sell = notional({ instrument, side: 'sell', quantity, price })
          // Exact value in units of 10^-10 dollars; a cent is 10^8 of them.
          const exact = quantity * price
          const cent = 10n ** 8n
          expect(buy * cent >= exact).toBe(true)
          expect(sell * cent <= exact).toBe(true)
          expect(buy - sell <= 1n).toBe(true)
        }
      )
    )
  })
})

describe('convertAtPar', () => {
  it('is exact from USD to ACUSD', () => {
    expect(convertAtPar(1050n, 2, 6)).toBe(10_500_000n)
  })

  it('rounds down from ACUSD to USD', () => {
    expect(convertAtPar(10_509_999n, 6, 2)).toBe(1050n)
  })

  it('never pays out more than it took in', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: 10n ** 20n }), (acusd) => {
        const usd = convertAtPar(acusd, 6, 2)
        expect(convertAtPar(usd, 2, 6) <= acusd).toBe(true)
      })
    )
  })
})
