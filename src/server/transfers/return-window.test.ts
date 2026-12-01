import { describe, expect, it } from 'vitest'

import {
  BANK_RETURN_WINDOW_HOURS,
  DEMO_BANK_RETURN_WINDOW_HOURS,
} from '~domain/transfers/schedule'
import { parseServerEnv, type ServerEnv } from '~server/env'

import { bankReturnWindowHours, returnWindowSeconds } from './return-window'

describe('the return window of a rail', () => {
  const mock = parseServerEnv({})

  it('is short with the mock bank, for the demo', () => {
    expect(bankReturnWindowHours(mock)).toBe(DEMO_BANK_RETURN_WINDOW_HOURS)
    expect(returnWindowSeconds('bank', mock)).toBe(
      DEMO_BANK_RETURN_WINDOW_HOURS * 3600
    )
  })

  it('is 60 days with any other bank, unless set', () => {
    const real = { ...mock, RAILS_PROVIDER: 'another-bank' } as never
    expect(bankReturnWindowHours(real)).toBe(BANK_RETURN_WINDOW_HOURS)
    expect(bankReturnWindowHours(real)).toBe(1440)
  })

  it('is what BANK_RETURN_WINDOW_HOURS says when it is set, zero included', () => {
    for (const [value, hours] of [
      ['0', 0],
      ['720', 720],
    ] as const) {
      const env: ServerEnv = parseServerEnv({ BANK_RETURN_WINDOW_HOURS: value })
      expect(bankReturnWindowHours(env)).toBe(hours)
      expect(returnWindowSeconds('bank', env)).toBe(hours * 3600)
    }
  })

  it('is none for a send on chain, which is final once confirmed', () => {
    expect(
      returnWindowSeconds(
        'chain',
        parseServerEnv({ BANK_RETURN_WINDOW_HOURS: '720' })
      )
    ).toBe(0)
  })
})
