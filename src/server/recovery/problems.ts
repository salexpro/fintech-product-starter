import 'server-only'

import { RECOVERY_ERROR_CODES } from '~domain/recovery/recovery'
import { STEP_UP_ERROR_CODES } from '~domain/step-up/policy'
import type { AuthAdapter } from '~server/auth/adapter'
import type { RecoveryAuth } from '~server/auth/recovery-auth'
import { ApiProblem } from '~server/http/problem'

/** The refusals of the ways back in, for every route that has one. */

/** The app's own ways back in, or a refusal with a provider that has its own. */
export function requireRecovery(auth: AuthAdapter): RecoveryAuth {
  if (auth.recovery) return auth.recovery
  throw new ApiProblem({
    status: 400,
    code: STEP_UP_ERROR_CODES.not_supported,
    detail: 'The identity provider has its own way back into an account.',
  })
}

export const signInAgain = () =>
  new ApiProblem({
    status: 401,
    code: RECOVERY_ERROR_CODES.sign_in_again,
    detail: 'That took too long. Sign in again.',
  })

export const lockedForNow = () =>
  new ApiProblem({
    status: 429,
    code: RECOVERY_ERROR_CODES.locked,
    detail:
      'Too many wrong codes. Wait 15 minutes, then try again. If they were not yours, somebody knows your password: set a new one.',
    retryAfterSeconds: 15 * 60,
  })

/** The same for a code that is wrong and for one that was used. */
export const wrongCode = (method: 'totp' | 'backup_code') => {
  const detail =
    method === 'backup_code'
      ? 'That backup code does not work. Each one is good once, and new codes end the old ones.'
      : 'That code is not right. Check the app and try again.'
  return new ApiProblem({
    status: 422,
    code: RECOVERY_ERROR_CODES.code_wrong,
    detail,
    errors: [{ path: 'code', message: detail }],
  })
}

/** One answer for a link that was used, is too old or never was one. */
export const linkNotGood = () =>
  new ApiProblem({
    status: 410,
    code: RECOVERY_ERROR_CODES.link_not_good,
    detail: 'This link does not work any more. Ask for a new one.',
  })
