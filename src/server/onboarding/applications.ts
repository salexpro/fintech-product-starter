import 'server-only'

import { and, desc, eq, gt, inArray, or, type SQL } from 'drizzle-orm'

import type { AuditActorType } from '~domain/audit/types'
import type { DraftAnswers } from '~domain/onboarding/answers'
import {
  APPLICATION_AGGREGATE,
  applicationMachine,
  OPEN_APPLICATION_STATES,
  type ApplicationState,
} from '~domain/onboarding/application'
import type { Executor, Tx } from '~server/db/client'
import { kycApplications } from '~server/db/schema'
import { recordTransition } from '~server/transitions'

export type Application = typeof kycApplications.$inferSelect

/**
 * The columns a move may change besides the state. Never the version:
 * the database bumps it (see the notes on rowVersion), and a version
 * in `.set()` would skip the bump. Never a whole row either: name the
 * columns that change.
 */
export type ApplicationChanges = {
  [
    Column in keyof Omit<
      typeof kycApplications.$inferInsert,
      'id' | 'customerId' | 'state' | 'version' | 'createdAt' | 'updatedAt'
    >
  ]?: (typeof kycApplications.$inferInsert)[Column] | SQL
}

/** Who or what moves an application. A worker is `{ type: 'system' }`. */
export interface ApplicationActor {
  type: AuditActorType
  id?: string
}

/**
 * The answers of an application, as the domain names them. A draft may
 * leave some of them null. An application that was sent has every
 * answer of the first form (kyc_applications_sent_answers_check).
 */
export function answersOf(application: Application): DraftAnswers {
  return {
    residenceCountry: application.residenceCountry,
    employmentStatus: application.employmentStatus,
    sourceOfFunds: application.sourceOfFunds,
    politicallyExposed: application.politicallyExposed,
    expectedActivity: application.expectedActivity,
  }
}

/** The columns that hold the answers, for an insert or an update. */
export function answerColumns(answers: DraftAnswers) {
  return {
    residenceCountry: answers.residenceCountry,
    employmentStatus: answers.employmentStatus,
    sourceOfFunds: answers.sourceOfFunds,
    politicallyExposed: answers.politicallyExposed,
    expectedActivity: answers.expectedActivity,
  }
}

/** One application by id, or null. Locked until the commit with `lock`. */
export async function applicationById(
  db: Executor,
  id: string,
  options: { lock?: boolean } = {}
): Promise<Application | null> {
  const query = db
    .select()
    .from(kycApplications)
    .where(eq(kycApplications.id, id))
  const [row] = options.lock ? await query.for('update') : await query
  return row ?? null
}

/**
 * The application of a customer that is still going, or null. There is
 * at most one: a unique index says so.
 */
export async function openApplicationOf(
  db: Executor,
  customerId: string,
  options: { lock?: boolean } = {}
): Promise<Application | null> {
  const query = db
    .select()
    .from(kycApplications)
    .where(
      and(
        eq(kycApplications.customerId, customerId),
        inArray(kycApplications.state, [...OPEN_APPLICATION_STATES])
      )
    )
  const [row] = options.lock ? await query.for('update') : await query
  return row ?? null
}

/**
 * Whether the customer has ever sent answers that said they are politically
 * exposed. The version before this column still takes answers while a deploy
 * goes on, and writes only the answer itself, so a yes there counts as well.
 */
export async function hasDeclaredExposed(
  db: Executor,
  customerId: string
): Promise<boolean> {
  const rows = await db
    .select({ id: kycApplications.id })
    .from(kycApplications)
    .where(
      and(
        eq(kycApplications.customerId, customerId),
        or(
          eq(kycApplications.declaredExposed, true),
          and(
            eq(kycApplications.politicallyExposed, true),
            gt(kycApplications.submissions, 0)
          )
        )
      )
    )
    .limit(1)
  return rows.length > 0
}

/** The customer's most recent application, open or not, or null. */
export async function latestApplicationOf(
  db: Executor,
  customerId: string
): Promise<Application | null> {
  const [row] = await db
    .select()
    .from(kycApplications)
    .where(eq(kycApplications.customerId, customerId))
    .orderBy(desc(kycApplications.createdAt))
    .limit(1)
  return row ?? null
}

export interface MoveInput {
  to: ApplicationState
  /** The other columns that change with the state. */
  changes?: ApplicationChanges
  /** Why, as a reason code. Goes in the transitions log. */
  reason?: string | null
  /** Facts about the move, for staff. Never shown to the customer. */
  detail?: Record<string, unknown>
  actor: ApplicationActor
  requestId?: string
}

/**
 * Moves an application to its next state: asks the machine, writes
 * the row and records the move, in the caller's transaction. The
 * caller has locked the row and read `application` under that lock.
 */
export async function moveApplication(
  tx: Tx,
  application: Application,
  input: MoveInput
): Promise<Application> {
  applicationMachine.assertTransition(application.state, input.to)
  const [moved] = await tx
    .update(kycApplications)
    .set({ ...input.changes, state: input.to })
    .where(eq(kycApplications.id, application.id))
    .returning()
  await recordTransition(tx, {
    aggregateType: APPLICATION_AGGREGATE,
    aggregateId: application.id,
    from: application.state,
    to: input.to,
    reason: input.reason ?? null,
    detail: input.detail,
    actor: input.actor,
    requestId: input.requestId,
  })
  return moved
}
