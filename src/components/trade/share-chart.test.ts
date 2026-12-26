import { describe, expect, it } from 'vitest'

import { changeOf } from './PriceChange'
import { chartPoints } from './share-chart'
import type { ApiQuote } from './types'

const quote = (price: string, asOf: string) =>
  ({ symbol: 'ACME', price, asOf }) as ApiQuote

const past = {
  points: [
    { at: '2026-03-01T08:00:00.000Z', price: '99.5000' },
    { at: '2026-03-01T09:00:00.000Z', price: '101.2500' },
    { at: '2026-03-01T10:00:00.000Z', price: '100.0000' },
  ],
}

describe('the points of the chart of a price', () => {
  it('end at the quote beside it', () => {
    const now = quote('100.7500', '2026-03-01T10:00:04.000Z')
    expect(chartPoints(past, now)).toEqual([
      { at: '2026-03-01T08:00:00.000Z', value: '99.5000' },
      { at: '2026-03-01T09:00:00.000Z', value: '101.2500' },
      { at: '2026-03-01T10:00:04.000Z', value: '100.7500' },
    ])
  })

  it('keep the past where the quote is not newer, or not there', () => {
    const older = quote('1.0000', '2026-03-01T09:59:00.000Z')
    expect(chartPoints(past, older).at(-1)?.value).toBe('100.0000')
    expect(chartPoints(past, undefined)).toHaveLength(3)
    expect(chartPoints(undefined, older)).toEqual([])
  })
})

describe('the change between two prices', () => {
  it('has a direction, dollars and hundredths of a percent', () => {
    expect(changeOf('100.0000', '101.2500')).toEqual({
      direction: 'up',
      amount: '1.2500',
      percent: '1.25',
    })
    expect(changeOf('100.0000', '99.5000')).toEqual({
      direction: 'down',
      amount: '-0.5000',
      percent: '-0.50',
    })
    expect(changeOf('100.0000', '100.0000').direction).toBe('level')
  })
})
