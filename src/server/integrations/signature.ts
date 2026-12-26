import 'server-only'

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/**
 * Webhook signatures by the Standard Webhooks spec
 * (https://www.standardwebhooks.com): HMAC-SHA256 over
 * `id.timestamp.body`, with the base64 part of a `whsec_` secret as the
 * key, sent as `v1,<base64>`. The header is a list with spaces between,
 * so a rotation can send one signature for each secret.
 *
 * The test checks it against the vector the spec's own libraries use.
 */
const SECRET_PREFIX = 'whsec_'
const SECRET_BYTES = 32
/** What the spec allows for a secret, in bytes. */
const MIN_BYTES = 24
const MAX_BYTES = 64
/** How far the time of a webhook may be from now, as a receiver checks it. */
export const WEBHOOK_TOLERANCE_SECONDS = 300

/** A signing secret that cannot be used. The message never holds it. */
export class WebhookSecretError extends Error {
  override name = 'WebhookSecretError'
}

/** A new signing secret, in the form it is shown to a person. */
export function newWebhookSecret(): string {
  return `${SECRET_PREFIX}${randomBytes(SECRET_BYTES).toString('base64')}`
}

function keyOf(secret: string): Buffer {
  const text = secret.startsWith(SECRET_PREFIX)
    ? secret.slice(SECRET_PREFIX.length)
    : ''
  const key = Buffer.from(text, 'base64')
  if (
    !/^[A-Za-z0-9+/]+={0,2}$/.test(text) ||
    key.length < MIN_BYTES ||
    key.length > MAX_BYTES
  ) {
    throw new WebhookSecretError('This is not a webhook signing secret')
  }
  return key
}

const signatureOf = (
  key: Buffer,
  id: string,
  timestamp: string,
  body: string
) => createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest()

/** The `webhook-signature` header: one signature for each secret. */
export function signWebhook(input: {
  id: string
  /** Seconds since 1970. */
  timestamp: number
  /** The body exactly as it is sent. */
  body: string
  secrets: readonly string[]
}): string {
  if (input.secrets.length === 0) {
    throw new WebhookSecretError('A webhook is never sent without a signature')
  }
  return input.secrets
    .map((secret) => {
      const signature = signatureOf(
        keyOf(secret),
        input.id,
        String(input.timestamp),
        input.body
      )
      return `v1,${signature.toString('base64')}`
    })
    .join(' ')
}

/**
 * Whether a webhook is genuine and recent, as a receiver checks it. The
 * demo's sink runs this, and docs/integrations.md has the same check in
 * a few lines to copy.
 */
export function verifyWebhook(input: {
  secret: string
  headers: Readonly<Record<string, string | undefined>>
  body: string
  now: Date
}): boolean {
  const id = input.headers['webhook-id']
  const timestamp = input.headers['webhook-timestamp']
  const signatures = input.headers['webhook-signature']
  if (!id || !timestamp || !signatures || !/^\d{1,12}$/.test(timestamp)) {
    return false
  }
  const age = Math.abs(input.now.getTime() / 1000 - Number(timestamp))
  if (age > WEBHOOK_TOLERANCE_SECONDS) return false

  const expected = signatureOf(keyOf(input.secret), id, timestamp, input.body)
  return signatures.split(' ').some((entry) => {
    const [version, value = ''] = entry.split(',', 2)
    const given = Buffer.from(value, 'base64')
    return (
      version === 'v1' &&
      given.length === expected.length &&
      timingSafeEqual(given, expected)
    )
  })
}
