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
  DESTINATION_KINDS,
  type DestinationKind,
} from '../../../domain/transfers/destinations'
import {
  PARKABLE_STATES,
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
import {
  RECIPIENTS,
  WALLET_HOLDERS,
  type Recipient,
  type WalletHolder,
} from '../../../domain/travel-rule/details'
import { assets } from './assets'
import { minorUnits, oneOf, rowVersion, timestamptz } from './columns'
import { customers } from './customers'

/**
 * An address outside the platform that a customer sends ACUSD to. A
 * row is never deleted: removing an address sets `removed_at`, so a
 * transfer that went to it still says where. The address never
 * changes. A send to it is allowed from `usable_after` on.
 */
export const withdrawalDestinations = pgTable(
  'withdrawal_destinations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id),
    kind: text('kind').$type<DestinationKind>().notNull(),
    /** What the customer calls it. Checked by checkLabel. */
    label: text('label').notNull(),
    /** 0x and 40 hexadecimal characters, in lower case. */
    address: text('address').notNull(),
    /** The end of the cool-off: no send goes to it before this. */
    usableAfter: timestamptz('usable_after').notNull(),
    removedAt: timestamptz('removed_at'),
    // Who holds the wallet and who receives there, as the customer said
    // when they added it. All null in a row from before the app asked
    heldBy: text('held_by').$type<WalletHolder>(),
    /** The provider's id on the Travel Rule vendor's list. */
    providerId: text('provider_id'),
    /** What the vendor called it then. */
    providerName: text('provider_name'),
    recipient: text('recipient').$type<Recipient>(),
    /**
     * The full name of another person. Kept here and in
     * `travel_rule_parties` only. The purge clears it some time after
     * the address was removed.
     */
    recipientName: text('recipient_name'),
    version: rowVersion(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    check(
      'withdrawal_destinations_kind_check',
      oneOf(table.kind, DESTINATION_KINDS)
    ),
    check(
      'withdrawal_destinations_address_check',
      sql`${table.address} ~ '^0x[0-9a-f]{40}$'`
    ),
    check(
      'withdrawal_destinations_label_check',
      sql`char_length(${table.label}) between 1 and 40`
    ),
    // Every detail or none. A provider only when one holds the wallet,
    // and a name only for another person
    check(
      'withdrawal_destinations_details_check',
      sql`(num_nonnulls(${table.heldBy}, ${table.recipient}, ${table.providerId}, ${table.providerName}, ${table.recipientName}) = 0) or (${table.heldBy} is not null and ${table.recipient} is not null and ${oneOf(table.heldBy, WALLET_HOLDERS)} and ${oneOf(table.recipient, RECIPIENTS)} and (${table.providerId} is null or ${table.heldBy} = 'provider') and (${table.providerId} is null) = (${table.providerName} is null) and case ${table.recipient} when 'other' then ${table.recipientName} is not null or ${table.removedAt} is not null else ${table.recipientName} is null end)`
    ),
    // An address is on a customer's list once, while it is not removed
    uniqueIndex('withdrawal_destinations_active_address')
      .on(table.customerId, table.address)
      .where(sql`${table.removedAt} is null`),
    index('withdrawal_destinations_customer_idx').on(
      table.customerId,
      table.createdAt
    ),
  ]
)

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
    /**
     * How often the provider has been asked where the transfer stands,
     * since it was created or last resumed.
     */
    attempt: integer('attempt').notNull().default(0),
    /**
     * The state a parked transfer was parked from, and the one it may
     * go back to (parkedExits). Null while it is not parked.
     */
    parkedFrom: text('parked_from').$type<TransferState>(),
    /**
     * How often a person sent the transfer back from `parked` to carry
     * on. Its status checks count from one again each time, and their
     * events are keyed apart by this (statusDueEvent).
     */
    resumes: integer('resumes').notNull().default(0),
    /**
     * The freezes of the customer when this was asked for, or when a
     * person last sent it on.
     * With more by now, the account was frozen while it was on its way, and
     * it does not go out by itself (src/server/customers/standing.ts).
     */
    customerFreezes: integer('customer_freezes').notNull().default(0),
    /**
     * When the transfer was last parked, on the app's clock. Set by
     * parkTransfer each time it parks, and kept after a person moves it
     * on. The parked queue of the ops console waits in this order.
     */
    parkedAt: timestamptz('parked_at'),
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
    /** The address a send on chain goes to. */
    destinationId: uuid('destination_id').references(
      () => withdrawalDestinations.id
    ),
    /**
     * The key the request was sent with. Layer three of four
     * (ADR 0005): should the idempotency record be gone or skipped, a
     * second insert under the same key still fails, on the id made from
     * it (requestRecordId) or on the index below.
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
    /**
     * When the transfer settled, kept after a return. A deposit the
     * bank takes back after it arrived is told apart by it: the amount
     * left the customer's balance again.
     */
    settledAt: timestamptz('settled_at'),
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
    check('transfers_resumes_check', sql`${table.resumes} >= 0`),
    // A transfer is parked only from a state its kind can be parked from
    check(
      'transfers_parked_from_check',
      sql`${table.parkedFrom} is null or ${sql.join(
        TRANSFER_KINDS.map(
          (kind) =>
            sql`(${table.kind} = ${sql.raw(`'${kind}'`)} and ${oneOf(table.parkedFrom, PARKABLE_STATES[kind])})`
        ),
        sql` or `
      )}`
    ),
    // A parked transfer names the state it was parked from, and only
    // a parked one does
    check(
      'transfers_parked_from_required_check',
      sql`(${table.state} = 'parked') = (${table.parkedFrom} is not null)`
    ),
    // A parked transfer says since when
    check(
      'transfers_parked_at_check',
      sql`${table.state} <> 'parked' or ${table.parkedAt} is not null`
    ),
    check(
      'transfers_failure_reason_check',
      sql`${table.failureReason} is null or ${table.failureReason} ~ ${sql.raw(`'${REASON_CODE_SQL_PATTERN}'`)}`
    ),
    // A bank transfer names the linked account it uses
    check(
      'transfers_bank_source_check',
      sql`${table.rail} <> 'bank' or ${table.fundingSourceId} is not null`
    ),
    // A send on chain names the address it goes to
    check(
      'transfers_chain_destination_check',
      sql`${table.rail} <> 'chain' or ${table.destinationId} is not null`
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
    // The parked queue of the ops console, the longest wait first
    index('transfers_parked_idx').on(table.state, table.parkedAt, table.id),
    // The ops console's list of every transfer, newest first
    index('transfers_created_idx').on(table.createdAt.desc(), table.id.desc()),
    // The deposits of a customer that a bank can still take back, however
    // long ago they were asked for (src/server/limits/room.ts)
    index('transfers_uncleared_idx')
      .on(table.customerId, table.settledAt)
      .where(
        sql`${table.kind} = 'deposit' and ${table.state} not in ('failed', 'returned')`
      ),
    // How many settled lately (src/server/alerts)
    index('transfers_settled_idx')
      .on(table.settledAt)
      .where(sql`${table.settledAt} is not null`),
    // The ops console finds a transfer by its provider's reference
    index('transfers_provider_reference_idx')
      .on(table.providerReference)
      .where(sql`${table.providerReference} is not null`),
  ]
)
