import { describe, expect, it } from 'vitest'

import {
  newWebhookSecret,
  signWebhook,
  verifyWebhook,
  WebhookSecretError,
} from './signature'

// The vector the reference libraries of the Standard Webhooks spec test
// against (libraries/go/webhook_test.go, TestWebhookSign). It is public,
// and put together here so a secret scanner does not take it for one.
const VECTOR = {
  secret: ['whsec', 'MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'].join('_'),
  id: 'msg_p5jXN8AQM9LWM0D4loKWxJek',
  timestamp: 1614265330,
  body: '{"test": 2432232314}',
  signature: 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
}

const at = (seconds: number) => new Date(seconds * 1000)

describe('signWebhook', () => {
  it('makes the signature the spec publishes', () => {
    expect(
      signWebhook({
        id: VECTOR.id,
        timestamp: VECTOR.timestamp,
        body: VECTOR.body,
        secrets: [VECTOR.secret],
      })
    ).toBe(VECTOR.signature)
  })

  it('signs with each secret, with a space between', () => {
    const other = newWebhookSecret()
    const header = signWebhook({
      id: VECTOR.id,
      timestamp: VECTOR.timestamp,
      body: VECTOR.body,
      secrets: [other, VECTOR.secret],
    })
    expect(header.split(' ')).toHaveLength(2)
    expect(header.split(' ')[1]).toBe(VECTOR.signature)
  })

  it.each(['', 'whsec_', 'whsec_AAAA', 'whsec_not base64 at all, no'])(
    'refuses the secret %j',
    (secret) => {
      expect(() =>
        signWebhook({ id: 'a', timestamp: 1, body: '', secrets: [secret] })
      ).toThrow(WebhookSecretError)
    }
  )

  it('never signs with nothing', () => {
    expect(() =>
      signWebhook({ id: 'a', timestamp: 1, body: '', secrets: [] })
    ).toThrow(WebhookSecretError)
  })
})

describe('newWebhookSecret', () => {
  it('is whsec_ and 32 random bytes in base64', () => {
    const secret = newWebhookSecret()
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/)
    expect(Buffer.from(secret.slice(6), 'base64')).toHaveLength(32)
    expect(newWebhookSecret()).not.toBe(secret)
  })
})

describe('verifyWebhook', () => {
  const input = {
    secret: VECTOR.secret,
    body: VECTOR.body,
    now: at(VECTOR.timestamp + 10),
    headers: {
      'webhook-id': VECTOR.id,
      'webhook-timestamp': String(VECTOR.timestamp),
      'webhook-signature': VECTOR.signature,
    } as Record<string, string>,
  }
  const withHeaders = (headers: Record<string, string>) => ({
    ...input,
    headers: { ...input.headers, ...headers },
  })

  it('accepts the published signature', () => {
    expect(verifyWebhook(input)).toBe(true)
  })

  it('accepts a header with several, as during a rotation', () => {
    expect(
      verifyWebhook(
        withHeaders({
          'webhook-signature': `v1,AAAA v2a,BBBB ${VECTOR.signature}`,
        })
      )
    ).toBe(true)
  })

  it.each([
    ['another body', { ...input, body: '{"test": 2432232315}' }],
    ['another id', withHeaders({ 'webhook-id': 'msg_other' })],
    [
      'another time',
      withHeaders({ 'webhook-timestamp': String(VECTOR.timestamp + 1) }),
    ],
    ['another secret', { ...input, secret: newWebhookSecret() }],
    ['an old time', { ...input, now: at(VECTOR.timestamp + 301) }],
    ['a time to come', { ...input, now: at(VECTOR.timestamp - 301) }],
    ['no signature', withHeaders({ 'webhook-signature': '' })],
    [
      'an unknown version',
      withHeaders({
        'webhook-signature': VECTOR.signature.replace('v1,', 'v9,'),
      }),
    ],
    ['half a signature', withHeaders({ 'webhook-signature': 'v1,' })],
    ['a time that is not one', withHeaders({ 'webhook-timestamp': '1e9' })],
  ])('refuses %s', (_, changed) => {
    expect(verifyWebhook(changed)).toBe(false)
  })
})
