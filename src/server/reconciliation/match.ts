import 'server-only'

import {
  and,
  asc,
  eq,
  inArray,
  lt,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'

import type { AuditAction } from '~domain/audit/types'
import { formatDecimal } from '~domain/money/decimal'
import { ORDER_STATES_AT_BROKER } from '~domain/orders/order'
import {
  BREAK_AGGREGATE,
  breakMachine,
  type BreakState,
  type BreakType,
} from '~domain/reconciliation/break'
import {
  decideLines,
  overdueBefore,
  type LineOwner,
  type MatchingFacts,
} from '~domain/reconciliation/matching'
import { signedAmount } from '~domain/reconciliation/statement'
import { isInFlightState } from '~domain/transfers/states'
import { writeAudit } from '~server/audit/write'
import type { Executor, Tx } from '~server/db/client'
import {
  externalStatementLines,
  ledgerJournals,
  orderFills,
  orders,
  reconBreaks,
  reconMatches,
  transfers,
} from '~server/db/schema'
import type { MoveActor } from '~server/transfers/moves'
import { recordTransition } from '~server/transitions/record'

import { bankMovements, bankMovementsWhere } from './movements'
import { statementsBeganAt } from './source'

/** Items one transaction looks at. */
export const RECON_BATCH = 500

const lines = externalStatementLines
export type StatementLine = typeof lines.$inferSelect
export type Break = typeof reconBreaks.$inferSelect

const SYSTEM: MoveActor = { type: 'system' }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** A line no rule and no person has settled, for a query on the lines. */
export const lineUnmatched = (): SQL =>
  sql`not exists (select 1 from ${reconMatches} where ${reconMatches.lineId} = ${lines.id})`

/** Two amounts that differ hold both their sides, once in one break. */
const lineHeld = (): SQL =>
  sql`exists (select 1 from ${reconBreaks} where ${reconBreaks.lineId} = ${lines.id} and ${reconBreaks.journalId} is not null)`

const undecided = (): SQL => sql`(${lineUnmatched()} and not ${lineHeld()})`

const present = (values: (string | null)[]) => [
  ...new Set(values.filter((value) => value !== null)),
]

const sharesReference = (refs: string[], ours: string[]): SQL =>
  or(inArray(lines.providerReference, refs), inArray(lines.ourReference, ours))!

/** Whether background work still asks the bank about a transfer. */
export const isAsking = (transfer: typeof transfers.$inferSelect): boolean =>
  transfer.state === 'settled'
    ? transfer.nextAttemptAt !== null && transfer.providerReference !== null
    : isInFlightState(transfer.kind, transfer.state)

/** Every record the references of these lines name. */
async function factsFor(
  tx: Tx,
  open: readonly StatementLine[]
): Promise<MatchingFacts> {
  const refs = present(open.map((line) => line.providerReference))
  const ours = present(open.map((line) => line.ourReference))
  const ids = ours.filter((value) => UUID.test(value))

  const found = await tx
    .select()
    .from(transfers)
    .where(
      and(
        eq(transfers.rail, 'bank'),
        or(
          inArray(transfers.providerReference, refs),
          inArray(transfers.id, ids)
        )
      )
    )
  const fills = await tx
    .select({
      id: orderFills.id,
      providerFillId: orderFills.providerFillId,
      orderId: orderFills.orderId,
      customerId: orders.customerId,
    })
    .from(orderFills)
    .innerJoin(orders, eq(orders.id, orderFills.orderId))
    .where(inArray(orderFills.providerFillId, refs))
  const placed = await tx
    .select({
      id: orders.id,
      state: orders.state,
      customerId: orders.customerId,
    })
    .from(orders)
    .where(inArray(orders.id, [...ids, ...fills.map((fill) => fill.orderId)]))
  const moved = await bankMovementsWhere(
    tx,
    inArray(ledgerJournals.reference, [
      ...found.map((transfer) => transfer.id),
      ...fills.map((fill) => fill.id),
    ])
  )
  const journalIds = moved.map((one) => one.journalId)
  const used = new Set(
    [
      ...(await tx
        .select({ id: reconMatches.journalId })
        .from(reconMatches)
        .where(inArray(reconMatches.journalId, journalIds))),
      ...(await tx
        .select({ id: reconBreaks.journalId })
        .from(reconBreaks)
        .where(
          and(
            inArray(reconBreaks.journalId, journalIds),
            eq(reconBreaks.type, 'amount_differs')
          )
        )),
    ].map((row) => row.id)
  )
  const taken = await tx
    .select()
    .from(lines)
    .where(and(sharesReference(refs, ours), sql`not ${undecided()}`))

  return {
    transfers: found.map((transfer) => ({
      id: transfer.id,
      kind: transfer.kind,
      state: transfer.state,
      providerReference: transfer.providerReference,
      asking: isAsking(transfer),
      customerId: transfer.customerId,
    })),
    fills,
    orders: placed.map(({ id, state, customerId }) => ({
      id,
      customerId,
      working:
        state === 'created' ||
        (ORDER_STATES_AT_BROKER as readonly string[]).includes(state),
    })),
    movements: moved.map((one) => ({ ...one, used: used.has(one.journalId) })),
    taken,
  }
}

const auditOf = (row: Break) => ({
  state: row.state,
  type: row.type,
  asset: 'USD',
  amount: formatDecimal((row.bankAmount ?? 0n) - (row.ledgerAmount ?? 0n), 2),
})

/** The move, its entry in the transitions log and its audit row. */
export async function recordBreak(
  tx: Tx,
  row: Break,
  move: {
    from: BreakState | null
    action: AuditAction
    reason?: string
    actor?: MoveActor
    requestId?: string
  }
): Promise<void> {
  if (move.from !== null) breakMachine.assertTransition(move.from, row.state)
  const actor = move.actor ?? SYSTEM
  await recordTransition(tx, {
    aggregateType: BREAK_AGGREGATE,
    aggregateId: row.id,
    from: move.from,
    to: row.state,
    reason: move.reason ?? null,
    detail: { type: row.type },
    actor,
    requestId: move.requestId,
  })
  await writeAudit(tx, {
    actor,
    action: move.action,
    entity: { type: 'recon_break', id: row.id },
    severity: row.state === 'cleared' ? 'info' : 'medium',
    trigger: actor.type === 'system' ? 'system' : 'api',
    requestId: move.requestId,
    ...(move.from === null ? {} : { before: { state: move.from } }),
    after: { ...auditOf(row), reason: move.reason ?? null },
  })
}

type NewBreak = Pick<typeof reconBreaks.$inferInsert, 'type' | 'bookedAt'> &
  Partial<typeof reconBreaks.$inferInsert>

async function openBreak(tx: Tx, values: NewBreak, now: Date) {
  const [row] = await tx
    .insert(reconBreaks)
    .values({ ...values, openedAt: now })
    .returning()
  await recordBreak(tx, row, {
    from: null,
    action: 'reconciliation.break.opened',
  })
}

/** Ends the open breaks of sides that have found their match. */
export async function clearBreaks(
  tx: Tx,
  sides: { lineIds: string[]; journalIds: string[] },
  now: Date
): Promise<number> {
  const cleared = await tx
    .update(reconBreaks)
    .set({ state: 'cleared', endedAt: now })
    .where(
      and(
        eq(reconBreaks.state, 'open'),
        or(
          inArray(reconBreaks.lineId, sides.lineIds),
          inArray(reconBreaks.journalId, sides.journalIds)
        )
      )
    )
    .returning()
  for (const row of cleared) {
    await recordBreak(tx, row, {
      from: 'open',
      action: 'reconciliation.break.cleared',
    })
  }
  return cleared.length
}

/**
 * Decides these lines, with every other open line that shares a
 * reference with them, and writes what follows: the matches, the breaks
 * they clear, the breaks that open. Answers how many rows changed. A
 * line that is only late, or whose break says the same as before,
 * changes nothing.
 */
async function settleLines(
  tx: Tx,
  given: readonly StatementLine[],
  now: Date
): Promise<number> {
  if (given.length === 0) return 0
  const siblings = await tx
    .select()
    .from(lines)
    .where(
      and(
        sharesReference(
          present(given.map((line) => line.providerReference)),
          present(given.map((line) => line.ourReference))
        ),
        undecided(),
        notInArray(
          lines.id,
          given.map((line) => line.id)
        )
      )
    )
  const open = [...given, ...siblings]
  const facts = await factsFor(tx, open)
  const decisions = decideLines({ lines: open, now, ...facts })

  const matches = decisions.flatMap(
    (one): (typeof reconMatches.$inferInsert)[] => {
      if (one.type === 'match') {
        return [
          { lineId: one.lineId, journalId: one.journalId, rule: one.rule },
        ]
      }
      if (one.type === 'pair') {
        return [
          { lineId: one.lineId, offsetLineId: one.otherLineId, rule: one.rule },
        ]
      }
      return []
    }
  )
  let changed = matches.length
  if (matches.length > 0) {
    await tx.insert(reconMatches).values(matches)
    changed += await clearBreaks(
      tx,
      {
        lineIds: matches.map((match) => match.lineId),
        journalIds: matches.flatMap((match) => match.journalId ?? []),
      },
      now
    )
  }

  const waiting = decisions.flatMap((one) =>
    one.type === 'break' || one.type === 'late' ? [one] : []
  )
  const journalIds = waiting.flatMap((one) =>
    one.type === 'break' && one.journalId ? [one.journalId] : []
  )
  const known = await tx
    .select()
    .from(reconBreaks)
    .where(
      or(
        inArray(
          reconBreaks.lineId,
          waiting.map((one) => one.lineId)
        ),
        inArray(reconBreaks.journalId, journalIds)
      )
    )
  const lineOf = new Map(open.map((line) => [line.id, line]))
  const movementOf = new Map(facts.movements.map((one) => [one.journalId, one]))

  for (const one of waiting) {
    const line = lineOf.get(one.lineId)!
    const movement =
      one.type === 'break' && one.journalId
        ? movementOf.get(one.journalId)!
        : null
    const own = known.find((row) => row.lineId === line.id)
    // The journal can be in a break of its own already, from when the
    // bank had no line for it
    const ofJournal =
      movement && known.find((row) => row.journalId === movement.journalId)
    // That break takes the line in when it is open and the line is in
    // none. Else the line has its own break, and the journal keeps its
    const row = own ?? (ofJournal?.state === 'open' ? ofJournal : undefined)
    const both = movement && (!ofJournal || ofJournal === row)
    const values = {
      // What was not known before is late now, and its break stays
      type: (one.type === 'break'
        ? one.breakType
        : 'not_in_ledger') satisfies BreakType,
      lineId: line.id,
      bankAmount: signedAmount(line),
      journalId: both ? movement.journalId : null,
      ledgerAmount: both ? signedAmount(movement) : null,
      bookedAt: line.bookedAt,
      ...(one.owner satisfies LineOwner),
    }
    if (!row) {
      if (one.type === 'late') continue
      await openBreak(tx, values, now)
      changed += 1
      continue
    }
    // What it is may have become clearer. What a person ended stays as
    // they left it
    if (row.state !== 'open' || row.type === values.type) continue
    const [learned] = await tx
      .update(reconBreaks)
      .set(values)
      .where(eq(reconBreaks.id, row.id))
      .returning()
    await recordBreak(tx, learned, {
      from: 'open',
      action: 'reconciliation.break.identified',
    })
    changed += 1
  }
  return changed
}

/** The last line a page ended on. */
export type LineCursor = Pick<StatementLine, 'bookedAt' | 'id'>

/**
 * Decides one page of the lines that have no match yet, those with an
 * open break included: its other side may have come. The pages go by
 * date and id, since a line can stay open.
 */
export async function matchLines(
  tx: Tx,
  after: LineCursor | null,
  now: Date
): Promise<{ changed: number; next: LineCursor | null }> {
  const page = await tx
    .select()
    .from(lines)
    .where(
      and(
        undecided(),
        after
          ? sql`(${lines.bookedAt}, ${lines.id}) > (${after.bookedAt.toISOString()}::timestamptz, ${after.id}::uuid)`
          : undefined
      )
    )
    .orderBy(asc(lines.bookedAt), asc(lines.id))
    .limit(RECON_BATCH)
  return {
    changed: await settleLines(tx, page, now),
    next: page.length === RECON_BATCH ? page.at(-1)! : null,
  }
}

/**
 * The journals the bank should have by now and has not. One from before
 * the first statement is in its opening balance, and is never missing.
 */
function overdueMovements(db: Executor, coveredTo: Date) {
  const m = bankMovements(db)
  return db
    .select()
    .from(m)
    .where(
      and(
        lt(m.at, overdueBefore(coveredTo)),
        sql`${m.at} >= ${statementsBeganAt()}`,
        sql`not exists (select 1 from ${reconMatches} where ${reconMatches.journalId} = ${m.journalId})`,
        sql`not exists (select 1 from ${reconBreaks} where ${reconBreaks.journalId} = ${m.journalId})`
      )
    )
    .orderBy(asc(m.at), asc(m.journalId))
    .limit(RECON_BATCH)
}

/**
 * Opens a break for one page of the journals that statements should
 * have and do not. A line that came in since the lines were looked at
 * is decided first, so a journal it matches is never called missing.
 */
export async function openMissing(
  tx: Tx,
  coveredTo: Date,
  now: Date
): Promise<{ changed: number; more: boolean }> {
  const page = await overdueMovements(tx, coveredTo)
  if (page.length === 0) return { changed: 0, more: false }

  const about = present(page.flatMap((one) => [one.transferId, one.orderId]))
  const refs = present([
    ...(
      await tx
        .select({ reference: transfers.providerReference })
        .from(transfers)
        .where(inArray(transfers.id, about))
    ).map((row) => row.reference),
    ...(
      await tx
        .select({ reference: orderFills.providerFillId })
        .from(orderFills)
        .where(inArray(orderFills.orderId, about))
    ).map((row) => row.reference),
  ])
  let changed = await settleLines(
    tx,
    await tx
      .select()
      .from(lines)
      .where(and(sharesReference(refs, about), undecided())),
    now
  )

  const looked = new Set(page.map((one) => one.journalId))
  for (const one of await overdueMovements(tx, coveredTo)) {
    // The rest of the next page, whose lines were not looked for yet
    if (!looked.has(one.journalId)) continue
    await openBreak(
      tx,
      {
        type: 'not_at_bank',
        journalId: one.journalId,
        ledgerAmount: one.signed,
        bookedAt: one.at,
        customerId: one.customerId,
        transferId: one.transferId,
        orderId: one.orderId,
      },
      now
    )
    changed += 1
  }
  return { changed, more: page.length === RECON_BATCH }
}
