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

  it('ends with who is on the list, which the page puts next to whose wallet it is', () => {
    const { provider } = holdDetailsForOps({
      provider: {
        listedAs: 'Entry C',
        list: 'sanctions',
        matched: 'counterparty',
      },
    })
    expect(Object.keys(provider as object)).toEqual([
      'matched',
      'list',
      'listedAs',
    ])
  })

  it('keeps the kind of list a match is on, when it is one it has words for', () => {
    const listOn = (list: unknown) =>
      holdDetailsForOps({ provider: { listedAs: 'Example Mixer', list } })
    expect(listOn('sanctions')).toEqual({
      provider: { listedAs: 'Example Mixer', list: 'sanctions' },
    })
    for (const list of ['A list of J. Doe', 'toString', 7, null]) {
      expect(listOn(list)).toEqual({ provider: { listedAs: 'Example Mixer' } })
    }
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
