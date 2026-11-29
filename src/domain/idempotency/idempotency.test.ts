import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { canonicalJson, requestHash } from './hash'
import { isIdempotencyKey, parseIdempotencyKey } from './key'
import {
  COMPLETE_TTL_MS,
  completeExpiry,
  decide,
  isReplaceable,
  PENDING_GRACE_MS,
  PENDING_TTL_MS,
  pendingExpiry,
  retryAfterSeconds,
  type RecordState,
} from './rules'

describe('parseIdempotencyKey', () => {
  it('accepts version 4 and version 7 UUIDs and lowercases them', () => {
    expect(parseIdempotencyKey('3F2B8C1E-9A4D-4E6F-8B2A-1C3D5E7F9A0B')).toBe(
      '3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b'
    )
    expect(isIdempotencyKey('0193a5b0-7c1e-7d3a-9f4e-2b6c8d0e1f2a')).toBe(true)
    expect(isIdempotencyKey(crypto.randomUUID())).toBe(true)
  })

  it.each([
    ['the nil UUID', '00000000-0000-0000-0000-000000000000'],
    ['a version 1 UUID', '6ba7b810-9dad-11d1-80b4-00c04fd430c8'],
    ['a version 5 UUID', '2ed6657d-e927-568b-95e1-2665a8aea6a2'],
    ['the wrong variant', '3f2b8c1e-9a4d-4e6f-0b2a-1c3d5e7f9a0b'],
    ['no dashes', '3f2b8c1e9a4d4e6f8b2a1c3d5e7f9a0b'],
    ['an order number', 'order-1042'],
    ['an empty string', ''],
    ['a number', 42],
    ['nothing', undefined],
  ])('refuses %s', (_, value) => {
    expect(parseIdempotencyKey(value)).toBeNull()
  })
})

describe('canonicalJson', () => {
  it('sorts keys at every level', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(
      '{"a":{"c":3,"d":2},"b":1}'
    )
  })

  it('treats a missing field and an undefined one as the same', () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe(canonicalJson({ a: 1 }))
  })

  it('keeps array order, which carries meaning', () => {
    expect(canonicalJson([2, 1])).not.toBe(canonicalJson([1, 2]))
  })

  it('writes bigints and dates as strings', () => {
    expect(
      canonicalJson({
        amount: 10n ** 30n,
        at: new Date('2026-04-17T10:00:00Z'),
      })
    ).toBe(
      '{"amount":"1000000000000000000000000000000","at":"2026-04-17T10:00:00.000Z"}'
    )
  })

  it('refuses values it cannot write faithfully', () => {
    expect(() => canonicalJson(Number.NaN)).toThrow(TypeError)
    expect(() => canonicalJson(Symbol('x'))).toThrow(TypeError)
  })

  it('does not depend on the order keys were written in', () => {
    const json = fc.jsonValue()
    const shuffled = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(shuffled)
      if (value && typeof value === 'object') {
        return Object.fromEntries(
          Object.entries(value)
            .reverse()
            .map(([key, item]) => [key, shuffled(item)])
        )
      }
      return value
    }
    fc.assert(
      fc.property(json, (value) => {
        expect(canonicalJson(shuffled(value))).toBe(canonicalJson(value))
      })
    )
  })

  it('is valid JSON that parses back to the same data', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        // -0 becomes 0 in JSON, which is fine for a fingerprint
        expect(JSON.parse(canonicalJson(value))).toEqual(
          JSON.parse(JSON.stringify(value))
        )
      })
    )
  })
})

describe('requestHash', () => {
  const request = {
    method: 'POST',
    path: '/api/v1/transfers',
    body: { amount: '10.00', asset: 'USD' },
  }

  it('is the same for the same request, whatever the key order or case', () => {
    expect(
      requestHash({
        method: 'post',
        path: request.path,
        body: { asset: 'USD', amount: '10.00' },
      })
    ).toBe(requestHash(request))
  })

  it('changes with the method, the path and the body', () => {
    const hashes = [
      request,
      { ...request, method: 'PUT' },
      { ...request, path: '/api/v1/orders' },
      { ...request, body: { amount: '10.01', asset: 'USD' } },
      { ...request, body: undefined },
    ].map(requestHash)
    expect(new Set(hashes).size).toBe(5)
  })
})

describe('rules', () => {
  const now = new Date('2026-04-17T10:00:00.000Z')
  const later = (ms: number) => new Date(now.getTime() + ms)
  const record = (overrides: Partial<RecordState> = {}): RecordState => ({
    status: 'complete',
    requestHash: 'hash-a',
    expiresAt: completeExpiry(now),
    ...overrides,
  })
  const pending = record({ status: 'pending', expiresAt: pendingExpiry(now) })

  it('keeps a complete record for 24 hours, to the millisecond', () => {
    expect(isReplaceable(record(), later(COMPLETE_TTL_MS - 1))).toBe(false)
    expect(isReplaceable(record(), later(COMPLETE_TTL_MS))).toBe(true)
  })

  it('holds a pending record for its minute plus the grace period', () => {
    expect(isReplaceable(pending, later(PENDING_TTL_MS))).toBe(false)
    expect(
      isReplaceable(pending, later(PENDING_TTL_MS + PENDING_GRACE_MS - 1))
    ).toBe(false)
    expect(
      isReplaceable(pending, later(PENDING_TTL_MS + PENDING_GRACE_MS))
    ).toBe(true)
  })

  it('tells a waiting client how long a pending record may still hold', () => {
    expect(retryAfterSeconds(pending, now)).toBe(90)
    expect(retryAfterSeconds(pending, later(89_500))).toBe(1)
    expect(retryAfterSeconds(pending, later(500_000))).toBe(1)
  })

  it('executes when there is no record', () => {
    expect(decide(null, 'hash-a', now)).toEqual({
      type: 'execute',
      replaces: false,
    })
  })

  it('replays a complete record with the same request', () => {
    expect(decide(record(), 'hash-a', now)).toEqual({ type: 'replay' })
  })

  it('reports a conflict for a different request under a live key', () => {
    expect(decide(record(), 'hash-b', now)).toEqual({ type: 'conflict' })
    expect(decide(pending, 'hash-b', now)).toEqual({ type: 'conflict' })
  })

  it('reports in progress while the first request runs', () => {
    expect(decide(pending, 'hash-a', later(10_000))).toEqual({
      type: 'in_progress',
      retryAfterSeconds: 80,
    })
  })

  it('frees the key once the record can be replaced, even for another request', () => {
    const expired = later(COMPLETE_TTL_MS)
    expect(decide(record(), 'hash-a', expired)).toEqual({
      type: 'execute',
      replaces: true,
    })
    expect(decide(record(), 'hash-b', expired)).toEqual({
      type: 'execute',
      replaces: true,
    })
    expect(
      decide(pending, 'hash-b', later(PENDING_TTL_MS + PENDING_GRACE_MS))
    ).toEqual({ type: 'execute', replaces: true })
  })

  it('never replays or runs a request whose hash differs from a live record', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('pending' as const, 'complete' as const),
        fc.integer({ min: -COMPLETE_TTL_MS * 2, max: COMPLETE_TTL_MS * 2 }),
        (status, offset) => {
          const stored = record({ status, expiresAt: later(offset) })
          const decision = decide(stored, 'hash-b', now)
          if (isReplaceable(stored, now)) {
            expect(decision.type).toBe('execute')
          } else {
            expect(decision.type).toBe('conflict')
          }
        }
      )
    )
  })
})
