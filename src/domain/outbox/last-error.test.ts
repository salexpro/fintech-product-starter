import { describe, expect, it } from 'vitest'

import { lastErrorInWords, MAX_LAST_ERROR_LENGTH } from './last-error'

// The drain writes an event's last error as the chain of causes, root
// first (describeError in src/server/outbox/drain.ts). These are the
// shapes it writes.

describe('lastErrorInWords', () => {
  it('says a provider call failed, and never what the provider said', () => {
    const text = 'ProviderError: The mock bank is down'
    expect(lastErrorInWords(text)).toBe('The call to the provider failed.')
    expect(lastErrorInWords(text, { provider: 'rails' })).toBe(
      'The call to the bank failed.'
    )
    expect(lastErrorInWords(text, { provider: 'custody' })).toBe(
      'The call to the custodian failed.'
    )
  })

  it('names the cause by its code when the chain has one, in words', () => {
    expect(
      lastErrorInWords(
        'Error: connect ECONNREFUSED 10.0.0.7:443 [ECONNREFUSED]; via ProviderError: Upstream said: account 9900004321 is closed',
        { provider: 'rails' }
      )
    ).toBe('The call to the bank failed (connection refused).')
    expect(
      lastErrorInWords(
        'ProviderError: The rails provider did not answer within 10000 ms'
      )
    ).toBe('The call to the bank failed (timeout).')
    expect(
      lastErrorInWords(
        'ProviderError: account 12 is frozen PROVIDER_UNAVAILABLE'
      )
    ).toBe('The call to the provider failed (unavailable).')
  })

  it('keeps any other error as its first line, without a stack frame', () => {
    expect(
      lastErrorInWords(
        'error: division by zero [22012]\n    at Object.run (/srv/app/drain.js:10:5)'
      )
    ).toBe('error: division by zero [22012]')
    // A stack written onto the same line as the message
    expect(
      lastErrorInWords(
        'TypeError: x is not a function     at handle (/srv/app/handlers.js:3:9)     at run (/srv/app/drain.js:10:5)'
      )
    ).toBe('TypeError: x is not a function')
    expect(lastErrorInWords('Error: boom at file:///srv/app/x.mjs:1:2')).toBe(
      'Error: boom'
    )
    // A word "at" in a sentence is not a frame
    expect(lastErrorInWords('The worker w1 stopped responding at noon')).toBe(
      'The worker w1 stopped responding at noon'
    )
  })

  it('strips a stack from a provider error too, before it reads it', () => {
    expect(
      lastErrorInWords(
        'ProviderError: Upstream said no     at submit (/srv/app/rails.js:1:1)',
        { provider: 'rails' }
      )
    ).toBe('The call to the bank failed.')
  })

  it('is short, and nothing for nothing', () => {
    const long = lastErrorInWords(`Error: ${'x'.repeat(1000)}`)!
    expect(long.length).toBe(MAX_LAST_ERROR_LENGTH)
    expect(long.endsWith('...')).toBe(true)
    expect(lastErrorInWords(null)).toBeNull()
    expect(lastErrorInWords('   ')).toBeNull()
  })
})
