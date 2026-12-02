import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'

import {
  ACCOUNT_KINDS,
  DIRECTIONS,
  type AccountKind,
  type Direction,
} from '../../../domain/ledger/accounts'
import { BUCKETS, type Bucket } from '../../../domain/ledger/buckets'
import { assets } from './assets'
import { minorUnits, oneOf, timestamptz } from './columns'

// The double-entry ledger. The rules that must hold whatever the
// application does are constraints and triggers here and in the
// ledger_guards migration. See docs/ledger.md.

export const ledgerAccounts = pgTable(
  'ledger_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** cust:<customer id> or plat:<name>. */
    code: text('code').notNull().unique(),
    kind: text('kind').$type<AccountKind>().notNull(),
    /** The side that makes the balance grow. */
    normalSide: text('normal_side').$type<Direction>().notNull(),
    /** Only for platform accounts that hold a net position. */
    allowNegative: boolean('allow_negative').notNull().default(false),
    name: text('name').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (table) => [
    check('ledger_accounts_kind_check', oneOf(table.kind, ACCOUNT_KINDS)),
    check(
      'ledger_accounts_normal_side_check',
      oneOf(table.normalSide, DIRECTIONS)
    ),
    check(
      'ledger_accounts_code_check',
      sql`${table.code} ~ '^(cust|plat):[a-z0-9][a-z0-9_-]{0,62}$'`
    ),
    // A customer account is credit normal and can never go negative.
    check(
      'ledger_accounts_customer_rules_check',
      sql`${table.kind} <> 'customer' or (${table.normalSide} = 'credit' and not ${table.allowNegative})`
    ),
    // Target of the foreign key from ledger_balances, which copies the
    // two columns its CHECKs need.
    unique('ledger_accounts_rules_key').on(
      table.id,
      table.kind,
      table.allowNegative
    ),
  ]
)

export const ledgerJournals = pgTable(
  'ledger_journals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** What happened: deposit.settled, trade.buy.filled. */
    kind: text('kind').notNull(),
    /** The business object it happened to. */
    reference: text('reference').notNull(),
    /** SHA-256 of kind, reference and entries. Posting twice is a no-op. */
    uniqHash: text('uniq_hash').notNull().unique(),
    /** The journal this one undoes. A journal is undone at most once. */
    reversesJournalId: uuid('reverses_journal_id')
      .references((): AnyPgColumn => ledgerJournals.id)
      .unique(),
    memo: text('memo'),
    postedAt: timestamptz('posted_at').notNull().defaultNow(),
  },
  (table) => [
    // One journal per event per object, whatever its amounts
    unique('ledger_journals_kind_reference_key').on(
      table.kind,
      table.reference
    ),
    // Every journal of one object, whatever its kind: the postings of an
    // ops detail page (postingsFor) and the reference filter of the
    // journals list. The key above starts with the kind, so it cannot
    // answer that alone.
    index('ledger_journals_reference_idx').on(table.reference),
    check(
      'ledger_journals_uniq_hash_check',
      sql`${table.uniqHash} ~ '^[0-9a-f]{64}$'`
    ),
    check(
      'ledger_journals_not_self_reversing_check',
      sql`${table.reversesJournalId} <> ${table.id}`
    ),
  ]
)

export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    id: bigint('id', { mode: 'bigint' })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    journalId: uuid('journal_id')
      .notNull()
      .references(() => ledgerJournals.id),
    accountId: uuid('account_id')
      .notNull()
      .references(() => ledgerAccounts.id),
    asset: text('asset')
      .notNull()
      .references(() => assets.code),
    bucket: text('bucket').$type<Bucket>().notNull(),
    direction: text('direction').$type<Direction>().notNull(),
    amount: minorUnits('amount').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (table) => [
    check('ledger_entries_bucket_check', oneOf(table.bucket, BUCKETS)),
    check('ledger_entries_direction_check', oneOf(table.direction, DIRECTIONS)),
    check('ledger_entries_amount_check', sql`${table.amount} > 0`),
    // An account bucket appears once per journal
    unique('ledger_entries_journal_line_key').on(
      table.journalId,
      table.accountId,
      table.asset,
      table.bucket
    ),
    index('ledger_entries_account_idx').on(
      table.accountId,
      table.asset,
      table.bucket
    ),
  ]
)

export const ledgerBalances = pgTable(
  'ledger_balances',
  {
    accountId: uuid('account_id').notNull(),
    asset: text('asset')
      .notNull()
      .references(() => assets.code),
    bucket: text('bucket').$type<Bucket>().notNull(),
    // Copies of the account's rules, kept honest by the foreign key
    // below, so the CHECKs can read them.
    accountKind: text('account_kind').$type<AccountKind>().notNull(),
    allowNegative: boolean('allow_negative').notNull(),
    /** On the account's normal side: positive is the healthy direction. */
    // A SQL default: drizzle-kit cannot write a bigint literal
    amount: minorUnits('amount')
      .notNull()
      .default(sql`0`),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.asset, table.bucket] }),
    foreignKey({
      name: 'ledger_balances_account_rules_fk',
      columns: [table.accountId, table.accountKind, table.allowNegative],
      foreignColumns: [
        ledgerAccounts.id,
        ledgerAccounts.kind,
        ledgerAccounts.allowNegative,
      ],
    }),
    check('ledger_balances_bucket_check', oneOf(table.bucket, BUCKETS)),
    check(
      'ledger_balances_customer_not_negative_check',
      sql`${table.accountKind} <> 'customer' or ${table.amount} >= 0`
    ),
    check(
      'ledger_balances_platform_floor_check',
      sql`${table.accountKind} <> 'platform' or ${table.allowNegative} or ${table.amount} >= 0`
    ),
  ]
)
