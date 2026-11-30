import { describe, expect, it } from 'vitest'

import { mockIssuerStatusAt, type MockIssuerRequest } from './mock'
import { issuerOutcomes } from './outcomes'

const submittedAt = new Date('2026-03-01T10:00:00.000Z')
const at = (seconds: number) => new Date(submittedAt.getTime() + seconds * 1000)

const request = (usdAmount: string): MockIssuerRequest => ({
  conversionId: 'conversion_1',
  operation: 'mint',
  usdAmount,
  submittedAt: submittedAt.toISOString(),
})

describe('the mock issuer', () => {
  it('is pending until the delay has passed, then confirmed', () => {
    expect(mockIssuerStatusAt('ref', request('50.00'), at(19), 20)).toEqual({
      ref: 'ref',
      status: 'pending',
      reason: null,
    })
    expect(mockIssuerStatusAt('ref', request('50.00'), at(20), 20)).toEqual({
      ref: 'ref',
      status: 'confirmed',
      reason: null,
    })
  })

  it('fails on chain for an amount that ends in 66 cents, after the delay', () => {
    expect(mockIssuerStatusAt('ref', request('20.66'), at(5), 20).status).toBe(
      'pending'
    )
    expect(mockIssuerStatusAt('ref', request('20.66'), at(20), 20)).toEqual({
      ref: 'ref',
      status: 'failed',
      reason: 'CHAIN_FAILED',
    })
  })

  it('has one table with a refusal at submit and a failure on chain', () => {
    expect(issuerOutcomes.outcomeOf(20_13n)).toBe('rejected')
    expect(issuerOutcomes.outcomeOf(20_66n)).toBe('chain_failed')
    expect(issuerOutcomes.outcomeOf(20_00n)).toBeNull()
  })
})
