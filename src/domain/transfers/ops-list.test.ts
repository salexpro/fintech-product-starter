import { describe, expect, it } from 'vitest'

import { opsListOrderOf } from './ops-list'
import { TRANSFER_STATES } from './states'

describe('opsListOrderOf', () => {
  it('puts the parked queue oldest park first, and every other list newest first', () => {
    expect(opsListOrderOf('parked')).toBe('parked_first')
    expect(opsListOrderOf(undefined)).toBe('newest')
    for (const state of TRANSFER_STATES) {
      if (state !== 'parked') expect(opsListOrderOf(state)).toBe('newest')
    }
  })
})
