import { beforeEach, describe, expect, it, vi } from 'vitest'

const demo = vi.hoisted(() => ({ on: false }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))
// The configuration is read, never used to connect
vi.mock('~server/db/client', () => ({ getDb: () => ({}) }))

import { betterAuthConfigFromEnv } from './auth'

beforeEach(() => {
  demo.on = false
})

describe('the configuration from the environment', () => {
  it('locks a second factor after ten wrong codes, as Better Auth does', () => {
    expect(betterAuthConfigFromEnv().secondFactorLockout).toBe(true)
  })

  it('never locks one in demo mode, where the personas share public secrets', () => {
    demo.on = true
    expect(betterAuthConfigFromEnv().secondFactorLockout).toBe(false)
  })

  it('leaves the cookies of server calls to Next.js, as before', () => {
    expect(betterAuthConfigFromEnv().frameworkCookies).toBeUndefined()
  })
})
