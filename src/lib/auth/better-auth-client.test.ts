import { beforeEach, describe, expect, it, vi } from 'vitest'

const verifyTotp = vi.hoisted(() => vi.fn())
vi.mock('better-auth/client', () => ({
  createAuthClient: () => ({ twoFactor: { verifyTotp } }),
}))
vi.mock('better-auth/client/plugins', () => ({ twoFactorClient: () => ({}) }))

import { betterAuthClient } from './better-auth-client'

const messageFor = async (error: { status: number; code?: string }) => {
  verifyTotp.mockResolvedValue({ data: null, error })
  const result = await betterAuthClient.verifySignInCode('123456')
  return result.ok ? null : result.message
}

beforeEach(() => verifyTotp.mockReset())

describe('what a refused sign-in says', () => {
  it('says how long a lock lasts, and what it can mean', async () => {
    const locked = await messageFor({
      status: 429,
      code: 'ACCOUNT_TEMPORARILY_LOCKED',
    })
    expect(locked).toContain('Wait 15 minutes')
    expect(locked).toContain('somebody knows your password')
  })

  it('says to wait a moment when there were too many requests', async () => {
    expect(await messageFor({ status: 429 })).toBe(
      'Too many tries. Wait a moment.'
    )
  })

  it('has words for every other refusal', async () => {
    expect(await messageFor({ status: 503 })).toContain('not available')
    expect(await messageFor({ status: 400, code: 'NEW_ONE' })).toBe(
      'That did not work. Try again.'
    )
  })
})
