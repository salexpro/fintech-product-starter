import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

import { REASON_CODE_SQL_PATTERN } from '../../../domain/shared/reason-code'
import {
  STATES_BY_KIND,
  type TransferState,
} from '../../../domain/transfers/states'
import {
  RAIL_ASSETS,
  TRANSFER_KINDS,
  TRANSFER_RAILS,
  type TransferKind,
  type TransferRail,
} from '../../../domain/transfers/transfer'
import { assets } from './assets'
import { minorUnits, oneOf, rowVersion, timestamptz } from './columns'
import { customers } from './customers'

/**
 * One row per deposit or withdrawal. The row says where the transfer
 * stands. The money itself is in the ledger, under the transfer's id
 * as the journal reference, and the story of how the row got to its
 * state is in the transitions log.
 *
 * A row is never deleted, and its amount, asset and customer never
 * change. Everything that moves it does so through a state machine in
 * src/domain/transfers.
 */
export const transfers = pgTable(
  'transfers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id),
    kind: text('kind').$type<TransferKind>().notNull(),
    rail: text('rail').$type<TransferRail>().notNull(),
    asset: text('asset')
      .notNull()
      .references(() => assets.code),
    /** Minor units of the asset. */
    amount: minorUnits('amount').notNull(),
    state: text('state').$type<TransferState>().notNull(),
    /** How often the provider has been asked where the transfer stands. */
    attempt: integer('attempt').notNull().default(0),
    /**
     * When to ask the provider again. Null while nothing is waited
     * for. The status sweeper picks the rows whose time has come.
     */
    nextAttemptAt: timestamptz('next_attempt_at'),
    /** The provider's own id for the transfer, once it has taken it. */
    providerReference: text('provider_reference'),
    /**
     * Why the transfer left the normal path, as a reason code. Set
     * when it fails, is returned, is rejected or is parked.
     */
    failureReason: text('failure_reason'),
    /**
     * The screening hold that stopped a withdrawal, once there is one.
     * A decision on a hold is acted on only when it names this one.
     */
    holdId: text('hold_id'),
    /**
     * The linked bank account a bank transfer comes from or goes to,
     * by the id in src/domain/transfers/funding-sources.ts.
     */
    fundingSourceId: text('funding_source_id'),
    /**
     * The key the request was sent with. Layer three of four
     * (ADR 0005): should the idempotency record be gone or skipped, a
     * second insert under the same key still fails on the index below.
     */
    idempotencyKey: text('idempotency_key'),
    version: rowVersion(),
    /**
     * Written by the code that creates the row, from its own clock and
     * so to the millisecond. The list is paged by this and the id, and
     * a cursor carries it as an ISO string, which holds no more.
     */
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    /** When the transfer settled or ended. Null while it is under way. */
    completedAt: timestamptz('completed_at'),
  },
  (table) => [
    check('transfers_kind_check', oneOf(table.kind, TRANSFER_KINDS)),
    check('transfers_rail_check', oneOf(table.rail, TRANSFER_RAILS)),
    // A row of one kind never holds a state of the other
    check(
      'transfers_state_check',
      sql.join(
        TRANSFER_KINDS.map(
          (kind) =>
            sql`(${table.kind} = ${sql.raw(`'${kind}'`)} and ${oneOf(table.state, STATES_BY_KIND[kind])})`
        ),
        sql` or `
      )
    ),
    // Each rail carries one asset: dollars by bank, the stablecoin on chain
    check(
      'transfers_rail_asset_check',
      sql.join(
        TRANSFER_RAILS.map(
          (rail) =>
            sql`(${table.rail} = ${sql.raw(`'${rail}'`)} and ${table.asset} = ${sql.raw(`'${RAIL_ASSETS[rail]}'`)})`
        ),
        sql` or `
      )
    ),
    check('transfers_amount_check', sql`${table.amount} > 0`),
    check('transfers_attempt_check', sql`${table.attempt} >= 0`),
    check(
      'transfers_failure_reason_check',
      sql`${table.failureReason} is null or ${table.failureReason} ~ ${sql.raw(`'${REASON_CODE_SQL_PATTERN}'`)}`
    ),
    // A bank transfer names the linked account it uses
    check(
      'transfers_bank_source_check',
      sql`${table.rail} <> 'bank' or ${table.fundingSourceId} is not null`
    ),
    uniqueIndex('transfers_idempotency_key')
      .on(table.customerId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    // A customer's transfers, newest first
    index('transfers_customer_idx').on(
      table.customerId,
      table.createdAt.desc(),
      table.id.desc()
    ),
    // What the status sweeper scans
    index('transfers_due_idx')
      .on(table.nextAttemptAt)
      .where(sql`${table.nextAttemptAt} is not null`),
    // What the sweeper for stuck transfers scans
    index('transfers_state_idx').on(table.state),
  ]
)
