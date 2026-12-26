import { describe, expect, it } from 'vitest'

import { isDatabaseUnavailable, isIdempotencyKeyViolation } from './errors'

const withCode = (code: string, message = 'failed') =>
  Object.assign(new Error(message), { code })

describe('isDatabaseUnavailable', () => {
  it.each(['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'ECONNRESET'])(
    'is true for %s',
    (code) => {
      expect(isDatabaseUnavailable(withCode(code))).toBe(true)
    }
  )

  it.each([
    ['08006', 'connection failure'],
    ['53300', 'too many connections'],
    ['57P01', 'admin shutdown'],
    ['57P03', 'cannot connect now'],
    ['25P03', 'a transaction that did nothing for too long'],
    ['25P04', 'a transaction that took too long'],
  ])('is true for SQLSTATE %s (%s)', (code) => {
    expect(isDatabaseUnavailable(withCode(code))).toBe(true)
  })

  it('reads the message of a pool timeout, which has no code', () => {
    expect(
      isDatabaseUnavailable(
        new Error('timeout exceeded when trying to connect')
      )
    ).toBe(true)
    expect(
      isDatabaseUnavailable(new Error('Connection terminated unexpectedly'))
    ).toBe(true)
  })

  it('knows a connection that ended while nobody asked it anything', () => {
    const gone =
      'Client has encountered a connection error and is not queryable'
    expect(isDatabaseUnavailable(new Error(gone))).toBe(true)
  })

  it('finds the cause under a wrapper', () => {
    const wrapped = new Error('Failed query: select 1', {
      cause: new Error('driver', { cause: withCode('ECONNREFUSED') }),
    })
    expect(isDatabaseUnavailable(wrapped)).toBe(true)
  })

  it('looks inside the errors of a failed connect', () => {
    const connect = new AggregateError([withCode('ECONNREFUSED')], 'connect')
    expect(isDatabaseUnavailable(connect)).toBe(true)
  })

  it.each([
    ['23505', 'a unique violation'],
    ['23514', 'a failed CHECK'],
    ['42P01', 'a missing table'],
    ['40001', 'a serialization failure'],
    ['25P02', 'a statement after one that failed'],
  ])('is false for SQLSTATE %s (%s)', (code) => {
    expect(isDatabaseUnavailable(withCode(code))).toBe(false)
  })

  it('is false for anything that is not a database being away', () => {
    expect(isDatabaseUnavailable(new Error('boom'))).toBe(false)
    expect(isDatabaseUnavailable('ECONNREFUSED')).toBe(false)
    expect(isDatabaseUnavailable(null)).toBe(false)
  })
})

describe('isIdempotencyKeyViolation', () => {
  const violation = (constraint: string, code = '23505') =>
    Object.assign(new Error('duplicate key value violates unique constraint'), {
      code,
      constraint,
    })

  it('finds a unique violation of an index named for an idempotency key, through the causes', () => {
    const pg = violation('transfers_idempotency_key')
    expect(isIdempotencyKeyViolation(pg)).toBe(true)
    expect(
      isIdempotencyKeyViolation(new Error('Failed query', { cause: pg }))
    ).toBe(true)
  })

  it.each(['transfers_pkey', 'orders_pkey', 'conversions_pkey'])(
    'finds one of %s, an id made from the key',
    (constraint) => {
      expect(isIdempotencyKeyViolation(violation(constraint))).toBe(true)
    }
  )

  it.each([
    ['another unique index', violation('transfers_reference_key')],
    ['the primary key of any other table', violation('customers_pkey')],
    ['a fill reported twice', violation('order_fills_pkey')],
    [
      'another error on that index',
      violation('transfers_idempotency_key', '23503'),
    ],
    [
      'an error with no constraint',
      Object.assign(new Error('x'), { code: '23505' }),
    ],
    [
      'something that is not an error',
      { code: '23505', constraint: 'a_idempotency_key' },
    ],
  ])('leaves out %s', (_, error) => {
    expect(isIdempotencyKeyViolation(error)).toBe(false)
  })

  it('stops at a chain of causes that loops', () => {
    const first = new Error('first')
    first.cause = new Error('second', { cause: first })
    expect(isIdempotencyKeyViolation(first)).toBe(false)
  })
})
