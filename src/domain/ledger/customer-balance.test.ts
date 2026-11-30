import { describe, expect, it } from 'vitest'

import { BUCKETS, type Bucket } from './buckets'
import { customerFigures } from './customer-balance'

const row = (bucket: Bucket, amount: bigint) => ({ bucket, amount })

describe('customerFigures', () => {
  it('is all zeros for an account without rows', () => {
    expect(customerFigures([])).toEqual({
      available: 0n,
      pending: 0n,
      locked: 0n,
    })
  })

  it('takes available and locked as they are', () => {
    expect(
      customerFigures([row('available', 1_250_00n), row('locked', 75_00n)])
    ).toEqual({ available: 1_250_00n, pending: 0n, locked: 75_00n })
  })

  it('counts what is due as pending: on its way, and not spendable yet', () => {
    expect(
      customerFigures([row('pending', 100_00n), row('due', 50_000_000n)])
    ).toEqual({ available: 0n, pending: 50_010_000n, locked: 0n })
  })

  it('leaves out the buckets that are the platform own', () => {
    expect(
      customerFigures([
        row('available', 5n),
        row('reserved', 1_000n),
        row('circulation', 2_000n),
      ])
    ).toEqual({ available: 5n, pending: 0n, locked: 0n })
  })

  it('knows what to do with every bucket the ledger has', () => {
    const figures = customerFigures(BUCKETS.map((bucket) => row(bucket, 1n)))
    // available, pending and due, locked: four of the six count
    expect(figures.available + figures.pending + figures.locked).toBe(4n)
  })

  it('stays exact far past what a float holds', () => {
    const large = 9_007_199_254_740_993n
    expect(
      customerFigures([row('pending', large), row('due', large)]).pending
    ).toBe(18_014_398_509_481_986n)
  })
})
