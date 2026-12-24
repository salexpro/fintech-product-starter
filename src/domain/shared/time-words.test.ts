import { describe, expect, it } from 'vitest'

import { durationInWords, limitInWords, utcTimeInWords } from './time-words'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

describe('durationInWords', () => {
  it.each([
    [0, 'less than a minute'],
    [59_999, 'less than a minute'],
    [MINUTE, '1 minute'],
    [59 * MINUTE, '59 minutes'],
    [HOUR, '1 hour'],
    [36 * HOUR, '36 hours'],
    [48 * HOUR - 1, '47 hours'],
    [48 * HOUR, '2 days'],
    [71 * HOUR, '2 days'],
    [-5, 'less than a minute'],
    [Number.NaN, 'less than a minute'],
  ])('says %d ms as %s', (ms, words) => {
    expect(durationInWords(ms)).toBe(words)
  })
})

describe('limitInWords', () => {
  it.each([
    [30 * MINUTE, '30 minutes'],
    [HOUR, '1 hour'],
    [90 * MINUTE, '90 minutes'],
    [24 * HOUR, '24 hours'],
    [36 * HOUR, '36 hours'],
    [48 * HOUR, '2 days'],
    [49 * HOUR, '49 hours'],
  ])('says %d ms as %s, with nothing left out', (ms, words) => {
    expect(limitInWords(ms)).toBe(words)
  })

  it('says nothing of what is no length of time', () => {
    expect(() => limitInWords(Number.NaN)).toThrow(RangeError)
  })
})

describe('utcTimeInWords', () => {
  it('says the day and the time, in UTC wherever it runs', () => {
    expect(utcTimeInWords(new Date('2026-03-04T09:05:59Z'))).toBe(
      '4 Mar, 09:05 UTC'
    )
    expect(utcTimeInWords(new Date('2026-12-31T23:30:00-02:00'))).toBe(
      '1 Jan, 01:30 UTC'
    )
  })
})
