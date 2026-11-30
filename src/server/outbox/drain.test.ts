import { DrizzleQueryError } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'

import { describeError, MAX_ERROR_LENGTH } from './drain'

// No database here. What the drain stores is tested against Postgres
// in outbox.integration.test.ts.

/** An error as pg throws it for a failed statement. */
function databaseError(message: string, code: string) {
  const error = new Error(message) as Error & { code: string }
  error.name = 'error'
  error.code = code
  return error
}

describe('describeError', () => {
  it('reads an error that has no cause as its name and message', () => {
    expect(describeError(new TypeError('provider is down'))).toBe(
      'TypeError: provider is down'
    )
    expect(describeError('a plain string')).toBe('a plain string')
    expect(describeError(42)).toBe('42')
  })

  it('puts the cause first, with its code, then what it came through', () => {
    const query = new DrizzleQueryError(
      'select 1/0',
      [],
      databaseError('division by zero', '22012')
    )
    expect(describeError(query)).toBe(
      'error: division by zero [22012]; via Error: Failed query: select 1/0'
    )
  })

  it('never holds the parameters of a query', () => {
    const secret = 'acct-4111-1111-1111'
    const query = new DrizzleQueryError(
      'insert into "things" ("id", "note") values ($1, $2)',
      [1, secret],
      databaseError(`invalid input syntax for type uuid: "${secret}"`, '22P02')
    )
    const described = describeError(query)
    expect(described).not.toContain(secret)
    expect(described).toBe(
      'error: invalid input syntax for type uuid [22P02]; via Error: Failed query: insert into "things" ("id", "note") values ($1, $2)'
    )

    // A wrapper that copied the message of a query error
    const copied = new Error(`Failed query: select $1\nparams: ${secret}`)
    expect(describeError(copied)).toBe('Error: Failed query: select $1')

    const outOfRange = databaseError(
      `value "${secret}" is out of range for type integer`,
      '22003'
    )
    expect(describeError(outOfRange)).not.toContain(secret)
  })

  it('keeps a long statement short, and the cause in front of it', () => {
    const statement = `select ${'x, '.repeat(400)}1`
    const described = describeError(
      new DrizzleQueryError(
        statement,
        [],
        new Error('timeout exceeded when trying to connect')
      )
    )
    expect(described).toMatch(
      /^Error: timeout exceeded when trying to connect; via Error: Failed query: select x, x, /
    )
    expect(described.length).toBeLessThan(250)
  })

  it('stays within its length', () => {
    const described = describeError(new Error('y'.repeat(2_000)))
    expect(described).toHaveLength(MAX_ERROR_LENGTH)
    expect(described.endsWith('...')).toBe(true)
  })

  it('stops at a chain of causes that loops, or goes on too long', () => {
    const first = new Error('first')
    const second = new Error('second', { cause: first })
    first.cause = second
    expect(describeError(first)).toBe('Error: second; via Error: first')

    let deep: Error = new Error('level 0')
    for (let level = 1; level < 20; level += 1) {
      deep = new Error(`level ${level}`, { cause: deep })
    }
    expect(describeError(deep).split('; ')).toHaveLength(5)
  })

  it('holds nothing a text column refuses', () => {
    const described = describeError(new Error('bad\u0000input, cut \ud83d'))
    expect(described).toBe('Error: bad�input, cut �')
  })
})
