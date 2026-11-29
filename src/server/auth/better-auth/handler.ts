import 'server-only'

import { API_ERROR_CODES } from '~lib/api/problem'
import { isDatabaseUnavailable } from '~server/db/errors'
import { isDatabaseConfigured, serverEnv } from '~server/env'
import { problemResponse } from '~server/http/problem'

import { getBetterAuth } from './auth'

/**
 * Serves Better Auth's own endpoints under /api/auth: sign-in, sign-out,
 * the second factor at sign-in and enrolment. These are the only routes
 * not built with defineRoute, because Better Auth owns their contract.
 * Better Auth has many more endpoints. The closed list in
 * served-endpoints.ts keeps every other one unreachable.
 *
 * With another provider selected they do not exist. Without a database
 * they answer 503, like every route that needs one.
 */
export async function handleAuthRequest(request: Request): Promise<Response> {
  if (serverEnv().AUTH_PROVIDER !== 'better-auth') {
    return problemResponse({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: 'These endpoints belong to another auth provider.',
    })
  }
  if (!isDatabaseConfigured()) {
    return problemResponse({
      status: 503,
      code: API_ERROR_CODES.database_not_configured,
      detail: 'This deployment has no database yet.',
    })
  }
  try {
    return await getBetterAuth().handler(request)
  } catch (error) {
    if (!isDatabaseUnavailable(error)) throw error
    return problemResponse({
      status: 503,
      code: API_ERROR_CODES.service_unavailable,
      detail: 'The service is not available right now. Try again shortly.',
      retryAfterSeconds: 5,
    })
  }
}
