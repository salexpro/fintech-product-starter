import { describe, expect, it } from 'vitest'

import { isSameTour, otherTourMessage } from './journeys'

describe('the journey of a demo record', () => {
  it('is not asked outside demo mode', () => {
    expect(isSameTour(undefined)).toBe(true)
  })

  it('leaves a record with no journey open to every caller', () => {
    expect(isSameTour({ record: null, caller: null })).toBe(true)
    expect(isSameTour({ record: null, caller: 'journey-a' })).toBe(true)
  })

  it('opens a record to the browser that holds its journey', () => {
    expect(isSameTour({ record: 'journey-a', caller: 'journey-a' })).toBe(true)
  })

  it('closes a record to another browser, and to one with no journey', () => {
    expect(isSameTour({ record: 'journey-a', caller: 'journey-b' })).toBe(false)
    expect(isSameTour({ record: 'journey-a', caller: null })).toBe(false)
  })

  it('names the staff person who fits the action', () => {
    expect(otherTourMessage('Riley')).toBe(
      "This belongs to another visitor's tour; continue as Riley from the same browser that made it."
    )
    expect(otherTourMessage('Morgan')).toContain('continue as Morgan')
  })
})
