import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

import {
  APPROVAL_ACTIONS,
  APPROVAL_LAPSE_REASONS,
  APPROVAL_STATES,
  APPROVAL_SUBJECTS,
  type ApprovalAction,
  type ApprovalLapseReason,
  type ApprovalState,
  type ApprovalSubjectType,
} from '../../../domain/approvals/request'
import type { Json } from '../../../domain/shared/json'
import { assets } from './assets'
import { minorUnits, oneOf, rowVersion, timestamptz } from './columns'
import { customers } from './customers'

/**
 * The requests for a second person's approval. What was asked for never
 * changes, and a request that has ended never changes at all: a trigger
 * sees to both (migration 0060). The checks below refuse an approval by
 * the person who asked, by the person it is about, and one that came too
 * late, whatever the application does.
 */
export const approvalRequests = pgTable(
  'approval_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    action: text('action').$type<ApprovalAction>().notNull(),
    subjectType: text('subject_type').$type<ApprovalSubjectType>().notNull(),
    subjectId: text('subject_id').notNull(),
    /**
     * The version the person who asked looked at. Null for a role, and 0 for
     * the level of a customer nobody has set one for.
     */
    subjectVersion: integer('subject_version'),
    /** The checked body of the action, and what words need. Codes only. */
    payload: jsonb('payload').$type<{ [key: string]: Json }>().notNull(),
    /** The user it is about: the customer, or whose roles change. */
    aboutUserId: text('about_user_id').notNull(),
    customerId: uuid('customer_id').references(() => customers.id),
    asset: text('asset').references(() => assets.code),
    amount: minorUnits('amount'),
    state: text('state').$type<ApprovalState>().notNull().default('pending'),
    lapseReason: text('lapse_reason').$type<ApprovalLapseReason>(),
    requestedBy: text('requested_by').notNull(),
    requestedAt: timestamptz('requested_at').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    /** Who approved, declined or withdrew it. Null when it lapsed. */
    closedBy: text('closed_by'),
    closedAt: timestamptz('closed_at'),
    version: rowVersion(),
  },
  (table) => [
    check(
      'approval_requests_action_check',
      oneOf(table.action, APPROVAL_ACTIONS)
    ),
    check('approval_requests_state_check', oneOf(table.state, APPROVAL_STATES)),
    check(
      'approval_requests_subject_check',
      sql.join(
        APPROVAL_ACTIONS.map(
          (action) =>
            sql`(${oneOf(table.action, [action])} and ${oneOf(table.subjectType, [APPROVAL_SUBJECTS[action]])})`
        ),
        sql` or `
      )
    ),
    // Money has a customer, a version and an amount. A level and an account
    // have the first two, and a role none
    check(
      'approval_requests_money_check',
      sql`num_nonnulls(${table.customerId}, ${table.subjectVersion}) = case when ${table.action} = 'role.grant' then 0 else 2 end and num_nonnulls(${table.asset}, ${table.amount}) = case when ${table.action} in ('role.grant', 'level.raise', 'customer.unfreeze', 'second_factor.remove') then 0 else 2 end`
    ),
    check(
      'approval_requests_two_people_check',
      sql`${table.state} <> 'approved' or (${table.closedBy} is not null and ${table.closedBy} <> ${table.requestedBy} and ${table.closedBy} <> ${table.aboutUserId})`
    ),
    // Nobody asks for their own money or limits. An admin may ask for a role
    check(
      'approval_requests_own_money_check',
      sql`${table.action} = 'role.grant' or ${table.requestedBy} <> ${table.aboutUserId}`
    ),
    check(
      'approval_requests_in_time_check',
      sql`${table.state} <> 'approved' or ${table.closedAt} < ${table.expiresAt}`
    ),
    check(
      'approval_requests_closed_check',
      sql`(${table.state} = 'pending') = (${table.closedAt} is null) and (${table.state} in ('pending', 'lapsed')) = (${table.closedBy} is null) and (${table.state} <> 'withdrawn' or ${table.closedBy} = ${table.requestedBy}) and (${table.state} <> 'declined' or ${table.closedBy} <> ${table.requestedBy})`
    ),
    check(
      'approval_requests_lapse_check',
      sql`(${table.state} = 'lapsed') = (${table.lapseReason} is not null) and (${table.lapseReason} is null or ${oneOf(table.lapseReason, APPROVAL_LAPSE_REASONS)})`
    ),
    // One request waits per action on a record. A customer can have one for
    // their limits and one for a frozen account
    uniqueIndex('approval_requests_pending_key')
      .on(table.action, table.subjectId)
      .where(sql`${table.state} = 'pending'`),
    // The queue, the longest wait first, and the others newest first
    index('approval_requests_state_idx').on(
      table.state,
      table.requestedAt,
      table.id
    ),
  ]
)
