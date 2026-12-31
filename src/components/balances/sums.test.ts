import { describe, expect, it } from 'vitest'

import { changeOf, gainOf, negative, shareOf, subtract } from './sums'
import { history } from './test-portfolio'

describe('sums over dollars as the API sends them', () => {
  it('subtracts to the cent', () => {
    expect(subtract('57.37', '28.13')).toBe('29.24')
    expect(subtract('1.10', '2.60')).toBe('-1.50')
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

describe('how much more there is than at the start of the range', () => {
  const at = (total: string) => ({ at: '2026-03-01T10:00:00.000Z', total })

  it('counts from the first point, to the cent, however large the amounts', () => {
    const past = { ...history(), since: null }
    expect(changeOf({ ...past, points: [at('1560.00')] }, '1666.30')).toBe(
      '106.30'
    )
    expect(changeOf({ ...past, points: [at('2.60')] }, '1.10')).toBe('-1.50')
    // Past what a number holds exactly
    expect(
      changeOf({ ...past, points: [at('0.02')] }, '90071992547409930.01')
    ).toBe('90071992547409929.99')
  })

  it('counts from nothing for an account younger than the range', () => {
    const young = { ...history(), since: '2026-02-27T10:00:00.000Z' }
    expect(changeOf({ ...young, points: [at('20.00')] }, '50.00')).toBe('50.00')
  })
})

describe('what the prices did to the total', () => {
  it('adds up with what came in and what went out to the change on screen', () => {
    // 1500.00 + 200.00 - 40.00 + 6.30 is the 1666.30 above the chart
    expect(gainOf(history(), '1666.30')).toBe('6.30')
  })

  it('adds up for an account that has less than it began with', () => {
    // 1500.00 - 900.00 - 12.40 is the 587.60 above the chart
    const down = history({ moneyIn: '0.00', moneyOut: '900.00' })
    expect(changeOf(down, '587.60')).toBe('-912.40')
    expect(gainOf(down, '587.60')).toBe('-12.40')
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
