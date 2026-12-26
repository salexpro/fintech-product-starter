import { describe, expect, it } from 'vitest'

import { gainOf, negative, shareOf, subtract } from './sums'
import { history } from './test-portfolio'

describe('sums over dollars as the API sends them', () => {
  it('subtracts to the cent, however large the amounts', () => {
    expect(subtract('1666.30', '1560.00')).toBe('106.30')
    expect(subtract('1.10', '2.60')).toBe('-1.50')
    // Past what a number holds exactly
    expect(subtract('90071992547409930.01', '0.02')).toBe(
      '90071992547409929.99'
    )
  })

  it('turns an amount into the same one on its way out', () => {
    expect(negative('40.00')).toBe('-40.00')
    // Never "-0.00"
    expect(negative('0.00')).toBe('0.00')
  })

  it('says what part of the total an amount is, with one decimal', () => {
    expect(shareOf('256.80', '1666.30')).toBe('15.4')
    expect(shareOf('1666.30', '1666.30')).toBe('100.0')
    expect(shareOf('0.01', '1666.30')).toBe('0.0')
  })
})

describe('what the prices did to the total', () => {
  it('adds up with what came in and what went out to the change on screen', () => {
    // 1500.00 + 200.00 - 40.00 + 6.30 is the 1666.30 above the chart
    expect(gainOf(history(), '1666.30')).toBe('6.30')
  })

  it('counts from nothing for an account that began inside the range', () => {
    const young = history({
      since: '2026-02-10T10:00:00.000Z',
      // The first point stands after the first money, not before it
      points: [{ at: '2026-02-10T10:00:00.000Z', total: '200.00' }],
      moneyIn: '200.00',
      moneyOut: '0.00',
    })
    expect(gainOf(young, '205.00')).toBe('5.00')
  })
})
