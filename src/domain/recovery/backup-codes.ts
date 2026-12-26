/**
 * Backup codes: what stands in for the authenticator app when the phone is
 * gone. Each is good for one sign-in, or for one new password, and for
 * nothing else. It never approves a payment (docs/auth/recovery.md).
 *
 * How they are kept and checked is the identity provider's side
 * (src/server/auth/better-auth/backup-codes.ts).
 */

/** How many a person gets at once. */
export const BACKUP_CODE_COUNT = 10

/**
 * Digits and capital letters without I, L, O and U. The first three are
 * read as 1 and 0 from paper, and without the last no code spells a word
 * nobody wants to read.
 */
const SYMBOLS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** Five bits each, so 50 in all. */
const LENGTH = 10
const HALF = LENGTH / 2

/** How many random bytes one code is made from. */
export const BACKUP_CODE_BYTES = LENGTH

/**
 * A code from random bytes, one symbol from each. The low five bits of a
 * byte pick one of the 32 symbols, so every symbol is as likely as any other.
 */
export function backupCodeFrom(bytes: Uint8Array): string {
  if (bytes.length !== BACKUP_CODE_BYTES) {
    throw new RangeError(`A backup code takes ${BACKUP_CODE_BYTES} bytes`)
  }
  const symbols = [...bytes].map((byte) => SYMBOLS[byte & 0b11111])
  return `${symbols.slice(0, HALF).join('')}-${symbols.slice(HALF).join('')}`
}

const WRITTEN = new RegExp(`^[${SYMBOLS}]{${LENGTH}}$`)

/**
 * The code in what a person typed, or null when there is none in it. Small
 * letters, spaces and a missing dash are fine, and so are the letters that
 * look like a digit: a code never has them.
 */
export function readBackupCode(typed: string): string | null {
  const symbols = typed
    .toUpperCase()
    .replace(/[\s\p{Dash}]/gu, '')
    .replaceAll('O', '0')
    .replace(/[IL]/g, '1')
  if (!WRITTEN.test(symbols)) return null
  return `${symbols.slice(0, HALF)}-${symbols.slice(HALF)}`
}

/** The longest text that is looked at. A code pasted with spaces fits. */
export const BACKUP_CODE_MAX_TYPED = 64
