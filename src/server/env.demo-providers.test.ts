import { describe, expect, it, vi } from 'vitest'

// Every kind of provider has only its mock today, so the schema itself
// refuses any other name, in demo mode or not. Here the rails kind gets
// a second adapter, as it will once a real bank is wired in, to show
// that demo mode still refuses it at boot and a normal deployment
// still takes it.
vi.mock('~server/providers/kinds', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('~server/providers/kinds')>()
  return {
    ...original,
    PROVIDER_ADAPTERS: {
      ...original.PROVIDER_ADAPTERS,
      rails: [original.MOCK_ADAPTER, 'bank'],
    },
  }
})

import { validateEnv } from './env'

const demo = {
  DEMO_MODE: 'on',
  DATABASE_URL: 'postgres://app:s3cret@db.internal:5432/demo',
  CRON_SECRET: 'test-only-cron-secret-0001',
  AUTH_SECRET: 'test-only-test-only-test-only-test-only',
}

describe('validateEnv with a real provider adapter', () => {
  it('refuses it in demo mode, and says which setting to change', () => {
    expect(() => validateEnv({ ...demo, RAILS_PROVIDER: 'bank' })).toThrow(
      'Refusing to start in demo mode: RAILS_PROVIDER is not the mock. Set it to mock.'
    )
  })

  it('starts with it outside demo mode', () => {
    expect(
      validateEnv({ ...demo, DEMO_MODE: 'off', RAILS_PROVIDER: 'bank' })
        .RAILS_PROVIDER
    ).toBe('bank')
  })

  it('starts in demo mode with the mock', () => {
    expect(
      validateEnv({ ...demo, RAILS_PROVIDER: 'mock' }).RAILS_PROVIDER
    ).toBe('mock')
  })
})
