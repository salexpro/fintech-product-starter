import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { isSensitiveKey, redact, REDACTED } from './redact'

describe('isSensitiveKey', () => {
  it.each([
    'password',
    'Password',
    'new_password',
    'passwordHash',
    'accessToken',
    'access_token',
    'refresh-token',
    'Authorization',
    'cookie',
    'set-cookie',
    'apiKey',
    'x-api-key',
    'clientSecret',
    'privateKey',
    'webhookSignature',
    'totpSecret',
    'otp',
    'pin',
    'ssn',
    'taxId',
    'cardNumber',
    'cvv',
    'accountNumber',
    'routing_number',
    'iban',
    'dateOfBirth',
    'seedPhrase',
    'mnemonic',
  ])('flags %s', (key) => {
    expect(isSensitiveKey(key)).toBe(true)
  })

  it.each([
    'id',
    'amount',
    'status',
    'shipping',
    'pinned',
    'expand',
    'description',
    'accountId',
    'asset',
    'email',
    'name',
    'seeded',
    'company',
  ])('leaves %s alone', (key) => {
    expect(isSensitiveKey(key)).toBe(false)
  })
})

describe('redact', () => {
  it('masks sensitive keys at any depth', () => {
    expect(
      redact({
        email: 'jordan@example.org',
        password: 'hunter2',
        profile: {
          ssn: '000-00-0000',
          bank: [{ label: 'Checking', accountNumber: '000123456789' }],
        },
        headers: { authorization: 'Bearer abc', accept: 'application/json' },
      })
    ).toEqual({
      email: 'jordan@example.org',
      password: REDACTED,
      profile: {
        ssn: REDACTED,
        bank: [{ label: 'Checking', accountNumber: REDACTED }],
      },
      headers: { authorization: REDACTED, accept: 'application/json' },
    })
  })

  it('masks the whole value under a sensitive key, whatever its type', () => {
    expect(redact({ token: { value: 'abc', expires: 5 }, pin: 1234 })).toEqual({
      token: REDACTED,
      pin: REDACTED,
    })
  })

  it('turns amounts and dates into strings JSON can hold', () => {
    expect(
      redact({
        amount: 123456789012345678901234567890n,
        at: new Date('2026-04-17T10:00:00.000Z'),
      })
    ).toEqual({
      amount: '123456789012345678901234567890',
      at: '2026-04-17T10:00:00.000Z',
    })
  })

  it('drops undefined and functions, and keeps null', () => {
    expect(
      redact({ a: undefined, b: () => 1, c: null, d: [undefined] })
    ).toEqual({ c: null, d: [null] })
    expect(redact(undefined)).toBeNull()
    expect(redact(Number.NaN)).toBeNull()
  })

  it('does not change its input', () => {
    const input = { password: 'hunter2', nested: { token: 't' } }
    redact(input)
    expect(input).toEqual({ password: 'hunter2', nested: { token: 't' } })
  })

  it('survives a value that refers to itself', () => {
    const loop: Record<string, unknown> = { name: 'a' }
    loop.self = loop
    expect(redact(loop)).toEqual({ name: 'a', self: '[truncated]' })
  })

  it('keeps a value that appears twice without being a cycle', () => {
    const shared = { id: 1 }
    expect(redact({ a: shared, b: shared })).toEqual({
      a: { id: 1 },
      b: { id: 1 },
    })
  })

  it('never lets a secret through, wherever it sits', () => {
    const secret = 'S3CR3T-VALUE'
    const keys = fc.constantFrom('id', 'note', 'data', 'items', 'meta')
    const tree = fc.letrec((tie) => ({
      node: fc.oneof(
        { depthSize: 'small' },
        fc.string().filter((text) => !text.includes(secret)),
        fc.integer(),
        fc.array(tie('node'), { maxLength: 3 }),
        fc.dictionary(keys, tie('node'), { maxKeys: 3 }),
        fc.record({ password: fc.constant(secret), next: tie('node') }),
        fc.record({ apiKey: fc.constant({ value: secret }) })
      ),
    })).node
    fc.assert(
      fc.property(tree, (value) => {
        expect(JSON.stringify(redact(value))).not.toContain(secret)
      })
    )
  })

  it('returns something JSON can always serialize', () => {
    fc.assert(
      fc.property(
        fc.anything({ withBigInt: true, withDate: true }),
        (value) => {
          expect(() => JSON.stringify(redact(value))).not.toThrow()
        }
      )
    )
  })
})
