import 'server-only'

import { base32 } from '@better-auth/utils/base32'
import { createOTP } from '@better-auth/utils/otp'
import { timingSafeEqual } from 'node:crypto'

/**
 * Time-based one-time codes (RFC 6238), checked by the app for step-up.
 *
 * Better Auth checks the code at sign-in and at enrolment. Step-up does
 * its own check against the same secret, because it needs two things
 * the plugin's endpoint does not give: the time step that matched, so a
 * code can be refused the second time, and no side effects on the
 * session (see docs/adr/0008). The code generator is the one Better
 * Auth uses, so the two can never disagree about what a valid code is.
 */
export const TOTP_DIGITS = 6
export const TOTP_PERIOD_SECONDS = 30

/** Steps accepted on each side of the current one, for clock drift. */
const DRIFT_STEPS = 1

const BASE32_PREFIX = 'base32:'

/** A secret as bytes, or as text that is used as its UTF-8 bytes. */
export type TotpSecret = string | Uint8Array

/**
 * Better Auth stores a secret it generated as plain text, and one that
 * was imported from another provider as `base32:<secret>`.
 */
export function decodeStoredSecret(stored: string): TotpSecret {
  if (!stored.startsWith(BASE32_PREFIX)) return stored
  return base32.decode(stored.slice(BASE32_PREFIX.length).toUpperCase())
}

/** The 30-second step a moment falls in. */
export function totpStep(now: Date): number {
  return Math.floor(now.getTime() / (TOTP_PERIOD_SECONDS * 1000))
}

/** The code for one time step. */
export function totpCode(secret: TotpSecret, step: number): Promise<string> {
  return createOTP(secret, {
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
  }).hotp(step)
}

function sameCode(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/**
 * The time step whose code equals `code`, or null. It looks at the
 * current step and one on each side, always all three, so the time it
 * takes says nothing about which one matched.
 */
export async function matchTotp(
  secret: TotpSecret,
  code: string,
  now: Date
): Promise<number | null> {
  if (!new RegExp(`^\\d{${TOTP_DIGITS}}$`).test(code)) return null
  const current = totpStep(now)
  let matched: number | null = null
  for (let drift = -DRIFT_STEPS; drift <= DRIFT_STEPS; drift += 1) {
    const step = current + drift
    if (sameCode(await totpCode(secret, step), code)) matched ??= step
  }
  return matched
}
