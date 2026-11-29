import { describe, expect, it } from 'vitest'

import { getPaginationItems } from './Pagination'

describe('getPaginationItems', () => {
  it('lists every page when they fit', () => {
    expect(getPaginationItems(1, 5)).toEqual([1, 2, 3, 4, 5])
    expect(getPaginationItems(4, 7)).toEqual([1, 2, 3, 4, 5, 6, 7])
  })

  it('adds an ellipsis at the end near the start', () => {
    expect(getPaginationItems(2, 10)).toEqual([
      1,
      2,
      3,
      4,
      5,
      'ellipsis-end',
      10,
    ])
  })

  it('adds ellipses on both sides in the middle', () => {
    expect(getPaginationItems(6, 10)).toEqual([
      1,
      'ellipsis-start',
      5,
      6,
      7,
      'ellipsis-end',
      10,
    ])
  })

  it('adds an ellipsis at the start near the end', () => {
    expect(getPaginationItems(9, 10)).toEqual([
      1,
      'ellipsis-start',
      6,
      7,
      8,
      9,
      10,
    ])
  })

  it('always shows the same number of slots once pages overflow', () => {
    for (let page = 1; page <= 20; page++) {
      expect(getPaginationItems(page, 20)).toHaveLength(7)
    }
  })

  it('clamps an out-of-range page and handles no pages', () => {
    expect(getPaginationItems(99, 3)).toEqual([1, 2, 3])
    expect(getPaginationItems(1, 0)).toEqual([])
  })
})
