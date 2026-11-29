import 'server-only'

import { createHash } from 'node:crypto'

import { eventIdentity, type OutboxEventInput } from '~domain/outbox/events'

// The namespace for outbox event ids. Any fixed UUID works; changing it
// would change every id, so it never changes.
const NAMESPACE = '5f0e8a2c-6b1d-4c3e-9a7f-2d4b6c8e0a13'

const hexToBytes = (hex: string) => Buffer.from(hex.replaceAll('-', ''), 'hex')

/** A name-based UUID (version 5, SHA-1) as RFC 9562 defines it. */
export function uuidV5(name: string, namespace: string = NAMESPACE): string {
  const hash = createHash('sha1')
    .update(hexToBytes(namespace))
    .update(name, 'utf8')
    .digest()
  const bytes = hash.subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x50 // version 5
  bytes[8] = (bytes[8] & 0x3f) | 0x80 // RFC variant
  const hex = bytes.toString('hex')
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-')
}

/**
 * The id of an event, derived from its aggregate, type and business
 * key. The same event always gets the same id, which is what lets the
 * unique index drop a duplicate append.
 */
export function eventIdFor(input: OutboxEventInput): string {
  return uuidV5(eventIdentity(input))
}
