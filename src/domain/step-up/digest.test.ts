import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { requestDigest, type ProtectedRequest } from './digest'

const body = {
  amount: '5.00',
  destinationId: '0198c1a0-0000-7000-8000-000000000001',
}
const withdrawal: ProtectedRequest = { operationId: 'createWithdrawal', body }

describe('requestDigest', () => {
  it('is one for a request, however it was put together', () => {
    expect(
      requestDigest({
        body: {
          destinationId: '0198c1a0-0000-7000-8000-000000000001',
          note: undefined,
          amount: '5.00',
        },
        params: undefined,
        operationId: 'createWithdrawal',
      })
    ).toBe(requestDigest(withdrawal))
  })

  it('is a SHA-256 in hex that no release may change in silence', () => {
    // Grants are read by the version that comes after the one that wrote
    // them. When this has to change, so does `step-up.v1`.
    expect(requestDigest(withdrawal)).toBe(
      'ceaa25bf6d4608eea97a9e90c80eb613a3bd3b2916e731a56a129f66cb83a833'
    )
  })

  it.each<[string, ProtectedRequest]>([
    ['amount', { ...withdrawal, body: { ...body, amount: '6.00' } }],
    [
      'spelling of the amount',
      { ...withdrawal, body: { ...body, amount: '5.0' } },
    ],
    [
      'payee',
      {
        ...withdrawal,
        body: {
          ...body,
          destinationId: '0198c1a0-0000-7000-8000-000000000002',
        },
      },
    ],
    ['number of fields', { ...withdrawal, body: { ...body, memo: 'rent' } }],
    ['route', { ...withdrawal, operationId: 'createDeposit' }],
    ['record in the path', { ...withdrawal, params: { holdId: '1' } }],
    ['query', { ...withdrawal, query: { fast: 'true' } }],
  ])('is another one for another %s', (_, other) => {
    expect(requestDigest(other)).not.toBe(requestDigest(withdrawal))
  })

  it('knows which part of the request says a thing', () => {
    const said = { id: '1' }
    const digests = [
      requestDigest({ operationId: 'x', params: said }),
      requestDigest({ operationId: 'x', query: said }),
      requestDigest({ operationId: 'x', body: said }),
      requestDigest({ operationId: 'x' }),
    ]
    expect(new Set(digests).size).toBe(digests.length)
  })

  it('changes with any field, wherever it sits', () => {
    // A body of any shape, one path into it, and another value there
    const leaf = fc.oneof(fc.string(), fc.integer(), fc.boolean())
    const body = fc.dictionary(
      fc.string({ minLength: 1 }),
      fc.oneof(leaf, fc.dictionary(fc.string({ minLength: 1 }), leaf)),
      { minKeys: 1 }
    )
    fc.assert(
      fc.property(body, fc.nat(), leaf, (before, pick, value) => {
        const keys = Object.keys(before)
        const key = keys[pick % keys.length]
        const was = before[key]
        fc.pre(JSON.stringify(was) !== JSON.stringify(value))
        const digestOf = (said: unknown) =>
          requestDigest({ operationId: 'x', body: said })
        expect(digestOf({ ...before, [key]: value })).not.toBe(digestOf(before))
        // And back again it is the same request
        expect(digestOf({ ...before, [key]: was })).toBe(digestOf(before))
      })
    )
  })
})
