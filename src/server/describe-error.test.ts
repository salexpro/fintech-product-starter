import { DrizzleQueryError } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'

import { describeError, MAX_ERROR_LENGTH } from './describe-error'

// No database here. What the outbox stores of it is tested against Postgres
// in outbox/outbox.integration.test.ts.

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
    for (let level = 1; level < 200; level += 1) {
      deep = new Error(`level ${level}`, { cause: deep })
    }
    // The root and the wrappers nearest to it, as many as fit
    const described = describeError(deep)
    expect(described).toMatch(
      /^Error: level 0; via Error: level 1; via Error: level 2; /
    )
    expect(described.length).toBeLessThanOrEqual(MAX_ERROR_LENGTH)
  })

  it('keeps the root of a chain deeper than five', () => {
    let error: Error = new Error('ROOT CAUSE division by zero')
    for (let level = 1; level <= 6; level += 1) {
      error = new Error(`wrap ${level}`, { cause: error })
    }
    expect(describeError(error)).toBe(
      'Error: ROOT CAUSE division by zero; via Error: wrap 1; via Error: wrap 2; via Error: wrap 3; via Error: wrap 4; via Error: wrap 5; via Error: wrap 6'
    )
  })

  it('names a database it could not reach, by the error under the AggregateError', () => {
    // What pg and Node throw when no address of the host answers
    const refused = (port: number) =>
      Object.assign(new Error(`connect ECONNREFUSED 127.0.0.1:${port}`), {
        code: 'ECONNREFUSED',
        syscall: 'connect',
      })
    const unreachable = new AggregateError([refused(5432), refused(5433)], '')
    const query = new DrizzleQueryError('select 1', [], unreachable)

    expect(describeError(query)).toBe(
      'Error: connect ECONNREFUSED 127.0.0.1:5432 [ECONNREFUSED]; via Error: Failed query: select 1'
    )
  })

  it('keeps a Node system code, and a message an AggregateError has', () => {
    const timeout = Object.assign(new Error('getaddrinfo EAI_AGAIN db'), {
      code: 'EAI_AGAIN',
    })
    expect(describeError(timeout)).toBe(
      'Error: getaddrinfo EAI_AGAIN db [EAI_AGAIN]'
    )
    // A code that is neither kind is left out
    expect(
      describeError(Object.assign(new Error('odd'), { code: 'not-a-code' }))
    ).toBe('Error: odd')
    expect(
      describeError(new AggregateError([new Error('one')], 'Both failed'))
    ).toBe('AggregateError: Both failed')
  })

  it('never throws, whatever it is given', () => {
    const bare = Object.create(null) as object
    const hostile = {
      toString() {
        throw new Error('no text for you')
      },
    }
    expect(describeError(bare)).toBe('[object Object]')
    expect(describeError(hostile)).toBe('[object Object]')
    expect(describeError(new Error('outer', { cause: bare }))).toBe(
      '[object Object]; via Error: outer'
    )
    expect(describeError(Symbol('odd'))).toBe('Symbol(odd)')
    const getter = new Error('x')
    Object.defineProperty(getter, 'cause', {
      get() {
        throw new Error('no cause for you')
      },
    })
    expect(describeError(getter)).toBe('An error that could not be described')
  })

  it('holds nothing a text column refuses', () => {
    const described = describeError(new Error('bad\u0000input, cut \ud83d'))
    expect(described).toBe('Error: bad�input, cut �')
  })
})
