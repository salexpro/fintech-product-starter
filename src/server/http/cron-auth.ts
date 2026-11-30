import 'server-only'

import { createHash, timingSafeEqual } from 'node:crypto'

import { API_ERROR_CODES } from '~lib/api/problem'

import { ApiProblem } from './problem'

const digest = (text: string) => createHash('sha256').update(text).digest()

/**
 * Whether two secrets are the same, in a time that does not depend on
 * where they differ. Both are hashed first, so the comparison is always
 * over 32 bytes and says nothing about the length of either.
 */
export function sameSecret(given: string, expected: string): boolean {
  return timingSafeEqual(digest(given), digest(expected))
}

/** The token of an `Authorization: Bearer <token>` header, or null. */
export function bearerToken(headers: Headers): string | null {
  const match = /^Bearer +(\S+)$/i.exec(headers.get('authorization') ?? '')
  return match ? match[1] : null
}

/**
 * The auth step of a cron route. The caller is a scheduler, not a
 * person: it has no session and no cookie, and proves itself with the
 * deployment's CRON_SECRET as a bearer token.
 *
 * - No secret configured: 503, and nothing runs. A deployment that
 *   never set one has no open back door.
 * - No token, or another one: 401. The answer is the same for both.
 *
 * There is no same-site check here. That check protects a cookie the
 * browser attaches by itself, and a bearer token is never attached by
 * itself: a page on another site cannot make a browser send it.
 */
export function assertCronCaller(request: Request, secret: string | undefined) {
  if (!secret) {
    throw new ApiProblem({
      status: 503,
      code: API_ERROR_CODES.cron_not_configured,
      detail: 'Scheduled routes are not set up on this deployment.',
    })
  }
  const token = bearerToken(request.headers)
  if (token === null || !sameSecret(token, secret)) {
    throw new ApiProblem({
      status: 401,
      code: API_ERROR_CODES.unauthenticated,
      detail: 'Send the cron secret as a bearer token.',
    })
  }
}
