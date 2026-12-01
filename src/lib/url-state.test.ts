import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import {
  CURSOR_PARAM,
  defineUrlState,
  readUrlState,
  UrlStateError,
  writeUrlState,
} from './url-state'

const filters = defineUrlState({
  state: z.enum(['parked', 'failed', 'all']).default('parked'),
  reference: z.string().trim().max(20).default(''),
  limit: z.coerce.number().int().min(1).max(100).default(25),
})

const params = (search: string) => new URLSearchParams(search)

describe('defineUrlState', () => {
  it('reads the default of every field', () => {
    expect(filters.defaults).toEqual({
      state: 'parked',
      reference: '',
      limit: 25,
    })
  })

  it('refuses a field without a default', () => {
    expect(() => defineUrlState({ state: z.enum(['a', 'b']) })).toThrow(
      UrlStateError
    )
  })

  it('takes no true or false, which the query string cannot hold', () => {
    // "false" is a truthy string to z.coerce.boolean, and z.boolean
    // refuses text: a boolean never comes back from the URL as written
    expect(() =>
      // @ts-expect-error Use a string enum, such as 'yes' | 'no'
      defineUrlState({ archived: z.boolean().default(false) })
    ).toThrow(/string enum/)
    expect(() =>
      // @ts-expect-error The same with coercion
      defineUrlState({ archived: z.coerce.boolean().default(false) })
    ).toThrow(UrlStateError)
  })

  it('keeps the name of the cursor for the cursor', () => {
    expect(() =>
      defineUrlState({ [CURSOR_PARAM]: z.string().default('') })
    ).toThrow(/page cursor/)
  })
})

describe('readUrlState', () => {
  it('gives the defaults for a URL that says nothing', () => {
    expect(readUrlState(filters, params(''))).toEqual({
      values: { state: 'parked', reference: '', limit: 25 },
      cursor: null,
    })
    expect(readUrlState(filters, null).values).toEqual(filters.defaults)
  })

  it('reads each value through its schema', () => {
    expect(
      readUrlState(
        filters,
        params('state=failed&reference=%20ref-7%20&limit=50&cursor=abc')
      )
    ).toEqual({
      values: { state: 'failed', reference: 'ref-7', limit: 50 },
      cursor: 'abc',
    })
  })

  it('falls back to the default for a value the schema refuses, field by field', () => {
    expect(
      readUrlState(
        filters,
        params('state=bogus&reference=far-too-long-for-the-field&limit=7')
      ).values
    ).toEqual({ state: 'parked', reference: '', limit: 7 })
    expect(readUrlState(filters, params('limit=0')).values.limit).toBe(25)
    expect(readUrlState(filters, params('limit=1e3')).values.limit).toBe(25)
  })

  it('reads an empty cursor as the first page', () => {
    expect(readUrlState(filters, params('cursor=')).cursor).toBeNull()
  })
})

describe('writeUrlState', () => {
  it('leaves a value equal to its default out of the URL', () => {
    expect(
      writeUrlState(filters, params('state=failed'), {
        values: { state: 'parked' },
      })
    ).toBe('')
    expect(
      writeUrlState(filters, params(''), {
        values: { state: 'all', limit: 25 },
      })
    ).toBe('state=all')
  })

  it('drops the cursor when a filter changes', () => {
    expect(
      writeUrlState(filters, params('state=failed&cursor=abc'), {
        values: { state: 'all' },
      })
    ).toBe('state=all')
  })

  it('keeps the cursor when nothing changed', () => {
    expect(
      writeUrlState(filters, params('state=failed&cursor=abc'), {
        values: { state: 'failed' },
      })
    ).toBe('state=failed&cursor=abc')
  })

  it('compares with what the URL shows, so a bad value counts as its default', () => {
    // The URL says "bogus", which reads as parked: choosing parked again
    // changes nothing on screen, and the bad value goes
    expect(
      writeUrlState(filters, params('state=bogus&cursor=abc'), {
        values: { state: 'parked' },
      })
    ).toBe('cursor=abc')
  })

  it('moves the cursor, and goes back to the first page', () => {
    expect(
      writeUrlState(filters, params('state=all'), { cursor: 'next-1' })
    ).toBe('state=all&cursor=next-1')
    expect(
      writeUrlState(filters, params('state=all&cursor=next-1'), {
        cursor: null,
      })
    ).toBe('state=all')
  })

  it('leaves parameters it does not know as they are', () => {
    expect(
      writeUrlState(filters, params('tab=open&state=failed'), {
        values: { state: 'all' },
      })
    ).toBe('tab=open&state=all')
  })

  it('writes text as it is, escaped for a URL', () => {
    expect(
      writeUrlState(filters, params(''), { values: { reference: 'a&b c' } })
    ).toBe('reference=a%26b+c')
  })
})
