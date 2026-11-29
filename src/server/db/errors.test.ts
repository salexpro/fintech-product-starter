import { describe, expect, it } from 'vitest'

import { isDatabaseUnavailable } from './errors'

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
  ])('is false for SQLSTATE %s (%s)', (code) => {
    expect(isDatabaseUnavailable(withCode(code))).toBe(false)
  })

  it('is false for anything that is not a database being away', () => {
    expect(isDatabaseUnavailable(new Error('boom'))).toBe(false)
    expect(isDatabaseUnavailable('ECONNREFUSED')).toBe(false)
    expect(isDatabaseUnavailable(null)).toBe(false)
  })
})
