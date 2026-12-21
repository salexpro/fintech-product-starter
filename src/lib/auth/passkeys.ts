import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/browser'
import { useEffect, useSyncExternalStore } from 'react'

import { errorMessage } from '~lib/api/errors'

/**
 * The browser's side of passkeys: asking the device to make one, and to
 * answer with one. What the server says about the answer is its own.
 *
 * The library is loaded when a page has a button for it and not with
 * every page, so nobody without a passkey downloads it.
 */
const library = () => import('@simplewebauthn/browser')

/** The device did not give an answer. The message is for the person. */
export class PasskeyError extends Error {
  override name = 'PasskeyError'
}

const CLOSED = 'The passkey prompt was closed.'

/** The library's codes this app has words for. Any other gets the last line. */
const MESSAGES: Record<string, string> = {
  // The browser says no more than this for a closed prompt, a prompt
  // nobody answered and a device with no passkey for the site
  ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY: CLOSED,
  ERROR_CEREMONY_ABORTED: CLOSED,
  ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED:
    'This device already holds a passkey for your account.',
  ERROR_AUTHENTICATOR_MISSING_DISCOVERABLE_CREDENTIAL_SUPPORT:
    'This device cannot keep a passkey. Use another one.',
  ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT:
    'This device cannot check that it is you. Set up a PIN on it, or use another one.',
  // A passkey belongs to a site by its name, and a number is not one
  ERROR_INVALID_DOMAIN:
    'Passkeys need a site name. If this is your own machine, open this page on localhost.',
  ERROR_INVALID_RP_ID: 'Passkeys belong to another address of this site.',
}

function passkeyErrorFrom(error: unknown): PasskeyError {
  const { code } = (error ?? {}) as { code?: unknown }
  return new PasskeyError(
    (typeof code === 'string' && MESSAGES[code]) ||
      'This device could not use a passkey.',
    { cause: error }
  )
}

/** Asks the device to make a passkey. Throws a PasskeyError when it does not. */
export async function createPasskey(
  optionsJSON: PublicKeyCredentialCreationOptionsJSON
): Promise<RegistrationResponseJSON> {
  try {
    const { startRegistration } = await library()
    return await startRegistration({ optionsJSON })
  } catch (error) {
    throw passkeyErrorFrom(error)
  }
}

/** Asks the device to answer with a passkey. Throws a PasskeyError when it does not. */
export async function answerWithPasskey(
  optionsJSON: PublicKeyCredentialRequestOptionsJSON
): Promise<AuthenticationResponseJSON> {
  try {
    const { startAuthentication } = await library()
    return await startAuthentication({ optionsJSON })
  } catch (error) {
    throw passkeyErrorFrom(error)
  }
}

/** A sentence to show for anything that went wrong on the way. */
export function passkeyMessage(error: unknown): string {
  return error instanceof PasskeyError ? error.message : errorMessage(error)
}

const never = () => () => {}
const supported = () => typeof window.PublicKeyCredential === 'function'

/**
 * Whether this browser has passkeys. False on the server and in the
 * first render, so a button for them appears once the page is live. It
 * loads the library then, ahead of the press: some browsers open their
 * prompt only right after one.
 */
export function usePasskeySupport(wanted = true): boolean {
  const available = useSyncExternalStore(never, supported, () => false)
  const ready = wanted && available
  useEffect(() => {
    if (ready) library().catch(() => {})
  }, [ready])
  return ready
}
