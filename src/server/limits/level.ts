import 'server-only'

import { and, eq } from 'drizzle-orm'
import type { z } from 'zod'

import { levelNeedsSecondPerson } from '~domain/approvals/policy'
import type { ApprovedRequest } from '~domain/approvals/request'
import type { Permission } from '~domain/authz/permissions'
import {
  LEVEL_ERROR_CODES,
  LEVEL_NOTE_LABELS,
  levelGate,
  levelNotesFor,
  type LevelNote,
} from '~domain/limits/level-gate'
import { levelAt, type LimitLevel } from '~domain/limits/levels'
import { API_ERROR_CODES } from '~lib/api/problem'
import { fileApproval, recordApproval } from '~server/approvals/store'
import { writeAudit } from '~server/audit/write'
import type { AuthAdapter } from '~server/auth/adapter'
import { accessOf } from '~server/authz/roles'
import { lockCustomerMoney } from '~server/customers/customers'
import type { Executor, Tx } from '~server/db/client'
import { customerLevels, customers } from '~server/db/schema'
import type { JourneyCaller } from '~server/demo/journeys'
import type { customerLimitsSchema } from '~server/http/contracts/limits'
import { assertFresh } from '~server/http/fresh'
import { ApiProblem } from '~server/http/problem'
import { getRouteRuntime } from '~server/http/runtime'
import { notOwnedBy } from '~server/ops/own-records'
import { usersById } from '~server/ops/people'

import { limitsOf } from './room'

/**
 * What staff read and change of a customer's level. The rules are in
 * src/domain/limits/level-gate.ts.
 */
export interface LevelViewer {
  id: string
  permissions: readonly Permission[]
  /** In demo mode, the browser of the person. */
  journey?: JourneyCaller | null
}

/** A customer with the level staff set, if they did. */
type Subject = Pick<
  typeof customers.$inferSelect,
  'id' | 'userId' | 'verifiedAt'
> & { set: typeof customerLevels.$inferSelect | null }

const versionOf = ({ set }: Subject) => set?.version ?? 0

const levelOf = ({ verifiedAt, set }: Subject, now: Date) =>
  levelAt({ verifiedAt, setLevel: set?.level ?? null }, now).level

async function findSubject(
  db: Executor,
  customerId: string,
  viewerId?: string
): Promise<Subject> {
  const [subject] = await db
    .select({
      id: customers.id,
      userId: customers.userId,
      verifiedAt: customers.verifiedAt,
      set: customerLevels,
    })
    .from(customers)
    .leftJoin(customerLevels, eq(customerLevels.customerId, customers.id))
    .where(
      and(
        eq(customers.id, customerId),
        // Their own does not exist to them, as in the whole console
        viewerId === undefined ? undefined : notOwnedBy(viewerId, customers.id)
      )
    )
  if (!subject) throw noSuchCustomer()
  return subject
}

const noSuchCustomer = () =>
  new ApiProblem({
    status: 404,
    code: API_ERROR_CODES.not_found,
    detail: 'There is no customer with this id.',
  })

/**
 * A customer for a change of level, behind the row that every deposit and
 * withdrawal takes: one that is asked for now is on the level of before.
 */
export async function lockLevel(tx: Tx, customerId: string): Promise<Subject> {
  await lockCustomerMoney(tx, customerId)
  return findSubject(tx, customerId)
}

interface Change {
  subject: Subject
  to: LimitLevel
  note: LevelNote
}

/**
 * Every check of a change, on a customer the caller has locked: their own is
 * 404 before anything else is said about it, then the version the person
 * looked at, then the gate with their roles read again, then whether the
 * note fits.
 */
export async function checkLevelChange(
  tx: Tx,
  input: Change & {
    expectedVersion: number
    viewer: Pick<LevelViewer, 'id' | 'journey'>
    now: Date
  }
): Promise<LevelViewer> {
  const { subject, to, note, now } = input
  if (subject.userId === input.viewer.id) throw noSuchCustomer()
  assertFresh(versionOf(subject), input.expectedVersion)
  const { permissions } = await accessOf(tx, input.viewer.id)
  const level = levelOf(subject, now)
  const answer = levelGate({
    level,
    permissions,
    actorId: input.viewer.id,
    customerUserId: subject.userId,
  })[to]
  if (!answer.allowed) {
    throw answer.reason === 'LEVEL_CHANGE_NOT_PERMITTED'
      ? new ApiProblem({
          status: 403,
          code: API_ERROR_CODES.forbidden,
          detail: 'Your role does not allow this.',
        })
      : new ApiProblem({
          status: answer.reason === LEVEL_ERROR_CODES.unchanged ? 409 : 403,
          code: answer.reason,
          detail: answer.message,
        })
  }
  if (!levelNotesFor(level, to).includes(note)) {
    throw new ApiProblem({
      status: 422,
      code: API_ERROR_CODES.validation_failed,
      detail: 'The request is not valid.',
      errors: [{ path: 'note', message: 'This note does not fit the change.' }],
    })
  }
  return { ...input.viewer, permissions }
}

/** Sets the level of a customer that passed checkLevelChange. */
export async function executeLevelChange(
  tx: Tx,
  input: Change & {
    actorId: string
    now: Date
    requestId: string
    /** The request this carries out, when a second person approved it. */
    approved?: ApprovedRequest
  }
): Promise<void> {
  const { subject, to: level, note, actorId, now, approved } = input
  const set = { level, note, setBy: actorId, setAt: now }
  await tx
    .insert(customerLevels)
    .values({ customerId: subject.id, ...set })
    .onConflictDoUpdate({ target: customerLevels.customerId, set })
  await writeAudit(tx, {
    actor: { type: 'operator', id: actorId },
    action: 'customers.customer.level_changed',
    entity: { type: 'customer', id: subject.id },
    severity: 'high',
    trigger: 'api',
    requestId: input.requestId,
    before: { level: levelOf(subject, now) },
    after: { level, note, ...approved },
  })
}

/**
 * A change of level as the route takes it, in the route's transaction. A
 * raise is filed for a second person instead, while the setting is on, and
 * the level stays as it is.
 */
export async function changeLevelRequest(
  tx: Tx,
  input: {
    customerId: string
    to: LimitLevel
    note: LevelNote
    expectedVersion: number
    viewer: LevelViewer
    auth: AuthAdapter
    now: Date
    requestId: string
  }
): Promise<{ asked: boolean; body: CustomerLimitsBody }> {
  const { to, note, now, requestId } = input
  const subject = await lockLevel(tx, input.customerId)
  const viewer = await checkLevelChange(tx, { ...input, subject })
  const asked = levelNeedsSecondPerson(getRouteRuntime().secondApprovalFrom, to)
  if (asked) {
    await fileApproval(tx, {
      ask: {
        action: 'level.raise',
        payload: { before: levelOf(subject, now), after: to, note },
      },
      subject: {
        id: subject.id,
        version: versionOf(subject),
        aboutUserId: subject.userId,
        customerId: subject.id,
        money: null,
      },
      requestedBy: viewer.id,
      now,
      requestId,
    })
  } else {
    await executeLevelChange(tx, {
      subject,
      to,
      note,
      actorId: viewer.id,
      now,
      requestId,
    })
  }
  return { asked, body: await customerLimitsView(tx, { ...input, viewer }) }
}

export type CustomerLimitsBody = z.input<typeof customerLimitsSchema>

/** What the console shows of a customer's limits, or 404. */
export async function customerLimitsView(
  db: Executor,
  input: {
    customerId: string
    viewer: LevelViewer
    auth: AuthAdapter
    now: Date
  }
): Promise<CustomerLimitsBody> {
  const { customerId, viewer, auth, now } = input
  const subject = await findSubject(db, customerId, viewer.id)
  const { set } = subject
  const limits = await limitsOf(db, {
    customerId,
    now,
    journey: viewer.journey,
  })
  const users = await usersById(db, auth, [set?.setBy])
  return {
    customerId,
    ...limits,
    set: set && {
      level: set.level,
      noteLabel: LEVEL_NOTE_LABELS[set.note],
      by: { id: set.setBy, name: users.get(set.setBy)?.name ?? null },
      at: set.setAt.toISOString(),
    },
    actions: levelGate({
      level: limits.level,
      permissions: viewer.permissions,
      actorId: viewer.id,
      customerUserId: subject.userId,
    }),
    approval: await recordApproval(db, {
      action: 'level.raise',
      subjectId: customerId,
      second: {
        needed: levelNeedsSecondPerson(
          getRouteRuntime().secondApprovalFrom,
          'raised'
        ),
        because: null,
      },
      auth,
    }),
    version: versionOf(subject),
  }
}
