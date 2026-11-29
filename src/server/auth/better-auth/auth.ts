import 'server-only'

import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { nextCookies } from 'better-auth/next-js'
import { twoFactor } from 'better-auth/plugins'

import { SESSION_COOKIE_PREFIX } from '~lib/auth/session-cookie'
import { siteConfig } from '~lib/site'
import { getDb, type Db } from '~server/db/client'
import {
  authAccount,
  authRateLimit,
  authSession,
  authTwoFactor,
  authUser,
  authVerification,
} from '~server/db/schema'
import { authSecret, serverEnv } from '~server/env'

import { localOriginOf } from './local-origin'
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
}

/**
 * Better Auth, set up for this app: email and password sign-in, an
 * authenticator app as the second factor, sessions and rate limits in
 * Postgres, tables under the auth_ prefix.
 *
 * It handles sign-in, sign-out and enrolment through its own endpoints
 * (src/app/api/auth), and serves only those: see served-endpoints.ts.
 * Step-up is not its job: see adapter.ts.
 */
export function createBetterAuth(config: BetterAuthConfig) {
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
      twoFactor({
        issuer: siteConfig.brand,
        totpOptions: { digits: TOTP_DIGITS, period: TOTP_PERIOD_SECONDS },
      }),
      // Lets server code set the session cookie through Next.js. It has
      // to be the last plugin.
      nextCookies(),
    ],
  })
}

export type BetterAuth = ReturnType<typeof createBetterAuth>

// One instance per process, made on first use so that importing this
// module never needs a database or a secret. Like the database pool, it
// lives on globalThis to survive module reloads in development.
const store = globalThis as typeof globalThis & { __acmeAuth?: BetterAuth }

/** The shared instance, configured from the environment. */
export function getBetterAuth(): BetterAuth {
  store.__acmeAuth ??= createBetterAuth({
    db: getDb(),
    secret: authSecret(),
    baseUrl: siteConfig.url,
    signUpEnabled: serverEnv().AUTH_SIGN_UP_ENABLED,
    trustLocalOrigin: serverEnv().NODE_ENV !== 'production',
  })
  return store.__acmeAuth
}
