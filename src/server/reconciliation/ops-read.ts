import 'server-only'

import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  lt,
  min,
  ne,
  or,
  sql,
  type AnyColumn,
  type SQL,
} from 'drizzle-orm'
import type { z } from 'zod'

import type { Permission } from '~domain/authz/permissions'
import { formatDecimal } from '~domain/money/decimal'
import {
  BREAK_AGGREGATE,
  BREAK_TYPE_LABELS,
  BREAK_TYPE_MEANINGS,
  breakActionGate,
  dayStatusOf,
  graceEndsAt,
  isStatementRefusal,
  nextStepOf,
  proofOf,
  reasonsFor,
  RESOLVED_LABELS,
  signedAmount,
  standingOf,
  STATEMENT_REFUSAL_MESSAGES,
  type BreakState,
  type BreakType,
  type BreakFacts,
  type UnmatchedItem,
} from '~domain/reconciliation'
import type { TimelineDescription } from '~domain/shared/timeline'
import { isOrderFinal } from '~domain/orders/order'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import { isClosedState } from '~domain/transfers/states'
import { TRANSFER_AGGREGATE } from '~domain/transfers/transfer'
import { API_ERROR_CODES } from '~lib/api/problem'
import type { AuthAdapter } from '~server/auth/adapter'
import type { Executor, Tx } from '~server/db/client'
import {
  customers,
  externalStatementLines,
  externalStatements,
  ledgerJournals,
  orderFills,
  orders,
  reconBreaks,
  reconMatches,
  reconSources,
  transfers,
} from '~server/db/schema'
import { journeyCheckOf, type JourneyCaller } from '~server/demo/journeys'
import type {
  bankLineSchema,
  reconBreakSchema,
  reconBreakSummarySchema,
  reconImportSchema,
  reconStatementSchema,
  reconStatementSummarySchema,
  reconWaitingItemSchema,
} from '~server/http/contracts/ops-reconciliation'
import { decodeCursor, encodeCursor } from '~server/http/cursor'
import { ApiProblem } from '~server/http/problem'
import { auditTrail } from '~server/ops/audit-trail'
import { bankLineNotAboutViewer, notOwnedBy } from '~server/ops/own-records'
import { usersById } from '~server/ops/people'
import { timelineOf } from '~server/transitions/record'
import { toTimeline } from '~server/transitions/timeline'

import {
  isAsking,
  lineUnmatched,
  type Break,
  type StatementLine,
} from './match'
import { bankMovements, bankMovementsWhere } from './movements'
import { BANK, importStatus, ofTheBank, statementsBeganAt } from './source'

/**
 * What the ops console reads of reconciliation. Everything is worked
 * out when it is read, so a day's proof always shows what is known now.
 *
 * What is about the person's own customer account is left out of every
 * list and count, and answers 404 by its id. The sums of a day are
 * whole for everyone: a proof with a hole in it proves nothing
 * (docs/security.md says what that can give away).
 */

export type StatementSummaryBody = z.input<typeof reconStatementSummarySchema>
export type StatementBody = z.input<typeof reconStatementSchema>
export type BreakSummaryBody = z.input<typeof reconBreakSummarySchema>
export type BreakBody = z.input<typeof reconBreakSchema>
type BankLineBody = z.input<typeof bankLineSchema>
type WaitingItemBody = z.input<typeof reconWaitingItemSchema>

type Statement = typeof externalStatements.$inferSelect

export const STATEMENT_PAGE_SIZE = 14
export const BREAK_PAGE_SIZE = 25
/** The most lines a day shows, the ones with a break first. */
export const DAY_LINES = 200

const lines = externalStatementLines
const usd = (cents: bigint) => formatDecimal(cents, 2)

const lineBody = (line: StatementLine): BankLineBody => ({
  id: line.id,
  statementId: line.statementId,
  kind: line.kind,
  amount: usd(signedAmount(line)),
  bookedAt: line.bookedAt.toISOString(),
  valueDate: line.valueDate,
  providerReference: line.providerReference,
  ourReference: line.ourReference,
  description: line.description,
})

/** An unmatched side, with what the console shows of it. */
interface OpenItem extends UnmatchedItem {
  kind: string
  breakId: string | null
  transferId: string | null
  orderId: string | null
  /** About the person asking: in the sums, and nowhere else. */
  own: boolean
}

const customerIdOf = async (db: Executor, viewerId: string) => {
  const [row] = await db
    .select({ id: customers.id })
    .from(customers)
    .where(eq(customers.userId, viewerId))
  return row?.id ?? null
}

/** Whether a time is before what the last whole check had in front of it. */
const seenBefore = (at: AnyColumn | SQL.Aliased, limit: AnyColumn) =>
  sql<boolean>`coalesce(${at} < (
    select ${limit} from ${reconSources} where ${reconSources.source} = ${BANK}), false)`

/** A journal no line has, for a query on the movements. */
const movementUnmatched = (m: ReturnType<typeof bankMovements>) =>
  sql`not exists (select 1 from ${reconMatches} where ${reconMatches.journalId} = ${m.journalId})`

/**
 * What the bank had when the first statement began, minus what the
 * ledger had then. A movement from before that whose line came on a
 * statement was still on its way, so it is not counted, and neither is
 * one in a break, which the proof has already.
 */
async function gapAtOpening(db: Executor): Promise<bigint> {
  const [first] = await db
    .select()
    .from(externalStatements)
    .where(ofTheBank)
    .orderBy(asc(externalStatements.periodStart))
    .limit(1)
  const m = bankMovements(db)
  const [had] = await db
    .select({
      ledger: sql<bigint>`coalesce(sum(${m.signed}), 0)`.mapWith(
        externalStatements.openingBalance
      ),
    })
    .from(m)
    .where(
      and(
        lt(m.at, first.periodStart),
        movementUnmatched(m),
        sql`not exists (select 1 from ${reconBreaks} where ${reconBreaks.journalId} = ${m.journalId})`
      )
    )
  return first.openingBalance - had.ledger
}

/**
 * Every line and journal without a match, with the break it is in. A
 * journal from before the first statement is in its opening balance
 * (gapAtOpening), and is here only when a break has it.
 */
async function openItems(db: Executor, viewerId: string): Promise<OpenItem[]> {
  const viewerCustomer = await customerIdOf(db, viewerId)
  const ofBank = await db
    .select({
      line: lines,
      breakId: reconBreaks.id,
      breakState: reconBreaks.state,
      transferId: reconBreaks.transferId,
      orderId: reconBreaks.orderId,
      notOwn: sql<boolean>`${bankLineNotAboutViewer(viewerId)}`,
      seen: seenBefore(lines.bookedAt, reconSources.checkedTo),
    })
    .from(lines)
    .leftJoin(reconBreaks, eq(reconBreaks.lineId, lines.id))
    .where(lineUnmatched())
  const m = bankMovements(db)
  const ofLedger = await db
    .select({
      at: m.at,
      kind: m.kind,
      signed: m.signed,
      customerId: m.customerId,
      transferId: m.transferId,
      orderId: m.orderId,
      breakId: reconBreaks.id,
      breakState: reconBreaks.state,
      seen: seenBefore(m.postedAt, reconSources.checkedJournalsBefore),
    })
    .from(m)
    .leftJoin(reconBreaks, sql`${reconBreaks.journalId} = ${m.journalId}`)
    .where(
      and(
        movementUnmatched(m),
        sql`(${reconBreaks.id} is not null or ${m.at} >= ${statementsBeganAt()})`
      )
    )
  return [
    ...ofBank.map(({ line, notOwn, ...row }) => ({
      ...row,
      side: 'bank' as const,
      at: line.bookedAt,
      kind: line.kind,
      difference: signedAmount(line),
      own: !notOwn,
    })),
    ...ofLedger.map(({ signed, customerId, ...row }) => ({
      ...row,
      side: 'ledger' as const,
      difference: -signed,
      own: viewerCustomer !== null && customerId === viewerCustomer,
    })),
  ]
}

/**
 * For each statement: what the ledger dates before its cut-off, and
 * what the matched sides before it come to, which is what pairs that
 * lie across the cut-off leave.
 *
 * Each movement and each line is read once and counted at the first of
 * the cut-offs after it. The sums are then added up from one cut-off to
 * the next, so a page of days costs what one day costs.
 */
async function sumsAt(db: Executor, statements: readonly Statement[]) {
  const byEnd = [...statements].sort(
    (a, b) => a.periodEnd.getTime() - b.periodEnd.getTime()
  )
  const cutoffs = sql`array[${sql.join(
    byEnd.map((one) => sql`${one.periodEnd.toISOString()}::timestamptz`),
    sql`, `
  )}]`
  const lastCutoff = byEnd.at(-1)!.periodEnd
  /** How many of the cut-offs are at or before a time. */
  const passed = (at: SQL | AnyColumn) =>
    sql<number>`width_bucket(${at}, ${cutoffs})`.mapWith(Number)
  const amount = externalStatements.closingBalance

  const m = bankMovements(db)
  const moved = await db
    .select({
      bucket: passed(sql`${m.at}`).as('bucket'),
      all: sql<bigint>`sum(${m.signed})`.mapWith(amount),
      matched:
        sql<bigint>`coalesce(sum(${m.signed}) filter (where ${reconMatches.lineId} is not null), 0)`.mapWith(
          amount
        ),
    })
    .from(m)
    .leftJoin(reconMatches, sql`${reconMatches.journalId} = ${m.journalId}`)
    .where(lt(m.at, lastCutoff))
    .groupBy(sql`1`)
  const booked = await db
    .select({
      bucket: passed(lines.bookedAt).as('bucket'),
      matched:
        sql<bigint>`sum(case ${lines.direction} when 'in' then ${lines.amount} else -${lines.amount} end)`.mapWith(
          amount
        ),
    })
    .from(lines)
    .innerJoin(reconMatches, eq(reconMatches.lineId, lines.id))
    .where(lt(lines.bookedAt, lastCutoff))
    .groupBy(sql`1`)

  const movedIn = new Map(moved.map((row) => [row.bucket, row]))
  const bookedIn = new Map(booked.map((row) => [row.bucket, row.matched]))
  let [ledger, crossing] = [0n, 0n]
  return new Map(
    byEnd.map((statement, bucket) => {
      const { all, matched } = movedIn.get(bucket) ?? { all: 0n, matched: 0n }
      ledger += all
      crossing += (bookedIn.get(bucket) ?? 0n) - matched
      return [statement.id, { ledger, crossing }]
    })
  )
}

interface DayFacts {
  statement: Statement
  summary: StatementSummaryBody
  /** The unmatched sides booked on the day that this person may see. */
  items: OpenItem[]
}

/** The proof of each of these days, as things stand now. */
export async function dayFacts(
  db: Executor,
  statements: readonly Statement[],
  input: { viewerId: string; now: Date }
): Promise<DayFacts[]> {
  if (statements.length === 0) return []
  const items = await openItems(db, input.viewerId)
  const sums = await sumsAt(db, statements)
  const atOpening = await gapAtOpening(db)
  const { lastCheck: check } = await importStatus(db, input.now)

  return statements.map((statement) => {
    const { ledger, crossing } = sums.get(statement.id)!
    const proof = proofOf({
      cutoff: statement.periodEnd,
      bank: statement.closingBalance,
      ledger,
      crossing,
      atOpening,
      unmatched: items,
      check,
    })
    const before = items.filter((item) => item.at < statement.periodEnd)
    const isOfTheDay = (item: OpenItem) => item.at >= statement.periodStart
    const visible = before.filter((item) => isOfTheDay(item) && !item.own)
    // Two sides that differ are one break
    const open = new Set(
      visible.flatMap((item) =>
        item.breakState === 'open' && item.breakId ? [item.breakId] : []
      )
    )
    return {
      statement,
      items: visible,
      summary: {
        id: statement.id,
        sequence: statement.sequence,
        periodStart: statement.periodStart.toISOString(),
        periodEnd: statement.periodEnd.toISOString(),
        status: dayStatusOf(
          proof,
          before.map((item) => ({
            standing: standingOf(item, check),
            ofTheDay: isOfTheDay(item),
          }))
        ),
        openBreaks: open.size,
        proof: {
          bank: usd(proof.bank),
          ledger: usd(proof.ledger),
          difference: usd(proof.difference),
          inFlight: usd(proof.inFlight),
          openBreaks: usd(proof.openBreaks),
          accepted: usd(proof.accepted),
          unexplained: usd(proof.unexplained),
          atOpening: usd(proof.atOpening),
        },
      },
    }
  })
}

const STATEMENT_LIST = 'recon-statements'

export const decodeStatementCursor = (text: string) =>
  decodeCursor(text, STATEMENT_LIST)

/** One page of the days, the newest first, and where the import stands. */
export async function listStatements(
  db: Executor,
  input: {
    cursor: { at: Date; id: string } | null
    limit: number
    viewerId: string
    now: Date
  }
) {
  const { cursor, limit } = input
  const rows = await db
    .select()
    .from(externalStatements)
    .where(
      and(
        ofTheBank,
        cursor ? lt(externalStatements.periodEnd, cursor.at) : undefined
      )
    )
    .orderBy(desc(externalStatements.periodEnd))
    .limit(limit + 1)
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return {
    import: await importBody(db, input),
    statements: (await dayFacts(db, page, input)).map((day) => day.summary),
    nextCursor:
      rows.length > limit && last
        ? encodeCursor({ at: last.periodEnd, id: last.id }, STATEMENT_LIST)
        : null,
  }
}

/** Where the import stands, and what no statement covers yet. */
async function importBody(
  db: Executor,
  { viewerId, now }: { viewerId: string; now: Date }
): Promise<z.input<typeof reconImportSchema>> {
  const status = await importStatus(db, now)
  const m = bankMovements(db)
  const [ahead] = await db
    .select({ movements: count() })
    .from(m)
    .where(
      and(
        status.coveredTo ? gte(m.at, status.coveredTo) : undefined,
        sql`coalesce(${m.customerId} <> ${await customerIdOf(db, viewerId)}, true)`
      )
    )
  return {
    problem: status.problem,
    message:
      status.problem === 'refused' && isStatementRefusal(status.lastError)
        ? STATEMENT_REFUSAL_MESSAGES[status.lastError]
        : null,
    coveredTo: status.coveredTo?.toISOString() ?? null,
    nextRunAt: status.nextRunAt?.toISOString() ?? null,
    notCovered: ahead.movements,
  }
}

const notFound = (what: string) =>
  new ApiProblem({
    status: 404,
    code: API_ERROR_CODES.not_found,
    detail: `There is no ${what} with this id.`,
  })

/** One day: its proof, its breaks, what waits, and its lines. */
export async function statementView(
  db: Executor,
  input: { statementId: string; viewerId: string; now: Date }
): Promise<StatementBody> {
  const { viewerId } = input
  const [statement] = await db
    .select()
    .from(externalStatements)
    .where(eq(externalStatements.id, input.statementId))
  if (!statement) throw notFound('statement')
  const [day] = await dayFacts(db, [statement], input)

  const breaks = await db
    .select()
    .from(reconBreaks)
    .where(
      and(
        or(
          and(
            gte(reconBreaks.bookedAt, statement.periodStart),
            lt(reconBreaks.bookedAt, statement.periodEnd)
          ),
          // The two sides of one can be on two days, and it is on both
          inArray(
            reconBreaks.id,
            day.items.flatMap((item) => item.breakId ?? [])
          )
        ),
        breakVisible(viewerId)
      )
    )
    .orderBy(asc(reconBreaks.bookedAt), asc(reconBreaks.id))
  const booked = await db
    .select({
      line: lines,
      rule: reconMatches.rule,
      journalId: reconMatches.journalId,
      breakId: reconBreaks.id,
    })
    .from(lines)
    .leftJoin(reconMatches, eq(reconMatches.lineId, lines.id))
    .leftJoin(reconBreaks, eq(reconBreaks.lineId, lines.id))
    .where(
      and(eq(lines.statementId, statement.id), bankLineNotAboutViewer(viewerId))
    )
    .orderBy(
      sql`${reconMatches.lineId} is not null`,
      asc(lines.bookedAt),
      asc(lines.id)
    )
    .limit(DAY_LINES + 1)

  return {
    ...day.summary,
    openingBalance: usd(statement.openingBalance),
    importedAt: statement.importedAt.toISOString(),
    breaks: breaks.map(breakSummaryOf),
    waiting: day.items
      .filter((item) => item.breakId === null)
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .map((item): WaitingItemBody => ({
        side: item.side,
        kind: item.kind,
        amount: usd(item.side === 'bank' ? item.difference : -item.difference),
        at: item.at.toISOString(),
        breakFrom: graceEndsAt(item.at).toISOString(),
        transferId: item.transferId,
        orderId: item.orderId,
      })),
    lines: booked
      .slice(0, DAY_LINES)
      .map(({ line, rule, journalId, breakId }) => ({
        ...lineBody(line),
        matchedBy: rule,
        journalId,
        breakId,
      })),
    moreLines: booked.length > DAY_LINES,
  }
}

/** The breaks this person may see, for a query on recon_breaks. */
export function breakVisible(viewerId: string): SQL {
  return and(
    notOwnedBy(viewerId, reconBreaks.customerId),
    // A line can turn out to be about them before its break is told
    sql`(${reconBreaks.lineId} is null or exists (
      select 1 from ${lines}
       where ${lines.id} = ${reconBreaks.lineId} and ${bankLineNotAboutViewer(viewerId)}))`
  )!
}

const differenceOf = (row: Break) =>
  (row.bankAmount ?? 0n) - (row.ledgerAmount ?? 0n)

/** The same in a query. */
export const breakDifference = sql`(coalesce(${reconBreaks.bankAmount}, 0) - coalesce(${reconBreaks.ledgerAmount}, 0))`

/**
 * The journal a line stands for that its break does not hold: matched
 * with another line, or in a break of its own. A transfer and a fill
 * have one journal in each direction.
 */
async function journalOfLine(db: Executor, row: Break) {
  if (row.lineId === null || row.journalId !== null) return null
  const [line] = await db.select().from(lines).where(eq(lines.id, row.lineId))
  const fills = row.orderId
    ? await db
        .select({ id: orderFills.id })
        .from(orderFills)
        .where(
          and(
            eq(orderFills.orderId, row.orderId),
            eq(orderFills.providerFillId, line.providerReference ?? '')
          )
        )
    : []
  const about = [row.transferId, ...fills.map((fill) => fill.id)].flatMap(
    (id) => id ?? []
  )
  const moved = await bankMovementsWhere(
    db,
    inArray(ledgerJournals.reference, about)
  )
  return moved.find((one) => one.direction === line.direction) ?? null
}

/** What decides how this break can end, with the records it is about. */
export async function breakFacts(db: Executor, row: Break) {
  const [transfer] = row.transferId
    ? await db.select().from(transfers).where(eq(transfers.id, row.transferId))
    : []
  const [order] = row.orderId
    ? await db.select().from(orders).where(eq(orders.id, row.orderId))
    : []
  const journal = await journalOfLine(db, row)
  // The last thing that happens to a transfer that a person kept
  const lastMove =
    transfer?.state === 'settled'
      ? (await timelineOf(db, TRANSFER_AGGREGATE, transfer.id)).at(-1)
      : undefined
  const facts: BreakFacts = {
    type: row.type,
    bankShort:
      row.lineId !== null && row.journalId !== null && differenceOf(row) < 0n,
    recordEnded: transfer
      ? isClosedState(transfer.state)
      : order !== undefined && isOrderFinal(order.state),
    cannotAsk:
      transfer?.state === 'settled' && transfer.providerReference === null,
    kept: lastMove?.reason === TRANSFER_REASONS.resumed,
    booked: journal !== null,
  }
  return { transfer, order, journal, facts }
}

export function breakSummaryOf(row: Break): BreakSummaryBody {
  return {
    id: row.id,
    type: row.type,
    typeLabel: BREAK_TYPE_LABELS[row.type],
    state: row.state,
    bankAmount: row.bankAmount === null ? null : usd(row.bankAmount),
    ledgerAmount: row.ledgerAmount === null ? null : usd(row.ledgerAmount),
    difference: usd(differenceOf(row)),
    bookedAt: row.bookedAt.toISOString(),
    openedAt: row.openedAt.toISOString(),
    endedAt: row.endedAt?.toISOString() ?? null,
    reason: row.reason,
    reasonLabel: row.reason && RESOLVED_LABELS[row.reason],
    version: row.version,
  }
}

const breakList = (state: BreakState) => `recon-breaks:${state}`

export const decodeBreakCursor = (text: string, state: BreakState) =>
  decodeCursor(text, breakList(state))

/**
 * One page of breaks in one state: the open ones by how long they have
 * waited, the ended ones by when they opened, the newest first.
 */
export async function listBreaks(
  db: Executor,
  input: {
    state: BreakState
    type?: BreakType
    cursor: { at: Date; id: string } | null
    limit: number
    viewerId: string
  }
) {
  const { state, cursor, limit } = input
  const { openedAt, id } = reconBreaks
  const waiting = state === 'open'
  const after =
    cursor && sql`(${cursor.at.toISOString()}::timestamptz, ${cursor.id}::uuid)`
  const rows = await db
    .select()
    .from(reconBreaks)
    .where(
      and(
        eq(reconBreaks.state, state),
        input.type ? eq(reconBreaks.type, input.type) : undefined,
        breakVisible(input.viewerId),
        after
          ? waiting
            ? sql`(${openedAt}, ${id}) > ${after}`
            : sql`(${openedAt}, ${id}) < ${after}`
          : undefined
      )
    )
    .orderBy(
      ...(waiting ? [asc(openedAt), asc(id)] : [desc(openedAt), desc(id)])
    )
    .limit(limit + 1)
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return {
    breaks: page.map(breakSummaryOf),
    nextCursor:
      rows.length > limit && last
        ? encodeCursor({ at: last.openedAt, id: last.id }, breakList(state))
        : null,
  }
}

/** The open breaks this person may see, for the home of the console. */
export async function countOpenBreaks(db: Executor, viewerId: string) {
  const [row] = await db
    .select({ open: count(), oldestAt: min(reconBreaks.openedAt) })
    .from(reconBreaks)
    .where(and(eq(reconBreaks.state, 'open'), breakVisible(viewerId)))
  return row
}

/** What the open breaks this person may see come to, for their list. */
export async function openBreaksTotal(db: Executor, viewerId: string) {
  const sumOf = (cents: SQL) =>
    sql<bigint>`coalesce(sum(${cents}), 0)`.mapWith(reconBreaks.bankAmount)
  const [row] = await db
    .select({
      breaks: count(),
      amount: sumOf(sql`abs(${breakDifference})`),
      net: sumOf(breakDifference),
    })
    .from(reconBreaks)
    .where(and(eq(reconBreaks.state, 'open'), breakVisible(viewerId)))
  return { breaks: row.breaks, amount: usd(row.amount), net: usd(row.net) }
}

export interface BreakViewer {
  id: string
  permissions: readonly Permission[]
  /** In demo mode, the journey of the caller's browser. */
  journey?: JourneyCaller | null
}

/** A break this person may see, or 404. */
export async function breakOr404(
  db: Executor,
  breakId: string,
  viewerId: string
): Promise<Break> {
  const [row] = await db
    .select()
    .from(reconBreaks)
    .where(and(eq(reconBreaks.id, breakId), breakVisible(viewerId)))
  if (!row) throw notFound('break')
  return row
}

/** In demo mode, the tour a break belongs to: that of its transfer or order. */
export const breakJourney = (
  db: Executor,
  row: Pick<Break, 'transferId' | 'orderId'>,
  viewer: BreakViewer
) =>
  journeyCheckOf(
    db,
    viewer.journey,
    row.orderId
      ? { type: 'order', id: row.orderId }
      : { type: 'transfer', id: row.transferId ?? '' }
  )

const OFFSET_TYPES: BreakType[] = ['unknown_at_bank', 'duplicate_at_bank']

/**
 * The lines a person may pair this break's line with: the same amount
 * the other way, unmatched, and itself a line nobody can place. One
 * that is about a record of ours is not offered: it has a booking to
 * wait for.
 */
export async function offsetLines(
  db: Executor,
  row: Break,
  viewerId: string
): Promise<{ line: StatementLine; break: Break }[]> {
  if (row.state !== 'open' || row.lineId === null) return []
  if (!OFFSET_TYPES.includes(row.type)) return []
  return db
    .select({ line: lines, break: reconBreaks })
    .from(lines)
    .innerJoin(reconBreaks, eq(reconBreaks.lineId, lines.id))
    .where(
      and(
        ne(lines.id, row.lineId),
        lineUnmatched(),
        eq(reconBreaks.state, 'open'),
        inArray(reconBreaks.type, OFFSET_TYPES),
        eq(reconBreaks.bankAmount, -row.bankAmount!),
        breakVisible(viewerId)
      )
    )
    .orderBy(asc(lines.bookedAt), asc(lines.id))
    .limit(20)
}

/** Everything the page of a break shows. Give it a snapshot. */
export async function breakView(
  tx: Tx,
  input: { row: Break; auth: AuthAdapter; viewer: BreakViewer }
): Promise<BreakBody> {
  const { row, auth, viewer } = input
  const lineById = async (id: string | null) => {
    if (!id) return null
    const [found] = await tx
      .select({ line: lines, day: externalStatements.periodStart })
      .from(lines)
      .innerJoin(
        externalStatements,
        eq(externalStatements.id, lines.statementId)
      )
      .where(and(eq(lines.id, id), bankLineNotAboutViewer(viewer.id)))
    return found ?? null
  }
  const line = await lineById(row.lineId)
  const [match] = row.lineId
    ? await tx
        .select()
        .from(reconMatches)
        .where(eq(reconMatches.lineId, row.lineId))
    : await tx
        .select()
        .from(reconMatches)
        .where(eq(reconMatches.journalId, row.journalId!))
  const other = await lineById(
    row.lineId ? (match?.offsetLineId ?? null) : (match?.lineId ?? null)
  )
  const { transfer, order, journal, facts } = await breakFacts(tx, row)
  const journalId = row.journalId ?? match?.journalId ?? null
  const movement = journalId
    ? (await bankMovementsWhere(tx, eq(ledgerJournals.id, journalId)))[0]
    : journal
  const [customer] = row.customerId
    ? await tx
        .select({ userId: customers.userId })
        .from(customers)
        .where(eq(customers.id, row.customerId))
    : []
  const offsets = await offsetLines(tx, row, viewer.id)
  const hasOffset = offsets.length > 0

  const moves = await timelineOf(tx, BREAK_AGGREGATE, row.id)
  const names = await usersById(tx, auth, [
    ...moves.map((move) => (move.actorType === 'system' ? null : move.actorId)),
  ])

  return {
    ...breakSummaryOf(row),
    meaning: BREAK_TYPE_MEANINGS[row.type],
    nextStep:
      row.state === 'open'
        ? nextStepOf({
            ...facts,
            ledgerElsewhere:
              row.type === 'amount_differs' && row.journalId === null,
            lineKind: line?.line.kind ?? null,
            transferState: transfer?.state ?? null,
            asking: transfer !== undefined && isAsking(transfer),
            hasOffset,
          })
        : null,
    line: line && {
      ...lineBody(line.line),
      statementDay: line.day.toISOString(),
    },
    // For a pair, the line that cancels it. For a journal the bank was
    // late with, the line that came
    otherLine: other && {
      ...lineBody(other.line),
      statementDay: other.day.toISOString(),
    },
    journal: movement
      ? {
          id: movement.journalId,
          kind: movement.kind,
          amount: usd(movement.signed),
          at: movement.at.toISOString(),
        }
      : null,
    transfer: transfer
      ? {
          id: transfer.id,
          kind: transfer.kind,
          state: transfer.state,
          amount: usd(transfer.amount),
        }
      : null,
    order: order
      ? { id: order.id, symbol: order.symbol, side: order.side }
      : null,
    // A person accepted it, and then its other side came after all
    matchedSince:
      row.state === 'resolved' &&
      row.reason !== 'OFFSET_AT_BANK' &&
      match !== undefined,
    offsets: offsets.map((offset) => lineBody(offset.line)),
    reasons: [...reasonsFor(facts)],
    actions: breakActionGate({
      break: { state: row.state, ...facts },
      hasOffset,
      permissions: viewer.permissions,
      actorId: viewer.id,
      customerUserId: customer?.userId ?? null,
      journey: await breakJourney(tx, row, viewer),
    }),
    timeline: toTimeline(moves, (move): TimelineDescription => {
      const person = move.actorId
        ? (names.get(move.actorId)?.name ?? move.actorId)
        : null
      if (move.toState === 'cleared') {
        return {
          state: 'cleared',
          title: 'Cleared',
          description: match?.offsetLineId
            ? 'Another line of the bank cancels it out.'
            : 'The other side came, and the two match exactly.',
          tone: 'done',
        }
      }
      if (move.toState === 'resolved') {
        return {
          state: 'resolved',
          title: row.reason ? RESOLVED_LABELS[row.reason] : 'Ended by a person',
          ...(person ? { description: `By ${person}.` } : {}),
          tone: 'done',
        }
      }
      const { type } = move.detail as { type?: BreakType }
      const label = type ? BREAK_TYPE_LABELS[type] : 'Opened'
      return {
        state: 'open',
        title:
          move.fromState === null ? `Opened: ${label}` : `Now known: ${label}`,
        tone:
          row.state === 'open' && move.id === moves.at(-1)?.id
            ? 'attention'
            : 'done',
      }
    }),
    auditTrail: await auditTrail(tx, {
      targetType: 'recon_break',
      targetId: row.id,
      permissions: viewer.permissions,
      auth,
    }),
  }
}
