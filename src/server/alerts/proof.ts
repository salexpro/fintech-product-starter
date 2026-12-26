import 'server-only'

import { eq, isNull, lte, or } from 'drizzle-orm'

import { withTx, type Db } from '~server/db/client'
import { alertWatch } from '~server/db/schema'
import { describeError } from '~server/describe-error'
import { isInTigerBeetle } from '~server/ledger/choice'
import { health } from '~server/ledger/health'

import { isAhead, limitTx } from './limits'

/**
 * How old a proof has to be before the next. Less than a day, for a schedule
 * that comes once a day and keeps only its hour.
 */
const DUE_AFTER_MS = 20 * 60 * 60_000

/**
 * The longest each of the proof's three reads may take. The scheduled run
 * has a minute in all, and its own work comes first.
 */
const PROOF_TIMEOUT_MS = 5_000

/**
 * Adds the ledger up once a day, and on every scheduled run while it does
 * not come out, so that the alert ends when the ledger is right again.
 *
 * It reads every entry there is. So it goes after the work of the run, and
 * each of its reads has a limit: a ledger that has grown past it must not
 * take the run down with it. A proof that does not come to its end is
 * logged, tried again on the next run, and told about after two days
 * (`ledger_unproven`).
 *
 * Not for TigerBeetle, whose job compares it with Postgres on every run.
 */
export async function proveLedger(
  db: Db,
  now: Date,
  timeoutMs: number = PROOF_TIMEOUT_MS
): Promise<void> {
  if (isInTigerBeetle()) return
  const due = await db.$count(
    alertWatch,
    or(
      isNull(alertWatch.ledgerProvenAt),
      lte(alertWatch.ledgerProvenAt, new Date(+now - DUE_AFTER_MS)),
      isAhead(alertWatch.ledgerProvenAt, now),
      eq(alertWatch.ledgerAddsUp, false)
    )
  )
  if (due === 0) return
  try {
    const { ok } = await withTx(db, async (tx) => {
      await limitTx(tx, timeoutMs)
      return health(tx)
    })
    await db.update(alertWatch).set({ ledgerProvenAt: now, ledgerAddsUp: ok })
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'alerts.ledger.not_proven',
        error: describeError(error),
      })
    )
  }
}
