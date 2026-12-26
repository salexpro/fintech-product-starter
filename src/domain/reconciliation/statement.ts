import { canonicalJson } from '../idempotency/hash'
import { sha256Hex } from '../shared/sha256'

/**
 * A statement as the bank publishes it, and the checks it has to pass
 * before a line of it is believed. See docs/reconciliation.md.
 */

/** Which side moved: dollars into the platform's bank account, or out. */
export const BANK_DIRECTIONS = ['in', 'out'] as const
export type BankDirection = (typeof BANK_DIRECTIONS)[number]

/** What the bank says a line is. */
export const BANK_LINE_KINDS = [
  /** A customer's deposit arrived. */
  'deposit',
  /** A customer's withdrawal left. */
  'payout',
  /** A deposit or a payout went back the way it came. */
  'return',
  /** Cash for share orders, to or from the broker. */
  'broker_settlement',
  /** Anything else, such as a fee or an unexpected credit. */
  'other',
] as const
export type BankLineKind = (typeof BANK_LINE_KINDS)[number]

/** Whose records the ledger is compared with. The bank only, so far. */
export const RECON_SOURCES = ['bank'] as const
export type ReconSource = (typeof RECON_SOURCES)[number]

export interface BankStatementLine {
  /** The bank's id for the line. Unique for the account, for good. */
  id: string
  direction: BankDirection
  /** Cents, above zero. */
  amount: bigint
  kind: BankLineKind
  /** When the bank booked it. This decides which day it belongs to. */
  bookedAt: Date
  /** The day the bank counts it from, as YYYY-MM-DD. Only shown. */
  valueDate: string | null
  /** The reference the bank or the broker issued. */
  providerReference: string | null
  /** A reference of ours the bank gave back, such as a transfer id. */
  ourReference: string | null
  /** The bank's words. Shortened and masked before it is stored. */
  description: string | null
}

export interface BankStatement {
  /** The bank's id for the statement. */
  id: string
  /** One more for each statement, so a missing one shows. */
  sequence: number
  asset: 'USD'
  /** The period covers its start and not its end. */
  periodStart: Date
  periodEnd: Date
  /** Cents. An overdrawn account is below zero. */
  opening: bigint
  closing: bigint
  lines: readonly BankStatementLine[]
}

/** Dollars in count up, dollars out count down. */
export const signedAmount = (side: {
  direction: BankDirection
  amount: bigint
}): bigint => (side.direction === 'in' ? side.amount : -side.amount)

/** The last statement that was imported, as far as the next one needs it. */
export interface LastStatement {
  sequence: number
  periodEnd: Date
  closing: bigint
}

/** Why a statement was refused, as a stable code. */
export const STATEMENT_REFUSALS = [
  'STATEMENT_WRONG_ASSET',
  'STATEMENT_PERIOD_INVALID',
  'STATEMENT_SEQUENCE_GAP',
  'STATEMENT_OPENING_MISMATCH',
  'STATEMENT_LINES_INVALID',
  'STATEMENT_LINES_DO_NOT_ADD_UP',
  /** The id was imported before, with other content. */
  'STATEMENT_CONTENT_CHANGED',
] as const
export type StatementRefusal = (typeof STATEMENT_REFUSALS)[number]

export const isStatementRefusal = (
  code: string | null
): code is StatementRefusal =>
  code !== null && (STATEMENT_REFUSALS as readonly string[]).includes(code)

/** The sentence staff read for each refusal. */
export const STATEMENT_REFUSAL_MESSAGES: Record<StatementRefusal, string> = {
  STATEMENT_WRONG_ASSET: 'The statement is not in dollars.',
  STATEMENT_PERIOD_INVALID:
    'The period of the statement is empty, or it overlaps the one before.',
  STATEMENT_SEQUENCE_GAP:
    'A statement is missing between the last one and this.',
  STATEMENT_OPENING_MISMATCH:
    'The statement does not open with the balance the last one closed with.',
  STATEMENT_LINES_INVALID:
    'A line of the statement has no amount, is dated outside its period, or repeats the id of another line.',
  STATEMENT_LINES_DO_NOT_ADD_UP:
    'The lines of the statement do not add up to its closing balance.',
  STATEMENT_CONTENT_CHANGED:
    'The bank sent a statement again with other content under the same id.',
}

/**
 * Whether the statement can follow the last one, or why not. The first
 * statement of all may start at any number and any balance.
 */
export function checkStatement(
  statement: BankStatement,
  last: LastStatement | null
): StatementRefusal | null {
  // The type says USD. An adapter could still hand over something else
  if ((statement.asset as string) !== 'USD') return 'STATEMENT_WRONG_ASSET'
  if (
    !(statement.periodStart < statement.periodEnd) ||
    (last !== null && statement.periodStart < last.periodEnd)
  ) {
    return 'STATEMENT_PERIOD_INVALID'
  }
  if (last !== null && statement.sequence !== last.sequence + 1) {
    return 'STATEMENT_SEQUENCE_GAP'
  }
  if (last !== null && statement.opening !== last.closing) {
    return 'STATEMENT_OPENING_MISMATCH'
  }
  const ids = new Set(statement.lines.map((line) => line.id))
  if (
    ids.size !== statement.lines.length ||
    statement.lines.some(
      (line) =>
        line.amount <= 0n ||
        !(line.bookedAt >= statement.periodStart) ||
        !(line.bookedAt < statement.periodEnd)
    )
  ) {
    return 'STATEMENT_LINES_INVALID'
  }
  const moved = statement.lines.reduce(
    (sum, line) => sum + signedAmount(line),
    0n
  )
  return statement.opening + moved === statement.closing
    ? null
    : 'STATEMENT_LINES_DO_NOT_ADD_UP'
}

/** The fingerprint of a statement. The order of its lines does not count. */
export function statementHash(statement: BankStatement): string {
  const lines = [...statement.lines].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  )
  return sha256Hex(
    canonicalJson(['bank-statement.v1', { ...statement, lines }])
  )
}

const DESCRIPTION_MAX = 80

/**
 * The bank's words, made safe to keep: one line, short, and with every
 * long run of digits masked, since a bank writes account numbers there.
 */
export function cleanDescription(text: string | null): string | null {
  if (text === null) return null
  const line = text
    .toWellFormed()
    .replace(/[\p{Cc}\s]+/gu, ' ')
    // An IBAN, with or without spaces, then any other long number
    .replace(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{2,4}){3,8}\b/g, '****')
    .replace(/\d(?:[ -]?\d){5,}/g, '****')
    .trim()
  if (line === '') return null
  return line.length > DESCRIPTION_MAX
    ? `${[...line].slice(0, DESCRIPTION_MAX - 3).join('')}...`
    : line
}

/**
 * How many whole calendar days after its own day an item may wait for
 * the other side. Three covers a weekend, so no list of bank holidays
 * is kept.
 */
export const RECON_GRACE_DAYS = 3

export const DAY_MS = 24 * 60 * 60 * 1000

/** Midnight UTC at the start of the day a moment is in. */
export const utcDayStart = (at: Date): Date =>
  new Date(Math.floor(at.getTime() / DAY_MS) * DAY_MS)

/** The moment an item of this date has waited long enough. */
export const graceEndsAt = (at: Date): Date =>
  new Date(utcDayStart(at).getTime() + (RECON_GRACE_DAYS + 1) * DAY_MS)

/** How long the app goes without a statement before it says so. */
export const NO_STATEMENT_AFTER_MS = 36 * 60 * 60 * 1000

export interface ImportState {
  /** Why the last try failed, as a code. Null when it did not. */
  lastError: string | null
  /** The end of the last imported period, or when watching began. */
  coveredTo: Date
}

export const IMPORT_PROBLEMS = ['refused', 'no_statement'] as const
export type ImportProblem = (typeof IMPORT_PROBLEMS)[number]

/**
 * Whether the import needs a person: the last statement was refused, or
 * none has come for 36 hours. A bank that is down for a while is tried
 * again, and is the second case once it lasts.
 */
export function importProblem(
  state: ImportState,
  now: Date
): ImportProblem | null {
  if (isStatementRefusal(state.lastError)) return 'refused'
  return now.getTime() - state.coveredTo.getTime() > NO_STATEMENT_AFTER_MS
    ? 'no_statement'
    : null
}
