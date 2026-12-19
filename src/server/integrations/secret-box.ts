import 'server-only'

import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from 'node:crypto'

import { authSecret } from '~server/env'

/**
 * Keeps the signing secret of a webhook endpoint encrypted in the
 * database. Signing needs the secret itself, so unlike an API key's it
 * cannot be kept as a hash.
 *
 * AES-256-GCM, with a key derived from AUTH_SECRET under a label of its
 * own, so the key is no use for anything else that secret protects. The
 * id of the endpoint is part of what is authenticated: a box copied to
 * another row does not open there.
 *
 * A new AUTH_SECRET leaves every box closed. Deliveries then fail with
 * `secret_unreadable` until the endpoint's secret is rotated
 * (docs/runbooks/secret-rotation.md). An old secret kept for a
 * rotation's overlap that does not open is left out: the webhook is
 * signed with the new one alone.
 */
const KEY_LABEL = 'acme webhook signing secrets'
const VERSION = 'v1'
const IV_BYTES = 12
const TAG_BYTES = 16

/** A box that does not open here. The message never says what it held. */
export class SecretBoxError extends Error {
  override name = 'SecretBoxError'
}

const keyFrom = (root: string) =>
  Buffer.from(hkdfSync('sha256', root, '', KEY_LABEL, 32))

/** Encrypts a secret for one record. */
export function sealSecret(
  secret: string,
  recordId: string,
  root: string = authSecret()
): string {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', keyFrom(root), iv)
  cipher.setAAD(Buffer.from(recordId))
  const sealed = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  return [
    VERSION,
    ...[iv, sealed, cipher.getAuthTag()].map((part) =>
      part.toString('base64url')
    ),
  ].join('.')
}

/** Opens a box made for this record, or throws SecretBoxError. */
export function openSecret(
  box: string,
  recordId: string,
  root: string = authSecret()
): string {
  const [version, ...parts] = box.split('.')
  const [iv, sealed, tag] = parts.map((part) => Buffer.from(part, 'base64url'))
  if (
    version !== VERSION ||
    parts.length !== 3 ||
    iv.length !== IV_BYTES ||
    tag.length !== TAG_BYTES
  ) {
    throw new SecretBoxError('This is not a sealed secret')
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', keyFrom(root), iv, {
      authTagLength: TAG_BYTES,
    })
    decipher.setAAD(Buffer.from(recordId))
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(sealed), decipher.final()]).toString(
      'utf8'
    )
  } catch {
    throw new SecretBoxError('The sealed secret does not open with this key')
  }
}

/** Opens a box made for this record, or answers null when it does not open. */
export function openSecretOrNull(
  box: string,
  recordId: string,
  root: string = authSecret()
): string | null {
  try {
    return openSecret(box, recordId, root)
  } catch (error) {
    if (error instanceof SecretBoxError) return null
    throw error
  }
}
