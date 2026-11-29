import { sql } from 'drizzle-orm'
import { check, pgTable, smallint, text } from 'drizzle-orm/pg-core'

import { oneOf, timestamptz } from './columns'

// Reference data. The rows mirror src/domain/money/assets.ts and are
// written by the seed, so other tables can point at them.

export const assets = pgTable(
  'assets',
  {
    code: text('code').primaryKey(),
    kind: text('kind').$type<'fiat' | 'stablecoin' | 'equity'>().notNull(),
    name: text('name').notNull(),
    /** Decimal places of the minor unit that amounts are stored in. */
    scale: smallint('scale').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (table) => [
    check(
      'assets_kind_check',
      oneOf(table.kind, ['fiat', 'stablecoin', 'equity'])
    ),
    check('assets_scale_check', sql`${table.scale} between 0 and 18`),
  ]
)

export const instruments = pgTable(
  'instruments',
  {
    symbol: text('symbol').primaryKey(),
    name: text('name').notNull(),
    /** The asset that is bought and sold. */
    baseAsset: text('base_asset')
      .notNull()
      .references(() => assets.code),
    /** The asset that prices are quoted in. */
    quoteAsset: text('quote_asset')
      .notNull()
      .references(() => assets.code),
    /** Decimal places of a price. */
    priceScale: smallint('price_scale').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (table) => [
    check(
      'instruments_price_scale_check',
      sql`${table.priceScale} between 0 and 18`
    ),
    check(
      'instruments_assets_differ_check',
      sql`${table.baseAsset} <> ${table.quoteAsset}`
    ),
  ]
)
