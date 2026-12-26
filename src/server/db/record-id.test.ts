import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { fillRecordId, REQUEST_TABLES, requestRecordId } from './record-id'

const UUID_V5 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

describe('requestRecordId', () => {
  const customerId = '6f1c0d1e-4a55-4b8e-9d0a-0c5b5f1f2a01'
  const key = '0d2f7f86-6a0e-4a52-8c4b-9b2f3f1f7c11' // Made up, gitleaks:allow

  it('is the same for the same table, customer and key, and never changes', () => {
    // Written out: another namespace or another way to join the parts
    // would give every record in a live database a second id
    expect(requestRecordId('transfers', customerId, key)).toBe(
      '72c87d62-9983-5103-9157-ecc472a6df89'
    )
    expect(requestRecordId('transfers', customerId, key)).toMatch(UUID_V5)
  })

  it('differs for another customer, another key and another table', () => {
    const ids = [
      ...REQUEST_TABLES.map((table) => requestRecordId(table, customerId, key)),
      requestRecordId('transfers', randomUUID(), key),
      requestRecordId('transfers', customerId, randomUUID()),
    ]
    expect(new Set(ids).size).toBe(ids.length)
  })

  it.each([null, undefined])('is new on every call for the key %s', (none) => {
    const [one, other] = [
      requestRecordId('orders', customerId, none),
      requestRecordId('orders', customerId, none),
    ]
    expect(one).not.toBe(other)
  })
})

describe('fillRecordId', () => {
  const orderId = 'a3b0c442-98fc-4c14-9afb-f4c8996fb924'

  it('is the same for the same order and broker id, and never changes', () => {
    expect(fillRecordId(orderId, 'fill-1')).toBe(
      '31d20073-756a-5de8-a8b3-fca82492fc76'
    )
    expect(fillRecordId(orderId, 'fill-1')).toMatch(UUID_V5)
  })

  it('differs for another order, though a broker may count from one in each', () => {
    expect(fillRecordId(orderId, 'fill-1')).not.toBe(
      fillRecordId(orderId, 'fill-2')
    )
    expect(fillRecordId(randomUUID(), 'fill-1')).not.toBe(
      fillRecordId(orderId, 'fill-1')
    )
  })

  it('keeps the parts apart, whatever the broker puts in its id', () => {
    expect(fillRecordId('a","b', 'c')).not.toBe(fillRecordId('a', 'b","c'))
  })
})
