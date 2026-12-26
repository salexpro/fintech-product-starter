import 'server-only'

import { passkey } from '@better-auth/passkey'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { nextCookies } from 'better-auth/next-js'
import { twoFactor } from 'better-auth/plugins'

import { SESSION_COOKIE_PREFIX } from '~lib/auth/session-cookie'
import { siteConfig } from '~lib/site'
import { getDb, type Db } from '~server/db/client'
import {
  authAccount,
  authPasskey,
  authRateLimit,
  authSession,
  authTwoFactor,
  authUser,
  authVerification,
} from '~server/db/schema'
import { demoMode } from '~server/demo/mode'
import { authSecret, serverEnv } from '~server/env'

import { demoSessions } from './demo-sessions'
import { refuseLateSignIns } from './late-sign-in'
import { localOriginOf } from './local-origin'
import { PASSKEY_SELECTION } from './passkeys'
import { servedEndpoints } from './served-endpoints'
import { TOTP_DIGITS, TOTP_PERIOD_SECONDS } from './totp'

/** Where the Better Auth endpoints are served. */
export const AUTH_BASE_PATH = '/api/auth'

/** A sign-in lasts this long without activity. */
const SESSION_SECONDS = 12 * 60 * 60

export interface BetterAuthConfig {
  db: Db
  /** Signs cookies and encrypts authenticator secrets. */
  secret: string
  /** The public origin of the app. Requests from other origins are refused. */
  baseUrl: string
  signUpEnabled: boolean
  /**
   * Also accept requests from the local address they were sent to, for
   * development on another port than `baseUrl` (see local-origin.ts).
   * Off by default, and never on in production.
   */
  trustLocalOrigin?: boolean
  /** Counts requests to the auth endpoints in Postgres. On by default. */
  rateLimit?: boolean
  /**
   * Better Auth's own log lines. On by default. The tests turn them
   * off: they send wrong passwords and foreign origins on purpose, and
   * each refusal would print an error into the log of a passing run.
   */
  log?: boolean
  /**
   * Locks a user's second factor for 15 minutes after ten wrong codes
   * in a row. On by default. Off in demo mode: the demo people's
   * secrets are public, so the lock protects nothing for them, and it
   * would let anyone lock every visitor out of a persona. In demo mode
   * nobody reaches a second factor with a password over HTTP anyway:
   * the personas are refused at the form, and nobody knows a visitor's
   * password (src/server/demo).
   */
  secondFactorLockout?: boolean
  /**
   * Copies the cookies Better Auth sets into Next.js's cookie store
   * (nextCookies), so that server code calling its API signs the person
   * in or out. On by default. The demo signs visitors in through an
   * instance with it off: its route sends the one cookie it means to,
   * and a refusal sends none (src/server/demo/sign-in.ts).
   */
  frameworkCookies?: boolean
  /**
   * The demo's server-only way to make a persona's session with no
   * password (demo-sessions.ts). Off by default: only the demo's own
   * instance has it (src/server/demo/sign-in.ts).
   */
  demoSessions?: boolean
}

/**
 * Better Auth, set up for this app: email and password sign-in, an
 * authenticator app as the second factor, sign-in with a passkey,
 * sessions and rate limits in Postgres, tables under the auth_ prefix.
 *
 * It handles sign-in, sign-out and the start of enrolment through its own
 * endpoints (src/app/api/auth), and serves only those: see
 * served-endpoints.ts. Step-up is not its job (adapter.ts), and neither are
 * the ways back in (recovery.ts).
 */
export function createBetterAuth(config: BetterAuthConfig) {
  const refuseLate = refuseLateSignIns({ db: config.db })
  return betterAuth({
    appName: siteConfig.brand,
    baseURL: config.baseUrl,
    basePath: AUTH_BASE_PATH,
    trustedOrigins: config.trustLocalOrigin ? localOriginOf : undefined,
    logger: { disabled: config.log === false },
    secret: config.secret,
    database: drizzleAdapter(config.db, {
      provider: 'pg',
      // Better Auth's model names on the left, this app's tables on the
      // right
      schema: {
        user: authUser,
        session: authSession,
        account: authAccount,
        verification: authVerification,
        twoFactor: authTwoFactor,
        passkey: authPasskey,
        rateLimit: authRateLimit,
      },
    }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: !config.signUpEnabled,
      minPasswordLength: 12,
    },
    session: {
      expiresIn: SESSION_SECONDS,
      // Push the expiry out at most once an hour
      updateAge: 60 * 60,
      // Every request reads the session row. A cached copy in a cookie
      // would keep a revoked session alive until the copy expires.
      cookieCache: { enabled: false },
    },
    rateLimit: {
      enabled: config.rateLimit ?? true,
      // Counters in Postgres, so every instance of the app shares them
      storage: 'database',
      window: 60,
      max: 100,
    },
    advanced: {
      cookiePrefix: SESSION_COOKIE_PREFIX,
      // Set on purpose: left unset, Better Auth turns both checks off
      // when it runs under a test runner, and the tests would then pass
      // without the protection production relies on.
      disableOriginCheck: false,
      disableCSRFCheck: false,
    },
    telemetry: { enabled: false },
    plugins: [
      // First, so a request for anything the app does not serve stops
      // before another plugin sees it
      servedEndpoints({
        basePath: AUTH_BASE_PATH,
        signUpEnabled: config.signUpEnabled,
      }),
      // Before the second factor, which goes on with the session it finds
      refuseLate.sessions,
      twoFactor({
        issuer: siteConfig.brand,
        totpOptions: { digits: TOTP_DIGITS, period: TOTP_PERIOD_SECONDS },
        accountLockout: { enabled: config.secondFactorLockout ?? true },
        // The app has backup codes of its own (backup-codes.ts). The
        // plugin would hand out ten more at setup, which open nothing
        backupCodeOptions: { customBackupCodesGenerate: () => [] },
      }),
      // And after it, for the sign-in it leaves waiting for a code
      refuseLate.waiting,
      // Sign-in with a passkey, and nothing else: the app adds, renames
      // and removes them itself (passkeys.ts), and the plugin's own
      // endpoints for that are not served. The site a passkey belongs to
      // is the host of `baseURL`, and never a parent domain.
      passkey({
        rpName: siteConfig.brand,
        authenticatorSelection: PASSKEY_SELECTION,
      }),
      ...(config.demoSessions ? [demoSessions()] : []),
      // Lets server code set the session cookie through Next.js. It has
      // to be the last plugin.
      ...(config.frameworkCookies === false ? [] : [nextCookies()]),
    ],
  })
}

export type BetterAuth = ReturnType<typeof createBetterAuth>

// One instance per process, made on first use so that importing this
// module never needs a database or a secret. Like the database pool, it
// lives on globalThis to survive module reloads in development.
const store = globalThis as typeof globalThis & { __acmeAuth?: BetterAuth }

/** The configuration the environment gives. */
export function betterAuthConfigFromEnv(): BetterAuthConfig {
  return {
    db: getDb(),
    secret: authSecret(),
    baseUrl: siteConfig.url,
    signUpEnabled: serverEnv().AUTH_SIGN_UP_ENABLED,
    trustLocalOrigin: serverEnv().NODE_ENV !== 'production',
    secondFactorLockout: !demoMode(),
  }
}

/** The shared instance, configured from the environment. */
export function getBetterAuth(): BetterAuth {
  store.__acmeAuth ??= createBetterAuth(betterAuthConfigFromEnv())
  return store.__acmeAuth
}
