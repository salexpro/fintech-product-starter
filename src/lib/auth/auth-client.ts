import { betterAuthClient } from './better-auth-client'

/**
 * What the pages need from the identity provider in the browser:
 * signing in and out, keeping the session alive, and setting up an
 * authenticator app.
 *
 * It is the browser half of the AuthAdapter on the server. Everything
 * else the interface does, it does through this app's own API, which is
 * the same for every provider. To change provider, write this interface
 * for it and change the export at the bottom. A hosted provider usually
 * brings its own sign-in screen, so most of this becomes a redirect.
 */
export type SignInResult =
  | { status: 'signed_in' }
  /** The password was right. Now ask for the authenticator code. */
  | { status: 'second_factor' }
  | { status: 'failed'; message: string }

export type AuthResult = { ok: true } | { ok: false; message: string }

export interface AuthenticatorSetup {
  /** The otpauth:// address, to show as a QR code. */
  uri: string
  /** The same secret as text, for typing into the app by hand. */
  manualKey: string
}

export interface AuthClient {
  signIn(input: { email: string; password: string }): Promise<SignInResult>
  /** Finishes a sign-in that is waiting for its second factor. */
  verifySignInCode(code: string): Promise<AuthResult>
  /**
   * Signs in with a passkey the device picks. The device has checked
   * who holds it, so no code is asked for afterwards.
   */
  signInWithPasskey(): Promise<AuthResult>
  signOut(): Promise<void>
  /**
   * Asks the provider whether the session is still alive, renewing it
   * if it can. The API client calls this once after a 401.
   */
  refreshSession(): Promise<boolean>
  authenticator: {
    /** Starts the setup. The password is asked again on purpose. */
    start(
      password: string
    ): Promise<
      ({ ok: true } & AuthenticatorSetup) | { ok: false; message: string }
    >
    /** Confirms the setup with the first code from the app. */
    confirm(code: string): Promise<AuthResult>
  }
}

export const authClient: AuthClient = betterAuthClient
