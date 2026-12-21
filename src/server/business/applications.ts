import 'server-only'

import { and, desc, eq, inArray, type SQL } from 'drizzle-orm'

import type { AuditActorType } from '~domain/audit/types'
import {
  BUSINESS_APPLICATION_AGGREGATE,
  businessApplicationMachine,
  OPEN_BUSINESS_STATES,
  type BusinessApplicationState,
} from '~domain/business/application'
import type { SandboxCompany } from '~domain/business/sandbox'
import type { Executor, Tx } from '~server/db/client'
import { kybApplications, kybParties, kybSendings } from '~server/db/schema'
import { recordTransition } from '~server/transitions/record'

export type BusinessApplication = typeof kybApplications.$inferSelect
export type BusinessSending = typeof kybSendings.$inferSelect
export type BusinessParty = typeof kybParties.$inferSelect

/** The columns a move may change besides the state. Never the version. */
export type BusinessApplicationChanges = {
  [
    Column in keyof Omit<
      typeof kybApplications.$inferInsert,
      | 'id'
      | 'customerId'
      | 'customerKind'
      | 'state'
      | 'version'
      | 'createdAt'
      | 'updatedAt'
    >
  ]?: (typeof kybApplications.$inferInsert)[Column] | SQL
}

/** Who or what moves an application. A worker is `{ type: 'system' }`. */
export interface BusinessActor {
  type: AuditActorType
  id?: string
}

/** One application by id, or null. Locked until the commit with `lock`. */
export async function businessApplicationById(
  db: Executor,
  id: string,
  options: { lock?: boolean } = {}
): Promise<BusinessApplication | null> {
  const query = db
    .select()
    .from(kybApplications)
    .where(eq(kybApplications.id, id))
  const [row] = options.lock ? await query.for('update') : await query
  return row ?? null
}

/** The customer's application that is still going, locked, or null. */
export async function lockOpenBusinessApplication(
  tx: Tx,
  customerId: string
): Promise<BusinessApplication | null> {
  const [row] = await tx
    .select()
    .from(kybApplications)
    .where(
      and(
        eq(kybApplications.customerId, customerId),
        inArray(kybApplications.state, [...OPEN_BUSINESS_STATES])
      )
    )
    .for('update')
  return row ?? null
}

/** The customer's most recent application, open or not, or null. */
export async function latestBusinessApplicationOf(
  db: Executor,
  customerId: string
): Promise<BusinessApplication | null> {
  const [row] = await db
    .select()
    .from(kybApplications)
    .where(eq(kybApplications.customerId, customerId))
    .orderBy(desc(kybApplications.createdAt))
    .limit(1)
  return row ?? null
}

/** The columns of a sending that hold the company. */
export const companyColumns = (company: SandboxCompany) => ({
  legalName: company.legalName,
  legalForm: company.legalForm,
  registrationNumber: company.registrationNumber,
  country: company.country,
  registeredAddress: company.registeredAddress,
  activity: company.activity,
})

/** What one sending says about the company, or null when there is none. */
export async function sendingOf(
  db: Executor,
  applicationId: string,
  submission: number
): Promise<BusinessSending | null> {
  const [row] = await db
    .select()
    .from(kybSendings)
    .where(
      and(
        eq(kybSendings.applicationId, applicationId),
        eq(kybSendings.submission, submission)
      )
    )
  return row ?? null
}

/** The people of one sending, the applicant first, then by share and name. */
export async function partiesOf(
  db: Executor,
  applicationId: string,
  submission: number
): Promise<BusinessParty[]> {
  return db
    .select()
    .from(kybParties)
    .where(
      and(
        eq(kybParties.applicationId, applicationId),
        eq(kybParties.submission, submission)
      )
    )
    .orderBy(
      desc(kybParties.isApplicant),
      desc(kybParties.shareBps),
      kybParties.name
    )
}

export interface BusinessMoveInput {
  to: BusinessApplicationState
  /** The other columns that change with the state. */
  changes?: BusinessApplicationChanges
  /** Why, as a reason code. Goes in the transitions log. */
  reason?: string | null
  /** Counts and codes about the move, for staff. Never a name. */
  detail?: Record<string, number | boolean>
  actor: BusinessActor
  requestId?: string
}

/**
 * Moves an application to its next state: asks the machine, writes the
 * row and records the move, in the caller's transaction. The caller has
 * locked the row and read `application` under that lock.
 */
export async function moveBusinessApplication(
  tx: Tx,
  application: BusinessApplication,
  input: BusinessMoveInput
): Promise<BusinessApplication> {
  businessApplicationMachine.assertTransition(application.state, input.to)
  const [moved] = await tx
    .update(kybApplications)
    .set({ ...input.changes, state: input.to })
    .where(eq(kybApplications.id, application.id))
    .returning()
  await recordTransition(tx, {
    aggregateType: BUSINESS_APPLICATION_AGGREGATE,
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
