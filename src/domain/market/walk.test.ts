import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { INSTRUMENTS, type InstrumentSymbol } from '../money/assets'
import {
  BAND_BPS,
  isInstrumentSymbol,
  MAX_STEP_BPS,
  maxPriceStep,
  PRICE_ANCHORS,
  PRICE_BUCKET_MS,
  priceBand,
  priceBucketOf,
  priceBucketStart,
  simulatedPrice,
  simulatedPriceAt,
} from './walk'

const SYMBOLS = Object.keys(INSTRUMENTS) as InstrumentSymbol[]
const symbols = fc.constantFrom(...SYMBOLS)
// From 1970 to past the year 2500, in five second buckets
const buckets = fc.integer({ min: 0, max: 3_400_000_000 })

describe('simulatedPrice', () => {
  it('has an anchor for every instrument', () => {
    expect(Object.keys(PRICE_ANCHORS).sort()).toEqual([...SYMBOLS].sort())
    for (const symbol of SYMBOLS) expect(PRICE_ANCHORS[symbol] > 0n).toBe(true)
  })

  it('gives the same price for the same symbol and bucket, every time', () => {
    fc.assert(
      fc.property(symbols, buckets, (symbol, bucket) => {
        expect(simulatedPrice(symbol, bucket)).toBe(
          simulatedPrice(symbol, bucket)
        )
      })
    )
  })

  // Written down once. A change to the walk that moves any price, on
  // any machine, fails here.
  it('gives these prices on every machine', () => {
    expect(
      SYMBOLS.map((symbol) => [
        symbol,
        simulatedPrice(symbol, 0).toString(),
        simulatedPrice(symbol, 361_000_000).toString(),
        simulatedPrice(symbol, 361_000_001).toString(),
      ])
    ).toMatchInlineSnapshot(`
      [
        [
          "ACME",
          "1301089",
          "1300814",
          "1301649",
        ],
        [
          "NOVA",
          "465683",
          "472923",
          "472870",
        ],
        [
          "ORBT",
          "190067",
          "186845",
          "186911",
        ],
      ]
    `)
  })

  it('stays inside the band around the anchor, so it never reaches zero', () => {
    fc.assert(
      fc.property(symbols, buckets, (symbol, bucket) => {
        const price = simulatedPrice(symbol, bucket)
        const { low, high } = priceBand(symbol)
        expect(price >= low).toBe(true)
        expect(price <= high).toBe(true)
        expect(low > 0n).toBe(true)
      })
    )
  })

  it('keeps the band well away from zero for every instrument', () => {
    expect(BAND_BPS).toBe(512n)
    for (const symbol of SYMBOLS) {
      const { low, high } = priceBand(symbol)
      const anchor = PRICE_ANCHORS[symbol]
      // Never more than 5.12 percent from the anchor
      expect((anchor - low) * 10_000n <= anchor * BAND_BPS).toBe(true)
      expect((high - anchor) * 10_000n <= anchor * BAND_BPS).toBe(true)
      expect(low * 100n > anchor * 94n).toBe(true)
    }
  })

  it('moves by at most a small step from one bucket to the next', () => {
    fc.assert(
      fc.property(symbols, buckets, (symbol, bucket) => {
        const before = simulatedPrice(symbol, bucket)
        const after = simulatedPrice(symbol, bucket + 1)
        const step = after > before ? after - before : before - after
        expect(step <= maxPriceStep(symbol)).toBe(true)
      })
    )
  })

  it('holds the step limit across a long unbroken run, the joins included', () => {
    for (const symbol of SYMBOLS) {
      const limit = maxPriceStep(symbol)
      let previous = simulatedPrice(symbol, 361_000_000)
      // Three hours of buckets: every join of every wave several times
      for (let offset = 1; offset <= 2_160; offset += 1) {
        const price = simulatedPrice(symbol, 361_000_000 + offset)
        const step = price > previous ? price - previous : previous - price
        expect(step <= limit).toBe(true)
        previous = price
      }
    }
  })

  it('says a small step is a tenth of a percent of the anchor', () => {
    expect(MAX_STEP_BPS).toBe(10n)
    expect(maxPriceStep('ACME')).toBe(1_284n)
  })

  it('does move: over an hour the price is not one flat line', () => {
    for (const symbol of SYMBOLS) {
      const seen = new Set<bigint>()
      for (let offset = 0; offset < 720; offset += 1) {
        seen.add(simulatedPrice(symbol, 361_000_000 + offset))
      }
      expect(seen.size).toBeGreaterThan(100)
    }
  })

  it('gives each instrument a walk of its own', () => {
    const shape = (symbol: InstrumentSymbol) =>
      Array.from({ length: 20 }, (_, offset) => {
        const at = 361_000_000 + offset * 6
        return simulatedPrice(symbol, at + 6) > simulatedPrice(symbol, at)
      }).join()
    expect(new Set(SYMBOLS.map(shape)).size).toBe(SYMBOLS.length)
  })

  it('refuses a symbol that is not an instrument and a bucket that is not one', () => {
    expect(() => simulatedPrice('USD' as InstrumentSymbol, 1)).toThrow(
      RangeError
    )
    expect(() => simulatedPrice('ACME', -1)).toThrow(RangeError)
    expect(() => simulatedPrice('ACME', 1.5)).toThrow(RangeError)
  })
})

describe('priceBucketOf', () => {
  it('cuts time into buckets of five seconds', () => {
    expect(PRICE_BUCKET_MS).toBe(5_000)
    expect(priceBucketOf(new Date(0))).toBe(0)
    expect(priceBucketOf(new Date(4_999))).toBe(0)
    expect(priceBucketOf(new Date(5_000))).toBe(1)
    expect(priceBucketOf(new Date('2026-03-01T10:00:07.250Z'))).toBe(
      priceBucketOf(new Date('2026-03-01T10:00:05.000Z'))
    )
  })

  it('agrees with the start of its bucket for any moment', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 17_000_000_000_000 }), (ms) => {
        const bucket = priceBucketOf(new Date(ms))
        const start = priceBucketStart(bucket).getTime()
        expect(start <= ms).toBe(true)
        expect(ms - start < PRICE_BUCKET_MS).toBe(true)
        expect(priceBucketOf(new Date(start))).toBe(bucket)
      })
    )
  })

  it('refuses a time that is not one', () => {
    expect(() => priceBucketOf(new Date(Number.NaN))).toThrow(RangeError)
    expect(() => priceBucketOf(new Date(-1))).toThrow(RangeError)
  })

  it('gives one price to every moment of a bucket', () => {
    const start = new Date('2026-03-01T10:00:05.000Z')
    const end = new Date('2026-03-01T10:00:09.999Z')
    expect(simulatedPriceAt('NOVA', start)).toBe(simulatedPriceAt('NOVA', end))
  })
})

describe('isInstrumentSymbol', () => {
  it('knows the instruments and nothing else', () => {
    for (const symbol of SYMBOLS) expect(isInstrumentSymbol(symbol)).toBe(true)
    for (const other of ['USD', 'ACUSD', 'acme', '', 'toString', null, 7]) {
      expect(isInstrumentSymbol(other)).toBe(false)
    }
  })
})
