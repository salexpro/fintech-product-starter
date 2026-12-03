import { describe, expect, it } from 'vitest'

import { parseServerEnv } from '~server/env'

import { demoMode } from './mode'

describe('demoMode', () => {
  it('is off by default', () => {
    expect(demoMode(parseServerEnv({}))).toBe(false)
    expect(demoMode(parseServerEnv({ DEMO_MODE: '' }))).toBe(false)
  })

  it('follows DEMO_MODE', () => {
    expect(demoMode(parseServerEnv({ DEMO_MODE: 'on' }))).toBe(true)
    expect(demoMode(parseServerEnv({ DEMO_MODE: 'off' }))).toBe(false)
  })

  it('reads the environment of the process when given none', () => {
    expect(demoMode()).toBe(process.env.DEMO_MODE === 'on')
  })
})
