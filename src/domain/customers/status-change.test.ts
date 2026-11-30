import { describe, expect, it } from 'vitest'

import { CUSTOMER_STATUSES, type CustomerStatus } from './customer'
import {
  CUSTOMER_STATUS_ERROR_CODES,
  customerStatusMachine,
  decideStatusChange,
} from './status-change'

describe('customerStatusMachine', () => {
  it('starts active and ends closed', () => {
    expect(customerStatusMachine.initial).toBe('active')
    expect(customerStatusMachine.terminal).toEqual(['closed'])
    expect(customerStatusMachine.states).toEqual(CUSTOMER_STATUSES)
  })

  it('lets an account be restricted, restored and closed', () => {
    expect(customerStatusMachine.next('active')).toEqual([
      'restricted',
      'closed',
    ])
    expect(customerStatusMachine.next('restricted')).toEqual([
      'active',
      'closed',
    ])
    expect(customerStatusMachine.next('closed')).toEqual([])
  })
})

describe('decideStatusChange: the whole matrix', () => {
  const changed = { allowed: true, changed: true }
  const same = { allowed: true, changed: false }
  const refused = {
    allowed: false,
    code: 'CUSTOMER_CLOSED',
    reason: expect.stringContaining('cannot be reopened'),
  }

  // Written out by hand, one row per pair
  const matrix: [CustomerStatus, CustomerStatus, unknown][] = [
    ['active', 'active', same],
    ['active', 'restricted', changed],
    ['active', 'closed', changed],
    ['restricted', 'active', changed],
    ['restricted', 'restricted', same],
    ['restricted', 'closed', changed],
    ['closed', 'active', refused],
    ['closed', 'restricted', refused],
    ['closed', 'closed', same],
  ]

  it('has a row for every pair of statuses', () => {
    expect(matrix).toHaveLength(CUSTOMER_STATUSES.length ** 2)
  })

  it.each(matrix)('%s to %s', (from, to, expected) => {
    expect(decideStatusChange({ from, to })).toEqual(expected)
  })
})

describe('the status error codes', () => {
  it('are stable', () => {
    expect(CUSTOMER_STATUS_ERROR_CODES).toEqual({ closed: 'CUSTOMER_CLOSED' })
  })
})
