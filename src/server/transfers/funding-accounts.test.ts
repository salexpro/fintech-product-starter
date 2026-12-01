import { describe, expect, it } from 'vitest'

import { FUNDING_SOURCES } from '~domain/transfers/funding-sources'

import { fundingAccountNumber } from './funding-accounts'

describe('the account numbers of the demo funding sources', () => {
  it('gives each source a made-up number that ends as the source says', () => {
    for (const source of FUNDING_SOURCES) {
      const number = fundingAccountNumber(source.id)
      expect(number).toMatch(/^\d{10}$/)
      expect(number.endsWith(source.accountEnding)).toBe(true)
      // Never the internal id a real provider could not read
      expect(number).not.toContain(source.id)
    }
  })

  it('keeps the numbers apart, and apart from the mock watch list', () => {
    const numbers = FUNDING_SOURCES.map((source) =>
      fundingAccountNumber(source.id)
    )
    expect(new Set(numbers).size).toBe(numbers.length)
    expect(numbers.some((number) => number.startsWith('99'))).toBe(false)
  })

  it('refuses an id that is not a funding source', () => {
    expect(() => fundingAccountNumber('fs_unknown')).toThrow(/funding source/)
  })
})
