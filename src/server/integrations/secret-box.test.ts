import { describe, expect, it } from 'vitest'

import {
  openSecret,
  openSecretOrNull,
  sealSecret,
  SecretBoxError,
} from './secret-box'

describe('the secret box', () => {
  it('opens what it sealed, for the same record', () => {
    const box = sealSecret('a signing secret', 'endpoint-1')
    expect(box).not.toContain('signing')
    expect(openSecret(box, 'endpoint-1')).toBe('a signing secret')
  })

  it('seals the same text differently each time', () => {
    expect(sealSecret('same', 'e')).not.toBe(sealSecret('same', 'e'))
  })

  it('does not open for another record, so a box cannot be moved', () => {
    const box = sealSecret('a signing secret', 'endpoint-1')
    expect(() => openSecret(box, 'endpoint-2')).toThrow(SecretBoxError)
  })

  it('does not open with another key', () => {
    const box = sealSecret('a signing secret', 'e', 'first deployment secret')
    expect(() => openSecret(box, 'e', 'second deployment secret')).toThrow(
      SecretBoxError
    )
  })

  it('answers null instead of throwing, when asked to', () => {
    const box = sealSecret('a signing secret', 'e', 'first deployment secret')
    expect(openSecretOrNull(box, 'e', 'first deployment secret')).toBe(
      'a signing secret'
    )
    expect(openSecretOrNull(box, 'e', 'second deployment secret')).toBeNull()
  })

  it.each(['', 'v1', 'v1.a.b.c', 'v2.a.b.c'])('does not open %j', (box) => {
    expect(() => openSecret(box, 'e')).toThrow(SecretBoxError)
  })

  it('does not open a box that was changed', () => {
    const parts = sealSecret('a signing secret', 'e').split('.')
    const bytes = Buffer.from(parts[2], 'base64url')
    bytes[0] ^= 1
    parts[2] = bytes.toString('base64url')
    expect(() => openSecret(parts.join('.'), 'e')).toThrow(SecretBoxError)
  })
})
