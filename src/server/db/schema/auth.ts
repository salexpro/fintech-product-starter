import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

import {
  PASSKEY_CHALLENGE_PURPOSES,
  PASSKEY_DEFAULT_NAME,
  PASSKEY_NAME_MAX,
  type PasskeyChallengePurpose,
} from '../../../domain/passkeys/passkey'
import type { StepUpScope } from '../../../domain/step-up/policy'
import { nameWords, oneOf, timestamptz } from './columns'

// The tables Better Auth reads and writes, under an auth_ prefix so they
// stay apart from the product's own. The adapter addresses a column by
// its property name here (emailVerified, userId), so those names are
// Better Auth's and must not change. Column names in the database are
// snake_case like everywhere else.
//
// Nothing outside src/server/auth reads these tables. The rest of the
// app sees a session through the AuthAdapter, which is what makes the
// provider replaceable. A test compares this file with the fields the
// installed Better Auth version expects.

export const authUser = pgTable(
  'auth_user',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull().unique(),
    emailVerified: boolean('email_verified').notNull().default(false),
    image: text('image'),
    /** Set by the two-factor plugin once an authenticator is confirmed. */
    twoFactorEnabled: boolean('two_factor_enabled').notNull().default(false),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (table) => [
    // Staff find a person by the start of any part of the name
    index('auth_user_name_search_idx').using('gin', nameWords(table.name)),
  ]
)

export const authSession = pgTable(
  'auth_session',
  {
    id: text('id').primaryKey(),
    /** The value of the session cookie. */
    token: text('token').notNull().unique(),
    userId: text('user_id')
      .notNull()
      .references(() => authUser.id, { onDelete: 'cascade' }),
    expiresAt: timestamptz('expires_at').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (table) => [index('auth_session_user_idx').on(table.userId)]
)

/** How a user signs in. The password hash lives here, not on the user. */
export const authAccount = pgTable(
  'auth_account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    /** `credential` for email and password. */
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => authUser.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamptz('access_token_expires_at'),
    refreshTokenExpiresAt: timestamptz('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (table) => [index('auth_account_user_idx').on(table.userId)]
)

/** Short-lived values, such as a sign-in that waits for its second factor. */
export const authVerification = pgTable(
  'auth_verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (table) => [index('auth_verification_identifier_idx').on(table.identifier)]
)

/**
 * A user's authenticator secret, encrypted. The plugin's own list of backup
 * codes is next to it and stays empty: the app keeps them as hashes, in
 * `auth_backup_code`.
 */
export const authTwoFactor = pgTable(
  'auth_two_factor',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => authUser.id, { onDelete: 'cascade' }),
    secret: text('secret').notNull(),
    backupCodes: text('backup_codes').notNull(),
    /** False until the first code from the authenticator is accepted. */
    verified: boolean('verified').notNull().default(true),
    failedVerificationCount: integer('failed_verification_count')
      .notNull()
      .default(0),
    lockedUntil: timestamptz('locked_until'),
  },
  (table) => [index('auth_two_factor_user_idx').on(table.userId)]
)

/** Request counters for the auth endpoints, per client and path. */
export const authRateLimit = pgTable('auth_rate_limit', {
  id: text('id').primaryKey(),
  key: text('key').notNull().unique(),
  count: integer('count').notNull(),
  /** Milliseconds since the epoch. */
  lastRequest: bigint('last_request', { mode: 'number' }).notNull(),
})

/**
 * A person's passkeys. The passkey plugin reads these rows at sign-in.
 * The app writes them (src/server/auth/better-auth/passkeys.ts), so the
 * property names are the plugin's, like everywhere in this file.
 */
export const authPasskey = pgTable(
  'auth_passkey',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull().default(PASSKEY_DEFAULT_NAME),
    /** The public key, in base64. Not a secret. */
    publicKey: text('public_key').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => authUser.id, { onDelete: 'cascade' }),
    credentialID: text('credential_id').notNull(),
    /**
     * How often the device says it has used the key, up to 2^32 - 1.
     * Zero for a passkey that is synced between devices.
     */
    counter: bigint('counter', { mode: 'number' }).notNull(),
    /** `singleDevice` or `multiDevice`. */
    deviceType: text('device_type').notNull(),
    backedUp: boolean('backed_up').notNull(),
    /** How a browser can reach the device, separated by commas. */
    transports: text('transports'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    /** The model of the authenticator, when it says one. */
    aaguid: text('aaguid'),
  },
  (table) => [
    index('auth_passkey_user_idx').on(table.userId),
    // The plugin asks for an index. Unique, so one credential can never
    // sign in as two people.
    uniqueIndex('auth_passkey_credential_key').on(table.credentialID),
    check(
      'auth_passkey_name_check',
      sql`char_length(${table.name}) between 1 and ${sql.raw(String(PASSKEY_NAME_MAX))}`
    ),
  ]
)

/**
 * The app's own challenges, for adding a passkey and for step-up. Better
 * Auth does not know this table: its sign-in keeps its challenge in
 * `auth_verification`.
 *
 * A row is good for one try. It is deleted when an answer comes in,
 * before the answer is checked.
 */
export const authPasskeyChallenge = pgTable(
  'auth_passkey_challenge',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /**
     * In base64url: 32 random bytes, and after them the digest of the
     * request a step-up approves, where its scope covers one.
     */
    challenge: text('challenge').notNull(),
    purpose: text('purpose').$type<PasskeyChallengePurpose>().notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => authUser.id, { onDelete: 'cascade' }),
    /** The session that asked. Another one cannot use the challenge. */
    sessionId: text('session_id')
      .notNull()
      .references(() => authSession.id, { onDelete: 'cascade' }),
    /** What the person is verifying for, for step-up only. */
    scope: text('scope').$type<StepUpScope>(),
    createdAt: timestamptz('created_at').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
  },
  (table) => [
    check(
      'auth_passkey_challenge_purpose_check',
      oneOf(table.purpose, PASSKEY_CHALLENGE_PURPOSES)
    ),
    check(
      'auth_passkey_challenge_scope_check',
      sql`(${table.purpose} = 'step_up') = (${table.scope} is not null)`
    ),
    // For the cascades, and for the purge
    index('auth_passkey_challenge_user_idx').on(table.userId),
    index('auth_passkey_challenge_session_idx').on(table.sessionId),
    index('auth_passkey_challenge_expires_idx').on(table.expiresAt),
  ]
)

/**
 * A person's backup codes, as hashes (src/server/auth/better-auth/
 * backup-codes.ts). Better Auth does not know this table, nor the three
 * after it. New codes take the place of all the old ones.
 */
export const authBackupCode = pgTable(
  'auth_backup_code',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => authUser.id, { onDelete: 'cascade' }),
    /** The same for all the codes made together. In base64url. */
    salt: text('salt').notNull(),
    /** scrypt of the code with the salt, in base64url. */
    hash: text('hash').notNull(),
    createdAt: timestamptz('created_at').notNull(),
    /** Set by the one use a code is good for. */
    usedAt: timestamptz('used_at'),
  },
  (table) => [uniqueIndex('auth_backup_code_key').on(table.userId, table.hash)]
)

/**
 * A session that began with a backup code and has set up no new
 * authenticator yet. Only such a session may do that without a code of the
 * old one, and not for long. The row goes with the session, or once the new
 * one works.
 */
export const authRecoveredSession = pgTable('auth_recovered_session', {
  sessionId: text('session_id')
    .primaryKey()
    .references(() => authSession.id, { onDelete: 'cascade' }),
  /**
   * The secret of the new authenticator, encrypted as the old one is.
   * Null until the person starts to set it up. It counts for nothing until
   * its first code.
   */
  newSecret: text('new_secret'),
  /** Until when it may. */
  expiresAt: timestamptz('expires_at').notNull(),
})

/**
 * Somebody asked for a new password for an address. Written for every
 * address, whoever has it, and deleted by the background work that looks it
 * up. So the request itself cannot tell whether there is such a person, not
 * even by the time it takes.
 */
export const authPasswordRequest = pgTable('auth_password_request', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull(),
  createdAt: timestamptz('created_at').notNull(),
})

/** A link to a new password that went out by mail. Good for one new password. */
export const authPasswordLink = pgTable(
  'auth_password_link',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /**
     * No foreign key: it would make the write wait for a recovery of the
     * same person, on the small pool that must never wait for one
     * (getImmediateDb). A row is gone within a day anyway.
     */
    userId: text('user_id').notNull(),
    /** What asked for it. A try that fails makes another link for the same. */
    requestId: uuid('request_id').notNull(),
    /** SHA-256 of the token in the link, as hex. The token is kept nowhere. */
    tokenHash: text('token_hash').notNull().unique(),
    /** How many codes were tried with it. */
    tries: integer('tries').notNull().default(0),
    createdAt: timestamptz('created_at').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
  },
  (table) => [
    check(
      'auth_password_link_token_hash_check',
      sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`
    ),
    index('auth_password_link_user_idx').on(table.userId),
    // For the purge
    index('auth_password_link_expires_idx').on(table.expiresAt),
  ]
)
