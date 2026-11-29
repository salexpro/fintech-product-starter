import 'server-only'

import { sql } from 'drizzle-orm'

import { ASSETS, INSTRUMENTS } from '~domain/money/assets'
import { OUTBOX_PAUSED_SWITCH } from '~domain/outbox/events'

import { ensurePlatformAccounts } from '~server/ledger/accounts'

import type { Executor } from './client'
import { assets, instruments, systemSwitches } from './schema'

/**
 * Writes the reference data the rest of the schema points at: assets,
 * instruments, the platform's ledger accounts and the system switches.
 * Safe to run again: existing rows are updated in place. It adds no
 * customers and no balances.
 */
export async function seedReferenceData(db: Executor) {
  await db
    .insert(assets)
    .values(
      Object.values(ASSETS).map(({ code, kind, name, scale }) => ({
        code,
        kind,
        name,
        scale,
      }))
    )
    .onConflictDoUpdate({
      target: assets.code,
      set: {
        kind: sql`excluded.kind`,
        name: sql`excluded.name`,
        scale: sql`excluded.scale`,
      },
    })

  await db
    .insert(instruments)
    .values(
      Object.values(INSTRUMENTS).map((instrument) => ({
        symbol: instrument.symbol,
        name: instrument.name,
        baseAsset: instrument.baseAsset,
        quoteAsset: instrument.quoteAsset,
        priceScale: instrument.priceScale,
      }))
    )
    .onConflictDoUpdate({
      target: instruments.symbol,
      set: {
        name: sql`excluded.name`,
        baseAsset: sql`excluded.base_asset`,
        quoteAsset: sql`excluded.quote_asset`,
        priceScale: sql`excluded.price_scale`,
      },
    })

  await ensurePlatformAccounts(db)

  // The emergency stop starts off. An existing row is left as it is:
  // a seed must never undo what an operator set.
  await db
    .insert(systemSwitches)
    .values({ key: OUTBOX_PAUSED_SWITCH, value: false })
    .onConflictDoNothing()
}
