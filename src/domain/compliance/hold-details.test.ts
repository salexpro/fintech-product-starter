import { describe, expect, it } from 'vitest'

import { holdDetailsForOps } from './hold-details'

describe('holdDetailsForOps', () => {
  it('keeps the house rule, its limit, and the codes and facts of the provider', () => {
    expect(
      holdDetailsForOps({
        rule: 'review_limit',
        limit: '10000.00',
        provider: { matched: 'counterparty', listedAs: 'Entry C', score: 87 },
      })
    ).toEqual({
      rule: 'review_limit',
      limit: '10000.00',
      provider: { matched: 'counterparty', listedAs: 'Entry C', score: 87 },
    })
  })

  it('keeps the code of a failed check, never the text of the call', () => {
    expect(
      holdDetailsForOps({
        provider: {
          error: 'PROVIDER_INVALID_REQUEST',
          message: 'Upstream said: account 9900004321 is closed',
        },
      })
    ).toEqual({ provider: { error: 'PROVIDER_INVALID_REQUEST' } })
  })

  it('leaves out what the provider said in its own words, and anything unknown', () => {
    const shown = holdDetailsForOps({
      rule: 'made_up_rule',
      limit: 'ten thousand',
      extra: 'kept back',
      provider: {
        providerReason: 'The customer J. Doe is on a list',
        outcome: 'Clear!',
        error: 'not a code',
        matched: 'Counter Party',
        score: 'high',
        hits: [{ list: 'Demo watch list', score: 0.91, why: 'hidden' }, 'x'],
        nested: { deep: 'value' },
      },
    })
    expect(shown).toEqual({
      provider: { hits: [{ list: 'Demo watch list', score: 0.91 }] },
    })
    expect(JSON.stringify(shown)).not.toMatch(/Doe|hidden|kept back|deep/)
  })

  it('answers nothing for details that are not an object', () => {
    for (const details of [null, undefined, 'text', 42, ['a']]) {
      expect(holdDetailsForOps(details)).toEqual({})
    }
    expect(holdDetailsForOps({ provider: 'clear' })).toEqual({})
  })
})
