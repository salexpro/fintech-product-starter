import { describe, expect, it } from 'vitest'

import { history, portfolio } from './test-portfolio'
import { pointsOf } from './total-chart'

describe('the points of the chart of a total', () => {
  // The prices moved since the past was read
  const later = { asOf: '2026-03-01T10:00:15.000Z', total: '1667.10' }

  it('end at the total that stands above it', () => {
    const points = pointsOf(history(), portfolio(later))
    expect(points).toHaveLength(3)
    expect(points.at(-1)).toEqual({ at: later.asOf, value: later.total })
    // The past stays as it was
    expect(points[0].value).toBe('1500.00')
  })

  it('stay as they are while the total is not known, or older than they are', () => {
    const last = { at: '2026-03-01T10:00:00.000Z', value: '1666.30' }
    expect(pointsOf(history(), undefined).at(-1)).toEqual(last)
    const unknown = portfolio({ ...later, total: null })
    expect(pointsOf(history(), unknown).at(-1)).toEqual(last)
    const earlier = portfolio({
      asOf: '2026-03-01T09:00:00.000Z',
      total: '1.00',
    })
    expect(pointsOf(history(), earlier).at(-1)).toEqual(last)
  })

  it('are none for a customer who never had anything', () => {
    expect(pointsOf(history({ points: [] }), portfolio())).toEqual([])
  })
})
