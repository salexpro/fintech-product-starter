import { describe, expect, it } from 'vitest'

import { decodeCursor, encodeCursor } from './cursor'

const ID = '0b9f0c3e-6a52-4c1e-9a0e-3f1d2c4b5a69'
const AT = new Date('2026-03-01T10:00:00.123Z')

/** A cursor made by hand, as someone crafting one would. */
const crafted = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString('base64url')

describe('the list cursor', () => {
  it('reads back what it wrote', () => {
    expect(decodeCursor(encodeCursor({ at: AT, id: ID }))).toEqual({
      at: AT,
      id: ID,
    })
  })

  it('reads back a cursor of a named list only for that list', () => {
    const cursor = encodeCursor({ at: AT, id: ID }, 'decided')
    expect(decodeCursor(cursor, 'decided')).toEqual({ at: AT, id: ID })
    expect(decodeCursor(cursor, 'open')).toBeNull()
    expect(decodeCursor(cursor)).toBeNull()
    expect(decodeCursor(encodeCursor({ at: AT, id: ID }), 'open')).toBeNull()
  })

  it('is safe in a URL', () => {
    expect(encodeCursor({ at: AT, id: ID }, 'a list/with?odd=chars')).toMatch(
      /^[A-Za-z0-9_-]+$/
    )
  })

  it.each([
    ['text that is not a cursor', 'not-a-cursor'],
    ['an empty string', ''],
    ['JSON that is not a list', crafted({ at: AT.toISOString(), id: ID })],
    ['a list of the wrong length', crafted(['', AT.toISOString()])],
    ['a time that is not text', crafted(['', 1_700_000_000_000, ID])],
    ['an id that is not a UUID', crafted(['', AT.toISOString(), "x' OR 1=1"])],
    ['an id in capitals', crafted(['', AT.toISOString(), ID.toUpperCase()])],
    // The times a crafted cursor used to send to Postgres, which then
    // failed with a 500
    [
      'the earliest time JavaScript has',
      crafted(['', '-271821-04-20T00:00:00.000Z', ID]),
    ],
    [
      'the latest time JavaScript has',
      crafted(['', '+275760-09-13T00:00:00.000Z', ID]),
    ],
    ['year zero', crafted(['', '0000-01-01T00:00:00.000Z', ID])],
    ['a time before 1970', crafted(['', '1969-12-31T23:59:59.999Z', ID])],
    // Forms a Date reads but this never writes
    ['a date without a time', crafted(['', '2026-03-01', ID])],
    ['a time without milliseconds', crafted(['', '2026-03-01T10:00:00Z', ID])],
    [
      'a time with an offset',
      crafted(['', '2026-03-01T10:00:00.000+01:00', ID]),
    ],
    [
      'a day that does not exist',
      crafted(['', '2026-02-30T10:00:00.000Z', ID]),
    ],
    ['a time in words', crafted(['', 'March 1, 2026', ID])],
  ])('answers null for %s', (_, text) => {
    expect(decodeCursor(text)).toBeNull()
  })

  it('takes the first and last moments it allows', () => {
    for (const at of ['1970-01-01T00:00:00.000Z', '9999-12-31T23:59:59.999Z']) {
      expect(decodeCursor(crafted(['', at, ID]))).toEqual({
        at: new Date(at),
        id: ID,
      })
    }
  })
})
