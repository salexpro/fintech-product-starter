import 'server-only'

import { MAX_PASSKEYS, PASSKEY_ERROR_CODES } from '~domain/passkeys/passkey'
import { STEP_UP_ERROR_CODES } from '~domain/step-up/policy'
import { API_ERROR_CODES } from '~lib/api/problem'
import { ApiProblem } from '~server/http/problem'

import type {
  AuthAdapter,
  CredentialKind,
  Passkey,
  PasskeyAuth,
} from './adapter'

/**
 * The passkeys of the provider, for a person. Refused for a credential
 * that nobody sits behind, and with a provider that keeps them itself.
 */
export function requirePasskeys(
  auth: AuthAdapter,
  credentialKind: CredentialKind
): PasskeyAuth {
  if (auth.passkeys && credentialKind === 'session') return auth.passkeys
  throw new ApiProblem({
    status: 400,
    code: STEP_UP_ERROR_CODES.not_supported,
    detail: 'Passkeys are not available here.',
  })
}

/** A passkey as the API answers it. */
export const passkeyView = ({ createdAt, ...passkey }: Passkey) => ({
  ...passkey,
  createdAt: createdAt.toISOString(),
})

/** What the audit log keeps of a passkey. */
export const passkeyAudit = ({ name, synced }: Passkey) => ({
  passkeyName: name,
  type: synced ? 'synced' : 'one_device',
})

export const passkeyNotFound = () =>
  new ApiProblem({
    status: 404,
    code: API_ERROR_CODES.not_found,
    detail: 'You have no passkey with this id.',
  })

export const passkeyLimitReached = () =>
  new ApiProblem({
    status: 409,
    code: PASSKEY_ERROR_CODES.limit_reached,
    detail: `You have ${MAX_PASSKEYS} passkeys, which is the most you can have. Remove one first.`,
  })
