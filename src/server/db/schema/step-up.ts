import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  index,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

import {
  STEP_UP_METHODS,
  STEP_UP_SCOPES,
  type StepUpMethod,
  type StepUpScope,
} from '../../../domain/step-up/policy'
import { oneOf, timestamptz } from './columns'

/**
 * Proof that a person passed a fresh second-factor check, for one scope
 * and one session, and most often for one request. A grant is the only
 * thing that lets a step-up protected request through, and it exists only
 * here: the browser never holds one.
 *
 * A row can change in one way, enforced by a trigger in the
 * step_up_guards migration: `consumed_at` goes from empty to a time,
 * once, on a single-use grant.
 */
export const stepUpGrants = pgTable(
  'step_up_grants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** The id the auth provider gives the user. No foreign key. */
    userId: text('user_id').notNull(),
    /** The session that verified. Another session cannot use the grant. */
    sessionId: text('session_id').notNull(),
    scope: text('scope').$type<StepUpScope>().notNull(),
    /**
     * The one request the code was asked for, as a digest of all it says:
     * the amount, the payee, the record (src/domain/step-up/digest.ts).
     * Null for a scope whose grants cover more than one request.
     *
     * No CHECK asks for it, since the code before it wrote none and still
     * runs while a deploy migrates. The guard does: a grant without one
     * lets nothing through where one is needed.
     */
    requestDigest: text('request_digest'),
    method: text('method').$type<StepUpMethod>().notNull(),
    verifiedAt: timestamptz('verified_at').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    singleUse: boolean('single_use').notNull(),
    /** Set by the write that spends a single-use grant. */
    consumedAt: timestamptz('consumed_at'),
    /**
     * What the proof was, such as the time step of a TOTP code. One
     * proof gives one grant, so a code that was seen cannot be replayed.
     */
    evidenceRef: text('evidence_ref'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (table) => [
    check('step_up_grants_scope_check', oneOf(table.scope, STEP_UP_SCOPES)),
    check('step_up_grants_method_check', oneOf(table.method, STEP_UP_METHODS)),
    // SHA-256 as hex, or nothing
    check(
      'step_up_grants_request_digest_check',
      sql`${table.requestDigest} ~ '^[0-9a-f]{64}$'`
    ),
    check(
      'step_up_grants_window_check',
      sql`${table.expiresAt} > ${table.verifiedAt}`
    ),
    // Only a single-use grant can be spent
    check(
      'step_up_grants_consumed_check',
      sql`${table.consumedAt} is null or ${table.singleUse}`
    ),
    // What the guard reads on every protected request
    index('step_up_grants_lookup_idx').on(
      table.userId,
      table.sessionId,
      table.scope,
      table.expiresAt
    ),
    uniqueIndex('step_up_grants_evidence_key')
      .on(table.userId, table.method, table.evidenceRef)
      .where(sql`${table.evidenceRef} is not null`),
    // For the purge
    index('step_up_grants_expires_idx').on(table.expiresAt),
  ]
)
