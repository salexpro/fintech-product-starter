import { describe, expect, it } from 'vitest'

import { withinWords } from './arrival'

describe('withinWords', () => {
  it.each([
    [0, 'within half a minute'],
    [20, 'within half a minute'],
    [40, 'within a minute'],
    [60, 'within 2 minutes'],
    [600, 'within 11 minutes'],
    [3_600, 'within 2 hours'],
    [86_400, 'within 2 days'],
    [3 * 86_400 - 1, 'within 3 days'],
  ])('says %i seconds as "%s"', (seconds, words) => {
    expect(withinWords(seconds)).toBe(words)
  })

  it('refuses a time before the start', () => {
    expect(() => withinWords(-1)).toThrow(RangeError)
  })
})
