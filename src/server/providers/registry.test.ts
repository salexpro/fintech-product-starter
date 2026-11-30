import { describe, expect, it, vi } from 'vitest'

import { parseServerEnv } from '~server/env'

import {
  MOCK_ADAPTER,
  PROVIDER_ADAPTERS,
  PROVIDER_ENV,
  PROVIDER_KINDS,
} from './kinds'
import { defineProvider, ProviderDefinitionError } from './registry'

// A port made for these tests. The app's own ports arrive with the
// flows, and the registry does not care what a port looks like.
interface GreeterPort {
  greet(name: string): string
}

const mockGreeter = (): GreeterPort => ({ greet: (name) => `Hello, ${name}` })

describe('the kinds', () => {
  it('are the seven the flows need', () => {
    expect(PROVIDER_KINDS).toEqual([
      'kyc',
      'screening',
      'rails',
      'custody',
      'issuer',
      'broker',
      'marketData',
    ])
  })

  it('each have a mock adapter, listed first', () => {
    for (const kind of PROVIDER_KINDS) {
      expect(PROVIDER_ADAPTERS[kind][0]).toBe(MOCK_ADAPTER)
    }
  })

  it('each have an environment variable of their own', () => {
    const names = PROVIDER_KINDS.map((kind) => PROVIDER_ENV[kind])
    expect(new Set(names).size).toBe(PROVIDER_KINDS.length)
    for (const name of names) expect(name).toMatch(/^[A-Z_]+_PROVIDER$/)
  })
})

describe('the environment', () => {
  it('selects the mock of every kind by default', () => {
    const env = parseServerEnv({})
    for (const kind of PROVIDER_KINDS) {
      expect(env[PROVIDER_ENV[kind]]).toBe('mock')
    }
  })

  it.each(PROVIDER_KINDS)(
    'refuses an adapter the %s kind does not list, by variable name',
    (kind) => {
      const name = PROVIDER_ENV[kind]
      const attempt = () => parseServerEnv({ [name]: 'acme-live' })
      expect(attempt).toThrow(new RegExp(`${name}: must be one of: mock`))
      // The value is never printed
      expect(attempt).not.toThrow(/acme-live/)
    }
  )

  it('treats an empty value as the default', () => {
    expect(parseServerEnv({ KYC_PROVIDER: '' }).KYC_PROVIDER).toBe('mock')
  })
})

describe('defineProvider', () => {
  it('hands out the adapter the environment selects', () => {
    const provider = defineProvider<'kyc', GreeterPort>('kyc', {
      mock: mockGreeter,
    })
    expect(provider.kind).toBe('kyc')
    expect(provider.adapters).toEqual(['mock'])
    expect(provider.selected()).toBe('mock')
    expect(provider.get().greet('Jordan')).toBe('Hello, Jordan')
  })

  it('builds nothing until the adapter is asked for, and then once', () => {
    const factory = vi.fn(mockGreeter)
    const provider = defineProvider<'rails', GreeterPort>('rails', {
      mock: factory,
    })
    expect(factory).not.toHaveBeenCalled()

    const first = provider.get()
    const second = provider.get()

    expect(factory).toHaveBeenCalledOnce()
    expect(second).toBe(first)
  })

  it('builds again after a factory that threw', () => {
    let attempts = 0
    const provider = defineProvider<'broker', GreeterPort>('broker', {
      mock: () => {
        attempts += 1
        if (attempts === 1) throw new Error('no credentials yet')
        return mockGreeter()
      },
    })
    expect(() => provider.get()).toThrow('no credentials yet')
    expect(provider.get().greet('Sam')).toBe('Hello, Sam')
  })

  it('takes the selection from a function a test passes', () => {
    const select = vi.fn(() => 'mock')
    const provider = defineProvider<'issuer', GreeterPort>(
      'issuer',
      { mock: mockGreeter },
      { select }
    )
    provider.get()
    expect(select).toHaveBeenCalled()
  })

  it('refuses a selection that names no adapter', () => {
    const provider = defineProvider<'custody', GreeterPort>(
      'custody',
      { mock: mockGreeter },
      { select: () => 'acme-live' }
    )
    expect(() => provider.get()).toThrow(ProviderDefinitionError)
    expect(() => provider.selected()).toThrow(
      /custody: there is no adapter named acme-live/
    )
  })

  it('refuses a factory for an adapter the kind does not list', () => {
    const attempt = () =>
      defineProvider<'kyc', GreeterPort>('kyc', {
        mock: mockGreeter,
        // @ts-expect-error not a name in PROVIDER_ADAPTERS.kyc
        live: mockGreeter,
      })
    expect(attempt).toThrow(ProviderDefinitionError)
    expect(attempt).toThrow(/live, mock do not match/)
  })

  it('refuses a kind without its mock', () => {
    const attempt = () =>
      // @ts-expect-error every kind needs a mock factory
      defineProvider<'kyc', GreeterPort>('kyc', {})
    expect(attempt).toThrow(/\(none\) do not match/)
  })

  it('lets a test put another adapter in place, and take it out again', () => {
    const provider = defineProvider<'screening', GreeterPort>('screening', {
      mock: mockGreeter,
    })
    provider.override({ greet: () => 'Held for review' })
    expect(provider.get().greet('Riley')).toBe('Held for review')

    provider.override(undefined)
    expect(provider.get().greet('Riley')).toBe('Hello, Riley')
  })

  it('keeps two handles apart', () => {
    const first = defineProvider<'marketData', GreeterPort>('marketData', {
      mock: mockGreeter,
    })
    const second = defineProvider<'marketData', GreeterPort>('marketData', {
      mock: mockGreeter,
    })
    first.override({ greet: () => 'Closed' })
    expect(second.get().greet('Avery')).toBe('Hello, Avery')
  })
})
